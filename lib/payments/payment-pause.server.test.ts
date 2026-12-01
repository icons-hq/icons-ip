import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parseAdminPaymentPause, readPaymentPaused } from './payment-pause';

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), createClient: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createClient: mocks.createClient }));
import { loadAdminPaymentPause, loadPaymentPaused } from './payment-pause.server';

beforeEach(() => {
  vi.resetAllMocks();
  mocks.createClient.mockResolvedValue({ rpc: mocks.rpc });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('loadPaymentPaused', () => {
  it('DB가 멈췄다고 답할 때만 true다', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: { paused: true }, error: null });
    await expect(loadPaymentPaused()).resolves.toBe(true);
    expect(mocks.rpc).toHaveBeenCalledWith('get_payment_pause');
    mocks.rpc.mockResolvedValueOnce({ data: { paused: false }, error: null });
    await expect(loadPaymentPaused()).resolves.toBe(false);
  });

  it('부를 때마다 DB를 다시 읽는다(요청 사이에 값을 들고 있지 않는다)', async () => {
    mocks.rpc.mockResolvedValue({ data: { paused: false }, error: null });
    await loadPaymentPaused();
    await loadPaymentPaused();
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
  });

  /* 스위치를 읽는 길이 고장 나도 판매는 계속된다. 결제 준비·승인 직전의 거절은 DB가 따로 강제한다. */
  it.each([
    ['오류 응답', () => mocks.rpc.mockResolvedValue({ data: null, error: { message: 'boom' } })],
    ['예외', () => mocks.rpc.mockRejectedValue(new Error('network'))],
    ['클라이언트를 만들지 못함', () => mocks.createClient.mockRejectedValue(new Error('no cookies'))],
    ['모양이 다른 응답', () => mocks.rpc.mockResolvedValue({ data: { paused: 'true' }, error: null })],
    ['빈 응답', () => mocks.rpc.mockResolvedValue({ data: null, error: null })],
  ])('읽지 못하면 멈추지 않은 것으로 본다: %s', async (_label, arrange) => {
    arrange();
    await expect(loadPaymentPaused()).resolves.toBe(false);
  });
});

describe('loadAdminPaymentPause', () => {
  it('현재 상태와 바꾼 사람·시각·사유를 돌려준다', async () => {
    const state = { paused: true, reason: '판매가 오입력', changedAt: '2026-12-02T02:10:00.000Z', changedBy: '운영 관리자' };
    mocks.rpc.mockResolvedValue({ data: state, error: null });
    await expect(loadAdminPaymentPause()).resolves.toEqual(state);
    expect(mocks.rpc).toHaveBeenCalledWith('admin_get_payment_pause');
  });

  it('권한 거절·오류·모양이 다른 응답은 null이다(화면이 상태를 모른 채 바꾸지 못하게 한다)', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: '42501', message: 'operator_capability_required' } });
    await expect(loadAdminPaymentPause()).resolves.toBeNull();
    mocks.rpc.mockResolvedValueOnce({ data: { paused: 'yes' }, error: null });
    await expect(loadAdminPaymentPause()).resolves.toBeNull();
    mocks.rpc.mockRejectedValueOnce(new Error('network'));
    await expect(loadAdminPaymentPause()).resolves.toBeNull();
  });
});

describe('payment pause parsing', () => {
  it('한 번도 바꾼 적 없는 상태(빈 칸)를 읽는다', () => {
    expect(parseAdminPaymentPause({ paused: false, reason: null, changedAt: null, changedBy: null }))
      .toEqual({ paused: false, reason: null, changedAt: null, changedBy: null });
    expect(parseAdminPaymentPause({ paused: false })).toEqual({ paused: false, reason: null, changedAt: null, changedBy: null });
  });

  it('모양이 틀리면 null이다', () => {
    for (const value of [null, [], 'paused', { paused: 1 }, { paused: true, reason: 3 }, { paused: true, changedAt: 1 }]) {
      expect(parseAdminPaymentPause(value)).toBeNull();
    }
  });

  it('고객 경로는 명시적인 true만 멈춤으로 본다', () => {
    expect(readPaymentPaused({ paused: true })).toBe(true);
    for (const value of [{ paused: false }, { paused: 'true' }, {}, null, undefined, 'true']) expect(readPaymentPaused(value)).toBe(false);
  });
});
