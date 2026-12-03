import 'server-only';

import type { PaymentBalanceInspection } from '../payments/gateway';
import { getPaymentGateway } from '../payments/runtime-gateway';
import { isVirtualAccountRefundAccountReviewCode } from '../payments/virtual-account-refund-account';
import { createServiceClient } from '../supabase/service';
import { createRuntimeAttemptPaymentGateway } from '../subscriptions/payment-dispatch.server';
import { loadTossAttempt } from './partial-cancellation-orchestrator.server';

/*
 * 결제사 밖 환불의 결제사 증거(ADR-0055). 토스를 조회만 한다(취소를 발행하지 않는다). 결제가 완료(DONE)이고 잔액이 결제액 그대로이며
 * 취소 기록이 없는 가상계좌 결제일 때만 '결제사에서는 한 푼도 환불되지 않았다'로 본다. DB 함수가 같은 값을 원장 금액과 잠금 아래 다시 대조한다.
 */

export interface ClaimOutsideRefundPayment {
  paymentId: string;
  amount: number;
  paymentKey: string;
}

export interface ClaimOutsideRefundTarget {
  claimType: string;
  stage: string;
  heldFrom: string | null;
  lastErrorCode: string | null;
  /** 끝난 요청의 환불 수단(환불 기록). 결제사 밖 기록으로 끝났는지, 토스 등 다른 길로 끝났는지 가른다. */
  completedRefundMethod: string | null;
  /** 살아 있는(실패 아님) 결제가 토스 결제완료 하나일 때만 값이 있다. */
  payment: ClaimOutsideRefundPayment | null;
}

export type ClaimOutsideRefundEvidence =
  | { ok: true; amount: number; observedStatus: 'DONE'; observedBalance: number }
  /** 앞서 누른 기록이 이미 이 요청을 끝냈다(응답을 못 받은 재시도) — 성공으로 알린다. */
  | { ok: false; code: 'outside_refund_already_recorded' }
  | { ok: false; code: 'cancellation_request_not_found' | 'outside_refund_completed_otherwise' | 'outside_refund_claim_not_needs_review'
    | 'outside_refund_hold_required' | 'outside_refund_payment_unsupported'
    | 'outside_refund_provider_moved' | 'provider_unavailable' | 'provider_mismatch' | 'local_state_unavailable' };

export interface ClaimOutsideRefundDependencies {
  load(claimId: string): Promise<ClaimOutsideRefundTarget | null>;
  inspect(payment: ClaimOutsideRefundPayment): Promise<PaymentBalanceInspection>;
}

function createDefaultDependencies(): ClaimOutsideRefundDependencies {
  const service = createServiceClient();
  return {
    async load(claimId) {
      const { data: claim, error } = await service
        .from('order_cancellation_requests')
        .select('id,order_id,claim_type,stage,held_from,last_error_code')
        .eq('id', claimId)
        .maybeSingle();
      if (error) throw new Error('outside refund claim lookup failed');
      if (!claim) return null;
      const row = claim as Record<string, unknown>;
      if (typeof row.order_id !== 'string' || typeof row.claim_type !== 'string' || typeof row.stage !== 'string') {
        throw new Error('invalid outside refund claim');
      }
      const { data: payments, error: paymentError } = await service
        .from('payments')
        .select('id,provider,status,amount,payment_key')
        .eq('purpose', 'order')
        .eq('ref_id', row.order_id)
        .neq('status', 'failed');
      if (paymentError) throw new Error('outside refund payment lookup failed');
      let completedRefundMethod: string | null = null;
      if (row.stage === 'completed') {
        const { data: refunds, error: refundError } = await service
          .from('refunds')
          .select('method')
          .eq('cancellation_request_id', claimId);
        if (refundError) throw new Error('outside refund ledger lookup failed');
        const methods = ((refunds ?? []) as Array<Record<string, unknown>>).map((refund) => refund.method);
        completedRefundMethod = methods.includes('outside_provider')
          ? 'outside_provider'
          : (methods.find((method): method is string => typeof method === 'string') ?? null);
      }
      const live = (payments ?? []) as Array<Record<string, unknown>>;
      const only = live.length === 1 ? live[0] : null;
      const payment = only && only.provider === 'toss' && only.status === 'paid' && typeof only.id === 'string'
        && typeof only.amount === 'number' && Number.isSafeInteger(only.amount) && only.amount > 0
        && typeof only.payment_key === 'string' && only.payment_key
        ? { paymentId: only.id, amount: only.amount, paymentKey: only.payment_key }
        : null;
      return {
        claimType: row.claim_type,
        stage: row.stage,
        heldFrom: typeof row.held_from === 'string' ? row.held_from : null,
        lastErrorCode: typeof row.last_error_code === 'string' ? row.last_error_code : null,
        completedRefundMethod,
        payment,
      };
    },
    async inspect({ paymentId, amount, paymentKey }) {
      const attempt = await loadTossAttempt(service, paymentId, amount);
      const gateway = createRuntimeAttemptPaymentGateway(service, 'toss', getPaymentGateway('toss'));
      if (!gateway.inspectBalance) return { kind: 'not_supported' };
      return gateway.inspectBalance(attempt, paymentKey);
    },
  };
}

export async function inspectClaimOutsideRefund(
  claimId: string,
  provided?: ClaimOutsideRefundDependencies,
): Promise<ClaimOutsideRefundEvidence> {
  let dependencies: ClaimOutsideRefundDependencies;
  let target: ClaimOutsideRefundTarget | null;
  try {
    dependencies = provided ?? createDefaultDependencies();
    target = await dependencies.load(claimId);
  } catch {
    return { ok: false, code: 'local_state_unavailable' };
  }
  if (!target) return { ok: false, code: 'cancellation_request_not_found' };
  // 끝난 요청: 앞서 누른 기록이 끝냈으면(응답을 못 받은 재시도) 성공, 토스 환불 등 다른 길로 끝났으면 밖으로 보낸 돈이 이중 지급일 수 있다.
  if (target.stage === 'completed') {
    return { ok: false, code: target.completedRefundMethod === 'outside_provider' ? 'outside_refund_already_recorded' : 'outside_refund_completed_otherwise' };
  }
  const fromStage = target.stage === 'on_hold' ? target.heldFrom : target.stage;
  if (target.claimType !== 'cancel' || fromStage !== 'needs_review' || !isVirtualAccountRefundAccountReviewCode(target.lastErrorCode)) {
    return { ok: false, code: 'outside_refund_claim_not_needs_review' };
  }
  // 보류 전에는 고객 계좌 입력에 따른 토스 자동 환불이 살아 있다 — 토스를 조회하기 전에 먼저 보류하게 한다(DB도 같은 판정).
  if (target.stage !== 'on_hold') return { ok: false, code: 'outside_refund_hold_required' };
  if (!target.payment) return { ok: false, code: 'outside_refund_payment_unsupported' };
  let inspection: PaymentBalanceInspection;
  try {
    inspection = await dependencies.inspect(target.payment);
  } catch {
    return { ok: false, code: 'provider_unavailable' };
  }
  if (inspection.kind === 'unavailable') return { ok: false, code: 'provider_unavailable' };
  if (inspection.kind !== 'ok') return { ok: false, code: 'provider_mismatch' };
  if (inspection.virtualAccount !== true) return { ok: false, code: 'outside_refund_payment_unsupported' };
  if (inspection.status !== 'DONE' || inspection.balanceAmount !== target.payment.amount || inspection.lastCancel !== null) {
    return { ok: false, code: 'outside_refund_provider_moved' };
  }
  return { ok: true, amount: target.payment.amount, observedStatus: 'DONE', observedBalance: inspection.balanceAmount };
}
