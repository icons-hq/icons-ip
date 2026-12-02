'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { NO_RETURN_PICKUP, returnPickupCollectingNotice, type OrderReturnPickup } from '@/lib/orders/return-pickup';
import {
  formatOrderDateTime,
  ORDER_WITHDRAWAL_REASON_LABELS,
  ORDER_WITHDRAWAL_REASON_TYPES,
  type OrderCancellationRequestSummary,
  type OrderDetailStatus,
  type OrderRefundSummary,
  type OrderWithdrawalReasonType,
} from '@/lib/orders';
import {
  normalizeOrderClaimBuyerNote,
  orderClaimDefectInspectionNotice,
  orderClaimIntakeNotice,
  ORDER_CLAIM_BUYER_NOTE_MAX,
  ORDER_CLAIM_BUYER_NOTE_REQUIRED_MESSAGE,
  ORDER_CLAIM_BUYER_NOTE_TOO_LONG_MESSAGE,
  ORDER_CLAIM_STAGE_LABELS,
  ORDER_CLAIM_TYPE_LABELS,
  isOpenOrderClaimStage,
  normalizeRefundAccount,
  orderClaimAvailability,
  orderClaimReferenceLabel,
  type OrderClaimEligibility,
  type OrderClaimType,
} from '@/lib/orders/claims';
import { isVirtualAccountRefundNumber, RefundAccountFieldset, VIRTUAL_ACCOUNT_REFUND_ACCOUNT_MESSAGE } from './RefundAccountFieldset';
import {
  DISABLED_PARTIAL_RETURN,
  partialReturnItemBlockerLabel,
  partialReturnItemsLabel,
  partialReturnOrderBlockerLabel,
  partialReturnSelectionFromQuantities,
  selectablePartialReturnItems,
  type MyOrderClaimItem,
  type OrderPartialReturnContext,
  type OrderPartialReturnSelection,
} from '@/lib/orders/partial-return';

/*
 * 반품·교환 접수와 클레임 진행 상태(#252).
 *
 * 취소(청약철회)는 기존 `OrderCancellation`이 계속 담당한다. 이 컴포넌트는 배송 중부터
 * 열리는 두 유형을 받고, 유형과 무관하게 진행 중인 클레임의 단계를
 * 보여준다.
 *
 * 진행 안내는 반드시 `stage`에서 나온다. `status`는 레거시 투영이라 수거 중인
 * 반품도 `requested`로 보이고, 그 값으로 문구를 고르면 이미 굿즈를 반송한 구매자가
 * "아직 접수만 됐다"고 읽는다.
 */

export const CLAIM_FAILURE_MESSAGE = '요청을 접수하지 못했습니다. 주문 상태를 새로 확인한 뒤 다시 시도해주세요.';
export const CLAIM_DEADLINE_MESSAGE = '신청 기한이 지난 주문입니다. 하자나 오배송이라면 1:1 문의로 알려주세요.';
export const CLAIM_NOT_AVAILABLE_MESSAGE = '지금은 신청할 수 없는 주문입니다. 최신 상태를 확인해주세요.';
export const PARTIAL_RETURN_BLOCKED_MESSAGE = '고른 상품 가운데 지금 반품할 수 없는 상품이 있습니다. 최신 상태를 확인한 뒤 다시 골라주세요.';
export const PARTIAL_RETURN_SELECTION_REQUIRED = '반품할 상품과 수량을 1개 이상 골라주세요.';
/* 가상계좌 환불은 결제대행사에 은행 코드와 숫자 6~20자리 계좌번호를 보낸다(DB 판정 private.virtual_account_refund_account_usable과 같다).
   환불계좌 칸은 주문 취소 화면과 같은 부품(RefundAccountFieldset)이다. */
export { VIRTUAL_ACCOUNT_REFUND_ACCOUNT_MESSAGE };

type ClaimFetch = (
  input: string,
  init: { method: 'POST'; headers: Record<string, string>; body: string },
) => Promise<Pick<Response, 'ok' | 'json'>>;

type ClaimSubmissionResult =
  | 'requested'
  | 'auto_approved'
  | 'canceled'
  | 'already_canceled'
  | 'deadline_expired'
  | 'not_claimable'
  | 'partial_return_unavailable'
  | 'invalid_refund_account'
  | 'invalid_reason_detail'
  | false;

export async function submitOrderClaim(
  orderId: string,
  input: {
    claimType: OrderClaimType;
    reasonType: OrderWithdrawalReasonType;
    /** 고객이 적은 자세한 내용(하자·오배송이면 화면이 필수로 받는다). 서버가 사유 이름 뒤에 붙여 요청 글로 남긴다. */
    reasonDetail?: string;
    bankName?: string;
    accountNumber?: string;
    accountHolder?: string;
    /** 부분 반품(ADR-0047)일 때만 — 반품에서 고른 굿즈·수량. 없으면 주문 전체. */
    items?: OrderPartialReturnSelection[];
  },
  fetcher: ClaimFetch = fetch,
): Promise<ClaimSubmissionResult> {
  const response = await fetcher(`/api/orders/${orderId}/claims`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });

  if (!response.ok) {
    /* 기한 초과와 접수 불가는 실패가 아니라 결과다. 재시도 안내 대신 사유를 말한다. */
    const failure: unknown = await response.json().catch(() => null);
    const code = (failure as { error?: { code?: unknown } } | null)?.error?.code;
    if (code === 'deadline_expired') return 'deadline_expired';
    if (code === 'not_claimable') return 'not_claimable';
    if (code === 'partial_return_unavailable' || code === 'partial_return_item_unavailable') return 'partial_return_unavailable';
    /* 입력한 환급 계좌를 받지 않았다 — 신청 전체가 되돌려졌으니 계좌를 고쳐 다시 신청한다. */
    if (code === 'invalid_refund_account') return 'invalid_refund_account';
    if (code === 'invalid_reason_detail') return 'invalid_reason_detail';
    return false;
  }

  const body: unknown = await response.json().catch(() => null);
  if (!body || typeof body !== 'object') return false;
  const status = (body as { status?: unknown }).status;
  return status === 'requested'
    || status === 'auto_approved'
    || status === 'canceled'
    || status === 'already_canceled'
    ? status
    : false;
}

/**
 * 단계별 구매자 안내. 유형에 따라 다음에 할 일이 다르다.
 * collectionWaived는 이 요청에서 회수 없이 다시 보낸 소포(하자·오배송 교환의 회수 생략, ADR-0041)가 있다는 뜻이다 —
 * 그 소포의 굿즈는 반송하지 않아도 된다고 함께 말한다.
 * returnPickup은 반품 자동 회수 접수(QNA-032)로 택배 기사가 방문해 회수하는 묶음과 고객이 직접 보내는 묶음의 수다. 모두 방문 회수면 방문 회수를,
 * 섞여 있으면 방문 회수와 함께 회수 송장이 없는 묶음의 회수 주소 발송을, 방문 회수 묶음이 없으면 지금 반송 안내를 그대로 말한다.
 */
export function claimStageNotice(claim: OrderCancellationRequestSummary, refund: OrderRefundSummary | null = null,
  { collectionWaived = false, returnPickup = NO_RETURN_PICKUP, giftSender = false, partialReturn = false }: {
    collectionWaived?: boolean; returnPickup?: OrderReturnPickup; giftSender?: boolean;
    /** 고른 굿즈만 반품하는 요청(ADR-0047). 환급 단계 문장이 주문 전체 결제 취소가 아니라 고른 굿즈 몫의 환불을 말한다. */
    partialReturn?: boolean;
  } = {}): string {
  if (claim.claimType !== 'exchange' && refund?.status === 'awaiting_transfer') {
    return '주문 취소와 재고 복원이 끝났으며 결제자 계좌로 환불 송금을 준비하고 있습니다. 실제 송금이 확인되면 환불 완료로 표시됩니다.';
  }
  const typeLabel = ORDER_CLAIM_TYPE_LABELS[claim.claimType];
  switch (claim.stage) {
    case 'requested':
      return `${typeLabel} 요청을 접수했습니다. 담당자가 확인한 뒤 다음 단계를 안내합니다.`;
    case 'in_review':
      return `${typeLabel} 요청을 검토하고 있습니다.`;
    case 'collecting':
      /* 선물 보낸 분은 받는 분의 주소·회수 송장을 볼 수 없다(개인정보). 회수 정보 확인·반송을 안내하지 않고, 보낸 분이 할 수 있는 일만 말한다(QA2b 기록 1). */
      if (giftSender) return `요청이 승인됐습니다. 상품은 받는 분이 받은 곳에서 회수해요. 받는 분의 주소와 회수 송장은 개인정보라 여기에서는 보여드리지 않아요. 진행 상황은 이 화면과 알림으로 알려드리고, 궁금한 점은 1:1 문의로 알려주세요.`
        + (collectionWaived ? ' 회수 없이 다시 보내드린 소포의 상품은 반송하지 않아도 됩니다.' : '');
      /* 회수 주소는 승인 때 굿즈마다 고정한 반품지다(S36-040). 배송 묶음별 주소는 아래 회수 정보에서 확인한다(QNA-031). */
      return (returnPickupCollectingNotice(returnPickup)
        ?? '요청이 승인됐습니다. 아래 회수 정보 확인에서 배송 묶음별 회수 주소를 확인하고, 안내받은 방법으로 상품을 반송해주세요.')
        + (collectionWaived ? ' 회수 없이 다시 보내드린 소포의 상품은 반송하지 않아도 됩니다.' : '');
    case 'collected':
      return claim.claimType === 'exchange'
        ? '반송하신 상품이 입고됐습니다. 교환 상품 재출고를 준비하고 있습니다.'
        : '반송하신 상품이 모두 입고됐습니다. 반환받은 날부터 영업일 기준 3일 이내에 환급합니다. 담당자의 확인이 늦어져도 기한은 연장되지 않습니다.';
    case 'on_hold':
      /* 보류 사유는 hold_reason이고 그 칸은 구매자에게 grant하지 않는다(운영 메모).
         decisionNote는 승인 시 비워지므로 여기서 읽으면 언제나 fallback만 나갔다.
         사유는 보류 시점의 알림 본문으로 이미 전달된다. */
      return '처리가 보류됐습니다. 보류 사유는 알림으로 안내해드렸습니다. 추가로 궁금한 점은 1:1 문의로 알려주세요.';
    case 'processing':
      return partialReturn
        ? '반품하신 상품의 환급 절차를 진행하고 있습니다. 결제사 부분 취소 또는 계좌 송금으로 환불하며, 결제수단에 따라 반영 시점이 다를 수 있습니다.'
        : '환급 절차를 진행하고 있습니다. 결제수단에 따라 반영 시점이 다를 수 있습니다.';
    case 'needs_review':
      /* 부분 반품은 결제사가 부분 취소를 받지 않으면 여기 머문다 — 결제 담당이 계좌 송금으로 환불한다(전액 취소로 돌리지 않는다). */
      return partialReturn
        ? '반품하신 상품의 환불 방법을 담당자가 확인하고 있습니다. 결제 수단이 일부 금액 취소를 받지 않으면 담당자가 연락드려 계좌로 송금해 드리며, 반환받은 날부터 영업일 기준 3일 이내 환급 기한은 그대로입니다.'
        : '결제 취소 결과를 안전하게 확인하고 있습니다. 중복 처리는 진행하지 않습니다.';
    case 'completed':
      return claim.claimType === 'exchange'
        ? claim.reshipDeliveredAt
          ? '교환품의 배송완료가 확인됐습니다. 추가 반품·교환은 신청 가능 여부와 기한을 확인해주세요.'
          : '교환 상품을 재출고했습니다. 모든 교환품의 배송완료 확인 뒤에 다시 반품·교환을 신청할 수 있습니다.'
        : '환급 처리가 완료됐습니다.';
    case 'rejected':
      return `요청이 거절됐습니다. ${claim.decisionNote ?? '자세한 내용은 1:1 문의로 확인해주세요.'}`;
    case 'withdrawn':
      return '고객 요청으로 철회했습니다. 주문과 결제는 유지되며, 다시 신청할 때는 현재 진행 단계와 기한을 확인합니다.';
  }
}

type SubmissionState = 'idle' | 'form' | 'submitting' | 'done' | 'expired' | 'blocked' | 'partial_blocked' | 'error';

export function OrderClaimRequest({
  claim,
  claimItems = [],
  collectionWaived = false,
  eligibility,
  giftSender = false,
  orderId,
  partiallyCanceled = false,
  partialReturn = DISABLED_PARTIAL_RETURN,
  refund = null,
  returnFeePolicy = null,
  returnPickup = NO_RETURN_PICKUP,
  status,
  virtualAccountRefund = false,
}: {
  claim: OrderCancellationRequestSummary | null;
  /** 부분 반품 클레임에 고른 굿즈(ADR-0047). 주문 전체 클레임이면 그 클레임 id의 줄이 없다. */
  claimItems?: readonly MyOrderClaimItem[];
  /** 이 요청에 회수 없이 다시 보낸 소포가 있는지(주문 상세 '교환 배송'의 소포에서 센다). */
  collectionWaived?: boolean;
  eligibility: OrderClaimEligibility | null;
  /** 선물 주문을 본 보낸 분인지. 받는 분의 주소·회수 송장을 볼 수 없어 수거 안내 문장이 달라진다. */
  giftSender?: boolean;
  orderId: string;
  /** 재고 부족 부분 취소(ADR-0032)가 적용된 주문인지. 그러면 접수 안내의 '결제금액 전액'이 '남은 결제 금액'이 된다. */
  partiallyCanceled?: boolean;
  /** 부분 반품 문맥(ADR-0047). 꺼져 있으면(기본) 반품 폼은 지금처럼 주문 전체만 받는다. */
  partialReturn?: OrderPartialReturnContext;
  /**
   * 입금된 토스 가상계좌 결제 주문인지(ADR-0049 결정 5 보강). 그러면 반품 환불은 입력한 환급 계좌로 결제대행사가 송금하므로 은행을
   * 결제대행사 은행 목록에서 고르게 하고 안내 문구를 바꾼다. 판정의 진실원은 DB(주문 상세의 환급 계좌 문맥)이고 이 값은 표시 힌트다.
   */
  virtualAccountRefund?: boolean;
  refund?: OrderRefundSummary | null;
  returnFeePolicy?: { enabled: boolean; oneWayAmount: number | null } | null;
  /** 방문 회수(반품 자동 회수 접수, QNA-032)·직접 발송 묶음 수. 둘 다 0이면 지금 반송 안내 그대로다. */
  returnPickup?: OrderReturnPickup;
  status: OrderDetailStatus;
}) {
  const router = useRouter();
  const [submission, setSubmission] = useState<SubmissionState>('idle');
  const [claimType, setClaimType] = useState<OrderClaimType>('return');
  const [reasonType, setReasonType] = useState<OrderWithdrawalReasonType>('change_of_mind');
  const [reasonDetail, setReasonDetail] = useState('');
  const [reasonDetailError, setReasonDetailError] = useState<string | null>(null);
  const [bankName, setBankName] = useState('');
  const [accountNumber, setAccountNumber] = useState('');
  const [accountHolder, setAccountHolder] = useState('');
  const [accountError, setAccountError] = useState<string | null>(null);
  const [returnScope, setReturnScope] = useState<'whole' | 'partial'>('whole');
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [selectionError, setSelectionError] = useState<string | null>(null);
  const selectable = selectablePartialReturnItems(partialReturn);
  const partialOpen = claimType === 'return' && partialReturn.enabled && selectable.length > 0;
  const partialScope = partialOpen && returnScope === 'partial';
  const selectedClaimItems = claim ? claimItems.filter((item) => item.claimId === claim.id) : [];

  const awaitingTransfer = claim?.claimType !== 'exchange' && refund?.status === 'awaiting_transfer';
  const activeClaim = claim && isOpenOrderClaimStage(claim.stage)
    ? claim
    : null;
  /* 접수 가능 판정은 lib/orders/claims.ts 하나만 본다. 화면이 자기 규칙을 따로
     들고 있으면 DB가 거절하는 요청에 버튼이 열려 있게 된다. */
  const availability = orderClaimAvailability({
    hasActiveClaim: Boolean(activeClaim) || awaitingTransfer,
    orderStatus: status,
    eligibility,
  });
  const canRequest = availability
    .some((entry) => entry.claimType === claimType && entry.available);
  const blockedReason = availability
    .find((entry) => entry.claimType === 'return')?.blockedReason ?? null;

  async function submit() {
    /* 하자·오배송은 무엇이 문제인지 알아야 확인할 수 있다 — 내용을 받아야 보낸다. 단순 변심은 비워도 된다. */
    const note = normalizeOrderClaimBuyerNote(reasonDetail);
    if (!note.ok || (reasonType === 'defect' && !note.value)) {
      setReasonDetailError(note.ok ? ORDER_CLAIM_BUYER_NOTE_REQUIRED_MESSAGE : note.error);
      return;
    }
    setReasonDetailError(null);
    const account = normalizeRefundAccount({ accountHolder, accountNumber, bankName });
    if (!account.ok) {
      setAccountError(account.error);
      return;
    }
    if (virtualAccountRefund && account.value && !isVirtualAccountRefundNumber(account.value.accountNumber)) {
      setAccountError(VIRTUAL_ACCOUNT_REFUND_ACCOUNT_MESSAGE);
      return;
    }
    /* 반품은 환불로 끝난다. 계좌를 받아 두면 카드 접수가 막혔을 때 송금으로
       전환할 수 있고, 무통장 주문(#256)에서는 유일한 경로가 된다. */
    setAccountError(null);
    /* 부분 반품은 고른 굿즈·수량만 보낸다. 아무것도 고르지 않았으면 주문 전체로 바꿔 보내지 않고 다시 고르게 한다. */
    const items = partialScope ? partialReturnSelectionFromQuantities(partialReturn, quantities) : null;
    if (partialScope && !items) {
      setSelectionError(PARTIAL_RETURN_SELECTION_REQUIRED);
      return;
    }
    setSelectionError(null);
    setSubmission('submitting');

    let result: ClaimSubmissionResult = false;
    try {
      result = await submitOrderClaim(orderId, {
        accountHolder: account.value?.accountHolder,
        accountNumber: account.value?.accountNumber,
        bankName: account.value?.bankName,
        claimType,
        reasonType,
        ...(note.value ? { reasonDetail: note.value } : {}),
        ...(items ? { items } : {}),
      });
    } catch {
      result = false;
    }

    if (result === 'invalid_refund_account') {
      setAccountError(VIRTUAL_ACCOUNT_REFUND_ACCOUNT_MESSAGE);
      setSubmission('form');
      return;
    }
    if (result === 'invalid_reason_detail') {
      setReasonDetailError(ORDER_CLAIM_BUYER_NOTE_TOO_LONG_MESSAGE);
      setSubmission('form');
      return;
    }
    if (result === 'deadline_expired') setSubmission('expired');
    else if (result === 'not_claimable') setSubmission('blocked');
    else if (result === 'partial_return_unavailable') setSubmission('partial_blocked');
    else if (!result) setSubmission('error');
    else setSubmission('done');

    router.refresh();
  }

  return (
    <section aria-labelledby="order-claim-heading" className="order-cancellation">
      <div className="order-cancellation-heading">
        <span className="checkout-step mono">CLAIM</span>
        <h2 id="order-claim-heading">반품·교환 신청</h2>
      </div>

      {claim ? (
        <dl aria-label="클레임 진행 상태" className="order-refund-summary">
          <div>
            <dt>클레임번호</dt>
            <dd className="mono">{orderClaimReferenceLabel(claim.reference)}</dd>
          </div>
          <div>
            <dt>유형</dt>
            <dd>{ORDER_CLAIM_TYPE_LABELS[claim.claimType]}</dd>
          </div>
          <div>
            <dt>진행 상태</dt>
            <dd>{awaitingTransfer ? '환불 송금 대기' : ORDER_CLAIM_STAGE_LABELS[claim.stage]}</dd>
          </div>
          <div>
            <dt>접수 시각</dt>
            <dd>
              <time dateTime={claim.requestedAt}>{formatOrderDateTime(claim.requestedAt)}</time>
            </dd>
          </div>
          {claim.reshipTrackingNumber ? (
            <div>
              <dt>재출고 운송장</dt>
              <dd className="mono">
                {claim.reshipCarrier} {claim.reshipTrackingNumber}
              </dd>
            </div>
          ) : null}
          {selectedClaimItems.length ? (
            <div>
              <dt>반품 상품</dt>
              <dd>{partialReturnItemsLabel(selectedClaimItems)}</dd>
            </div>
          ) : null}
          {claim.reshipDeliveredAt ? <div>
            <dt>교환품 배송완료 확인</dt>
            <dd><time dateTime={claim.reshipDeliveredAt}>{formatOrderDateTime(claim.reshipDeliveredAt)}</time></dd>
          </div> : null}
        </dl>
      ) : null}

      {claim ? <p className="order-cancellation-body">{claimStageNotice(claim, refund, { collectionWaived, returnPickup, giftSender, partialReturn: selectedClaimItems.length > 0 })}</p> : null}

      {canRequest ? (
        submission === 'form' ? (
          <div className="order-cancellation-confirm">
            <fieldset className="order-cancellation-reason">
              <legend>신청 유형</legend>
              {(['return', 'exchange'] as const).map((value) => (
                <label key={value}>
                  <input
                    checked={claimType === value}
                    name="order-claim-type"
                    onChange={() => setClaimType(value)}
                    type="radio"
                    value={value}
                  />
                  {ORDER_CLAIM_TYPE_LABELS[value]}
                </label>
              ))}
            </fieldset>
            <p className="money-caption">{orderClaimIntakeNotice(claimType, returnFeePolicy, { partiallyCanceled, partialReturn: claimType === 'return' && partialReturn.enabled })}</p>

            {claimType === 'return' && partialReturn.enabled ? (
              <fieldset className="order-cancellation-reason" data-partial-return-scope={returnScope}>
                <legend>반품할 상품</legend>
                <label>
                  <input checked={!partialScope} name="order-claim-return-scope" onChange={() => setReturnScope('whole')} type="radio" value="whole" />
                  주문 전체
                </label>
                <label>
                  <input
                    checked={partialScope}
                    disabled={!partialOpen}
                    name="order-claim-return-scope"
                    onChange={() => setReturnScope('partial')}
                    type="radio"
                    value="partial"
                  />
                  일부 상품만 고르기
                </label>
                {partialReturn.blocker ? <p className="money-caption">{partialReturnOrderBlockerLabel(partialReturn.blocker)}</p> : null}
                {partialScope ? (
                  <ul className="order-partial-return-items">
                    {partialReturn.items.map((item) => {
                      const blocked = partialReturnItemBlockerLabel(item.blocker);
                      const inputId = `order-partial-return-${item.orderItemId}`;
                      return (
                        <li data-partial-return-item={item.orderItemId} key={item.orderItemId}>
                          <label htmlFor={inputId}>
                            <span>{item.goodName}{item.variantName ? ` (${item.variantName})` : ''}</span>
                            <span className="money-caption"> 남은 수량 {item.activeQty}개</span>
                          </label>
                          {blocked ? <p className="money-caption">{blocked}</p> : (
                            <input
                              aria-label={`${item.goodName} 반품 수량`}
                              id={inputId}
                              inputMode="numeric"
                              max={item.activeQty}
                              min={0}
                              onChange={(event) => {
                                const value = Number.parseInt(event.target.value || '0', 10);
                                setQuantities((current) => ({ ...current, [item.orderItemId]: Number.isFinite(value) ? Math.min(Math.max(value, 0), item.activeQty) : 0 }));
                              }}
                              type="number"
                              value={quantities[item.orderItemId] ?? 0}
                            />
                          )}
                          {item.returnRestricted ? (
                            <p className="money-caption">반품 제한 상품입니다{item.restrictionReason ? `(${item.restrictionReason})` : ''}. 단순 변심 반품은 담당자 확인 뒤 거절될 수 있고, 하자·오배송은 제한 없이 받습니다.</p>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                ) : null}
                {selectionError ? (
                  <p className="order-cancellation-feedback order-cancellation-feedback--error" role="alert">{selectionError}</p>
                ) : null}
              </fieldset>
            ) : null}

            <fieldset className="order-cancellation-reason">
              <legend>신청 사유</legend>
              {ORDER_WITHDRAWAL_REASON_TYPES.map((value) => (
                <label key={value}>
                  <input
                    checked={reasonType === value}
                    name="order-claim-reason-type"
                    onChange={() => setReasonType(value)}
                    type="radio"
                    value={value}
                  />
                  {ORDER_WITHDRAWAL_REASON_LABELS[value]}
                </label>
              ))}
            </fieldset>

            <div className="order-cancellation-reason" data-order-claim-note={reasonType}>
              <label htmlFor="order-claim-reason-detail">
                {reasonType === 'defect' ? '어떤 문제가 있나요? (필수)' : '남기실 내용 (선택)'}
              </label>
              <textarea
                aria-describedby="order-claim-reason-detail-count"
                aria-invalid={reasonDetailError ? true : undefined}
                id="order-claim-reason-detail"
                maxLength={ORDER_CLAIM_BUYER_NOTE_MAX}
                onChange={(event) => { setReasonDetail(event.target.value); setReasonDetailError(null); }}
                placeholder={reasonType === 'defect'
                  ? '예: 키링 고리가 부러져 왔어요 / 주문한 것과 다른 상품이 왔어요'
                  : '예: 사이즈가 생각과 달라요'}
                rows={3}
                value={reasonDetail}
              />
              <span className="money-caption" id="order-claim-reason-detail-count">{[...reasonDetail].length}/{ORDER_CLAIM_BUYER_NOTE_MAX}</span>
              {reasonDetailError ? (
                <p className="order-cancellation-feedback order-cancellation-feedback--error" role="alert">{reasonDetailError}</p>
              ) : null}
            </div>
            {reasonType === 'defect' ? (
              <p className="money-caption" data-order-claim-defect-notice="">{orderClaimDefectInspectionNotice(claimType === 'exchange' ? 'exchange' : 'return')}</p>
            ) : null}

            {claimType === 'return' ? (
              <RefundAccountFieldset
                error={accountError}
                idPrefix="order-claim"
                intro={virtualAccountRefund
                  ? '가상계좌로 결제한 주문은 이 계좌로 결제대행사가 환불해요. 비워 두면 결제 화면에서 입력한 계좌로 환불하고, 그 계좌도 없으면 주문 상세에서 계좌를 받아요. 입력하신 계좌는 마스킹해 보관하고, 환급 완료 30일 뒤 원문을 파기합니다.'
                  : '결제수단으로 환급하지 못하는 경우에만 사용합니다. 입력하신 계좌는 마스킹해 보관하고, 환급 완료 30일 뒤 원문을 파기합니다.'}
                legend={virtualAccountRefund ? '환급 계좌' : '환불계좌 (선택)'}
                onChange={(next) => { setBankName(next.bankName); setAccountNumber(next.accountNumber); setAccountHolder(next.accountHolder); }}
                value={{ bankName, accountNumber, accountHolder }}
                virtualAccount={virtualAccountRefund}
              />
            ) : null}

            <div>
              <button className="btn btn-ghost" onClick={() => setSubmission('idle')} type="button">
                돌아가기
              </button>
              <button
                className="btn order-cancellation-submit"
                onClick={() => void submit()}
                type="button"
              >
                {ORDER_CLAIM_TYPE_LABELS[claimType]} 신청
              </button>
            </div>
          </div>
        ) : (
          <div aria-atomic="true" aria-live="polite" className="order-cancellation-actions">
            {submission === 'submitting' ? (
              <p className="order-cancellation-feedback" role="status">요청을 접수하고 있어요.</p>
            ) : submission === 'done' ? (
              <p className="order-cancellation-feedback order-cancellation-feedback--success" role="status">
                요청을 접수했습니다. 최신 상태를 불러오고 있어요.
              </p>
            ) : (
              <>
                {submission === 'expired' ? (
                  <p className="order-cancellation-feedback order-cancellation-feedback--error" role="alert">
                    {CLAIM_DEADLINE_MESSAGE}
                  </p>
                ) : null}
                {submission === 'blocked' ? (
                  <p className="order-cancellation-feedback order-cancellation-feedback--error" role="alert">
                    {CLAIM_NOT_AVAILABLE_MESSAGE}
                  </p>
                ) : null}
                {submission === 'partial_blocked' ? (
                  <p className="order-cancellation-feedback order-cancellation-feedback--error" role="alert">
                    {PARTIAL_RETURN_BLOCKED_MESSAGE}
                  </p>
                ) : null}
                {submission === 'error' ? (
                  <p className="order-cancellation-feedback order-cancellation-feedback--error" role="alert">
                    {CLAIM_FAILURE_MESSAGE}
                  </p>
                ) : null}
                <button
                  className="btn btn-ghost order-cancellation-open"
                  onClick={() => setSubmission('form')}
                  type="button"
                >
                  반품·교환 신청
                </button>
              </>
            )}
          </div>
        )
      ) : activeClaim || awaitingTransfer ? null : (
        /* 진행 중인 클레임이 있으면 위 진행 상태·안내가 이미 그 사실을 말한다 — '이미 처리 중인 클레임이 있습니다'를 접수 직후 실패처럼 한 번 더 말하지 않는다(QA2). */
        <p className="order-cancellation-body">
          {blockedReason ?? '반품·교환은 배송이 완료된 뒤에 신청할 수 있습니다.'}
        </p>
      )}
    </section>
  );
}
