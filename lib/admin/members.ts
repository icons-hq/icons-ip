import { isLoyaltyGrade } from '@/lib/loyalty';
import { isUuid } from '@/lib/uuid';
import type { ManagerRole } from './access';
import type { MemberWithdrawalStatus } from './member-withdrawal';
import type { MemberVerificationLimits } from './member-verification-limits';
export type AdminMemberRole = 'user' | 'staff' | 'admin';

export interface AdminMemberSummary {
  id: string;
  nickname: string;
  maskedEmail: string;
  role: AdminMemberRole;
  createdAt: string;
  suspendedAt: string | null;
  /** 같은 검색에 맞는 전체 회원 수(목록은 그중 앞의 일부만 싣는다). 조회가 주지 않으면 없다. */
  totalCount?: number;
  /** 고객이 직접 신청한 탈퇴 예정(scheduled) 또는 처리된 탈퇴(processed, ADR-0054). 없거나 읽지 못하면 키가 없다. */
  withdrawal?: 'scheduled' | 'processed';
}

export interface AdminMemberDetail {
  id: string;
  nickname: string;
  email: string;
  role: AdminMemberRole;
  createdAt: string;
  consents: {
    terms: boolean;
    privacy: boolean;
    marketing: boolean;
  };
  suspendedAt: string | null;
  suspensionReason: string | null;
  /** 회원 등급(무료 Loyalty). 상세 로드가 profiles 에서 병합한다. */
  loyaltyGrade: string;
  goodsOrderCount: number;
  ticketOrderCount: number;
  submittedReportCount: number;
  receivedReportCount: number;
  /** Current DB decision; absence never grants an action. */
  moderation?: { managerRole: ManagerRole | null; canModerate: boolean };
  /** 문의로 받은 탈퇴의 처리 상태(고객 상세가 병합). null은 읽지 못함 — 처리 동작을 그리지 않는다. */
  withdrawal?: MemberWithdrawalStatus | null;
  verificationLimits?: MemberVerificationLimits | null;
}

export type AdminMemberFormResult<T> =
  | { ok: true; value: T }
  | { ok: false; errors: Record<string, string> };

const MEMBER_ROLES = new Set<AdminMemberRole>(['user', 'staff', 'admin']);

function readString(formData: FormData, key: string) {
  const value = formData.get(key);
  return typeof value === 'string' ? value.trim() : '';
}

export function normalizeAdminMemberSearchForm(
  formData: FormData,
): AdminMemberFormResult<{ query: string }> {
  const query = readString(formData, 'query');
  if (query.length > 100) {
    return { ok: false, errors: { query: '검색어는 100자 이하로 입력해주세요.' } };
  }
  return { ok: true, value: { query } };
}

export function normalizeAdminMemberDetailForm(
  formData: FormData,
): AdminMemberFormResult<{ profileId: string }> {
  const profileId = readString(formData, 'profileId');
  return isUuid(profileId)
    ? { ok: true, value: { profileId: profileId.toLowerCase() } }
    : { ok: false, errors: { profileId: '회원을 찾을 수 없습니다.' } };
}

export function normalizeAdminMemberSuspensionForm(
  formData: FormData,
): AdminMemberFormResult<{ profileId: string; reason: string }> {
  const target = normalizeAdminMemberDetailForm(formData);
  const reason = readString(formData, 'reason');
  const errors = target.ok ? {} : { ...target.errors };

  if (reason.length < 1 || reason.length > 200) {
    errors.reason = '내부 사유는 1자 이상 200자 이하로 입력해주세요.';
  }
  if (Object.keys(errors).length) return { ok: false, errors };

  return {
    ok: true,
    value: {
      profileId: target.ok ? target.value.profileId : '',
      reason,
    },
  };
}

export function normalizeAdminMemberLoyaltyForm(
  formData: FormData,
): AdminMemberFormResult<{ profileId: string; grade: string; note: string }> {
  const target = normalizeAdminMemberDetailForm(formData);
  const grade = readString(formData, 'grade');
  const note = readString(formData, 'note');
  const errors = target.ok ? {} : { ...target.errors };

  if (!isLoyaltyGrade(grade)) {
    errors.grade = '보정할 등급을 선택해주세요.';
  }
  if (note.length < 1 || note.length > 200) {
    errors.note = '보정 사유는 1자 이상 200자 이하로 입력해주세요.';
  }
  if (Object.keys(errors).length) return { ok: false, errors };

  return {
    ok: true,
    value: {
      profileId: target.ok ? target.value.profileId : '',
      grade,
      note,
    },
  };
}

export function canModerateAdminMember(input: {
  actorId: string;
  memberId: string;
  moderation: AdminMemberDetail['moderation'];
}) {
  return input.actorId !== input.memberId && input.moderation?.canModerate === true;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requiredString(value: unknown) {
  return typeof value === 'string' && value.trim() ? value : null;
}

function optionalString(value: unknown) {
  return value === null ? null : requiredString(value);
}

function nonNegativeCount(value: unknown) {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN;
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

export function parseAdminMemberSummary(value: unknown): AdminMemberSummary | null {
  if (!isRecord(value)) return null;
  const id = requiredString(value.profile_id);
  const nickname = requiredString(value.nickname);
  const maskedEmail = requiredString(value.masked_email);
  const role = value.role;
  const createdAt = requiredString(value.created_at);
  const suspendedAt = optionalString(value.suspended_at);

  if (!id || !isUuid(id) || !nickname || !maskedEmail || !createdAt) return null;
  if (typeof role !== 'string' || !MEMBER_ROLES.has(role as AdminMemberRole)) return null;
  if (value.suspended_at !== null && !suspendedAt) return null;
  const totalCount = value.total_count;

  return {
    id,
    nickname,
    maskedEmail,
    role: role as AdminMemberRole,
    createdAt,
    suspendedAt,
    ...(typeof totalCount === 'number' && Number.isSafeInteger(totalCount) && totalCount >= 0 ? { totalCount } : {}),
  };
}

export function parseAdminMemberDetail(value: unknown): AdminMemberDetail | null {
  if (!isRecord(value)) return null;
  const id = requiredString(value.profile_id);
  const nickname = requiredString(value.nickname);
  const email = requiredString(value.email);
  const role = value.role;
  const createdAt = requiredString(value.created_at);
  const suspendedAt = optionalString(value.suspended_at);
  const suspensionReason = optionalString(value.suspension_reason);
  const consents = isRecord(value.consents) ? value.consents : null;
  const goodsOrderCount = nonNegativeCount(value.goods_order_count);
  const ticketOrderCount = nonNegativeCount(value.ticket_order_count);
  const submittedReportCount = nonNegativeCount(value.submitted_report_count);
  const receivedReportCount = nonNegativeCount(value.received_report_count);

  if (
    !id
    || !isUuid(id)
    || !nickname
    || !email
    || typeof role !== 'string'
    || !MEMBER_ROLES.has(role as AdminMemberRole)
    || !createdAt
    || (value.suspended_at !== null && !suspendedAt)
    || (value.suspension_reason !== null && !suspensionReason)
    || !consents
    || goodsOrderCount === null
    || ticketOrderCount === null
    || submittedReportCount === null
    || receivedReportCount === null
  ) return null;

  return {
    id,
    nickname,
    email,
    role: role as AdminMemberRole,
    createdAt,
    /* 기존 상세 반환형에는 없다 — getAdminMemberDetail이 최소 권한 projection의 실제 등급으로 덮어쓴다. */
    loyaltyGrade: 'welcome',
    consents: {
      terms: consents.terms === true,
      privacy: consents.privacy === true,
      marketing: consents.marketing === true,
    },
    suspendedAt,
    suspensionReason,
    goodsOrderCount,
    ticketOrderCount,
    submittedReportCount,
    receivedReportCount,
  };
}
