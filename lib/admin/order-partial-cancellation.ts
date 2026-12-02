/**
 * 재고 부족 부분 취소(ADR-0032)의 운영 화면 문구. DB 판정 코드를 운영팀 어휘(상품·옵션)로 옮긴다. 원문 코드는 노출하지 않는다.
 */
import { krwAmountWords } from '@/lib/format';
import { BANK_REFUND_LABELS } from './bank-transfer-refund';
import type { AdminConfirmRequest } from './confirm';
import { ADMIN_SALES_ACCESS_DENIED } from './vocabulary';
import { ORDER_CLAIM_TYPE_LABELS, orderClaimReferenceLabel } from '@/lib/orders/claims';
import type { OrderPartialCancellationPlan, OrderPartialCancellationState } from '@/lib/orders/partial-cancellation';

export const ORDER_PARTIAL_CANCELLATION_STATE_LABELS: Record<OrderPartialCancellationState, string> = {
  processing: '결제사 확인 중',
  needs_review: '결제확인필요',
  rejected: '진행하지 않음',
  completed: '완료',
  awaiting_transfer: '송금 대기',
};

/** 주문 단위로 부분 취소를 열 수 없는 이유. */
const ORDER_BLOCKERS: Record<string, string> = {
  partial_cancel_disabled: '재고 부족 부분 취소가 꺼져 있습니다. 운영 준비 → 운영 스위치에서 켤 수 있습니다.',
  order_not_found: '주문을 찾을 수 없습니다.',
  order_not_partial_cancelable: '신규주문·발주확인·배송중(일부 발송) 주문의 발송 전 배송 건만 부분 취소할 수 있습니다. 배송완료·거래확정 주문은 반품으로 처리해주세요.',
  shipment_already_dispatched: '모든 배송 건이 이미 발송돼 부분 취소할 몫이 없습니다. 발송된 상품은 반품으로 처리해주세요.',
  order_claim_in_progress: '진행 중인 취소·반품·교환 요청이 있습니다. 그 요청을 먼저 처리해주세요.',
  partial_cancel_in_progress: '결제사 확인을 기다리는 부분 취소가 있습니다. 아래 기록에서 결과를 먼저 확인해주세요.',
  payment_reconciliation_required: '결제 결과가 아직 확정되지 않았습니다. 결제 상태를 먼저 확인해주세요.',
  payment_unavailable: '결제 기록이 결제완료 한 건이 아니거나 주문 금액과 달라서 부분 취소할 수 없습니다.',
  partial_cancel_unsupported: '이 결제는 결제사 부분 취소를 받지 않아 상품 부분 취소를 할 수 없습니다. 전액 환불로 돌리지 않습니다. 부분 취소가 안 되는 결제는 나이스페이·코페이·정기배송, 구매안전서비스(에스크로)를 쓴 무통장입금·계좌이체, 에스크로 적용 여부를 아직 확인하지 못한 무통장입금·계좌이체, 은행이 입금을 되돌린 무통장입금입니다. 에스크로 여부는 보통 결제 15분 안에 확인되니 잠시 뒤 다시 열어 보세요. 그래도 막히면 고객과 다시 상의해 운영자 전액 취소로 처리할지 정해주세요.',
  legacy_order: '주문 당시 상품별 결제 금액이 기록되지 않은 옛 주문이라 상품별 환불액을 정할 수 없습니다.',
  partial_cancel_v1_allocation_mismatch: '결제 금액이 상품·쿠폰·적립금·배송비 기록과 맞지 않아 상품별 환불액을 확정할 수 없습니다. 부분 취소하지 않고 개발 담당에게 확인을 요청해주세요. 이 주문은 재고 부족 부분 취소 대신 운영자 전액 취소로 처리합니다.',
  partial_cancel_v1_allocation_unavailable: '주문 당시 기록만으로는 상품별 금액 배분을 확정할 수 없어 부분 취소할 수 없습니다.',
};

/** 원인 문장 뒤(자세한 이유가 있으면 그 뒤)에 한 번만 붙는 대안. */
const BLOCKER_ALTERNATIVES: Record<string, string> = {
  partial_cancel_v1_allocation_unavailable: '고객과 다시 상의해 재고 부족 부분 취소 대신 운영자 전액 취소로 처리해주세요.',
};

/** 버전 1 주문의 배분을 확정할 수 없는 자세한 이유(문맥 v1Allocation.issue). */
const V1_ALLOCATION_ISSUES: Record<string, string> = {
  amount_mismatch: '상품 결제 몫과 배송비의 합이 결제 금액과 다릅니다.',
  shipping_snapshot_mismatch: '배송 건 배송비가 주문 당시 배송비 기록과 다릅니다.',
  coupon_amount_mismatch: '쿠폰 할인 금액이 주문 당시 쿠폰 기록과 다릅니다.',
  coupon_target_mismatch: '주문 뒤 상품 분류·통합이 바뀌어 쿠폰 대상을 다시 가릴 수 없습니다.',
  credit_mismatch: '사용 적립금을 상품 금액에 나눌 수 없습니다.',
  coupon_unrecorded: '주문 당시 쿠폰 대상·금액 기록이 없습니다.',
  unsupported_discount: '이전 주문에 없는 할인(복수구매·배송비 쿠폰)이 기록돼 있습니다.',
  items_missing: '주문 상품 기록이 없습니다.',
};

/** 상품 단위로 고를 수 없는 이유(문맥 items[].blocker). */
const ITEM_BLOCKERS: Record<string, string> = {
  fully_canceled: '이미 모두 취소됨',
  preorder_item: '예약 판매 상품',
  production_item: '주문제작 상품',
  digital_item: '디지털·배송없음 상품',
  allocation_missing: '주문 당시 금액 기록 없음',
  shipment_missing: '배송 건 확인 필요',
  shipment_dispatched: '이미 발송된 배송 건(반품으로 처리)',
  stock_topology_changed: '상품 통합·교환 재출고 이력 있음',
  order_item_not_found: '이 주문의 상품이 아님',
};

/** 시작·미리보기·송금 기록 RPC 거절 코드. */
const START_ERRORS: Record<string, string> = {
  warehouse_stop_confirmation_required: '출고지시가 나간 배송 건의 상품입니다. 창고에 그 상품·수량의 출고 중단을 요청하고 회신을 주문 상세의 창고 회신 기록에 남긴 뒤 다시 시도해주세요.',
  /* ADR-0046: 출고지시가 나간 배송 건은 확인란이 아니라 창고 회신 기록이 근거다. */
  warehouse_stop_reply_required: '출고지시가 나간 배송 건의 상품입니다. 창고에 그 상품·수량의 출고 중단을 요청하고, 창고 회신(출고 중단 확인)을 이 화면 위 창고 회신 기록에 남긴 뒤 다시 시도해주세요.',
  warehouse_already_shipped: '창고가 그 배송 건을 이미 출고했다고 회신했습니다. 부분 취소하지 말고 운송장 회신을 받아 발송 처리한 뒤 고객 반품으로 접수해주세요.',
  warehouse_stop_reply_used: '그 배송 건의 출고 중단 회신은 이미 다른 취소에 쓰였습니다. 창고에 다시 확인하고 회신을 새로 기록해주세요.',
  partial_cancel_amount_changed: '확인창을 연 뒤 금액이 바뀌었습니다. 내용을 다시 확인해주세요.',
  partial_cancel_customer_decision_required: '고객이 정한 내용을 2자 이상 적어주세요(최대 500자).',
  invalid_partial_cancel_note: '메모는 500자 이내로 입력해주세요.',
  partial_cancel_refund_account_required: '무통장 주문은 환불받을 계좌(은행·계좌번호·예금주)를 모두 입력해주세요.',
  partial_cancel_refund_account_not_allowed: '환불계좌는 무통장 주문에 환불액이 있을 때만 받습니다. 이 주문은 계좌를 적지 않고 다시 시도해주세요.',
  partial_cancel_leaves_nothing: '남는 상품이 없습니다. 주문 전체를 취소하려면 운영자 전액 취소를 쓰세요.',
  partial_cancel_exceeds_balance: '환불액이 남은 결제 금액보다 큽니다. 새로고침해 남은 금액을 확인해주세요.',
  partial_cancel_shipment_packed: '이 상품을 빼면 합포장으로 묶인 배송 건이 비게 됩니다. 발주(주문)확인/발송관리의 [합포장 관리]에서 먼저 합포장을 해제한 뒤 다시 시도해주세요.',
  partial_cancel_resolution_reason_required: '해소 사유를 5~500자로 적어주세요.',
  invalid_partial_cancel_resolution: '결제사 잔액 조회 결과로 해소 방법을 정하지 못했습니다. 새로고침한 뒤 다시 시도해주세요.',
  partial_cancel_not_needs_review: '결제확인필요 상태가 아닙니다. 새로고침해주세요.',
  partial_cancel_resolution_evidence_mismatch: '조회한 결제사 잔액이 이 부분 취소 기록과 맞지 않습니다. 새로고침한 뒤 다시 조회해주세요.',
  partial_cancel_qty_exceeds_remaining: '남은 수량보다 많이 고를 수 없습니다.',
  partial_cancel_item_not_found: '이 주문의 상품이 아닙니다. 새로고침해주세요.',
  invalid_partial_cancel_items: '취소할 상품을 고르고 수량을 남은 수량 안에서 입력해주세요.',
  partial_cancel_operation_conflict: '이 처리는 다른 주문이나 다른 계정에서 이미 쓰였습니다. 화면을 새로고침한 뒤 다시 시도해주세요.',
  /* DB는 송금 근거(2~300자)가 없거나, 함께 온 확인 메모가 300자를 넘을 때 이 값으로 거절한다. 화면에는 송금 근거 칸만 있다. */
  partial_cancel_transfer_evidence_required: '송금 근거를 2~300자로 적어주세요.',
  partial_cancel_transfer_already_recorded: '이미 다른 송금 완료가 기록됐습니다.',
  partial_cancel_not_awaiting_transfer: '송금 대기 상태가 아닙니다. 새로고침해주세요.',
  partial_cancel_not_bank_transfer: '무통장 주문의 부분 취소가 아닙니다.',
  partial_cancel_refund_account_missing: '저장해 둔 환불 계좌가 없습니다(보관 기간이 지나 지웠습니다). 고객에게 계좌를 다시 받아 담당자에게 넘겨주세요.',
  bank_refund_permission_required: '송금 담당 권한이 필요합니다. 송금 권한이 있는 관리자 계정으로 로그인했는지 확인해주세요.',
  refund_account_auth_changed: '로그인 상태나 송금 담당 권한이 바뀌었습니다. 새로고침 뒤 다시 시도해주세요.',
  operator_capability_required: ADMIN_SALES_ACCESS_DENIED,
};

/** 결제사 확인 결과 사유(오케스트레이터 코드). */
const RECONCILE_ERRORS: Record<string, string> = {
  partial_cancel_rejected: '결제사가 이 결제의 부분 취소를 받지 않아 품목 부분 취소를 진행하지 않았습니다. 돈은 움직이지 않았고 주문·재고도 그대로입니다. 전액 환불로 돌리지 않으니 고객과 다시 상의해주세요.',
  /* 입금된 무통장입금(가상계좌, 에스크로 아님) 부분 취소는 고객 환불 계좌로 송금된다(2026-11-25). 재고 부족 부분 취소에는 고객이 계좌를 넣을
     요청이 없어 결제창에서 받은 계좌만 쓴다 — 없거나 거절되면 운영자가 처리한다. */
  provider_refund_account_required: '무통장입금 결제라 고객 환불 계좌가 필요한데 결제창에서 받은 계좌가 없어 결제사에 부분 취소를 요청하지 않았습니다. 돈은 움직이지 않았습니다. 고객에게 계좌(은행·계좌번호·예금주)를 받아 토스페이먼츠 상점관리자에서 이 금액만 부분 환불한 뒤 [결제사 잔액 조회해 해소]를 누르면 반영됩니다. 부분 환불하지 않기로 했다면 같은 버튼이 진행하지 않음으로 닫습니다.',
  provider_refund_account_invalid: '결제사가 결제창에서 받은 환불 계좌를 받지 않아 부분 취소하지 못했습니다. 돈은 움직이지 않았습니다. 고객에게 맞는 계좌를 받아 토스페이먼츠 상점관리자에서 이 금액만 부분 환불한 뒤 [결제사 잔액 조회해 해소]를 눌러주세요.',
  provider_refund_failed: '결제사 부분 취소는 됐지만 고객 계좌로 환불 송금이 실패했습니다. 토스페이먼츠 상점관리자에서 환불 실패 사유를 확인해 다시 환불한 뒤 [결제사 잔액 조회해 해소]를 눌러주세요.',
  provider_unavailable: '결제사 처리 결과를 확인하지 못했습니다. 잠시 뒤 [결제사 확인 다시 하기]를 눌러주세요. 그동안 이 주문은 출고되지 않습니다.',
  provider_cancel_ambiguous: '결제사 처리 결과를 확인하지 못했습니다. 잠시 뒤 [결제사 확인 다시 하기]를 눌러주세요.',
  provider_balance_mismatch: '결제사 잔액이 예상과 다릅니다(다른 취소가 끼어들었을 수 있음). 상점관리자에서 취소하지 말고 결제 담당자에게 넘겨주세요.',
  local_finalize_failed: '결제사 부분 취소는 확인됐지만 주문에 적용하지 못했습니다. [결제사 확인 다시 하기]를 눌러주세요. 같은 오류가 반복되면 결제 담당자에게 넘겨주세요.',
  payment_evidence_invalid: '엑스스퀘어의 결제 기록이 부분 취소를 시작할 때와 달라져 결제사에 취소를 요청하지 않았습니다. 결제 담당자에게 넘겨주세요.',
  provider_mismatch: '결제사가 확인한 결제가 엑스스퀘어에 기록된 결제와 다릅니다. 결제 담당자에게 넘겨주세요.',
  local_state_unavailable: '부분 취소 상태를 읽지 못했습니다. 잠시 뒤 다시 시도해주세요.',
  not_found: '부분 취소 기록을 찾을 수 없습니다.',
  not_ready: '결제사 확인을 기다리는 부분 취소가 아닙니다. 새로고침해주세요.',
};

/** 결제확인필요 해소의 결제사 조회 결과(해소하지 않은 이유). */
const RESOLUTION_ERRORS: Record<string, string> = {
  not_found: '부분 취소 기록을 찾을 수 없습니다.',
  not_needs_review: '결제확인필요 상태가 아닙니다. 새로고침해주세요.',
  local_state_unavailable: '부분 취소 상태를 읽지 못했습니다. 잠시 뒤 다시 시도해주세요.',
  provider_unavailable: '결제사 잔액을 조회하지 못했습니다. 잠시 뒤 다시 시도해주세요.',
  provider_mismatch: '결제사가 알려 준 결제가 엑스스퀘어에 기록된 결제와 다릅니다. 아무것도 바꾸지 않았습니다. 결제사 상점관리자의 결제 내역과 주문 상세의 결제 내역을 맞춰 봐 주세요.',
  balance_unexplained: '결제사 잔액이 시작 때 잔액도, 이 취소를 뺀 잔액도 아닙니다(다른 취소가 끼었을 수 있음). 해소하지 않았습니다. 상점관리자의 취소 내역을 확인해주세요.',
};

/** 해소 기록 라벨. */
export const ORDER_PARTIAL_CANCELLATION_RESOLUTION_LABELS: Record<'not_moved' | 'already_canceled', string> = {
  not_moved: '결제사 잔액 그대로(돈이 움직이지 않음) — 진행하지 않음',
  already_canceled: '결제사 취소 확인 — 그 거래로 적용',
};

/**
 * 부분 반품 줄이 어느 요청의 반품인지 말하는 글. DB가 부분 반품을 접수할 때 기록에 `반품 클레임 #210 · <요청 사유>`로 적어 두는데(고칠 수 없는 저장값),
 * 다른 화면은 모두 요청번호(C00210)로 부르므로 화면에서는 `반품 요청 C00210 · <요청 사유>`로 읽어 준다. 그 꼴이 아니면 null이고, 부르는 쪽이 저장된 글을 그대로 보인다.
 * 이 글은 어드민의 부분 환불 기록에서만 보인다 — 고객 화면·알림은 이 저장값을 읽지 않는다.
 */
export function orderPartialReturnRequestLabel(customerDecision: string): string | null {
  const match = /^반품 클레임 #([1-9]\d{0,14})(?= · |$)/.exec(customerDecision);
  if (!match) return null;
  return `${ORDER_CLAIM_TYPE_LABELS.return} 요청 ${orderClaimReferenceLabel(Number(match[1]))}${customerDecision.slice(match[0].length)}`;
}

/**
 * 운영자 전액 취소를 쓸 수 없는 일부 발송 주문의 안내(ADR-0018 보완 2026-11-19, 원장 #15). 배송중이고 발송 전 배송 건이 남은 주문이다.
 * 발송 전 몫은 재고 부족 부분 취소(스위치가 켜져 있을 때)로, 발송된 몫은 반품으로, 배송 중 분실은 반품 접수 뒤 배송 분실 기록으로 처리한다.
 */
export const STAFF_CANCELLATION_PARTIALLY_DISPATCHED_GUIDE =
  '이미 발송된 배송 건이 있어 운영자 전액 취소는 쓸 수 없습니다. 아직 발송 전인 배송 건 몫은 주문 상세의 재고 부족 부분 취소(설정이 켜져 있을 때)로 취소·환불하고, 발송된 몫은 반품으로 처리해주세요.';

/** 배송중이면서 품목이 남은 발송 전 배송 건이 있는 주문인가(일부 발송). */
export function orderHasUnsentShipmentAfterDispatch(order: { status: string; shipments: readonly { status: string; orderItemIds: readonly string[] }[] }) {
  return order.status === 'shipping' && order.shipments.some(shipment => shipment.status === 'ready' && shipment.orderItemIds.length > 0);
}

/* 발송 전이 아닌 주문(이미 발송·취소 등)만 막는 이유. 기록이 없으면 패널을 그리지 않는다 — 모든 주문 상세에 막힘 안내를 띄우지 않는다. */
const HIDDEN_WHEN_ONLY = new Set(['order_not_partial_cancelable', 'shipment_already_dispatched', 'order_not_found']);

/**
 * 주문 상세에 부분 취소 패널을 그릴지. 스위치가 꺼져 있고 기록이 없으면 그리지 않는다(스위치 OFF면 화면이 지금과 같다).
 * 켜져 있어도 기록이 없고 발송 전 주문이 아니면 그리지 않는다. 조회 권한(sales.read)만 있으면 기록이 있을 때만 읽기로 그린다.
 */
export function orderPartialCancellationPanelVisible(context: { enabled: boolean; canManage: boolean; blockers: readonly string[]; history: readonly unknown[] }) {
  if (context.history.length > 0) return true;
  if (!context.enabled || !context.canManage) return false;
  return context.blockers.length === 0 || !context.blockers.every(code => HIDDEN_WHEN_ONLY.has(code));
}

/** 막힘 문구: 원인 → (자세한 이유) → 대안 한 번. 자세한 이유는 버전 1 배분 불가 막힘에서만 쓴다. */
export function orderPartialCancellationBlockerMessage(code: string, detail?: string | null) {
  const base = ORDER_BLOCKERS[code];
  if (!base) return '지금은 부분 취소할 수 없습니다. 주문 상태를 확인해주세요.';
  return [base, detail ? `(${detail})` : null, BLOCKER_ALTERNATIVES[code] ?? null].filter(Boolean).join(' ');
}

/** 버전 1 주문의 배분 확정 불가 이유(코드 → 운영 문구). 모르는 코드는 null. */
export function orderPartialCancellationV1AllocationIssueMessage(code: string | null | undefined) {
  return code ? V1_ALLOCATION_ISSUES[code] ?? null : null;
}

export function orderPartialCancellationItemBlockerLabel(code: string | null) {
  return code ? ITEM_BLOCKERS[code] ?? '선택 불가' : null;
}

/** DB 오류 메시지(사유 코드)를 운영 문구로. 판정 코드(partial_cancel_item_*·주문 막힘)도 같은 표로 옮긴다. */
export function orderPartialCancellationErrorMessage(message: string | null | undefined) {
  const value = (message ?? '').trim();
  if (START_ERRORS[value]) return START_ERRORS[value];
  if (ORDER_BLOCKERS[value]) return orderPartialCancellationBlockerMessage(value);
  if (value.startsWith('partial_cancel_item_')) {
    const label = ITEM_BLOCKERS[value.slice('partial_cancel_item_'.length)];
    if (label) return `고를 수 없는 상품이 있습니다(${label}). 새로고침해주세요.`;
  }
  if (value === 'goods_group_retry') return '재고를 함께 바꾸는 다른 작업이 진행 중입니다. 잠시 뒤 다시 시도해주세요.';
  if (value === 'partial_cancel_state_changed') return '확인창을 연 뒤 주문·배송 건이 바뀌었습니다. 새로고침해 최신 상태로 다시 확인해주세요.';
  return '부분 취소를 처리하지 못했습니다. 다른 사람이 먼저 처리했을 수 있으니 새로고침해 부분 취소 기록을 확인해주세요.';
}

export function orderPartialCancellationReconcileMessage(code: string) {
  if (RECONCILE_ERRORS[code]) return RECONCILE_ERRORS[code];
  if (code.startsWith('provider_')) return `결제사 확인이 끝나지 않았습니다. 잠시 뒤 [결제사 확인 다시 하기]를 누르고, 계속 같으면 결제 담당자에게 코드(${code})를 알려 주세요. 그동안 이 주문은 출고되지 않습니다.`;
  return '결제사 확인을 마치지 못했습니다. 새로고침해 아래 부분 취소 기록의 상태를 확인한 뒤 다시 시도해주세요.';
}

export function orderPartialCancellationResolutionMessage(code: string) {
  return RESOLUTION_ERRORS[code] ?? '결제확인필요를 해소하지 못했습니다. 새로고침해 아래 부분 취소 기록의 상태를 확인한 뒤 다시 시도해주세요.';
}

/**
 * 재고 부족 부분 취소는 판매 재고(재고수량)를 되돌리지 않는다(ADR-0032 보완 2026-12-02) — 창고에 없는 수량이라 되돌리면 품절 옵션이
 * 다시 팔린다. 적용 뒤 결과 문장에 붙인다(확인창은 미래형 문장을 따로 쓴다).
 */
export const ORDER_PARTIAL_CANCELLATION_STOCK_KEPT = '창고에 없는 상품이라 재고수량은 그대로 두었습니다.';

/**
 * 부분 취소 확인창의 제목·결과 문장·확정 버튼 이름. 금액은 확인창을 열 때 서버가 시작과 같은 계산으로 돌려준 값이라 실제 처리와 같다.
 * 되돌릴 수 없고 돈·재고·구매자 알림이 움직이므로, 결제 방식마다 확정하면 무엇이 일어나는지를 말한다.
 */
export function orderPartialCancellationConfirmCopy(plan: Pick<OrderPartialCancellationPlan, 'provider' | 'refundAmount'>) {
  const zero = plan.refundAmount === 0;
  const bank = plan.provider === 'bank_transfer';
  const outcome = zero
    ? '고른 상품의 결제 금액이 0원(전액 할인)이라 결제사에 취소를 요청하지 않고, 바로 배송 건에서 뺍니다.'
    : bank
      ? '확정하면 바로 배송 건에서 빼고, 환불은 송금 대기로 남습니다.'
      : '확정하면 결제사(토스)에서 이 금액만 부분 취소하고, 결제사 확인 뒤 배송 건에서 뺍니다. 결제사가 부분 취소를 받지 않는 결제면 아무것도 바꾸지 않습니다.';
  return {
    title: zero ? '이 상품만 취소할까요? (환불 0원)' : `이 상품만 취소하고 ${krwAmountWords(plan.refundAmount)}을 환불할까요?`,
    description: `되돌릴 수 없습니다. ${outcome} 창고에 없는 상품이라 재고수량은 늘리지 않습니다. 적용되면 구매자에게 알림이 갑니다.`,
    confirmLabel: zero ? '부분 취소 확정 (환불 0원)' : bank ? '부분 취소 확정 (송금 대기)' : '부분 취소 확정',
  };
}

/**
 * 무통장 부분 취소·부분 반품 환불의 [송금 완료 기록] 확인창. 기록하면 그 환불이 끝나고 고객에게 알림이 가며 되돌릴 수 없다
 * (DB: admin_record_order_partial_cancellation_transfer). 무통장 환불 칸의 같은 버튼(bankRefundConfirm의 송금 완료 기록)과 같은 말을 쓴다.
 *
 * 값은 화면에 이미 보이는 것만 쓴다 — 주문번호, 송금할 환불액, 가린 계좌(은행·계좌번호 뒷자리)와 가린 예금주.
 * [계좌번호 전체 보기]로 전체 번호를 봤어도 확인창에는 가린 값만 적는다. 고객 알림 제목은 DB가 보내는 그대로다
 * (private.notify_order_partial_cancellation · notify_order_partial_return의 'transferred').
 */
export function orderPartialCancellationTransferConfirm(input: {
  orderNumber?: string | null;
  refundAmount: number;
  refundAccount?: { maskedAccount: string; maskedHolder: string } | null;
  /** 부분 반품 환불 줄이면 true. 재고 부족 부분 취소와 이름·고객 알림 제목이 다르다. */
  partialReturn?: boolean;
}): AdminConfirmRequest {
  const account = input.refundAccount?.maskedAccount
    ? `받는 계좌: ${input.refundAccount.maskedAccount}${input.refundAccount.maskedHolder ? ` (예금주 ${input.refundAccount.maskedHolder})` : ''}` : null;
  const done = input.partialReturn
    ? "기록하면 이 부분 반품 환불이 끝나고 고객에게 '반품 환불을 송금했어요' 알림이 갑니다. 되돌릴 수 없습니다."
    : "기록하면 이 부분 취소 환불이 끝나고 고객에게 '부분 취소 환불을 송금했어요' 알림이 갑니다. 되돌릴 수 없습니다.";
  return {
    title: '송금을 마쳤다고 기록할까요?', confirmLabel: BANK_REFUND_LABELS.complete_transfer, cancelLabel: '돌아가기', destructive: true,
    message: [
      input.orderNumber ? `주문 ${input.orderNumber}` : null,
      `보낸 금액: ${krwAmountWords(input.refundAmount)}`,
      account,
      '',
      '은행에서 송금을 마친 뒤에만 누릅니다. 이 버튼은 돈을 보내지 않고 기록만 남깁니다.',
      done,
    ].filter((line): line is string => typeof line === 'string').join('\n'),
  };
}
