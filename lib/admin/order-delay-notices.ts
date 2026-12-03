import { isUuid } from '@/lib/uuid';
export type OrderDelayChannelStatus = 'prepared' | 'queued' | 'processing' | 'sent' | 'failed' | 'unknown' | 'suppressed';
export interface OrderDelayNoticeTarget {
  orderNumber?: string;
  audience?: 'payer' | 'recipient';
  id: string;
  orderId: string;
  buyerName: string;
  recipientEmail: string | null;
  shipmentIds: string[];
  shipmentLabels: string[];
  messageBody: string;
  inAppStatus: 'prepared' | 'sent';
  emailStatus: OrderDelayChannelStatus;
  emailProviderState: string | null;
  errorCode: string | null;
  retryable: boolean;
  attempts: number;
}
export interface OrderDelayNotice {
  id: string;
  title: string;
  customerBody: string;
  expectedShipDate: string | null;
  nextUpdateDate?: string | null;
  createdAt: string;
  expiresAt: string;
  requestedAt: string | null;
  emailEnabled: boolean;
  /** 안내 종류. 'preorder_schedule'(예약 일정 일괄 변경 안내, QNA-040)는 이 화면 대신 일괄 결과 문서로 연다. 이전 응답엔 없다. */
  kind?: OrderDelayNoticeKind;
  targets: OrderDelayNoticeTarget[];
}
export type OrderDelayNoticeKind = 'dispatch_delay' | 'preorder_schedule';
export interface OrderDelayNoticeSummary {
  id: string;
  title: string;
  createdAt: string;
  requestedAt: string | null;
  kind?: OrderDelayNoticeKind;
  /** kind='preorder_schedule'이면 그 안내를 만든 일괄 변경 — 지연 탭은 이 ID로 이메일 없는 결과 문서를 연다. */
  scheduleChangeId?: string | null;
}
export interface PrepareOrderDelayNotice {
  requestId: string;
  shipmentIds: string[];
  title: string;
  body: string;
  expectedShipDate: string | null;
  nextUpdateDate?: string | null;
}
export interface OrderDelayNoticeActionResult {
  notice?: OrderDelayNotice;
  emailConfigured?: boolean;
  /** 이메일 스위치 화면(운영 스위치)을 열 수 있는 운영자인가 — 꺼짐 안내에 링크를 단다. */
  switchesLink?: boolean;
  error?: string;
}
export const ORDER_DELAY_STATUS_LABELS: Record<OrderDelayChannelStatus, string> = {
  prepared: '미요청',
  queued: '발송 대기',
  processing: '처리 중',
  sent: '발송',
  failed: '실패',
  unknown: '결과 불명',
  suppressed: '발송 제외',
};
export const ORDER_DELAY_ERROR_LABELS: Record<string, string> = {
  provider_not_configured: '메일 발송 서비스 연결(발송 키·서명 설정)이 아직 준비되지 않았습니다. 개발 담당자에게 메일 발송 설정을 요청해주세요.',
  delivery_disabled: '지연 안내 이메일 발송 설정이 꺼져 있습니다.',
  recipient_missing: '수신자 이메일이 없거나 형식이 올바르지 않습니다.',
  target_changed: '주문·배송·수신자 또는 예정일이 바뀌었습니다. 목록에서 다시 선택해 새 미리보기를 만들어주세요.',
  delivery_in_progress: '앞서 보낸 요청의 결과를 확인하는 중입니다. 잠시 뒤 [안내 결과 새로고침]을 눌러주세요.',
  delivery_outcome_unknown: '메일이 접수됐는지 아직 모릅니다. 새 안내를 보내지 말고 [안내 결과 새로고침]으로 결과를 확인해주세요.',
  delivery_needs_review: '같은 메일이 두 번 나가지 않도록 자동 처리를 멈췄습니다. 메일 발송 서비스의 발송 기록 확인이 필요하니 개발 담당자에게 알려주세요.',
  provider_retryable: '메일 발송 서비스가 요청을 처리하지 못했습니다. [실패한 이메일만 재시도]로 다시 보낼 수 있습니다.',
  provider_rejected: '메일 발송 서비스가 발송 실패 또는 반송을 기록했습니다. 고객 이메일 주소가 맞는지 확인해주세요.',
  provider_suppressed: '메일 발송 서비스가 이 수신자에게는 보내지 않았습니다. 이전에 반송됐거나 수신을 거부한 주소일 수 있습니다.',
};
const object = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const optionalString = (value: unknown) => value === null || typeof value === 'string';

/**
 * 한 안내의 최대 대상 행: 발송 지연 안내는 배송 건 100개(주문당 구매자·선물 받는 분 2행). 같은 원장의 예약 일정 일괄 변경 안내는
 * 대상 전원의 닉네임·이메일을 한 표에 싣지 않도록 이 화면에서 읽지 않고, 이메일 없는 일괄 결과 문서(20건씩)로 연다.
 */
export const ORDER_DELAY_NOTICE_MAX_TARGETS = 200;

/** Fail closed on incomplete server receipts; a request is never called successful from a boolean alone. */
export function parseOrderDelayNotice(value: unknown): OrderDelayNotice | null {
  if (
    !object(value) ||
    typeof value.id !== 'string' ||
    !isUuid(value.id) ||
    typeof value.title !== 'string' ||
    typeof value.customerBody !== 'string' ||
    !optionalString(value.expectedShipDate) ||
    (value.nextUpdateDate !== undefined && !optionalString(value.nextUpdateDate)) ||
    typeof value.createdAt !== 'string' ||
    typeof value.expiresAt !== 'string' ||
    !optionalString(value.requestedAt) ||
    typeof value.emailEnabled !== 'boolean' ||
    !Array.isArray(value.targets) ||
    value.targets.length < 1 ||
    value.targets.length > ORDER_DELAY_NOTICE_MAX_TARGETS
  )
    return null;
  if (
    !value.targets.every(
      (target: unknown) =>
        object(target) &&
        typeof target.id === 'string' &&
        isUuid(target.id) &&
        typeof target.orderId === 'string' &&
        isUuid(target.orderId) &&
        typeof target.buyerName === 'string' &&
        (target.audience === undefined || target.audience === 'payer' || target.audience === 'recipient') &&
        optionalString(target.recipientEmail) &&
        Array.isArray(target.shipmentIds) &&
        target.shipmentIds.length > 0 &&
        target.shipmentIds.every((id: unknown) => typeof id === 'string' && isUuid(id)) &&
        Array.isArray(target.shipmentLabels) &&
        target.shipmentLabels.every((label: unknown) => typeof label === 'string') &&
        typeof target.messageBody === 'string' &&
        ['prepared', 'sent'].includes(String(target.inAppStatus)) &&
        Object.hasOwn(ORDER_DELAY_STATUS_LABELS, String(target.emailStatus)) &&
        optionalString(target.emailProviderState) &&
        optionalString(target.errorCode) &&
        typeof target.retryable === 'boolean' &&
        Number.isInteger(target.attempts),
    )
  )
    return null;
  return value as unknown as OrderDelayNotice;
}

export function orderDelayNoticeError(code: string): string {
  const errors: Record<string, string> = {
    invalid_delay_notice_followup: '발송 예정일이 확인 중이면 다음 안내일을 오늘 이후 날짜로 입력해주세요.',
    delay_notice_stale: '미리보기 이후 주문·배송·구매자 또는 지연 정보가 바뀌었습니다. 목록에서 다시 선택해 새 미리보기를 만들어주세요.',
    delay_notice_ineligible: '지금 지연 중이고 아직 발송하지 않은 배송 건만 선택할 수 있습니다. 취소·반품·교환 요청이 열린 주문인지도 확인해주세요.',
    delay_notice_expired: '미리보기 유효 시간이 지났습니다. 새 미리보기를 만들어주세요.',
    delay_notice_not_found: '안내 기록을 찾을 수 없습니다. [최근 안내·미리보기 이력 불러오기]로 이력을 다시 확인해주세요.',
    delay_notice_idempotency_conflict: '같은 요청 번호로 다른 내용이 이미 접수됐습니다. 새 미리보기를 만들어주세요.',
    delay_notice_delivery_disabled: ORDER_DELAY_ERROR_LABELS.delivery_disabled,
    invalid_delay_notice: '배송 건 선택과 고객 문구·발송 예정일 입력을 확인한 뒤 새 미리보기를 만들어주세요.',
    delay_notice_preorder_schedule: '예약 일정 일괄 변경 안내는 이력의 일괄 결과에서 확인합니다.',
  };
  return errors[code] ?? '처리 결과를 확인하지 못했습니다. 같은 안내의 결과를 새로고침한 뒤 다시 시도해주세요.';
}
