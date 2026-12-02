import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UNAVAILABLE_MEMBER_WITHDRAWAL_PRESENTATION, type MemberWithdrawalPresentation } from '@/lib/account-deletion';
import Page, { metadata } from './page';

const mocks = vi.hoisted(() => ({
  accountDeletion: vi.fn(),
  auth: vi.fn(),
  connection: vi.fn(),
  panel: vi.fn<(props: Record<string, unknown>) => null>(() => null),
}));

vi.mock('@/components/account/AccountDeletionPanel', () => ({
  AccountDeletionPanel: mocks.panel,
}));
vi.mock('@/lib/account-deletion.server', () => ({
  getMemberWithdrawalPresentation: mocks.accountDeletion,
}));
vi.mock('@/lib/auth/server', () => ({ getCurrentAuthState: mocks.auth }));
vi.mock('next/navigation', () => ({
  redirect: (path: string) => { throw new Error(`NEXT_REDIRECT:${path}`); },
}));
vi.mock('next/server', () => ({ connection: mocks.connection }));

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

describe('/settings/delete-account', () => {
  beforeEach(() => {
    mocks.accountDeletion.mockReset();
    mocks.auth.mockReset();
    mocks.connection.mockReset();
    mocks.connection.mockResolvedValue(undefined);
    mocks.panel.mockClear();
    mocks.auth.mockResolvedValue({
      isConfigured: true,
      user: { id: '00000000-0000-4000-8000-000000001371', email: 'pending@example.test' },
      profile: null,
      isStaff: false,
    });
    mocks.accountDeletion.mockResolvedValue(NONE_PRESENTATION);
  });

  it('requires auth but does not require completed onboarding', async () => {
    renderToStaticMarkup(await Page());

    expect(mocks.connection).toHaveBeenCalledOnce();
    expect(mocks.accountDeletion).toHaveBeenCalledOnce();
    expect(mocks.panel).toHaveBeenCalledWith(expect.objectContaining({
      presentation: NONE_PRESENTATION,
      requestKey: expect.stringMatching(/^[0-9a-f-]{36}$/),
    }), undefined);
  });

  it('hands a scheduled withdrawal to the panel so the member can cancel it', async () => {
    const scheduled: MemberWithdrawalPresentation = {
      ...NONE_PRESENTATION,
      state: 'scheduled',
      pendingBlockers: [{ code: 'active_order', count: 2, path: '/orders' }],
      requestedAt: '2026-12-02T01:00:00.000Z',
      scheduledFor: '2027-01-01T01:00:00.000Z',
    };
    mocks.accountDeletion.mockResolvedValue(scheduled);

    renderToStaticMarkup(await Page());

    expect(mocks.panel.mock.calls[0]?.[0]).toMatchObject({ presentation: scheduled });
  });

  it('gives each render its own request key', async () => {
    renderToStaticMarkup(await Page());
    renderToStaticMarkup(await Page());

    const keys = mocks.panel.mock.calls.map(([props]) => props.requestKey);
    expect(keys).toHaveLength(2);
    expect(keys[0]).not.toBe(keys[1]);
  });

  it('does not read the member state when Supabase is not configured and shows the unavailable panel', async () => {
    mocks.auth.mockResolvedValue({ isConfigured: false, user: null, profile: null, isStaff: false });

    renderToStaticMarkup(await Page());

    expect(mocks.accountDeletion).not.toHaveBeenCalled();
    expect(mocks.panel.mock.calls[0]?.[0]).toMatchObject({ presentation: UNAVAILABLE_MEMBER_WITHDRAWAL_PRESENTATION });
  });

  it('preserves the dedicated return path for logged-out users', async () => {
    mocks.auth.mockResolvedValue({
      isConfigured: true, user: null, profile: null, isStaff: false,
    });

    await expect(Page()).rejects.toThrow(
      'NEXT_REDIRECT:/login?next=%2Fsettings%2Fdelete-account',
    );
    expect(mocks.accountDeletion).not.toHaveBeenCalled();
    expect(mocks.panel).not.toHaveBeenCalled();
  });

  it('describes requesting and cancelling a withdrawal in its metadata', () => {
    expect(metadata.title).toBe('회원 탈퇴 — 엑스스퀘어');
    expect(metadata.description).toContain('철회');
  });
});
