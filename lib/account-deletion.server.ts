import 'server-only';

import {
  parseMemberWithdrawalPreview,
  UNAVAILABLE_MEMBER_WITHDRAWAL_PRESENTATION,
  type MemberWithdrawalPresentation,
} from './account-deletion';
import { createClient } from './supabase/server';

/** 마이페이지 안내 띠용: 탈퇴 예정이면 처리 예정 시각(ISO), 아니면 null. 읽지 못해도 null(띠를 그리지 않는다). */
export async function getMemberWithdrawalSchedule(): Promise<string | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('get_my_member_withdrawal_schedule');
  return !error && typeof data === 'string' && Number.isFinite(Date.parse(data)) ? data : null;
}

/** 회원 탈퇴 화면(설정 하단·/settings/delete-account)이 읽는 본인 탈퇴 상태. 읽지 못하면 신청할 수 없음으로 본다. */
export async function getMemberWithdrawalPresentation(): Promise<MemberWithdrawalPresentation> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('preview_my_member_withdrawal');
  if (error) return UNAVAILABLE_MEMBER_WITHDRAWAL_PRESENTATION;
  return parseMemberWithdrawalPreview(data);
}
