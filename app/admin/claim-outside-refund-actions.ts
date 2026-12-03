'use server';

import { revalidatePath } from 'next/cache';
import { requireAdminActionAccess } from '@/lib/admin/action-access.server';
import { adminClaimBasePath } from '@/lib/admin/claims';
import {
  claimOutsideRefundDoneMessage,
  claimOutsideRefundDraftProblem,
  claimOutsideRefundErrorMessage,
  CLAIM_OUTSIDE_REFUND_UNKNOWN_ERROR,
  isClaimOutsideRefundChannel,
  kstDateString,
} from '@/lib/admin/claim-outside-refund';
import { refundTransferExportCaller } from '@/lib/admin/list-export-refund-transfers.server';
import { ADMIN_SALES_ACCESS_DENIED } from '@/lib/admin/vocabulary';
import { inspectClaimOutsideRefund } from '@/lib/orders/claim-outside-refund.server';
import { createClient } from '@/lib/supabase/server';
import { createServiceClient } from '@/lib/supabase/service';
import { isUuid } from '@/lib/uuid';

export type ClaimOutsideRefundResult =
  | { ok: true; message: string }
  /** uncertain: 기록됐는지 모른다(응답을 못 받음). 화면은 같은 내용으로만 다시 확인하게 한다 — DB가 끝난 요청은 같은 결과를 돌려준다. */
  | { ok: false; error: string; uncertain?: boolean };

function refresh(claimId: string, orderId: string) {
  revalidatePath(adminClaimBasePath('cancel'));
  revalidatePath(`${adminClaimBasePath('cancel')}/${claimId}`);
  revalidatePath('/admin/sales/orders');
  revalidatePath(`/admin/sales/orders/${orderId}`);
  revalidatePath('/admin/sales/dispatch');
  revalidatePath(`/orders/${orderId}`);
  revalidatePath('/orders');
}

/**
 * 결제사 밖 환불로 취소 완료(ADR-0055). 결제 담당(sales.manage 결제 권한 — DB가 로그인 세션으로 다시 판정)만 쓴다.
 * 1) 서버가 토스를 조회만 해 결제가 완료이고 잔액이 결제액 그대로인지 확인한다(이미 일부라도 환불됐으면 멈춘다).
 * 2) service_role 전용 DB 함수가 같은 값을 잠금 아래 원장과 다시 대조하고, 주문 취소·재고 복원·환불 원장(결제사 밖 환불)·감사·구매자 알림을
 *    한 트랜잭션에서 한다. 토스 결제는 취소하지 않는다.
 */
export async function completeClaimOutsideRefundAction(input: {
  claimId: unknown; orderId: unknown; channel: unknown; transferredOn: unknown; evidence: unknown;
}): Promise<ClaimOutsideRefundResult> {
  const claimId = typeof input?.claimId === 'string' && isUuid(input.claimId) ? input.claimId.toLowerCase() : null;
  const orderId = typeof input?.orderId === 'string' && isUuid(input.orderId) ? input.orderId.toLowerCase() : null;
  const auth = await requireAdminActionAccess(claimId ? `${adminClaimBasePath('cancel')}/${claimId}` : adminClaimBasePath('cancel'), {
    capability: 'sales.manage',
  });
  if (!auth?.user) return { ok: false, error: ADMIN_SALES_ACCESS_DENIED };
  if (!claimId || !orderId) return { ok: false, error: '요청을 찾지 못했습니다. 화면을 새로고침한 뒤 다시 시도해주세요.' };

  const draft = {
    channel: typeof input.channel === 'string' ? input.channel : '',
    transferredOn: typeof input.transferredOn === 'string' ? input.transferredOn : '',
    evidence: typeof input.evidence === 'string' ? input.evidence : '',
  };
  const problem = claimOutsideRefundDraftProblem(draft, kstDateString(new Date()));
  if (problem || !isClaimOutsideRefundChannel(draft.channel)) return { ok: false, error: problem ?? claimOutsideRefundErrorMessage('outside_refund_channel_invalid') };
  const channel = draft.channel;

  // 결제사 증거: 토스를 조회만 한다. 이 단계에서 멈추면 아무것도 기록하지 않았다.
  const evidence = await inspectClaimOutsideRefund(claimId);
  if (!evidence.ok) {
    // 앞서 누른 기록이 이미 끝냈다(응답을 못 받은 재시도) — 성공으로 알린다.
    if (evidence.code === 'outside_refund_already_recorded') return { ok: true, message: claimOutsideRefundDoneMessage(channel, true) };
    return { ok: false, error: claimOutsideRefundErrorMessage(evidence.code) };
  }

  // DB 함수는 service_role 전용이다. 운영자 신원(사용자·세션)은 서버가 로그인 세션에서 증명해 넘기고, DB가 결제 담당인지 다시 판정한다.
  let caller: Awaited<ReturnType<typeof refundTransferExportCaller>>;
  try {
    caller = await refundTransferExportCaller(await createClient(), auth.user.id);
  } catch {
    return { ok: false, error: claimOutsideRefundErrorMessage('outside_refund_auth_changed') };
  }

  let data: unknown;
  try {
    const result = await createServiceClient().rpc('service_complete_order_claim_outside_refund', {
      p_claim_id: claimId,
      p_channel: channel,
      p_transferred_on: draft.transferredOn,
      p_evidence: draft.evidence.trim(),
      p_observed_status: evidence.observedStatus,
      p_observed_balance: evidence.observedBalance,
      p_actor_id: caller.actorId,
      p_session_id: caller.sessionId,
    });
    if (result.error) {
      refresh(claimId, orderId);
      // PostgREST·DB가 코드(SQLSTATE·PGRST)를 붙여 거절했으면 트랜잭션이 되돌려진 것이 확실하다. 코드가 없으면(연결 실패 등) 응답을
      // 받지 못한 것이라 기록됐는지 모른다.
      const definite = typeof result.error.code === 'string' && result.error.code.length > 0;
      return definite
        ? { ok: false, error: claimOutsideRefundErrorMessage(result.error.message) }
        : { ok: false, error: CLAIM_OUTSIDE_REFUND_UNKNOWN_ERROR, uncertain: true };
    }
    data = result.data;
  } catch {
    refresh(claimId, orderId);
    return { ok: false, error: CLAIM_OUTSIDE_REFUND_UNKNOWN_ERROR, uncertain: true };
  }
  refresh(claimId, orderId);
  const row = data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : null;
  if (!row || row.state !== 'completed') return { ok: false, error: CLAIM_OUTSIDE_REFUND_UNKNOWN_ERROR, uncertain: true };
  return { ok: true, message: claimOutsideRefundDoneMessage(channel, row.replayed === true) };
}
