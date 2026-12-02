/*
 * 반품·교환 요청에서 고객에게 1:1 문의 보내기(2026-12-02 MD 요청, migration 20261202110000).
 *
 * 하자·오배송으로 접수했는데 회수해 보니 아니면 상품을 돌려보내고 왕복 배송비를 받아야 하고, 그 사이 고객에게 묻거나 알릴 일이 생긴다.
 * 운영자가 요청 상세에서 글을 쓰면 그 고객의 1:1 문의가 새로 열리고(첫 메시지 = 운영자 안내) 고객은 알림·메일을 받아 같은 문의에
 * 답장한다. 이후 대화는 상담 화면에서 이어 간다. 이 파일은 서버 액션과 화면이 함께 쓰는 문구·검증이다.
 */

export const CLAIM_INQUIRY_BODY_MIN = 2;
export const CLAIM_INQUIRY_BODY_MAX = 2000;

export interface ClaimInquirySent {
  inquiryId: string;
  reference: number;
  /** 메일이 나갔는지. 알림은 DB가 함께 넣으므로 메일만 따로 실패할 수 있다. */
  emailSent: boolean;
}

export type ClaimInquiryResult = { sent: ClaimInquirySent } | { error: string; uncertain?: boolean };

export function normalizeClaimInquiryBody(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const body = value.trim();
  const length = [...body].length;
  return length >= CLAIM_INQUIRY_BODY_MIN && length <= CLAIM_INQUIRY_BODY_MAX ? body : null;
}

export const CLAIM_INQUIRY_BODY_MESSAGE = `고객에게 보낼 내용을 ${CLAIM_INQUIRY_BODY_MIN}~${CLAIM_INQUIRY_BODY_MAX.toLocaleString('ko-KR')}자로 적어주세요.`;

/** DB 거절을 운영자 말로 옮긴다. 결과를 모르면(연결 끊김 등) 같은 내용으로 다시 보내라고 한다 — 같은 작업 번호라 두 번 열리지 않는다. */
export function claimInquiryError(code?: string | null, message?: string | null): { error: string; uncertain?: boolean } {
  if (code === '42501') return { error: '반품·교환 처리 권한이 있는 계정만 고객에게 문의를 보낼 수 있습니다.' };
  if (message?.includes('claim_inquiry_not_applicable')) return { error: '반품·교환 요청에서만 문의를 보낼 수 있습니다.' };
  if (message?.includes('claim_inquiry_recipient_missing')) return { error: '요청한 고객의 회원 정보를 찾지 못해 보낼 수 없습니다. 탈퇴한 회원인지 확인해주세요.' };
  if (message?.includes('claim_not_found')) return { error: '요청을 찾지 못했습니다. 새로고침한 뒤 다시 확인해주세요.' };
  if (code === 'PT409') return { error: '보내는 사이 내용이 바뀌어 보내지 않았습니다. 내용을 확인한 뒤 다시 [고객에게 보내기]를 눌러주세요.' };
  if (code === '22023') return { error: CLAIM_INQUIRY_BODY_MESSAGE };
  return { error: '보냈는지 확인하지 못했습니다. 같은 내용으로 다시 눌러주세요. 이미 보냈다면 두 번 보내지지 않습니다.', uncertain: true };
}
