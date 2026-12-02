'use client';
import { OrderReshipmentHistory } from '@/components/orders/OrderReshipmentHistory';
import { ClaimContactHistory } from '@/components/claim-contact/ClaimContactHistory';
import { ClaimCollectionPlan } from '@/components/orders/ClaimCollectionPlan';
import { OrderClaimFees } from '@/components/orders/ClaimFeePanel';
import { useCallback, useState } from 'react';
import { reloadGiftClaimAction, requestGiftClaimAction, setGiftRefundAccountAction, withdrawGiftClaimAction } from '@/app/gifts/claim-actions';
import type { GiftClaimContext } from '@/lib/gift-claims';
import { NO_RETURN_PICKUP, returnPickupCollectingNotice, type OrderReturnPickup } from '@/lib/orders/return-pickup';
import { orderClaimDefectInspectionNotice } from '@/lib/orders/claims';
import { GiftRequestFeedback } from './GiftParts';
import { useGiftRequest, useGiftUnsaved } from './useGiftRequest';
import { customerConfirm } from '@/lib/customer-confirm';
const STAGES: Record<string, string> = { requested: '접수', in_review: '확인 중', collecting: '수거 중', collected: '입고 완료', on_hold: '보류', processing: '처리 중', needs_review: '확인 필요', completed: '완료', rejected: '반려', withdrawn: '철회' };
export function GiftClaims({ actorId, orderId, initialContext, returnPickup = NO_RETURN_PICKUP }: { actorId: string; orderId?: string; initialContext: GiftClaimContext; returnPickup?: OrderReturnPickup }) {
  const [context, setContext] = useState(initialContext), [type, setType] = useState<'return' | 'exchange'>('return'), [reason, setReason] = useState<'change_of_mind' | 'defect'>('change_of_mind');
  const [bankName, setBankName] = useState(''), [accountNumber, setAccountNumber] = useState(''), [accountHolder, setAccountHolder] = useState(''), [notice, setNotice] = useState('');
  const lost = useCallback(() => { setContext(previous => ({ ...previous, canRequest: false, claim: null, reshipmentHistory: [], reshipmentParcels: [] })); setBankName(''); setAccountNumber(''); setAccountHolder(''); setNotice(''); }, []);
  const request = useGiftRequest(actorId, lost), claim = context.claim;
  /* 교환 소포(배송 건마다 하나)는 소포 목록이 운송장을 보인다. 같은 클레임의 운송장을 클레임 줄에 한 번 더 싣지 않는다. */
  const parcels = context.reshipmentParcels ?? [], claimParcelShown = claim !== null && parcels.some(parcel => parcel.claimId === claim.id);
  useGiftUnsaved(!request.blocked && Boolean(bankName || accountNumber || accountHolder || request.pending || request.failure?.uncertain));
  return <section><h2>교환·반품 요청</h2>{!request.blocked ? <>
    <p>선물 전체를 기준으로 요청할 수 있어요. 환불금과 사용한 결제 혜택은 보낸 사람에게 돌아가요.</p>
    <OrderReshipmentHistory receipts={context.reshipmentHistory ?? []} parcels={parcels} />
    {orderId ? <OrderClaimFees actorId={actorId} orderId={orderId} /> : null}
    {claim ? <div><p>{({ cancel: '취소', return: '반품', exchange: '교환' })[claim.type]} · {STAGES[claim.stage]}</p>
      {claim.stage === 'collecting' && context.isRecipient && returnPickupCollectingNotice(returnPickup) ? <p data-gift-return-pickup-notice="">{returnPickupCollectingNotice(returnPickup)}</p> : null}
      {claim.reshipTrackingNumber && !claimParcelShown ? <p>교환 상품 {claim.reshipCarrier} · {claim.reshipTrackingNumber}</p> : null}
      {orderId && (claim.type === 'return' || claim.type === 'exchange') ? <>{context.isRecipient ? <ClaimCollectionPlan actorId={actorId} claimId={claim.id} /> : null}<ClaimContactHistory key={claim.id} actorId={actorId} orderId={orderId} claimId={claim.id} /></> : null}
      {claim.canWithdraw ? <button type="button" disabled={request.locked} onClick={async () => {
        const id = crypto.randomUUID(), revision = claim.revision, claimId = claim.id, giftId = context.giftId;
        if (!(await customerConfirm({ title: '진행 중인 요청을 철회할까요?', message: '주문은 유지돼요.', confirmLabel: '요청 철회' }))) return;
        request.run(() => withdrawGiftClaimAction(giftId, claimId, revision, id, actorId), result => { setContext(result.context); setNotice('요청을 철회했습니다.'); });
      }}>요청 철회</button> : null}
      {claim.maskedRefundAccount ? <p>환불계좌 확인됨 · {claim.maskedRefundAccount}</p> : null}
      {claim.refundAccountNeeded ? <form onSubmit={event => {
        event.preventDefault(); const id = crypto.randomUUID(), claimId = claim.id, bank = bankName, number = accountNumber, holder = accountHolder;
        request.run(() => setGiftRefundAccountAction(context.giftId, claimId, bank, number, holder, id, actorId), result => { setContext(result.context); setBankName(''); setAccountNumber(''); setAccountHolder(''); setNotice('환불계좌를 확인했습니다.'); });
      }}><h3>환불계좌 확인 필요</h3><p>계좌로 환불이 필요한 요청이에요. 결제한 분의 계좌를 확인한 뒤 진행해요.</p><fieldset disabled={request.locked}><legend>보낸 사람의 환불계좌</legend>
        <label>은행<input value={bankName} maxLength={40} required autoComplete="off" onChange={event => setBankName(event.target.value)} /></label>
        <label>계좌번호<input value={accountNumber} pattern="[0-9-]{8,30}" maxLength={30} required inputMode="numeric" autoComplete="off" onChange={event => setAccountNumber(event.target.value)} /></label>
        <label>예금주<input value={accountHolder} maxLength={40} required autoComplete="off" onChange={event => setAccountHolder(event.target.value)} /></label><button type="submit">환불계좌 확인</button></fieldset></form> : null}
    </div> : null}
    {context.canRequest ? <form onSubmit={event => { event.preventDefault();
      const id = crypto.randomUUID(), requestedType = type, requestedReason = reason, giftId = context.giftId, label = requestedType === 'return' ? '반품' : '교환';
      void customerConfirm({ title: `${label}을 요청할까요?`, message: '선물 전체에 적용돼요.', confirmLabel: `${label} 요청` }).then(confirmed => {
        if (!confirmed) return;
        request.run(() => requestGiftClaimAction(giftId, requestedType, requestedReason, id, actorId), result => { setContext(result.context); setNotice('요청을 접수했습니다.'); });
      });
    }}><fieldset disabled={request.locked}><legend>배송받은 선물 요청</legend><label>유형<select value={type} onChange={event => setType(event.target.value as typeof type)}><option value="return">반품</option><option value="exchange">교환</option></select></label>
      <label>사유<select value={reason} onChange={event => setReason(event.target.value as typeof reason)}><option value="change_of_mind">단순 변심</option><option value="defect">상품 하자·오배송</option></select></label>
      {reason === 'defect' ? <p data-gift-defect-notice="">{orderClaimDefectInspectionNotice(type)}</p> : null}<button type="submit">요청 접수</button></fieldset></form> : null}
    <button type="button" disabled={request.pending || Boolean(request.failure?.uncertain)} onClick={() => request.recover(() => reloadGiftClaimAction(context.giftId, actorId), result => { setContext(result.context); setNotice('최신 요청 상태를 확인했습니다.'); })}>요청 상태 확인</button>
    {notice ? <p role="status">{notice}</p> : null}</> : null}<GiftRequestFeedback {...request} /></section>;
}
