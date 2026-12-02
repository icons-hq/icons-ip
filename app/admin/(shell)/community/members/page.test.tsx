const { legacyOperatorAccessFixture } = await vi.hoisted(() => import('@/lib/admin/access.test-fixtures'));
import { isValidElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { KakaoUnlinkQueueNotice } from '@/components/admin/screens/KakaoUnlinkWithdrawalQueueScreen';
import AdminCommunityMembersPage from './page';

const suspended = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  nickname: '팬',
  maskedEmail: 'f***@icons.gg',
  role: 'user',
  createdAt: '2026-07-01T00:00:00.000Z',
  suspendedAt: null as string | null,
  withdrawal: undefined as 'scheduled' | 'processed' | undefined,
};

const mocks = vi.hoisted(() => ({
  authState: {
    isConfigured: true,
    user: { id: '11111111-1111-4111-8111-111111111111', email: 'staff@icons.gg' },
    role: 'staff',
    isStaff: true, operatorAccess: legacyOperatorAccessFixture(),
  } as {
    isConfigured: boolean;
    user: { id: string; email: string | null } | null;
    role: 'user' | 'staff' | 'admin' | null;
    isStaff: boolean; operatorAccess?: ReturnType<typeof legacyOperatorAccessFixture>;
  },
  membersSection: vi.fn(() => null),
  members: vi.fn(),
  withdrawalSummary: vi.fn(),
  moderation: vi.fn(async () => ({ reports: [] })),
  profiles: vi.fn(async () => []),
  note: vi.fn(),
  kakaoQueue: vi.fn(async (): Promise<unknown[] | null> => []),
}));

vi.mock('@/lib/admin/pii-access-log.server', () => ({ notePiiAccess: mocks.note }));
vi.mock('@/lib/admin/kakao-unlink-withdrawal.server', () => ({ loadKakaoUnlinkWithdrawalQueue: mocks.kakaoQueue }));

/* 화면은 카카오 탈퇴 검토 대기 안내와 회원 관리 섹션을 세로로 둔다. */
function childOf(screen: ReactElement<{ children?: unknown }>, type: unknown) {
  /* key를 그대로 보려고 Children.toArray(키를 바꾼다) 대신 원래 배열을 읽는다. */
  return ([] as unknown[]).concat(screen.props.children).find((child) => isValidElement(child) && child.type === type) as ReactElement<Record<string, unknown>>;
}

vi.mock('@/components/admin/sections/Members', () => ({ MembersSection: mocks.membersSection }));
vi.mock('@/lib/admin/members.server', () => ({
  getAdminMemberSummaries: mocks.members,
  getAdminMemberWithdrawalReasonSummary: mocks.withdrawalSummary,
}));
vi.mock('@/lib/admin/moderation.server', () => ({ getAdminModerationRecords: mocks.moderation }));
vi.mock('@/lib/admin/roles.server', () => ({ getAdminProfileRecords: mocks.profiles }));
vi.mock('@/lib/auth/admin', () => ({
  getCurrentAdminAuthState: vi.fn(async () => mocks.authState),
}));
vi.mock('next/navigation', () => ({
  redirect: (path: string) => {
    throw new Error(`NEXT_REDIRECT:${path}`);
  },
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
}));

describe('AdminCommunityMembersPage', () => {
  beforeEach(() => {
    mocks.authState = {
      isConfigured: true,
      user: { id: '11111111-1111-4111-8111-111111111111', email: 'staff@icons.gg' },
      role: 'staff',
      isStaff: true, operatorAccess: legacyOperatorAccessFixture(),
    };
    mocks.membersSection.mockClear();
    mocks.moderation.mockClear();
    mocks.profiles.mockClear();
    mocks.members.mockReset();
    mocks.members.mockImplementation(async () => [{ ...suspended }]);
    mocks.withdrawalSummary.mockReset();
    mocks.withdrawalSummary.mockResolvedValue(null);
    mocks.kakaoQueue.mockReset();
    mocks.kakaoQueue.mockImplementation(async () => []);
    mocks.note.mockClear();
  });

  it('일반 사용자에게는 회원 목록을 읽기 전에 화면을 감춘다', async () => {
    mocks.authState = {
      isConfigured: true,
      user: { id: '33333333-3333-4333-8333-333333333333', email: 'fan@icons.gg' },
      role: 'user',
      isStaff: false,
    };

    await expect(AdminCommunityMembersPage()).rejects.toThrow('NEXT_NOT_FOUND');
    expect(mocks.members).not.toHaveBeenCalled();
    expect(mocks.withdrawalSummary).not.toHaveBeenCalled();
  });

  it('빈 질의로 목록을 불러 세션 주체와 마스킹 목록을 전달한다', async () => {
    const screen = await AdminCommunityMembersPage();

    expect(mocks.members).toHaveBeenCalledWith('');
    expect(childOf(screen, mocks.membersSection).props).toMatchObject({
      actor: { id: '11111111-1111-4111-8111-111111111111', role: 'staff' },
      initialMembers: [expect.objectContaining({ maskedEmail: 'f***@icons.gg' })],
    });
    expect(mocks.note).toHaveBeenLastCalledWith({ actorId: '11111111-1111-4111-8111-111111111111', action: 'search', surface: 'member.search',
      path: '/admin/community/members', subjectKind: 'member', subjectIds: [suspended.id], subjectCount: 1, detail: { queried: false } });
  });

  /* key가 그대로면 정지 처리 후 revalidate가 와도 화면은 옛 목록을 계속 쓴다. */
  it('정지 상태가 바뀌면 화면 key가 바뀐다', async () => {
    const before = await AdminCommunityMembersPage();

    mocks.members.mockImplementation(async () => [
      { ...suspended, suspendedAt: '2026-07-16T00:00:00.000Z' },
    ]);
    const after = await AdminCommunityMembersPage();

    expect(childOf(before, mocks.membersSection).key).toBe(JSON.stringify([[suspended.id, 'user', null, null]]));
    expect(childOf(after, mocks.membersSection).key).toBe(JSON.stringify([[suspended.id, 'user', '2026-07-16T00:00:00.000Z', null]]));
  });

  /* 탈퇴 예정·탈퇴 배지(ADR-0054)도 목록 안의 상태라, 바뀌면 같은 이유로 화면 key가 바뀌어야 한다. */
  it('탈퇴 상태가 바뀌어도 화면 key가 바뀐다', async () => {
    const keyFor = async (withdrawal?: 'scheduled' | 'processed') => {
      mocks.members.mockImplementation(async () => [{ ...suspended, ...(withdrawal ? { withdrawal } : {}) }]);
      return childOf(await AdminCommunityMembersPage(), mocks.membersSection).key;
    };

    const keys = [await keyFor(), await keyFor('scheduled'), await keyFor('processed')];

    expect(keys).toEqual([
      JSON.stringify([[suspended.id, 'user', null, null]]),
      JSON.stringify([[suspended.id, 'user', null, 'scheduled']]),
      JSON.stringify([[suspended.id, 'user', null, 'processed']]),
    ]);
    expect(new Set(keys).size).toBe(3);
  });

  it('회원 목록의 탈퇴 상태를 화면에 그대로 넘긴다', async () => {
    mocks.members.mockImplementation(async () => [{ ...suspended, withdrawal: 'scheduled' }]);

    const screen = await AdminCommunityMembersPage();

    expect(childOf(screen, mocks.membersSection).props).toMatchObject({
      initialMembers: [expect.objectContaining({ id: suspended.id, withdrawal: 'scheduled' })],
    });
  });

  describe('탈퇴 신청 요약 안내(ADR-0054)', () => {
    const noticeText = async () => renderToStaticMarkup(await AdminCommunityMembersPage());

    it('집계를 읽지 못했거나 신청도 예정도 없으면 안내 줄을 그리지 않는다', async () => {
      mocks.withdrawalSummary.mockResolvedValue(null);
      expect(await noticeText()).not.toContain('탈퇴 신청');

      mocks.withdrawalSummary.mockResolvedValue({ days: 30, requests: 0, scheduled: 0, reasons: [] });
      expect(await noticeText()).not.toContain('탈퇴 신청');
      expect(mocks.withdrawalSummary).toHaveBeenCalledTimes(2);
    });

    it('최근 신청 수·탈퇴 예정 회원 수·사유별 건수를 안내한다', async () => {
      mocks.withdrawalSummary.mockResolvedValue({
        days: 30,
        requests: 1234,
        scheduled: 3,
        reasons: [{ reason: 'price', count: 1000 }, { reason: 'privacy', count: 200 }, { reason: 'none', count: 34 }],
      });

      const html = await noticeText();

      expect(html).toContain('최근 30일 탈퇴 신청 1,234건 · 지금 탈퇴 예정 3명');
      expect(html).toContain('떠나는 이유: 가격·배송비가 부담돼요 1,000건 · 개인정보가 걱정돼요 200건 · 고르지 않음 34건');
      expect(html).toContain('data-admin-notice="info"');
      /* 목록 배지와 자동 처리 안내. */
      expect(html).toContain('탈퇴 예정');
      expect(html).toContain('예정일이 지나면 자동으로 탈퇴 처리됩니다');
    });

    it('집계 기간은 DB가 준 일수를 그대로 쓴다', async () => {
      mocks.withdrawalSummary.mockResolvedValue({ days: 7, requests: 2, scheduled: 0, reasons: [{ reason: 'other', count: 2 }] });

      expect(await noticeText()).toContain('최근 7일 탈퇴 신청 2건 · 지금 탈퇴 예정 0명');
    });

    it('신청 기록이 없어도 지금 탈퇴 예정인 회원이 있으면 안내하고, 고른 사유가 없다고 말한다', async () => {
      mocks.withdrawalSummary.mockResolvedValue({ days: 30, requests: 0, scheduled: 2, reasons: [] });

      const html = await noticeText();

      expect(html).toContain('최근 30일 탈퇴 신청 0건 · 지금 탈퇴 예정 2명');
      expect(html).toContain('고른 사유가 없습니다.');
      expect(html).not.toContain('떠나는 이유');
    });

    it('모르는 사유 코드는 기타로 보이고 코드 원문을 내보이지 않는다', async () => {
      mocks.withdrawalSummary.mockResolvedValue({
        days: 30, requests: 3, scheduled: 0, reasons: [{ reason: 'secret_internal_code', count: 2 }, { reason: 'other', count: 1 }],
      });

      const html = await noticeText();

      expect(html).toContain('떠나는 이유: 기타 2건 · 기타 1건');
      expect(html).not.toContain('secret_internal_code');
    });

    it('집계 안내는 회원 목록 앞에 그려지고 집계를 읽지 못해도 목록은 그대로 연다', async () => {
      mocks.withdrawalSummary.mockResolvedValue(null);

      const screen = await AdminCommunityMembersPage();

      expect(childOf(screen, mocks.membersSection).props).toMatchObject({ actor: { id: '11111111-1111-4111-8111-111111111111' } });
      expect(mocks.withdrawalSummary).toHaveBeenCalledOnce();
    });
  });

  it('카카오 연결 해제 탈퇴 검토 대기는 건수만 안내하고(목록을 못 읽으면 0) 접속기록은 회원 검색 하나뿐이다', async () => {
    mocks.kakaoQueue.mockImplementation(async () => [{ userId: suspended.id }, { userId: '22222222-2222-4222-8222-222222222222' }]);
    expect(childOf(await AdminCommunityMembersPage(), KakaoUnlinkQueueNotice).props).toEqual({ count: 2 });
    expect(mocks.note).toHaveBeenCalledTimes(1);
    mocks.kakaoQueue.mockImplementation(async () => null);
    expect(childOf(await AdminCommunityMembersPage(), KakaoUnlinkQueueNotice).props).toEqual({ count: 0 });
  });

  it('다른 화면의 로더는 부르지 않는다', async () => {
    await AdminCommunityMembersPage();

    expect(mocks.moderation).not.toHaveBeenCalled();
    expect(mocks.profiles).not.toHaveBeenCalled();
  });
});
