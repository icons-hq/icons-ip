import {
  GoodsPaymentConfirmationInProgressError,
  GoodsPaymentContractError,
  type GoodsPaymentCheckout,
} from '@/lib/payments/goods-checkout';
import { goodsPaymentConfirmationAvailable } from '@/lib/payments/goods-checkout-availability';
import { createRuntimeGoodsPaymentCheckout } from '@/lib/payments/goods-checkout.runtime.server';
import { createClosedAttemptPaymentRepository } from '@/lib/payments/goods-closed-attempt-payments.server';
import { orderCompleteHref } from '@/lib/routes';
import { createServiceClient } from '@/lib/supabase/service';
import {
  TossCallbackInvalidError,
  parseTossSuccessCallback,
  tossCallbackRedirect,
} from '@/lib/payments/toss-callback.server';

/**
 * 라우트 실행 예산(초). 최악 경로는 두 갈래다 — 토스 승인 POST가 25초 시한까지 가면
 * 409는 오지 않고 곧장 paymentKey 조회 8초로 가므로 ≤33초 + DB claim/finalize이고, 409(멱등
 * 처리 중)는 처리 중인 중복 요청에 대한 즉시 응답이라 그 경로는 (즉시 409) + 대기 1초 +
 * 같은 키 재요청 ≤25초 + 조회 8초 ≈ 34초 + DB다. 승인된 결제가 허용 밖 결제수단이면
 * 어댑터가 전액 취소 8초 + 확인 조회 8초를 더 써서 최악 ≈ 50초 + DB다. Next.js 16은 route 세그먼트의 named export
 * `maxDuration`을 빌드 출력에 싣고 배포 플랫폼이 그 값을 읽는다. Vercel Functions
 * duration 문서(2026-08-24판, fluid compute 기본): Hobby 기본·최대 300초, Pro 기본
 * 300초·최대 800초 — 60초는 모든 플랜에서 유효한 값이고 두 경로 모두에 DB·리다이렉트
 * 여유를 남기며, 명시하는 이유는 플랫폼 기본값 의존을 끊고 예산을 코드에 적어 두기
 * 위해서다. 예산을 넘겨 함수가 죽어도 attempt는 confirming(claim 리스 10분)으로 남아
 * 웹훅 재전송·내부 reconcile이 회수한다.
 */
export const maxDuration = 60;

interface TossGoodsPaymentConfirmHandlerDependencies {
  readonly confirmationAvailable: () => boolean;
  readonly createCheckout: () => GoodsPaymentCheckout;
  /**
   * 닫힌 결제창 결제의 관측을 남긴다(20261202130000). 승인하지 않은 결제는 토스가 10분 뒤 만료시키고, 만료 웹훅·10분 주기 재확인이
   * '청구 없음'(혹은 뜻밖의 승인이면 자동 전액 취소)으로 닫는다. 실패해도 고객 안내는 바뀌지 않는다(재확인 경로가 없을 뿐이다).
   */
  readonly noteClosedAttemptReturn?: (input: { readonly attemptId: string; readonly paymentKey: string | null }) => Promise<unknown>;
}

/* 승인되면 그 주문의 완료 화면으로 보낸다(D12). 주문은 쿼리가 아니라 결제 시도 원장에서 나온다. */
function redirectForOutcome(outcome: string, orderId?: string, closedBeforeReturn?: boolean) {
  /* 이미 닫힌 주문의 결제창에서 결제하고 돌아왔다 — 승인하지 않았고 결제사가 자동으로 취소한다. 실패와 다른 안내를 보인다. */
  if (closedBeforeReturn) return '/orders?payment=closed';
  /* 입금 대기는 실패가 아니다 — 같은 완료 화면이 입금 안내를 보인다(ADR-0049). */
  if (outcome === 'approved' || outcome === 'awaiting_deposit') return orderId ? orderCompleteHref(orderId) : '/orders?payment=approved';
  if (outcome === 'unknown' || outcome === 'needs_review') return '/orders?payment=checking';
  return '/orders?payment=failed';
}

/**
 * 토스 주문서형 v2 successUrl 수신부. 사용자 브라우저의 GET 리다이렉트라
 * 실패도 JSON이 아니라 결과 화면으로 돌려보낸다 — 확정의 진실원은 이 요청이
 * 아니라 서버 confirm(금액 대조 후 승인 API)과 DB 멱등 finalizer다.
 */
export function createTossGoodsPaymentConfirmHandler({
  confirmationAvailable,
  createCheckout,
  noteClosedAttemptReturn,
}: TossGoodsPaymentConfirmHandlerDependencies) {
  return async function handleTossGoodsPaymentConfirm(
    request: Request,
    context: { params: Promise<{ nonce: string }> },
  ) {
    if (!confirmationAvailable()) {
      // 자격 증명이 닫힌 상태로 도착한 콜백 — 추측 종결하지 않고 확인 화면으로.
      // attempt는 TTL·reconcile 경로(#390)가 정합화한다.
      return tossCallbackRedirect('/orders?payment=checking');
    }

    const { nonce } = await context.params;
    let callback;
    try {
      callback = parseTossSuccessCallback(new URL(request.url), nonce);
    } catch (error) {
      if (error instanceof TossCallbackInvalidError) {
        return tossCallbackRedirect('/orders?payment=failed');
      }
      throw error;
    }

    try {
      const outcome = await createCheckout().confirm(callback);
      if (outcome.closedBeforeReturn && noteClosedAttemptReturn) {
        const paymentKey = typeof callback.providerPayload.paymentKey === 'string' ? callback.providerPayload.paymentKey : null;
        try {
          await noteClosedAttemptReturn({ attemptId: outcome.attemptId, paymentKey });
        } catch {
          console.error(`[payments/goods] closed attempt return note failed (attempt:${outcome.attemptId})`);
        }
      }
      return tossCallbackRedirect(redirectForOutcome(outcome.outcome, outcome.orderId, outcome.closedBeforeReturn));
    } catch (error) {
      if (error instanceof GoodsPaymentConfirmationInProgressError) {
        return tossCallbackRedirect('/orders?payment=checking');
      }
      if (error instanceof GoodsPaymentContractError) {
        return tossCallbackRedirect('/orders?payment=failed');
      }
      return tossCallbackRedirect('/orders?payment=checking');
    }
  };
}

export const GET = createTossGoodsPaymentConfirmHandler({
  confirmationAvailable: () => goodsPaymentConfirmationAvailable('toss'),
  createCheckout: () => createRuntimeGoodsPaymentCheckout('toss'),
  noteClosedAttemptReturn: ({ attemptId, paymentKey }) => createClosedAttemptPaymentRepository(createServiceClient())
    .note({ attemptId, paymentKey, detectedVia: 'callback' }),
});
