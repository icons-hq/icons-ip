export const OVERSEAS_METHOD = 'overseas_photo@2026-11-26';
export const PREVIOUS_DOCUMENT_METHOD = 'overseas_document@2026-11-26';
export const OVERSEAS_REVIEW_PATH = '/my/adult-verification/overseas';
export const OVERSEAS_ADMIN_PATH = '/admin/settings/overseas-adult';
export const OVERSEAS_PRIVACY_EFFECTIVE_DATE = '2026-11-26';
export const OVERSEAS_UPLOAD_LIMIT = 3 * 1024 * 1024;
/** 설정 화면의 거주 국가·지역 칸. 거주 국가(KR)만으로 국내 회원인 회원을 성인 인증 화면에서 이리로 보낸다(2026-12-02). */
export const RESIDENCE_COUNTRY_SECTION_ID = 'residence-country';
export const RESIDENCE_COUNTRY_SETTINGS_HREF = `/settings#${RESIDENCE_COUNTRY_SECTION_ID}`;

export interface OverseasRequest {
  number: number;
  id: string;
  state: 'draft' | 'uploading' | 'pending' | 'reviewing' | 'purging' | 'closed';
  outcome: 'approved' | 'underage' | 'rejected' | 'expired' | 'cancelled' | null;
  expiresAt: string;
  validUntil: string | null;
}
export interface OverseasQueueItem {
  number: number;
  id: string;
  submittedAt: string;
}
export type OverseasIntakeStatus = 'open' | 'policy_pending' | 'store_closed' | 'review_paused';

export interface OverseasRequestStatus {
  /** 'domestic'은 국내 휴대폰 인증이 이미 유효한 회원, 'domestic_member'는 거주 국가가 한국이거나 인증한 번호가 +82인 회원이다. */
  intakeStatus: OverseasIntakeStatus | 'domestic' | 'domestic_member';
  /** 거주 국가가 한국이라서만 국내 회원이다(+82 번호 인증 없음). 설정에서 거주 국가를 바꾸면 해외 신분증 신청이 열린다. */
  residenceChangeOpens?: boolean;
  request: OverseasRequest | null;
  checkedAt: string;
}

/**
 * 해외 신분증 업로드 경로가 거절 이유를 알리는 응답 머리. 국내 회원(거주 국가 KR 또는 인증 번호 +82)은 휴대폰
 * 본인확인으로 성인 인증하므로 접수를 받지 않는다. 같은 403이 다른 이유로도 나가서 머리 값으로 구분한다.
 */
export const OVERSEAS_REASON_HEADER = 'X-Overseas-Reason';
export const OVERSEAS_DOMESTIC_MEMBER = 'domestic_member';

export type DocumentGender = 'M' | 'F' | 'X';
export type DocumentIdentity = { name: string; gender: DocumentGender };

export function documentIdentity(name: unknown, gender: unknown): DocumentIdentity | null {
  if (typeof name !== 'string' || (gender !== 'M' && gender !== 'F' && gender !== 'X')) return null;
  const normalized = name.trim().normalize('NFC');
  if (normalized.length > 100 || !/\p{Script=Latin}/u.test(normalized)
    || !/^[\p{Script=Latin}\p{Mark} .’'\p{Dash_Punctuation}]+$/u.test(normalized)) return null;
  return { name: normalized, gender };
}
