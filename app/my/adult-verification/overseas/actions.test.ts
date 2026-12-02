import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ rpc: mocks.rpc }) }));
vi.mock('@/lib/identity/overseas-evidence.server', () => ({ purgeOverseasEvidence: vi.fn() }));

import { readOwnOverseasRequest } from './actions';

const base = { open: true, intakeStatus: 'open', domesticVerified: false, domesticMember: false, request: null };

beforeEach(() => mocks.rpc.mockReset());

describe('readOwnOverseasRequest', () => {
  it('해외 회원은 접수 상태를 그대로 돌려준다', async () => {
    mocks.rpc.mockResolvedValue({ data: base, error: null });
    await expect(readOwnOverseasRequest()).resolves.toMatchObject({ intakeStatus: 'open', request: null });
    expect(mocks.rpc).toHaveBeenCalledWith('my_overseas_adult_request');
  });

  it('거주 국가가 한국이거나 인증한 번호가 +82인 회원은 국내 회원으로 돌려준다', async () => {
    mocks.rpc.mockResolvedValue({ data: { ...base, domesticMember: true }, error: null });
    await expect(readOwnOverseasRequest()).resolves.toMatchObject({ intakeStatus: 'domestic_member' });
  });

  it('접수가 닫혀 있어도 국내 회원 안내가 먼저다', async () => {
    mocks.rpc.mockResolvedValue({ data: { ...base, open: false, intakeStatus: 'review_paused', domesticMember: true }, error: null });
    await expect(readOwnOverseasRequest()).resolves.toMatchObject({ intakeStatus: 'domestic_member' });
  });

  it('국내 휴대폰 인증이 이미 유효하면 국내 회원 안내보다 그 상태를 먼저 보인다', async () => {
    mocks.rpc.mockResolvedValue({ data: { ...base, domesticVerified: true, domesticMember: true }, error: null });
    await expect(readOwnOverseasRequest()).resolves.toMatchObject({ intakeStatus: 'domestic' });
  });

  /* 2026-12-02: 거주 국가만으로 국내 회원이면 설정에서 거주 국가를 바꿔 신청할 수 있다. +82 번호는 바꿀 수 없다. */
  it('번호가 아니라 거주 국가만으로 국내 회원이면 거주 국가 변경이 길이라고 알린다', async () => {
    mocks.rpc.mockResolvedValue({ data: { ...base, domesticMember: true, domesticByPhone: false }, error: null });
    await expect(readOwnOverseasRequest()).resolves.toMatchObject({ intakeStatus: 'domestic_member', residenceChangeOpens: true });
  });

  it.each([
    ['+82 번호를 인증한 회원', { domesticMember: true, domesticByPhone: true }],
    ['DB가 번호 몫을 주지 않은 응답', { domesticMember: true }],
    ['국내 인증이 이미 유효한 회원', { domesticVerified: true, domesticMember: true, domesticByPhone: false }],
    ['해외 승인을 이미 받은 회원', { domesticMember: true, domesticByPhone: false, request: { id: 'r', number: 1, state: 'closed', outcome: 'approved', expiresAt: '2026-12-01T00:00:00.000Z', validUntil: '2027-12-01T00:00:00.000Z' } }],
    ['해외 회원', { domesticMember: false, domesticByPhone: false }],
  ])('%s에게는 거주 국가 변경을 권하지 않는다', async (_label, fields) => {
    mocks.rpc.mockResolvedValue({ data: { ...base, ...fields }, error: null });
    await expect(readOwnOverseasRequest()).resolves.toMatchObject({ residenceChangeOpens: false });
  });

  it('읽지 못하면 null이다', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'down' } });
    await expect(readOwnOverseasRequest()).resolves.toBeNull();
    mocks.rpc.mockResolvedValue({ data: {}, error: null });
    await expect(readOwnOverseasRequest()).resolves.toBeNull();
  });
});
