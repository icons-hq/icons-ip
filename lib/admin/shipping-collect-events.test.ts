import { describe, expect, it } from 'vitest';
import { shippingCollectReceipt, shippingCollectRequest } from '@/test/fixtures/shipping-collect';
import { parseShippingCollectEventReceipt, parseShippingCollectEventRequest, parseShippingCollectObligations, shippingCollectEventReceiptMatches } from './shipping-collect-events';
describe('착불 수납 DTO', () => {
  it('원예정금액·기록금액·수납상태를 독립 보존한다', () => {
    const receipt = shippingCollectReceipt();expect(parseShippingCollectEventReceipt(receipt)).toEqual(receipt);
    expect(shippingCollectEventReceiptMatches(receipt, shippingCollectRequest)).toBe(true);
    expect(parseShippingCollectObligations([receipt.obligation], shippingCollectRequest.orderId)).toHaveLength(1);
  });
  it('다른주문·중복배송건·계약비공개필드와 중복event는 거절한다', () => {
    const receipt = shippingCollectReceipt();
    expect(parseShippingCollectObligations([receipt.obligation], shippingCollectRequest.shipmentId)).toBeNull();
    expect(parseShippingCollectObligations([receipt.obligation, receipt.obligation], shippingCollectRequest.orderId)).toBeNull();
    expect(parseShippingCollectEventReceipt({ ...receipt, obligation: { ...receipt.obligation, contractReference: 'private' } })).toBeNull();
    expect(parseShippingCollectEventReceipt({ ...receipt, obligation: { ...receipt.obligation, events: [...receipt.obligation.events, ...receipt.obligation.events] } })).toBeNull();
  });
  it('정수·미래형태·공백·변경된actor입력은 엄격한 request를 통과하지 못한다', () => {
    expect(parseShippingCollectEventRequest(shippingCollectRequest)).toEqual(shippingCollectRequest);
    for (const patch of [{ amount: 0.1 }, { amount: Number.MAX_SAFE_INTEGER + 1 }, { expectedRevision: 0 }, { reference: ' hidden ' }, { note: '' }, { party: '' }, { event: 'correction' }, { reversesOperationId: shippingCollectRequest.orderId },
      { occurredAt: '2026-02-30T01:00:00Z' }, { expectedActorId: 'bad' }, { futureField: true }]) {
      expect(parseShippingCollectEventRequest({ ...shippingCollectRequest, ...patch })).toBeNull();
    }
  });
  it("'확인한 내용'은 선택이다 — null은 받고 빈 글·공백은 받지 않으며, 수납·반환한 곳과 증빙 번호는 여전히 필수다", () => {
    const blank = { ...shippingCollectRequest, note: null };
    expect(parseShippingCollectEventRequest(blank)).toEqual(blank);
    for (const patch of [{ note: '' }, { note: '  ' }, { note: ' 앞 공백' }, { note: '가'.repeat(1001) }, { note: 7 }, { party: null }, { reference: null }, { reference: '' }]) {
      expect(parseShippingCollectEventRequest({ ...blank, ...patch })).toBeNull();
    }
    /* 글 없이 남긴 기록은 조회 문서의 note가 null로 돌아온다. 보낸 요청(null)과 같아야 같은 저장으로 본다. */
    const receipt = shippingCollectReceipt(); receipt.obligation.events[0].note = null;
    expect(parseShippingCollectEventReceipt(receipt)).toEqual(receipt);
    expect(shippingCollectEventReceiptMatches(receipt, blank)).toBe(true);
    expect(shippingCollectEventReceiptMatches(receipt, shippingCollectRequest)).toBe(false);
    expect(shippingCollectEventReceiptMatches(shippingCollectReceipt(), blank)).toBe(false);
  });
  it('정정 요청은 반대 기록 대상과 금액을 명시한다', () => {
    const request = { ...shippingCollectRequest, event: 'correction', reversesOperationId: shippingCollectRequest.orderId };
    expect(parseShippingCollectEventRequest(request)).toEqual(request);
  });
  it('같은ms의다른microsecond와다른금액·사유를 동일저장으로 인정하지않는다', () => {
    const receipt = shippingCollectReceipt();
    for (const patch of [{ amount: 2251 }, { note: '다른 내용' }, { party: '다른 운송사' }, { reversesOperationId: shippingCollectRequest.orderId }, { occurredAt: '2026-10-14T01:00:00.123457Z' }, { expectedRevision: 2 }]) {
      expect(shippingCollectEventReceiptMatches(receipt, { ...shippingCollectRequest, ...patch })).toBe(false);
    }
  });
});
