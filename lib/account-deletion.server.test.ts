import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UNAVAILABLE_MEMBER_WITHDRAWAL_PRESENTATION } from './account-deletion';
import { getMemberWithdrawalPresentation, getMemberWithdrawalSchedule } from './account-deletion.server';

const mocks = vi.hoisted(() => ({
  createClient: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock('@/lib/supabase/server', () => ({ createClient: mocks.createClient }));

const NONE = {
  state: 'none',
  recentAuth: true,
  requestBlockers: [],
  pendingBlockers: [],
  losses: { storeCredit: 0, coupons: 0, coins: 0 },
  requestedAt: null,
  scheduledFor: null,
  due: false,
};

describe('getMemberWithdrawalPresentation', () => {
  beforeEach(() => {
    mocks.createClient.mockReset();
    mocks.rpc.mockReset();
    mocks.createClient.mockResolvedValue({ rpc: mocks.rpc });
  });

  it('본인 전용 preview RPC 하나만 읽고(비공개 테이블을 고르지 않는다) 검증한 모양으로 돌려준다', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: NONE, error: null });

    await expect(getMemberWithdrawalPresentation()).resolves.toEqual({ available: true, ...NONE });
    expect(mocks.rpc.mock.calls).toEqual([['preview_my_member_withdrawal']]);
  });

  it('신청한 회원은 처리 예정일과 진행 중 거래를 담아 돌려준다', async () => {
    const scheduled = {
      ...NONE,
      state: 'scheduled',
      requestedAt: '2026-12-02T01:00:00.000Z',
      scheduledFor: '2027-01-01T01:00:00.000Z',
      pendingBlockers: [{ code: 'active_order', count: 1, path: '/orders' }],
    };
    mocks.rpc.mockResolvedValueOnce({ data: scheduled, error: null });

    await expect(getMemberWithdrawalPresentation()).resolves.toEqual({ available: true, ...scheduled });
  });

  it('DB 오류는 오류 원문을 내지 않고 신청할 수 없음으로 닫는다', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: NONE, error: { message: 'private preview error' } });

    const presentation = await getMemberWithdrawalPresentation();

    expect(presentation).toEqual(UNAVAILABLE_MEMBER_WITHDRAWAL_PRESENTATION);
    expect(JSON.stringify(presentation)).not.toContain('private');
  });

  it.each([
    ['빈 응답', null],
    ['객체가 아닌 응답', 'none'],
    ['계약과 다른 상태', { ...NONE, state: 'processed' }],
    ['신청 상태인데 예정 시각이 없음', { ...NONE, state: 'scheduled', requestedAt: '2026-12-02T01:00:00.000Z' }],
    ['신청을 막지 않는 거래가 requestBlockers에 있음', { ...NONE, requestBlockers: [{ code: 'active_order', count: 1, path: '/orders' }] }],
  ])('응답이 계약과 다르면 신청할 수 없음으로 닫는다: %s', async (_label, data) => {
    mocks.rpc.mockResolvedValueOnce({ data, error: null });

    await expect(getMemberWithdrawalPresentation()).resolves.toEqual(UNAVAILABLE_MEMBER_WITHDRAWAL_PRESENTATION);
  });
});

/* 마이페이지 안내 띠용 가벼운 조회: 처리 예정 시각 하나만 읽는다(진행 중 거래·적립금 집계 없이). */
describe('getMemberWithdrawalSchedule', () => {
  beforeEach(() => {
    mocks.createClient.mockReset();
    mocks.rpc.mockReset();
    mocks.createClient.mockResolvedValue({ rpc: mocks.rpc });
  });

  it('본인 전용 조회 RPC 하나로 처리 예정 시각을 읽어 그대로 돌려준다', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: '2027-01-01T01:00:00.123456+00:00', error: null });

    await expect(getMemberWithdrawalSchedule()).resolves.toBe('2027-01-01T01:00:00.123456+00:00');
    expect(mocks.rpc.mock.calls).toEqual([['get_my_member_withdrawal_schedule']]);
  });

  it('탈퇴 예정이 아니면(null) null이다', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: null });

    await expect(getMemberWithdrawalSchedule()).resolves.toBeNull();
  });

  it.each([
    ['DB 오류', { data: '2027-01-01T01:00:00.000Z', error: { message: 'private error' } }],
    ['문자열이 아닌 응답', { data: 1_800_000_000_000, error: null }],
    ['객체 응답', { data: { scheduledFor: '2027-01-01T01:00:00.000Z' }, error: null }],
    ['날짜가 아닌 문자열', { data: 'tomorrow-ish', error: null }],
    ['빈 문자열', { data: '', error: null }],
  ])('읽지 못하거나 날짜가 아니면 null이라 안내 띠를 그리지 않는다: %s', async (_label, result) => {
    mocks.rpc.mockResolvedValueOnce(result);

    await expect(getMemberWithdrawalSchedule()).resolves.toBeNull();
  });
});
