import 'server-only';

import type { PaymentAttempt, PaymentGateway, RefundOutcome, ReconcileOutcome } from './gateway';

/**
 * 닫힌 주문 시도에 들어온 결제의 자동 마무리(2026-12-02, migration 20261202140000).
 *
 *  - 닫힌 결제창 결제: 재주문 등으로 이미 닫힌(canceled) 시도의 결제창에서 결제를 마치고 돌아온 경우. confirm은 승인하지 않는다.
 *    토스는 인증 뒤 10분 안에 승인하지 않은 결제를 EXPIRED로 끝낸다 — 그 뒤 조회해 '청구 없음'으로 닫는다.
 *  - 닫힌 시도의 승인(DONE): 결제 없이 닫힌 시도에 결제사 승인이 관측되면 돈은 들어왔는데 주문이 없다. 조회로 상점·주문·금액을
 *    대조한 뒤(게이트웨이 reconcile) 전액 취소하고 취소 뒤 조회로 확인한다(게이트웨이 refund). 사람 확인을 기다리지 않는다.
 *
 * 판정:
 *  - refunded: 결제사 승인을 찾아 전액 취소를 확인했다(또는 승인됐던 결제가 이미 전액 취소돼 있었다).
 *  - not_charged: 결제사에 승인된 결제가 없다(EXPIRED·ABORTED·없음·가상계좌 반납).
 *  - pending: 아직 결론을 낼 수 없다(인증 뒤 승인 대기 IN_PROGRESS·조회 일시 실패·취소 확인 미정) — 다음 재확인이 다시 본다.
 *  - needs_review: 결제사 응답이 이 시도와 맞지 않거나(상점·주문·금액) 취소가 거절됐다 — 사람이 볼 일이다(운영 알림).
 */
export type ClosedAttemptPaymentResolution = 'refunded' | 'not_charged' | 'pending' | 'needs_review';

export interface ClosedAttemptPaymentClaim {
  readonly attempt: PaymentAttempt;
  readonly paymentKey: string | null;
}

export interface ClosedAttemptPaymentSettlement {
  readonly status: string;
  readonly orderId: string;
  readonly transitioned: boolean;
}

export interface ClosedAttemptPaymentResult {
  readonly resolution: ClosedAttemptPaymentResolution;
  readonly reasonCode: string;
  readonly settlement: ClosedAttemptPaymentSettlement | null;
}

export interface ClosedAttemptPaymentDependencies {
  readonly gateway: Pick<PaymentGateway, 'reconcile' | 'refund'>;
  readonly settle: (input: {
    readonly attemptId: string;
    readonly status: ClosedAttemptPaymentResolution;
    readonly reasonCode: string;
    readonly paymentKey: string | null;
  }) => Promise<ClosedAttemptPaymentSettlement | null>;
}

/** 시도마다 고정된 취소 멱등키 — 웹훅·재확인 어느 경로든 같은 키라 취소가 두 번 나가지 않는다(토스는 같은 키의 첫 응답을 재생한다). */
export function closedAttemptRefundIdempotencyKey(attemptId: string): string {
  return `closed-attempt-refund:${attemptId}`;
}

const REFUND_REASON = '이미 닫힌 주문에 승인된 결제를 자동 취소합니다';
const REASON_CODE = /^[a-z0-9_]{1,80}$/;

function reason(code: string | undefined, fallback: string): string {
  return code && REASON_CODE.test(code) ? code : fallback;
}

function fromReconcile(outcome: ReconcileOutcome): { readonly resolution: ClosedAttemptPaymentResolution | 'approved' | 'already_canceled'; readonly reasonCode: string } {
  switch (outcome.outcome) {
    case 'approved':
      return { resolution: 'approved', reasonCode: reason(outcome.reasonCode, 'provider_approved') };
    // 승인 불성립(EXPIRED·ABORTED·부재·가상계좌 반납) — 이 주문으로 잡힌 돈이 없다.
    case 'declined':
      return { resolution: 'not_charged', reasonCode: reason(outcome.reasonCode, 'provider_not_charged') };
    // 승인됐던 결제가 이미 전액 취소돼 있다 — 우리 취소가 결과를 남기기 전에 끊겼거나 결제사에서 취소됐다. '청구 없음'으로 닫으면 청구 뒤
    // 환불된 사실이 원장에서 사라지므로 환불로 닫는다. 다만 가상계좌는 취소 뒤 은행 송금이 실패할 수 있어, 환불 경로의 확인(취소 전 조회의
    // 송금 실패 판정 — 이미 전액 취소면 결제사를 다시 부르지 않는다)을 거친다.
    case 'canceled':
      return { resolution: 'already_canceled', reasonCode: reason(outcome.reasonCode, 'provider_payment_canceled') };
    case 'needs_review':
      return { resolution: 'needs_review', reasonCode: reason(outcome.reasonCode, 'provider_needs_review') };
    // 인증 뒤 승인 대기·조회 일시 실패, 반납하지 못한 입금 대기 — 다음 재확인이 다시 본다.
    default:
      return { resolution: 'pending', reasonCode: reason(outcome.reasonCode, 'provider_pending') };
  }
}

function fromRefund(outcome: RefundOutcome): { readonly resolution: ClosedAttemptPaymentResolution; readonly reasonCode: string } {
  if (outcome.outcome === 'approved') return { resolution: 'refunded', reasonCode: reason(outcome.reasonCode, 'provider_refunded') };
  if (outcome.outcome === 'unknown') return { resolution: 'pending', reasonCode: reason(outcome.reasonCode, 'provider_refund_pending') };
  return { resolution: 'needs_review', reasonCode: reason(outcome.reasonCode, 'provider_refund_failed') };
}

export function createClosedAttemptPaymentResolver(dependencies: ClosedAttemptPaymentDependencies) {
  return async function resolveClosedAttemptPayment(claim: ClosedAttemptPaymentClaim): Promise<ClosedAttemptPaymentResult> {
    const { attempt } = claim;
    let paymentKey = claim.paymentKey;
    let verdict: { resolution: ClosedAttemptPaymentResolution; reasonCode: string };

    let inquired: ReconcileOutcome;
    try {
      // 저장된 결제 키는 힌트일 뿐이다 — 게이트웨이가 조회 응답이 이 시도(상점·주문)와 맞을 때만 쓴다. 입금 대기 가상계좌면 반납한다.
      inquired = await dependencies.gateway.reconcile(attempt, {
        ...(paymentKey ? { providerPaymentKey: paymentKey } : {}),
        releaseVirtualAccount: true,
      });
    } catch {
      inquired = { attemptId: attempt.id, provider: attempt.provider, outcome: 'unknown', reasonCode: 'provider_unavailable' };
    }
    const mapped = inquired.attemptId === attempt.id && inquired.provider === attempt.provider
      ? fromReconcile(inquired)
      : { resolution: 'needs_review' as const, reasonCode: 'provider_identity_mismatch' };
    const inquiredKey = inquired.evidence?.providerPaymentKey;
    if (inquiredKey) paymentKey = inquiredKey;

    const mappedResolution = mapped.resolution;
    if (mappedResolution === 'approved' || mappedResolution === 'already_canceled') {
      if (!inquiredKey) {
        verdict = { resolution: 'needs_review', reasonCode: 'provider_payment_key_missing' };
      } else {
        let refund: RefundOutcome;
        try {
          refund = await dependencies.gateway.refund({
            attempt,
            idempotencyKey: closedAttemptRefundIdempotencyKey(attempt.id),
            amount: attempt.amount,
            reason: REFUND_REASON,
            providerPaymentKey: inquiredKey,
          });
        } catch {
          refund = { attemptId: attempt.id, provider: attempt.provider, outcome: 'unknown', reasonCode: 'provider_unavailable' };
        }
        verdict = refund.attemptId === attempt.id && refund.provider === attempt.provider
          ? fromRefund(refund)
          : { resolution: 'needs_review', reasonCode: 'provider_identity_mismatch' };
      }
    } else {
      verdict = { resolution: mappedResolution, reasonCode: mapped.reasonCode };
    }

    if (verdict.resolution === 'refunded') {
      console.warn(`[payments/goods] closed attempt payment refunded (attempt:${attempt.id})`);
    } else if (verdict.resolution === 'needs_review') {
      console.error(`[payments/goods] closed attempt payment needs review (attempt:${attempt.id}, reason:${verdict.reasonCode})`);
    }
    const settlement = await dependencies.settle({
      attemptId: attempt.id,
      status: verdict.resolution,
      reasonCode: verdict.reasonCode,
      paymentKey,
    });
    return { ...verdict, settlement };
  };
}

interface RpcClient {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { message?: string } | null }>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAYMENT_KEY = /^[\x21-\x7e]{1,200}$/;

function parseAttempt(value: unknown): PaymentAttempt | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (
    row.provider !== 'toss' || row.purpose !== 'order' || typeof row.id !== 'string' || !UUID.test(row.id)
    || typeof row.ref_id !== 'string' || !UUID.test(row.ref_id) || !Number.isSafeInteger(row.amount) || (row.amount as number) <= 0
    || typeof row.currency !== 'string' || typeof row.idempotency_key !== 'string' || typeof row.provider_order_id !== 'string'
    || typeof row.provider_product_code !== 'string' || typeof row.expires_at !== 'string'
  ) {
    return null;
  }
  return {
    id: row.id,
    provider: 'toss',
    purpose: 'order',
    refId: row.ref_id,
    amount: row.amount as number,
    currency: row.currency,
    idempotencyKey: row.idempotency_key,
    providerOrderId: row.provider_order_id,
    providerProductCode: row.provider_product_code,
    expiresAt: row.expires_at,
  };
}

export function parseClosedAttemptPaymentClaim(value: unknown): ClosedAttemptPaymentClaim | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const attempt = parseAttempt(record.attempt);
  if (!attempt) return null;
  const paymentKey = typeof record.paymentKey === 'string' && PAYMENT_KEY.test(record.paymentKey) ? record.paymentKey : null;
  return { attempt, paymentKey };
}

function parseSettlement(value: unknown): ClosedAttemptPaymentSettlement | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (typeof row.status !== 'string' || typeof row.orderId !== 'string' || !UUID.test(row.orderId) || typeof row.transitioned !== 'boolean') {
    return null;
  }
  return { status: row.status, orderId: row.orderId, transitioned: row.transitioned };
}

/** service_role RPC(관측 남기기·처리 차례 잡기·결과 남기기). 결제사 조회·취소는 호출자가 고른 게이트웨이가 한다. */
export function createClosedAttemptPaymentRepository(client: RpcClient) {
  return {
    async note(input: { readonly attemptId: string; readonly paymentKey: string | null; readonly detectedVia: 'callback' | 'webhook' }) {
      const { data, error } = await client.rpc('service_note_closed_attempt_payment', {
        p_attempt_id: input.attemptId,
        p_payment_key: input.paymentKey && PAYMENT_KEY.test(input.paymentKey) ? input.paymentKey : null,
        p_detected_via: input.detectedVia,
      });
      if (error) throw new Error('closed_attempt_payment_note_failed');
      return typeof data === 'string' ? data : 'not_applicable';
    },
    async claim(attemptId: string): Promise<ClosedAttemptPaymentClaim | null> {
      const { data, error } = await client.rpc('service_claim_closed_attempt_payment', { p_attempt_id: attemptId });
      if (error) throw new Error('closed_attempt_payment_claim_failed');
      if (data === null) return null;
      const claim = parseClosedAttemptPaymentClaim(data);
      if (!claim) throw new Error('closed_attempt_payment_claim_invalid');
      return claim;
    },
    async claimDue(limit: number): Promise<ClosedAttemptPaymentClaim[]> {
      const { data, error } = await client.rpc('service_claim_due_closed_attempt_payments', { p_limit: limit });
      if (error || !Array.isArray(data)) throw new Error('closed_attempt_payment_claim_failed');
      return data.map(parseClosedAttemptPaymentClaim).filter((claim): claim is ClosedAttemptPaymentClaim => claim !== null);
    },
    /** 보내지 못한 자동 환불 안내 메일(환불 뒤 3일 안). 고르는 순간 시도 시각이 남아 10분 안에 다시 뽑히지 않는다. */
    async claimRefundNotices(limit: number): Promise<Array<{ readonly attemptId: string; readonly orderId: string }>> {
      const { data, error } = await client.rpc('service_claim_closed_attempt_refund_notices', { p_limit: limit });
      if (error || !Array.isArray(data)) throw new Error('closed_attempt_refund_notice_claim_failed');
      return data.flatMap((row: unknown) => {
        const record = row as Record<string, unknown> | null;
        return record && typeof record.attemptId === 'string' && UUID.test(record.attemptId)
          && typeof record.orderId === 'string' && UUID.test(record.orderId)
          ? [{ attemptId: record.attemptId, orderId: record.orderId }] : [];
      });
    },
    async markRefundNotified(attemptId: string): Promise<void> {
      const { error } = await client.rpc('service_mark_closed_attempt_refund_notified', { p_attempt_id: attemptId });
      if (error) throw new Error('closed_attempt_refund_notice_mark_failed');
    },
    async settle(input: {
      readonly attemptId: string;
      readonly status: ClosedAttemptPaymentResolution;
      readonly reasonCode: string;
      readonly paymentKey: string | null;
    }): Promise<ClosedAttemptPaymentSettlement | null> {
      const { data, error } = await client.rpc('service_settle_closed_attempt_payment', {
        p_attempt_id: input.attemptId,
        p_status: input.status,
        p_reason: input.reasonCode,
        p_payment_key: input.paymentKey,
      });
      if (error) throw new Error('closed_attempt_payment_settle_failed');
      return data === null ? null : parseSettlement(data);
    },
  };
}
