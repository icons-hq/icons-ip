import { describe, expect, it, vi } from 'vitest';
import type { PaymentAttempt, RefundOutcome, ReconcileOutcome } from './gateway';
import {
  closedAttemptRefundIdempotencyKey,
  createClosedAttemptPaymentRepository,
  createClosedAttemptPaymentResolver,
  parseClosedAttemptPaymentClaim,
} from './goods-closed-attempt-payments.server';

const attempt: PaymentAttempt = {
  id: 'c1000000-0000-4000-8000-000000000001',
  provider: 'toss',
  purpose: 'order',
  refId: 'c2000000-0000-4000-8000-000000000001',
  amount: 104000,
  currency: 'KRW',
  idempotencyKey: 'goods:c1',
  providerOrderId: 'Oc100000000004000800000000000001',
  providerProductCode: 'Pc100000000004000800000000000001',
  expiresAt: '2026-12-02T02:13:30.000Z',
};
const reconciled = (outcome: ReconcileOutcome['outcome'], extra: Partial<ReconcileOutcome> = {}): ReconcileOutcome => ({
  attemptId: attempt.id, provider: 'toss', outcome, ...extra,
});
const refunded = (outcome: RefundOutcome['outcome'], extra: Partial<RefundOutcome> = {}): RefundOutcome => ({
  attemptId: attempt.id, provider: 'toss', outcome, ...extra,
});

function harness(reconcile: () => Promise<ReconcileOutcome>, refund: () => Promise<RefundOutcome> = async () => refunded('approved')) {
  const gateway = { reconcile: vi.fn(reconcile), refund: vi.fn(refund) };
  const settle = vi.fn(async (input: { status: string }) => ({ status: input.status, orderId: attempt.refId, transitioned: true }));
  return { gateway, settle, resolve: createClosedAttemptPaymentResolver({ gateway, settle }) };
}

describe('닫힌 시도의 결제 마무리', () => {
  it('결제사 승인이 확인되면 같은 결제 키로 전액 취소하고 환불로 닫는다(사람 확인 없음)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { gateway, settle, resolve } = harness(async () => reconciled('approved', { reasonCode: 'provider_reconciled_approved', evidence: { providerPaymentKey: 'pk-done' } }));
    const result = await resolve({ attempt, paymentKey: 'pk-hint' });
    expect(gateway.reconcile).toHaveBeenCalledWith(attempt, { providerPaymentKey: 'pk-hint', releaseVirtualAccount: true });
    expect(gateway.refund).toHaveBeenCalledWith({
      attempt,
      idempotencyKey: closedAttemptRefundIdempotencyKey(attempt.id),
      amount: attempt.amount,
      reason: expect.any(String),
      providerPaymentKey: 'pk-done',
    });
    expect(closedAttemptRefundIdempotencyKey(attempt.id)).toBe(`closed-attempt-refund:${attempt.id}`);
    expect(settle).toHaveBeenCalledWith({ attemptId: attempt.id, status: 'refunded', reasonCode: expect.any(String), paymentKey: 'pk-done' });
    expect(result.resolution).toBe('refunded');
    warn.mockRestore();
  });

  it('승인됐던 결제가 이미 전액 취소돼 있으면(우리 취소 뒤 끊김 등) 환불 경로로 확인해 환불로 닫는다', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { gateway, settle, resolve } = harness(
      async () => reconciled('canceled', { reasonCode: 'provider_payment_canceled', evidence: { providerPaymentKey: 'pk-c' } }),
      async () => refunded('approved', { reasonCode: 'provider_already_fully_canceled' }),
    );
    expect((await resolve({ attempt, paymentKey: null })).resolution).toBe('refunded');
    // 환불 경로는 취소 전 조회에서 이미 전액 취소면 결제사를 다시 부르지 않고 성공으로 수렴한다(가상계좌 송금 실패는 거른다).
    expect(gateway.refund).toHaveBeenCalledWith(expect.objectContaining({ providerPaymentKey: 'pk-c', idempotencyKey: closedAttemptRefundIdempotencyKey(attempt.id) }));
    expect(settle).toHaveBeenCalledWith(expect.objectContaining({ status: 'refunded', reasonCode: 'provider_already_fully_canceled', paymentKey: 'pk-c' }));
    warn.mockRestore();
  });

  it('이미 취소된 가상계좌의 은행 송금이 실패했으면 환불로 닫지 않고 needs_review다', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { resolve } = harness(
      async () => reconciled('canceled', { evidence: { providerPaymentKey: 'pk-va' } }),
      async () => refunded('needs_review', { reasonCode: 'provider_refund_failed' }),
    );
    expect((await resolve({ attempt, paymentKey: null })).resolution).toBe('needs_review');
    error.mockRestore();
  });

  it.each([
    ['declined', 'provider_payment_expired'],
    ['declined', 'provider_payment_absent'],
    ['declined', 'provider_virtual_account_canceled'],
  ] as const)('조회가 %s(%s)이면 취소하지 않고 청구 없음으로 닫는다', async (outcome, reasonCode) => {
    const { gateway, settle, resolve } = harness(async () => reconciled(outcome, { reasonCode }));
    const result = await resolve({ attempt, paymentKey: null });
    expect(gateway.reconcile).toHaveBeenCalledWith(attempt, { releaseVirtualAccount: true });
    expect(gateway.refund).not.toHaveBeenCalled();
    expect(settle).toHaveBeenCalledWith(expect.objectContaining({ status: 'not_charged', reasonCode }));
    expect(result.resolution).toBe('not_charged');
  });

  it.each(['unknown', 'awaiting_deposit'] as const)('조회가 %s면 다음 재확인으로 미룬다', async (outcome) => {
    const { gateway, settle, resolve } = harness(async () => reconciled(outcome, { reasonCode: 'provider_payment_in_progress' }));
    expect((await resolve({ attempt, paymentKey: 'pk' })).resolution).toBe('pending');
    expect(gateway.refund).not.toHaveBeenCalled();
    expect(settle).toHaveBeenCalledWith(expect.objectContaining({ status: 'pending' }));
  });

  it('조회가 예외로 끝나면 미룬다(돈은 움직이지 않는다)', async () => {
    const { gateway, resolve } = harness(async () => { throw new Error('network'); });
    expect((await resolve({ attempt, paymentKey: null })).resolution).toBe('pending');
    expect(gateway.refund).not.toHaveBeenCalled();
  });

  it('조회가 사람 확인(상점·주문·금액 불일치 등)이면 취소하지 않고 needs_review다', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { gateway, resolve } = harness(async () => reconciled('needs_review', { reasonCode: 'provider_identity_mismatch' }));
    expect((await resolve({ attempt, paymentKey: 'pk' })).resolution).toBe('needs_review');
    expect(gateway.refund).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it('다른 시도의 결과가 돌아오면 needs_review다', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { gateway, resolve } = harness(async () => ({ ...reconciled('approved', { evidence: { providerPaymentKey: 'pk' } }), attemptId: 'other' }));
    expect((await resolve({ attempt, paymentKey: 'pk' })).resolution).toBe('needs_review');
    expect(gateway.refund).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it('승인인데 결제 키가 없으면 취소하지 않고 needs_review다', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { gateway, resolve } = harness(async () => reconciled('approved'));
    expect((await resolve({ attempt, paymentKey: null })).resolution).toBe('needs_review');
    expect(gateway.refund).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it.each([
    ['unknown', 'pending'],
    ['needs_review', 'needs_review'],
    ['declined', 'needs_review'],
  ] as const)('취소 결과가 %s면 %s로 남긴다', async (refundOutcome, resolution) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { resolve } = harness(
      async () => reconciled('approved', { evidence: { providerPaymentKey: 'pk-done' } }),
      async () => refunded(refundOutcome, { reasonCode: 'provider_cancel_rejected' }),
    );
    expect((await resolve({ attempt, paymentKey: null })).resolution).toBe(resolution);
    error.mockRestore();
  });

  it('취소가 예외로 끝나면 미룬다 — 같은 멱등키로 다시 시도한다', async () => {
    const { gateway, resolve } = harness(
      async () => reconciled('approved', { evidence: { providerPaymentKey: 'pk-done' } }),
      async () => { throw new Error('timeout'); },
    );
    expect((await resolve({ attempt, paymentKey: null })).resolution).toBe('pending');
    expect(gateway.refund).toHaveBeenCalledTimes(1);
  });
});

describe('저장소 RPC', () => {
  const attemptRow = {
    id: attempt.id, provider: 'toss', purpose: 'order', ref_id: attempt.refId, amount: attempt.amount, currency: 'KRW',
    idempotency_key: attempt.idempotencyKey, provider_order_id: attempt.providerOrderId,
    provider_product_code: attempt.providerProductCode, expires_at: attempt.expiresAt,
  };

  it('처리 차례(시도·결제 키)를 좁혀 읽고, 형식이 다른 결제 키는 버린다', () => {
    expect(parseClosedAttemptPaymentClaim({ attempt: attemptRow, paymentKey: 'pk-1' })).toEqual({ attempt, paymentKey: 'pk-1' });
    expect(parseClosedAttemptPaymentClaim({ attempt: attemptRow, paymentKey: 'bad key' })).toEqual({ attempt, paymentKey: null });
    expect(parseClosedAttemptPaymentClaim({ attempt: { ...attemptRow, purpose: 'ticket' }, paymentKey: 'pk' })).toBeNull();
    expect(parseClosedAttemptPaymentClaim({ attempt: { ...attemptRow, amount: 0 }, paymentKey: 'pk' })).toBeNull();
  });

  it('service RPC 이름·인자를 지킨다', async () => {
    const rpc = vi.fn(async (name: string) => ({
      data: name === 'service_note_closed_attempt_payment' ? 'detected'
        : name === 'service_claim_closed_attempt_payment' ? { attempt: attemptRow, paymentKey: 'pk' }
          : name === 'service_claim_due_closed_attempt_payments' ? [{ attempt: attemptRow, paymentKey: null }, { attempt: { bad: true } }]
            : { status: 'refunded', orderId: attempt.refId, transitioned: true },
      error: null,
    }));
    const repository = createClosedAttemptPaymentRepository({ rpc });
    expect(await repository.note({ attemptId: attempt.id, paymentKey: 'pk', detectedVia: 'callback' })).toBe('detected');
    expect(rpc).toHaveBeenLastCalledWith('service_note_closed_attempt_payment', { p_attempt_id: attempt.id, p_payment_key: 'pk', p_detected_via: 'callback' });
    expect(await repository.claim(attempt.id)).toEqual({ attempt, paymentKey: 'pk' });
    expect(await repository.claimDue(5)).toEqual([{ attempt, paymentKey: null }]);
    expect(rpc).toHaveBeenLastCalledWith('service_claim_due_closed_attempt_payments', { p_limit: 5 });
    expect(await repository.settle({ attemptId: attempt.id, status: 'refunded', reasonCode: 'provider_refunded', paymentKey: 'pk' }))
      .toEqual({ status: 'refunded', orderId: attempt.refId, transitioned: true });
    expect(rpc).toHaveBeenLastCalledWith('service_settle_closed_attempt_payment', { p_attempt_id: attempt.id, p_status: 'refunded', p_reason: 'provider_refunded', p_payment_key: 'pk' });
  });

  it('자동 환불 안내 메일 재시도 대상을 좁혀 읽고 보냄을 남긴다', async () => {
    const rpc = vi.fn(async (name: string) => ({
      data: name === 'service_claim_closed_attempt_refund_notices'
        ? [{ attemptId: attempt.id, orderId: attempt.refId }, { attemptId: 'bad', orderId: attempt.refId }]
        : true,
      error: null,
    }));
    const repository = createClosedAttemptPaymentRepository({ rpc });
    expect(await repository.claimRefundNotices(10)).toEqual([{ attemptId: attempt.id, orderId: attempt.refId }]);
    expect(rpc).toHaveBeenLastCalledWith('service_claim_closed_attempt_refund_notices', { p_limit: 10 });
    await repository.markRefundNotified(attempt.id);
    expect(rpc).toHaveBeenLastCalledWith('service_mark_closed_attempt_refund_notified', { p_attempt_id: attempt.id });
  });

  it('RPC 오류는 throw한다(호출자가 재전송·다음 회차로 남긴다)', async () => {
    const repository = createClosedAttemptPaymentRepository({ rpc: async () => ({ data: null, error: { message: 'x' } }) });
    await expect(repository.note({ attemptId: attempt.id, paymentKey: null, detectedVia: 'webhook' })).rejects.toThrow();
    await expect(repository.claim(attempt.id)).rejects.toThrow();
    await expect(repository.claimDue(5)).rejects.toThrow();
    await expect(repository.settle({ attemptId: attempt.id, status: 'pending', reasonCode: 'x', paymentKey: null })).rejects.toThrow();
  });
});
