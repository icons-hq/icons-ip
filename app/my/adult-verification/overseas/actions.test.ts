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

  it('읽지 못하면 null이다', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'down' } });
    await expect(readOwnOverseasRequest()).resolves.toBeNull();
    mocks.rpc.mockResolvedValue({ data: {}, error: null });
    await expect(readOwnOverseasRequest()).resolves.toBeNull();
  });
});
