import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  auth: null as unknown,
  kcpEnabled: false,
  status: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock('@/lib/auth/server', () => ({ getCurrentAuthState: async () => mocks.auth }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ rpc: mocks.rpc }) }));
vi.mock('@/lib/identity/adult-verification-status.server', () => ({ loadMyAdultVerification: mocks.status }));
vi.mock('@/lib/identity/kcp-cert-config', () => ({ adultVerificationEnabledFor: () => mocks.kcpEnabled }));

import { GET } from './route';

const overseas = (value: Record<string, unknown>) => ({ data: { open: true, domesticMember: false, request: null, ...value }, error: null });

async function visible() {
  return (await (await GET()).json()) as { visible: boolean };
}

beforeEach(() => {
  mocks.auth = { user: { id: '00000000-0000-4000-8000-0000000a1901' } };
  mocks.kcpEnabled = false;
  mocks.status.mockReset().mockResolvedValue({ status: 'none' });
  mocks.rpc.mockReset().mockResolvedValue(overseas({}));
});

describe('GET /api/identity/adult/menu', () => {
  it('국내 휴대폰 인증을 열 수 없어도 해외 접수가 열려 있으면 해외 회원에게 메뉴를 보인다', async () => {
    await expect(visible()).resolves.toEqual({ visible: true });
  });

  it('국내 회원은 해외 접수가 열려 있다는 이유만으로 메뉴를 보지 않는다', async () => {
    mocks.rpc.mockResolvedValue(overseas({ domesticMember: true }));
    await expect(visible()).resolves.toEqual({ visible: false });
  });

  it('국내 회원도 이미 해외 신청 기록이 있으면 상태를 확인할 수 있다', async () => {
    mocks.rpc.mockResolvedValue(overseas({ domesticMember: true, open: false, request: { id: 'r1', state: 'pending' } }));
    await expect(visible()).resolves.toEqual({ visible: true });
  });

  it('국내 인증을 시작할 수 있으면 해외 판정을 읽지 않고 보인다', async () => {
    mocks.kcpEnabled = true;
    await expect(visible()).resolves.toEqual({ visible: true });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('로그인하지 않았으면 보이지 않는다', async () => {
    mocks.auth = { user: null };
    await expect(visible()).resolves.toEqual({ visible: false });
  });
});
