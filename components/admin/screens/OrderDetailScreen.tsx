import { adminClaimBulkProviderLabel } from '@/lib/admin/claim-bulk';
import { OrderProductionPanel } from '@/components/admin/OrderProductionPanel';
import { ShipmentTrackingRefreshButton } from '@/components/admin/ShipmentTrackingRefreshButton';
import { AdminOrderDownloads } from '@/components/admin/AdminOrderDownloads';
import type { AdminOrderDownloads as DownloadDocument } from '@/lib/admin/order-downloads';
import type { OrderProduction } from '@/lib/order-production';
import type { AdminOrderAcknowledgement } from '@/lib/admin/order-acknowledgement';
import { GoodsCustomInputsSummary } from '@/components/shop/GoodsCustomInputs';
import type { ShipmentStatus } from '@/lib/orders/shipments';
import { adminShipmentStatusLabel } from '@/lib/admin/shipment-status-labels';
import { ShipmentDetails } from '@/components/shop/ShipmentDetails';
import Link from 'next/link';
import { AdminNotice, AdminSectionCard, AdminStatusBadge } from '@/components/admin/console/AdminKit';
import { AdminHelpTip } from '@/components/admin/console/AdminHelpTip';
import { AdminPageHeading } from '@/components/admin/console/admin-shell-title';
import { LARGE_STATUS_BADGE_CLASS, OrderStatusBadge } from '@/components/admin/sales/OrderStatusBadge';
import { ConsoleTableHeader } from '@/components/admin/console';
import { buttonVariants } from '@/components/admin/kit/ui/button';
import { Table, TableBody, TableCell, TableHead, TableRow } from '@/components/admin/kit/ui/table';
import type { AdminOrderDetail, AdminOrderTimelineEntry, AdminOrderTimelineSource } from '@/lib/admin/order-detail';
import type { OrderItemAllocation } from '@/lib/admin/item-allocation';
import { ADMIN_VOCABULARY as V } from '@/lib/admin/vocabulary';
import {
  ADMIN_ESCROW_DELIVERY_STATE_LABELS,
  ADMIN_ESCROW_MANUAL_REQUIRED_HINT,
  ADMIN_ESCROW_STATUS_LABELS,
  ADMIN_ORDER_STATUS_LABELS,
  ADMIN_VIRTUAL_ACCOUNT_STATE_HINTS,
  ADMIN_VIRTUAL_ACCOUNT_STATE_LABELS,
  ADMIN_TRANSFER_ESCROW_HINT,
  adminTransferEscrowLabel,
  adminVirtualAccountEscrowLabel,
  adminVirtualAccountRefundHint,
  adminVirtualAccountRefundStateLabel,
  type AdminOrderStatus,
} from '@/lib/admin/orders';
import { VirtualAccountRefundNotice } from '@/components/admin/VirtualAccountRefundNotice';
import { adminVirtualAccountPartialCancelHint } from '@/lib/admin/virtual-account-refund-account';
import { tossBankLabel } from '@/lib/payments/toss-bank-codes';
import { adminClaimStageLabel } from '@/lib/admin/claims';
import { ORDER_DETAIL_HELP } from '@/lib/admin/help/order-detail';
import { isParcelShipment } from '@/lib/admin/shipment-dispatch';
import { forcedDeliveryHref } from '@/lib/admin/forced-delivery';
import { statusTone } from '@/lib/admin/status-tone';
import { krw } from '@/lib/format';
import { formatOrderDateTime, paymentStatusLabel, refundStatusLabel } from '@/lib/orders';
import { isOpenOrderClaimStage, isOrderClaimStage, isOrderClaimType, ORDER_CLAIM_STAGE_LABELS, ORDER_CLAIM_TYPE_LABELS, ORDER_CLAIM_TYPE_SLUGS } from '@/lib/orders/claims';
import { OrderNoteForm } from './OrderNoteForm';
import { PurchaseConfirmationPanel } from '@/components/orders/PurchaseConfirmationPanel';
import { ShipmentPreorderPromisePanel } from '@/components/admin/ShipmentPreorderPromisePanel';
import { ShipmentDeliveryPanel } from '@/components/admin/ShipmentDeliveryPanel';
import { ShipmentStatusRevertPanel } from '@/components/admin/ShipmentStatusRevertPanel';
import { shipmentDispatchRevertBlock, shipmentRevertKind } from '@/lib/admin/shipment-revert';
import { commerceReferenceLabel } from '@/lib/commerce-number';
import { DELIVERY_METHOD_LABELS } from '@/lib/shipment-delivery';
import { SellerClaimIntakeButton } from './SellerClaimIntakeForm';
import { OrderAddressButton } from './OrderAddressEditor';
import { ShippingCollectPanel } from '@/components/admin/ShippingCollectPanel';
import { OrderPartialCancellationPanel } from '@/components/admin/OrderPartialCancellationPanel';
import { OrderFulfillmentHoldBadges, OrderFulfillmentHoldNotice } from '@/components/admin/OrderFulfillmentHoldNotice';
import { OrderWarehouseStopPanel } from '@/components/admin/OrderWarehouseStopPanel';

const SOURCE_LABELS: Record<AdminOrderTimelineSource, string> = {
  order: '주문', payment: '결제', refund: '환불', status: '상태 변경', shipment: '배송·운송장',
  claim: V.claims, inquiry: '문의', email: '메일', note: '운영자 메모',
};
const ACTION_LABELS: Record<string, string> = {
  'order.purchase_confirmation.request': '거래확정 요청', 'order.purchase_confirmation.hold': '거래확정 보류',
  'order.purchase_confirmation.resume': '거래확정 보류 해제', 'order.purchase_confirmation.extend': '구매자 기간 연장', 'order.purchase_confirmation.confirm': '구매자 직접 확정',
  'admin.shipment.status_updated': '배송 건 상태 변경', 'admin.shipment.tracking_updated': '배송 건 운송장 수정',
  'admin.shipment.extra_tracking_added': '추가 운송장 등록', 'admin.shipment.extra_tracking_removed': '추가 운송장 삭제',
  'system.shipment.tracking_delivered': '배송완료 (택배 추적 자동)',
  'order.preorder_stock_allocated': '예약 입고 확인', 'order.preorder_capacity_released': '예약 물량 해제',
  'admin.shipment.preorder_promise_changed': '예약 발송 일정 변경',
  'admin.shipment.delivery_method_selected': '배송 방식 변경', 'admin.shipment.delivery_evidence_recorded': '인계·수령 근거 기록',
  'admin.order.forced_delivered': '강제 배송완료',
  'admin.shipment.delivery_reverted': '배송완료 되돌리기', 'admin.shipment.dispatch_reverted': '발송 되돌리기',
  'admin.shipment.arrival_recorded': '택배사 배송완료 일시 기록',
  'admin.order.address_changed': '배송지 변경',
  'admin.order.status_updated': '주문 상태 변경', 'admin.order.tracking_updated': '운송장 수정',
  'admin.order.note': '운영자 메모', 'admin.order.dispatch_delay_noted': '발송 지연 기록',
  'admin.order.dispatch_delay_cleared': '발송 지연 해제',
  'admin.order.cancellation_approved': '취소 승인', 'admin.order.cancellation_rejected': '취소 거부',
  'admin.order.cancellation_completed': '취소 완료', 'admin.order.cancellation_needs_review': '취소 확인 필요',
  'system.order.cancellation_completed': '취소 완료 (자동)', 'system.order.cancellation_needs_review': '취소 확인 필요 (자동)',
  'system.order.prepared_goods_cancellation_completed': '결제 준비 건 취소 완료 (자동)',
  'order.prepared_goods_cancellation_completed': '결제 준비 건 취소 완료 (구매자 취소)',
  'admin.order.staff_cancellation_started': '운영자 전액 취소 시작',
  'admin.order.cancellation_reconcile_started': '취소 대조 시작',
  'admin.order.prepared_goods_cancellation_completed': '결제 준비 건 취소 완료',
  'admin.order.bank_transfer_canceled': '무통장 주문 취소', 'admin.order.bank_transfer_confirmed': '무통장 입금 확인',
  'admin.order.bank_transfer_extended': '무통장 입금 기한 연장',
  'admin.order.claim_approved': '요청 승인', 'admin.order.claim_collected': '반품·교환 상품 입고 확인',
  'admin.order.claim_held': '요청 보류', 'admin.order.claim_in_review': '요청 검토 시작',
  'admin.order.claim_refund_completed': '환불 완료', 'admin.order.claim_refund_filed': '환불 접수',
  'admin.order.claim_rejected': '요청 거부', 'admin.order.claim_reshipped': '교환 재출고',
  'admin.order.claim_resumed': '요청 보류 해제',
  'admin.order.claim_intake_created': '판매자 직접 접수',
  'order.claim_withdrawn': '고객 요청 철회',
  'order.claim_refund_account_confirmed': '고객 환불계좌 등록',
  'admin.order.claim_refund_account_entered': '운영자 환불계좌 대신 입력',
  'admin.order.claim_outside_refund_completed': '결제사 밖 환불로 취소 완료',
  'admin.order.bank_refund_confirm_cancellation': '무통장 취소 확정 · 재고 복원',
  /* 무통장 환불 칸의 버튼 이름·요청 상세 타임라인과 같은 말이다(환불 접수 기록 / 송금 완료 기록 / 계좌번호 전체 보기). */
  'admin.order.bank_refund_file_transfer': '환불 접수 기록',
  'admin.order.bank_refund_complete_transfer': '송금 완료 기록',
  'admin.order.bank_refund_account_viewed': '계좌번호 전체 보기',
  'system.order.unpaid_cart_order_closed': '결제 대기 주문 자동 취소 (재주문·장바구니 복귀)',
  'system.order.cart_hold_detached': '장바구니 보류 해제 (결제 확인 필요 주문)',
  'system.order.fulfillment_hold_placed': '출고 보류 (결제 확인 필요)',
  'admin.order.fulfillment_hold_released': '출고 보류 해제',
  'system.order.fulfillment_hold_released': '출고 보류 종료 (주문 취소)',
  /* 출고지시 뒤 취소의 창고 회신과 취소 뒤 출고 발견(ADR-0046). */
  'admin.shipment.warehouse_stop_reply_recorded': '창고 회신 기록',
  'admin.shipment.canceled_dispatch_discovered': '취소 뒤 출고 발견',
  'admin.shipment.canceled_dispatch_tracking_recorded': '취소 뒤 출고 운송장 기록',
  'admin.shipment.canceled_dispatch_resolved': '취소 뒤 출고 처리',
  'order.canceled_dispatch_stock_withdrawn': '취소 뒤 출고 재고 차감',
  'order.canceled_dispatch_stock_returned': '취소 뒤 출고 회수 재고 복원',
};
/** 같은 감사 action이라도 시스템이 남긴 기록은 출처(trigger)로 구분한다. */
const TRIGGER_LABELS: Record<string, Record<string, string>> = {
  'admin.order.status_updated': { auto_order_confirmation: '자동 발주확인 (시스템)' },
  /* 상품 편집의 예약 주문 발송 일정 일괄 변경(QNA-040)이 남긴 배송 건 일정 변경 — 주문 상세에서 하나씩 바꾼 변경과 나눈다. */
  'admin.shipment.preorder_promise_changed': { goods_preorder_bulk: '예약 발송 일정 변경 (상품 일괄 · 고객 안내)' },
  /* 고객이 주문서·장바구니의 '결제 대기 주문 취소하고 계속'을 눌러 닫은 주문(ADR-0030). 재주문·장바구니 복귀의 자동 정리와 나눈다. */
  'system.order.unpaid_cart_order_closed': { customer_released: '고객이 진행 중인 미결제 주문을 취소하고 주문을 계속함' },
};
/** 고객이 직접 눌러 시스템이 처리한 기록(감사 action은 system.*이다). 취소 주체를 구매자로 적는다. */
const CUSTOMER_TRIGGERS = new Set(['customer_released']);
const STATUS_LABELS: Record<string, string> = {
  pending: '대기', paid: '결제완료', failed: '실패', canceled: '취소', refunded: '환불',
  partial_refunded: '부분 환불', requested: '접수', done: '완료', completed: '완료',
  awaiting_transfer: '환불 송금 대기',
  sent: '발송 완료', open: '미답변', answered: '답변 완료', closed: '종결',
};
/* 배송 건 상태는 발송관리·배송현황과 같은 어드민 이름이다(고객 화면은 '배송 준비'·'배송 중'을 그대로 쓴다). */
const shipmentState = (status: string) => ['ready','shipping','delivered','canceled'].includes(status) ? adminShipmentStatusLabel(status as ShipmentStatus) : '상태 변경';
const orderStatus = (status: string) => (ADMIN_ORDER_STATUS_LABELS as Record<string, string>)[status] ?? '변경';
/* 배송 건별 현황(공개 부품 ShipmentDetails)과 주문 목록이 ₩로 적으므로 이 화면의 금액도 같은 표기를 쓴다. */
const money = krw;
/* 날짜는 목록·클레임 상세와 같은 표기다. */
const dateTime = formatOrderDateTime;

/* 주문 상세의 사실 목록·품목 보조 줄(템플릿 룩, ADR-0028). 배송 건별 정보(ShipmentDetails)는 공개 부품이라 그 모양은 admin-order-detail.css가 맡는다. */
const FACTS = 'grid gap-3';
const FACT_ROW = 'grid grid-cols-[6.5rem_minmax(0,1fr)] gap-3 sm:grid-cols-[8rem_minmax(0,1fr)]';
const FACT_TERM = 'text-muted-foreground';
const FACT_VALUE = 'min-w-0 wrap-anywhere';
const ITEM_NOTE = 'text-sm text-muted-foreground';
const EVENT_TEXT = 'mt-1 text-sm leading-relaxed wrap-anywhere';
const CELL_AMOUNT = 'text-right align-top tabular-nums';
/* 금액을 깎는 줄은 부호를 붙여 어느 쪽으로 더해지는지 위치로 맞춰 읽지 않게 한다. */
const minus = (value: number) => value > 0 ? `−${money(value)}` : money(0);

/** 주문 할인·적립금을 품목에 나눈 값(거래확정 엑셀과 같은 규칙). 할인이 없는 주문은 표시하지 않는다.
 * 조회 실패(`unavailable`)는 나눌 수 없는 주문과 다르게 안내한다 — 기록이 없다고 잘못 알리지 않는다. */
function ItemAllocationSummary({ allocation, discounted, unavailable = false }: { allocation?: OrderItemAllocation; discounted: boolean; unavailable?: boolean }) {
  if (!discounted) return null;
  if (unavailable) return <span className={ITEM_NOTE}>할인·적립금 배분 · 배분을 불러오지 못했습니다. 잠시 후 새로고침해 다시 확인해주세요</span>;
  if (!allocation) return <span className={ITEM_NOTE}>할인·적립금 배분 · 주문 당시 기록이 없어 나누지 않았습니다</span>;
  const parts = [allocation.volumeDiscount ? `복수구매 −${money(allocation.volumeDiscount)}` : '', `쿠폰 −${money(allocation.couponDiscount)}`,
    `적립금 −${money(allocation.storeCreditDiscount)}`].filter(Boolean);
  return <><span className={ITEM_NOTE}>{parts.join(' · ')}</span><span className={ITEM_NOTE}>배분 후 {money(allocation.paidGoodsTotal)} · 배송비 제외</span></>;
}

/**
 * 토스 가상계좌(무통장입금) 입금 정보(ADR-0049). 주문 처리 권한(결제·환불 기록과 같은 범위)에만 그린다. 입금 확인·만료는
 * 결제사 조회가 자동으로 닫으므로 버튼은 없다. 읽지 못했으면 가상계좌가 아니라고 말하지 않고 그 사실을 적는다.
 */
function OrderVirtualAccountCard({ detail }: { detail: AdminOrderDetail }) {
  if (detail.virtualAccountUnavailable) {
    return <AdminSectionCard title="가상계좌 입금"><p className="text-muted-foreground" data-order-virtual-account="unavailable">가상계좌 입금 정보를 불러오지 못했습니다. 잠시 뒤 새로고침해 다시 확인해주세요.</p></AdminSectionCard>;
  }
  const account = detail.virtualAccount;
  if (!account) return null;
  /* 에스크로 결제가 아니면(작업 없음·건너뜀) 배송 정보 등록 줄을 그리지 않는다. */
  const escrow = account.escrow && account.escrow.deliveryState !== 'skipped' ? account.escrow : null;
  return <AdminSectionCard title="가상계좌 입금">
    <dl className={FACTS} data-order-virtual-account={account.state}>
      <div className={FACT_ROW}><dt className={FACT_TERM}>입금 상태</dt><dd className={FACT_VALUE}><AdminStatusBadge tone={statusTone('virtualAccount', account.state)}>{ADMIN_VIRTUAL_ACCOUNT_STATE_LABELS[account.state]}</AdminStatusBadge></dd></div>
      <div className={FACT_ROW}><dt className={FACT_TERM}>입금 은행</dt><dd className={FACT_VALUE}>{tossBankLabel(account.bankCode)}</dd></div>
      <div className={FACT_ROW}><dt className={FACT_TERM}>계좌번호</dt><dd className={`${FACT_VALUE} tabular-nums`}>{account.accountNumber}</dd></div>
      <div className={FACT_ROW}><dt className={FACT_TERM}>입금 금액</dt><dd className={`${FACT_VALUE} tabular-nums`}>{money(account.amount)}</dd></div>
      <div className={FACT_ROW}><dt className={FACT_TERM}>입금 기한 (KST)</dt><dd className={`${FACT_VALUE} tabular-nums`}><time dateTime={account.dueAt}>{dateTime(account.dueAt)}</time></dd></div>
      <div className={FACT_ROW}><dt className={FACT_TERM}>구매안전서비스 (에스크로)</dt><dd className={FACT_VALUE}>{adminVirtualAccountEscrowLabel(account.useEscrow)}</dd></div>
      {escrow ? <>
        <div className={FACT_ROW} data-order-escrow-delivery={escrow.deliveryState}><dt className={FACT_TERM}>에스크로 배송 정보</dt><dd className={FACT_VALUE}><AdminStatusBadge tone={statusTone('escrowDelivery', escrow.deliveryState)}>{ADMIN_ESCROW_DELIVERY_STATE_LABELS[escrow.deliveryState]}</AdminStatusBadge></dd></div>
        <div className={FACT_ROW}><dt className={FACT_TERM}>에스크로 거래 상태</dt><dd className={FACT_VALUE}>{escrow.escrowStatus ? <AdminStatusBadge tone={statusTone('escrowStatus', escrow.escrowStatus)}>{ADMIN_ESCROW_STATUS_LABELS[escrow.escrowStatus]}</AdminStatusBadge> : '아직 확인 전'}</dd></div>
      </> : null}
      {account.refund ? <div className={FACT_ROW} data-order-virtual-account-refund={account.refund.state}><dt className={FACT_TERM}>환불 송금</dt><dd className={FACT_VALUE}><AdminStatusBadge tone={statusTone('virtualAccountRefund', account.refund.state)}>{adminVirtualAccountRefundStateLabel(account.refund)}</AdminStatusBadge>{account.refund.resolutionNote ? <span className="mt-1 block text-xs text-muted-foreground">처리 내용 · {account.refund.resolutionNote}</span> : null}</dd></div> : null}
    </dl>
    {escrow?.deliveryState === 'manual_required' ? <AdminNotice role="status" tone="danger">{ADMIN_ESCROW_MANUAL_REQUIRED_HINT}</AdminNotice> : null}
    <VirtualAccountRefundNotice canManage orderId={detail.order.id} refund={account.refund} />
    {account.refund && account.refund.state !== 'failed' ? <p className="text-sm leading-relaxed text-muted-foreground">{adminVirtualAccountRefundHint(account.refund)}</p> : null}
    <p className="text-sm leading-relaxed text-muted-foreground">{ADMIN_VIRTUAL_ACCOUNT_STATE_HINTS[account.state]} {adminVirtualAccountPartialCancelHint(account)}</p>
  </AdminSectionCard>;
}

/**
 * 계좌이체 주문의 구매안전서비스(에스크로) 배송 등록(20261125110100). 주문 처리 권한에만 그린다. 에스크로 결제가 아니면(건너뜀) 그리지 않는다.
 */
function OrderTransferEscrowCard({ detail }: { detail: AdminOrderDetail }) {
  const escrow = detail.transferEscrow;
  if (!escrow || escrow.job.deliveryState === 'skipped') return null;
  const { job } = escrow;
  return <AdminSectionCard title="계좌이체 구매안전서비스">
    <dl className={FACTS} data-order-transfer-escrow={job.deliveryState}>
      <div className={FACT_ROW}><dt className={FACT_TERM}>결제수단</dt><dd className={FACT_VALUE}>계좌이체</dd></div>
      <div className={FACT_ROW}><dt className={FACT_TERM}>구매안전서비스 (에스크로)</dt><dd className={FACT_VALUE}>{adminTransferEscrowLabel(escrow.useEscrow)}</dd></div>
      <div className={FACT_ROW} data-order-escrow-delivery={job.deliveryState}><dt className={FACT_TERM}>에스크로 배송 정보</dt><dd className={FACT_VALUE}><AdminStatusBadge tone={statusTone('escrowDelivery', job.deliveryState)}>{ADMIN_ESCROW_DELIVERY_STATE_LABELS[job.deliveryState]}</AdminStatusBadge></dd></div>
      <div className={FACT_ROW}><dt className={FACT_TERM}>에스크로 거래 상태</dt><dd className={FACT_VALUE}>{job.escrowStatus ? <AdminStatusBadge tone={statusTone('escrowStatus', job.escrowStatus)}>{ADMIN_ESCROW_STATUS_LABELS[job.escrowStatus]}</AdminStatusBadge> : '아직 확인 전'}</dd></div>
    </dl>
    {job.deliveryState === 'manual_required' ? <AdminNotice role="status" tone="danger">{ADMIN_ESCROW_MANUAL_REQUIRED_HINT}</AdminNotice> : null}
    <p className="text-sm leading-relaxed text-muted-foreground">{ADMIN_TRANSFER_ESCROW_HINT}</p>
  </AdminSectionCard>;
}

/** 주문 콘솔 패널(sections/Orders)에서 지금 이어서 할 일. '주문 처리'만으로는 어떤 처리인지 알 수 없다. 운송장이 빠진 배송 건이 있으면 그것부터다. */
function orderNextStep(status: AdminOrderStatus, hasOpenClaim: boolean, hasParcel: boolean, trackingMissing: boolean, held = false) {
  if (hasOpenClaim) return '요청 확인';
  /* 출고 보류 중에는 발주확인·운송장·배송완료가 DB에서 막힌다 — 보류 안내(취소 또는 해제)가 먼저다. */
  if (held && status !== 'canceled' && status !== 'done') return '출고 보류 확인';
  if (status === 'paid') return '발주확인';
  if (status === 'confirmed' && hasParcel) return '운송장 등록';
  if (status === 'shipping' && hasParcel) return trackingMissing ? '운송장 등록' : '배송완료';
  return null;
}

/* 취소 주문에서 제일 궁금한 돈 이야기. 결제된 적이 없는 주문의 '환불 없음'과 결제했는데 환불 기록이 없는 주문을 다르게 말한다. */
function canceledMoneySummary(timeline: AdminOrderTimelineEntry[]) {
  const refund = [...timeline].reverse().find(entry => entry.source === 'refund') ?? null;
  const payments = timeline.filter(entry => entry.source === 'payment');
  /* 결제사에서 취소된 결제와 결제가 끝나지 않은 시도를 '결제 전'으로 뭉뚱그리지 않는다. */
  return { refund, charged: payments.some(entry => entry.status === 'paid'), reversed: payments.some(entry => entry.status === 'canceled' || entry.status === 'refunded' || entry.status === 'partial_refunded') };
}
/* 취소를 만든 기록. 감사 로그에 남은 경우에만 언제·누가를 적고, 없으면 지어내지 않는다. */
const CANCEL_ACTIONS = /(cancellation_completed|bank_transfer_canceled|unpaid_cart_order_closed)$/;
function canceledEntry(timeline: AdminOrderTimelineEntry[]) {
  return [...timeline].reverse().find(entry => entry.toStatus === 'canceled' || CANCEL_ACTIONS.test(entry.action)) ?? null;
}
function cancelActor(entry: AdminOrderTimelineEntry) {
  if (entry.actorName) return entry.actorName;
  if (entry.trigger && CUSTOMER_TRIGGERS.has(entry.trigger)) return '구매자';
  if (entry.action.startsWith('system.')) return '시스템 자동 처리';
  if (entry.action.startsWith('order.')) return '구매자';
  return null;
}

function entryTitle(entry: AdminOrderTimelineEntry) {
  const triggered = entry.trigger ? TRIGGER_LABELS[entry.action]?.[entry.trigger] : undefined;
  if (triggered) return triggered;
  if (ACTION_LABELS[entry.action]) return ACTION_LABELS[entry.action];
  switch (entry.source) {
    case 'order': return '주문 생성';
    case 'payment': return '결제 기록';
    case 'refund': return entry.action === 'completed' ? '환불 처리 완료' : '환불 접수';
    case 'shipment': return entry.action === 'delivered' ? '배송 완료' : '상품 발송';
    case 'claim': return `${isOrderClaimType(entry.claimType) ? ORDER_CLAIM_TYPE_LABELS[entry.claimType] : V.claimRequest} 접수`;
    case 'inquiry': return entry.title || '문의 접수';
    case 'email': return ({ order_confirmation: '주문 확인 메일', order_shipped: '배송 안내 메일', inquiry_answered: '문의 답변 메일' } as Record<string, string>)[entry.action] ?? '메일 발송 기록';
    default: return '주문 운영 변경';
  }
}

/** 기록 줄의 '현재 상태'. 결제·환불은 주문 처리 패널과 같은 이름이다(lib/orders) — 같은 상태를 두 이름으로 부르지 않는다. */
function timelineStatus(entry: AdminOrderTimelineEntry) {
  if (!entry.status) return null;
  if (entry.source === 'claim') {
    return isOrderClaimType(entry.claimType) && isOrderClaimStage(entry.status) ? adminClaimStageLabel(entry.claimType, entry.status) : (ORDER_CLAIM_STAGE_LABELS as Record<string, string>)[entry.status];
  }
  if (entry.source === 'payment') return paymentStatusLabel(entry.status);
  if (entry.source === 'refund') return refundStatusLabel(entry.status);
  return STATUS_LABELS[entry.status];
}

function TimelineEntry({ entry, digital = false, shipmentNumber }: { entry: AdminOrderTimelineEntry; digital?: boolean; shipmentNumber?: string }) {
  const status = timelineStatus(entry);
  const href = entry.relatedId && entry.source === 'inquiry' ? `/admin/cs/inquiries/${entry.relatedId}`
    : entry.relatedId && entry.source === 'claim' && isOrderClaimType(entry.claimType)
      ? `/admin/sales/claims/${ORDER_CLAIM_TYPE_SLUGS[entry.claimType]}/${entry.relatedId}` : null;
  const stateLabel = (value: string) => entry.action === 'admin.shipment.delivery_method_selected'
    ? (DELIVERY_METHOD_LABELS as Record<string, string>)[value] ?? '배송 방식' : entry.shipmentId ? shipmentState(value) : orderStatus(value);
  return <li className="relative ml-1.5 border-l pb-7 pl-6 last:pb-0 before:absolute before:top-2 before:-left-[5px] before:size-[9px] before:rounded-full before:border before:border-foreground before:bg-background before:content-['']" data-order-timeline-entry="">
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <AdminStatusBadge tone={entry.source === 'note' ? 'warning' : 'neutral'}>{digital && entry.source === 'shipment' ? '디지털 파일' : SOURCE_LABELS[entry.source]}</AdminStatusBadge>
      <time className="tabular-nums" dateTime={entry.occurredAt}>{dateTime(entry.occurredAt)}</time>
      {entry.actorName ? <span>{entry.actorName}</span> : null}
    </div>
    <h3 className="mt-2.5 mb-1 text-sm font-medium text-foreground wrap-anywhere">{digital && entry.source === 'shipment' && entry.action === 'delivered' ? '파일 제공 시작' : entryTitle(entry)}</h3>
    {entry.fromStatus && entry.toStatus ? <p className={EVENT_TEXT}>{stateLabel(entry.fromStatus)} → {stateLabel(entry.toStatus)}</p> : null}
    {entry.amount != null ? <p className={`${EVENT_TEXT} tabular-nums`}>{money(entry.amount)}{entry.provider ? ` · ${adminClaimBulkProviderLabel(entry.provider)}` : ''}</p> : null}
    {status ? <p className={`${EVENT_TEXT} text-muted-foreground`}>현재 상태 · {status}</p> : null}
    {entry.shipmentId ? <p className={EVENT_TEXT}>{entry.originName ?? '배송 건'}{shipmentNumber ? ` · ${shipmentNumber}` : ''}</p> : null}
    {entry.trackingNumber ? <p className={EVENT_TEXT}>운송장 · {[entry.carrierLabel ?? entry.carrier, entry.trackingNumber].filter(Boolean).join(' ')}</p> : null}
    {entry.body ? <p className={`${EVENT_TEXT} whitespace-pre-wrap`}>{entry.body}</p> : null}
    {href ? <Link className="inline-flex min-h-10 items-center text-sm underline underline-offset-4" href={href}>{entry.source === 'inquiry' ? '문의 상세 열기' : '요청 상세 열기'}</Link> : null}
  </li>;
}

export function OrderDetailScreen({
  backHref = '/admin/sales/orders',
  backLabel = '주문 목록',
  detail,
  noteOperationId,
  production,
  downloads,
  acknowledgement,
  canManage = true,
  canViewCustomer = true,
  actorId,
  embedded = false,
  now = new Date(),
}: {
  backHref?: string;
  backLabel?: string;
  detail: AdminOrderDetail;
  noteOperationId: string;
  production?: OrderProduction | null;
  downloads?: DownloadDocument | null;
  /** 결제 전 확인 동의 기록(PAY-015). null이면 기록 없음, undefined면 읽지 못해 칸을 그리지 않는다. */
  acknowledgement?: AdminOrderAcknowledgement | null;
  canManage?: boolean;
  canViewCustomer?: boolean;
  actorId?: string;
  /** 목록 위 상세 팝업(S36-075) 안. 목록 돌아가기 버튼은 팝업 닫기와 겹치고 기록을 쌓으며 스크롤을 올리므로 숨긴다. */
  embedded?: boolean;
  /** 배송 안내 메일을 보내는 중인지 가르는 기준 시각. 테스트 주입용. */
  now?: Date;
}) {
  const { order, items } = detail;
  const orderDiscounted = order.discountTotal > 0 || order.storeCreditTotal > 0 || (order.transaction?.totals.volumeDiscountTotal ?? 0) > 0;
  const digitalShipments = new Set(detail.shipments.filter(shipment => shipment.delivery?.method === 'digital').map(shipment => shipment.id));
  const shipmentById = new Map(detail.shipments.map(shipment => [shipment.id, shipment]));
  /* 발송관리와 같은 [배송 방식 바꾸기] 창이 '수령인 · 상품' 칸에 보일 이 배송 건의 요약. 없으면 창이 '목록 밖 배송 건'이라고 적는다. */
  const itemById = new Map(items.map(item => [item.id, item]));
  const deliverySummary = (orderItemIds: readonly string[]) => ({ recipient: order.address.recipientName || null,
    items: orderItemIds.flatMap(id => { const item = itemById.get(id); return item ? [`${item.name}${item.variantName ? ` · ${item.variantName}` : ''} × ${item.qty}`] : []; }) });
  const emailJobByShipment = new Map(detail.emailJobs.map(job => [job.shipmentId, job]));
  const timeline = (canManage ? detail.timeline : detail.timeline.filter(entry => ['order', 'shipment'].includes(entry.source)))
    .filter(entry => !(entry.source === 'shipment' && entry.action === 'shipped' && entry.shipmentId && digitalShipments.has(entry.shipmentId)));
  const addressNotRequired = detail.shipments.length > 0 && detail.shipments.every(shipment => shipment.delivery && ['pickup', 'none', 'digital'].includes(shipment.delivery.method));
  const hasOpenClaim = detail.timeline.some(entry => entry.source === 'claim' && isOrderClaimStage(entry.status) && isOpenOrderClaimStage(entry.status));
  const trackingMissing = detail.shipments.filter(shipment => isParcelShipment(shipment) && shipment.status === 'shipping' && !shipment.trackingNumber).length;
  const nextStep = orderNextStep(order.status, hasOpenClaim, !detail.shipments.length || detail.shipments.some(isParcelShipment), trackingMissing > 0, Boolean(detail.fulfillmentHolds?.length));
  /* 취소 주문에서 제일 궁금한 것은 환불이 됐는지다. 타임라인의 환불 기록을 머리 아래로 올린다. 사유는 요청 상세에 있어 그리로 잇는다. */
  const canceled = order.status === 'canceled';
  const { refund: latestRefund, charged, reversed } = canceledMoneySummary(canceled ? timeline : []);
  const canceledClaim = canceled ? [...timeline].reverse().find(entry => entry.source === 'claim' && entry.relatedId && isOrderClaimType(entry.claimType)) ?? null : null;
  const cancelRecord = canceled ? canceledEntry(timeline) : null;
  const cancelBy = cancelRecord ? cancelActor(cancelRecord) : null;
  /* 주문통합검색 검색칸에 보이는 값이라 주문번호를 싣는다(번호가 없는 옛 주문만 내부 번호). 고를 주문은 order로 가리킨다. */
  const consoleHref = `/admin/sales/orders?status=all&query=${encodeURIComponent(order.orderNumber ?? order.id)}&order=${order.id}`;
  /* 상품 금액은 저장돼 있지 않아 품목으로 더한다. 더한 값이 결제금액과 맞을 때만 적어 틀린 합계를 보이지 않는다. */
  const goodsTotal = items.reduce((sum, item) => sum + item.unitPrice * item.qty, 0);
  const volumeDiscount = order.transaction?.totals.volumeDiscountTotal ?? 0;
  const goodsTotalMatches = goodsTotal + order.shippingFee - order.discountTotal - order.storeCreditTotal - volumeDiscount === order.total;
  /* 배송 건이 하나면 품목 줄이 맨 위 주문 상품과 겹친다. 여러 건일 때만 어떤 상품이 어느 건에 있는지 남긴다. */
  const shipmentItemsRedundant = detail.shipments.length === 1;
  /* 거래확정 패널은 배송완료·거래확정 주문에만 있다. 그 밖의 주문은 메모 칸만 있어 카드 이름도 메모만 말한다. */
  const showConfirmation = Boolean(actorId) && ['delivered', 'done'].includes(order.status);
  return <div className="flex min-w-0 flex-col gap-6" data-order-detail-screen="">
    {/* 이 주문의 번호와 지금 상태를 맨 위 한 줄에서 먼저 읽고, 같은 줄 오른쪽에서 처리한다. */}
    <header className="flex flex-wrap items-center justify-between gap-3" data-admin-kit="page-header">
      <section aria-label="주문 현재 상태" className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2" data-order-status-strip="">
        <AdminPageHeading title="주문 상세" />
        <strong className="text-base font-semibold tabular-nums">{order.orderNumber ?? '주문번호 없음'}</strong>
        <OrderStatusBadge className={LARGE_STATUS_BADGE_CLASS} status={order.status} />
        <OrderFulfillmentHoldBadges holds={detail.fulfillmentHolds ?? []} />
        <span className="flex items-baseline gap-1.5"><span className="text-muted-foreground">{canceled && !charged && !reversed && !latestRefund ? '주문금액' : '결제금액'}</span><strong className="text-base font-semibold tabular-nums">{money(order.total)}</strong></span>
      </section>
      <div className="flex flex-wrap items-center gap-2">
        {embedded ? null : <Link href={backHref} className={buttonVariants({ variant: 'outline' })} data-slot="button">{backLabel}</Link>}
        {canManage ? <Link href={trackingMissing ? `${consoleHref}#sales-order-detail` : consoleHref} className={buttonVariants({ variant: nextStep ? 'default' : 'outline' })} data-slot="button">{nextStep ? `주문 처리 · ${nextStep}` : canceled ? '주문 통합검색에서 보기' : '주문 처리'}</Link> : null}
        {/* 끝난 주문의 배송지는 바꿀 일이 없다. 바뀐 이력은 아래 타임라인에 남아 있다.
            신규주문·발주확인이 아닌 주문은 DB가 배송지 변경을 막는다(order_not_ready) — 버튼이 처음부터 '배송지 변경 이력'으로 보인다. 그 밖의 막힘(출고지시·요청)은 버튼이 DB에 미리 물어 정한다. */}
        {canManage && !addressNotRequired && !canceled ? <OrderAddressButton orderId={order.id} blocker={['paid', 'confirmed'].includes(order.status) ? null : 'order_not_ready'} /> : null}
        {canManage && ['shipping', 'delivered', 'done'].includes(order.status) ? <SellerClaimIntakeButton orderId={order.id} /> : null}
        {canManage && (order.status === 'pending' || order.status === 'paid') ? <SellerClaimIntakeButton orderId={order.id} mode="cancel" /> : null}
        {/* QA1 S-T04-05: 발주확인 뒤 발송 전·배송 중 주문은 발주·발송 화면의 강제 배송완료 카드를 이 주문번호로 바로 연다(사유·확인창·감사는 카드에서). */}
        {canManage && order.orderNumber && (order.status === 'confirmed' || order.status === 'shipping')
          ? <Link className={buttonVariants({ variant: 'outline' })} data-slot="button" href={forcedDeliveryHref(order.orderNumber)}>강제 배송완료</Link> : null}
      </div>
    </header>
    {canceled && canManage ? <div data-order-cancel-result="">
      <AdminNotice role="status" tone={!latestRefund && charged ? 'warning' : 'neutral'} title={latestRefund
        ? <span className="flex flex-wrap items-center gap-2">환불 <AdminStatusBadge tone={statusTone('refund', latestRefund.status)}>{latestRefund.status ? refundStatusLabel(latestRefund.status) : '환불 기록'}</AdminStatusBadge>{latestRefund.amount != null ? <span className="tabular-nums">{money(latestRefund.amount)}</span> : null}</span>
        : charged ? '결제 기록은 있는데 환불 기록이 없습니다' : reversed ? '결제가 취소된 주문입니다. 별도 환불 기록은 없습니다' : '결제 전에 취소된 주문이라 환불할 금액이 없습니다'}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {cancelRecord ? <span className="tabular-nums">취소 {dateTime(cancelRecord.occurredAt)}{cancelBy ? ` · ${cancelBy}` : ''}</span> : null}
          {canceledClaim?.relatedId && isOrderClaimType(canceledClaim.claimType) ? <Link className="underline underline-offset-4" href={`/admin/sales/claims/${ORDER_CLAIM_TYPE_SLUGS[canceledClaim.claimType]}/${canceledClaim.relatedId}`}>취소 사유 보기</Link> : !cancelRecord ? <span>취소 경위는 아래 주문 타임라인에서 확인할 수 있습니다.</span> : null}
        </div>
      </AdminNotice>
    </div> : null}
    {/* 출고 보류(테스트 결제·결제사 취소·입금 오류 되돌림·에스크로 취소 요청)는 출고를 막는 상태라 머리 바로 아래에서 다음 행동과 함께 보인다. */}
    <OrderFulfillmentHoldNotice canManage={canManage} holds={detail.fulfillmentHolds ?? []} orderId={order.id} orderNumber={order.orderNumber} />
    {/* 출고지시가 나간 배송 건의 창고 회신과 취소 뒤 출고 발견(ADR-0046). 해당 배송 건·발견이 없으면 그리지 않는다. */}
    <OrderWarehouseStopPanel key={`warehouse-stop:${order.id}`} orderId={order.id} />
    {/* 운송장이 빠졌다는 경고는 눌러야 할 일이라 머리 바로 아래에 둔다. 등록은 바로 위 주 버튼 하나로 간다 — 같은 일을 하는 버튼이 둘이면 다른 일인지 망설인다. */}
    {trackingMissing ? <AdminNotice role="status" tone="warning" title={`배송 중인데 운송장이 없는 배송 건이 ${trackingMissing}건 있습니다`}>
      배송완료로 처리하기 전에 택배사와 운송장번호를 등록해주세요.
    </AdminNotice> : null}
    {actorId && production !== undefined ? <OrderProductionPanel initial={production} actorId={actorId} canManage={canManage} /> : null}
    {/* 무엇을 샀는지가 주문을 읽는 출발점이라 맨 위에 표로 둔다. */}
    <AdminSectionCard title="주문 상품">
      {items.length ? <div className="min-w-0 overflow-x-auto rounded-lg border"><Table>
        <caption className="sr-only">주문 상품</caption>
        <ConsoleTableHeader><TableRow>
          <TableHead scope="col">상품명</TableHead><TableHead scope="col">옵션</TableHead>
          <TableHead className="text-right" scope="col">수량</TableHead><TableHead className="text-right" scope="col">개당</TableHead><TableHead className="text-right" scope="col">금액</TableHead>
        </TableRow></ConsoleTableHeader>
        <TableBody>{items.map((item) => <TableRow className="scroll-mt-4" key={item.id} id={`item-${item.id}`}>
          <TableCell className="align-top whitespace-normal"><div className="flex min-w-48 flex-col gap-0.5 wrap-anywhere"><strong className="font-medium">{item.name}</strong><GoodsCustomInputsSummary selection={item.customInputs} /></div></TableCell>
          <TableCell className="align-top whitespace-normal">{item.variantName ? <span className="inline-flex min-w-28 flex-wrap items-center gap-1.5">{item.variantName} · {item.variantCode}{item.optionSaleMode === 'random' ? <AdminStatusBadge>랜덤 배정</AdminStatusBadge> : null}</span> : item.optionSaleMode === 'random' ? <AdminStatusBadge>랜덤 배정</AdminStatusBadge> : <span className="text-muted-foreground">—</span>}</TableCell>
          <TableCell className={CELL_AMOUNT}>{item.qty}개</TableCell>
          <TableCell className={CELL_AMOUNT}>{money(item.unitPrice)}</TableCell>
          <TableCell className={`${CELL_AMOUNT} whitespace-normal`}><div className="flex min-w-24 flex-col items-end gap-0.5"><strong className="font-semibold">{money(item.unitPrice * item.qty)}</strong><ItemAllocationSummary allocation={detail.itemAllocations?.[item.id]} discounted={orderDiscounted} unavailable={detail.itemAllocationsUnavailable} /></div></TableCell>
        </TableRow>)}</TableBody>
      </Table></div> : <p className="text-muted-foreground">주문 상품 기록이 없습니다.</p>}
    </AdminSectionCard>
    {/* 기록은 조회 권한(sales.read)에도 보인다 — 처리 버튼은 DB가 알려주는 canManage로만 그린다. */}
    <OrderPartialCancellationPanel key={order.id} orderId={order.id} orderNumber={order.orderNumber} />
    {/* 두 칸은 lg부터다 — 768에서는 사이드바 옆 본문이 좁아 값 칸이 글자 단위로 끊긴다. */}
    <div className="grid min-w-0 gap-6 lg:grid-cols-2">
      <AdminSectionCard title="주문 정보">
        <dl className={FACTS}>
          <div className={FACT_ROW}><dt className={FACT_TERM}>현재 상태</dt><dd className={FACT_VALUE}><OrderStatusBadge status={order.status} /></dd></div>
          <div className={FACT_ROW}><dt className={FACT_TERM}>주문일시</dt><dd className={FACT_VALUE}>{dateTime(order.createdAt)}</dd></div>
          <div className={FACT_ROW}><dt className={FACT_TERM}>구매자</dt><dd className={FACT_VALUE}>{order.buyerName || '이름 미등록'}{order.buyerEmail ? <span className="mt-1 block text-xs text-muted-foreground">{order.buyerEmail}</span> : null}{canViewCustomer ? <Link className="mt-1 block w-fit underline underline-offset-4" href={`/admin/customers/${order.userId}`}>고객 상세</Link> : null}</dd></div>
          {goodsTotalMatches ? <div className={FACT_ROW}><dt className={FACT_TERM}>상품 금액</dt><dd className={`${FACT_VALUE} tabular-nums`}>{money(goodsTotal)}</dd></div> : null}
          <div className={FACT_ROW}><dt className={FACT_TERM}>배송비</dt><dd className={`${FACT_VALUE} tabular-nums`}>{money(order.shippingFee)}</dd></div>
          <div className={FACT_ROW}><dt className={FACT_TERM}>쿠폰 할인</dt><dd className={`${FACT_VALUE} tabular-nums`}>{minus(order.discountTotal)}</dd></div>
          <div className={FACT_ROW}><dt className={FACT_TERM}>적립금 사용</dt><dd className={`${FACT_VALUE} tabular-nums`}>{minus(order.storeCreditTotal)}</dd></div>
          {order.transaction && <>
            <div className={FACT_ROW}><dt className={FACT_TERM}>복수구매 할인</dt><dd className={`${FACT_VALUE} tabular-nums`}>{minus(order.transaction.totals.volumeDiscountTotal)}</dd></div>
            <div className={FACT_ROW}><dt className={FACT_TERM}>온라인 결제금액 / 착불 배송비</dt><dd className={FACT_VALUE}>{money(order.transaction.totals.onlineTotal)} / {money(order.transaction.totals.collectShippingTotal)} · 착불은 착불 수납 기록에서 확인</dd></div>
          </>}
          <div className={`${FACT_ROW} border-t pt-3`}><dt className="font-medium">최종 결제금액</dt><dd className={`${FACT_VALUE} text-base font-semibold tabular-nums`}>{money(order.total)}</dd></div>
          {canManage && detail.virtualAccount ? <div className={FACT_ROW}><dt className={FACT_TERM}>결제수단</dt><dd className={FACT_VALUE}>무통장입금(가상계좌)</dd></div> : null}
          {order.isGift && <div className={FACT_ROW}><dt className={FACT_TERM}>선물 배송</dt><dd className={FACT_VALUE}>수령인 배송지 · 수령인용 포장 명세에는 가격·결제정보를 제외합니다.</dd></div>}
        </dl>
      </AdminSectionCard>
      <AdminSectionCard title="배송 정보">
        {order.addressNeedsReview && <AdminNotice role="status" tone="warning">이 주문의 주소는 옛 형식으로 저장돼 있어 저장된 그대로 보입니다. 발송 전에 우편번호와 연락처가 맞는지 확인해주세요.</AdminNotice>}
        {addressNotRequired ? <p className="text-muted-foreground">배송 주소가 필요하지 않은 수령 방식입니다.</p> : <dl className={FACTS}>
          <div className={FACT_ROW}><dt className={FACT_TERM}>수령인</dt><dd className={FACT_VALUE}>{order.address.recipientName || '정보 없음'}</dd></div>
          <div className={FACT_ROW}><dt className={FACT_TERM}>연락처</dt><dd className={FACT_VALUE}>{order.address.phone || '정보 없음'}</dd></div>
          <div className={FACT_ROW}><dt className={FACT_TERM}>배송지</dt><dd className={FACT_VALUE}>{order.address.postalCode ? `(${order.address.postalCode}) ` : ''}{order.address.address1 || '정보 없음'} {order.address.address2}</dd></div>
          <div className={FACT_ROW}><dt className={FACT_TERM}>배송 메모</dt><dd className={FACT_VALUE}>{order.address.deliveryNote || '없음'}</dd></div>
        </dl>}
      </AdminSectionCard>
    </div>
    {canManage ? <OrderVirtualAccountCard detail={detail} /> : null}
    {canManage ? <OrderTransferEscrowCard detail={detail} /> : null}
    {downloads !== undefined && <AdminOrderDownloads document={downloads} />}
    {acknowledgement !== undefined ? <AdminSectionCard title="결제 전 확인 동의">
      {acknowledgement ? <dl className={FACTS} data-order-acknowledgement="recorded">
        <div className={FACT_ROW}><dt className={FACT_TERM}>동의 일시</dt><dd className={FACT_VALUE}><time className="tabular-nums" dateTime={acknowledgement.acknowledgedAt}>{dateTime(acknowledgement.acknowledgedAt)}</time></dd></div>
        <div className={FACT_ROW}><dt className={FACT_TERM}>청약철회·교환 제한 상품</dt><dd className={FACT_VALUE}>{acknowledgement.restrictedGoods.length
          ? <ul className="flex flex-col gap-1">{acknowledgement.restrictedGoods.map(good => <li key={good.goodId}>{good.name || '상품명 없음'}{good.reason ? ` — ${good.reason}` : ''}</li>)}</ul>
          : '없음'}</dd></div>
      </dl> : <p className="flex flex-wrap items-center gap-1 text-muted-foreground" data-order-acknowledgement="missing">동의 기록이 없습니다.<AdminHelpTip help={ORDER_DETAIL_HELP.acknowledgementMissing} label="동의 기록이 없는 주문" /></p>}
    </AdminSectionCard> : null}
    <AdminSectionCard title="배송 건별 현황">
      <div className={shipmentItemsRedundant ? '[&_section>ul]:hidden' : undefined}><ShipmentDetails admin shipments={detail.shipments} items={items} transactionShipping={order.transaction?.shipping} /></div>
      {/* 택배 추적이 켜져 있을 때 배송 중 택배 배송 건의 택배사 기록을 지금 다시 받는다(고객 문의 대응). 권한은 서버 액션과 DB가 다시 본다. */}
      {canManage ? detail.shipments.filter(shipment => shipment.tracking && shipment.status === 'shipping' && isParcelShipment(shipment)).map(shipment =>
        <div key={`tracking-refresh:${shipment.id}`}>{detail.shipments.length > 1 ? <p className="m-0 mt-2 text-xs text-muted-foreground">{shipment.originName}</p> : null}<ShipmentTrackingRefreshButton shipmentId={shipment.id} /></div>) : null}
      {actorId && (order.transaction?.totals.collectShippingTotal ?? 0) > 0 ? <ShippingCollectPanel key={`${actorId}:${order.id}`} orderId={order.id} expectedActorId={actorId} canManage={canManage} orderStatus={order.status} /> : null}
      {canManage ? detail.shipments.map(shipment => <ShipmentDeliveryPanel orderId={order.id} shipmentId={shipment.id} shipmentNumber={shipment.shipmentNumber} originName={shipment.originName} summary={deliverySummary(shipment.orderItemIds)} key={shipment.id} />) : null}
      {/* 배송 상태 정정(ADR-0045): 엉뚱한 배송 건의 발송·배송완료를 한 단계 되돌린다. 끝난 주문(거래확정·취소)은 DB가 막으므로 그리지 않는다. */}
      {canManage && !['done', 'canceled'].includes(order.status) ? <ShipmentStatusRevertPanel targets={detail.shipments.flatMap(shipment => {
        const kind = shipmentRevertKind(shipment.status, isParcelShipment(shipment));
        return kind ? [{ id: shipment.id, reference: commerceReferenceLabel(shipment.id, shipment.shipmentNumber), originName: shipment.originName, kind,
          expected: kind === 'delivery' ? shipment.deliveredAt : shipment.trackingNumber,
          trackingLabel: shipment.trackingNumber ? `${shipment.carrierLabel ?? shipment.carrier ?? ''} ${shipment.trackingNumber}`.trim() : null,
          /* 배송 안내 메일을 보내는 중에는 DB가 발송 되돌리기를 받지 않는다 — 누르기 전에 잠그고 이유를 보인다. */
          blockedReason: kind === 'dispatch' ? shipmentDispatchRevertBlock(emailJobByShipment.get(shipment.id), now) : null }] : [];
      })} /> : null}
      {canManage ? detail.shipments.filter(shipment => shipment.originalExpectedShipDate).map(shipment => <ShipmentPreorderPromisePanel orderId={order.id} shipmentId={shipment.id} key={shipment.id} />) : null}
      {canManage && detail.emailJobs.length ? <section className="flex flex-col gap-2 border-t pt-4" aria-label="배송 메일 처리 상태">
        <h3 className="text-sm font-medium text-foreground">배송 메일 처리 상태</h3>
        <ul className="flex flex-col gap-2">{detail.emailJobs.map(job=>{ const shipment = shipmentById.get(job.shipmentId); return <li className="flex flex-col gap-0.5 rounded-lg border px-3 py-2.5 wrap-anywhere" key={job.shipmentId}>
          <strong className="font-medium">{shipment?.originName ?? '배송 건'}{shipment?.shipmentNumber ? ` · ${shipment.shipmentNumber}` : ''}</strong>
          <p className="flex flex-wrap items-center gap-2"><AdminStatusBadge tone={statusTone('shipmentEmail', job.status)}>{{pending:'발송 대기',processing:'발송 처리 중',completed:'처리 완료',review:'운영자 확인 필요'}[job.status]}</AdminStatusBadge></p>
          <time className="text-xs text-muted-foreground tabular-nums" dateTime={job.updatedAt}>{dateTime(job.updatedAt)}</time>
        </li>; })}</ul>
      </section> : null}
    </AdminSectionCard>
    <div className="grid min-w-0 items-start gap-6 xl:grid-cols-[minmax(0,1.65fr)_minmax(17.5rem,1fr)]">
      <AdminSectionCard title="주문 타임라인">
        <ol className="flex flex-col">{timeline.map((entry) => <TimelineEntry key={entry.id} entry={entry} digital={Boolean(entry.shipmentId && digitalShipments.has(entry.shipmentId))} shipmentNumber={entry.shipmentId ? shipmentById.get(entry.shipmentId)?.shipmentNumber : undefined} />)}</ol>
      </AdminSectionCard>
      {canManage ? <AdminSectionCard title={showConfirmation ? '거래확정·운영자 메모' : '운영자 메모'}>
        {showConfirmation && actorId ? <PurchaseConfirmationPanel key={`confirmation:${order.id}`} orderId={order.id} orderNumber={order.orderNumber} actorId={actorId} admin /> : null}
        <OrderNoteForm key={order.id} orderId={order.id} initialOperationId={noteOperationId} />
      </AdminSectionCard> : null}
    </div>
  </div>;
}
