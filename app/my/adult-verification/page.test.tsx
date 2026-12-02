import { isValidElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { OverseasRequestStatus } from '@/lib/identity/overseas-adult';

const mocks = vi.hoisted(() => ({
  auth: null as unknown,
  overseas: vi.fn<() => Promise<OverseasRequestStatus | null>>(),
  redirect: vi.fn((path: string) => { throw new Error(`redirect:${path}`); }),
}));

vi.mock('next/navigation', () => ({ redirect: mocks.redirect }));
vi.mock('@/lib/auth/server', () => ({ getCurrentAuthState: async () => mocks.auth }));
vi.mock('@/lib/identity/adult-verification-status.server', () => ({ loadMyAdultVerification: async () => ({ status: 'none' }) }));
vi.mock('@/lib/identity/kcp-cert-config', () => ({ adultVerificationEnabledFor: () => true }));
vi.mock('./overseas/actions', () => ({ readOwnOverseasRequest: mocks.overseas }));
vi.mock('@/components/screens/AdultVerification', () => ({ AdultVerification: () => null }));

import Page from './page';

const profile = {
  email: 'adult@example.test', nickname: 'adult', birth_date: '2000-01-01', residence_country_code: 'KR', avatar_path: null,
  consents: { terms: true, privacy: true }, onboarded_at: '2026-10-01T00:00:00Z', role: 'user', suspended_at: null,
};
const status = (intakeStatus: OverseasRequestStatus['intakeStatus']): OverseasRequestStatus => ({
  intakeStatus, request: null, checkedAt: '2026-12-01T00:00:00.000Z',
});

async function screenProps() {
  const element = await Page({ searchParams: Promise.resolve({}) });
  if (!isValidElement<{ overseasAvailable: boolean; residenceChangeOpens: boolean }>(element)) throw new Error('page did not render the screen');
  return element.props;
}

async function overseasAvailable() {
  return (await screenProps()).overseasAvailable;
}

beforeEach(() => {
  mocks.auth = { isConfigured: true, user: { id: '00000000-0000-4000-8000-0000000a1901', email: 'adult@example.test' }, profile, isStaff: false };
  mocks.overseas.mockReset().mockResolvedValue(status('open'));
});

describe('/my/adult-verification', () => {
  it('해외 회원에게는 해외 신분증 신청을 보인다', async () => {
    await expect(overseasAvailable()).resolves.toBe(true);
  });

  it('국내 회원(거주 국가 한국·인증 번호 +82)에게는 해외 신분증 신청을 숨긴다', async () => {
    mocks.overseas.mockResolvedValue(status('domestic_member'));
    await expect(overseasAvailable()).resolves.toBe(false);
  });

  it('거주 국가만으로 막힌 회원에게만 거주 국가 변경 길을 넘긴다', async () => {
    mocks.overseas.mockResolvedValue({ ...status('domestic_member'), residenceChangeOpens: true });
    await expect(screenProps()).resolves.toMatchObject({ overseasAvailable: false, residenceChangeOpens: true });
    mocks.overseas.mockResolvedValue(status('domestic_member'));
    await expect(screenProps()).resolves.toMatchObject({ overseasAvailable: false, residenceChangeOpens: false });
    mocks.overseas.mockResolvedValue(null);
    await expect(screenProps()).resolves.toMatchObject({ overseasAvailable: true, residenceChangeOpens: false });
  });

  it('상태를 읽지 못하면 신청 링크를 그대로 둔다(접수는 DB가 막는다)', async () => {
    mocks.overseas.mockResolvedValue(null);
    await expect(overseasAvailable()).resolves.toBe(true);
    mocks.overseas.mockRejectedValue(new Error('down'));
    await expect(overseasAvailable()).resolves.toBe(true);
  });

  it('로그인하지 않았으면 해외 신청 상태를 읽지 않고 로그인으로 보낸다', async () => {
    mocks.auth = { isConfigured: true, user: null, profile: null, isStaff: false };
    await expect(Page({ searchParams: Promise.resolve({}) })).rejects.toThrow('redirect:/login');
    expect(mocks.overseas).not.toHaveBeenCalled();
  });
});
