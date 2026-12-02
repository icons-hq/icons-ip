import { MembersSection } from '@/components/admin/sections/Members';
import { KakaoUnlinkQueueNotice } from '@/components/admin/screens/KakaoUnlinkWithdrawalQueueScreen';
import { requireAdminScreenAccess } from '@/lib/admin/guard.server';
import { loadKakaoUnlinkWithdrawalQueue } from '@/lib/admin/kakao-unlink-withdrawal.server';
import { getAdminMemberSummaries, getAdminMemberWithdrawalReasonSummary, type AdminMemberWithdrawalReasonSummary } from '@/lib/admin/members.server';
import { AdminNotice } from '@/components/admin/console/AdminKit';
import { MEMBER_WITHDRAWAL_REASONS } from '@/lib/account-deletion';
import { notePiiAccess } from '@/lib/admin/pii-access-log.server';

export default async function AdminCommunityMembersPage() {
  const auth = await requireAdminScreenAccess('/admin/community/members');

  const [members, kakaoUnlinkQueue, withdrawalSummary] = await Promise.all([
    getAdminMemberSummaries(''), loadKakaoUnlinkWithdrawalQueue(), getAdminMemberWithdrawalReasonSummary(),
  ]);
  /* 처음 열 때 보이는 최근 회원 목록(닉네임·가린 이메일)도 회원 검색과 같은 접속기록을 남긴다(실패해도 연다). */
  await notePiiAccess({ actorId: auth.user.id, action: 'search', surface: 'member.search', path: '/admin/community/members', subjectKind: 'member',
    subjectIds: members.map((member) => member.id), subjectCount: members.length, detail: { queried: false } });

  /*
   * key로 검색·정지 상태를 담은 useActionState를 갈아끼운다. 정지/해제 후
   * revalidate가 새 목록을 내려도 key가 그대로면 화면은 옛 상태를 계속 쓴다.
   */
  /* 카카오 연결 해제 탈퇴 검토 대기는 건수만 알리고 목록 화면으로 잇는다(읽지 못하면 안내를 그리지 않는다). */
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <KakaoUnlinkQueueNotice count={kakaoUnlinkQueue?.length ?? 0} />
      <WithdrawalSummaryNotice summary={withdrawalSummary} />
      <MembersSection
        actor={{ id: auth.user.id, role: auth.role ?? 'staff' }}
        initialMembers={members}
        key={JSON.stringify(members.map((member) => [member.id, member.role, member.suspendedAt, member.withdrawal ?? null]))}
      />
    </div>
  );
}

const REASON_LABELS: Record<string, string> = {
  ...Object.fromEntries(MEMBER_WITHDRAWAL_REASONS.map((reason) => [reason.code, reason.label])),
  none: '고르지 않음',
};

/** 고객 직접 탈퇴(ADR-0054)의 최근 30일 신청 수·사유와 지금 탈퇴 예정인 회원 수. 신청이 없으면 그리지 않는다. */
function WithdrawalSummaryNotice({ summary }: { summary: AdminMemberWithdrawalReasonSummary | null }) {
  if (!summary || (summary.requests === 0 && summary.scheduled === 0)) return null;
  return (
    <AdminNotice title={`최근 ${summary.days}일 탈퇴 신청 ${summary.requests.toLocaleString('ko-KR')}건 · 지금 탈퇴 예정 ${summary.scheduled.toLocaleString('ko-KR')}명`} tone="info">
      {summary.reasons.length
        ? `떠나는 이유: ${summary.reasons.map((entry) => `${Object.hasOwn(REASON_LABELS, entry.reason) ? REASON_LABELS[entry.reason] : '기타'} ${entry.count.toLocaleString('ko-KR')}건`).join(' · ')}`
        : '고른 사유가 없습니다.'}
      {' '}탈퇴 예정 회원은 목록의 &lsquo;탈퇴 예정&rsquo; 배지로 보이고, 예정일이 지나면 자동으로 탈퇴 처리됩니다.
    </AdminNotice>
  );
}
