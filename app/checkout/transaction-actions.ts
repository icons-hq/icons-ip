'use server';

import { getCurrentAuthState } from '@/lib/auth/server';
import { isAccountSuspended, isOnboarded } from '@/lib/auth/onboarding';
import { cartTransactionRequestTooLarge, cartTransactionSnapshot, parseCartTransactionInput, parseCartTransactionOrderInput, parseCartTransactionRecovery, type CartTransactionInput } from '@/lib/checkout-transaction';
import { normalizeOrderReference } from '@/lib/checkout';
import { parseGoodsTransactionQuote, type GoodsTransactionQuote } from '@/lib/goods-transaction';
import { bankTransferCheckoutEnabled } from '@/lib/payments/bank-transfer.server';
import { goodsCheckoutPaymentsEnabled } from '@/lib/payments/goods-checkout-availability';
import { deriveGoodsCartProvider, deriveUserCartProvider } from '@/lib/payments/goods-sale-restriction.server';
import { createServiceClient } from '@/lib/supabase/service';
import { bindStoreAnalyticsOrder } from '@/lib/store-analytics.server';
import { loadGoodsTransactionOffers } from '@/lib/goods-transaction-offers.server';
import type { GoodsTransactionOffer } from '@/lib/goods-transaction-offers';
import { loadGoodsTransactionRuntimeMode } from '@/lib/checkout-transaction.server';
import { loadPaymentPaused } from '@/lib/payments/payment-pause.server';
import { loadCheckoutDraft } from '@/lib/checkout-draft.server';
import { isClosedCheckoutDraft } from '@/lib/checkout-draft';
import { loadUserCartGoodIds, recordOrderPurchaseAcknowledgement, verifyClaimNotice } from '@/lib/checkout-acknowledgement.server';

export type CartTransactionError = 'payment_paused' | 'invalid_request' | 'order_too_large' | 'auth_changed' | 'account_unavailable' | 'withdrawal_scheduled' | 'checkout_unavailable' | 'payment_unavailable' | 'cart_changed' | 'coupon_changed' | 'quote_changed' | 'checkout_conflict' | 'payment_in_progress'
  /** 바로구매 초안(ADR-0030)이 만료됐거나 이 계정의 것이 아니다. */
  | 'draft_expired'
  /**
   * 같은 주문서로 이미 무통장 접수·결제한 주문이 있다(다른 탭·뒤로 가기, ADR-0030). `orderId`가 그 주문이다.
   * `payment_in_progress`도 `orderId`(결제 승인을 확인하고 있는 주문)를 함께 준다.
   */
  | 'draft_used' | 'unavailable'
  /** 결제 전 주문 내용 확인·구매 조건 동의(PAY-015)가 true로 오지 않았다. */
  | 'acknowledgement_required'
  /** 화면이 보인 청약철회·교환 제한 고지와 주문 직전 서버 재조회가 달랐다(fail-closed). */
  | 'claim_notice_changed';
export type CartTransactionQuoteResult = { ok: true; quote: GoodsTransactionQuote; offers: GoodsTransactionOffer[] } | { ok: false; error: CartTransactionError; orderId?: string };
export type CartTransactionPlaceResult = { ok: true; orderId: string } | { ok: false; error: CartTransactionError; uncertain: boolean; orderId?: string };

async function authorize(expectedActorId: string, allowExisting = false): Promise<CartTransactionError | null> {
  const auth = await getCurrentAuthState();
  if (auth.authUnavailable) return 'checkout_unavailable';
  if (!auth.isConfigured || auth.user?.id !== expectedActorId) return 'auth_changed';
  if (!allowExisting && (isAccountSuspended(auth.profile) || !isOnboarded(auth.profile, auth.user.email))) return 'account_unavailable';
  return null;
}
function rpcError(message: string): CartTransactionError {
  // 이전 장바구니 주문의 결제를 승인 확인하는 중이면 새 주문을 받지 않는다(ADR-0026).
  if (message.includes('checkout_payment_in_progress')) return 'payment_in_progress';
  if (message.includes('checkout_draft_used')) return 'draft_used';
  if (message.includes('checkout_draft_expired')) return 'draft_expired';
  if (message.includes('transaction_quote_too_large')) return 'order_too_large';
  if (message.includes('transaction_runtime_disabled')) return 'checkout_unavailable';
  if (message.includes('cart_snapshot_changed')) return 'cart_changed';
  // 옵션별 구매 제한(D7②)·랜덤 판매 굿즈(D5②)는 order_items 경계가 거절한다. 계산 단계 이슈(purchase_limit·goods_unavailable)를
  // 지나친 경합이므로 장바구니에서 최신 수량·품목을 확인하게 한다.
  if (/option_(?:order|member)_limit_exceeded|random_option_/.test(message)) return 'cart_changed';
  if (message.includes('coupon_snapshot_changed')) return 'coupon_changed';
  if (message.includes('transaction_quote_')) return 'quote_changed';
  if (message.includes('checkout_key_conflict')) return 'checkout_conflict';
  if (message.includes('member_withdrawal_scheduled')) return 'withdrawal_scheduled';
  if (message.includes('transaction_actor_unavailable')) return 'account_unavailable';
  if (message.includes('transaction_payment_method_unavailable') || message.includes('transaction_new_payment_disabled')) return 'payment_unavailable';
  return 'unavailable';
}
/**
 * 주문을 막은 주문: 같은 주문서 재제출 거절(checkout_draft_used)의 원 주문, 결제 승인을 확인하는 주문
 * (checkout_payment_in_progress). DB detail이 주문 id다.
 */
function usedOrder(error: { message: string; details?: string | null }): { orderId: string } | Record<string, never> {
  const code = rpcError(error.message);
  const orderId = code === 'draft_used' || code === 'payment_in_progress' ? normalizeOrderReference(error.details ?? null) : null;
  return orderId ? { orderId } : {};
}
function quoteFitsCart(quote: GoodsTransactionQuote, input: CartTransactionInput) {
  if (quote.state === 'blocked') return true;
  if (input.userCouponIds && JSON.stringify(quote.display.coupons?.map(c => c.userCouponId)) !== JSON.stringify(input.userCouponIds)) return false;
  if (quote.display.userCouponId !== input.userCouponId || quote.display.totals.storeCreditTotal !== input.storeCreditAmount) return false;
  const identities = (rows: readonly { goodId: string; variantId?: string | null; qty: number }[]) => rows.map(row => JSON.stringify([row.goodId, row.variantId, row.qty])).sort();
  return JSON.stringify(identities(quote.display.lines)) === JSON.stringify(identities(input.items));
}

export async function quoteCartTransactionAction(value: unknown): Promise<CartTransactionQuoteResult> {
  if (cartTransactionRequestTooLarge(value)) return { ok: false, error: 'order_too_large' };
  const input = parseCartTransactionInput(value); if (!input) return { ok: false, error: 'invalid_request' };
  const denied = await authorize(input.expectedActorId); if (denied) return { ok: false, error: denied };
  if (await loadGoodsTransactionRuntimeMode() !== 'transaction') return { ok: false, error: 'checkout_unavailable' };
  try {
    const coupons = input.userCouponIds ? { p_user_coupon_ids: input.userCouponIds } : { p_user_coupon_id: input.userCouponId };
    /* 바로구매 초안(ADR-0030)은 장바구니가 아니라 그 초안 줄로 견적한다 — 장바구니 쿠폰 선택과 비교하지 않는다. */
    const [{ data, error }, offers] = await Promise.all([
      input.draftId
        ? createServiceClient().rpc(input.userCouponIds ? 'quote_direct_goods_transaction_combined' : 'quote_direct_goods_transaction', {
          p_user_id: input.expectedActorId, p_draft_id: input.draftId, p_address: input.address,
          p_delivery_choices: input.deliveryChoices, ...coupons, p_store_credit_amount: input.storeCreditAmount,
        })
        : createServiceClient().rpc(input.userCouponIds ? 'quote_cart_goods_transaction_combined' : 'quote_cart_goods_transaction', {
          p_user_id: input.expectedActorId, p_expected_cart: cartTransactionSnapshot(input.items), p_address: input.address,
          p_delivery_choices: input.deliveryChoices, ...coupons, p_store_credit_amount: input.storeCreditAmount,
        }),
      loadGoodsTransactionOffers([...new Set(input.items.map(item => item.goodId))]),
    ]);
    if (error) return { ok: false, error: rpcError(error.message), ...usedOrder(error) };
    const quote = parseGoodsTransactionQuote(data);
    return quote && offers && quoteFitsCart(quote, input) ? { ok: true, quote, offers } : { ok: false, error: 'unavailable' };
  } catch { return { ok: false, error: 'unavailable' }; }
}

export async function placeCartTransactionAction(value: unknown): Promise<CartTransactionPlaceResult> {
  if (cartTransactionRequestTooLarge(value)) return { ok: false, error: 'order_too_large', uncertain: false };
  const input = parseCartTransactionOrderInput(value); if (!input) return { ok: false, error: 'invalid_request', uncertain: false };
  const denied = await authorize(input.expectedActorId); if (denied) return { ok: false, error: denied, uncertain: false };
  /* 결제 전 확인 동의(PAY-015) — 화면 체크를 건너뛴 요청은 주문을 만들기 전에 거절한다. 카드·무통장 공통이다. */
  if (input.purchaseAcknowledged !== true || !input.claimNotice) return { ok: false, error: 'acknowledgement_required', uncertain: false };
  if (await loadGoodsTransactionRuntimeMode() !== 'transaction') return { ok: false, error: 'checkout_unavailable', uncertain: false };
  /* 결제 일시정지 중에는 새 주문을 받지 않는다(app/checkout/actions.ts와 같은 앞단). 만든 주문이 없어 다시 누르면 된다. */
  if (await loadPaymentPaused()) return { ok: false, error: 'payment_paused', uncertain: false };
  let available: boolean;
  try {
    // 카드 gate는 카트 구성으로 파생한 provider의 것이다 — 19금 굿즈가 섞이면 나이스페이다.
    available = input.paymentMethod === 'bank_transfer' ? await bankTransferCheckoutEnabled()
      : goodsCheckoutPaymentsEnabled(input.expectedActorId, await deriveGoodsCartProvider(input.items.map(item => item.goodId)));
  } catch { return { ok: false, error: 'unavailable', uncertain: false }; }
  if (!available) return { ok: false, error: 'payment_unavailable', uncertain: false };
  /* 화면이 보인 제한 고지에 없던 제한 굿즈가 주문 직전에 생겼으면 주문하지 않는다. */
  const noticeVerdict = await verifyClaimNotice(input.items.map(item => item.goodId), input.claimNotice);
  if (noticeVerdict !== 'ok') return { ok: false, error: noticeVerdict === 'changed' ? 'claim_notice_changed' : 'unavailable', uncertain: false };
  try {
    const { data, error } = input.draftId
      ? await createServiceClient().rpc('place_direct_goods_transaction', {
        p_user_id: input.expectedActorId, p_draft_id: input.draftId, p_address: input.address,
        p_quote_id: input.quoteId, p_checkout_key: input.checkoutKey, p_payment_method: input.paymentMethod,
      })
      : await createServiceClient().rpc('place_cart_goods_transaction', {
        p_user_id: input.expectedActorId, p_expected_cart: cartTransactionSnapshot(input.items), p_address: input.address,
        p_quote_id: input.quoteId, p_checkout_key: input.checkoutKey, p_payment_method: input.paymentMethod,
      });
    if (error) return { ok: false, error: rpcError(error.message), uncertain: !/^(?:PT409|22[0-9A-Z]{3}|23[0-9A-Z]{3}|42501|P0001)$/.test(error.code ?? ''), ...usedOrder(error) };
    const orderId = normalizeOrderReference(data);
    if (!orderId) return { ok: false, error: 'unavailable', uncertain: true };
    // Analytics must never turn an already committed order into a failed request.
    try { await bindStoreAnalyticsOrder(orderId, input.expectedActorId); } catch { /* order remains committed */ }
    /* 동의 기록도 같다 — 실패해도 이미 만든 주문을 되돌리지 않는다(한 번 재시도 뒤 오류 로그, 함수 안에서 처리). */
    await recordOrderPurchaseAcknowledgement(input.expectedActorId, orderId, input.claimNotice);
    return { ok: true, orderId };
  } catch { return { ok: false, error: 'unavailable', uncertain: true }; }
}

/** Recovery sends identifiers only. The original address and selection stay in the private quote. */
export async function resumeCartTransactionAction(value: unknown): Promise<CartTransactionPlaceResult> {
  const input = parseCartTransactionRecovery(value); if (!input) return { ok: false, error: 'invalid_request', uncertain: false };
  const denied = await authorize(input.expectedActorId, true); if (denied) return { ok: false, error: denied, uncertain: false };
  try {
    const runtimeReady = await loadGoodsTransactionRuntimeMode() === 'transaction';
    /* 바로구매 초안(ADR-0030)의 결제사는 그 초안 줄로 파생한다. 장바구니 주문은 지금처럼 서버 장바구니로 본다. */
    const loaded = input.draftId ? await loadCheckoutDraft(input.expectedActorId, input.draftId) : null;
    /* 만료된 주문서는 줄이 없어 결제사를 파생할 수 없다 — 같은 키의 원래 주문만 돌려받고 새 결제를 열지 않는다. */
    const draft = loaded && loaded !== 'error' && !isClosedCheckoutDraft(loaded) ? loaded : null;
    const provider = draft ? await deriveGoodsCartProvider(draft.lines.map(line => line.goodId)) : await deriveUserCartProvider(input.expectedActorId);
    /* 동의를 받지 않은 복구 표식은 같은 키의 기존 주문만 돌려받는다 — 새 주문을 만들지 않는다. */
    let allowNew = runtimeReady && input.purchaseAcknowledged === true && input.claimNotice !== undefined && (!input.draftId || draft !== null) && (input.paymentMethod === 'bank_transfer' ? await bankTransferCheckoutEnabled()
      : goodsCheckoutPaymentsEnabled(input.expectedActorId, provider));
    /* 복구가 새 주문을 만들 수 있을 때만 화면이 보인 제한 고지와 다시 대조한다(기존 주문 돌려받기는 대조 없이). 대조에 실패하면
       새 주문을 만들지 않고 주문서를 다시 확인하게 한다 — 같은 키의 기존 주문이 있으면 그대로 돌려준다. */
    let noticeBlock: 'claim_notice_changed' | 'unavailable' | null = null;
    if (allowNew && input.claimNotice !== undefined) {
      const goodIds = draft ? draft.lines.map(line => line.goodId) : await loadUserCartGoodIds(input.expectedActorId);
      const verdict = goodIds ? await verifyClaimNotice(goodIds, input.claimNotice) : 'unavailable';
      if (verdict !== 'ok') { noticeBlock = verdict === 'changed' ? 'claim_notice_changed' : 'unavailable'; allowNew = false; }
    }
    const { data, error } = input.draftId
      ? await createServiceClient().rpc('resume_direct_goods_transaction', {
        p_user_id: input.expectedActorId, p_draft_id: input.draftId, p_quote_id: input.quoteId, p_checkout_key: input.checkoutKey,
        p_payment_method: input.paymentMethod, p_allow_new: allowNew,
      })
      : await createServiceClient().rpc('resume_cart_goods_transaction', {
        p_user_id: input.expectedActorId, p_quote_id: input.quoteId, p_checkout_key: input.checkoutKey,
        p_payment_method: input.paymentMethod, p_allow_new: allowNew,
      });
    if (error && noticeBlock) return { ok: false, error: noticeBlock, uncertain: false };
    if (error) return { ok: false, error: rpcError(error.message), uncertain: !/^(?:PT409|22[0-9A-Z]{3}|23[0-9A-Z]{3}|42501|P0001)$/.test(error.code ?? ''), ...usedOrder(error) };
    const orderId = normalizeOrderReference(data);
    if (!orderId && noticeBlock) return { ok: false, error: noticeBlock, uncertain: false };
    if (orderId && input.purchaseAcknowledged === true) await recordOrderPurchaseAcknowledgement(input.expectedActorId, orderId, input.claimNotice ?? null);
    return orderId ? { ok: true, orderId } : { ok: false, error: 'unavailable', uncertain: true };
  } catch { return { ok: false, error: 'unavailable', uncertain: true }; }
}
