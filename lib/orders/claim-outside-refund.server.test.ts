import { describe, expect, it, vi } from 'vitest';
import type { PaymentBalanceInspection } from '../payments/gateway';
import { inspectClaimOutsideRefund, type ClaimOutsideRefundDependencies, type ClaimOutsideRefundTarget } from './claim-outside-refund.server';

const CLAIM_ID = 'd6610000-0000-4000-8000-000000000001';
const payment = { paymentId: 'd6610000-0000-4000-8000-000000000002', amount: 330500, paymentKey: 'icons-test-key' };
const target: ClaimOutsideRefundTarget = {
  claimType: 'cancel', stage: 'on_hold', heldFrom: 'needs_review', lastErrorCode: 'provider_refund_account_invalid', completedRefundMethod: null, payment,
};
const untouched: PaymentBalanceInspection = { kind: 'ok', status: 'DONE', balanceAmount: 330500, lastCancel: null, virtualAccount: true };

function deps(overrides: { target?: ClaimOutsideRefundTarget | null; inspection?: PaymentBalanceInspection; inspectError?: boolean; loadError?: boolean } = {}) {
  const inspect = vi.fn(async () => {
    if (overrides.inspectError) throw new Error('network');
    return overrides.inspection ?? untouched;
  });
  const dependencies: ClaimOutsideRefundDependencies = {
    load: vi.fn(async () => {
      if (overrides.loadError) throw new Error('db');
      return overrides.target === undefined ? target : overrides.target;
    }),
    inspect,
  };
  return { dependencies, inspect };
}

describe('결제사 밖 환불의 토스 조회 증거', () => {
  it('완료·잔액 그대로·취소 기록 없음인 가상계좌 결제만 증거로 넘긴다', async () => {
    const { dependencies, inspect } = deps();
    expect(await inspectClaimOutsideRefund(CLAIM_ID, dependencies)).toEqual({ ok: true, amount: 330500, observedStatus: 'DONE', observedBalance: 330500 });
    expect(inspect).toHaveBeenCalledWith(payment);
  });

  it('토스에서 일부라도 환불됐거나 완료가 아니면 움직인 것으로 본다', async () => {
    for (const inspection of [
      { ...untouched, balanceAmount: 300000 },
      { ...untouched, status: 'PARTIAL_CANCELED' },
      { ...untouched, status: 'CANCELED', balanceAmount: 0 },
      { ...untouched, lastCancel: { cancelAmount: 1, transactionKey: 'TX' } },
    ] as PaymentBalanceInspection[]) {
      expect(await inspectClaimOutsideRefund(CLAIM_ID, deps({ inspection }).dependencies)).toEqual({ ok: false, code: 'outside_refund_provider_moved' });
    }
  });

  it('가상계좌가 아니거나 결제 대조가 어긋나면 받지 않는다', async () => {
    expect(await inspectClaimOutsideRefund(CLAIM_ID, deps({ inspection: { ...untouched, virtualAccount: false } }).dependencies))
      .toEqual({ ok: false, code: 'outside_refund_payment_unsupported' });
    expect(await inspectClaimOutsideRefund(CLAIM_ID, deps({ inspection: { kind: 'mismatch' } }).dependencies))
      .toEqual({ ok: false, code: 'provider_mismatch' });
    expect(await inspectClaimOutsideRefund(CLAIM_ID, deps({ inspection: { kind: 'unavailable' } }).dependencies))
      .toEqual({ ok: false, code: 'provider_unavailable' });
    expect(await inspectClaimOutsideRefund(CLAIM_ID, deps({ inspectError: true }).dependencies))
      .toEqual({ ok: false, code: 'provider_unavailable' });
  });

  it('대상이 아닌 요청은 토스를 부르지 않는다', async () => {
    for (const [override, code] of [
      [{ ...target, stage: 'processing', heldFrom: null }, 'outside_refund_claim_not_needs_review'],
      [{ ...target, heldFrom: 'processing' }, 'outside_refund_claim_not_needs_review'],
      [{ ...target, lastErrorCode: 'provider_unavailable' }, 'outside_refund_claim_not_needs_review'],
      [{ ...target, claimType: 'return' }, 'outside_refund_claim_not_needs_review'],
      [{ ...target, stage: 'needs_review', heldFrom: null }, 'outside_refund_hold_required'],
      [{ ...target, stage: 'completed', completedRefundMethod: 'outside_provider' }, 'outside_refund_already_recorded'],
      [{ ...target, stage: 'completed', completedRefundMethod: 'pg_cancel' }, 'outside_refund_completed_otherwise'],
      [{ ...target, payment: null }, 'outside_refund_payment_unsupported'],
      [null, 'cancellation_request_not_found'],
    ] as Array<[ClaimOutsideRefundTarget | null, string]>) {
      const { dependencies, inspect } = deps({ target: override });
      expect(await inspectClaimOutsideRefund(CLAIM_ID, dependencies)).toEqual({ ok: false, code });
      expect(inspect).not.toHaveBeenCalled();
    }
    expect(await inspectClaimOutsideRefund(CLAIM_ID, deps({ loadError: true }).dependencies)).toEqual({ ok: false, code: 'local_state_unavailable' });
  });
});
