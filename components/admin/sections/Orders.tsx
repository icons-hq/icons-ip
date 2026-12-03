'use client';
import { GoodsCustomInputsSummary } from '@/components/shop/GoodsCustomInputs';

import Link from 'next/link';
import { OrderPreviewLink, OrderPreviewNewTabLink } from '@/components/admin/screens/OrderPreview';
import { adminOrderPreviewHref } from '@/lib/admin/order-preview';
import { startTransition, useActionState, useRef, useState } from 'react';
import {
  approveAdminOrderCancellationAction,
  bulkConfirmAdminOrdersAction,
  recoverAdminGoodsPaymentAction,
  reconcileAdminOrderCancellationAction,
  rejectAdminOrderCancellationAction,
  startAdminOrderCancellationAction,
  updateAdminOrderStatusAction,
  updateAdminOrderTrackingAction,
  type AdminOrderActionState,
} from '@/app/admin/order-actions';
import { readOrderClaimApprovalAmountAction } from '@/app/admin/claim-actions';
import { readOrderFullCancelAmountAction } from '@/app/admin/order-cancel-amount-actions';
import {
  ADMIN_CANCELLATION_RECHECK_LABELS,
  ADMIN_ORDER_STATUSES,
  ADMIN_ORDER_SEARCH_FIELDS,
  ADMIN_ORDER_STATUS_LABELS,
  ADMIN_STAFF_CANCELLATION_NOTE_LIMIT,
  ADMIN_STAFF_CANCELLATION_REASONS,
  ADMIN_ESCROW_DELIVERY_STATE_LABELS,
  ADMIN_ESCROW_MANUAL_REQUIRED_HINT,
  ADMIN_TRANSFER_ESCROW_HINT,
  ADMIN_ESCROW_STATUS_LABELS,
  ADMIN_PAYMENT_METHOD_OPTIONS,
  ADMIN_VIRTUAL_ACCOUNT_STATE_HINTS,
  ADMIN_VIRTUAL_ACCOUNT_STATE_LABELS,
  ADMIN_WITHDRAWAL_RETURN_SHIPPING_LABELS,
  GOODS_PAYMENT_ATTEMPT_STATE_LABELS,
  adminVirtualAccountEscrowLabel,
  adminVirtualAccountRefundHint,
  adminVirtualAccountRefundStateLabel,
  adminTransferEscrowLabel,
  adminOrderDetailHref,
  adminOrderPanelHref,
  adminStaffCancellationAvailability,
  adminOrdersHref,
  isKorpayManualRecoveryState,
  isLegacyDecidableCancellation,
  normalizeAdminCancellationDecisionForm,
  normalizeAdminStaffCancellationForm,
  type AdminOrderCancellationRequestRecord,
  type AdminOrderConsoleData,
  type AdminOrderFieldErrors,
  type AdminOrderFilters,
  type AdminOrderRecord,
} from '@/lib/admin/orders';
import {
  formatOrderDateTime,
  ORDER_WITHDRAWAL_DEADLINE_LABELS,
  orderReferenceLabel,
  orderStatusMeta,
  paymentStatusLabel,
  refundStatusLabel,
} from '@/lib/orders';
import { adminClaimReasonText, adminClaimStageLabel } from '@/lib/admin/claims';
import { statusTone } from '@/lib/admin/status-tone';
import {
  isOpenOrderClaimStage,
  ORDER_CLAIM_TYPE_LABELS,
  ORDER_CLAIM_TYPE_SLUGS,
} from '@/lib/orders/claims';
import {
  orderShipment,
  selectableShippingCarriers,
  type OrderShipment,
  type ShippingCarrierRegistry,
} from '@/lib/orders/shipment';
import { formatKrwExact } from '../format';
import { ADMIN_VOCABULARY } from '@/lib/admin/vocabulary';
import { isParcelShipment, shipmentMutationError } from '@/lib/admin/shipment-dispatch';
import { commerceReferenceLabel, isCommerceNumber } from '@/lib/commerce-number';
import { DELIVERY_METHOD_LABELS } from '@/lib/shipment-delivery';
import { adminDeliveryStatusLabel } from '@/lib/admin/shipment-status-labels';
import type { ShipmentRecord } from '@/lib/orders/shipments';
import { adminListExportHref } from '@/lib/admin/list-export';
import { AdminListExportButton } from '@/components/admin/AdminListExportButton';
import { ConsoleGrid, ConsolePagination, type ConsoleGridColumn } from '@/components/admin/console';
import { SALES_DATE_FIELDS } from '@/lib/admin/sales-list';
import { SalesFilterField, SalesFilterPanel, SalesGuide, SalesResultsHeader, SalesSelect, SalesStatusSummary } from '@/components/admin/sales/SalesConsole';
import { SellerClaimIntakeButton } from '@/components/admin/screens/SellerClaimIntakeForm';
import { OrderViewTabs } from '@/components/admin/sales/OrderViewTabs';
import { OrderStatusBadge } from '@/components/admin/sales/OrderStatusBadge';
import { AdminNotice, AdminStatusBadge } from '@/components/admin/console/AdminKit';
import { STAFF_CANCELLATION_PARTIALLY_DISPATCHED_GUIDE, orderHasUnsentShipmentAfterDispatch } from '@/lib/admin/order-partial-cancellation';
import { OrderFulfillmentHoldBadges, OrderFulfillmentHoldList, OrderFulfillmentHoldNotice } from '@/components/admin/OrderFulfillmentHoldNotice';
import { VirtualAccountRefundNotice } from '@/components/admin/VirtualAccountRefundNotice';
import { VirtualAccountRefundAccountEntry } from '@/components/admin/VirtualAccountRefundAccountEntry';
import { ClaimOutsideRefundEntry } from '@/components/admin/ClaimOutsideRefundEntry';
import { adminVirtualAccountPartialCancelHint } from '@/lib/admin/virtual-account-refund-account';
import { WarehouseStopRequirementNote, type WarehouseStopRequirementState } from '@/components/admin/OrderWarehouseStopPanel';
import { Button, buttonVariants } from '@/components/admin/kit/ui/button';
import { Input } from '@/components/admin/kit/ui/input';
import { Label } from '@/components/admin/kit/ui/label';
import { NativeSelect } from '@/components/admin/kit/ui/native-select';
import { Textarea } from '@/components/admin/kit/ui/textarea';
import { ADMIN_SUPPORT_CODE_LABEL, adminPaymentCancelErrorCopy, adminPaymentCancelPanelNext, splitAdminSupportCode } from '@/lib/admin/payment-cancel-error';
import {
  ADMIN_CONFIRM_BACK,
  adminBulkOrderConfirmRequest,
  adminCancelApproveRequest,
  adminCancelRecheckRequest,
  adminCancelRejectRequest,
  adminKorpayRecoveryRequest,
  adminOrderConfirmRequest,
  adminStaffCancelRequest,
  adminTrackingEditRequest,
  type AdminCancelApprovalRead,
  type AdminOrderFullCancelAmount,
} from '@/lib/admin/order-confirmations';
import { tossBankLabel } from '@/lib/payments/toss-bank-codes';
import { ShipmentExtraTrackingsPanel } from '@/components/admin/ShipmentExtraTrackingsPanel';
import { ShipmentTrackingSwapForm } from '@/components/admin/ShipmentTrackingSwapForm';
import { ShipmentTrackingDuplicateForm } from '@/components/admin/ShipmentTrackingDuplicateForm';
import { Ban, BadgeCheck, ChevronDown, ClipboardCheck, Hourglass, ListChecks, PackageCheck, Truck, type LucideIcon } from 'lucide-react';
import { adminConfirm, confirmAdminSubmit, normalizeAdminConfirm, type AdminConfirmInput } from '@/lib/admin/confirm';

/*
 * 주문 통합검색 — 템플릿 룩(ADR-0028). 조회 조건·처리 동선·열 구성은 그대로이고, 화면을 kit 부품과 유틸리티로 그린다.
 * 옛 클래스(admin-order-*·admin-sales-*·btn·card)를 쓰지 않으며, 테스트가 찾는 자리는 data-* 표시다.
 * 돈·재고·출고가 움직이는 버튼의 확인창은 주문번호·구매자·금액을 말한다(`lib/admin/order-confirmations`). 처리 패널은 목록에서
 * 주문을 골랐을 때만 그린다 — 주문 처리 위치(목록 위 패널·상세 팝업·새 탭 상세)는 합치지 않고 이름·링크·확인창만 맞춘다.
 */
const FEEDBACK_CLASS = 'text-sm font-medium empty:hidden [&_[role=alert]]:text-destructive [&_[role=status]]:text-success [&_[role=status][data-unfinished]]:text-warning';
const FIELD_ERROR_CLASS = 'text-xs text-destructive';
const LINK_BUTTON = buttonVariants({ size: 'sm', variant: 'outline' });
const FACTS_CLASS = 'grid grid-cols-1 gap-px overflow-hidden rounded-lg border bg-border sm:grid-cols-2';
const FACT_CLASS = 'min-w-0 bg-card p-3';
const FACT_TERM = 'text-xs text-muted-foreground';
const FACT_VALUE = 'mt-1 font-medium wrap-anywhere';
const DETAIL_SECTION = 'flex flex-col gap-2 border-t pt-4';
const DETAIL_HEADING = 'text-sm font-medium text-muted-foreground';

/* 사다리 순서 그대로 둔다 — 드롭다운 순서가 운영자에게는 단계 순서다(#250).
   문구는 ADMIN_ORDER_STATUS_LABELS에서 가져온다. 여기에 다시 적으면 일괄 등록
   실패 리포트가 쓰는 말과 갈라진다(#251). */
const STATUS_OPTIONS: Array<{ value: AdminOrderFilters['status']; label: string }> = [
  { value: 'all', label: '전체 상태' },
  ...ADMIN_ORDER_STATUSES.map((status) => ({
    value: status,
    label: ADMIN_ORDER_STATUS_LABELS[status],
  })),
];

/* 건수 카드는 색을 아끼는 대신 모양으로 단계를 나눈다. 신규주문만 주의색 카드의 기본 아이콘을 쓴다. */
const STATUS_CARD_ICONS: Partial<Record<AdminOrderFilters['status'], LucideIcon>> = {
  all: ListChecks,
  pending: Hourglass,
  confirmed: ClipboardCheck,
  shipping: Truck,
  delivered: PackageCheck,
  done: BadgeCheck,
  canceled: Ban,
};

const EMPTY_ACTION_STATE: AdminOrderActionState = {};

/**
 * 토스 가상계좌(무통장입금) 입금 정보(ADR-0049). 처리 패널 '결제·환불'의 맨 위 — 결제수단·입금 은행·계좌번호·입금 기한·상태와
 * 구매안전서비스(에스크로) 적용 여부. 입금 확인·만료는 결제사 조회가 자동으로 닫으므로 버튼은 없다.
 */
function OrderVirtualAccountFacts({ order, canManage }: { order: AdminOrderRecord; canManage: boolean }) {
  if (order.virtualAccountUnavailable) {
    return <p className="text-muted-foreground" data-order-virtual-account="unavailable">가상계좌 입금 정보를 불러오지 못했습니다. 잠시 뒤 새로고침해 다시 확인해주세요.</p>;
  }
  const account = order.virtualAccount;
  if (!account) return null;
  /* 에스크로 결제가 아니면(작업 없음·건너뜀) 배송 정보 등록 칸을 그리지 않는다. */
  const escrow = account.escrow && account.escrow.deliveryState !== 'skipped' ? account.escrow : null;
  /* 환불 계좌 저장 확인창이 계좌와 함께 되읽을 금액. 아래 '환불' 줄에 보이는, 아직 끝나지 않은 환불이 하나뿐일 때만 넘긴다(모르면 계좌만 되읽는다). */
  const openRefunds = order.refunds.filter((refund) => refund.status === 'requested');
  const entryRefundAmount = openRefunds.length === 1 ? openRefunds[0].amount : null;
  return (
    <div className="flex flex-col gap-2" data-order-virtual-account={account.state}>
      <dl className={FACTS_CLASS}>
        <div className={FACT_CLASS}><dt className={FACT_TERM}>결제수단</dt><dd className={FACT_VALUE}>무통장입금(가상계좌)</dd></div>
        <div className={FACT_CLASS}><dt className={FACT_TERM}>입금 상태</dt><dd className={FACT_VALUE}><AdminStatusBadge tone={statusTone('virtualAccount', account.state)}>{ADMIN_VIRTUAL_ACCOUNT_STATE_LABELS[account.state]}</AdminStatusBadge></dd></div>
        <div className={FACT_CLASS}><dt className={FACT_TERM}>입금 은행 · 계좌번호</dt><dd className={`${FACT_VALUE} tabular-nums`}>{tossBankLabel(account.bankCode)} {account.accountNumber}</dd></div>
        <div className={FACT_CLASS}><dt className={FACT_TERM}>입금 금액</dt><dd className={`${FACT_VALUE} tabular-nums`}>{formatKrwExact(account.amount)}</dd></div>
        <div className={FACT_CLASS}><dt className={FACT_TERM}>입금 기한 (KST)</dt><dd className={`${FACT_VALUE} tabular-nums`}><time dateTime={account.dueAt}>{formatOrderDateTime(account.dueAt)}</time></dd></div>
        <div className={FACT_CLASS}><dt className={FACT_TERM}>구매안전서비스(에스크로)</dt><dd className={FACT_VALUE}>{adminVirtualAccountEscrowLabel(account.useEscrow)}</dd></div>
        {escrow ? <>
          <div className={FACT_CLASS} data-order-escrow-delivery={escrow.deliveryState}><dt className={FACT_TERM}>에스크로 배송 정보</dt><dd className={FACT_VALUE}><AdminStatusBadge tone={statusTone('escrowDelivery', escrow.deliveryState)}>{ADMIN_ESCROW_DELIVERY_STATE_LABELS[escrow.deliveryState]}</AdminStatusBadge>{escrow.lastErrorCode ? <span className="mt-1 block text-xs font-normal text-muted-foreground">{ADMIN_SUPPORT_CODE_LABEL} · {escrow.lastErrorCode}</span> : null}</dd></div>
          <div className={FACT_CLASS}><dt className={FACT_TERM}>에스크로 거래 상태</dt><dd className={FACT_VALUE}>{escrow.escrowStatus ? <AdminStatusBadge tone={statusTone('escrowStatus', escrow.escrowStatus)}>{ADMIN_ESCROW_STATUS_LABELS[escrow.escrowStatus]}</AdminStatusBadge> : '아직 확인 전'}</dd></div>
        </> : null}
        {account.refund ? <div className={FACT_CLASS} data-order-virtual-account-refund={account.refund.state}><dt className={FACT_TERM}>환불 송금</dt><dd className={FACT_VALUE}><AdminStatusBadge tone={statusTone('virtualAccountRefund', account.refund.state)}>{adminVirtualAccountRefundStateLabel(account.refund)}</AdminStatusBadge>{account.refund.resolutionNote ? <span className="mt-1 block text-xs font-normal text-muted-foreground">처리 내용 · {account.refund.resolutionNote}</span> : null}</dd></div> : null}
      </dl>
      {escrow?.deliveryState === 'manual_required' ? <AdminNotice role="status" tone="danger">{ADMIN_ESCROW_MANUAL_REQUIRED_HINT}</AdminNotice> : null}
      <VirtualAccountRefundNotice canManage={canManage} orderId={order.id} refund={account.refund} />
      {canManage && order.cancellationRequest?.stage === 'needs_review' ? <VirtualAccountRefundAccountEntry claimId={order.cancellationRequest.id}
        claimType={order.cancellationRequest.claimType} lastErrorCode={order.cancellationRequest.lastErrorCode} orderId={order.id} refundAmount={entryRefundAmount} /> : null}
      {canManage && order.cancellationRequest ? <ClaimOutsideRefundEntry claimId={order.cancellationRequest.id} claimType={order.cancellationRequest.claimType}
        lastErrorCode={order.cancellationRequest.lastErrorCode} orderId={order.id} orderReference={orderReferenceLabel(order.id, order.orderNumber)}
        refundAmount={entryRefundAmount} requestedAt={order.cancellationRequest.requestedAt} stage={order.cancellationRequest.stage} /> : null}
      {account.refund && account.refund.state !== 'failed' ? <p className="text-xs leading-relaxed text-muted-foreground">{adminVirtualAccountRefundHint(account.refund)}</p> : null}
      <p className="text-xs leading-relaxed text-muted-foreground">{ADMIN_VIRTUAL_ACCOUNT_STATE_HINTS[account.state]} {adminVirtualAccountPartialCancelHint(account)}</p>
    </div>
  );
}

/**
 * 계좌이체 주문의 구매안전서비스(에스크로) 배송 등록(20261125110100). 가상계좌 칸과 같은 자리에 결제수단·적용 여부·배송 정보 등록·거래 상태를
 * 보인다. 자동 등록이 안 되면(manual_required) 토스페이먼츠 상점관리자에서 직접 등록할 일이다. 에스크로 결제가 아니면(건너뜀) 그리지 않는다.
 */
function OrderTransferEscrowFacts({ order }: { order: AdminOrderRecord }) {
  const escrow = order.transferEscrow;
  if (!escrow || escrow.job.deliveryState === 'skipped') return null;
  const { job } = escrow;
  return (
    <div className="flex flex-col gap-2" data-order-transfer-escrow={job.deliveryState}>
      <dl className={FACTS_CLASS}>
        <div className={FACT_CLASS}><dt className={FACT_TERM}>결제수단</dt><dd className={FACT_VALUE}>계좌이체</dd></div>
        <div className={FACT_CLASS}><dt className={FACT_TERM}>구매안전서비스(에스크로)</dt><dd className={FACT_VALUE}>{adminTransferEscrowLabel(escrow.useEscrow)}</dd></div>
        <div className={FACT_CLASS} data-order-escrow-delivery={job.deliveryState}><dt className={FACT_TERM}>에스크로 배송 정보</dt><dd className={FACT_VALUE}><AdminStatusBadge tone={statusTone('escrowDelivery', job.deliveryState)}>{ADMIN_ESCROW_DELIVERY_STATE_LABELS[job.deliveryState]}</AdminStatusBadge>{job.lastErrorCode ? <span className="mt-1 block text-xs font-normal text-muted-foreground">{ADMIN_SUPPORT_CODE_LABEL} · {job.lastErrorCode}</span> : null}</dd></div>
        <div className={FACT_CLASS}><dt className={FACT_TERM}>에스크로 거래 상태</dt><dd className={FACT_VALUE}>{job.escrowStatus ? <AdminStatusBadge tone={statusTone('escrowStatus', job.escrowStatus)}>{ADMIN_ESCROW_STATUS_LABELS[job.escrowStatus]}</AdminStatusBadge> : '아직 확인 전'}</dd></div>
      </dl>
      {job.deliveryState === 'manual_required' ? <AdminNotice role="status" tone="danger">{ADMIN_ESCROW_MANUAL_REQUIRED_HINT}</AdminNotice> : null}
      <p className="text-xs leading-relaxed text-muted-foreground">{ADMIN_TRANSFER_ESCROW_HINT}</p>
    </div>
  );
}

/**
 * 사유 배지. 하자·오배송은 기한과 배송비 부담이 달라 색으로도 구분한다. 운영자 전액
 * 취소는 구매자 단순 변심과 섞지 않고 운영 사유를 적는다(2026-10-12 QA-4).
 */
function CancellationReasonBadge({
  row = false,
  request,
}: {
  /** 목록 행의 배지. 처리가 남은 요청에만 붙는다. */
  row?: boolean;
  request: Pick<AdminOrderCancellationRequestRecord, 'reasonType' | 'staffReasonCode'>;
}) {
  const label = adminClaimReasonText(request.reasonType, request.staffReasonCode);
  return (
    <AdminStatusBadge
      className={row ? 'max-w-30' : 'h-auto min-h-5 text-left whitespace-normal'}
      data-order-reason={request.reasonType}
      data-order-row-reason={row ? '' : undefined}
      title={row ? label : undefined}
      tone={request.reasonType === 'defect' ? 'danger' : request.reasonType === 'staff' ? 'warning' : 'neutral'}
    >
      {/* 목록에서는 한 줄로 자른다 — 사유가 길어도 줄 높이가 튀지 않는다. */}
      {row ? <span className="truncate">{label}</span> : label}
    </AdminStatusBadge>
  );
}

/** 목록 행 이름에 붙는 사유. 구매자 사유만 "청약철회"다. */
function cancellationReasonAccessibleName(
  request: Pick<AdminOrderCancellationRequestRecord, 'reasonType' | 'staffReasonCode'>,
) {
  const label = adminClaimReasonText(request.reasonType, request.staffReasonCode);
  return request.reasonType === 'staff' ? label : `청약철회 ${label}`;
}

/** 처리가 남은 클레임. 종결된 요청까지 목록에 표시하면 미처리 건과 섞인다. */
function openCancellationRequest(order: AdminOrderRecord) {
  const request = order.cancellationRequest;
  return request && isOpenOrderClaimStage(request.stage) ? request : null;
}

/* 확인창(AlertDialog)에서 확인하기 전에는 제출이 나가지 않는다. 확인하면 같은 버튼으로 다시 제출한다. */
function confirmAction(event: React.FormEvent<HTMLFormElement>, input: AdminConfirmInput) {
  confirmAdminSubmit(event, input);
}

/*
 * 일부 주문만 처리됐거나 결제 취소가 아직 진행 중인 결과. 서버 액션은 이것을 별도 값 없이 문구로만 돌려주므로
 * 문구는 그대로 쓰고 초록 완료로 보이지 않게 색만 나눈다(app/admin/order-actions.ts의 일괄 발주확인·취소 결과 문구).
 */
const UNFINISHED_RESULT = /처리하지 못한 [\d,]+건|아직 끝나지 않았습니다/;
const isUnfinishedResult = (message: string | undefined) => UNFINISHED_RESULT.test(message ?? '');

function ActionFeedback({ state }: { state: AdminOrderActionState }) {
  return (
    <div aria-live="polite" className={FEEDBACK_CLASS}>
      {state.errors?.form ? <span role="alert">{state.errors.form}</span> : null}
      {state.message ? <span data-unfinished={isUnfinishedResult(state.message) || undefined} role="status">{state.message}</span> : null}
    </div>
  );
}

/*
 * 취소 처리 결과(2차 재검토 C2-1).
 *
 * 청약철회 승인·거절, 처리 상태 재확인, 운영자 전액 취소, Korpay 반영은 결과가 나오는
 * 순간 그 양식을 그리던 조건(요청 단계·주문 상태)이 바뀐다. 서버 액션의 revalidatePath가
 * 같은 응답에 새 주문 패널을 실어 오므로, 결과를 양식 안에 그리면 양식과 함께 사라진다 —
 * 운영자는 결과 코드도 "주문과 재고는 그대로"도 재시도 위치도 보지 못한다. 상태 필터로
 * 보던 목록에서는 주문 자체가 빠지기도 한다.
 *
 * 그래서 다섯 액션을 주문 콘솔 수준의 useActionState 하나로 묶고, 결과에 어느 주문의
 * 어떤 액션인지 붙여 양식 밖에 그린다. 묶인 액션은 한 번에 하나만 돈다 — 결제사 취소가
 * 도는 동안 다른 취소 처리를 누르지 못한다.
 */
const ORDER_CANCELLATION_ACTIONS = {
  approve: approveAdminOrderCancellationAction,
  reject: rejectAdminOrderCancellationAction,
  reconcile: reconcileAdminOrderCancellationAction,
  staffCancel: startAdminOrderCancellationAction,
  korpayRecovery: recoverAdminGoodsPaymentAction,
} as const;
type OrderCancellationIntent = keyof typeof ORDER_CANCELLATION_ACTIONS;

export interface OrderCancellationActionState extends AdminOrderActionState {
  intent?: OrderCancellationIntent;
  orderId?: string;
  /** 표시 전용 16자리 주문번호. 처리 대상은 orderId다. */
  orderNumber?: string;
}

const EMPTY_CANCELLATION_STATE: OrderCancellationActionState = {};

function isOrderCancellationIntent(value: unknown): value is OrderCancellationIntent {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(ORDER_CANCELLATION_ACTIONS, value);
}

/** 양식이 고른 취소 액션을 실행하고 결과에 액션과 주문을 붙인다. 주문 id는 표시 범위에만 쓴다. */
export async function runOrderCancellationAction(
  _previous: OrderCancellationActionState,
  formData: FormData,
): Promise<OrderCancellationActionState> {
  const intent = formData.get('cancellationIntent');
  const orderId = String(formData.get('cancellationOrderId') ?? '');
  const number = formData.get('cancellationOrderNumber');
  const orderNumber = isCommerceNumber(number, 'order') ? { orderNumber: number as string } : {};
  if (!isOrderCancellationIntent(intent)) {
    return { errors: { form: '처리할 작업을 확인하지 못했습니다. 새로고침한 뒤 다시 시도해주세요.' }, orderId, ...orderNumber };
  }
  const result = await ORDER_CANCELLATION_ACTIONS[intent](EMPTY_ACTION_STATE, formData);
  return { ...result, intent, orderId, ...orderNumber };
}

type CancellationFormValidator = (formData: FormData) => AdminOrderFieldErrors | null;

/**
 * 취소 처리 확인창의 내용. 결제를 취소하는 두 양식(취소 승인·운영자 전액 취소)은 누르는 시점에 취소 금액을 읽어 만들기 때문에
 * 함수로 준다 — 화면에 내려와 있던 결제 금액은 앞서 부분 취소한 주문에서 실제 취소 금액과 다르다.
 */
export type OrderCancellationConfirmation = AdminConfirmInput | (() => Promise<AdminConfirmInput>);

/*
 * 취소 처리 양식의 React action 자리. 아무것도 보내지 않는다.
 *
 * 서버 렌더는 이 자리가 있어야 하이드레이션 전 제출을 페이지 이동(입력값이 주소에 실린
 * GET)으로 보내지 않는다. 대신 React는 그 제출을 담아 두었다가 하이드레이션 뒤 이 action으로
 * 재생하는데, 그 경로는 입력 검사와 확인 창을 거치지 않는다. 되돌릴 수 없는 결제 취소가
 * 확인 없이 나가지 않도록 재생된 제출은 버린다 — 운영자는 화면이 준비된 뒤 다시 누른다.
 */
function ignoreUnconfirmedCancellationSubmit() {}

interface OrderCancellationConsole {
  state: OrderCancellationActionState;
  /*
   * 양식의 React action 자리. 실제 전송은 아래 submit(검사 → 확인 → 전송)이 한다 —
   * ignoreUnconfirmedCancellationSubmit 참고.
   */
  action: () => void;
  pending: boolean;
  /** 확인 창을 통과해 보낸 마지막 취소 액션. "처리 중" 라벨을 그 양식에만 붙인다. */
  submitted: { intent: OrderCancellationIntent; orderId: string } | null;
  /** 확인 창 전에 잡힌 입력 오류. 서버를 부르지 않았으므로 서버 결과와 따로 둔다. */
  clientErrors: { intent: OrderCancellationIntent; orderId: string; errors: AdminOrderFieldErrors } | null;
  /** 확인창에 적을 취소 금액을 읽는 중인 양식. 읽는 동안 그 버튼에 '금액 확인 중'을 보이고 다른 취소 처리를 누르지 못하게 한다. */
  reading: { intent: OrderCancellationIntent; orderId: string } | null;
  submit: (
    event: React.FormEvent<HTMLFormElement>,
    confirmation: OrderCancellationConfirmation,
    intent: OrderCancellationIntent,
    orderId: string,
    validate?: CancellationFormValidator,
  ) => void;
}

export type OrderCancellationSubmitPlan =
  | { kind: 'invalid'; errors: AdminOrderFieldErrors }
  | { kind: 'dismissed' }
  | { kind: 'dispatch' };

/**
 * 취소 처리 양식 제출 순서(2026-10-12 브라우저 QA QA-5).
 *
 * 입력 검사가 확인 창보다 먼저다. "되돌릴 수 없다"를 승인받은 뒤에 입력 오류로 돌려보내면
 * 운영자는 이미 실행했다고 믿는다. 확인을 통과하면 React 양식 action을 거치지 않고 직접
 * 보낸다 — 양식 action은 끝나면 비제어 입력을 초기화해서, 서버가 거절해도 운영자가 고른
 * 사유·메모가 비워진다.
 */
export async function planOrderCancellationSubmit(
  formData: FormData,
  confirmation: OrderCancellationConfirmation,
  confirm: (input: AdminConfirmInput) => boolean | Promise<boolean>,
  validate?: CancellationFormValidator,
): Promise<OrderCancellationSubmitPlan> {
  const errors = validate?.(formData) ?? null;
  if (errors && Object.keys(errors).length) return { kind: 'invalid', errors };
  /* 금액을 읽어 만드는 확인창은 입력 검사를 통과한 뒤에 읽는다 — 틀린 입력으로는 서버를 부르지 않는다. */
  const request = typeof confirmation === 'function' ? await confirmation() : confirmation;
  return (await confirm(request)) ? { kind: 'dispatch' } : { kind: 'dismissed' };
}

/**
 * 취소 승인 확인창을 누르는 시점의 금액·결제사로 만든다. 취소·반품·교환 관리의 취소 승인과 같은 읽기(readOrderClaimApprovalAmountAction)이고
 * 같은 문구 함수다. 읽지 못하면 금액을 지어내지 않고, 읽지 못했다고 말하는 확인창을 돌려준다.
 */
export async function orderCancelApprovalConfirmation(
  order: Parameters<typeof adminCancelApproveRequest>[0],
  requestId: string,
  read: typeof readOrderClaimApprovalAmountAction = readOrderClaimApprovalAmountAction,
): Promise<AdminConfirmInput> {
  let approval: AdminCancelApprovalRead = null;
  try {
    const state = await read(requestId);
    if (state.ok) approval = { amount: state.amount, paymentProvider: state.paymentProvider };
  } catch { /* 읽지 못했다 — 아래에서 금액 없는 확인창을 만든다. */ }
  return adminCancelApproveRequest(order, approval);
}

/** 운영자 전액 취소 확인창을 누르는 시점의 취소 금액(결제 금액 − 이미 부분 취소한 금액)으로 만든다. 읽지 못하면 금액 없는 확인창이다. */
export async function orderFullCancelConfirmation(
  order: Parameters<typeof adminStaffCancelRequest>[0],
  read: typeof readOrderFullCancelAmountAction = readOrderFullCancelAmountAction,
): Promise<AdminConfirmInput> {
  let cancel: AdminOrderFullCancelAmount = null;
  try {
    const state = await read(order.id);
    if (state.ok) cancel = { amount: state.amount, paidAmount: state.paidAmount };
  } catch { /* 읽지 못했다 — 아래에서 금액 없는 확인창을 만든다. */ }
  return adminStaffCancelRequest(order, cancel);
}

/**
 * 운영자 전액 취소 입력 검사. 서버 액션과 같은 규칙(normalizeAdminStaffCancellationForm)이다.
 * 출고지시가 나간 배송 건의 창고 출고 중단은 확인란이 아니라 주문 상세의 창고 회신 기록이 근거이고
 * DB가 실행 때 판정한다(ADR-0046) — 화면은 양식 안에 회신 상태를 보인다.
 */
export function staffCancellationClientErrors(formData: FormData): AdminOrderFieldErrors | null {
  const normalized = normalizeAdminStaffCancellationForm(formData);
  return normalized.ok ? null : { ...normalized.errors };
}

/** 취소 거부 입력 검사. 서버 액션과 같은 규칙(normalizeAdminCancellationDecisionForm) — 사유가 빠졌으면 확인창을 띄우기 전에 그 칸에서 알린다. */
export function rejectCancellationClientErrors(formData: FormData): AdminOrderFieldErrors | null {
  const normalized = normalizeAdminCancellationDecisionForm(formData, 'reject');
  return normalized.ok ? null : { ...normalized.errors };
}

/** 한 양식이 볼 결과 조각. 필드 오류는 그 양식이 보낸 결과일 때만 붙인다. */
function cancellationFormView(
  cancellation: OrderCancellationConsole,
  intent: OrderCancellationIntent,
  orderId: string,
) {
  const { clientErrors, pending, reading, state, submitted } = cancellation;
  const local = clientErrors?.intent === intent && clientErrors.orderId === orderId ? clientErrors.errors : undefined;
  return {
    errors: local ?? (state.intent === intent && state.orderId === orderId ? state.errors : undefined),
    pending: pending || reading !== null,
    running: pending && submitted?.intent === intent && submitted.orderId === orderId,
    /** 이 양식의 확인창에 적을 취소 금액을 읽는 중이다. */
    reading: reading?.intent === intent && reading.orderId === orderId,
  };
}

function CancellationIntentFields({ intent, orderId }: { intent: OrderCancellationIntent; orderId: string }) {
  return (
    <>
      <input name="cancellationIntent" type="hidden" value={intent} />
      <input name="cancellationOrderId" type="hidden" value={orderId} />
    </>
  );
}

/** 문장 끝에 붙은 '문의할 때 알려 줄 코드'를 떼어 작은 글로 그린다. 코드가 없는 문장은 그대로다. */
function TextWithSupportCode({ text }: { text: string }) {
  const { text: body, code } = splitAdminSupportCode(text);
  return <>{body}{code ? <small className="mt-1 block text-xs font-normal text-muted-foreground">{ADMIN_SUPPORT_CODE_LABEL}: <code className="font-mono text-foreground">{code}</code></small> : null}</>;
}

/* 상자의 색·아이콘이 결과를 말하므로 글자는 본문색이다 — 주의 상자 안에 초록 글자가 남지 않게 한다. */
function CancellationResultBody({ state }: { state: OrderCancellationActionState }) {
  return (
    <div className="text-sm font-medium empty:hidden [&_[role=alert]]:text-destructive">
      {state.errors?.form ? <span role="alert"><TextWithSupportCode text={state.errors.form} /></span> : null}
      {state.message ? <span role="status"><TextWithSupportCode text={state.message} /></span> : null}
    </div>
  );
}

function cancellationResultTone(state: OrderCancellationActionState) {
  if (state.errors?.form) return 'danger' as const;
  return isUnfinishedResult(state.message) ? 'warning' as const : 'success' as const;
}

function hasCancellationResult(state: OrderCancellationActionState) {
  return Boolean(state.orderId && (state.errors?.form || state.message));
}

/** 주문 패널의 취소 처리 결과. 처리 버튼이 사라진 뒤에도 그 주문 패널에 남는다. */
function OrderCancellationResult({ orderId, state }: { orderId: string; state: OrderCancellationActionState }) {
  return (
    <div aria-live="polite">
      {state.orderId === orderId && hasCancellationResult(state) ? (
        <section aria-label="취소 처리 결과">
          <AdminNotice title="취소 처리 결과" tone={cancellationResultTone(state)}>
            <CancellationResultBody state={state} />
          </AdminNotice>
        </section>
      ) : null}
    </div>
  );
}

/**
 * 택배사 드롭다운.
 *
 * 목록은 DB 레지스트리에서 온다(#251). 비활성 택배사는 뺀다 — 고를 수 있는데
 * 저장이 거절되는 선택지는 운영자에게 원인 없는 실패로 보인다. 이미 그 택배사로
 * 나간 주문의 조회 링크는 별개로 살아 있다.
 */
function CarrierSelect({
  carriers,
  defaultValue,
  describedBy,
  disabled,
  id,
}: {
  carriers: ShippingCarrierRegistry;
  defaultValue?: string;
  describedBy?: string;
  disabled: boolean;
  id: string;
}) {
  return (
    <NativeSelect
      aria-describedby={describedBy}
      className="w-full"
      defaultValue={defaultValue ?? ''}
      disabled={disabled}
      id={id}
      name="carrier"
      required
    >
      <option disabled value="">택배사 선택</option>
      {selectableShippingCarriers(carriers).map((carrier) => (
        <option key={carrier.code} value={carrier.code}>{carrier.label}</option>
      ))}
    </NativeSelect>
  );
}

function TrackingFields({
  carriers,
  errors,
  idPrefix,
  orderId,
  pending,
  shipment,
}: {
  carriers: ShippingCarrierRegistry;
  errors: AdminOrderActionState['errors'];
  idPrefix: string;
  orderId: string;
  pending: boolean;
  shipment: OrderShipment | null;
}) {
  const carrierId = `${idPrefix}-carrier-${orderId}`;
  const trackingId = `${idPrefix}-tracking-${orderId}`;
  // 오류 span에 id를 주고 입력에 연결해야 스크린리더가 어느 필드가 틀렸는지 읽는다.
  const carrierErrorId = `${idPrefix}-carrier-error-${orderId}`;
  const trackingErrorId = `${idPrefix}-tracking-error-${orderId}`;

  return (
    <div className="grid w-full gap-1.5">
      <Label htmlFor={carrierId}>택배사</Label>
      <CarrierSelect
        carriers={carriers}
        defaultValue={shipment?.carrier}
        describedBy={errors?.carrier ? carrierErrorId : undefined}
        disabled={pending}
        id={carrierId}
      />
      {errors?.carrier ? <span className={FIELD_ERROR_CLASS} id={carrierErrorId} role="alert">{errors.carrier}</span> : null}
      <Label className="mt-1" htmlFor={trackingId}>운송장번호</Label>
      <Input
        aria-describedby={errors?.trackingNumber ? trackingErrorId : undefined}
        defaultValue={shipment?.trackingNumber ?? ''}
        disabled={pending}
        id={trackingId}
        inputMode="numeric"
        maxLength={30}
        name="trackingNumber"
        placeholder="하이픈 없이 입력"
        required
        type="text"
      />
      {errors?.trackingNumber ? (
        <span className={FIELD_ERROR_CLASS} id={trackingErrorId} role="alert">{errors.trackingNumber}</span>
      ) : null}
    </div>
  );
}

/*
 * 한 주문 발주확인. 주문 처리 패널이 다른 주문을 가리킬 수 있어 확인창이 주문번호·구매자·금액을 말한다.
 * 이 패널에서 미는 상태는 발주확인뿐이다 — 발송은 발송관리·운송장 정정은 아래 [운송장 수정]·배송완료는 배송현황이 맡고,
 * 거래확정(done)은 자동 잡이 소유한다(여기 버튼으로 미는 칸이 아니다).
 */
function OrderConfirmAction({ order }: { order: AdminOrderRecord }) {
  const [state, action, pending] = useActionState(updateAdminOrderStatusAction, EMPTY_ACTION_STATE);
  const confirmation = adminOrderConfirmRequest(order);

  return (
    <form
      action={action}
      noValidate
      className="flex flex-wrap items-center gap-2"
      data-confirm={confirmation.message}
      onSubmit={(event) => confirmAction(event, confirmation)}
    >
      <input name="orderId" type="hidden" value={order.id} />
      <input name="status" type="hidden" value="confirmed" />
      <Button disabled={pending} size="sm" type="submit">
        {pending ? '처리 중' : '발주확인'}
      </Button>
      <ActionFeedback state={state} />
    </form>
  );
}

/** 다른 주문이 쓰는 번호라 운송장 수정이 거절됐을 때의 안내(발송관리 행·운송장 가져오기가 같은 문장을 쓴다). */
const TRACKING_IN_USE_MESSAGE = shipmentMutationError('tracking_number_in_use');

/** 맞바꾸기·중복 등록으로 풀린 거절: 어느 거절 결과였는지와 끝난 일의 문구. */
type ResolvedTrackingConflict = { rejection: AdminOrderActionState; message: string };

/**
 * 운송장 수정 양식 아래에 보일 것. '다른 주문이 쓰는 번호'로 거절된 결과면 두 길을 열고(`inUse`), 그 거절을 맞바꾸기·중복 등록으로
 * 풀었으면 같은 결과인 동안은 거절 문구와 두 길을 접고 끝난 일을 보인다(`settled`) — 수정이 다시 거절되면 새 결과라 다시 열린다.
 */
export function trackingConflictView(state: AdminOrderActionState, resolved: ResolvedTrackingConflict | null) {
  const settled = resolved?.rejection === state ? resolved : null;
  return { settled, inUse: !settled && (Boolean(state.trackingInUse) || state.errors?.form === TRACKING_IN_USE_MESSAGE) };
}

/**
 * 운송장 수정이 '다른 주문이 쓰는 번호'로 거절됐을 때만 그 자리에서 여는 두 길. 두 주문의 운송장이 뒤바뀐 경우는 맞바꾸고,
 * 창고에서 같은 상자로 확인한 경우는 중복 확인 후 등록한다. 드문 사고 처리라 평소에는 보이지 않는다(발송 대기 행과 같다).
 */
function TrackingConflictOptions({ carriers, conflict, onResolved, reference, shipment }: {
  carriers: ShippingCarrierRegistry;
  /** 방금 거절된 택배사·번호. 두 길에 그대로 넘긴다 — 운영자가 같은 번호를 다시 적지 않는다. */
  conflict: AdminOrderActionState['trackingInUse'];
  /** 맞바꾸기·중복 등록이 끝났다. 운송장 수정 양식이 거절 문구를 지우고 이 문구를 보인다. */
  onResolved: (message: string) => void;
  reference: string;
  shipment: ShipmentRecord;
}) {
  return (
    <div className="flex w-full flex-col gap-2" data-tracking-conflict="">
      {shipment.trackingNumber ? <details className="group rounded-lg border px-3 py-2">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-sm font-medium [&::-webkit-details-marker]:hidden">다른 주문과 운송장 맞바꾸기<ChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" /></summary>
        {/* 선택창은 거절된 번호로 미리 찾아 둔다 — 그 번호를 쓰는 배송 건이 맞바꿀 상대다. */}
        <div className="mt-2"><ShipmentTrackingSwapForm shipmentId={shipment.id} reference={reference} trackingNumber={shipment.trackingNumber}
          initialQuery={conflict?.trackingNumber} onDone={onResolved} /></div>
      </details> : null}
      <details className="group rounded-lg border px-3 py-2">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-sm font-medium [&::-webkit-details-marker]:hidden">중복 확인 후 운송장 등록<ChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" /></summary>
        {/* 거절된 택배사·번호를 그대로 넘긴다(발송 대기 줄과 같다). 운영자는 창고에서 같은 상자로 확인한 뒤 버튼만 누른다. */}
        <div className="mt-2"><ShipmentTrackingDuplicateForm shipmentId={shipment.id} reference={reference}
          carriers={carriers.filter(carrier => carrier.active)} defaultCarrier={shipment.carrier} fixed={conflict} onDone={onResolved} /></div>
      </details>
    </div>
  );
}

function UpdateTrackingForm({
  carriers,
  orderId,
  reference,
  shipment,
}: {
  carriers: ShippingCarrierRegistry;
  orderId: string;
  /** 화면에 보이는 배송건번호(확인창·두 길의 이름). */
  reference: string;
  shipment: ShipmentRecord;
}) {
  const [state, action, pending] = useActionState(updateAdminOrderTrackingAction, EMPTY_ACTION_STATE);
  const confirmation = adminTrackingEditRequest(reference);
  /* 맞바꾸기·중복 등록이 끝나면 위의 거절 문구와 두 길을 지우고 끝난 일을 보인다(trackingConflictView). */
  const [resolved, setResolved] = useState<ResolvedTrackingConflict | null>(null);
  const { settled, inUse } = trackingConflictView(state, resolved);

  return (
    <div className="flex flex-col items-start gap-2">
      {/* 맞바꾸기·중복 등록은 이 양식을 거치지 않고 운송장을 바꾼다. 번호가 바뀌면 입력 칸을 새 값으로 다시 연다(key). */}
      <form
        action={action}
        noValidate
        className="flex flex-col items-start gap-2"
        data-confirm={confirmation.message}
        key={`${shipment.carrier ?? ''}:${shipment.trackingNumber ?? ''}`}
        onSubmit={(event) => confirmAction(event, confirmation)}
      >
        <input name="orderId" type="hidden" value={orderId} />
        <input name="shipmentId" type="hidden" value={shipment.id} />
        <TrackingFields
          carriers={carriers}
          errors={state.errors}
          idPrefix={`admin-order-edit-${shipment.id}`}
          orderId={orderId}
          pending={pending}
          shipment={orderShipment(carriers, shipment.carrier, shipment.trackingNumber)}
        />
        <Button disabled={pending} size="sm" type="submit" variant="outline">
          {pending ? '저장 중' : '운송장 저장'}
        </Button>
        {settled ? <div aria-live="polite" className={FEEDBACK_CLASS}><span role="status">{settled.message}</span></div> : <ActionFeedback state={state} />}
      </form>
      {inUse ? <TrackingConflictOptions carriers={carriers} conflict={state.trackingInUse} reference={reference} shipment={shipment}
        onResolved={(message) => setResolved({ rejection: state, message })} /> : null}
    </div>
  );
}

function ApproveCancellationForm({
  cancellation,
  order,
  requestId,
}: {
  cancellation: OrderCancellationConsole;
  order: AdminOrderRecord;
  requestId: string;
}) {
  const orderId = order.id;
  const { pending, reading, running } = cancellationFormView(cancellation, 'approve', orderId);
  /*
   * 승인 뒤의 일은 결제마다 다르다 — 토스·나이스페이는 남은 결제 금액을 바로 취소하고, 결제 전 주문은 바로 취소되고, 코페이·무통장은
   * 결제사 취소 없이 환불 절차로 넘어간다. 확인창은 누르는 시점에 읽은 금액·결제사로 만든다(취소·반품·교환 관리의 취소 승인과 같은 읽기·같은 문구).
   */
  const confirmation = () => orderCancelApprovalConfirmation(order, requestId);

  return (
    <form
      action={cancellation.action}
      noValidate
      className="flex flex-wrap items-center gap-2"
      data-order-cancel-approve=""
      onSubmit={(event) => cancellation.submit(event, confirmation, 'approve', orderId)}
    >
      <CancellationIntentFields intent="approve" orderId={orderId} />
      <input name="requestId" type="hidden" value={requestId} />
      <Button disabled={pending} size="sm" type="submit">
        {running ? '승인 중' : reading ? '금액 확인 중' : '취소 승인'}
      </Button>
    </form>
  );
}

/** 취소 거부 사유의 최소 글자 수(서버 normalizeAdminCancellationDecisionForm·DB와 같다). */
const REJECT_REASON_MIN = 10;

function RejectCancellationForm({
  cancellation,
  order,
  requestId,
}: {
  cancellation: OrderCancellationConsole;
  order: AdminOrderRecord;
  requestId: string;
}) {
  const orderId = order.id;
  const { errors, pending, running } = cancellationFormView(cancellation, 'reject', orderId);
  const confirmation = adminCancelRejectRequest(order);
  const reasonId = `admin-order-reject-reason-${requestId}`;
  /* 사유는 10~200자여야 거부된다(서버·DB와 같다). 모자란 동안은 버튼을 잠그고 이유를 보인다 — 확인창을 지난 뒤에 오류로 돌려보내지 않는다. */
  const [reasonLength, setReasonLength] = useState(0);
  const reasonMissing = reasonLength < REJECT_REASON_MIN;

  return (
    <form
      action={cancellation.action}
      noValidate
      className="flex flex-col items-start gap-2 rounded-lg border border-destructive/30 bg-muted/40 p-3 sm:col-span-2"
      data-confirm={confirmation.message}
      onSubmit={(event) => cancellation.submit(event, confirmation, 'reject', orderId, rejectCancellationClientErrors)}
    >
      <CancellationIntentFields intent="reject" orderId={orderId} />
      <input name="requestId" type="hidden" value={requestId} />
      {/* 거부 사유는 구매자의 취소 요청 화면에 그대로 보인다(components/orders/OrderCancellation). 필수이고 어디에 보이는지를 이름 아래에 적는다. */}
      <Label htmlFor={reasonId}>거부 사유 (필수 · 구매자 화면에 그대로 보입니다)</Label>
      <Textarea
        aria-describedby={errors?.reason ? `admin-order-reject-error-${requestId}` : undefined}
        disabled={pending}
        id={reasonId}
        maxLength={200}
        minLength={REJECT_REASON_MIN}
        name="reason"
        onChange={(event) => setReasonLength(event.target.value.trim().length)}
        placeholder="예: 배송 준비가 이미 끝나 취소할 수 없습니다. (10자 이상)"
        required
        rows={3}
      />
      {errors?.reason ? (
        <span className={FIELD_ERROR_CLASS} id={`admin-order-reject-error-${requestId}`} role="alert">{errors.reason}</span>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button disabled={pending || reasonMissing} size="sm" type="submit" variant="destructive">
          {running ? '거부 중' : '취소 거부'}
        </Button>
        {reasonMissing && !pending ? <span className="text-xs text-muted-foreground" data-order-reject-lock="">거부 사유를 {REJECT_REASON_MIN}자 이상 적으면 누를 수 있습니다.</span> : null}
      </div>
    </form>
  );
}

/** 결제 취소 재확인 버튼의 이름. 요청 단계에 따라 다르다(ADMIN_CANCELLATION_RECHECK_LABELS). */
function cancellationRecheckLabel(request: Pick<AdminOrderCancellationRequestRecord, 'status'>, preparedKorpay: boolean) {
  return preparedKorpay
    ? ADMIN_CANCELLATION_RECHECK_LABELS.preparedKorpay
    : request.status === 'processing'
      ? ADMIN_CANCELLATION_RECHECK_LABELS.processing
      : ADMIN_CANCELLATION_RECHECK_LABELS.needsReview;
}

/** 코페이 원장에서 전액 취소를 확인한 뒤 반영하는 버튼. */
const KORPAY_RECOVERY_BUTTON_LABEL = '코페이 전액 취소 반영';
/** 취소·반품·교환 관리의 요청 상세로 가는 버튼. */
const CLAIMS_LINK_LABEL = `${ADMIN_VOCABULARY.claims}에서 처리`;

function ReconcileCancellationForm({
  cancellation,
  order,
  preparedKorpay,
  request,
}: {
  cancellation: OrderCancellationConsole;
  order: AdminOrderRecord;
  preparedKorpay?: {
    amount: number;
    currency: string;
    providerOrderId: string;
  };
  request: AdminOrderCancellationRequestRecord;
}) {
  const orderId = order.id;
  const { pending, running } = cancellationFormView(cancellation, 'reconcile', orderId);
  const label = cancellationRecheckLabel(request, Boolean(preparedKorpay));
  const confirmation: AdminConfirmInput = preparedKorpay
    ? {
        title: '코페이 결제 만료를 확인할까요?',
        message: `코페이 주문 ${preparedKorpay.providerOrderId} · ₩${preparedKorpay.amount.toLocaleString('ko-KR')} ${preparedKorpay.currency} 결제가 유효 시간을 넘겨 만료됐는지 확인할까요? 이미 만료됐다면 주문 취소와 재고 복원이 바로 끝납니다.`,
        confirmLabel: label,
        cancelLabel: ADMIN_CONFIRM_BACK,
      }
    : adminCancelRecheckRequest(order, label);

  return (
    <form
      action={cancellation.action}
      noValidate
      className="flex flex-wrap items-center gap-2"
      data-confirm={normalizeAdminConfirm(confirmation).message}
      onSubmit={(event) => cancellation.submit(event, confirmation, 'reconcile', orderId)}
    >
      <CancellationIntentFields intent="reconcile" orderId={orderId} />
      <input name="requestId" type="hidden" value={request.id} />
      <Button disabled={pending} size="sm" type="submit">
        {running ? '확인 중' : label}
      </Button>
    </form>
  );
}

/**
 * 운영자 전액 취소(ADR-0018).
 *
 * 발송 전 주문의 결제 전액을 바로 취소한다 — 누르면 DB가 사유와 함께 취소 요청을
 * 열고 서버가 결제사 전액 취소를 발행·확인한 뒤 주문·재고·쿠폰·적립금을 정리한다.
 * 출고지시 파일이 나간 배송 건이 있으면 주문 상세에 창고의 출고 중단 회신이 기록돼 있어야 한다(ADR-0046) —
 * 양식은 확인란 대신 그 회신 상태와 기록 링크를 보인다. 결과가 나오면 이 양식은 사라진다(요청이 생기거나 주문이 취소된다) — 결과는
 * 주문 패널의 취소 처리 결과에 남는다.
 */
const STAFF_CANCEL_OTHER = 'other';

/**
 * 창고 회신 상태에 따라 [전액 취소 실행]을 잠그는 이유. 잠그지 않으면 null이다.
 * 회신이 있으면(ready) 열고, 회신 상태를 읽지 못했으면(unknown) 화면이 아는 것이 없어 열어 둔다 — 실행 때 DB가 판정한다.
 */
export function staffCancelWarehouseLock(state: WarehouseStopRequirementState): string | null {
  if (state === 'ready' || state === 'unknown') return null;
  if (state === 'loading') return '창고 회신 기록을 확인하는 중입니다.';
  if (state === 'already_shipped') return '창고가 이미 출고했다고 회신한 주문이라 전액 취소할 수 없습니다. 발송 처리 뒤 고객 반품으로 접수해주세요.';
  return '창고의 출고 중단 회신을 기록해야 누를 수 있습니다.';
}

function StaffCancellationForm({
  cancellation,
  detailHref,
  order,
  requiresWarehouseStop,
}: {
  cancellation: OrderCancellationConsole;
  detailHref: string;
  order: AdminOrderRecord;
  requiresWarehouseStop: boolean;
}) {
  const orderId = order.id;
  const { errors, pending, reading, running } = cancellationFormView(cancellation, 'staffCancel', orderId);
  /* 확인창은 취소되는 주문·금액·결제사를 말한다 — 패널이 고르지 않은 주문을 가리키고 있을 수 있어서다.
     금액은 누르는 시점에 읽는다(앞서 부분 취소한 주문은 남은 결제 금액만 취소한다). */
  const confirmation = () => orderFullCancelConfirmation(order);
  const reasonId = `admin-order-staff-cancel-reason-${orderId}`;
  const noteId = `admin-order-staff-cancel-note-${orderId}`;
  /* '기타'는 메모가 있어야 취소된다(서버 검사). 사유를 고르면 메모 칸이 바로 필수로 바뀐다. */
  const [reasonCode, setReasonCode] = useState('');
  const noteRequired = reasonCode === STAFF_CANCEL_OTHER;
  /*
   * 출고지시가 나간 배송 건은 창고의 출고 중단 회신이 기록돼 있어야 취소된다(ADR-0046). 회신 상태 줄이 알려 주는 판정으로 버튼을 미리 잠근다 —
   * '창고 회신 기록 필요'를 보이면서 버튼을 열어 두고 확인창을 지난 뒤에 거절하지 않는다. 회신 상태를 읽지 못했으면 잠그지 않는다(판정은 DB가 한다).
   */
  const [stopState, setStopState] = useState<WarehouseStopRequirementState>('loading');
  const stopLock = requiresWarehouseStop ? staffCancelWarehouseLock(stopState) : null;
  const noteLabel = `메모 (${noteRequired ? '필수' : '선택'} · 구매자에게 보이지 않습니다)`;

  return (
    <form
      action={cancellation.action}
      aria-label="운영자 전액 취소"
      className="flex flex-col items-start gap-2 rounded-lg border border-destructive/30 bg-muted/40 p-3 sm:col-span-2"
      noValidate
      onSubmit={(event) => cancellation.submit(
        event,
        confirmation,
        'staffCancel',
        orderId,
        staffCancellationClientErrors,
      )}
    >
      <CancellationIntentFields intent="staffCancel" orderId={orderId} />
      <input name="orderId" type="hidden" value={orderId} />
      <Label htmlFor={reasonId}>운영자 전액 취소 사유</Label>
      <NativeSelect
        aria-describedby={errors?.reasonCode ? `${reasonId}-error` : undefined}
        aria-invalid={errors?.reasonCode ? true : undefined}
        className="w-full"
        defaultValue=""
        disabled={pending}
        id={reasonId}
        name="reasonCode"
        onChange={(event) => setReasonCode(event.target.value)}
        required
      >
        <option disabled value="">사유를 선택해주세요</option>
        {ADMIN_STAFF_CANCELLATION_REASONS.map((reason) => (
          <option key={reason.value} value={reason.value}>{reason.label}</option>
        ))}
      </NativeSelect>
      {errors?.reasonCode ? <span className={FIELD_ERROR_CLASS} id={`${reasonId}-error`} role="alert">{errors.reasonCode}</span> : null}
      <Label className="mt-1" htmlFor={noteId}>{noteLabel}</Label>
      <Textarea
        aria-describedby={errors?.note ? `${noteId}-error` : undefined}
        aria-invalid={errors?.note ? true : undefined}
        disabled={pending}
        id={noteId}
        maxLength={ADMIN_STAFF_CANCELLATION_NOTE_LIMIT}
        name="note"
        placeholder="예: 창고 실재고 0개 확인, 1:1 문의 #123 고객 취소 요청"
        required={noteRequired}
        rows={2}
      />
      {errors?.note ? <span className={FIELD_ERROR_CLASS} id={`${noteId}-error`} role="alert">{errors.note}</span> : null}
      {/* 출고지시가 나간 배송 건은 확인란(운영자 진술)이 아니라 창고 회신 기록이 근거다(ADR-0046). */}
      {requiresWarehouseStop ? <WarehouseStopRequirementNote detailHref={detailHref} onState={setStopState} orderId={orderId} /> : null}
      <small className="text-xs text-muted-foreground">
        발송 전 주문의 남은 결제 금액을 바로 취소합니다. 취소 금액은 누르면 확인창에 보입니다.
      </small>
      <div className="flex flex-wrap items-center gap-2">
        <Button disabled={pending || Boolean(stopLock)} size="sm" type="submit" variant="destructive">
          {running ? '취소 처리 중' : reading ? '금액 확인 중' : '전액 취소 실행'}
        </Button>
        {stopLock ? <span className="text-xs text-muted-foreground" data-order-staff-cancel-lock="">{stopLock}</span> : null}
      </div>
    </form>
  );
}

function ManualKorpayCancellationForm({
  amount,
  attemptId,
  cancellation,
  currency,
  orderId,
  providerOrderId,
  requestId,
}: {
  amount: number;
  attemptId: string;
  cancellation: OrderCancellationConsole;
  currency: string;
  orderId: string;
  providerOrderId: string;
  requestId: string;
}) {
  const { pending, running } = cancellationFormView(cancellation, 'korpayRecovery', orderId);
  /* 확인란 대신 확인창이 "Korpay 원장에서 직접 확인했는가"를 묻는다. 서버 액션은 확인 값을 그대로 요구하므로 확인창을 통과한
     제출만 이 숨은 값과 함께 나간다(확인창 없이는 제출이 나가지 않는다 — cancellation.submit). */
  const confirmation = adminKorpayRecoveryRequest({ providerOrderId, amount, currency });

  return (
    <form
      action={cancellation.action}
      noValidate
      className="flex flex-col items-start gap-2 rounded-lg border border-destructive/30 bg-muted/40 p-3 sm:col-span-2"
      data-confirm={confirmation.message}
      onSubmit={(event) => cancellation.submit(event, confirmation, 'korpayRecovery', orderId)}
    >
      <CancellationIntentFields intent="korpayRecovery" orderId={orderId} />
      <input name="attemptId" type="hidden" value={attemptId} />
      <input name="requestId" type="hidden" value={requestId} />
      <input name="operatorAttestation" type="hidden" value="provider_cancel_confirmed" />
      <Button
        data-order-action="korpay-recovery-submit"
        disabled={pending}
        size="sm"
        type="submit"
        variant="destructive"
      >
        {running ? '반영 중' : KORPAY_RECOVERY_BUTTON_LABEL}
      </Button>
    </form>
  );
}

function OrderFilters({ filters }: { filters: AdminOrderFilters }) {
  return (
    <SalesFilterPanel currentHref={adminOrdersHref(filters)} id="sales-orders"
      date={{ from: filters.from, to: filters.to, field: filters.dateField ?? 'ordered', options: SALES_DATE_FIELDS }}
      search={{ value: filters.query, field: filters.field, options: ADMIN_ORDER_SEARCH_FIELDS, placeholder: '검색어 입력', fitsOrderNumber: true }}
      moreActive={Boolean(filters.paymentMethod)}
      more={<>
        <SalesFilterField label="주문상태" htmlFor="sales-orders-status">
          <SalesSelect id="sales-orders-status" name="status" value={filters.status} options={STATUS_OPTIONS} />
        </SalesFilterField>
        <SalesFilterField label="결제수단" htmlFor="sales-orders-payment">
          <SalesSelect id="sales-orders-payment" name="paymentMethod" value={filters.paymentMethod ?? ''}
            options={ADMIN_PAYMENT_METHOD_OPTIONS} />
        </SalesFilterField>
      </>} />
  );
}

function OrderDetail({
  cancellation,
  carriers,
  filters,
  order,
  canManage,
}: {
  cancellation: OrderCancellationConsole;
  carriers: ShippingCarrierRegistry;
  filters: AdminOrderFilters;
  order: AdminOrderRecord;
  canManage: boolean;
}) {
  const status = orderStatusMeta(order.status);
  const statusLabel = ADMIN_ORDER_STATUS_LABELS[order.status] ?? status.label;
  const cancellationRequest = order.cancellationRequest;
  /* 기한·반송비 부담은 구매자 청약철회 사유에만 있다. 운영자 전액 취소에는 없다. */
  const withdrawalReasonType = cancellationRequest && cancellationRequest.reasonType !== 'staff'
    ? cancellationRequest.reasonType
    : null;
  const canAdvanceOrderStatus = !cancellationRequest || cancellationRequest.status === 'rejected';
  /* 반송비 부담 주체는 실제로 물건이 나간 뒤에만 의미가 있다. 사다리가 늘어
     배송 이후 상태가 셋이 됐다(#250). */
  const hasShipped = order.status === 'shipping'
    || order.status === 'delivered'
    || order.status === 'done';
  const hasParcelShipment = !order.shipments.length || order.shipments.some(isParcelShipment);
  const manualRecoveryAttempt = order.manualRecoveryAttempt
    && cancellationRequest
    && order.manualRecoveryAttempt.requestId === cancellationRequest.id
    && (cancellationRequest.status === 'processing' || cancellationRequest.status === 'needs_review')
    ? order.manualRecoveryAttempt
    : null;
  const usesKorpayManualRecovery = manualRecoveryAttempt
    ? isKorpayManualRecoveryState(manualRecoveryAttempt.state)
    : false;
  const staffCancellation = adminStaffCancellationAvailability(order);
  /*
   * 이 패널에 실제로 그려지는 취소 처리 버튼. 결제사 확인 오류의 다음 할 일(adminPaymentCancelPanelNext)이 화면에 있는 버튼 이름만
   * 가리키도록, 아래 버튼을 그리는 조건과 같은 값에서 이름을 정한다.
   */
  const showsRecheck = Boolean(cancellationRequest)
    && (cancellationRequest?.status === 'processing' || cancellationRequest?.status === 'needs_review')
    && !usesKorpayManualRecovery;
  const showsClaimsLink = Boolean(cancellationRequest)
    && !isLegacyDecidableCancellation(cancellationRequest)
    && isOpenOrderClaimStage(cancellationRequest!.stage);
  const recheckLabel = showsRecheck
    ? cancellationRecheckLabel(cancellationRequest!, manualRecoveryAttempt?.state === 'prepared')
    : manualRecoveryAttempt?.manualRecoveryAvailable ? KORPAY_RECOVERY_BUTTON_LABEL : null;
  const claimsLinkLabel = showsClaimsLink ? CLAIMS_LINK_LABEL : null;

  return (
    <article aria-labelledby="admin-order-detail-title" className="flex min-w-0 flex-col gap-4 border-t p-4 sm:p-5" data-order-detail="">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 flex-col items-start gap-1.5">
          {order.status === 'done' ? (
            /* 거래확정의 뜻은 키보드 포커스에도 보이는 설명(data-admin-tooltip)으로 남긴다. */
            <span className="inline-flex rounded-4xl outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
              title={ADMIN_VOCABULARY.settledHint}
              data-admin-tooltip={ADMIN_VOCABULARY.settledHint}
              aria-label={`${statusLabel}: ${ADMIN_VOCABULARY.settledHint}`}
              tabIndex={0}><OrderStatusBadge label={statusLabel} status={order.status} /></span>
          ) : <OrderStatusBadge label={statusLabel} status={order.status} />}
          <h2 className="text-lg font-semibold tracking-tight text-foreground" id="admin-order-detail-title">주문 {orderReferenceLabel(order.id, order.orderNumber)}</h2>
          <Link
            className={LINK_BUTTON}
            data-slot="button"
            href={adminOrderDetailHref(order.id, filters)}
            rel="noopener noreferrer"
            target="_blank"
          >
            상세 열기 (새 탭)
          </Link>
          {/* 배송지 수정·부분 취소·메모는 이 패널이 아니라 주문 상세에서 한다(주문 처리 위치는 합치지 않는다). */}
          {canManage ? <span className="text-xs text-muted-foreground">배송지 수정·부분 취소·메모는 주문 상세에서 합니다.</span> : null}
        </div>
        <strong className="text-lg font-semibold tabular-nums">{formatKrwExact(order.total)}</strong>
      </header>

      <OrderFulfillmentHoldNotice canManage={canManage} holds={order.fulfillmentHolds ?? []} orderId={order.id} orderNumber={order.orderNumber} />

      <dl className={FACTS_CLASS}>
        <div className={FACT_CLASS}><dt className={FACT_TERM}>구매자</dt><dd className={FACT_VALUE}>{order.buyerName}</dd></div>
        <div className={FACT_CLASS}><dt className={FACT_TERM}>이메일</dt><dd className={FACT_VALUE}>{order.buyerEmail ?? '미등록'}</dd></div>
        <div className={FACT_CLASS}><dt className={FACT_TERM}>주문일시</dt><dd className={FACT_VALUE}>{formatOrderDateTime(order.createdAt)}</dd></div>
        <div className={FACT_CLASS}><dt className={FACT_TERM}>최근 변경</dt><dd className={FACT_VALUE}>{formatOrderDateTime(order.updatedAt)}</dd></div>
      </dl>

      <section className={DETAIL_SECTION} aria-labelledby="admin-order-items-title">
        <h3 className={DETAIL_HEADING} id="admin-order-items-title">주문 품목</h3>
        <div className="flex flex-col gap-2">
          {order.items.map((item) => (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border px-3 py-2.5" key={item.id}>
              <div className="flex min-w-0 flex-1 flex-col gap-0.5"><strong className="font-medium wrap-anywhere">{item.name}</strong><GoodsCustomInputsSummary selection={item.customInputs} /></div>
              <span className="text-muted-foreground tabular-nums">{item.qty.toLocaleString('ko-KR')}개</span>
              <strong className="font-semibold tabular-nums">{formatKrwExact(item.unitPrice * item.qty)}</strong>
            </div>
          ))}
        </div>
      </section>

      {order.address && (
        <section className={DETAIL_SECTION} aria-labelledby="admin-order-address-title">
          <h3 className={DETAIL_HEADING} id="admin-order-address-title">배송지</h3>
          {order.addressNeedsReview && <AdminNotice role="status" tone="warning">이 주문의 주소는 옛 형식으로 저장돼 있어 저장된 그대로 보입니다. 발송 전에 우편번호와 연락처가 맞는지 확인해주세요.</AdminNotice>}
          <address className="flex flex-col gap-0.5 not-italic wrap-anywhere">
            <strong className="font-medium">{order.address.recipientName}</strong>
            <span className="text-muted-foreground">{order.address.phone}</span>
            <span className="text-muted-foreground">[{order.address.postalCode}] {order.address.address1}</span>
            {order.address.address2 ? <span className="text-muted-foreground">{order.address.address2}</span> : null}
            {order.address.deliveryNote ? <small className="text-xs text-muted-foreground">배송 메모 · {order.address.deliveryNote}</small> : null}
          </address>
        </section>
      )}

      {canManage ? <section className={DETAIL_SECTION} aria-labelledby="admin-order-payment-title">
        <h3 className={DETAIL_HEADING} id="admin-order-payment-title">결제·환불</h3>
        <div className="flex flex-col gap-2">
          <OrderVirtualAccountFacts canManage={canManage} order={order} />
          <OrderTransferEscrowFacts order={order} />
          {order.payments.map((payment) => (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border px-3 py-2.5" key={payment.id}>
              <span className="flex items-center gap-1.5">결제 <AdminStatusBadge tone={statusTone('payment', payment.status)}>{paymentStatusLabel(payment.status)}</AdminStatusBadge></span>
              <span className="text-xs text-muted-foreground">{formatOrderDateTime(payment.createdAt)}</span>
              <strong className="ml-auto font-semibold tabular-nums">{formatKrwExact(payment.amount)}</strong>
            </div>
          ))}
          {order.refunds.map((refund) => (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border px-3 py-2.5" key={refund.id}>
              <span className="flex items-center gap-1.5">환불 <AdminStatusBadge tone={statusTone('refund', refund.status)}>{refundStatusLabel(refund.status)}</AdminStatusBadge></span>
              <span className="text-xs text-muted-foreground">{formatOrderDateTime(refund.createdAt)}</span>
              <strong className="ml-auto font-semibold tabular-nums">{formatKrwExact(refund.amount)}</strong>
            </div>
          ))}
          {!order.payments.length && !order.refunds.length && !order.virtualAccount && !order.transferEscrow ? <p className="text-muted-foreground">결제 기록이 없습니다.</p> : null}
        </div>
      </section> : null}

      {canManage && cancellationRequest ? (
        <section className="flex flex-col gap-2.5 rounded-lg border border-warning-border bg-muted/40 p-4" aria-labelledby="admin-order-cancellation-title">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex flex-col gap-1">
              {/* 유형과 절차 단계를 그대로 쓴다. status 투영만 보이면 수거 중인
                  반품이 "청약철회 요청 · 요청 접수"로 표시된다(#252). */}
              <span className="text-xs font-medium text-warning">{ORDER_CLAIM_TYPE_LABELS[cancellationRequest.claimType]} 요청</span>
              <h3 className="text-base font-medium text-foreground" id="admin-order-cancellation-title">
                <AdminStatusBadge tone={statusTone('claim', cancellationRequest.stage)}>{adminClaimStageLabel(cancellationRequest.claimType, cancellationRequest.stage)}</AdminStatusBadge>
              </h3>
            </div>
            <time className="text-xs text-muted-foreground" dateTime={cancellationRequest.requestedAt}>
              {formatOrderDateTime(cancellationRequest.requestedAt)}
            </time>
          </div>
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
            <CancellationReasonBadge request={cancellationRequest} />
            <small className="text-xs text-muted-foreground">
              {withdrawalReasonType
                ? (
                  <>
                    {ORDER_WITHDRAWAL_DEADLINE_LABELS[withdrawalReasonType]}
                    {/* 반송은 배송이 시작된 주문에서만 일어난다. 미출고 건에 부담 주체를
                        띄우면 존재하지 않는 사건을 판단 근거로 제시하게 된다. */}
                    {hasShipped
                      ? ` · ${ADMIN_WITHDRAWAL_RETURN_SHIPPING_LABELS[withdrawalReasonType]}`
                      : ''}
                  </>
                )
                : '운영자가 시작한 발송 전 전액 취소 · 구매자 청약철회 기한과 무관'}
            </small>
          </div>
          {cancellationRequest.decisionNote ? (
            <p className="text-muted-foreground wrap-anywhere">처리 메모 · {cancellationRequest.decisionNote}</p>
          ) : null}
          {/* 재시도 결과와 같은 원인을 요청 영역에도 남긴다(QA-10). 결과 문구는 다른 주문을 처리하거나 새로고침하면 사라지지만
              이 안내는 요청이 열려 있는 동안 남는다. 환불이 됐는지 모르는 상태라 다음 할 일을 먼저 말하고, 코드는 문의용으로 작게 둔다. */}
          {cancellationRequest.lastErrorCode
            && (cancellationRequest.status === 'needs_review' || cancellationRequest.status === 'processing') ? (
            <div className="flex flex-col gap-0.5 text-muted-foreground wrap-anywhere" data-order-payment-cancel-error="">
              <p>결제사 확인 오류 · {adminPaymentCancelErrorCopy(cancellationRequest.lastErrorCode).label}</p>
              {/* 코드별 안내는 취소 관리 요청 상세의 [환불 완료 확정]을 가리킨다. 이 패널에 없는 버튼이라, 여기서 누를 수 있는 버튼과 요청 상세로 가는 버튼을 함께 말한다. */}
              <p>{adminPaymentCancelPanelNext(cancellationRequest.lastErrorCode, { recheckLabel, claimsLinkLabel })}</p>
              <small className="text-xs">{ADMIN_SUPPORT_CODE_LABEL}: <code className="rounded bg-muted px-1 font-mono text-foreground">{cancellationRequest.lastErrorCode}</code></small>
            </div>
          ) : null}
          {manualRecoveryAttempt ? (
            <>
              <h4 className="text-sm font-medium text-foreground">코페이 원장 확인 정보</h4>
              <dl className={FACTS_CLASS}>
                <div className={FACT_CLASS}>
                  <dt className={FACT_TERM}>코페이 주문번호</dt>
                  <dd className={`${FACT_VALUE} tabular-nums`}>{manualRecoveryAttempt.providerOrderId}</dd>
                </div>
                <div className={FACT_CLASS}>
                  <dt className={FACT_TERM}>시도 상태</dt>
                  <dd className={FACT_VALUE}>{GOODS_PAYMENT_ATTEMPT_STATE_LABELS[manualRecoveryAttempt.state]}</dd>
                </div>
                <div className={FACT_CLASS}>
                  <dt className={FACT_TERM}>원장 확인 금액</dt>
                  <dd className={`${FACT_VALUE} tabular-nums`}>₩{manualRecoveryAttempt.amount.toLocaleString('ko-KR')} · {manualRecoveryAttempt.currency}</dd>
                </div>
              </dl>
              {usesKorpayManualRecovery && !manualRecoveryAttempt.manualRecoveryAvailable ? (
                <p className="text-muted-foreground">현재 결제 처리 또는 다른 운영 확인이 진행 중입니다.</p>
              ) : null}
            </>
          ) : null}
        </section>
      ) : null}

      {canManage ? <OrderCancellationResult orderId={order.id} state={cancellation.state} /> : null}

      {canManage ? <div className="grid grid-cols-1 items-start gap-3 border-t pt-4 empty:hidden sm:grid-cols-2" data-order-actions="">
        {['shipping', 'delivered', 'done'].includes(order.status) && !openCancellationRequest(order) ? <SellerClaimIntakeButton orderId={order.id} /> : null}
        {/* 출고 보류 주문은 DB가 발주확인을 거절한다 — 버튼 대신 위 출고 보류 안내가 다음 행동을 말한다. */}
        {canAdvanceOrderStatus && order.status === 'paid' && !order.fulfillmentHolds?.length ? (
          <OrderConfirmAction order={order} />
        ) : null}
        {canAdvanceOrderStatus && hasParcelShipment && order.status === 'confirmed' ? <Link className={`${LINK_BUTTON} justify-self-start`} data-slot="button" href={`/admin/sales/dispatch?tab=ready&query=${encodeURIComponent(order.orderNumber ?? order.id)}`}>배송 건별 운송장 등록</Link> : null}
        {canAdvanceOrderStatus && hasParcelShipment && order.status === 'shipping' ? <Link className={`${LINK_BUTTON} justify-self-start`} data-slot="button" href={`/admin/sales/shipping?tab=transit&query=${encodeURIComponent(order.orderNumber ?? order.id)}`}>배송 건별 배송완료 처리</Link> : null}
        {/* delivered→done은 자동 거래확정 잡이 맡는다. 운영자 버튼을 두면
            청약철회 창을 사람 손으로 조기 종료시킬 수 있다. */}
        {hasShipped ? order.shipments.filter(shipment=>isParcelShipment(shipment)&&(shipment.status==='shipping'||shipment.status==='delivered')).map(shipment=>{
          const reference = commerceReferenceLabel(shipment.id, shipment.shipmentNumber);
          return (
          <section className="flex min-w-0 flex-col gap-2 rounded-lg border p-3" key={shipment.id} aria-label={`${shipment.originName} 운송장 수정`}>
            <h4 className="text-sm font-medium text-foreground">{shipment.originName} · {reference}</h4>
            {/* 먼저 펼쳐서 입력하게 한다 — 저장 버튼만 누르면 값을 바꾸지 않고 수정 확인창이 뜨던 실행 버튼을 펼침으로 바꾼다(다른 인라인 버튼과 같은 패턴).
                '다른 주문이 쓰는 번호'로 거절되면 맞바꾸기·중복 확인 후 등록이 이 아래에 열린다. */}
            <details className="group rounded-lg border px-3 py-2" data-tracking-edit="">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-sm font-medium [&::-webkit-details-marker]:hidden">운송장 수정<ChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" /></summary>
              <div className="mt-2"><UpdateTrackingForm carriers={carriers} orderId={order.id} reference={reference} shipment={shipment} /></div>
            </details>
            {/* 여러 상자로 나눠 보낸 배송 건의 추가 운송장(QNA-019). 대표 운송장 정정은 위 양식, 다른 상자 번호는 여기서 더하고 지운다. */}
            {shipment.trackingNumber ? <details className="group rounded-lg border px-3 py-2" open={Boolean(shipment.extraTrackings?.length)}>
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-sm font-medium [&::-webkit-details-marker]:hidden">추가 운송장{shipment.extraTrackings?.length ? ` ${shipment.extraTrackings.length}개` : ''}<ChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" /></summary>
              <div className="mt-2"><ShipmentExtraTrackingsPanel shipmentId={shipment.id} reference={reference} carriers={carriers}
                defaultCarrier={shipment.carrier} extras={shipment.extraTrackings ?? []} /></div>
            </details> : null}
          </section>
          );
        }) : null}
        {order.shipments.filter(shipment=>!isParcelShipment(shipment)).map(shipment=>(
          <section className="flex min-w-0 flex-col items-start gap-2 rounded-lg border p-3" key={shipment.id} aria-label={`${shipment.originName} 인계·수령 확인`}>
            <h4 className="text-sm font-medium text-foreground">{shipment.originName} · {commerceReferenceLabel(shipment.id, shipment.shipmentNumber)}</h4>
            <p className="text-muted-foreground">{shipment.delivery ? adminDeliveryStatusLabel(shipment.delivery.method,shipment.status) : '배송 방식 확인 필요'}</p>
            <Link className={LINK_BUTTON} data-slot="button" href={adminOrderDetailHref(order.id,filters)} target="_blank" rel="noopener noreferrer">
              {shipment.delivery ? DELIVERY_METHOD_LABELS[shipment.delivery.method] : '배송 방식'} 인계·수령 확인
            </Link>
          </section>
        ))}
        {/* 주문 콘솔이 소유하는 것은 "접수 단계의 취소"뿐이다. 반품·교환과 검토중·
            수거중·입고완료·보류는 절차가 다르고, 여기서 승인하면 입고 확인을
            건너뛴 채 전액 환불과 재고 복원이 끝난다. DB도 같은 경계를 지키지만
            (claim_requires_claim_console), 버튼을 그려 두고 실패 문구로 알리는
            것은 안내가 아니다. */}
        {cancellationRequest && isLegacyDecidableCancellation(cancellationRequest) ? (
          <>
            <ApproveCancellationForm
              cancellation={cancellation}
              order={order}
              requestId={cancellationRequest.id}
            />
            <RejectCancellationForm cancellation={cancellation} order={order} requestId={cancellationRequest.id} />
          </>
        ) : null}
        {cancellationRequest && showsClaimsLink ? (
          <Link
            className={`${LINK_BUTTON} justify-self-start`}
            data-slot="button"
            href={`/admin/sales/claims/${ORDER_CLAIM_TYPE_SLUGS[cancellationRequest.claimType]}/${cancellationRequest.id}`}
          >
            {CLAIMS_LINK_LABEL}
          </Link>
        ) : null}
        {cancellationRequest && showsRecheck ? (
          <ReconcileCancellationForm
            cancellation={cancellation}
            order={order}
            preparedKorpay={manualRecoveryAttempt?.state === 'prepared'
              ? {
                  amount: manualRecoveryAttempt.amount,
                  currency: manualRecoveryAttempt.currency,
                  providerOrderId: manualRecoveryAttempt.providerOrderId,
                }
              : undefined}
            request={cancellationRequest}
          />
        ) : null}
        {staffCancellation.available ? (
          <StaffCancellationForm
            cancellation={cancellation}
            detailHref={adminOrderDetailHref(order.id, filters)}
            order={order}
            requiresWarehouseStop={staffCancellation.requiresWarehouseStop}
          />
        ) : null}
        {/* 일부 발송 주문(원장 #15): 전액 취소 버튼이 없는 이유와 발송 전 몫·발송된 몫의 처리 경로를 알린다. */}
        {!staffCancellation.available && orderHasUnsentShipmentAfterDispatch(order) ? (
          <AdminNotice className="sm:col-span-2" role="status" tone="info">{STAFF_CANCELLATION_PARTIALLY_DISPATCHED_GUIDE}</AdminNotice>
        ) : null}
        {manualRecoveryAttempt?.manualRecoveryAvailable ? (
          <ManualKorpayCancellationForm
            amount={manualRecoveryAttempt.amount}
            attemptId={manualRecoveryAttempt.attemptId}
            cancellation={cancellation}
            currency={manualRecoveryAttempt.currency}
            orderId={order.id}
            providerOrderId={manualRecoveryAttempt.providerOrderId}
            requestId={manualRecoveryAttempt.requestId}
          />
        ) : null}
      </div> : null}
    </article>
  );
}

/** 상품 칸은 대표 상품(두 줄까지) + 외 N건이다 — 품목 수에 따라 줄 높이가 들쭉날쭉하면 목록을 훑을 수 없다. 전체 품목은 title과 화면 낭독기로 읽는다. */
function OrderItemsCell({ items }: { items: AdminOrderRecord['items'] }) {
  const [first, ...others] = items;
  if (!first) return <span className="text-muted-foreground">-</span>;
  const line = (item: AdminOrderRecord['items'][number]) => `${item.name}${item.variantName ? ` · ${item.variantName}` : ''}`;
  return <div className="flex min-w-36 items-baseline gap-1.5" title={items.map(line).join('\n')}>
    <span className="line-clamp-2 min-w-0 flex-1">{line(first)}</span>
    {others.length ? <span aria-hidden="true" className="shrink-0 text-xs whitespace-nowrap text-muted-foreground">외 {others.length}건</span> : null}
    <ul className="sr-only">
      {others.map((item) => <li key={item.id}>{line(item)}</li>)}
      {items.map((item) => <li key={`inputs-${item.id}`}><GoodsCustomInputsSummary selection={item.customInputs} /></li>)}
    </ul>
  </div>;
}

export function OrdersSection({ data, canManage = true }: { data: AdminOrderConsoleData; canManage?: boolean }) {
  const [selection, setSelection] = useState<string[]>([]);
  const [bulkState, bulkAction, bulkPending] = useActionState(bulkConfirmAdminOrdersAction, EMPTY_ACTION_STATE);
  /* 처리 패널은 목록에서 주문을 골랐을 때만 그린다. 고르지 않았는데 맨 위 주문의 처리 버튼이 떠 있으면 다른 주문을 처리하기 쉽다. */
  const selected = data.filters.orderId
    ? data.items.find((order) => order.id === data.filters.orderId) ?? null
    : null;
  const panelOpenLabel = canManage ? '처리' : '상세';
  /* 목록 줄에서 지금 위 패널이 가리키는 주문을 알아보게 하는 표시. */
  const selectedRowMark = canManage ? '위 패널에서 처리 중' : '위 패널에서 보는 중';
  const currentHref = adminOrdersHref(data.filters);
  /* 출고 보류 주문은 DB가 발주확인을 거절한다 — 일괄 선택에서도 뺀다(남은 건이 곧 실패한 건이라는 결과 문구와 섞이지 않게). */
  const eligible = new Set(data.items.filter((order) => canManage && order.status === 'paid' && !openCancellationRequest(order) && !order.fulfillmentHolds?.length).map((order) => order.id));
  const selectedIds = selection.filter((id) => eligible.has(id));
  /* 1440 화면(표 폭 1,100px)에 진행 중인 요청까지 잘리지 않고 들어오게 나눈다. 진행 중인 요청 칸은 '취소 결제확인필요'가 한 줄에 들어가는 폭이고, 상품 칸이 남는 자리를 받는다. 수령인명은 조회항목 설정에서 켠다. */
  const columns: ConsoleGridColumn[] = [
    {key:'reference',label:'주문번호',width:'164px'}, {key:'status',label:'주문상태',width:'98px'},
    {key:'items',label:'상품명 / 옵션'},
    {key:'total',label:'결제금액',width:'92px',align:'end'}, {key:'qty',label:'수량',width:'50px',align:'end'},
    {key:'ordered',label:'주문일시',width:'144px'}, {key:'buyer',label:'구매자',width:'104px'},
    {key:'detail',label:canManage?'주문 처리':'주문 상세',width:'84px'},
    {key:'claim',label:'취소·반품·교환',width:'146px'},
    {key:'recipient',label:'수령인',width:'80px',defaultVisible:false},
  ];
  const rows = data.items.map((order) => {
    const request = canManage ? openCancellationRequest(order) : null;
    return {id:order.id,selectable:eligible.has(order.id),selectLabel:`주문 ${orderReferenceLabel(order.id, order.orderNumber)} 선택`,cells:[
      /* S36-075: 주문번호는 같은 목록 위 상세 팝업을 연다(닫으면 목록·선택·스크롤 그대로). 새 탭 열기는 옆 보조 링크다. */
      <span key="reference" className="flex flex-col items-start gap-1"><span className="inline-flex items-center gap-1"><OrderPreviewLink href={adminOrderPreviewHref(currentHref,order.id)}
        label={`주문 ${orderReferenceLabel(order.id, order.orderNumber)} 상세 팝업 열기`}>{orderReferenceLabel(order.id, order.orderNumber)}</OrderPreviewLink>
        <OrderPreviewNewTabLink href={adminOrderDetailHref(order.id,data.filters)} label={`주문 ${orderReferenceLabel(order.id, order.orderNumber)} 상세 열기 (새 탭)`}/></span>
        {/* 위 처리 패널이 열고 있는 줄. 줄 전체를 칠할 수 없어(공용 표) 번호 아래에 표시를 단다. */}
        {order.id === selected?.id ? <AdminStatusBadge tone="info" data-order-selected="">{selectedRowMark}</AdminStatusBadge> : null}</span>,
      order.fulfillmentHolds?.length
        ? <span key="status" className="flex flex-col items-start gap-1"><OrderStatusBadge status={order.status} title={order.status==='done'?ADMIN_VOCABULARY.settledHint:undefined} /><OrderFulfillmentHoldBadges holds={order.fulfillmentHolds} /></span>
        : <OrderStatusBadge key="status" status={order.status} title={order.status==='done'?ADMIN_VOCABULARY.settledHint:undefined} />,
      <OrderItemsCell items={order.items} key="items" />,
      formatKrwExact(order.total), order.items.reduce((qty,item)=>qty+item.qty,0),
      <time key="created" className="tabular-nums whitespace-nowrap" dateTime={order.createdAt}>{formatOrderDateTime(order.createdAt)}</time>,
      <span key="buyer" className="block max-w-20 truncate" title={order.buyerName}>{order.buyerName}</span>,
      <Link key="detail" className="font-medium underline-offset-4 hover:underline" tabIndex={-1} aria-current={order.id === selected?.id ? 'true' : undefined} aria-label={`${panelOpenLabel} 주문 ${orderReferenceLabel(order.id, order.orderNumber)}${request?` · ${cancellationReasonAccessibleName(request)}`:''}`} href={`${adminOrdersHref(data.filters,{orderId:order.id})}#sales-order-detail`}>{panelOpenLabel}</Link>,
      request?<div key="claim" className="flex flex-col items-start gap-1"><Link className="inline-flex flex-wrap items-center gap-1 underline-offset-4 hover:underline" href={`/admin/sales/claims/${ORDER_CLAIM_TYPE_SLUGS[request.claimType]}/${request.id}`}>{ORDER_CLAIM_TYPE_LABELS[request.claimType]} <AdminStatusBadge tone={statusTone('claim', request.stage)}>{adminClaimStageLabel(request.claimType, request.stage)}</AdminStatusBadge></Link><CancellationReasonBadge row request={request}/></div>:'-',
      <span key="recipient">{order.address?.recipientName??'-'}</span>,
    ]};
  });
  const [cancellationState, cancellationAction, cancellationPending] = useActionState(
    runOrderCancellationAction,
    EMPTY_CANCELLATION_STATE,
  );
  const [submittedCancellation, setSubmittedCancellation] = useState<OrderCancellationConsole['submitted']>(null);
  const [cancellationClientErrors, setCancellationClientErrors] = useState<OrderCancellationConsole['clientErrors']>(null);
  const [readingCancellation, setReadingCancellation] = useState<OrderCancellationConsole['reading']>(null);
  /* 금액을 읽고 확인창이 떠 있는 동안의 거듭 누름을 막는다(읽기가 두 번 나가지 않게). */
  const cancellationBusy = useRef(false);
  const cancellation: OrderCancellationConsole = {
    state: cancellationState,
    action: ignoreUnconfirmedCancellationSubmit,
    pending: cancellationPending,
    submitted: submittedCancellation,
    clientErrors: cancellationClientErrors,
    reading: readingCancellation,
    submit: async (event, confirmation, intent, orderId, validate) => {
      /* 양식 action으로 보내지 않는다 — 끝나면 입력이 초기화된다(planOrderCancellationSubmit). */
      event.preventDefault();
      if (cancellationBusy.current) return;
      const formData = new FormData(event.currentTarget);
      /* 확인창은 전환(startTransition) 밖에서 먼저 받는다. 금액을 읽어 만드는 확인창은 읽는 동안만 버튼에 '금액 확인 중'을 보인다. */
      const resolved: OrderCancellationConfirmation = typeof confirmation === 'function'
        ? async () => {
            setReadingCancellation({ intent, orderId });
            try { return await confirmation(); } finally { setReadingCancellation(null); }
          }
        : confirmation;
      cancellationBusy.current = true;
      let plan: OrderCancellationSubmitPlan;
      try {
        plan = await planOrderCancellationSubmit(formData, resolved, adminConfirm, validate);
      } catch {
        /* 확인창을 띄우지 못했다 — 보내지 않는다. */
        plan = { kind: 'dismissed' };
      } finally {
        cancellationBusy.current = false;
      }
      if (plan.kind === 'invalid') {
        setCancellationClientErrors({ intent, orderId, errors: plan.errors });
        return;
      }
      if (plan.kind === 'dismissed') return;
      setCancellationClientErrors(null);
      // 처리 뒤 목록에서 빠질 수 있는 주문의 결과 배너를 16자리 주문번호로 적도록 함께 보낸다(표시 전용).
      const orderNumber = data.items.find((order) => order.id === orderId)?.orderNumber;
      if (orderNumber) formData.set('cancellationOrderNumber', orderNumber);
      setSubmittedCancellation({ intent, orderId });
      startTransition(() => cancellationAction(formData));
    },
  };
  /* 상태 필터로 보던 목록에서는 방금 취소한 주문이 빠진다. 그 결과는 목록 위에 남긴다. */
  const resultOrderId = hasCancellationResult(cancellationState) ? cancellationState.orderId ?? null : null;
  const resultOutsideList = resultOrderId && !data.items.some((order) => order.id === resultOrderId)
    ? resultOrderId
    : null;

  return (
    <section className="flex min-w-0 flex-col gap-4 text-sm" data-admin-orders="">
      {/* 조회 단위와 메뉴설명을 한 줄에 두어 표가 첫 화면에 더 들어오게 한다. */}
      <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
        <OrderViewTabs filters={data.filters} view="orders" />
        <div className="min-w-0 flex-1 basis-80">
          <SalesGuide title="주문 검색과 주문별 결제·배송·요청 내역을 확인할 수 있습니다.">
            <p>{canManage ? '신규주문은 체크해서 한꺼번에 발주확인합니다. 한 주문을 처리하려면 그 줄의 [처리]를 누릅니다.' : '주문번호를 누르면 주문과 배송 정보를 조회할 수 있습니다.'}</p>
          </SalesGuide>
        </div>
      </div>
      <SalesStatusSummary hideLabel label="주문 처리 단계" items={STATUS_OPTIONS.map(option=>({label:option.label,active:data.filters.status===option.value,tone:option.value==='paid'?'warning' as const:undefined,icon:STATUS_CARD_ICONS[option.value],
        count:option.value==='all'?(data.counts?Object.values(data.counts).reduce((sum,value)=>sum+value,0):undefined):data.counts?.[option.value],
        href:adminOrdersHref(data.filters,{status:option.value,page:1,orderId:null})}))}/>
      <OrderFilters filters={data.filters} />
      <OrderFulfillmentHoldList hrefFor={orderId => adminOrderPreviewHref(currentHref, orderId)} list={data.fulfillmentHoldList} />
      {canManage && resultOutsideList ? (
        <section aria-label="취소 처리 결과">
          <AdminNotice title={`주문 ${orderReferenceLabel(resultOutsideList, cancellationState.orderNumber)} 취소 처리 결과 · 지금 검색 조건의 목록에는 없는 주문입니다.`} tone={cancellationResultTone(cancellationState)}>
            <div className="flex flex-col items-start gap-2">
              <CancellationResultBody state={cancellationState} />
              <Link className={LINK_BUTTON} data-slot="button" href={adminOrderPanelHref(resultOutsideList, cancellationState.orderNumber)}>이 주문 열기</Link>
            </div>
          </AdminNotice>
        </section>
      ) : null}
      {/* 주문 처리는 목록 위에 연다(ADM-016 #30) — 주문을 누르면 표 아래 패널로 점프하지 않고 그 자리에서 이어 본다. 클레임 목록과 같다. */}
      {selected ? <details id="sales-order-detail" className="group scroll-mt-4 rounded-xl border bg-card text-card-foreground" open key={selected.id}>
        {/* 닫아도 어느 주문의 패널인지 보이게 번호·구매자·금액을 머리에 둔다. */}
        <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-3 font-medium [&::-webkit-details-marker]:hidden"><span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5"><span>주문 {orderReferenceLabel(selected.id, selected.orderNumber)} {panelOpenLabel}</span><span className="text-sm font-normal text-muted-foreground" data-order-panel-identity="">{selected.buyerName} · <span className="tabular-nums">{formatKrwExact(selected.total)}</span></span></span><ChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" /></summary>
        <OrderDetail cancellation={cancellation} carriers={data.carriers} filters={data.filters} order={selected} canManage={canManage} />
      </details> : data.filters.orderId ? (
        <AdminNotice role="status" tone="warning">
          <div className="flex flex-col items-start gap-2">
            <p>선택한 주문은 현재 목록에 없습니다.</p>
            <Link
              className={LINK_BUTTON}
              data-slot="button"
              href={adminOrderDetailHref(data.filters.orderId, data.filters)}
              rel="noopener noreferrer"
              target="_blank"
            >
              지정한 주문 상세 열기 (새 탭)
            </Link>
          </div>
        </AdminNotice>
      ) : null}
      <div className="flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-4 text-card-foreground" data-sales-results="">
        <SalesResultsHeader currentHref={currentHref} total={data.total} pageSize={data.pageSize} sort={data.filters.sort??'newest'}>
          <AdminListExportButton href={adminListExportHref('orders', currentHref)} total={data.total} />
        </SalesResultsHeader>
        <form action={bulkAction} className="flex min-w-0 flex-col gap-2" onSubmit={(event)=>confirmAction(event,adminBulkOrderConfirmRequest(selectedIds.length))}>
          {selectedIds.map(id=><input key={id} type="hidden" name="orderIds" value={id}/>)}
          <ConsoleGrid caption="주문 목록" preferencesKey="sales-orders" columns={columns} rows={rows} selectable={eligible.size>0}
            selectedIds={selectedIds} onSelectionChange={setSelection} emptyLabel="조건에 맞는 주문이 없습니다.">
            {canManage ? <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/40 px-3 py-2 print:hidden" data-sales-workbar="">
              <span className="text-muted-foreground tabular-nums">{selectedIds.length}건 선택</span>
              <Button disabled={bulkPending||selectedIds.length===0} size="sm" title={selectedIds.length===0?'왼쪽 체크칸에서 신규주문을 고르면 누를 수 있습니다.':undefined} type="submit">{bulkPending?'처리 중…':'선택 주문 발주확인'}</Button>
              <span className="text-xs text-muted-foreground">체크칸은 진행 중인 취소·반품·교환 요청과 출고 보류가 없는 신규주문에만 있습니다.</span>
              <ActionFeedback state={bulkState}/>
              <span className="ml-auto flex items-center gap-2"><Link className={LINK_BUTTON} data-slot="button" href="/admin/sales/dispatch">발송관리</Link><Link className={LINK_BUTTON} data-slot="button" href="/admin/sales/shipping">배송현황</Link></span>
            </div> : null}
          </ConsoleGrid>
        </form>
        <ConsolePagination label="주문 목록 페이지" page={data.filters.page} pageSize={data.pageSize} total={data.total}
          hrefForPage={page=>adminOrdersHref(data.filters,{page,orderId:null})}/>
      </div>
    </section>
  );
}
