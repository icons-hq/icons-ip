import Link from 'next/link';
import { ReviewEventBanner } from '@/components/reviews/ReviewEventBanner';
import { Icon } from '@/components/ui/Icon';
import { MypageShell } from '@/components/wc/MypageShell';
import {
  checkoutPaymentResultFollowsApproval,
  type CheckoutPaymentResultFocus,
} from '@/lib/checkout';
import { krw } from '@/lib/format';
import { ListingReturnLink } from '@/components/shell/ListingReturn';
import { OrderLineItem } from '@/components/orders/OrderLineItem';
import { OrderRetryActions } from '@/components/orders/OrderRetryActions';
import {
  customerOrderStatusMeta,
  customerOrderStepLabel,
  formatOrderDateTime,
  ORDER_WITHDRAWAL_DEADLINE_LABELS,
  orderClaimProgressLabel,
  orderReferenceLabel,
  type OrderListItem,
  type VisibleOrderStatus,
} from '@/lib/orders';
import '@/app/styles/wc-order-history.css';
import type { PublicReviewEvent } from '@/lib/review-events';

/** 결제 confirm 콜백(/api/payments/goods/confirm…)이 /orders?payment=…로 붙이는 결과값. */
export type OrdersPaymentResult = 'approved' | 'checking' | 'failed' | 'closed';

/** `neutral`은 강조 없는 기본 배너다 — 승인 확인도 실패도 아닌 진행 안내에 쓴다. */
type BannerTone = OrdersPaymentResult | 'neutral';

interface BannerLink {
  readonly href: string;
  readonly label: string;
}

interface BannerCopy {
  readonly tone: BannerTone;
  readonly title: string;
  readonly body: string;
  readonly link?: BannerLink | 'listing-return';
  /** 결제가 잡혔을 수 있는 상태에서만 고객센터 안내를 붙인다. */
  readonly inquiry?: boolean;
}

/*
 * 쿼리만 있고 원장에서 대상 주문을 못 찾았을 때의 기본 안내. 콜백 리다이렉트에는 주문
 * 식별자가 없으므로 결제 대기 주문을 함께 보여 주고(page가 pending 포함으로 읽는다),
 * 자동으로 확정된다고 약속하지 않는다 — 웹훅·재정합 경로가 열려 있지 않을 수 있다.
 */
const QUERY_BANNERS: Record<OrdersPaymentResult, BannerCopy> = {
  approved: {
    tone: 'approved',
    title: '결제가 확인됐어요',
    body: '주문이 안전하게 접수됐습니다. 배송 진행은 아래 주문에서 이어서 확인할 수 있어요.',
  },
  checking: {
    tone: 'checking',
    title: '결제를 확인하고 있어요',
    body: '결제사 승인 결과를 아직 확정하지 못했어요. 결제 대기 주문이 있다면 아래 목록에서 상태를 확인할 수 있어요.',
    inquiry: true,
  },
  failed: {
    tone: 'failed',
    title: '결제가 완료되지 않았어요',
    body: '결제가 승인되지 않았습니다. 결제 대기 주문이 있다면 아래 목록에서 결제를 이어가거나 주문을 정리할 수 있어요.',
    link: 'listing-return',
  },
  /* 이미 닫힌 주문의 결제창(재주문 전에 열어 둔 창·결제 일시정지 중 결제 등)에서 결제하고 돌아왔다. 승인하지 않았으니 결제사가 자동으로 취소한다
     (20261202140000 — 뜻밖에 승인됐으면 시스템이 전액 취소한다). 원장 포커스는 다른(새) 주문을 짚으므로 쓰지 않는다. */
  closed: {
    tone: 'neutral',
    title: '결제를 승인하지 않았고, 자동으로 취소돼요',
    body: '이 주문은 결제가 승인되기 전에 이미 닫혀서 결제를 승인하지 않았어요. 빠져나간 돈이 있다면 결제사가 자동으로 돌려드려요(결제수단에 따라 며칠 걸릴 수 있어요). 상품이 필요하면 결제 대기 주문에서 결제를 이어가거나 새로 주문해 주세요.',
    link: 'listing-return',
  },
};

/** 원장에서 읽은 실제 결과별 안내. 다음 행동은 그 주문의 결제 화면이 이어받는다. */
function focusBanner(focus: CheckoutPaymentResultFocus): BannerCopy {
  const checkoutLink = (label: string): BannerLink => ({ href: `/checkout/${focus.orderId}`, label });
  /* 결제 없이 장바구니를 남긴 주문(ADR-0026)은 다시 담지 않는다 — 주문서에서 다시 결제하면 이 주문은 자동으로 닫힌다.
     '다시 결제하기'는 그 주문의 결제 화면으로 보낸다. 거기서 그 주문의 줄로만 주문서 초안을 만든다 — 초안 없는 /checkout은
     장바구니 전체를 주문하므로, 장바구니에서 고른 줄만 주문했던 주문에 고르지 않은 줄이 끼어든다(ADR-0030). */
  if (focus.cartRetained && (focus.outcome === 'not_approved' || focus.outcome === 'attempt_expired' || focus.outcome === 'canceled')) {
    /* 취소된 주문도 결제 화면의 '다시 결제하기'가 그 주문의 줄 가운데 장바구니에 남은 것만 고른 주문서로 보낸다(QA1 S-D2-15) —
       '장바구니 보기'로 모든 줄이 체크된 장바구니에 보내지 않는다. */
    return {
      tone: 'failed',
      title: focus.outcome === 'attempt_expired' ? '결제 가능 시간이 지났어요' : '결제가 완료되지 않았어요',
      body: focus.outcome === 'canceled'
        ? '결제가 끝나지 않아 이 주문은 결제 없이 취소됐어요. 이 주문의 상품 가운데 장바구니에 남은 것으로 다시 결제할 수 있어요.'
        : '결제가 진행되지 않았어요. 장바구니는 그대로 있으니 다시 결제해주세요. 이 주문은 자동으로 취소돼요.',
      link: { href: `/checkout/${focus.orderId}?retry=1`, label: '다시 결제하기' },
    };
  }
  /* 바로구매 주문(ADR-0030)은 장바구니와 무관하다 — 결제 화면의 '다시 구매하기'가 같은 굿즈·옵션으로 주문서를 다시 연다. */
  if (focus.directRetry && (focus.outcome === 'not_approved' || focus.outcome === 'attempt_expired' || focus.outcome === 'canceled')) {
    return {
      tone: 'failed',
      title: focus.outcome === 'attempt_expired' ? '결제 가능 시간이 지났어요' : '결제가 완료되지 않았어요',
      body: '결제가 진행되지 않았어요. 청구된 금액은 없고 장바구니는 바뀌지 않았어요. 같은 상품·옵션으로 다시 구매할 수 있어요.',
      link: checkoutLink('다시 구매하기'),
    };
  }
  switch (focus.outcome) {
    case 'approved':
      return {
        tone: 'approved',
        title: '결제가 확인됐어요',
        body: '주문이 안전하게 접수됐습니다. 배송 진행은 주문 상세에서 이어서 확인할 수 있어요.',
        link: { href: `/orders/${focus.orderId}`, label: '주문 상세 보기' },
      };
    case 'checking':
      return {
        tone: 'checking',
        title: '결제를 확인하고 있어요',
        body: '결제사 승인 결과를 아직 확정하지 못했어요. 결제 상태는 주문 결제 화면에서 다시 확인할 수 있어요.',
        link: checkoutLink('결제 상태 보기'),
        inquiry: true,
      };
    case 'awaiting_deposit':
      /* 토스 가상계좌 계좌 발급(ADR-0049) — 실패가 아니라 입금을 기다리는 중이다. 계좌는 주문 완료 화면이 보인다. */
      return {
        tone: 'checking',
        title: '입금을 기다리고 있어요',
        body: '가상계좌가 발급됐어요. 안내된 계좌로 기한 안에 입금하면 자동으로 확인돼요.',
        link: { href: `/orders/${focus.orderId}/complete`, label: '입금 계좌 보기' },
      };
    case 'not_approved':
      return {
        tone: 'failed',
        title: '결제가 승인되지 않았어요',
        body: '이 주문으로는 다시 결제할 수 없어요. 주문 결제 화면에서 이 주문을 취소하고 같은 상품으로 다시 주문할 수 있어요.',
        link: checkoutLink('주문 정리하고 다시 주문하기'),
      };
    case 'attempt_expired':
      /* 토스는 인증 뒤 10분 안에 승인 API를 부르지 않으면 결제를 EXPIRED로 끝낸다(문서
         127). 시도 유효 시간이 지난 콜백은 claim이 거절해 승인 API를 부르지 않는다. 그
         주문은 승인 거절 주문처럼 결제 화면에서 취소하고 다시 주문한다(2026-10-12 QA-1). */
      return {
        tone: 'failed',
        title: '결제 가능 시간이 지났어요',
        body: '결제 준비 후 유효 시간이 지나 결제가 진행되지 않았어요. 청구된 금액은 없어요. 이 주문으로는 다시 결제할 수 없어요. 주문 결제 화면에서 이 주문을 취소하고 같은 상품으로 다시 주문할 수 있어요.',
        link: checkoutLink('주문 정리하고 다시 주문하기'),
      };
    case 'retryable':
      return {
        tone: 'failed',
        title: '결제가 완료되지 않았어요',
        body: '결제가 승인되지 않았어요. 결제 가능 시간 안에는 같은 주문에서 다시 시도할 수 있어요.',
        link: checkoutLink('결제 이어가기'),
      };
    case 'cancellation_requested':
      /* 취소 요청이 처리 중인 주문은 claim이 결제를 막아 승인 API를 부르지 않는다. 결제
         화면도 같은 이유로 결제를 열지 않으므로 재시도를 약속하지 않는다. */
      return {
        tone: 'failed',
        title: '취소 요청을 처리하고 있어요',
        body: '이 주문에는 처리 중인 취소 요청이 있어 결제가 진행되지 않았어요. 청구된 금액은 없어요. 진행 상태는 주문 상세에서 확인할 수 있어요.',
        link: { href: `/orders/${focus.orderId}`, label: '주문 상세 보기' },
      };
    case 'refund_in_progress':
      /* 승인을 기다리는 사이 취소 요청이 접수됐다. finalizer가 결제 원장을 남기고 결제
         취소를 시작한다(20261013110100) — 승인은 확정됐으므로 '확인 중'이 아니다. 진행
         상태(자동 결제 취소, 실패 시 담당자 확인)는 주문 상세의 취소 패널이 보여준다. */
      return {
        tone: 'neutral',
        title: '결제 취소를 진행하고 있어요',
        body: '결제는 승인됐고, 취소 요청에 따라 결제 취소를 진행하고 있어요. 진행 상태는 주문 상세에서 확인할 수 있어요.',
        link: { href: `/orders/${focus.orderId}`, label: '주문 상세 보기' },
      };
    case 'refunded':
      return {
        tone: 'neutral',
        title: '주문과 결제가 취소됐어요',
        body: '이 주문은 취소됐고 결제도 취소됐어요. 환불 상태는 주문 상세에서 확인할 수 있어요.',
        link: { href: `/orders/${focus.orderId}`, label: '주문 상세 보기' },
      };
    case 'canceled':
      return {
        tone: 'failed',
        title: '주문이 취소됐어요',
        body: '이 주문은 취소됐어요. 같은 상품을 다시 담아 새로 주문할 수 있어요.',
        link: checkoutLink('같은 상품 다시 담기'),
      };
  }
}

/*
 * 주문 후 배송 과정 안내 (LFS 패리티 2차 L6 · MY-08 — 11 §5.3, R-05 §4.4). 레퍼런스의 4단계를 우리 주문 사다리
 * 다섯 단계(주문 상세와 같은 이름)로 옮기고, 단계마다 그때 할 수 있는 일을 한 줄로 적는다. 문구는 주문 상세의
 * 취소·반품 안내와 같은 규칙이다(직접 취소는 발주확인 전, 반품·교환은 배송 중부터, 청약철회 기한).
 */
const ORDER_FLOW_STEPS: readonly { status: VisibleOrderStatus; body: string; note: string | null }[] = [
  { status: 'paid', body: '결제가 확인되면 주문이 접수돼요.', note: '발주확인 전에는 주문 상세에서 직접 취소할 수 있어요.' },
  { status: 'confirmed', body: '판매자가 주문을 확인하고 발송을 준비해요.', note: '발주확인 뒤 취소는 이 주문의 1:1 문의로 요청해주세요.' },
  { status: 'shipping', body: '상품이 출고돼 배송지로 이동하고 있어요.', note: '배송 중부터 주문 전체로 반품·교환을 신청할 수 있어요.' },
  {
    status: 'delivered',
    body: '상품을 받았어요. 리뷰를 남길 수 있어요.',
    note: `단순 변심은 ${ORDER_WITHDRAWAL_DEADLINE_LABELS.change_of_mind}, 하자·오배송은 ${ORDER_WITHDRAWAL_DEADLINE_LABELS.defect} 안에 신청해주세요.`,
  },
  { status: 'done', body: '구매를 확정하면 거래가 마무리돼요.', note: null },
];

function OrderFlowGuide() {
  return (
    <section aria-labelledby="orders-flow-heading" className="orders-flow">
      <h2 id="orders-flow-heading">주문 후 배송 과정</h2>
      <ol className="orders-flow-steps">
        {ORDER_FLOW_STEPS.map((step, index) => (
          <li key={step.status}>
            <span className="orders-flow-index" aria-hidden>{index + 1}</span>
            <strong>{customerOrderStepLabel(step.status)}</strong>
            <p>{step.body}</p>
            {step.note ? <p className="orders-flow-note">{step.note}</p> : null}
          </li>
        ))}
      </ol>
    </section>
  );
}

export function Orders({
  orders,
  paymentResult,
  paymentFocus = null,
  reviewEvents = [],
}: {
  orders: OrderListItem[];
  paymentResult?: OrdersPaymentResult;
  /** 최근 결제 시도의 실제 결과. page가 원장에서 읽어 넘긴다. */
  paymentFocus?: CheckoutPaymentResultFocus | null;
  /** 내 주문에 든 굿즈의 진행 중 리뷰 이벤트(MY-08). 없으면 배너를 그리지 않는다. */
  reviewEvents?: PublicReviewEvent[];
}) {
  // ?payment=는 클라이언트가 만들 수 있는 입력이다. 원장에서 읽은 결과가 있으면 그것으로
  // 안내하고, 없을 때만 쿼리 기본 안내를 쓴다. "결제가 확인됐어요"는 DB가 결제 완료 국면
  // 주문을 실제로 보여줄 때만 말한다 — 쿼리 단독으로는 승인 표시를 만들지 않는다.
  const hasPaidPhaseOrder = orders.some(
    (order) => order.status !== 'pending' && order.status !== 'canceled',
  );
  /* 콜백 리다이렉트에는 주문 식별자가 없어 원장 결과가 다른 주문(나중에 준비만 해 둔
     시도)을 짚을 수 있다. 승인 콜백으로 돌아왔고 DB에 결제 완료 국면 주문이 있으면, 그
     다른 주문의 미결 상태로 방금 승인된 결제를 실패처럼 덮지 않는다. 승인된 결제를 취소
     중이거나 취소한 결과는 방금 승인된 그 결제의 사실이라 덮지 않는다. */
  const focusContradictsApproval = paymentResult === 'approved'
    && paymentFocus !== null
    && !checkoutPaymentResultFollowsApproval(paymentFocus.outcome)
    && hasPaidPhaseOrder;
  const banner: BannerCopy | undefined = !paymentResult
    ? undefined
    : paymentResult === 'closed'
      ? QUERY_BANNERS.closed
      : paymentFocus && !focusContradictsApproval
        ? focusBanner(paymentFocus)
        : paymentResult === 'approved' && !hasPaidPhaseOrder
          ? undefined
          : QUERY_BANNERS[paymentResult];

  /* 마이페이지 셸 안의 영수증 지면(MY-01) — 데스크톱은 좌 메뉴로 다른 계정 화면을 오가고, 목록·결제 안내는
     영수증 어휘(.wc-receipt) 그대로다. 머리는 셸 하위 화면과 같은 17/700 + 2px 선. */
  return (
    <MypageShell active="/orders"><div className="wc-receipt orders-page">
      <div className="wc-mypage__headbar">
        <h1 className="wc-mypage__headbar-title">주문 내역</h1>
      </div>

      <section className="orders-section" aria-labelledby="orders-list-heading">
        <div className="wrap">
          {banner && (
            <div
              className={`orders-payment-banner orders-payment-banner--${banner.tone}`}
              role={banner.tone === 'failed' ? 'alert' : 'status'}
            >
              <strong>{banner.title}</strong>
              <p>{banner.body}</p>
              {banner.link && (
                <p>
                  {banner.link === 'listing-return' ? <ListingReturnLink /> : <Link href={banner.link.href}>{banner.link.label}</Link>}
                </p>
              )}
              {banner.inquiry && (
                <p>
                  확인이 늦어지거나 결제 금액이 빠져나갔다면 고객센터{' '}
                  <Link href="/my/inquiries">1:1 문의</Link>로 알려주세요. 확인 후 처리 결과를
                  안내드립니다.
                </p>
              )}
            </div>
          )}
          {reviewEvents.length ? (
            <div className="orders-review-events">
              {reviewEvents.map((event) => <ReviewEventBanner event={event} key={event.id} />)}
            </div>
          ) : null}
          <div className="orders-section-heading">
            <h2 id="orders-list-heading">최근 주문</h2>
            <span className="mono">{orders.length}건</span>
          </div>

          {orders.length === 0 ? (
            <div className="orders-empty card">
              <div className="orders-empty-icon" aria-hidden><Icon name="bag" size={30} /></div>
              <h2>아직 주문 내역이 없어요</h2>
              <p>첫 상품을 만나보세요.</p>
              <ListingReturnLink className="btn btn-holo" />
            </div>
          ) : (
            <ol className="orders-list">
              {orders.map((order) => {
                const status = customerOrderStatusMeta(order.status, order.paymentMethod, { awaitingVirtualAccount: order.awaitingVirtualAccount });
                const claimLabel = orderClaimProgressLabel(order.status, order.claim);
                const referenceLabel = orderReferenceLabel(order.id, order.orderNumber);

                return (
                  <li key={order.id}>
                    {/* 카드는 링크가 아니라 문서 한 건이다 — 상세로 가는 길은 아래 '주문 상세 바로가기' 하나다(MD-0036). */}
                    <article className="wc-order-card">
                      <div className="wc-order-card__head">
                        <dl className="wc-order-card__reference">
                          <div>
                            <dt>주문일시</dt>
                            <dd><time dateTime={order.createdAt}>{formatOrderDateTime(order.createdAt)}</time></dd>
                          </div>
                          <div>
                            <dt>주문번호</dt>
                            <dd>{referenceLabel}</dd>
                          </div>
                        </dl>
                        <div className="wc-order-card__badges">
                          <span className={`order-status order-status--${status.tone}`}>{status.label}</span>
                          {/* 진행 중인 취소·반품·교환 — 상세 헤더와 같은 함수(orderClaimProgressLabel)로 말한다. */}
                          {claimLabel && <span className="order-list-badge order-claim-badge">{claimLabel}</span>}
                        </div>
                      </div>
                      {order.lines?.length ? (
                        <ul className="wc-order-card__lines">
                          {order.lines.map((line) => (
                            <li key={line.key}><OrderLineItem line={line} /></li>
                          ))}
                        </ul>
                      ) : (
                        /* 품목 줄을 읽지 못한 예외 경로 — 주문 스냅샷 요약으로 대신한다. */
                        <p className="wc-order-card__summary">
                          {order.itemLabel}
                          <span>{order.itemCount}개 상품</span>
                        </p>
                      )}
                      <div className="wc-order-card__foot">
                        <p className="wc-order-card__total">총 결제 금액 <strong>{krw(order.total)}</strong></p>
                        <Link className="btn btn-ghost" href={`/orders/${order.id}`}>주문 상세 바로가기</Link>
                      </div>
                    </article>
                    {order.retry ? <OrderRetryActions layout="list" orderId={order.id} retry={order.retry} /> : null}
                  </li>
                );
              })}
            </ol>
          )}
          <OrderFlowGuide />
        </div>
      </section>
    </div></MypageShell>
  );
}
