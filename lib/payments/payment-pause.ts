/*
 * 결제 일시정지 — 가격 오입력 같은 사고 때 재배포 없이 결제를 멈추는 비상 스위치(migration 20261201130000).
 *
 * 진실원은 DB다. 켜면 DB가 새 결제 준비를 거절하고(`payment_paused`), 결제창에서 돌아온 결제 시도를 결제사 승인 전에
 * '결제 없음'으로 닫는다. 이 모듈의 값은 주문서 화면 안내와 새 주문 접수를 막는 데만 쓴다.
 * 이미 받은 돈(가상계좌 입금·취소·환불·반품·결제 재확인)은 정지 중에도 그대로 처리된다.
 */

/** 스위치가 있는 어드민 화면(판매자 정보 → 기능 공개 관리, 관리자 전용). 사이드바에서 바로 열 수 있는 화면에 둔다. */
export const PAYMENT_PAUSE_PATH = '/admin/settings/features';

/** 주문서 화면 안내(고객). */
export const PAYMENT_PAUSED_COPY = '지금은 결제를 잠시 멈췄어요. 잠시 뒤 다시 시도해 주세요.';

export const PAYMENT_PAUSE_REASON_MAX = 200;

export interface AdminPaymentPause {
  paused: boolean;
  reason: string | null;
  changedAt: string | null;
  changedBy: string | null;
}

function nullableText(value: unknown): string | null | undefined {
  if (value === null || value === undefined) return null;
  return typeof value === 'string' ? value : undefined;
}

export function parseAdminPaymentPause(value: unknown): AdminPaymentPause | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const reason = nullableText(row.reason);
  const changedAt = nullableText(row.changedAt);
  const changedBy = nullableText(row.changedBy);
  if (typeof row.paused !== 'boolean' || reason === undefined || changedAt === undefined || changedBy === undefined) return null;
  return { paused: row.paused, reason, changedAt, changedBy };
}

/** 고객 경로의 읽기 결과. 명시적으로 `paused: true`일 때만 멈춘 것으로 본다. */
export function readPaymentPaused(value: unknown): boolean {
  return Boolean(value && typeof value === 'object' && (value as { paused?: unknown }).paused === true);
}
