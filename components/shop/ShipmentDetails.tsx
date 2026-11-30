import { formatOrderDateTime } from '@/lib/orders';
import { krw } from '@/lib/format';
import { shipmentStatusLabel, type ShipmentExtraTracking, type ShipmentRecord } from '@/lib/orders/shipments';
import { goodsShipDateLabel } from '@/lib/goods-preorders';
import { DELIVERY_METHOD_LABELS, deliveryFeeRuleNote, deliveryStatusLabel } from '@/lib/shipment-delivery';
import { adminDeliveryStatusLabel, adminShipmentStatusLabel } from '@/lib/admin/shipment-status-labels';
import { ShipmentReceiptConfirmation } from './ShipmentReceiptConfirmation';
import { ShipmentTrackingTimeline } from './ShipmentTrackingTimeline';
import type { GoodsTransactionShippingGroup } from '@/lib/goods-transaction';
import { ShippingChargeDetailsDisplay } from './ShippingChargeDetailsDisplay';
import { shipmentGroupLabel } from '@/lib/fulfillment';
import { commerceReferenceLabel } from '@/lib/commerce-number';

/** 나눠 보낸 상자의 추가 운송장(QNA-019). 주문 상세와 선물 받는 분 화면이 같은 부품을 쓴다. 상자마다 조회 링크를 둔다. */
export function ShipmentExtraTrackings({ extraTrackings, admin = false }: { extraTrackings: readonly ShipmentExtraTracking[]; admin?: boolean }) {
  return <div data-shipment-extra-trackings="">
    <dt>추가 운송장</dt>
    <dd className={admin ? 'flex flex-col items-start' : 'wc-shipment-extra-trackings'}>{extraTrackings.map(extra => extra.trackingUrl
      ? <a aria-label={`${extra.carrierLabel} ${extra.trackingNumber} 배송조회`} href={extra.trackingUrl} key={extra.id} rel="noreferrer" target="_blank">{extra.carrierLabel} {extra.trackingNumber}</a>
      : <span key={extra.id}>{extra.carrierLabel} {extra.trackingNumber}</span>)}
      <small className={admin ? 'text-xs text-muted-foreground' : undefined}>나눠 보낸 상자{extraTrackings.some(extra => extra.trackingUrl) ? ' · 번호를 누르면 배송조회' : ''}</small></dd>
  </div>;
}

export function ShipmentDetails({ shipments, items = [], admin = false, transactionShipping }: {
  shipments: readonly ShipmentRecord[];
  items?: readonly { id: string; goodId?: string; name: string; qty: number; canceledQty?: number; variantName?: string | null; supplySource?: 'stock' | 'preorder'; preorderExpectedShipDate?: string | null }[];
  admin?: boolean;
  transactionShipping?: readonly GoodsTransactionShippingGroup[];
}) {
  const names = Object.fromEntries(items.flatMap(item => item.goodId ? [[item.goodId, item.name]] : []));
  /* 출고지 이름(김포·남양주)은 운영 개념이라 고객 화면에는 내지 않는다(10/14 회의 S7).
     고객은 택배 배송 건의 택배사로 부르고, 택배사를 모르면 '배송 묶음 N'이다(R26).
     어드민은 출고지별로 처리하므로 이름을 그대로 본다. */
  const carriers = shipments.map(shipment => ({ carrierLabel: shipment.delivery === undefined || shipment.delivery?.method === 'parcel' ? shipment.carrierLabel : null }));
  /* 추적 진행의 상자 이름에 쓰는 택배사 이름(대표·추가 운송장이 이미 들고 있는 이름). */
  const carrierLabels: Record<string, string> = Object.fromEntries(shipments.flatMap(shipment => [
    ...(shipment.carrier && shipment.carrierLabel ? [[shipment.carrier, shipment.carrierLabel] as const] : []),
    ...(shipment.extraTrackings ?? []).map(extra => [extra.carrier, extra.carrierLabel] as const),
  ]));
  return <div aria-label="배송 건별 정보" role="group">{shipments.map((shipment, index) => {
    const groupName = admin ? shipment.originName : shipmentGroupLabel(carriers, index);
    const candidates = transactionShipping?.filter(group => group.originId === shipment.originId) ?? [];
    const charge = candidates.length === 1 ? candidates[0] : candidates.find(group => group.components.every(component => items.some(item => item.goodId === component.goodId && shipment.orderItemIds.includes(item.id))));
    /* 어드민은 발송관리·주문 타임라인과 같은 이름(발송 대기 · 배송중 · 배송완료)으로 부른다. 고객 화면의 이름(배송 준비 · 배송 중 · 배송 완료)은 그대로다. */
    const statusLabel = admin
      ? (shipment.delivery ? adminDeliveryStatusLabel(shipment.delivery.method, shipment.status) : adminShipmentStatusLabel(shipment.status))
      : (shipment.delivery ? deliveryStatusLabel(shipment.delivery.method, shipment.status) : shipmentStatusLabel(shipment.status));
    const regional = shipment.regionalShipping;
    return <section className={admin ? 'admin-order-detail__shipment' : 'order-receipt-section wc-shipment-details'} key={shipment.id}>
    <h3>{groupName} · {statusLabel}</h3>
    <dl className={admin ? 'admin-order-detail__facts' : 'order-payment-summary'}>
      <div><dt>배송건번호</dt><dd className="mono">{commerceReferenceLabel(shipment.id, shipment.shipmentNumber)}</dd></div>
      <div><dt>{transactionShipping ? '선불 배송비' : '배송비'}</dt><dd>{krw(shipment.shippingFee)}</dd></div>
      {charge && charge.collectFee > 0 && <div><dt>착불 배송비 · 수령 시 별도</dt><dd>{krw(charge.collectFee)}</dd></div>}
      <div><dt>배송 방식</dt><dd>{shipment.delivery ? DELIVERY_METHOD_LABELS[shipment.delivery.method] : shipment.delivery === undefined ? '택배' : '확인 필요'}</dd></div>
      {shipment.regionalShipping?.regionalFee != null && shipment.regionalShipping.regionMode === 'managed' ? <div>
        <dt>포함된 지역 추가 배송비</dt><dd>{krw(shipment.regionalShipping.regionalFee)}
          {shipment.regionalShipping.regionLabel ? ` · ${shipment.regionalShipping.regionLabel}` : ''}</dd>
      </div> : null}
      {/* 어드민만 보는 줄. 설정의 버전·택배사 영문 값은 운영자가 할 일이 없어 보이지 않는다(화면 규칙 8). */}
      {admin && regional ? <div><dt>주문 당시 지역별 추가배송비</dt><dd>
        {regional.regionMode === 'legacy_base_only' ? '지역표가 없던 때의 주문 · 기본 배송비만 받음'
          : regional.regionMode === 'managed' && regional.regionalContractFee != null
            ? `추가배송비 ${krw(regional.regionalContractFee)} × ${regional.unitCount}${regional.feeUnit === 'per_good' ? '개 상품' : '건'}`
            : '추가배송비 없음'}
      </dd></div> : null}
      {shipment.originalExpectedShipDate ? <div><dt>주문 당시 발송 예정일</dt><dd>{goodsShipDateLabel(shipment.originalExpectedShipDate)}</dd></div> : null}
      {shipment.expectedShipDate && shipment.expectedShipDate !== shipment.originalExpectedShipDate ? <div><dt>변경된 발송 예정일</dt><dd>{goodsShipDateLabel(shipment.expectedShipDate)}</dd></div> : null}
      {admin && shipment.preorderReady === false ? <div><dt>예약 출고 준비</dt><dd>실제 입고 물량 할당과 발송 예정일을 확인해주세요.</dd></div> : null}
      {shipment.delivery?.providerName ? <div><dt>배송 업체·담당</dt><dd>{shipment.delivery.providerName}</dd></div> : null}
      {shipment.delivery === undefined || shipment.delivery?.method === 'parcel' ? <>
        <div><dt>택배사</dt><dd>{shipment.carrierLabel ?? (shipment.status === 'ready' ? '발송 준비 중' : '미등록')}</dd></div>
        <div><dt>운송장번호</dt><dd>{shipment.trackingNumber ?? '미등록'}</dd></div>
        {/* 부피가 큰 상품을 여러 상자로 나눠 보내면 대표 운송장 말고 추가 운송장이 붙는다(QNA-019). 상자마다 조회 링크를 둔다. */}
        {shipment.extraTrackings?.length ? <ShipmentExtraTrackings extraTrackings={shipment.extraTrackings} admin={admin} /> : null}
      </> : null}
      {shipment.shippedAt && shipment.delivery?.method !== 'digital' ? <div><dt>발송일시</dt><dd><time dateTime={shipment.shippedAt}>{formatOrderDateTime(shipment.shippedAt)}</time></dd></div> : null}
      {shipment.deliveredAt ? <div><dt>{shipment.delivery?.method === 'digital' ? '파일 제공 시작일시' : '배송 완료일시'}</dt><dd><time dateTime={shipment.deliveredAt}>{formatOrderDateTime(shipment.deliveredAt)}</time></dd></div> : null}
    </dl>
    {/* 택배 추적 진행(택배사 기록). 추적이 켜져 있고 택배 배송 중·완료인 배송 건만 값이 온다. */}
    {shipment.tracking && (shipment.delivery === undefined || shipment.delivery?.method === 'parcel')
      ? <ShipmentTrackingTimeline timeline={shipment.tracking} admin={admin} carrierLabel={carrier => carrierLabels[carrier] ?? carrier} /> : null}
    {shipment.chargeDetails ? <ShippingChargeDetailsDisplay details={shipment.chargeDetails} names={names} admin={admin} /> : null}
    {shipment.delivery?.policy ? <div className="col" style={{ gap: 8, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
      <p style={{ margin: 0 }}><strong>인계 안내</strong><br />{shipment.delivery.policy.handoffLocation}<br />{shipment.delivery.policy.handoffInstructions}</p>
      <p style={{ margin: 0 }}>연락처: {shipment.delivery.policy.contactName} · {shipment.delivery.policy.contactPhone}</p>
      <p style={{ margin: 0 }}>{shipment.delivery.policy.appointmentInstructions}</p>
      <p style={{ margin: 0 }}>{shipment.delivery.policy.completionInstructions}<br />대리수령: {shipment.delivery.policy.allowDelegate ? '안내 조건에 따라 가능' : '불가'}</p>
      <p style={{ margin: 0 }}>{shipment.delivery.policy.cancellationInstructions}</p>
      <small className="muted">{deliveryFeeRuleNote(shipment.delivery.policy, shipment.delivery.changedBy)}</small>
      {!admin && shipment.delivery.canIssueReceipt ? <ShipmentReceiptConfirmation key={`${shipment.id}:${shipment.delivery.policy.policyId}`} shipmentId={shipment.id} /> : null}
    </div> : null}
    {items.some(item => shipment.orderItemIds.includes(item.id)) ? <ul>{items.filter(item => shipment.orderItemIds.includes(item.id)).map(item => <li key={item.id}>{item.name}{item.variantName ? ` · ${item.variantName}` : ''} × {item.qty}{item.canceledQty ? ` (${item.canceledQty}개 취소됨)` : ''}
      {item.supplySource === 'preorder' ? ` · 예약판매 (${goodsShipDateLabel(item.preorderExpectedShipDate)})` : ''}</li>)}</ul> : null}
    {shipment.trackingUrl && (shipment.delivery === undefined || shipment.delivery?.method === 'parcel') ? <a className={admin ? 'admin-order-detail__link' : 'btn btn-ghost order-tracking-link'} href={shipment.trackingUrl} rel="noreferrer" target="_blank">{admin || shipments.length > 1 ? `${groupName} 배송조회` : '배송조회'}</a> : null}
  </section>; })}</div>;
}
