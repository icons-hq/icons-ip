import { describe, expect, it, vi } from 'vitest';
import { isLockContentionError, isTransientOrderError, retryRefundCompletion, retryTransientOrderErrors } from './checkout-order-retry';

type Result = { data: string | null; error: { message: string; code?: string | null } | null };
const busy = (code = '55P03'): Result => ({ data: null, error: { message: 'canceling statement due to lock timeout', code } });
const ok: Result = { data: 'order-1', error: null };

function clock() {
  let now = 0;
  const sleeps: number[] = [];
  return { now: () => now, sleep: async (ms: number) => { sleeps.push(ms); now += ms; }, advance: (ms: number) => { now += ms; }, sleeps };
}

describe('isTransientOrderError', () => {
  it('DB가 주문을 되돌렸거나 요청이 DB에 닿지 않은 오류만 일시 혼잡으로 본다', () => {
    for (const code of ['55P03', '57014', '40P01', '40001', 'PGRST000', 'PGRST003']) expect(isTransientOrderError({ code })).toBe(true);
    for (const code of ['P0001', '23505', 'PT409', 'PGRST202', '', null, undefined]) expect(isTransientOrderError({ code })).toBe(false);
    expect(isTransientOrderError(null)).toBe(false);
  });

  // T3-F06: 재고 잠금 경합(PT409 goods_group_retry)만 다시 보낸다. 같은 PT409의 확정 거절은 다시 보내지 않는다.
  it('PT409는 메시지가 goods_group_retry일 때만 일시 혼잡이다', () => {
    expect(isTransientOrderError({ code: 'PT409', message: 'goods_group_retry' })).toBe(true);
    for (const message of ['checkout_draft_used', 'checkout_payment_in_progress', 'goods_group_operation_conflict', 'goods_group_retry_later', '', null, undefined]) {
      expect(isTransientOrderError({ code: 'PT409', message })).toBe(false);
    }
    // 코드가 다르면 메시지만으로 다시 보내지 않는다.
    expect(isTransientOrderError({ code: 'P0001', message: 'goods_group_retry' })).toBe(false);
    expect(isTransientOrderError({ message: 'goods_group_retry' })).toBe(false);
  });
});

describe('isLockContentionError', () => {
  it('잠금 경합으로 DB가 되돌린 오류만 본다 — 결과를 모르는 오류와 확정 거절은 아니다', () => {
    for (const code of ['55P03', '40P01', '40001']) expect(isLockContentionError({ code })).toBe(true);
    expect(isLockContentionError({ code: 'PT409', message: 'goods_group_retry' })).toBe(true);
    for (const code of ['57014', 'PGRST000', 'PGRST003', 'P0001', '23514', '42501', 'PT409', '', null, undefined]) expect(isLockContentionError({ code })).toBe(false);
    expect(isLockContentionError({ code: 'PT409', message: 'checkout_payment_in_progress' })).toBe(false);
    expect(isLockContentionError(null)).toBe(false);
  });
});

describe('retryTransientOrderErrors', () => {
  it('혼잡이 풀리면 같은 요청을 다시 보내 성공을 돌려준다', async () => {
    const time = clock();
    const attempt = vi.fn<() => Promise<Result>>().mockResolvedValueOnce(busy()).mockResolvedValueOnce(busy('PGRST003')).mockResolvedValueOnce(ok);
    const onRetry = vi.fn();
    expect(await retryTransientOrderErrors(attempt, { ...time, random: () => 0.5, onRetry })).toBe(ok);
    expect(attempt).toHaveBeenCalledTimes(3);
    expect(time.sleeps).toEqual([300, 700]);
    expect(onRetry.mock.calls).toEqual([[1, '55P03'], [2, 'PGRST003']]);
  });

  it('재고 잠금 경합(goods_group_retry)은 다시 보내고, 같은 PT409의 확정 거절은 한 번으로 끝낸다(T3-F06)', async () => {
    const locked: Result = { data: null, error: { message: 'goods_group_retry', code: 'PT409' } };
    const time = clock();
    const attempt = vi.fn<() => Promise<Result>>().mockResolvedValueOnce(locked).mockResolvedValueOnce(locked).mockResolvedValueOnce(ok);
    expect(await retryTransientOrderErrors(attempt, { ...time, random: () => 0.5 })).toBe(ok);
    expect(attempt).toHaveBeenCalledTimes(3);
    expect(time.sleeps).toEqual([300, 700]);

    for (const message of ['checkout_draft_used', 'checkout_payment_in_progress']) {
      const settled: Result = { data: null, error: { message, code: 'PT409' } };
      const once = vi.fn<() => Promise<Result>>().mockResolvedValue(settled);
      expect(await retryTransientOrderErrors(once, clock())).toBe(settled);
      expect(once).toHaveBeenCalledTimes(1);
    }
  });

  it('일반 거절(재고 부족·쿠폰 등)은 다시 보내지 않는다', async () => {
    const rejected: Result = { data: null, error: { message: 'out of stock', code: 'P0001' } };
    const attempt = vi.fn<() => Promise<Result>>().mockResolvedValue(rejected);
    expect(await retryTransientOrderErrors(attempt, clock())).toBe(rejected);
    expect(attempt).toHaveBeenCalledTimes(1);
  });

  it('재시도 횟수를 다 쓰면 마지막 혼잡 오류를 그대로 돌려준다', async () => {
    const time = clock();
    const attempt = vi.fn<() => Promise<Result>>().mockResolvedValue(busy());
    const result = await retryTransientOrderErrors(attempt, { ...time, random: () => 0.5, budgetMs: 60_000 });
    expect(result.error?.code).toBe('55P03');
    expect(attempt).toHaveBeenCalledTimes(6);
    expect(time.sleeps).toEqual([300, 700, 1_500, 2_500, 3_500]);
  });

  it('잠금 대기로 시간이 흘러 예산을 넘기면 더 기다리지 않는다', async () => {
    const time = clock();
    const attempt = vi.fn<() => Promise<Result>>(async () => { time.advance(8_000); return busy(); });
    await retryTransientOrderErrors(attempt, { ...time, random: () => 0.5, budgetMs: 25_000 });
    /* 8초·8초·8초를 기다린 뒤에는 다음 기다림이 예산(25초)을 넘는다. */
    expect(attempt).toHaveBeenCalledTimes(3);
  });

  it('재시도 기다림을 0.5~1.5배로 흩는다', async () => {
    const low = clock();
    await retryTransientOrderErrors(vi.fn<() => Promise<Result>>().mockResolvedValueOnce(busy()).mockResolvedValueOnce(ok), { ...low, random: () => 0 });
    const high = clock();
    await retryTransientOrderErrors(vi.fn<() => Promise<Result>>().mockResolvedValueOnce(busy()).mockResolvedValueOnce(ok), { ...high, random: () => 0.999 });
    expect(low.sleeps).toEqual([150]);
    expect(high.sleeps).toEqual([450]);
  });
});

// T3-F01: 결제사 환불이 확인된 뒤의 완료 RPC는 잠금 경합에 한해 0.3·0.7·1.5초 간격으로 세 번까지 다시 부른다.
describe('retryRefundCompletion', () => {
  const locked: Result = { data: null, error: { message: 'goods_group_retry', code: 'PT409' } };

  it('잠금 경합이 풀리면 다시 불러 성공을 돌려준다', async () => {
    const time = clock();
    const attempt = vi.fn<() => Promise<Result>>().mockResolvedValueOnce(locked).mockResolvedValueOnce(busy('55P03')).mockResolvedValueOnce(ok);
    expect(await retryRefundCompletion(attempt, { ...time, random: () => 0.5 })).toBe(ok);
    expect(attempt).toHaveBeenCalledTimes(3);
    expect(time.sleeps).toEqual([300, 700]);
  });

  it('세 번을 다 써도 잠겨 있으면 마지막 오류를 그대로 돌려준다', async () => {
    const time = clock();
    const attempt = vi.fn<() => Promise<Result>>().mockResolvedValue(locked);
    expect(await retryRefundCompletion(attempt, { ...time, random: () => 0.5 })).toBe(locked);
    expect(attempt).toHaveBeenCalledTimes(4);
    expect(time.sleeps).toEqual([300, 700, 1_500]);
  });

  it('확정 거절과 결과를 모르는 오류(문장 시간 초과·연결 실패)는 다시 부르지 않는다', async () => {
    for (const error of [
      { message: 'cancellation_request_not_processing', code: 'P0001' },
      { message: 'partial_cancel_evidence_mismatch', code: '23514' },
      { message: 'canceling statement due to statement timeout', code: '57014' },
      { message: 'connection pool timeout', code: 'PGRST003' },
      { message: 'checkout_payment_in_progress', code: 'PT409' },
    ]) {
      const rejected: Result = { data: null, error };
      const attempt = vi.fn<() => Promise<Result>>().mockResolvedValue(rejected);
      expect(await retryRefundCompletion(attempt, clock())).toBe(rejected);
      expect(attempt).toHaveBeenCalledTimes(1);
    }
  });
});
