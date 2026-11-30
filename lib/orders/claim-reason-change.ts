import { isUuid } from '@/lib/uuid';
import {
  CLAIM_CHANGE_CONFLICT_MESSAGE, CLAIM_CHANGE_NOT_FOUND_MESSAGE, CLAIM_CHANGE_PERMISSION_MESSAGE,
  CLAIM_CHANGE_REQUEST_MISMATCH_MESSAGE, CLAIM_CHANGE_UNKNOWN_MESSAGE,
} from '@/lib/admin/claim-change-copy';
import { isOrderWithdrawalReasonType, type OrderWithdrawalReasonType } from '@/lib/orders';
import { isOrderClaimStage, isOrderClaimType, type OrderClaimStage, type OrderClaimType } from './claims';
import { krwAmountWords } from '@/lib/format';

export interface ClaimReasonHistory {
  id: string; claimId: string; fromReasonType: OrderWithdrawalReasonType; fromReason: string;
  toReasonType: OrderWithdrawalReasonType; toReason: string; requestedAt: string; createdAt: string;
}
export interface ClaimReasonStaffHistory extends ClaimReasonHistory { actorId: string; agreement: string }
/**
 * 반품의 반품배송비 차감(ADR-0031·0047, CLM-029). 차감은 지금 사유로 다시 계산된다 — 하자·오배송이면 0원이다.
 * deductionAmount: 지금 사유로 정한 차감액(환불 접수 전). 정정할 수 없거나 부분 반품 계산이 막히면 null.
 * skipReason: 단순 변심인 주문 전체 반품인데 빼지 않는 이유(운영자 문맥만). 빼거나, 이유를 가릴 수 없으면(부분 반품·하자·옛 응답) null.
 */
export interface ClaimReasonReturnFee {
  enabled: boolean; oneWayAmount: number | null; partialReturn: boolean; deductionAmount: number | null; feeInvoiceOpen: boolean;
  skipReason: string | null;
}
export interface ClaimReasonContext {
  actorId: string; claimId: string; orderId: string; claimType: OrderClaimType; stage: OrderClaimStage; revision: number;
  reasonType: OrderWithdrawalReasonType; reason: string; originalReasonType: OrderWithdrawalReasonType; originalReason: string;
  requestedAt: string; deliveredAt: string | null; allowed: boolean; blocker: string | null;
  canUseChangeOfMind: boolean; canUseDefect: boolean;
  /** 운영 확인액. 비용 메모(note)는 선택이라 빈 글일 수 있다. */
  fee: { kind: 'return_shipping' | 'exchange_shipping' | 'other'; amount: number; note: string; confirmedAt: string } | null;
  /** 반품만. 교환·이 기능 전 응답은 null. */
  returnFee: ClaimReasonReturnFee | null;
  history: ClaimReasonStaffHistory[];
}
export interface ClaimReasonRequest {
  id: string; actorId: string; claimId: string; revision: number; reasonType: OrderWithdrawalReasonType;
  reason: string; agreement: string; confirmed: true; feeReviewed: boolean;
}
export interface ClaimReasonReceipt extends ClaimReasonStaffHistory {
  orderId: string; revision: number; resultRevision: number; feeReviewed: boolean; changed: boolean; stage: OrderClaimStage;
  /** 정정한 요청의 유형. 이 기능 전 영수증은 null(그때는 교환만 정정했다). */
  claimType: OrderClaimType | null;
  /** 반품의 반품배송비 차감액 정정 전후. 교환이거나 계산할 수 없으면 null. */
  fromReturnFeeDeduction: number | null; toReturnFeeDeduction: number | null;
}
export type ClaimReasonResult = { context: ClaimReasonContext } | { receipt: ClaimReasonReceipt | null } | { error: string; uncertain?: boolean; conflict?: boolean };

const object = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const integer = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
const date = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value));
const reasonType = (value: unknown): value is OrderWithdrawalReasonType => typeof value === 'string' && isOrderWithdrawalReasonType(value);
const controls = /[\u0000-\u001f\u007f]/;
const text = (value: unknown, max: number): value is string => typeof value === 'string' && [...value].length >= 1 && [...value].length <= max;
const clean = (value: unknown, min: number, max: number): value is string => text(value, max) && [...value].length >= min && value.trim() === value && !controls.test(value);

/** 입력 제한. 요청 검증과 화면 칸의 제한이 같은 값을 쓴다(DB `admin_change_order_claim_reason`의 char_length 범위와 같다). */
export const CLAIM_REASON_TEXT_MAX = 200;
export const CLAIM_REASON_AGREEMENT_MIN = 2;
export const CLAIM_REASON_AGREEMENT_MAX = 500;
export const CLAIM_REASON_INPUT_ERROR = `고객용 설명은 1~${CLAIM_REASON_TEXT_MAX}자, 정정 사유는 ${CLAIM_REASON_AGREEMENT_MIN}~${CLAIM_REASON_AGREEMENT_MAX}자로 적어 주세요. 줄바꿈은 넣을 수 없습니다.`;

/** Explicit projection prevents private staff evidence from crossing customer props. */
export function parseClaimReasonHistory(value: unknown): ClaimReasonHistory[] | null {
  if (!Array.isArray(value)) return null;
  const result: ClaimReasonHistory[] = [];
  for (const row of value) {
    if (!object(row) || !isUuid(row.id) || !isUuid(row.claimId) || !reasonType(row.fromReasonType) || !text(row.fromReason, 200)
      || !reasonType(row.toReasonType) || !clean(row.toReason, 1, 200) || !date(row.requestedAt) || !date(row.createdAt)) return null;
    result.push({ id: row.id, claimId: row.claimId, fromReasonType: row.fromReasonType, fromReason: row.fromReason,
      toReasonType: row.toReasonType, toReason: row.toReason, requestedAt: row.requestedAt, createdAt: row.createdAt });
  }
  return result;
}
export function parseClaimReasonContext(value: unknown): ClaimReasonContext | null {
  if (!object(value) || !isUuid(value.actorId) || !isUuid(value.claimId) || !isUuid(value.orderId) || !isOrderClaimType(value.claimType)
    || !isOrderClaimStage(value.stage) || !integer(value.revision) || !reasonType(value.reasonType) || !text(value.reason, 200)
    || !reasonType(value.originalReasonType) || !text(value.originalReason, 200) || !date(value.requestedAt)
    || value.deliveredAt !== null && !date(value.deliveredAt) || typeof value.allowed !== 'boolean'
    || value.blocker !== null && typeof value.blocker !== 'string' || typeof value.canUseChangeOfMind !== 'boolean' || typeof value.canUseDefect !== 'boolean') return null;
  const history = parseClaimReasonHistory(value.history); if (!history || history.some(row => row.claimId !== value.claimId)) return null;
  const staffHistory: ClaimReasonStaffHistory[] = [];
  for (const [index, row] of (value.history as unknown[]).entries()) {
    if (!object(row) || !isUuid(row.actorId) || !clean(row.agreement, 2, 500)) return null;
    staffHistory.push({ ...history[index], actorId: row.actorId, agreement: row.agreement });
  }
  let fee: ClaimReasonContext['fee'] = null;
  if (value.fee !== null) {
    const raw = value.fee;
    if (!object(raw) || !['return_shipping', 'exchange_shipping', 'other'].includes(String(raw.kind))
      || !integer(raw.amount) || raw.amount > 1_000_000 || typeof raw.note !== 'string' || [...raw.note].length > 500 || !date(raw.confirmedAt)) return null;
    fee = { kind: raw.kind as NonNullable<ClaimReasonContext['fee']>['kind'], amount: raw.amount, note: raw.note, confirmedAt: raw.confirmedAt };
  }
  let returnFee: ClaimReasonReturnFee | null = null;
  if (value.returnFee !== undefined && value.returnFee !== null) {
    const raw = value.returnFee;
    if (!object(raw) || typeof raw.enabled !== 'boolean' || typeof raw.partialReturn !== 'boolean' || typeof raw.feeInvoiceOpen !== 'boolean'
      || raw.oneWayAmount !== null && !integer(raw.oneWayAmount) || raw.deductionAmount !== null && !integer(raw.deductionAmount)
      || raw.skipReason !== undefined && raw.skipReason !== null && !text(raw.skipReason, 60)
      || value.claimType !== 'return') return null;
    returnFee = { enabled: raw.enabled, oneWayAmount: raw.oneWayAmount as number | null, partialReturn: raw.partialReturn,
      deductionAmount: raw.deductionAmount as number | null, feeInvoiceOpen: raw.feeInvoiceOpen, skipReason: (raw.skipReason as string | null | undefined) ?? null };
  }
  return { actorId: value.actorId, claimId: value.claimId, orderId: value.orderId, claimType: value.claimType, stage: value.stage,
    revision: value.revision, reasonType: value.reasonType, reason: value.reason, originalReasonType: value.originalReasonType, originalReason: value.originalReason,
    requestedAt: value.requestedAt, deliveredAt: value.deliveredAt as string | null, allowed: value.allowed, blocker: value.blocker as string | null,
    canUseChangeOfMind: value.canUseChangeOfMind, canUseDefect: value.canUseDefect, fee, returnFee, history: staffHistory };
}
export function normalizeClaimReasonRequest(value: unknown): ClaimReasonRequest | null {
  if (!object(value) || Object.keys(value).some(key => !['id', 'actorId', 'claimId', 'revision', 'reasonType', 'reason', 'agreement', 'confirmed', 'feeReviewed'].includes(key))
    || !isUuid(value.id) || !isUuid(value.actorId) || !isUuid(value.claimId) || !integer(value.revision) || !reasonType(value.reasonType)
    || value.confirmed !== true || typeof value.feeReviewed !== 'boolean' || typeof value.reason !== 'string' || typeof value.agreement !== 'string'
    || controls.test(value.reason) || controls.test(value.agreement)) return null;
  const reason = value.reason.trim(); const agreement = value.agreement.trim();
  if (!clean(reason, 1, CLAIM_REASON_TEXT_MAX) || !clean(agreement, CLAIM_REASON_AGREEMENT_MIN, CLAIM_REASON_AGREEMENT_MAX)) return null;
  return { id: value.id.toLowerCase(), actorId: value.actorId.toLowerCase(), claimId: value.claimId.toLowerCase(), revision: value.revision,
    reasonType: value.reasonType, reason, agreement, confirmed: true, feeReviewed: value.feeReviewed };
}
export function parseClaimReasonReceipt(value: unknown): ClaimReasonReceipt | null {
  const history = parseClaimReasonHistory([value]);
  if (!object(value) || !history || !isUuid(value.actorId) || !isUuid(value.orderId) || !integer(value.revision) || !integer(value.resultRevision)
    || typeof value.changed !== 'boolean' || value.resultRevision !== value.revision + (value.changed ? 1 : 0)
    || value.changed !== (value.fromReasonType !== value.toReasonType || value.fromReason !== value.toReason)
    || !clean(value.agreement, 2, 500) || typeof value.feeReviewed !== 'boolean' || !isOrderClaimStage(value.stage)) return null;
  const claimType = value.claimType === undefined || value.claimType === null ? null : isOrderClaimType(value.claimType) ? value.claimType : undefined;
  const fromFee = value.fromReturnFeeDeduction ?? null; const toFee = value.toReturnFeeDeduction ?? null;
  if (claimType === undefined || fromFee !== null && !integer(fromFee) || toFee !== null && !integer(toFee)) return null;
  return { ...history[0], actorId: value.actorId, orderId: value.orderId, revision: value.revision, resultRevision: value.resultRevision,
    agreement: value.agreement, feeReviewed: value.feeReviewed, changed: value.changed, stage: value.stage,
    claimType, fromReturnFeeDeduction: fromFee as number | null, toReturnFeeDeduction: toFee as number | null };
}
export function claimReasonReceiptMatches(receipt: ClaimReasonReceipt, request: ClaimReasonRequest) {
  return receipt.id === request.id && receipt.actorId === request.actorId && receipt.claimId === request.claimId && receipt.revision === request.revision
    && receipt.toReasonType === request.reasonType && receipt.toReason === request.reason && receipt.agreement === request.agreement && receipt.feeReviewed === request.feeReviewed;
}
export function claimReasonError(code?: string, message?: string): string {
  if (code === '42501') return CLAIM_CHANGE_PERMISSION_MESSAGE;
  if (code === 'PT409') return CLAIM_CHANGE_CONFLICT_MESSAGE;
  const known: Record<string, string> = {
    claim_not_found: CLAIM_CHANGE_NOT_FOUND_MESSAGE,
    invalid_claim_reason_change: CLAIM_REASON_INPUT_ERROR,
    claim_reason_type_unavailable: '반품·교환 요청의 사유만 정정할 수 있습니다. 취소 요청은 사유를 바꾸지 않습니다.',
    claim_reason_stage_unavailable: '접수·검토·수거중·입고완료 단계(보류 포함)에서만 사유를 정정할 수 있습니다. 반품은 [환불 접수] 전까지 정정합니다.',
    claim_reason_reshipped: '교환품 재출고가 시작되어 사유를 정정할 수 없습니다.',
    claim_reason_finance_started: '환불 접수나 주문 취소·환불 처리가 시작되어 사유를 정정할 수 없습니다. 환불 금액은 접수할 때 정해져 바뀌지 않습니다.',
    claim_reason_fee_review_required: '운영 확인액이 새 사유와 맞는지 확인한 뒤 다시 저장해 주세요.',
    claim_reason_original_deadline_expired: '원래 접수일을 기준으로 새 사유의 신청 기한이 지났습니다. 사유는 그대로 두고 고객과 따로 상담해 주세요.',
    claim_reason_request_conflict: CLAIM_CHANGE_REQUEST_MISMATCH_MESSAGE,
  };
  return known[message ?? ''] ?? CLAIM_CHANGE_UNKNOWN_MESSAGE;
}

/* 반품이 [환불 접수]를 지나 사유 정정 단계를 벗어난 상태(보류는 처리중·결제확인필요에서 걸린 보류만 여기까지 온다). */
const RETURN_REFUND_FILED_STAGES = new Set<OrderClaimStage>(['processing', 'needs_review', 'completed', 'on_hold']);
export const CLAIM_REASON_RETURN_REFUND_FILED_MESSAGE = '환불 접수(또는 주문 취소·환불 처리)가 시작되어 사유를 바꿀 수 없습니다. 반품배송비와 환불 금액은 [환불 접수] 때 정해져 바뀌지 않습니다. '
  + '실제 하자·오배송인데 이미 뺀 반품배송비를 돌려줘야 하면 결제 담당에게 요청해주세요. 결제 담당이 개발 담당과 함께 결제사에서 남은 금액을 취소하고 환불 기록을 맞춥니다.';

/**
 * 정정 칸이 막힌 이유와 다음 할 일. 반품이 [환불 접수] 뒤라 막혔으면 이미 뺀 반품배송비를 돌려주는 경로(결제 담당·개발 담당,
 * 반품배송비 차감 런북의 이상 신호 표)를 함께 말한다. 그 밖은 claimReasonError와 같다.
 */
export function claimReasonBlockedMessage(context: Pick<ClaimReasonContext, 'claimType' | 'stage' | 'blocker'>): string {
  if (context.claimType === 'return' && (context.blocker === 'claim_reason_finance_started'
    || context.blocker === 'claim_reason_stage_unavailable' && RETURN_REFUND_FILED_STAGES.has(context.stage))) return CLAIM_REASON_RETURN_REFUND_FILED_MESSAGE;
  return claimReasonError(undefined, context.blocker ?? '');
}

const REASON_LABELS: Record<OrderWithdrawalReasonType, string> = { change_of_mind: '단순 변심', defect: '상품 하자·오배송' };

/**
 * 단순 변심인데 반품배송비를 빼지 않는 이유(DB admin_order_claim_reason_context의 returnFee.skipReason). why는 문장 가운데 '~라/~어' 꼴로 들어간다.
 * 낱말은 환불 단계의 안내(lib/claims/return-fee-deduction.ts의 차감하지 않는 이유)와 맞춘다. invoice는 못 뺀 반품배송비를 배송비 청구로
 * 따로 받을 수 있는 경우다(환불 단계 안내와 같다 — 이미 청구가 있는 요청은 다시 받지 않는다).
 * 표에 없는 값(새로 생긴 이유)이나 null이면 이유 없이 지금까지의 문장을 쓴다.
 */
const RETURN_FEE_SKIP_REASONS: Record<string, { why: string; invoice: boolean }> = {
  requested_before_enabled: { why: '반품배송비 차감을 켜기 전에 접수된 요청이라', invoice: false },
  carrier_loss: { why: '배송 중 분실로 회수 없이 환불하는 반품이라', invoice: false },
  gift_order: { why: '선물 주문이라', invoice: true },
  partial_cancel_unsupported: { why: '결제사 부분 취소를 쓸 수 없는 결제라', invoice: true },
  claim_fee_invoiced: { why: '이 요청에 배송비 청구가 이미 있어', invoice: false },
  fee_exceeds_payment: { why: '반품배송비가 남은 결제 금액 이상이라', invoice: true },
  payment_unavailable: { why: '결제 내역을 하나로 확인할 수 없어', invoice: true },
};

/**
 * 반품배송비 안내 한 줄(반품만). 지금 사유로 정한 차감과, 정정하면 어떻게 바뀌는지를 말한다. 교환·정보 없음은 null.
 * 하자·오배송은 언제나 차감하지 않는다. 단순 변심의 금액은 정책(편도, 최초 무료배송 주문은 왕복)·결제 수단에 달려 있어 저장 뒤 다시 계산된다.
 * 단순 변심인데 빼지 않는 반품은 DB가 준 이유를 함께 말한다(선물 주문, 부분 취소가 안 되는 결제, 이미 있는 배송비 청구 등).
 */
export function claimReasonReturnFeeNote(context: Pick<ClaimReasonContext, 'reasonType' | 'returnFee'>): string | null {
  const fee = context.returnFee;
  if (!fee) return null;
  if (!fee.enabled) return '반품배송비 차감 설정이 꺼져 있어 사유와 상관없이 차감하지 않습니다.';
  const current = fee.deductionAmount === null ? '지금 차감 예정액은 환불 접수 때 정해집니다.'
    : fee.deductionAmount > 0 ? `지금 사유로는 환불 금액에서 반품배송비 ${krwAmountWords(fee.deductionAmount)}을 뺍니다.`
      : '지금 사유로는 반품배송비를 빼지 않습니다.';
  const policy = fee.oneWayAmount !== null ? `편도 ${krwAmountWords(fee.oneWayAmount)}, 최초 무료배송 주문은 왕복` : '편도, 최초 무료배송 주문은 왕복';
  const recalculated = '금액은 저장하면 다시 계산되어 환불 단계에 보입니다.';
  /* 지금 사유로 정정하라는 말은 되풀이하지 않는다. 이미 단순 변심인데 빼지 않는 반품(결제 수단·이미 한 청구 때문일 수 있다)은 '정정하면 뺄 수 있다'와 어긋나 보이므로 정정해도 같다고 말한다. */
  if (context.reasonType === 'defect') return `${current} 단순 변심으로 정정하면 반품배송비(${policy})를 뺄 수 있습니다. ${recalculated}`;
  if (fee.deductionAmount === 0) {
    const skip = fee.skipReason && Object.hasOwn(RETURN_FEE_SKIP_REASONS, fee.skipReason) ? RETURN_FEE_SKIP_REASONS[fee.skipReason] : undefined;
    if (!skip) return `${current} 단순 변심이지만 환불 금액에서 빼지 않는 반품이라, 하자·오배송으로 정정해도 반품배송비는 달라지지 않습니다.`;
    return `단순 변심이지만 ${skip.why} 반품배송비를 환불 금액에서 빼지 않습니다. 하자·오배송으로 정정해도 달라지지 않습니다.${skip.invoice ? ' 필요하면 배송비 청구로 따로 받으세요.' : ''}`;
  }
  return `${current} 하자·오배송으로 정정하면 빼지 않습니다. 단순 변심의 반품배송비는 ${policy}입니다. ${recalculated}`;
}

/** 정정 확인창 문구. 저장 순간 한 번 묻는다 — 고객 협의·기존 비용 확인·반품배송비 변화·배송비 청구 취소를 함께 말한다. */
export function claimReasonConfirmMessage(context: ClaimReasonContext, input: { reasonType: OrderWithdrawalReasonType; reason: string }): string {
  const lines = [`${REASON_LABELS[context.reasonType]} → ${REASON_LABELS[input.reasonType]}`, `고객에게 보일 설명: ${input.reason.trim()}`];
  if (context.claimType === 'return' && context.returnFee?.enabled && input.reasonType !== context.reasonType) {
    const before = context.returnFee.deductionAmount;
    lines.push(input.reasonType === 'defect'
      ? `반품배송비를 빼지 않습니다${before ? `(지금 차감 예정 ${krwAmountWords(before)} → 0원)` : ''}.`
      : '단순 변심 반품배송비를 환불 금액에서 뺄 수 있습니다. 금액은 저장하면 다시 계산되어 환불 단계와 고객 알림에 보입니다.');
  }
  if (context.returnFee?.feeInvoiceOpen) lines.push('이 요청의 배송비 청구는 사유를 바꾸면 취소됩니다(입금 확인된 청구는 돌려줄 금액으로 바뀝니다). 필요하면 배송비 청구에서 다시 발행합니다.');
  /* 비용 메모는 선택이라 비어 있을 수 있다 — 빈 괄호를 남기지 않는다. */
  if (context.fee) lines.push(`기존 운영 확인액 ${krwAmountWords(context.fee.amount)}${context.fee.note ? `(${context.fee.note})` : ''}은 바뀌지 않습니다. 새 사유와 맞지 않으면 운영 확인액에서 따로 고칩니다.`);
  lines.push('고객과 확인한 내용으로 저장하고 고객에게 앱 알림을 보냅니다.');
  return lines.join('\n');
}

/** 저장 결과 한 줄. 반품이면 반품배송비 차감 전후를 함께 말한다. */
export function claimReasonSavedMessage(receipt: ClaimReasonReceipt): string {
  const kind = receipt.claimType === 'return' ? '반품' : '교환';
  if (!receipt.changed) return '기존 사유와 설명이 같아 변경하지 않았습니다. 고객 알림을 추가하지 않았습니다.';
  const fee = receipt.claimType === 'return' && receipt.fromReturnFeeDeduction !== null && receipt.toReturnFeeDeduction !== null
    && receipt.fromReturnFeeDeduction !== receipt.toReturnFeeDeduction
    ? ` 반품배송비 차감이 ${krwAmountWords(receipt.fromReturnFeeDeduction)}에서 ${krwAmountWords(receipt.toReturnFeeDeduction)}으로 바뀌었습니다.` : '';
  return `${kind} 사유를 정정하고 고객에게 앱 알림을 남겼습니다.${fee}`;
}
