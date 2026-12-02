import { timingSafeEqual } from 'node:crypto';
import { formatMemberWithdrawalDate } from '@/lib/account-deletion';
import { banWithdrawnMemberSignin, eraseWithdrawnMemberAvatar } from '@/lib/admin/member-withdrawal.server';
import { sendMemberWithdrawalCompletedEmail } from '@/lib/email/transactional.server';
import { unlinkKakaoUser } from '@/lib/kakao/user-unlink.server';
import { createServiceClient } from '@/lib/supabase/service';
import { startCronRun } from '@/lib/system-health/cron-run.server';
import { isUuid } from '@/lib/uuid';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 90;
const headers = { 'Cache-Control': 'private, no-store, max-age=0' };
/* 회원마다 Auth·Storage·카카오(5초 제한)·메일을 차례로 부르므로 한 번에 10명씩 — 90초 안에 끝낸다. */
const BATCH = 10;

interface Followup {
  userId: string;
  basis: string;
  processedAt: string;
  signinBlockPending: boolean;
  avatarErasePending: boolean;
  kakaoUserIds: string[];
  completionNotice: string | null;
}

function parseFollowup(value: unknown): Followup | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  if (!isUuid(row.userId) || typeof row.basis !== 'string' || typeof row.processedAt !== 'string'
    || typeof row.signinBlockPending !== 'boolean' || typeof row.avatarErasePending !== 'boolean'
    || !Array.isArray(row.kakaoUserIds) || !row.kakaoUserIds.every((id) => typeof id === 'string')
    || (row.completionNotice !== null && typeof row.completionNotice !== 'string')) return null;
  return row as unknown as Followup;
}

/**
 * 회원 탈퇴 cron(10분, ADR-0054).
 * 1) 고객이 직접 신청한 탈퇴의 예정일이 지난 회원을 처리한다(진행 중 거래가 남으면 DB가 보류하고 1시간 뒤 다시 본다).
 * 2) 처리한 회원(운영자 처리분 포함)의 앱 쪽 후속을 마무리한다: 재로그인 차단(Auth ban) → DB 확인, 프로필 사진 Storage 삭제 → DB 확인,
 *    카카오 쪽 연결 끊기, 본인 신청 처리의 완료 안내 메일. 실패한 단계는 다음 실행에 다시 한다(회원마다 따로).
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET, authorization = request.headers.get('authorization');
  if (!secret || !authorization?.startsWith('Bearer ')) return Response.json({ ok: false }, { status: 401, headers });
  const actual = Buffer.from(authorization.slice(7)), expected = Buffer.from(secret);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return Response.json({ ok: false }, { status: 401, headers });
  const run = startCronRun('member-withdrawals');
  try {
    const client = createServiceClient();
    const due = await client.rpc('service_list_due_member_withdrawals', { p_limit: BATCH });
    if (due.error || !Array.isArray(due.data) || due.data.length > BATCH || !due.data.every(isUuid)) throw new Error('member_withdrawal_due_list_failed');
    let processed = 0, waiting = 0, failed = 0;
    for (const userId of due.data) {
      const result = await client.rpc('service_process_due_member_withdrawal', { p_user: userId });
      const status = result.data && typeof result.data === 'object' ? (result.data as { status?: unknown }).status : null;
      if (result.error || typeof status !== 'string') { failed++; continue; }
      if (status === 'processed') processed++;
      else if (status === 'blocked') waiting++;
      else if (status === 'error') failed++;
    }

    const listed = await client.rpc('service_member_withdrawal_followups', { p_limit: BATCH });
    if (listed.error || !Array.isArray(listed.data) || listed.data.length > BATCH) throw new Error('member_withdrawal_followup_list_failed');
    let signinBlocked = 0, avatarsErased = 0, kakaoUnlinked = 0, notices = 0;
    for (const value of listed.data) {
      const item = parseFollowup(value);
      if (!item) { failed++; continue; }
      if (item.signinBlockPending) {
        const confirmed = await banWithdrawnMemberSignin(item.userId, client)
          && !(await client.rpc('service_confirm_member_withdrawal_signin_block', { p_user: item.userId })).error;
        if (confirmed) signinBlocked++; else failed++;
      }
      if (item.avatarErasePending) {
        if (await eraseWithdrawnMemberAvatar(client, item.userId, undefined, 'service')) avatarsErased++; else failed++;
      }
      for (const kakaoUserId of item.kakaoUserIds) {
        const unlinked = await unlinkKakaoUser(kakaoUserId);
        const finished = await client.rpc('service_finish_member_withdrawal_kakao_unlink', {
          p_user: item.userId, p_provider_id: kakaoUserId, p_ok: unlinked.ok, p_error: unlinked.ok ? null : unlinked.reason,
        });
        if (unlinked.ok && !finished.error) kakaoUnlinked++;
        else if (finished.error || (!unlinked.ok && unlinked.reason !== 'unconfigured')) failed++;
      }
      if (item.basis === 'self') {
        const sent = item.completionNotice
          ? await sendMemberWithdrawalCompletedEmail({
            userId: item.userId, recipient: item.completionNotice, processedDate: formatMemberWithdrawalDate(item.processedAt),
          })
          : { status: 'skipped' as const, reason: 'recipient_missing' };
        // 보냈거나 이미 보냈거나 받을 주소가 없을 때만 끝낸다. 발송 중(다른 실행)·실패·설정 없음은 이메일을 지우는 3일 안에 다시 시도한다.
        const settled = sent.status === 'sent'
          || (sent.status === 'skipped' && (sent.reason === 'already_delivered' || sent.reason === 'recipient_missing'));
        if (settled) {
          const marked = await client.rpc('service_mark_member_withdrawal_completion_notice', { p_user: item.userId });
          if (marked.error) failed++; else if (marked.data === true && sent.status === 'sent') notices++;
        } else {
          failed++;
        }
      }
    }
    return run.finish(Response.json(
      { ok: failed === 0, processed, waiting, signinBlocked, avatarsErased, kakaoUnlinked, notices, failed },
      { status: failed ? 503 : 200, headers },
    ));
  } catch (error) {
    return run.fail(error, Response.json({ ok: false }, { status: 503, headers }));
  }
}
