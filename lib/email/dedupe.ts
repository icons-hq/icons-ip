/* 발송 이력 dedupe_key의 형식 진실원.
 *
 * 재발송 경로는 email_deliveries 행 하나만 들고 "이 메일을 다시 보내라"를 실행해야 한다.
 * 그러려면 행에서 템플릿과 주문 id를 되찾을 수 있어야 하므로, 키를 만드는 쪽과 되읽는 쪽이
 * 같은 규칙을 공유한다. 키 문자열을 호출부마다 손으로 조립하면 한쪽만 바뀌었을 때
 * 재발송이 조용히 끊긴다 — 그 경로를 아예 만들지 않는다. */

export const EMAIL_TEMPLATE_NAMES = [
  'order_confirmation',
  'order_shipped',
  'inquiry_answered',
  'restock_alert',
  'order_virtual_account',
  'order_deposit_reversal',
  'order_refund_account',
  'order_closed_payment_refund',
  'member_withdrawal_requested',
  'member_withdrawal_completed',
] as const;

export type EmailTemplateName = (typeof EMAIL_TEMPLATE_NAMES)[number];

/* 주문 uuid를 키에 담는 템플릿.
 *
 * 재발송 경로는 dedupe_key에서 주문을 되찾아 "이 메일이 지금도 사실인가"를 판정한다.
 * 문의 답변 메일의 키는 메시지 id라 그 판정을 할 근거가 없다 — 형식만 uuid로 같아서
 * 구분하지 않으면 메시지 id를 주문 id로 읽고 엉뚱한 주문을 조회한다.
 * DB 게이트(admin_request_email_resend)도 같은 구분을 한다. 양쪽을 함께 바꾼다. */
export const ORDER_EMAIL_TEMPLATE_NAMES = ['order_confirmation', 'order_shipped'] as const;

export type OrderEmailTemplateName = (typeof ORDER_EMAIL_TEMPLATE_NAMES)[number];

/** DB의 email_deliveries.status check와 같은 집합이다. 양쪽을 함께 바꾼다. */
export const EMAIL_DELIVERY_STATUSES = ['pending', 'sent', 'failed'] as const;

export type EmailDeliveryStatus = (typeof EMAIL_DELIVERY_STATUSES)[number];

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isEmailTemplateName(value: string): value is EmailTemplateName {
  return (EMAIL_TEMPLATE_NAMES as readonly string[]).includes(value);
}

export function isOrderEmailTemplateName(value: string): value is OrderEmailTemplateName {
  return (ORDER_EMAIL_TEMPLATE_NAMES as readonly string[]).includes(value);
}

export function isEmailDeliveryStatus(value: string): value is EmailDeliveryStatus {
  return (EMAIL_DELIVERY_STATUSES as readonly string[]).includes(value);
}

/** 토스 가상계좌 입금 안내 메일의 dedupe_key. 주문당 한 번(재확인에서 다시 불려도 1통)이다. */
export function virtualAccountEmailDedupeKey(orderId: string): string {
  return `order_virtual_account:${orderId}`;
}

/**
 * 토스 가상계좌 입금 오류 되돌림 안내 메일의 dedupe_key(ADR-0049 결정 4). 재입금 안내는 되돌림마다 한 통(같은 결제가 다시 되돌아가면
 * 번호가 늘어난다), 자동 취소 안내는 주문당 한 통이다. 운영자 재발송 대상이 아니다(ORDER_EMAIL_TEMPLATE_NAMES 밖).
 */
export function depositReversalEmailDedupeKey(orderId: string, stage: { readonly sequence: number } | 'canceled'): string {
  return stage === 'canceled'
    ? `order_deposit_reversal:${orderId}:canceled`
    : `order_deposit_reversal:${orderId}:${stage.sequence}`;
}

/**
 * 가상계좌 환불 계좌 요청 메일의 dedupe_key(ADR-0049 결정 5 보강, 2026-11-25). 환불이 환급 계좌 때문에 멈춘 클레임마다, 사유(계좌 없음
 * required · 결제사 거절 invalid)마다 한 통이다 — 같은 사유로 다시 멈춰도 다시 보내지 않는다. 앱 알림의 dedupe(claim:refund_account_*)와 같은
 * 단위다. 운영자 재발송 대상이 아니다(ORDER_EMAIL_TEMPLATE_NAMES 밖).
 */
export function refundAccountEmailDedupeKey(claimId: string, code: 'required' | 'invalid'): string {
  return `order_refund_account:${claimId}:${code}`;
}

/**
 * 닫힌 주문에 승인된 결제의 자동 환불 안내 메일 dedupe_key(20261202155000). 결제 시도마다 한 통이다 — 웹훅·재확인이 같은 건을 다시
 * 처리해도 한 통이다. 운영자 재발송 대상이 아니다(ORDER_EMAIL_TEMPLATE_NAMES 밖).
 */
export function closedAttemptRefundEmailDedupeKey(attemptId: string): string {
  return `order_closed_payment_refund:${attemptId}`;
}

/**
 * 고객이 직접 신청한 회원 탈퇴의 접수·완료 안내 메일 dedupe_key. 접수는 신청마다(같은 신청 키 재제출은 한 통), 완료는 회원마다 한 통이다.
 * 운영자 재발송 대상이 아니다(ORDER_EMAIL_TEMPLATE_NAMES 밖).
 */
export function memberWithdrawalRequestedEmailDedupeKey(requestKey: string): string {
  return `member_withdrawal_requested:${requestKey}`;
}
export function memberWithdrawalCompletedEmailDedupeKey(userId: string): string {
  return `member_withdrawal_completed:${userId}`;
}

export type OrderEmailAudience = 'payer' | 'recipient';
export function orderEmailDedupeKey(template: OrderEmailTemplateName, orderId: string, audience: OrderEmailAudience = 'payer'): string {
  return `${template}:${orderId}${audience === 'recipient' ? ':recipient' : ''}`;
}

/**
 * 문의 답변 메일의 dedupe_key.
 *
 * 문의 id가 아니라 답변 메시지 id를 담는다. 한 스레드는 여러 번 답변될 수 있고,
 * 문의 id로 키를 만들면 두 번째 답변이 첫 답변의 sent 행에 막혀 조용히 사라진다.
 */
export function inquiryEmailDedupeKey(messageId: string): string {
  return `inquiry_answered:${messageId}`;
}

/**
 * 재입고 알림 메일의 dedupe_key (#326 · PD-11).
 *
 * 신청 id 하나로는 부족하다. 같은 신청 행은 재신청→재품절→재입고 사이클마다
 * pending 으로 되돌아오는데, 키가 그대로면 두 번째 재입고 메일이 첫 사이클의 sent
 * 행에 막혀 조용히 사라진다. 전이 시각(restock_alerts.notified_at)을 함께 담아
 * 사이클마다 유일한 키가 되게 한다 — DB 트리거의 알림함 dedupe_key 와 같은 규율이다.
 *
 * 옵션 단위 신청은 옵션 id 를 키에 담는다. 굿즈 단위(모든 옵션) 신청은 옵션 키 없이 예전 형식을
 * 한 글자도 바꾸지 않는다 — 발송 경로는 최근 7일의 notified 행을 다시 읽고 이미 보낸 사이클을 이
 * 키로만 거르므로, 형식이 바뀌면 그 기간의 지난 사이클 메일이 다음 어드민 저장 때 한 번 더 나간다.
 */
export function restockAlertEmailDedupeKey(alertId: string, notifiedAtIso: string, variantId?: string | null): string {
  return variantId ? `restock_alert:${alertId}:${variantId}:${notifiedAtIso}` : `restock_alert:${alertId}:${notifiedAtIso}`;
}

/**
 * 주문 메일 dedupe_key를 템플릿·주문 id로 되돌린다.
 *
 * 형식을 벗어난 키는 null이다 — 재발송 대상이 아닌 행(미래에 추가될 다른 템플릿 등)을
 * 주문 메일로 오인해 엉뚱한 주문에 메일을 보내지 않게 한다.
 */
export function shipmentEmailDedupeKey(orderId: string, shipmentId: string, audience: OrderEmailAudience = 'payer'): string {
  return `order_shipped:${orderId}:${shipmentId}${audience === 'recipient' ? ':recipient' : ''}`;
}

/** Legacy two-part keys are readable; every new shipping email includes its shipment. */
export function parseOrderEmailDedupeKey(
  value: string,
): { template: OrderEmailTemplateName; orderId: string; shipmentId?: string; audience?: 'recipient' } | null {
  const parts = value.split(':');
  const recipient = parts.at(-1) === 'recipient';
  if (recipient) parts.pop();
  const [template, rawOrderId, rawShipmentId, ...extra] = parts;
  const orderId = rawOrderId?.toLowerCase() ?? '';
  const shipmentId = rawShipmentId?.toLowerCase();
  if (!isOrderEmailTemplateName(template) || !UUID_PATTERN.test(orderId ?? '') || extra.length) return null;
  if (shipmentId !== undefined && (template !== 'order_shipped' || !UUID_PATTERN.test(shipmentId))) return null;
  if (recipient && template === 'order_shipped' && !shipmentId) return null;
  return { template, orderId, ...(shipmentId ? { shipmentId } : {}), ...(recipient ? { audience: 'recipient' } as const : {}) };
}
