import 'server-only';

import { notFound, redirect } from 'next/navigation';
import { hasAdminCapability } from './access';
import { getCurrentAdminAuthState } from '@/lib/auth/admin';
import {
  parseAdminMemberDetail,
  parseAdminMemberSummary,
  type AdminMemberDetail,
  type AdminMemberSummary,
} from '@/lib/admin/members';
import { createClient } from '@/lib/supabase/server';
import { getMemberModerationContext } from './member-moderation.server';
import { getMemberVerificationLimits } from './member-verification-limits.server';

async function requireStaffMemberAccess() {
  const auth = await getCurrentAdminAuthState();
  if (!auth.isConfigured || !auth.user) redirect(`/login?next=${encodeURIComponent('/admin')}`);
  if (!auth.isStaff || !hasAdminCapability(auth, 'platform.manage')) notFound();
}

export async function getAdminMemberSummaries(query = ''): Promise<AdminMemberSummary[]> {
  await requireStaffMemberAccess();
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('admin_search_members', {
    target_query: query || null,
  });

  if (error || !Array.isArray(data)) throw new Error('Failed to load admin members');
  const records = data.map(parseAdminMemberSummary);
  if (records.some((record) => record === null)) throw new Error('Failed to load admin members');
  const members = records as AdminMemberSummary[];
  /* 탈퇴 예정·탈퇴 배지(ADR-0054). 읽지 못해도 목록은 그대로 보인다. */
  if (members.length === 0) return members;
  const states = await supabase.rpc('admin_member_withdrawal_states', { target_profile_ids: members.map((member) => member.id) });
  if (states.error || !states.data || typeof states.data !== 'object' || Array.isArray(states.data)) return members;
  const map = states.data as Record<string, unknown>;
  return members.map((member) => {
    const state = map[member.id];
    return state === 'scheduled' || state === 'processed' ? { ...member, withdrawal: state } : member;
  });
}

export interface AdminMemberWithdrawalReasonSummary {
  days: number;
  requests: number;
  scheduled: number;
  reasons: { reason: string; count: number }[];
}

/** 최근 탈퇴 신청 수·사유(회원과 연결하지 않은 집계)와 지금 탈퇴 예정인 회원 수. 읽지 못하면 null — 화면은 줄을 그리지 않는다. */
export async function getAdminMemberWithdrawalReasonSummary(): Promise<AdminMemberWithdrawalReasonSummary | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('admin_member_withdrawal_reason_summary', { target_days: 30 });
  if (error || !data || typeof data !== 'object') return null;
  const value = data as Record<string, unknown>;
  const count = (input: unknown) => typeof input === 'number' && Number.isSafeInteger(input) && input >= 0;
  if (!count(value.days) || !count(value.requests) || !count(value.scheduled) || !Array.isArray(value.reasons)) return null;
  const reasons = value.reasons.filter((entry): entry is { reason: string; count: number } => Boolean(entry) && typeof entry === 'object'
    && typeof (entry as { reason?: unknown }).reason === 'string' && count((entry as { count?: unknown }).count));
  return { days: value.days as number, requests: value.requests as number, scheduled: value.scheduled as number, reasons };
}

export async function getAdminMemberDetail(profileId: string): Promise<AdminMemberDetail | null> {
  await requireStaffMemberAccess();
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('admin_get_member_detail', {
    target_profile_id: profileId,
  });

  if (error || !Array.isArray(data)) throw new Error('Failed to load admin member detail');
  if (data.length === 0) return null;
  if (data.length !== 1) throw new Error('Failed to load admin member detail');
  const record = parseAdminMemberDetail(data[0]);
  if (!record) throw new Error('Failed to load admin member detail');

  const [moderation, verificationLimits] = await Promise.all([
    getMemberModerationContext(profileId), getMemberVerificationLimits(profileId),
  ]);
  if (!moderation.loyaltyGrade) return null;

  return {
    ...record,
    moderation,
    verificationLimits,
    loyaltyGrade: moderation.loyaltyGrade,
  };
}
