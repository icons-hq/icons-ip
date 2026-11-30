/**
 * 미입금 확인 콘솔 (#256).
 *
 * 이 화면의 일은 "돈이 들어왔는지"를 사람이 판단하고 그 판단에 근거를 붙이는
 * 것이다. 확정 자체는 DB finalizer가 하므로 여기서는 근거를 강제하는 규칙만
 * 갖는다 — 근거 없는 직접 입금 확인, 사유 없는 취소·입금 보류를 폼 단계에서 막는다.
 * 기한 연장 사유는 적지 않아도 된다(2026-11-27) — 전후 기한이 기록으로 남는다.
 * 입금 내역을 연결해 확정할 때는 입금액이 주문 금액과 같으면 메모를 받지 않는다 — 그 입금 줄(입금자명·금액·시각)이
 * 기록으로 남는다. 금액이 다르면 그 줄만으로는 근거가 되지 않아 금액이 다른 이유를 받는다(`bankDepositAmountMismatch`).
 */

import { bankDepositNeedsSecondLook, type BankDepositConfidence } from '@/lib/payments/bank-deposit-feed';
import { appendSalesListOptions, normalizeSalesListOptions, salesPage, salesParam, type SalesListOptions } from './sales-list';

export const ADMIN_UNPAID_PAGE_SIZE = 20;

/** 근거 메모 길이. DB CHECK와 같은 값이어야 폼과 RPC가 같은 것을 거절한다. */
export const ADMIN_UNPAID_MEMO_MIN = 5;
export const ADMIN_UNPAID_MEMO_MAX = 200;

export interface AdminUnpaidFilters extends SalesListOptions {
  query: string;
  page: number;
  /** 상세 액션 패널을 열 주문. 없으면 목록만 보여준다. */
  selectedOrderId: string | null;
  state?: 'prepared' | 'confirming' | 'needs_review' | 'unknown' | 'missing';
}

export interface AdminUnpaidOrderRow {
  orderNumber?: string;
  id: string;
  buyerName: string;
  buyerId: string;
  /** 배송지 수령인. 안내한 입금자명을 콘솔에서 다시 만들기 위한 값이다. */
  recipientName: string;
  total: number;
  createdAt: string;
  expiresAt: string | null;
  extendedAt: string | null;
  depositCode: string;
  itemSummary: string;
  attemptState: string | null;
}

/**
 * 계좌수집 입금 내역 한 건 (#257). 확정은 여전히 사람이 누른다 — `suggested*`는
 * 제안일 뿐이고, 콘솔은 확신도를 그대로 보여 준다.
 */
export interface AdminBankDepositRow {
  id: string;
  source: string;
  externalId: string;
  depositedAt: string;
  depositorName: string;
  amount: number;
  rawReference: string | null;
  suggestedOrderId: string | null;
  suggestedOrderCode: string | null;
  suggestedConfidence: BankDepositConfidence | null;
  /** 제안한 주문의 금액(주문이 받아야 할 입금액). 읽지 못했으면 null·없음 — 그때는 확신도로 금액이 다른지 가린다. */
  suggestedOrderTotal?: number | null;
  /** 제안한 주문의 주문번호. 확정한 뒤 결과 한 줄이 어느 주문인지 말하는 데 쓴다. 읽지 못했으면 입금확인코드로 가리킨다. */
  suggestedOrderNumber?: string | null;
}

/**
 * 입금액이 연결할 주문의 금액과 다른가. DB(admin_confirm_bank_deposit)가 '금액이 다른 이유'를 요구하는 조건과 같은 기준이다:
 * 입금액 ≠ 주문 금액(orders.total). 입금 제안의 확신도 '주문코드 일치 · 금액 다름'도 같은 비교에서 나온다 —
 * 주문 금액을 읽지 못한 줄은 그 확신도로 가린다. 다르면 화면이 이유 칸을 보이고 확인창이 두 금액을 말한다.
 */
export function bankDepositAmountMismatch(
  deposit: Pick<AdminBankDepositRow, 'amount' | 'suggestedConfidence' | 'suggestedOrderTotal'>,
): boolean {
  if (typeof deposit.suggestedOrderTotal === 'number') return deposit.amount !== deposit.suggestedOrderTotal;
  return bankDepositNeedsSecondLook(deposit.suggestedConfidence);
}

/** 금액이 다른 입금을 연결할 때 적는 칸의 이름. 화면·확인창·오류 안내가 같은 이름을 쓴다. */
export const BANK_DEPOSIT_MISMATCH_REASON_LABEL = '금액이 다른 이유';

export interface AdminUnpaidConsoleData {
  filters: AdminUnpaidFilters;
  rows: AdminUnpaidOrderRow[];
  pageSize: number;
  total: number;
  /** 미매칭 입금 큐. 어댑터가 없으면 항상 비어 있다(#255). */
  deposits: AdminBankDepositRow[];
}

function readParam(
  params: Record<string, string | string[] | undefined>,
  key: string,
) {
  const value = params[key];
  return Array.isArray(value) ? value[0] ?? '' : value ?? '';
}

export function normalizeAdminUnpaidFilters(
  params: Record<string, string | string[] | undefined>,
): AdminUnpaidFilters {
  const listOptions = normalizeSalesListOptions(params, ADMIN_UNPAID_PAGE_SIZE, 'oldest');
  const selected = readParam(params, 'order').trim();
  return {
    ...listOptions,
    ...(['prepared', 'confirming', 'needs_review', 'unknown', 'missing'].includes(salesParam(params, 'state'))
      ? { state: salesParam(params, 'state') as AdminUnpaidFilters['state'] } : {}),
    query: readParam(params, 'q').trim().slice(0, 100),
    page: salesPage(params.page, listOptions.pageSize ?? ADMIN_UNPAID_PAGE_SIZE),
    selectedOrderId: selected || null,
  };
}

export function adminUnpaidHref(filters: Partial<AdminUnpaidFilters>) {
  const params = new URLSearchParams();
  appendSalesListOptions(params, filters);
  if (filters.state) params.set('state', filters.state);
  if (filters.query) params.set('q', filters.query);
  if (filters.page && filters.page > 1) params.set('page', String(filters.page));
  if (filters.selectedOrderId) params.set('order', filters.selectedOrderId);
  const query = params.toString();
  return query ? `/admin/sales/unpaid?${query}` : '/admin/sales/unpaid';
}

/**
 * attempt 상태를 운영자 문구로. `prepared`가 정상적인 입금 대기이고, 그 밖의
 * 값은 확정이 중간에 멈춘 것이라 눈에 띄어야 한다. 화면(표·결제상태 조건)과 목록 엑셀이 같은 말을 쓴다.
 * 표의 상태와 조건의 선택지는 이 표 하나에서 이름을 가져온다 — 같은 상태를 두 이름으로 부르지 않는다.
 */
const ATTEMPT_STATE_LABELS: Record<string, string> = {
  prepared: '입금 대기',
  confirming: '입금 확인 처리 중',
  needs_review: '결제 확인 필요',
  unknown: '결과 미확인',
  /* 토스 가상계좌 입금 대기(ADR-0049). 이 목록은 자체 계좌 무통장 주문만 싣지만, 시도 상태를 모르는 값으로 보이지 않게 이름을 둔다. */
  awaiting_deposit: '입금 대기(가상계좌)',
};

export function adminUnpaidAttemptStateLabel(state: string | null) {
  if (!state) return '결제 기록 없음';
  /* 모르는 값은 영문 상태값을 그대로 내보이지 않는다. 이름이 있는 값만 골라 읽는다(Object.prototype 이름이 상태로 읽히지 않게). */
  return Object.hasOwn(ATTEMPT_STATE_LABELS, state) ? ATTEMPT_STATE_LABELS[state]! : '확인 필요';
}

/**
 * 결제상태 조건의 선택지. 값은 목록 조회가 받는 상태와 같고(`normalizeAdminUnpaidFilters`), 이름은 표의 상태 이름과 같은 표에서 가져온다.
 * 결제 기록이 없는 주문(`missing`)은 시도 상태가 비어 있는 줄이다.
 */
const STATE_FILTER_VALUES = ['prepared', 'confirming', 'needs_review', 'unknown', 'missing'] as const;

export function adminUnpaidStateFilterOptions(): readonly { value: string; label: string }[] {
  return [
    { value: '', label: '전체' },
    ...STATE_FILTER_VALUES.map((value) => ({ value, label: adminUnpaidAttemptStateLabel(value === 'missing' ? null : value) })),
  ];
}

export type AdminUnpaidFormResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };

interface AdminUnpaidReasonForm {
  orderId: string;
  reason: string;
}

/**
 * 근거 문자열 검증. 앞뒤 공백을 다듬은 뒤 길이를 본다 — 공백만 200자를 넣어
 * "근거를 남겼다"고 기록되면 감사 로그가 거짓말을 한다. 경계값은 DB CHECK와
 * 같은 값이어야 폼과 RPC가 같은 것을 거절한다.
 */
export function normalizeAdminUnpaidReason(
  value: FormDataEntryValue | null,
  invalidMessage: string,
): AdminUnpaidFormResult<string> {
  const reason = String(value ?? '').trim();
  if (reason.length < ADMIN_UNPAID_MEMO_MIN || reason.length > ADMIN_UNPAID_MEMO_MAX) {
    return { ok: false, error: invalidMessage };
  }
  return { ok: true, value: reason };
}

/**
 * 적지 않아도 되는 글(기한 연장 사유, 금액이 같은 입금 내역 연결의 메모). 비어 있으면 빈 글로 보내고, 적었으면 앞뒤 공백을
 * 다듬어 길이 상한만 본다 — DB도 같은 상한만 본다(admin_extend_bank_transfer_deadline·admin_confirm_bank_deposit).
 * 금액이 다른 입금 내역 연결의 이유(5자 이상)는 DB가 입금액과 주문 금액을 대조해 요구한다 — 여기서는 길이 상한만 본다.
 */
export function normalizeAdminUnpaidOptionalNote(
  value: FormDataEntryValue | null,
  tooLongMessage: string,
): AdminUnpaidFormResult<string> {
  const note = typeof value === 'string' ? value.trim() : '';
  if (note.length > ADMIN_UNPAID_MEMO_MAX) return { ok: false, error: tooLongMessage };
  return { ok: true, value: note };
}

export function normalizeAdminUnpaidReasonForm(
  formData: FormData,
  field: string,
  emptyMessage: string,
): AdminUnpaidFormResult<AdminUnpaidReasonForm> {
  const orderId = String(formData.get('orderId') ?? '').trim();
  if (!orderId) return { ok: false, error: '주문을 찾을 수 없습니다.' };

  const reason = normalizeAdminUnpaidReason(formData.get(field), emptyMessage);
  if (!reason.ok) return reason;
  return { ok: true, value: { orderId, reason: reason.value } };
}
