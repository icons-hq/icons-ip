const { legacyOperatorAccessFixture } = await vi.hoisted(() => import('@/lib/admin/access.test-fixtures'));
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getAdminMemberDetail, getAdminMemberSummaries, getAdminMemberWithdrawalReasonSummary } from './members.server';

const profileId = '11111111-1111-4111-8111-111111111111';

const mocks = vi.hoisted(() => ({
  auth: {
    isConfigured: true,
    user: { id: 'staff-1', email: 'staff@icons.gg' },
    role: 'staff' as 'user' | 'staff' | 'admin',
    isStaff: true, operatorAccess: legacyOperatorAccessFixture(),
  } as {
    isConfigured: boolean;
    user: { id: string; email: string | null } | null;
    role: 'user' | 'staff' | 'admin' | null;
    isStaff: boolean; operatorAccess?: ReturnType<typeof legacyOperatorAccessFixture>;
  },
  rpc: vi.fn(),
  gradeSelect: vi.fn(),
  moderation: vi.fn(),
}));

vi.mock('./member-moderation.server', () => ({ getMemberModerationContext: mocks.moderation }));
vi.mock('@/lib/auth/admin', () => ({ getCurrentAdminAuthState: () => mocks.auth }));
vi.mock('@/lib/admin/members', async () => await import('./members'));
vi.mock('@/lib/supabase/server', () => ({
  createClient: () => ({
    rpc: mocks.rpc,
    from: () => ({
      select: () => ({
        eq: () => ({ maybeSingle: mocks.gradeSelect }),
      }),
    }),
  }),
}));
vi.mock('next/navigation', () => ({
  redirect: (path: string) => { throw new Error(`NEXT_REDIRECT:${path}`); },
  notFound: () => { throw new Error('NEXT_NOT_FOUND'); },
}));

describe('admin member loaders', () => {
  beforeEach(() => {
    mocks.auth = {
      isConfigured: true,
      user: { id: 'staff-1', email: 'staff@icons.gg' },
      role: 'staff',
      isStaff: true, operatorAccess: legacyOperatorAccessFixture(),
    };
    mocks.rpc.mockReset();
    mocks.moderation.mockReset().mockResolvedValue({ managerRole: null, canModerate: true, loyaltyGrade: 'silver' });
    mocks.gradeSelect.mockReset();
    mocks.gradeSelect.mockResolvedValue({ data: { loyalty_grade: 'silver' }, error: null });
  });

  it('목록에는 DB가 마스킹한 이메일과 최소 필드만 반환한다', async () => {
    mocks.rpc.mockResolvedValueOnce({
      data: [{
        profile_id: profileId,
        nickname: '팬일호',
        masked_email: 'f***@icons.gg',
        role: 'user',
        created_at: '2026-07-01T00:00:00.000Z',
        suspended_at: null,
      }],
      error: null,
    }).mockResolvedValueOnce({ data: {}, error: null });

    const result = await getAdminMemberSummaries('fan');
    expect(result).toEqual([{
      id: profileId,
      nickname: '팬일호',
      maskedEmail: 'f***@icons.gg',
      role: 'user',
      createdAt: '2026-07-01T00:00:00.000Z',
      suspendedAt: null,
    }]);
    expect(mocks.rpc).toHaveBeenNthCalledWith(1, 'admin_search_members', { target_query: 'fan' });
    expect(result[0]).not.toHaveProperty('suspensionReason');
    expect(result[0]).not.toHaveProperty('withdrawal');
    /* 검색 한 번 + 탈퇴 상태 배지 한 번. */
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
  });

  it('명시적으로 연 상세에만 전체 이메일·현재 동의·내부 사유·집계를 반환한다', async () => {
    mocks.rpc.mockResolvedValueOnce({
      data: [{
        profile_id: profileId,
        nickname: '팬일호',
        email: 'fan@example.test',
        role: 'user',
        created_at: '2026-07-01T00:00:00.000Z',
        consents: { terms: true, privacy: true, marketing: false },
        suspended_at: '2026-07-17T01:00:00.000Z',
        suspension_reason: '내부 사유',
        goods_order_count: '2',
        ticket_order_count: '3',
        submitted_report_count: '4',
        received_report_count: '5',
      }],
      error: null,
    }).mockResolvedValueOnce({ data: null, error: { message: 'unavailable' } });

    await expect(getAdminMemberDetail(profileId)).resolves.toMatchObject({
      id: profileId,
      email: 'fan@example.test',
      consents: { terms: true, privacy: true, marketing: false },
      suspensionReason: '내부 사유',
      goodsOrderCount: 2,
      ticketOrderCount: 3,
      submittedReportCount: 4,
      receivedReportCount: 5,
      loyaltyGrade: 'silver',
      verificationLimits: null,
      moderation: { managerRole: null, canModerate: true, loyaltyGrade: 'silver' },
    });
    expect(mocks.rpc).toHaveBeenCalledWith('admin_get_member_detail', { target_profile_id: profileId });
    expect(mocks.rpc).toHaveBeenCalledWith('admin_member_verification_limits', { p_user_id: profileId });
    expect(mocks.moderation).toHaveBeenCalledWith(profileId);
  });

  it('비로그인과 비staff는 PII RPC 전에 차단한다', async () => {
    mocks.auth = { isConfigured: true, user: null, role: null, isStaff: false };
    await expect(getAdminMemberSummaries()).rejects.toThrow('NEXT_REDIRECT:/login?next=%2Fadmin');

    mocks.auth = {
      isConfigured: true,
      user: { id: 'fan-1', email: 'fan@icons.gg' },
      role: 'user',
      isStaff: false,
    };
    await expect(getAdminMemberDetail(profileId)).rejects.toThrow('NEXT_NOT_FOUND');
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('DB 오류 원문을 브라우저 경계로 전달하지 않는다', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'private db detail' } });
    await expect(getAdminMemberSummaries()).rejects.toThrow('Failed to load admin members');
    await expect(getAdminMemberDetail(profileId)).rejects.toThrow('Failed to load admin member detail');
  });
  describe('탈퇴 상태 배지(ADR-0054)', () => {
    const otherId = '22222222-2222-4222-8222-222222222222';
    const thirdId = '33333333-3333-4333-8333-333333333333';
    const row = (id: string, nickname: string) => ({
      profile_id: id, nickname, masked_email: `${nickname}***@icons.gg`, role: 'user', created_at: '2026-07-01T00:00:00.000Z', suspended_at: null,
    });
    const searchResult = { data: [row(profileId, '팬일'), row(otherId, '팬이'), row(thirdId, '팬삼')], error: null };

    it('목록에 보이는 회원 id만 모아 한 번에 묻고, 예정·처리 상태를 withdrawal로 붙인다', async () => {
      mocks.rpc.mockResolvedValueOnce(searchResult)
        .mockResolvedValueOnce({ data: { [profileId]: 'scheduled', [otherId]: 'processed' }, error: null });

      const members = await getAdminMemberSummaries();

      expect(mocks.rpc).toHaveBeenCalledTimes(2);
      expect(mocks.rpc).toHaveBeenNthCalledWith(1, 'admin_search_members', { target_query: null });
      expect(mocks.rpc).toHaveBeenNthCalledWith(2, 'admin_member_withdrawal_states', { target_profile_ids: [profileId, otherId, thirdId] });
      expect(members.map((member) => [member.id, member.withdrawal])).toEqual([
        [profileId, 'scheduled'], [otherId, 'processed'], [thirdId, undefined],
      ]);
      /* 상태가 없는 회원에는 키 자체를 만들지 않는다. */
      expect(members[2]).not.toHaveProperty('withdrawal');
      expect(members[0]).toMatchObject({ nickname: '팬일', maskedEmail: '팬일***@icons.gg' });
    });

    it('모르는 상태 값(none·빈 값·객체 등)은 붙이지 않는다', async () => {
      mocks.rpc.mockResolvedValueOnce(searchResult)
        .mockResolvedValueOnce({ data: { [profileId]: 'none', [otherId]: { state: 'scheduled' }, [thirdId]: null }, error: null });

      const members = await getAdminMemberSummaries();

      for (const member of members) expect(member).not.toHaveProperty('withdrawal');
    });

    it('상태를 읽지 못해도(오류·빈 응답·객체가 아닌 응답) 목록은 그대로 보인다', async () => {
      const plain = [profileId, otherId, thirdId].map((id) => expect.objectContaining({ id }));
      for (const states of [
        { data: null, error: { message: 'private states error' } },
        { data: null, error: null },
        { data: [profileId], error: null },
        { data: 'scheduled', error: null },
      ]) {
        mocks.rpc.mockReset();
        mocks.rpc.mockResolvedValueOnce(searchResult).mockResolvedValueOnce(states);

        const members = await getAdminMemberSummaries();

        expect(members).toEqual(plain);
        for (const member of members) expect(member).not.toHaveProperty('withdrawal');
      }
    });

    it('회원이 하나도 없으면 상태 조회를 부르지 않는다', async () => {
      mocks.rpc.mockResolvedValueOnce({ data: [], error: null });

      await expect(getAdminMemberSummaries('없는 사람')).resolves.toEqual([]);
      expect(mocks.rpc).toHaveBeenCalledTimes(1);
    });

    it('목록 조회가 실패하면 상태 조회까지 가지 않고 오류 원문을 내지 않는다', async () => {
      mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: 'private db detail' } });

      await expect(getAdminMemberSummaries()).rejects.toThrow('Failed to load admin members');
      expect(mocks.rpc).toHaveBeenCalledTimes(1);
    });
  });

  describe('getAdminMemberWithdrawalReasonSummary', () => {
    const summary = {
      days: 30,
      requests: 5,
      scheduled: 2,
      reasons: [{ reason: 'price', count: 3 }, { reason: 'none', count: 2 }],
    };

    it('최근 30일 집계를 묻고 검증한 모양으로 돌려준다', async () => {
      mocks.rpc.mockResolvedValueOnce({ data: summary, error: null });

      await expect(getAdminMemberWithdrawalReasonSummary()).resolves.toEqual(summary);
      expect(mocks.rpc).toHaveBeenCalledWith('admin_member_withdrawal_reason_summary', { target_days: 30 });
    });

    it('신청이 없으면 0건과 빈 사유 목록을 그대로 돌려준다', async () => {
      mocks.rpc.mockResolvedValueOnce({ data: { days: 30, requests: 0, scheduled: 0, reasons: [] }, error: null });

      await expect(getAdminMemberWithdrawalReasonSummary()).resolves.toEqual({ days: 30, requests: 0, scheduled: 0, reasons: [] });
    });

    it('모양이 어긋난 사유 줄만 걸러 내고 나머지 집계는 그대로 둔다', async () => {
      mocks.rpc.mockResolvedValueOnce({
        data: {
          ...summary,
          reasons: [
            { reason: 'price', count: 3 }, null, 'privacy', { reason: 7, count: 1 }, { reason: 'other', count: -1 },
            { reason: 'delivery', count: 1.5 }, { reason: 'usability' }, { reason: 'not_using', count: 1 },
          ],
          subjectUserIds: ['secret'],
        },
        error: null,
      });

      const result = await getAdminMemberWithdrawalReasonSummary();

      expect(result).toEqual({ ...summary, reasons: [{ reason: 'price', count: 3 }, { reason: 'not_using', count: 1 }] });
      expect(JSON.stringify(result)).not.toContain('secret');
    });

    it.each([
      ['DB 오류', { data: summary, error: { message: 'operator_capability_required' } }],
      ['빈 응답', { data: null, error: null }],
      ['객체가 아닌 응답', { data: 'summary', error: null }],
      ['days 없음', { data: { ...summary, days: undefined }, error: null }],
      ['requests가 음수', { data: { ...summary, requests: -1 }, error: null }],
      ['scheduled가 소수', { data: { ...summary, scheduled: 0.5 }, error: null }],
      ['requests가 문자열', { data: { ...summary, requests: '5' }, error: null }],
      ['reasons가 배열이 아님', { data: { ...summary, reasons: { price: 3 } }, error: null }],
    ])('읽지 못하면 null이라 화면이 안내 줄을 그리지 않는다: %s', async (_label, result) => {
      mocks.rpc.mockResolvedValueOnce(result);

      await expect(getAdminMemberWithdrawalReasonSummary()).resolves.toBeNull();
    });
  });
});
