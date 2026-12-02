import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UNAVAILABLE_MEMBER_WITHDRAWAL_PRESENTATION, type MemberWithdrawalPresentation } from '@/lib/account-deletion';
import type { CurrentAuthState } from '@/lib/auth/server';
import Page, { metadata } from './page';

const mocks = vi.hoisted(() => ({
  accountDeletion: vi.fn(),
  auth: null as unknown as CurrentAuthState,
  avatarPresentation: vi.fn(),
  getUser: vi.fn(),
  marketingConsent: vi.fn(),
  onboarded: true,
  settings: vi.fn<(props: Record<string, unknown>) => null>(() => null),
}));

vi.mock('@/components/screens/Settings', () => ({
  Settings: mocks.settings,
}));
vi.mock('@/lib/account-deletion.server', () => ({
  getMemberWithdrawalPresentation: mocks.accountDeletion,
}));
vi.mock('@/lib/auth/onboarding', () => ({
  isOnboarded: () => mocks.onboarded,
  onboardingPath: (next: string) => `/onboarding?next=${encodeURIComponent(next)}`,
}));
vi.mock('@/lib/auth/server', () => ({
  getCurrentAuthState: async () => mocks.auth,
}));
vi.mock('@/lib/profile-avatar.server', () => ({
  getProfileAvatarPresentation: mocks.avatarPresentation,
}));
vi.mock('@/lib/marketing-consent.server', () => ({
  readMyMarketingConsentState: mocks.marketingConsent,
}));
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({ auth: { getUser: mocks.getUser } }),
}));
vi.mock('next/navigation', () => ({
  redirect: (path: string) => {
    throw new Error(`NEXT_REDIRECT:${path}`);
  },
}));

/** 신청할 수 있는 상태(신청 전, 최근 로그인). */
const NONE_PRESENTATION: MemberWithdrawalPresentation = {
  available: true,
  state: 'none',
  recentAuth: true,
  requestBlockers: [],
  pendingBlockers: [],
  losses: { storeCredit: 0, coupons: 0, coins: 0 },
  requestedAt: null,
  scheduledFor: null,
  due: false,
};

function onboardedAuth(avatarPath: string | null): CurrentAuthState {
  return {
    isConfigured: true,
    user: {
      id: '00000000-0000-4000-8000-000000001201',
      email: 'fan@icons.gg',
    },
    profile: {
      avatar_path: avatarPath,
      birth_date: '2000-01-01',
      consents: { terms: true, privacy: true, marketing: false },
      email: 'fan@icons.gg',
      nickname: '아이콘즈 팬',
      onboarded_at: '2026-07-15T00:00:00.000Z',
      role: 'user',
    },
    isStaff: false,
  };
}

describe('/settings page', () => {
  beforeEach(() => {
    mocks.auth = onboardedAuth(
      '00000000-0000-4000-8000-000000001201/profile/22222222-2222-4222-8222-222222222222.png',
    );
    mocks.accountDeletion.mockReset();
    mocks.accountDeletion.mockResolvedValue(NONE_PRESENTATION);
    mocks.avatarPresentation.mockReset();
    mocks.avatarPresentation.mockResolvedValue({
      avatarInitial: '아',
      avatarUrl: 'https://signed.example/avatar.png',
    });
    mocks.onboarded = true;
    mocks.settings.mockClear();
    mocks.marketingConsent.mockReset();
    mocks.marketingConsent.mockResolvedValue(null);
  });

  /* 10/14 회의 S4 — 설정 화면은 수단별 수신 동의 원장 상태를 그대로 넘긴다. */
  it('passes the channel marketing consent state to the settings screen', async () => {
    const consent = { marketing: true, email: { agreed: true, agreedAt: '2026-10-27T00:00:00.000Z', withdrawnAt: null, noticeVersion: 'marketing-channels-v1', source: 'settings' }, sms: null };
    mocks.marketingConsent.mockResolvedValue(consent);

    renderToStaticMarkup(await Page());

    expect(mocks.settings.mock.calls[0]?.[0]).toMatchObject({ marketingConsent: consent, marketingConsentUnavailable: false });
  });

  it('marks the marketing consent unavailable when a signed-in state cannot be read', async () => {
    mocks.marketingConsent.mockResolvedValue(null);

    renderToStaticMarkup(await Page());

    expect(mocks.settings.mock.calls[0]?.[0]).toMatchObject({ marketingConsent: null, marketingConsentUnavailable: true });
  });

  it('retains the exact authentication and onboarding return paths', async () => {
    mocks.auth = {
      isConfigured: true,
      user: null,
      profile: null,
      isStaff: false,
    };
    await expect(Page()).rejects.toThrow('NEXT_REDIRECT:/login?next=%2Fsettings');
    expect(mocks.avatarPresentation).not.toHaveBeenCalled();

    mocks.auth = onboardedAuth(null);
    mocks.onboarded = false;
    await expect(Page()).rejects.toThrow('NEXT_REDIRECT:/onboarding?next=%2Fsettings');
    expect(mocks.avatarPresentation).not.toHaveBeenCalled();
  });

  it('loads the profile avatar presentation and passes it to Settings', async () => {
    renderToStaticMarkup(await Page());

    expect(mocks.avatarPresentation).toHaveBeenCalledWith({
      avatarPath: '00000000-0000-4000-8000-000000001201/profile/22222222-2222-4222-8222-222222222222.png',
      nickname: '아이콘즈 팬',
    });
    expect(mocks.settings).toHaveBeenCalledWith(expect.objectContaining({
      accountDeletion: NONE_PRESENTATION,
      accountDeletionRequestKey: expect.stringMatching(/^[0-9a-f-]{36}$/),
      avatarInitial: '아',
      avatarUrl: 'https://signed.example/avatar.png',
    }), undefined);
  });

  /* 회원 탈퇴 구역(ADR-0054): 로그인한 회원의 본인 탈퇴 상태를 한 번 읽어 그대로 넘긴다. */
  it('reads the member withdrawal state once and hands a scheduled request to Settings unchanged', async () => {
    const scheduled: MemberWithdrawalPresentation = {
      ...NONE_PRESENTATION,
      state: 'scheduled',
      pendingBlockers: [{ code: 'active_order', count: 1, path: '/orders' }],
      requestedAt: '2026-12-02T01:00:00.000Z',
      scheduledFor: '2027-01-01T01:00:00.000Z',
    };
    mocks.accountDeletion.mockResolvedValue(scheduled);

    renderToStaticMarkup(await Page());

    expect(mocks.accountDeletion).toHaveBeenCalledOnce();
    expect(mocks.settings.mock.calls[0]?.[0]).toMatchObject({ accountDeletion: scheduled });
  });

  it('gives each render its own withdrawal request key', async () => {
    renderToStaticMarkup(await Page());
    renderToStaticMarkup(await Page());

    const keys = mocks.settings.mock.calls.map(([props]) => (props as { accountDeletionRequestKey: string }).accountDeletionRequestKey);
    expect(keys).toHaveLength(2);
    expect(keys[0]).not.toBe(keys[1]);
  });

  it('passes the shared avatar fallback without recomputing it in the page', async () => {
    mocks.avatarPresentation.mockResolvedValue({ avatarInitial: '👩‍🎤', avatarUrl: null });

    renderToStaticMarkup(await Page());
    expect(mocks.settings).toHaveBeenLastCalledWith(expect.objectContaining({
      avatarInitial: '👩‍🎤',
      avatarUrl: null,
    }), undefined);
  });

  it('keeps the settings fallback available when Supabase is not configured', async () => {
    mocks.auth = {
      isConfigured: false,
      user: null,
      profile: null,
      isStaff: false,
    };

    renderToStaticMarkup(await Page());

    expect(mocks.accountDeletion).not.toHaveBeenCalled();
    expect(mocks.settings).toHaveBeenCalledWith(expect.objectContaining({
      accountDeletion: UNAVAILABLE_MEMBER_WITHDRAWAL_PRESENTATION,
      isConfigured: false,
    }), undefined);
  });

  it('describes profile editing in page metadata', () => {
    expect(metadata.description).toContain('편집');
  });
});

/* 리뷰 F10 — 카카오톡 채널 스위치가 켜졌을 때만 이 회원의 카카오 연결 상태를 읽어 설정의 카카오톡 채널 줄을 그린다. */
describe('/settings page kakao channel', () => {
  const KAKAO_ENV = {
    ICONS_KAKAO_CHANNEL_ENABLED: 'true',
    KAKAO_CHANNEL_PUBLIC_ID: '_IconsTest',
    KAKAO_ADMIN_KEY: '0123456789abcdef0123456789abcdef',
    ICONS_KAKAO_CHANNEL_COUPON_CODE: 'KAKAO-FRIEND',
  } as const;
  const original = Object.fromEntries(Object.keys(KAKAO_ENV).map((key) => [key, process.env[key]]));

  beforeEach(() => {
    mocks.auth = onboardedAuth(null);
    mocks.onboarded = true;
    mocks.settings.mockClear();
    mocks.marketingConsent.mockResolvedValue(null);
    mocks.avatarPresentation.mockResolvedValue({ avatarInitial: '아', avatarUrl: null });
    mocks.accountDeletion.mockResolvedValue(UNAVAILABLE_MEMBER_WITHDRAWAL_PRESENTATION);
    mocks.getUser.mockReset();
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'user-1', identities: [{ provider: 'email' }] } }, error: null });
  });
  afterEach(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const props = () => mocks.settings.mock.calls[0]?.[0] as Record<string, unknown>;

  it('reads nothing and passes no kakao props while the switch is off', async () => {
    for (const key of Object.keys(KAKAO_ENV)) delete process.env[key];

    renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ kakao_link: 'linked' }) }));
    expect(mocks.getUser).not.toHaveBeenCalled();
    expect(props()).not.toHaveProperty('kakaoChannel');
  });

  it('offers the account link to a member without Kakao and ignores a forged success query', async () => {
    Object.assign(process.env, KAKAO_ENV);

    renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ kakao_link: 'linked' }) }));
    expect(props().kakaoChannel).toEqual({ channelPublicId: '_IconsTest', linked: false, couponOffered: true });
  });

  it('confirms a finished link only when the Kakao identity is really there', async () => {
    Object.assign(process.env, KAKAO_ENV);
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'user-1', identities: [{ provider: 'email' }, { provider: 'kakao' }] } }, error: null });

    renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ kakao_link: 'linked' }) }));
    expect(props().kakaoChannel).toEqual({
      channelPublicId: '_IconsTest',
      linked: true,
      couponOffered: true,
      notice: { tone: 'status', message: '카카오 계정을 연결했어요. 동의 화면에서 채널을 추가했다면 친구 추가 쿠폰이 쿠폰함에 들어가요.' },
    });
  });

  it('explains a Kakao account already linked to another member', async () => {
    Object.assign(process.env, KAKAO_ENV);

    renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ kakao_link: 'identity_taken' }) }));
    expect(props().kakaoChannel).toMatchObject({ linked: false, notice: { tone: 'alert' } });
  });
});
