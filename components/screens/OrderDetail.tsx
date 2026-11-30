import { OrderDownloads } from '@/components/orders/OrderDownloads';
import type { OrderDownloads as OrderDownloadsDocument } from '@/lib/order-downloads';
import { OrderProductionStatus } from '@/components/orders/OrderProductionStatus';
import type { OrderProduction } from '@/lib/order-production';
import { REVIEW_KIND_LABELS, targetReviewDaysRemaining } from '@/lib/review-types';

import { GoodsCustomInputsSummary } from '@/components/shop/GoodsCustomInputs';
import { ShipmentDetails } from '@/components/shop/ShipmentDetails';
import { trackingArrivingToday } from '@/lib/fulfillment/tracking/timeline';
import Link from 'next/link';
import { ClaimWithdrawal } from '@/components/orders/ClaimWithdrawal';
import { ClaimRefundAccount } from '@/components/orders/ClaimRefundAccount';
import { ClaimContactHistory } from '@/components/claim-contact/ClaimContactHistory';
import { ClaimCollectionPlan } from '@/components/orders/ClaimCollectionPlan';
import { OrderClaimFees } from '@/components/orders/ClaimFeePanel';
import { OrderCancellation } from '@/components/orders/OrderCancellation';
import { OrderRetryActions } from '@/components/orders/OrderRetryActions';
import { OrderReshipmentHistory } from '@/components/orders/OrderReshipmentHistory';
import { OrderClaimRequest } from '@/components/orders/OrderClaimRequest';
import { OrderRefundDeduction } from '@/components/orders/OrderRefundDeduction';
import { OrderPartialCancellations } from '@/components/orders/OrderPartialCancellations';
import { partialCanceledQtyByItem, partialCancellationRefundTotal, type OrderPartialCancellationRecord } from '@/lib/orders/partial-cancellation';
import { DISABLED_PARTIAL_RETURN, type MyOrderClaimItem, type OrderPartialReturnContext } from '@/lib/orders/partial-return';
import type { MyOrderRefundDeduction, ReturnFeeDeductionPolicy } from '@/lib/claims/return-fee-deduction';
import { PurchaseConfirmationPanel } from '@/components/orders/PurchaseConfirmationPanel';
import {
  OrderActionBar,
  ORDER_CLAIM_REQUEST_ANCHOR,
  ORDER_PURCHASE_CONFIRMATION_ANCHOR,
  ORDER_REVIEW_ANCHOR,
  ORDER_SHIPMENTS_ANCHOR,
  reviewTargetBlockedReason,
} from '@/components/orders/OrderActionBar';
import { OrderLineItem } from '@/components/orders/OrderLineItem';
import { buildOrderLines, type OrderLineView } from '@/lib/orders/order-lines';
import {
  ORDER_RECEIPT_SECTION_ID,
  orderReceiptAvailable,
  orderReceiptHref,
  orderStatementAvailable,
  orderStatementHref,
} from '@/lib/orders/receipt';
import { orderPaymentMethodLabel, type OrderPaymentDisplay } from '@/lib/orders/payment-display';
import type { OrdererInfo } from '@/lib/orders/orderer.server';
import '@/app/styles/wc-order-detail-info.css';
import { newInquiryHref } from '@/lib/inquiries';
import type { MyReviewTarget } from '@/lib/reviews.server';
import {
  editReviewHref,
  newReviewHref,
} from '@/lib/reviews';
import { Icon } from '@/components/ui/Icon';
import { MypageShell } from '@/components/wc/MypageShell';
import type { CheckoutPaymentReading, OrderRetrySource } from '@/lib/checkout';
import { orderDetailCardPaymentNotice } from '@/lib/checkout-status-copy';
import { krw } from '@/lib/format';
import { tossBankLabel } from '@/lib/payments/toss-bank-codes';
import { VIRTUAL_ACCOUNT_COPY, type OrderVirtualAccount } from '@/lib/payments/virtual-account';
import { shippingFeeLabel } from '@/lib/shipping';
import { customerShipmentGroupLabels } from '@/lib/fulfillment';
import { GoodsTransactionSummary } from '@/components/checkout/GoodsTransactionSummary';
import { transactionReceiptNames } from '@/lib/checkout-transaction';
import {
  customerOrderStatusMeta,
  customerOrderStepLabel,
  formatOrderDate,
  formatOrderDateTime,
  ORDER_WITHDRAWAL_DEADLINE_LABELS,
  ORDER_WITHDRAWAL_REASON_LABELS,
  orderClaimProgressLabel,
  orderDetailHeaderPresentation,
  orderReferenceLabel,
  orderStatusMeta,
  paymentStatusLabel,
  type OrderDetail as OrderDetailData,
  type OrderDetailStatus,
} from '@/lib/orders';
import { isOpenOrderClaimStage } from '@/lib/orders/claims';
import { ORDER_CLAIM_TYPE_LABELS } from '@/lib/orders/claims';
import { NO_RETURN_PICKUP, type OrderReturnPickup } from '@/lib/orders/return-pickup';
import type { ClaimTypeHistory } from '@/lib/orders/claim-type-conversion';
import type { ClaimReasonHistory } from '@/lib/orders/claim-reason-change';
import {
  orderWithdrawalDaysRemaining,
  orderWithdrawalDeadline,
} from '@/lib/orders/withdrawal';

/*
 * 구매자가 보는 사다리(#250). pending은 결제가 끝나지 않은 선점이고 canceled는
 * 사다리를 벗어난 종결이라 두 상태에서는 진행 표시를 그리지 않는다 — 지나갈 일이
 * 없는 단계를 "남은 단계"로 보여주면 기다리면 도착한다는 잘못된 약속이 된다.
 */
const ORDER_LADDER_STEPS = ['paid', 'confirmed', 'shipping', 'delivered', 'done'] as const;

function OrderLadder({ status, digitalOnly = false }: { status: OrderDetailStatus; digitalOnly?: boolean }) {
  const steps = digitalOnly ? ['paid', 'delivered', 'done'] as const : ORDER_LADDER_STEPS;
  const currentStatus = digitalOnly && (status === 'confirmed' || status === 'shipping') ? 'paid' : status;
  const currentIndex = (steps as readonly string[]).indexOf(currentStatus);
  if (currentIndex < 0) return null;

  return (
    <ol aria-label="주문 진행 단계" className="order-detail-ladder">
      {steps.map((step, index) => (
        <li
          aria-current={index === currentIndex ? 'step' : undefined}
          className="order-detail-ladder-step"
          data-state={index < currentIndex ? 'done' : index === currentIndex ? 'current' : 'upcoming'}
          key={step}
        >
          {customerOrderStepLabel(step, { digital: digitalOnly })}
        </li>
      ))}
    </ol>
  );
}

/*
 * 리뷰 진입점(#254).
 *
 * 배송완료 이상 주문에서만 나타난다 — 자격을 서버가 판정하고 화면은 그 결과를
 * 보여줄 뿐이라, 목록이 비면 블록 자체가 없다. 아직 못 쓰는 상태에서 버튼만 띄우면
 * 눌렀을 때 거절당하는 경로가 생긴다.
 *
 * 작성 기한을 함께 말한다. 배송완료 후 90일은 길어 보이지만, 리뷰를 쓰려고 마음먹은
 * 시점이 지나면 대개 다시 오지 않는다.
 */
function OrderReviewEntry({
  now,
  targets,
}: {
  now: Date;
  targets: MyReviewTarget[];
}) {
  if (!targets.length) return null;

  return (
    <section aria-labelledby="order-review-heading" className="order-detail-inquiry" id={ORDER_REVIEW_ANCHOR}>
      {/* WC 이행 표면은 HM/editorial 토큰(--dim 등)을 참조하지 않는다 — 그 토큰은
          이제 어드민 잔존 파일 소유라, 어드민 정리 때 이 글자색이 조용히 사라진다. */}
      <h3 className="mono" id="order-review-heading" style={{ color: 'var(--wc-ink-tertiary)', fontSize: 11, letterSpacing: '.14em', margin: 0 }}>
        리뷰
      </h3>
      <ul className="col" style={{ gap: 8, listStyle: 'none', margin: 0, padding: 0, width: '100%' }}>
        {targets.map((target) => {
          const daysLeft = targetReviewDaysRemaining(target, now);

          return (
            <li className="between" key={`${target.orderId}:${target.goodId}:${target.kind ?? 'ordinary'}`} style={{ alignItems: 'center', flexWrap: 'wrap', gap: '6px 10px' }}>
              {/* 좁은 화면에서 이름이 한 글자씩 쪼개지지 않게, 이름은 한 줄을 먼저 차지하고 버튼은 아래로 내려간다(QA2b minor 3). */}
              <span style={{ flex: '1 1 200px', fontSize: 13.5, minWidth: 0, overflowWrap: 'anywhere' }}>{target.goodName} · {REVIEW_KIND_LABELS[target.kind ?? 'ordinary']}</span>
              {target.review ? (
                <Link className="btn btn-sm btn-ghost" href={editReviewHref(target.review.id)}>
                  내 리뷰 보기
                </Link>
              ) : target.writable ? (
                <Link className="btn btn-sm" href={newReviewHref(target.orderId, target.goodId, target.kind)}>
                  리뷰 쓰기{daysLeft ? ` (${daysLeft}일 남음)` : ''}
                </Link>
              ) : (
                <span className="faint" style={{ fontSize: 12.5 }}>
                  {/* 막대의 리뷰작성 안내와 같은 말이다(reviewTargetBlockedReason). */}
                  {reviewTargetBlockedReason(target, now)}
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/*
 * 단순 변심 반품·교환 기한 안내(법정 청약철회 기한).
 *
 * 화면 문구는 고객이 실제로 누르는 절차 이름으로 말한다(10/14 회의 S19) — 실물은 반품·교환,
 * 디지털 전용 주문은 교환을 받지 않으므로 취소·환불 검토 요청이다. 법정 용어와 전체 고지는
 * 취소 패널의 접힌 법정 안내(LEGAL_WITHDRAWAL_NOTICE)에 그대로 있다.
 *
 * 기산점은 delivered_at(재화를 공급받은 날)이다 — 주문일도, 발송일도 아니다(#189).
 * 판정의 진실원은 DB의 order_withdrawal_deadline_passed이고 이 블록은 같은 규칙의
 * 고지다. 공급 전에는 남은 일수를 지어내지 않고 "아직 시작하지 않았다"만 말한다.
 */
function WithdrawalDeadlineNotice({
  deliveredAt,
  now,
  status,
  digitalOnly = false,
}: {
  deliveredAt: string | null;
  now: Date;
  status: OrderDetailStatus;
  digitalOnly?: boolean;
}) {
  if (status === 'canceled') return null;
  const procedure = digitalOnly ? '취소·환불 검토 요청' : '반품·교환';

  if (!deliveredAt) {
    return (
      <p className="order-detail-withdrawal faint">
        단순 변심 {procedure} 기한({ORDER_WITHDRAWAL_DEADLINE_LABELS.change_of_mind})은
        {' '}{digitalOnly ? '파일 제공이 시작된 날부터 확인합니다.' : '배송이 완료된 날부터 시작됩니다.'}
      </p>
    );
  }

  const deadline = orderWithdrawalDeadline(deliveredAt, 'change_of_mind');
  const daysLeft = orderWithdrawalDaysRemaining(deliveredAt, 'change_of_mind', now);
  if (!deadline || daysLeft === null) return null;

  return (
    <p className="order-detail-withdrawal faint">
      <span>{digitalOnly ? '파일 제공 시작 ' : '배송완료 '}</span>
      <time dateTime={deliveredAt}>{formatOrderDate(deliveredAt)}</time>
      <span> · </span>
      {daysLeft > 0 ? (
        <>
          <span>단순 변심 {procedure} </span>
          <time dateTime={deadline.toISOString()}>{formatOrderDate(deadline.toISOString())}</time>
          <span>까지 (약 {daysLeft}일 남음)</span>
        </>
      ) : (
        <span>
          단순 변심 {procedure} 기한이 지났습니다. {digitalOnly ? '파일 하자·오제공은' : '상품 하자·오배송은'}
          {' '}{ORDER_WITHDRAWAL_DEADLINE_LABELS.defect} 이내에 요청할 수 있습니다.
        </span>
      )}
    </p>
  );
}

type RemainingOrderItem = OrderDetailData['items'][number] & { canceledQty: number; returnedQty: number };

/** 줄 금액을 남은 수량으로 줄인다. 줄 금액은 단가 × 수량이라 나누어떨어지지만, 아니면 틀린 금액을 말하지 않고 비운다. */
function scaleLineAmount(amount: number | null, from: number, to: number): number | null {
  if (amount === null || from < 1 || to < 1) return null;
  const unit = amount / from;
  return Number.isInteger(unit) ? unit * to : null;
}

/** 읽기 모델의 줄(`order.lines`)이 없는 품목은 주문 품목 스냅샷으로 만든다 — 썸네일·IP명은 없고, 영수증이 있으면 정가·복수구매 할인은 반영한다. */
function snapshotOrderLine(item: RemainingOrderItem, receipt: OrderDetailData['transaction']): OrderLineView {
  const [line] = buildOrderLines({
    items: [{
      key: item.id, lineId: item.id, goodId: item.goodId, variantId: item.variantId, name: item.name,
      optionName: item.variantName ?? null, qty: item.qty + item.canceledQty, unitPrice: item.unitPrice,
    }],
    receipt: receipt ?? null,
    goods: new Map(),
    ipTitles: new Map(),
    adultAccess: 'hidden',
    imageUrl: () => null,
  });
  return line;
}

/**
 * 주문 상세 품목 줄. 읽기 모델의 줄을 쓰되, IP명이 없으면 굿즈 유형을 그 자리에 보이고(스펙 2-3), 부분 취소(재고 부족)가 있으면
 * 남은 수량과 그 수량의 금액을 보인다 — 취소된 몫은 줄 아래 `N개 취소됨`으로 따로 적고(`canceledQty`), 전부 취소됐으면
 * `0개`와 가격 없이 그것만 보인다(주문내역 카드와 같은 `OrderLineItem`).
 */
function displayedOrderLine(item: RemainingOrderItem, linesByKey: ReadonlyMap<string, OrderLineView>, receipt: OrderDetailData['transaction']): OrderLineView {
  const base = linesByKey.get(item.id) ?? snapshotOrderLine(item, receipt);
  const line: OrderLineView = { ...base, ipName: base.ipName ?? null };
  if (item.canceledQty === 0) return line;
  return {
    ...line,
    qty: item.qty,
    canceledQty: item.canceledQty,
    ...(item.returnedQty > 0 ? { returnedQty: item.returnedQty } : {}),
    purchaseAmount: scaleLineAmount(base.purchaseAmount, base.qty, item.qty),
    regularAmount: scaleLineAmount(base.regularAmount, base.qty, item.qty),
  };
}

export function OrderDetail({
  viewerId,
  cardPayment = null,
  now,
  order,
  reviewTargets = [],
  production,
  downloads,
  claimTypeHistory = [],
  claimReasonHistory = [],
  retry = null,
  refundDeduction = null,
  returnFeePolicy = null,
  returnPickup = NO_RETURN_PICKUP,
  partialCancellations = [],
  partialReturn = DISABLED_PARTIAL_RETURN,
  claimItems = [],
  orderer = null,
  paymentDisplay = null,
  receiptNotice = false,
  virtualAccount = null,
}: {
  viewerId?: string;
  /** 결제 대기이거나 결제 없이 닫힌 장바구니·바로구매 카드 주문의 다시 결제 진입(QA1 S-D2-15). 아니면 null. */
  retry?: OrderRetrySource | null;
  /**
   * 결제 대기 카드 주문의 결제 국면. 결제 화면과 같은 규칙으로 page가 원장에서 읽어 넘긴다.
   * 없으면(읽지 못함) 결제 상태를 단정하지 않는다.
   */
  cardPayment?: CheckoutPaymentReading | null;
  /** 기한 계산 기준 시각. 테스트 주입용 — 비우면 렌더 시각을 쓴다. */
  now?: Date;
  order: OrderDetailData;
  /** 배송완료 이상 주문의 굿즈별 리뷰 상태(#254). 그 전에는 빈 배열이다. */
  reviewTargets?: MyReviewTarget[];
  production?: OrderProduction | null;
  downloads?: OrderDownloadsDocument | null;
  claimTypeHistory?: ClaimTypeHistory[] | null;
  claimReasonHistory?: ClaimReasonHistory[] | null;
  /** 반품배송비 차감 결정(ADR-0031). 결정이 없으면 null — 아무것도 그리지 않는다. */
  refundDeduction?: MyOrderRefundDeduction | null;
  returnFeePolicy?: ReturnFeeDeductionPolicy | null;
  /** 진행 중 반품·교환이 방문 회수(반품 자동 회수 접수, QNA-032)인지. 꺼져 있으면 false — 지금 반송 안내 그대로다. */
  returnPickup?: OrderReturnPickup;
  /** 적용된 재고 부족 부분 취소(ADR-0032). 없으면 아무것도 그리지 않는다. */
  partialCancellations?: readonly OrderPartialCancellationRecord[];
  /** 부분 반품 문맥(ADR-0047). 꺼져 있으면(기본) 반품 폼은 주문 전체만 받는다. */
  partialReturn?: OrderPartialReturnContext;
  /** 부분 반품 클레임에 고른 굿즈. */
  claimItems?: readonly MyOrderClaimItem[];
  /** 주문자 정보(MD-0037). 주문 시점 스냅샷이 없어 현재 회원 정보다. 없으면(읽지 못함·미전달) 주문자 정보 카드를 그리지 않는다. */
  orderer?: OrdererInfo | null;
  /** 결제수단 표시 근거(`get_my_order_payment_display`). 없으면 대체 라벨('카드·간편결제')로 그린다. */
  paymentDisplay?: OrderPaymentDisplay | null;
  /** `?receipt=unavailable`로 돌아온 경우 — 결제 영수증을 불러오지 못했다는 안내를 결제 정보에 띄운다. */
  receiptNotice?: boolean;
  /** 토스 가상계좌 입금 정보(본인 전용 RPC). 입금 오류 되돌림(state 'reversed')이면 재입금 안내를 띄운다. 가상계좌 결제가 아니면 null. */
  virtualAccount?: OrderVirtualAccount | null;
}) {
  const at = now ?? new Date();
  /* 부분 취소(재고 부족) 뒤에는 주문 품목 수량이 원 수량 그대로다 — 고객에게는 남은 수량을 말하고 취소된 몫을 따로 적는다. */
  const canceledQtyByItem = partialCanceledQtyByItem(partialCancellations);
  /* 부분 반품(ADR-0047)도 같은 원장이다 — 수량 계산은 합쳐서, 표시는 '반품됨'으로 나눈다. */
  const returnedQtyByItem = partialCanceledQtyByItem(partialCancellations.filter(record => record.reasonCode === 'return'));
  const remainingItems: RemainingOrderItem[] = order.items.map(item => ({ ...item, canceledQty: Math.min(item.qty, canceledQtyByItem.get(item.id) ?? 0),
    returnedQty: Math.min(item.qty, returnedQtyByItem.get(item.id) ?? 0) }))
    .map(item => ({ ...item, qty: item.qty - item.canceledQty }));
  const partialRefundTotal = partialCancellationRefundTotal(partialCancellations);
  /* 배분 표는 주문 당시 원장 그대로 두고, 굿즈의 모든 줄이 전부 취소된 경우에만 '취소·환불됨' 표시를 붙인다(QA2b minor 2). */
  const canceledGoodIds = order.transaction ? new Set(order.transaction.lines.map(line => line.goodId).filter(goodId => {
    const lines = order.transaction!.lines.filter(line => line.goodId === goodId);
    return lines.every(line => { const item = remainingItems.find(row => row.id === line.lineId); return item !== undefined && item.qty === 0; });
  })) : undefined;
  const paidAmount = order.transaction?.totals.onlineTotal ?? order.total;
  const hasPhysicalItems = order.items.some(item => order.transaction?.lines.find(line => line.lineId === item.id)?.fulfillment?.mode !== 'digital' && !downloads?.items.some(file => file.itemId === item.id));
  const digitalOnly = order.items.length > 0 && !hasPhysicalItems;
  const linesByKey = new Map((order.lines ?? []).map(line => [line.key, line]));
  const itemLines = remainingItems.map(item => ({ item, line: displayedOrderLine(item, linesByKey, order.transaction) }));
  const paymentMethodLabel = orderPaymentMethodLabel(order.paymentMethod, paymentDisplay);
  /* 입금된 토스 가상계좌 결제(ADR-0049 결정 5 보강) — 환불은 환급 계좌로 송금된다. 표시 힌트이고, 계좌 입력 가능 여부는 DB 문맥이 정한다. */
  const virtualAccountPaid = order.paymentMethod === 'card' && paymentDisplay?.provider === 'toss' && paymentDisplay.method === '가상계좌';
  const receiptAvailable = orderReceiptAvailable({ paymentMethod: order.paymentMethod, payment: order.payment });
  const statementAvailable = orderStatementAvailable(order.status);
  /* 결제를 마치지 않은 주문은 결제수단으로 말한다 — 무통장은 '입금 대기'·'입금을 기다리고 있어요'(QA1 S-D2-12). 진행 중인 취소
     클레임이 있으면 그 단계로 말한다(orderDetailHeaderPresentation). */
  const headerBase = orderDetailHeaderPresentation(order.status, order.cancellationRequest);
  const paymentStatusMeta = customerOrderStatusMeta(order.status, order.paymentMethod, { awaitingVirtualAccount: cardPayment?.awaitingDeposit === true });
  const status = headerBase === orderStatusMeta(order.status)
    ? { ...paymentStatusMeta }
    : { ...headerBase, label: paymentStatusMeta.label };
  if (digitalOnly && !(order.cancellationRequest?.claimType === 'cancel' && isOpenOrderClaimStage(order.cancellationRequest.stage)) && ['paid', 'confirmed', 'shipping', 'delivered', 'done'].includes(order.status)) {
    status.label = customerOrderStepLabel(order.status, { digital: true });
    status.title = order.status === 'done' ? '구매확정된 디지털 주문이에요' : downloads?.items.some(item => item.available) ? '구매한 파일을 받을 수 있어요' : '파일 제공 상태를 확인해주세요';
    status.body = '구매한 파일과 현재 제공 상태를 아래에서 확인할 수 있습니다. 파일에 문제가 있으면 이 주문의 문의 또는 취소 검토 요청을 이용해주세요.';
  }
  /* 택배사 기록이 최근 18시간 안에 '배송 출발'에 닿았으면(배송 중인 택배 배송 건 모두) 머리말이 오늘 도착을 말한다. 클레임이 진행 중이면 그 안내가 앞선다. */
  const trackedShipping = order.shipments.filter(shipment => shipment.status === 'shipping' && shipment.tracking);
  if (order.status === 'shipping' && headerBase === orderStatusMeta(order.status) && trackedShipping.length
    && trackedShipping.length === order.shipments.filter(shipment => shipment.status === 'shipping').length
    && trackedShipping.every(shipment => shipment.tracking && trackingArrivingToday(shipment.tracking, at.getTime()))) {
    status.title = '오늘 도착 예정이에요';
    status.body = '상품이 배송 출발했어요. 오늘 중에 도착할 예정이에요.';
  }
  const claimRequest = order.cancellationRequest;
  const claimLabel = orderClaimProgressLabel(order.status, claimRequest);
  const isCancelClaim = claimRequest?.claimType === 'cancel';
  const activeCancelClaim = Boolean(
    claimRequest && isCancelClaim && isOpenOrderClaimStage(claimRequest.stage),
  );
  /* 결제 대기 카드 주문은 결제 화면과 같은 사실을 말한다. 승인 거절·시도 만료처럼 닫힌
     결제를 '확인 중'으로 말하거나 이어갈 수 없는 결제를 '이어가기'로 안내하지 않는다. */
  const cardNotice = order.paymentMethod === 'card' && order.status === 'pending'
    ? orderDetailCardPaymentNotice(cardPayment, { orderId: order.id, orderExpiresAt: order.expiresAt })
    : null;
  const headerCopy = cardNotice?.header ?? status;

  /* 마이페이지 셸 안의 영수증 지면(MY-01) — 주문 상세도 데스크톱 좌 메뉴를 함께 둔다. 영수증·클레임 패널은 그대로다. */
  return (
    <MypageShell active="/orders"><div className="wc-receipt order-detail-page">
      <header className="wc-receipt__head order-detail-header">
        <div className="wrap">
          <Link className="order-detail-back" href="/orders">
            <Icon name="chevronLeft" size={17} /> 주문 내역
          </Link>
          <div className="order-detail-status-row">
            <span className={`order-status order-status--${status.tone}`}>{status.label}</span>
            {/* 주문 목록 배지와 같은 함수다 — 진행 중인 클레임이 두 화면에서 같은 말로 보인다. */}
            {claimLabel && <span className="order-list-badge order-claim-badge">{claimLabel}</span>}
          </div>
          <h1 className="wc-receipt__title">{headerCopy.title}</h1>
          <p className="wc-receipt__subcopy">{headerCopy.body}</p>
          <OrderLadder status={order.status} digitalOnly={digitalOnly} />
        </div>
      </header>

      {/*
        무통장 주문의 입금 안내는 지금까지 알림 링크와 결제 화면에만 있었다.
        구매자가 나중에 "얼마를 어디로 보내야 하지"를 다시 찾는 자리는 주문
        내역이므로, 아직 돈이 들어오지 않은 동안 여기서도 길을 열어 준다.
        계좌 값 자체는 싣지 않는다 — 서버 설정에서만 읽는 값이고(#255),
        결제 화면이 그 한 곳이다.
      */}
      {order.paymentMethod === 'bank_transfer' && order.status === 'pending' && (
        <div className="wrap">
          <div className="order-detail-deposit card" role="status">
            <div>
              <strong>입금을 기다리고 있어요</strong>
              <p>
                안내된 계좌로 {krw(order.total)}을 기한 안에 입금하면 확인 후 주문이 확정됩니다.
                기한이 지나면 자동으로 취소되고 재고는 복원돼요.
              </p>
            </div>
            <Link className="btn btn-holo" href={`/checkout/${order.id}`}>입금 안내 보기</Link>
          </div>
        </div>
      )}

      {/* 토스 가상계좌 입금 오류 되돌림(ADR-0049 결정 4) — 은행이 입금을 취소해 재입금을 기다리는 동안. 주문 상태는 결제완료로 남지만
          (원장은 되돌리지 않는다) 출고는 보류돼 있고, 고객에게는 같은 계좌·금액·기한을 다시 보인다. */}
      {virtualAccount?.state === 'reversed' && order.status !== 'canceled' && (
        <div className="wrap">
          <div className="order-detail-deposit card" role="status" data-order-deposit-reversed="">
            <div>
              <strong>{VIRTUAL_ACCOUNT_COPY.reversedTitle}</strong>
              {Date.parse(virtualAccount.dueAt) > at.getTime() ? <>
                <p>{VIRTUAL_ACCOUNT_COPY.reversedBody}</p>
                <dl className="checkout-totals">
                  <div><dt>입금 은행</dt><dd>{tossBankLabel(virtualAccount.bankCode)}</dd></div>
                  <div><dt>계좌번호</dt><dd>{virtualAccount.accountNumber}</dd></div>
                  <div><dt>입금 금액</dt><dd>{krw(virtualAccount.amount)}</dd></div>
                  <div><dt>입금 기한</dt><dd>{formatOrderDateTime(virtualAccount.dueAt)}</dd></div>
                </dl>
                {/* 자동 취소는 아직 나가지 않은 주문만이다(발송된 주문은 시스템이 취소하지 않는다). */}
                {order.status === 'paid' || order.status === 'confirmed' ? <p>{VIRTUAL_ACCOUNT_COPY.reversedDeadlineNote}</p> : null}
              </> : <p>{VIRTUAL_ACCOUNT_COPY.reversedOverdueBody}</p>}
            </div>
          </div>
        </div>
      )}

      {/* 결제가 끝나지 않아 결제 없이 취소된 장바구니·바로구매 주문(QA1 S-D2-15) — 결제 화면을 닫았어도 여기서 다시 결제한다. */}
      {order.status === 'canceled' && retry && !retry.awaitingPayment && (
        <div className="wrap">
          <div className="order-detail-deposit card">
            <div>
              <strong>결제가 끝나지 않아 결제 없이 취소된 주문이에요</strong>
              <p>
                {retry.source === 'cart'
                  ? '청구된 금액은 없어요. 이 주문의 상품 가운데 장바구니에 남은 것만 골라 주문서를 다시 열 수 있어요.'
                  : retry.retryOrderId
                    ? '청구된 금액은 없어요. 같은 구성으로 이미 다시 주문했어요. 다시 주문한 주문에서 결제·입금 상태를 확인해주세요.'
                    : '청구된 금액은 없어요. 같은 상품·옵션·수량으로 주문서를 다시 열 수 있어요. 장바구니는 바뀌지 않아요.'}
              </p>
            </div>
            <OrderRetryActions layout="detail" orderId={order.id} retry={retry} />
          </div>
        </div>
      )}

      {/* 다음 행동이 결제 화면에 있을 때만 그곳으로 보낸다. 처리 중인 취소가 있으면 DB가
          결제를 막고, 승인과 겹친 취소는 승인된 결제를 취소하는 중이라 진행 상태는 아래 취소
          패널에 맡긴다. */}
      {cardNotice?.banner && !activeCancelClaim && (
        <div className="wrap"><div className="order-detail-deposit card">
          <div><strong>{cardNotice.banner.title}</strong><p>{cardNotice.banner.body}</p></div>
          <Link className="btn btn-holo" href={cardNotice.banner.link.href}>{cardNotice.banner.link.label}</Link>
        </div></div>
      )}

      {/* 주문자 정보 → 주문 정보(+처리 버튼) 순서는 요구 원문(MD-0037)을 따른다. 배송지 정보·결제 정보는 아래 오른쪽 열이 이어 받는다. */}
      <div className="wrap order-detail-overview-wrap">
        <div className={`order-detail-overview${orderer ? '' : ' order-detail-overview--single'}`}>
          {orderer ? (
            <section aria-labelledby="orderer-info-heading" className="order-detail-info card">
              <div className="checkout-section-heading checkout-section-heading--compact">
                <span className="checkout-step mono">ORDERER</span>
                <h2 id="orderer-info-heading">주문자 정보</h2>
              </div>
              <dl className="order-detail-info__list">
                <div><dt>이름</dt><dd>{orderer.name}</dd></div>
                {orderer.email ? <div><dt>이메일</dt><dd>{orderer.email}</dd></div> : null}
                {orderer.maskedPhone ? <div><dt>휴대폰</dt><dd>{orderer.maskedPhone}</dd></div> : null}
              </dl>
            </section>
          ) : null}
          <section aria-labelledby="order-info-heading" className="order-detail-info card">
            <div className="checkout-section-heading checkout-section-heading--compact">
              <span className="checkout-step mono">ORDER</span>
              <h2 id="order-info-heading">주문 정보</h2>
            </div>
            <dl className="order-detail-info__list">
              <div><dt>주문번호</dt><dd className="mono">{orderReferenceLabel(order.id, order.orderNumber)}</dd></div>
              <div><dt>주문일시</dt><dd><time dateTime={order.createdAt}>{formatOrderDateTime(order.createdAt)}</time></dd></div>
              <div><dt>주문 상태</dt><dd>{status.label}</dd></div>
            </dl>
            <OrderActionBar
              cancellationRequest={order.cancellationRequest}
              claimEligibility={order.claimEligibility}
              digitalOnly={digitalOnly}
              now={at}
              refund={order.refund}
              reviewTargets={reviewTargets}
              shipments={order.shipments}
              status={order.status}
            />
          </section>
        </div>
      </div>

      <div className="wrap order-detail-layout">
        <section className="order-detail-main card" aria-labelledby="ordered-goods-heading">
          <div className="checkout-section-heading checkout-section-heading--compact">
            <span className="checkout-step mono">ITEMS</span>
            <h2 id="ordered-goods-heading">주문한 상품</h2>
          </div>

          <div className="order-detail-items">
            {/* 주문내역 카드와 같은 품목 줄이다(MD-0036·0037). 부분 취소 수량은 줄이 그리고, 직접 입력 옵션 요약은 줄 아래에 둔다. */}
            {itemLines.map(({ item, line }) => (
              <article className="order-detail-item" key={item.id}>
                <OrderLineItem line={line}>
                  <GoodsCustomInputsSummary selection={item.customInputs} />
                </OrderLineItem>
              </article>
            ))}
          </div>

          <OrderReshipmentHistory receipts={order.reshipmentHistory ?? []} parcels={order.reshipmentParcels} />

          {production !== undefined ? <OrderProductionStatus document={production} /> : null}
          {downloads !== undefined ? <OrderDownloads document={downloads} /> : null}
          <OrderReviewEntry now={at} targets={reviewTargets} />

          <WithdrawalDeadlineNotice
            deliveredAt={order.deliveredAt}
            now={at}
            status={order.status}
            digitalOnly={digitalOnly}
          />

          {/* 취소(청약철회)와 반품·교환은 다른 절차이고 패널도 둘이다. 한 클레임을
              두 패널이 동시에 그리면 같은 건의 진행 상태가 두 번, 서로 다른 말로
              나온다 — 취소 클레임은 위 패널이, 반품·교환은 아래 패널이 소유한다.
              레거시 status 투영에서는 수거 중인 반품도 '요청 접수'로 보이므로
              판정은 claimType과 stage로 한다(#252). */}
          {!claimRequest || isCancelClaim ? (
            <OrderCancellation
              cancellationRequest={claimRequest}
              eligibility={order.claimEligibility}
              deliveredAt={order.deliveredAt}
              orderId={order.id}
              refund={order.refund}
              status={order.status}
              paymentMethod={order.paymentMethod}
              partialReturnEnabled={partialReturn.enabled}
              virtualAccountRefund={virtualAccountPaid}
            />
          ) : null}

          {/* 진행 중인 취소가 있으면 반품·교환 패널을 그리지 않는다. 어차피 접수할
              수 없고(주문당 활성 클레임 1건), 그리면 취소 클레임의 상태를 다시
              말하게 된다. 취소가 끝나거나 거절된 뒤에는 다시 연다. */}
          {viewerId && ['delivered', 'done'].includes(order.status) ? <div id={ORDER_PURCHASE_CONFIRMATION_ANCHOR}><PurchaseConfirmationPanel key={order.id} orderId={order.id} actorId={viewerId} claimOpen={Boolean(claimRequest && isOpenOrderClaimStage(claimRequest.stage))} /></div> : null}
          {!activeCancelClaim ? (
            <div id={ORDER_CLAIM_REQUEST_ANCHOR}><OrderClaimRequest
              claim={isCancelClaim ? null : claimRequest}
              collectionWaived={Boolean(claimRequest && order.reshipmentParcels?.some(parcel => parcel.claimId === claimRequest.id && parcel.collectionWaived))}
              refund={order.refund}
              eligibility={order.claimEligibility}
              giftSender={Boolean(order.giftId)}
              orderId={order.id}
              partiallyCanceled={partialCancellations.length > 0}
              partialReturn={partialReturn}
              claimItems={claimItems}
              returnFeePolicy={returnFeePolicy}
              returnPickup={returnPickup}
              status={order.status}
              virtualAccountRefund={virtualAccountPaid}
            /></div>
          ) : null}

          {claimRequest ? order.giftId ? <a href={`/gifts/${order.giftId}`}>선물 요청 관리</a> : <ClaimWithdrawal key={claimRequest.id} claimId={claimRequest.id} stage={claimRequest.stage} /> : null}
          {viewerId && claimRequest && !order.giftId && (order.paymentMethod === 'bank_transfer' || virtualAccountPaid) && claimRequest.claimType !== 'exchange'
            && isOpenOrderClaimStage(claimRequest.stage) ? <ClaimRefundAccount actorId={viewerId} orderId={order.id} claimId={claimRequest.id} /> : null}
          {viewerId && hasPhysicalItems && claimRequest && (claimRequest.claimType === 'return' || claimRequest.claimType === 'exchange')
            ? <>{order.giftId ? null : <ClaimCollectionPlan actorId={viewerId} claimId={claimRequest.id} shipmentLabels={customerShipmentGroupLabels(order.shipments)} />}<ClaimContactHistory key={`contact:${claimRequest.id}`} actorId={viewerId} orderId={order.id} claimId={claimRequest.id} /></> : null}
          <OrderRefundDeduction deduction={refundDeduction} />
          <OrderPartialCancellations records={partialCancellations} />
          {viewerId ? <OrderClaimFees actorId={viewerId} orderId={order.id} /> : null}
          {claimTypeHistory === null ? <p role="status">반품·교환 유형 변경 이력을 읽지 못했습니다. 잠시 후 새로고침해주세요.</p> : claimTypeHistory.length ? <section className="order-claim-type-history" aria-label="반품·교환 유형 변경 이력">
            <h3>요청 유형 변경 이력</h3><ol>{claimTypeHistory.map(row => <li key={row.id}><time dateTime={row.createdAt}>{formatOrderDateTime(row.createdAt)}</time> · {ORDER_CLAIM_TYPE_LABELS[row.fromType]} → {ORDER_CLAIM_TYPE_LABELS[row.toType]} · 고객 합의 확인</li>)}</ol>
          </section> : null}

          {claimReasonHistory === null ? <p role="status">반품·교환 사유 정정 이력을 읽지 못했습니다. 잠시 후 새로고침해주세요.</p> : claimReasonHistory.length ? <section className="order-claim-type-history" aria-label="반품·교환 사유 정정 이력">
            {/* 반품 사유 정정(2026-11-25, CLM-029)도 같은 이력이다. 바뀐 반품배송비는 아래 환불 안내와 앱 알림이 말한다. */}
            <h3>반품·교환 사유 정정 이력</h3><p>담당자가 고객님과 확인한 실제 사유로 정정한 기록입니다. 최초 요청 내용과 정정된 내용을 함께 보관하며 원래 접수일은 유지됩니다. 반품 사유가 바뀌면 반품배송비 차감도 바뀐 사유로 다시 정해집니다.</p>
            <ol>{claimReasonHistory.map(row => <li key={row.id}><time dateTime={row.createdAt}>{formatOrderDateTime(row.createdAt)}</time>
              <p>최초 접수: {formatOrderDateTime(row.requestedAt)}</p>
              <p>정정 전: {ORDER_WITHDRAWAL_REASON_LABELS[row.fromReasonType]} · {row.fromReason}</p><p>정정 후: {ORDER_WITHDRAWAL_REASON_LABELS[row.toReasonType]} · {row.toReason}</p>
            </li>)}</ol>
          </section> : null}

          {/* 직접 신청 조건 밖의 의사표시도 주문 맥락과 최초 문의 시각을 남긴다. */}
          <div className="order-detail-inquiry">
            <Link
              className="btn btn-ghost"
              href={newInquiryHref({ category: 'order', orderId: order.id })}
            >
              이 주문 문의하기
            </Link>
            <span className="faint" style={{ fontSize: 12.5 }}>
              {downloads?.items.length ? '디지털 파일 제공 후에도 취소·환불 검토를 요청할 수 있습니다.' : production?.jobs.length ? '주문제작은 발송 전 취소 검토를 요청할 수 있고, 반품·교환은 배송 중부터 주문 전체로 신청할 수 있습니다.' : '직접 취소는 발주확인 전, 반품·교환은 배송 중부터 주문 전체로 신청할 수 있습니다.'}
              그 밖의 취소·반품 요청은 이 주문의 1:1 문의 또는 고객센터로 알려주세요.
              주문 정보와 접수 시각이 함께 보존됩니다. 문의 접수만으로 환불이 승인되거나 출고가 중단되지는 않습니다.
            </span>
          </div>
        </section>

        <aside className="order-detail-receipt card" aria-label="주문 영수증">
          <section className="order-receipt-section" aria-labelledby="shipping-address-heading">
            <h3 id="shipping-address-heading">배송지 정보</h3>
            {order.address ? (
              <address>
                <strong>{order.address.recipientName} · {order.address.phone}</strong>
                <span>[{order.address.postalCode}] {order.address.address1} {order.address.address2}</span>
                {order.address.deliveryNote && <small>{order.address.deliveryNote}</small>}
              </address>
            ) : (
              <p>{order.giftId ? '선물 받는 분이 입력한 주소로 배송됩니다. 주소와 연락처는 받는 분만 확인할 수 있어요.' : order.shipments.length > 0 && order.shipments.every(shipment => shipment.delivery && ['pickup', 'none', 'digital'].includes(shipment.delivery.method)) ? '배송 주소가 필요하지 않은 수령 방식입니다.' : '배송지 정보를 확인할 수 없습니다.'}</p>
            )}
          </section>

          <div id={ORDER_SHIPMENTS_ANCHOR}>
            <ShipmentDetails shipments={order.shipments} items={remainingItems} transactionShipping={order.transaction?.shipping} />
          </div>

          {/* 결제 정보(MD-0037·0038): 결제수단 → 금액 → 결제 상태·일시 → 영수증·거래명세서. id는 영수증을 못 불러왔을 때 돌아오는 앵커다. */}
          <section className="order-receipt-section" id={ORDER_RECEIPT_SECTION_ID} aria-labelledby="payment-summary-heading">
            <h3 id="payment-summary-heading">결제 정보</h3>
            <dl className="order-payment-summary">
              <div><dt>결제수단</dt><dd>{paymentMethodLabel}</dd></div>
            </dl>
            {order.transaction ? <GoodsTransactionSummary display={order.transaction} labels="order" names={transactionReceiptNames(order.transaction, order.items)} canceledGoodIds={canceledGoodIds} /> : <dl className="checkout-totals">
              {/* total 은 할인·배송비가 이미 반영된 청구액이다 — 굿즈 금액은 둘을 되돌려 복원한다. */}
              <div><dt>총 상품 금액</dt><dd>{krw(order.total - order.shippingFee + order.discountTotal + order.storeCreditTotal)}</dd></div>
              {order.discountTotal > 0 && (
                <div><dt>쿠폰 할인 금액</dt><dd>−{krw(order.discountTotal)}</dd></div>
              )}
              {order.storeCreditTotal > 0 && <div><dt>보유 적립금 사용</dt><dd>−{krw(order.storeCreditTotal)}</dd></div>}
              <div><dt>배송비</dt><dd>{shippingFeeLabel(order.shippingFee)}</dd></div>
              <div className="checkout-total"><dt>총 결제 금액</dt><dd>{krw(order.total)}</dd></div>
            </dl>}
            {partialRefundTotal > 0 ? <dl className="checkout-totals" data-order-partial-refund-summary="">
              {/* 재고 부족 부분 취소와 부분 반품(ADR-0047)은 같은 부분 환불 원장이다 — 반품 몫이 있으면 이름에 함께 적는다. */}
              <div><dt>{partialCancellations.some(record => record.reasonCode === 'return') ? '부분 취소·반품 환불 합계' : '부분 취소 환불 합계'}</dt><dd>−{krw(partialRefundTotal)}</dd></div>
              <div className="checkout-total"><dt>남은 결제 금액</dt><dd>{krw(Math.max(0, paidAmount - partialRefundTotal))}</dd></div>
            </dl> : null}
            {order.payment ? (
              <dl className="order-payment-summary">
                <div><dt>결제 상태</dt><dd>{paymentStatusLabel(order.payment.status)}</dd></div>
                <div><dt>결제 일시</dt><dd><time dateTime={order.payment.createdAt}>{formatOrderDateTime(order.payment.createdAt)}</time></dd></div>
              </dl>
            ) : (
              <p>결제 내역이 없습니다.</p>
            )}
            {receiptNotice ? (
              /* 안내 안의 링크가 아래쪽 '이 주문 문의하기' 버튼과 같은 곳(같은 주문 맥락의 문의 작성)으로 바로 보낸다 — 버튼이 화면 어디에
                 있든(좁은 폭에서는 결제 정보보다 위) 위치 말('아래')에 기대지 않는다. */
              <p className="order-payment-notice" role="status">결제 영수증을 지금 불러오지 못했어요. 잠시 후 다시 시도하거나 <Link href={newInquiryHref({ category: 'order', orderId: order.id })}>이 주문 문의하기</Link>로 요청해주세요.</p>
            ) : null}
            {receiptAvailable || statementAvailable ? (
              <div className="order-payment-actions">
                {receiptAvailable ? <a className="btn btn-ghost btn-sm" href={orderReceiptHref(order.id)} rel="noopener noreferrer" target="_blank">결제 영수증</a> : null}
                {statementAvailable ? <a className="btn btn-ghost btn-sm" href={orderStatementHref(order.id)} rel="noopener" target="_blank">거래명세서</a> : null}
              </div>
            ) : null}
            {order.paymentMethod === 'bank_transfer' && statementAvailable ? (
              <p className="order-payment-note">무통장 입금 주문은 결제사 영수증 대신 거래명세서로 거래 내용을 확인할 수 있어요.</p>
            ) : null}
          </section>

        </aside>
      </div>
    </div></MypageShell>
  );
}
