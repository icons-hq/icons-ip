'use server';

import { revalidatePath } from 'next/cache';
import {
  ADMIN_UNPAID_MEMO_MAX,
  ADMIN_UNPAID_MEMO_MIN,
  BANK_DEPOSIT_MISMATCH_REASON_LABEL,
  adminUnpaidAttemptStateLabel,
  normalizeAdminUnpaidOptionalNote,
  normalizeAdminUnpaidReason,
  normalizeAdminUnpaidReasonForm,
} from '@/lib/admin/unpaid';
import { requireAdminActionAccess } from '@/lib/admin/action-access.server';
import { sendOrderConfirmationEmail } from '@/lib/email/transactional.server';
import { sendOrderConfirmationAlimtalk } from '@/lib/kakao/alimtalk/order-notices.server';
import { createClient } from '@/lib/supabase/server';
import { UNPAID_EXTENDED_MESSAGE } from '@/lib/admin/unpaid-copy';
import { ADMIN_SALES_ACCESS_DENIED } from '@/lib/admin/vocabulary';

/*
 * 미입금 확인 콘솔 액션(#256).
 *
 * 이 파일은 주문을 결제완료로 바꾸지 않는다. 확정은 DB
 * admin_confirm_bank_transfer_deposit → finalize_goods_payment_attempt 경로가
 * 하고, 여기서는 폼 검증·운영자 문구와 확정 뒤 확인 메일 훅만 맡는다. 앱이
 * orders.status를 직접 건드리기 시작하면 재고·원장·뽑기권 부수효과가 두 곳으로
 * 갈라진다.
 */

export interface AdminUnpaidActionState {
  error?: string;
  message?: string;
}

const CONFIRM_FAILED = '입금을 확정하지 못했습니다. 목록을 새로고침해 주문 상태를 확인한 뒤 다시 시도해주세요.';
const EXTEND_FAILED = '기한을 연장하지 못했습니다. 목록을 새로고침해 주문 상태를 확인한 뒤 다시 시도해주세요.';
const CANCEL_FAILED = '주문을 취소하지 못했습니다. 목록을 새로고침해 주문 상태를 확인한 뒤 다시 시도해주세요.';

/** DB message를 운영자 문구로 옮긴다. 원문을 그대로 노출하지 않는다. */
function rpcErrorMessage(message: string | null | undefined, fallback: string) {
  const value = (message ?? '').toLowerCase();
  if (value.includes('order_not_bank_transfer')) return '무통장 주문이 아닙니다.';
  if (value.includes('order_not_unpaid')) {
    return '이미 처리된 주문입니다. 목록을 새로고침해주세요.';
  }
  if (value.includes('bank_transfer_attempt_not_found')) {
    return '이 주문에는 무통장 입금 대기 기록이 없습니다. 주문 상세의 결제 내역에서 결제 방법과 상태를 먼저 확인해주세요.';
  }
  if (value.includes('bank_transfer_attempt_not_confirmable')) {
    return '입금 대기가 이미 끝난 주문입니다. 입금 기한이 지나 자동 취소됐는지 주문 상세에서 확인해주세요.';
  }
  if (value.includes('bank_transfer_attempt_not_cancelable')) {
    return '입금 확인이 처리되는 중인 주문입니다. 목록을 새로고침해 결과를 확인한 뒤 다시 시도해주세요.';
  }
  if (value.includes('bank_transfer_already_extended')) {
    return '기한 연장은 주문당 한 번입니다. 더 기다릴 수 없다면 취소해주세요.';
  }
  if (value.includes('order_not_found')) return '주문을 찾을 수 없습니다.';
  if (value.includes('staff required')) return ADMIN_SALES_ACCESS_DENIED;
  return fallback;
}

/**
 * finalizer는 `approved` 말고도 `needs_review`를 돌려줄 수 있다 — 확정 직전에
 * 계정이 정지됐거나 주문 스냅샷이 어긋난 경우다. 그때 "결제완료로 확정했습니다"를
 * 띄우면 운영자가 발주 큐에서 찾다가 없어서야 알게 된다. 결과를 그대로 말한다.
 *
 * `approved`면 주문 확인 메일까지 이어서 보낸다(전자상거래법 서면 교부, #239·D8).
 * 카드 결제는 Korpay confirm 경로가 같은 메일을 보내므로, 무통장도 이 깔때기를
 * 지나는 두 확정 액션(직접 확정·입금 내역 연결)이 같은 훅을 부른다. 훅은 절대
 * throw하지 않고 email_deliveries 클레임으로 멱등이라 결과 반환을 막지 않는다.
 */
async function finalizationResult(
  outcome: unknown,
  orderId: string,
  successMessage: string,
): Promise<AdminUnpaidActionState> {
  if (outcome === 'approved') {
    await Promise.all([sendOrderConfirmationEmail(orderId), sendOrderConfirmationAlimtalk(orderId)]);
    return { message: successMessage };
  }
  /* 영문 상태값(needs_review 등)을 그대로 보이지 않는다 — 목록의 상태 이름으로 말하고, 다음 할 일을 쓴다. */
  const state = typeof outcome === 'string' ? adminUnpaidAttemptStateLabel(outcome) : '확인 필요';
  return {
    error: `입금 기록은 남았지만 주문이 결제완료로 확정되지 않았습니다(상태: ${state}). 구매자 계정이 정지됐거나 주문 금액 기록이 맞지 않을 때 이렇게 됩니다. 주문 상세의 결제 내역을 확인하고, 풀리지 않으면 주문번호와 함께 개발 담당자에게 알려주세요.`,
  };
}

/**
 * '이미 처리됨' 계열 거절은 확정 커밋 후·발송 전에 죽은 요청의 재시도일 수 있다.
 * 그 창에서는 메일도 email_deliveries 행도 없어 재발송 표면에 잡히지 않으므로,
 * 재시도를 복구 경로로 쓴다 — Korpay approved terminal replay와 같은 규율이다.
 * 훅은 멱등(클레임 dedupe)이고 발송 직전 사실성 게이트가 취소·미결제 주문을
 * 거르므로, 이미 보냈으면 skip, 보내면 안 되는 상태면 보내지 않는다.
 */
async function recoverConfirmationEmailOnReplay(
  message: string | null | undefined,
  orderId: string,
): Promise<void> {
  const value = (message ?? '').toLowerCase();
  if (value.includes('order_not_unpaid') || value.includes('deposit_already_decided')) {
    await Promise.all([sendOrderConfirmationEmail(orderId), sendOrderConfirmationAlimtalk(orderId)]);
  }
}

async function requireStaffAction(): Promise<AdminUnpaidActionState | null> {
  if (!await requireAdminActionAccess('/admin/sales/unpaid', { capability: 'sales.manage' })) return { error: ADMIN_SALES_ACCESS_DENIED };
  return null;
}

function revalidateUnpaidSurfaces(orderId: string) {
  revalidatePath('/admin/sales/unpaid');
  /* 확정된 주문은 즉시 발주 큐로 넘어간다. 한쪽만 갱신하면 방금 처리한 주문이
     다른 화면에 미입금으로 남아 두 번 처리된다. */
  revalidatePath('/admin/sales/orders');
  revalidatePath('/admin/sales/dispatch');
  revalidatePath(`/orders/${orderId}`);
  revalidatePath('/orders');
}

export async function confirmBankTransferDepositAction(
  _state: AdminUnpaidActionState,
  formData: FormData,
): Promise<AdminUnpaidActionState> {
  const denied = await requireStaffAction();
  if (denied) return denied;

  const normalized = normalizeAdminUnpaidReasonForm(
    formData,
    'memo',
    '입금 근거를 5자 이상 200자 이하로 남겨주세요. 은행·입금자명·금액을 적으면 나중에 대조할 수 있습니다.',
  );
  if (!normalized.ok) return { error: normalized.error };

  const supabase = await createClient();
  const { data, error } = await supabase.rpc('admin_confirm_bank_transfer_deposit', {
    p_order_id: normalized.value.orderId,
    p_memo: normalized.value.reason,
  });
  if (error) {
    await recoverConfirmationEmailOnReplay(error.message, normalized.value.orderId);
    return { error: rpcErrorMessage(error.message, CONFIRM_FAILED) };
  }

  revalidateUnpaidSurfaces(normalized.value.orderId);
  return finalizationResult(
    data,
    normalized.value.orderId,
    '입금을 확인해 주문을 결제완료로 확정했습니다.',
  );
}

export async function extendBankTransferDeadlineAction(
  _state: AdminUnpaidActionState,
  formData: FormData,
): Promise<AdminUnpaidActionState> {
  const denied = await requireStaffAction();
  if (denied) return denied;

  const orderId = String(formData.get('orderId') ?? '').trim();
  if (!orderId) return { error: '주문을 찾을 수 없습니다.' };
  /* 연장 사유는 받지 않는다(2026-11-27) — 다시 볼 곳이 없는 글이라 화면에서 뺐다. 전후 기한·처리자·시각은 DB가 남긴다. */
  const reason = normalizeAdminUnpaidOptionalNote(formData.get('reason'), `연장 사유는 ${ADMIN_UNPAID_MEMO_MAX}자 안으로 적어주세요.`);
  if (!reason.ok) return { error: reason.error };

  const supabase = await createClient();
  const { error } = await supabase.rpc('admin_extend_bank_transfer_deadline', {
    p_order_id: orderId,
    p_reason: reason.value,
  });
  if (error) return { error: rpcErrorMessage(error.message, EXTEND_FAILED) };

  revalidateUnpaidSurfaces(orderId);
  return { message: UNPAID_EXTENDED_MESSAGE };
}

export async function cancelUnpaidBankTransferOrderAction(
  _state: AdminUnpaidActionState,
  formData: FormData,
): Promise<AdminUnpaidActionState> {
  const denied = await requireStaffAction();
  if (denied) return denied;

  const normalized = normalizeAdminUnpaidReasonForm(
    formData,
    'reason',
    '취소 사유를 5자 이상 200자 이하로 남겨주세요.',
  );
  if (!normalized.ok) return { error: normalized.error };

  const supabase = await createClient();
  const { error } = await supabase.rpc('admin_cancel_unpaid_bank_transfer_order', {
    p_order_id: normalized.value.orderId,
    p_reason: normalized.value.reason,
  });
  if (error) return { error: rpcErrorMessage(error.message, CANCEL_FAILED) };

  revalidateUnpaidSurfaces(normalized.value.orderId);
  return { message: '미입금 주문을 취소하고 재고를 복원했습니다.' };
}

/*
 * 계좌수집 입금 내역 처리(#257).
 *
 * 확정은 admin_confirm_bank_deposit → admin_confirm_bank_transfer_deposit →
 * finalize_goods_payment_attempt로 이어진다. 자동 확정은 없다 — 매칭은 제안이고,
 * 마지막 클릭은 사람이 한다(ADR-0007). 입금액이 주문 금액과 같으면 확정 근거는 연결한 입금 내역 줄이다(메모를 따로 받지 않는다).
 * 금액이 다르면 '금액이 다른 이유'가 있어야 한다 — 두 금액을 대조해 이유를 요구하는 것은 DB(admin_confirm_bank_deposit)이고,
 * 화면은 같은 기준으로 그 칸을 미리 보인다. 여기서는 금액을 따로 읽어 다시 대조하지 않고(판정이 두 곳으로 갈라지지 않게),
 * DB가 그 이유로 거절하면 무엇을 적어야 하는지 알린다.
 */
const DEPOSIT_CONFIRM_FAILED = '입금 내역을 확정하지 못했습니다. 목록을 새로고침해 입금과 주문 상태를 확인한 뒤 다시 시도해주세요.';
const DEPOSIT_IGNORE_FAILED = '입금 내역을 보류하지 못했습니다. 목록을 새로고침해 입금 상태를 확인한 뒤 다시 시도해주세요.';
/** 입금액이 주문 금액과 다른데 이유가 없거나 짧을 때. 칸이 안 보이는 낡은 화면이면 새로고침하면 칸이 열린다. */
const DEPOSIT_MISMATCH_REASON_REQUIRED = `입금액이 주문 금액과 달라 "${BANK_DEPOSIT_MISMATCH_REASON_LABEL}"를 ${ADMIN_UNPAID_MEMO_MIN}자 이상 ${ADMIN_UNPAID_MEMO_MAX}자 이하로 적어야 확정됩니다. 칸이 보이지 않으면 목록을 새로고침해주세요.`;

function depositErrorMessage(message: string | null | undefined, fallback: string) {
  const value = (message ?? '').toLowerCase();
  if (value.includes('deposit_already_decided')) {
    return '이미 처리된 입금입니다. 목록을 새로고침해주세요.';
  }
  if (value.includes('deposit_not_ignorable')) {
    return '이미 처리된 입금이라 보류할 수 없습니다.';
  }
  if (value.includes('deposit_not_found')) return '입금 내역을 찾을 수 없습니다.';
  /* 입금 내역 연결에서 이 거절은 금액이 다른데 이유가 없거나 5자보다 짧을 때 난다(200자 초과는 아래 액션이 먼저 막는다). */
  if (value.includes('invalid deposit memo')) return DEPOSIT_MISMATCH_REASON_REQUIRED;
  return rpcErrorMessage(message, fallback);
}

export async function confirmBankDepositAction(
  _state: AdminUnpaidActionState,
  formData: FormData,
): Promise<AdminUnpaidActionState> {
  const denied = await requireStaffAction();
  if (denied) return denied;

  const depositId = String(formData.get('depositId') ?? '').trim();
  const orderId = String(formData.get('orderId') ?? '').trim();
  if (!depositId || !orderId) return { error: '입금과 주문을 함께 선택해주세요.' };

  /* 금액이 같은 입금은 메모 없이 온다 — 입금 내역 줄(입금자명·금액·입금 시각)이 증빙이라 DB가 그 줄로 확인 메모를 만든다.
     금액이 다른 입금은 화면이 '금액이 다른 이유'를 이 칸(memo)으로 보내고, 5자 이상인지는 DB가 금액을 대조해 판정한다. */
  const memo = normalizeAdminUnpaidOptionalNote(formData.get('memo'), `"${BANK_DEPOSIT_MISMATCH_REASON_LABEL}"는 ${ADMIN_UNPAID_MEMO_MAX}자 안으로 적어주세요.`);
  if (!memo.ok) return { error: memo.error };

  const supabase = await createClient();
  const { data, error } = await supabase.rpc('admin_confirm_bank_deposit', {
    p_deposit_id: depositId,
    p_order_id: orderId,
    p_memo: memo.value,
  });
  if (error) {
    await recoverConfirmationEmailOnReplay(error.message, orderId);
    return { error: depositErrorMessage(error.message, DEPOSIT_CONFIRM_FAILED) };
  }

  revalidateUnpaidSurfaces(orderId);
  return finalizationResult(data, orderId, '입금 내역을 주문에 연결하고 결제완료로 확정했습니다.');
}

export async function ignoreBankDepositAction(
  _state: AdminUnpaidActionState,
  formData: FormData,
): Promise<AdminUnpaidActionState> {
  const denied = await requireStaffAction();
  if (denied) return denied;

  const depositId = String(formData.get('depositId') ?? '').trim();
  if (!depositId) return { error: '입금 내역을 찾을 수 없습니다.' };

  const reason = normalizeAdminUnpaidReason(
    formData.get('reason'),
    '보류 사유를 5자 이상 200자 이하로 남겨주세요. 반환 절차의 근거가 됩니다.',
  );
  if (!reason.ok) return { error: reason.error };

  const supabase = await createClient();
  const { error } = await supabase.rpc('admin_ignore_bank_deposit', {
    p_deposit_id: depositId,
    p_reason: reason.value,
  });
  if (error) return { error: depositErrorMessage(error.message, DEPOSIT_IGNORE_FAILED) };

  revalidatePath('/admin/sales/unpaid');
  return { message: '입금 내역을 목록에서 내렸습니다. 보류 사유와 입금 기록은 남습니다.' };
}
