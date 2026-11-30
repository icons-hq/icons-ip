import { describe, expect, it } from 'vitest';
import { adminShipmentPackRequest, parseShipmentPackSummary, shipmentPackError } from './shipment-packs';

const pack = { id: '00000000-0000-4000-8000-000000000001', revision: 1, count: 2,
  shipmentIds: ['00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000003'], collectFee: 4000, canRelease: true };

describe('shipment pack summary', () => {
  it('keeps the collect fee for order readers and accepts it blank for dispatch-only operators (1014-084 수령인 정보만)', () => {
    expect(parseShipmentPackSummary(pack)).toEqual(pack);
    expect(parseShipmentPackSummary({ ...pack, collectFee: null })).toEqual({ ...pack, collectFee: null });
  });
  it('still rejects malformed fees and member counts', () => {
    expect(parseShipmentPackSummary({ ...pack, collectFee: -1 })).toBeNull();
    expect(parseShipmentPackSummary({ ...pack, collectFee: '4000' })).toBeNull();
    expect(parseShipmentPackSummary({ ...pack, count: 3 })).toBeNull();
    expect(parseShipmentPackSummary({ ...pack, extra: true })).toBeNull();
  });
});

/* 합포장 이유 칸을 없앴다(2026-11-27). 묶고 푸는 일을 지켜 주는 것은 확인창 한 번이라 어느 배송 건에 무슨 일이 일어나는지를 말한다. */
describe('합포장 묶기·풀기 확인창', () => {
  it('묶기: 대상 배송 건과, 금액이 바뀌지 않는다는 것과, 출고지시를 보내면 풀 수 없다는 것을 말한다', () => {
    const request = adminShipmentPackRequest({ kind: 'create', references: ['2026111230000001', '2026111230000002'] });
    expect(request).toEqual({
      title: '배송 건 2건을 합포장할까요?',
      message: '묶을 배송 건: 2026111230000001, 2026111230000002\n한 상자로 묶으며, 주문 금액·배송비·착불 금액은 바뀌지 않습니다.\n출고지시를 보낸 뒤에는 풀 수 없습니다.',
      confirmLabel: '합포장하기',
      cancelLabel: '돌아가기',
    });
  });
  it('풀기: 풀 배송 건과, 풀고 나면 배송 건마다 운송장을 따로 등록한다는 것을 말한다', () => {
    const request = adminShipmentPackRequest({ kind: 'release', references: ['2026111230000001', '2026111230000002', '2026111230000003'] });
    expect(request.title).toBe('합포장을 해제할까요?');
    expect(request.message.split('\n')).toEqual([
      '풀 배송 건: 2026111230000001, 2026111230000002, 2026111230000003',
      '합포장을 풀어 배송 건마다 따로 포장합니다. 주문 금액·배송비·착불 금액은 바뀌지 않습니다.',
      '푼 뒤에는 배송 건마다 운송장을 따로 등록해야 합니다.',
    ]);
    expect(request).toMatchObject({ confirmLabel: '합포장 해제', cancelLabel: '돌아가기' });
  });
  it('배송 건이 많으면 다섯 건까지 보이고 나머지는 건수로 줄인다', () => {
    const references = Array.from({ length: 7 }, (_, index) => `R${index + 1}`);
    expect(adminShipmentPackRequest({ kind: 'create', references }).message.split('\n')[0]).toBe('묶을 배송 건: R1, R2, R3, R4, R5 외 2건');
    expect(adminShipmentPackRequest({ kind: 'create', references }).title).toBe('배송 건 7건을 합포장할까요?');
    expect(adminShipmentPackRequest({ kind: 'create', references: references.slice(0, 5) }).message.split('\n')[0]).toBe('묶을 배송 건: R1, R2, R3, R4, R5');
  });
  it('이유 칸이 없으므로 확인창도 이유를 말하지 않는다', () => {
    for (const kind of ['create', 'release'] as const) expect(JSON.stringify(adminShipmentPackRequest({ kind, references: ['R1', 'R2'] }))).not.toContain('이유');
  });
});

describe('합포장 오류 안내', () => {
  it('잘못된 요청은 배송 건을 다시 고르라고만 말한다(이유 입력을 요구하지 않는다)', () => {
    expect(shipmentPackError('', '22023')).toBe('배송 건을 다시 골라주세요.');
    expect(shipmentPackError(undefined, '22023')).not.toContain('이유');
  });
});
