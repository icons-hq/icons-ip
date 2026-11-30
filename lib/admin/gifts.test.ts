import { expect, it } from 'vitest';
import { adminGiftRow, giftConsoleId } from '../../test/fixtures/admin-gifts';
import { adminGiftsHref, adminGiftsQuery, normalizeAdminGiftFilters, parseAdminGiftData, parseAdminGiftRow, giftExportRows } from './gifts';
it('기본 수락 대기·100개와 전체 상태 및 50/200개 조건을 페이지 링크에 보존한다', () => {
  expect(normalizeAdminGiftFilters({})).toEqual({ state: 'awaiting_acceptance', query: '', page: 1, pageSize: 100 });
  const filters = normalizeAdminGiftFilters({ state: 'all', query: '  TEST & 선물  ', page: '3', pageSize: '200' });
  const query = new URL(adminGiftsHref(filters, 4), 'https://example.test').searchParams;
  expect(Object.fromEntries(query)).toEqual({ state: 'all', query: 'TEST & 선물', pageSize: '200', page: '4' });
  expect(Object.fromEntries(adminGiftsQuery(filters, false))).toEqual({ state: 'all', query: 'TEST & 선물' });
  expect(normalizeAdminGiftFilters({ state: 'invalid', page: '-1', pageSize: '10000' })).toEqual(normalizeAdminGiftFilters({}));
});
it('DTO는 raw 개인정보·메시지·직접입력 내용·링크 토큰·금액을 전파하지 않는다', () => {
  const parsed = parseAdminGiftRow({ ...adminGiftRow, address: { phone: 'CANARY' }, message: 'CANARY', inputValues: 'CANARY', token: 'CANARY', total: 10000 });
  expect(parsed).toEqual(adminGiftRow); expect(JSON.stringify(giftExportRows([parsed!]))).not.toContain('CANARY');
  expect(giftExportRows([parsed!])[0].slice(6, 9)).toEqual(['2026-10-14 10:00', '2026-10-21 10:00', '']);
  expect(parseAdminGiftRow({ ...adminGiftRow, quantity: '2' })).toBeNull();
  expect(parseAdminGiftRow({ ...adminGiftRow, state: 'ordered' })).toBeNull();
  expect(parseAdminGiftRow({ ...adminGiftRow, expiresAt: 'unknown' })).toBeNull();
});
it('다른 페이지/표시 개수 응답과 불완전한 행은 전체 목록으로 오인하지 않는다', () => {
  const filters = normalizeAdminGiftFilters({ page: '2', pageSize: '50' });
  const data = { rows: [adminGiftRow], total: 105, page: 2, pageSize: 50, asOf: adminGiftRow.createdAt };
  expect(parseAdminGiftData(data, filters)?.total).toBe(105);
  expect(parseAdminGiftData({ ...data, page: 1 }, filters)).toBeNull();
  expect(parseAdminGiftData({ ...data, pageSize: 100 }, filters)).toBeNull();
  expect(parseAdminGiftData({ ...data, rows: [{ ...adminGiftRow, id: 'wrong' }] }, filters)).toBeNull();
});
/* 연결 주문의 주문번호(고객에게 보이는 번호). 번호가 있는 줄은 주문이 있는 줄뿐이고, 엑셀의 연결 주문 열도 이 번호다(내부 번호가 아니다). */
const ORDER_NUMBER = '20261014100010000042';
const orderedRow = { ...adminGiftRow, state: 'ordered' as const, recipientName: 'TEST 받는 사람', orderId: giftConsoleId(20), orderNumber: ORDER_NUMBER };
it('주문이 연결된 선물은 주문번호를 싣고, 주문이 없으면 null이다', () => {
  expect(parseAdminGiftRow(orderedRow)?.orderNumber).toBe(ORDER_NUMBER);
  expect(parseAdminGiftRow(adminGiftRow)?.orderNumber).toBeNull();
  /* 16자리 옛 형식 주문번호도 주문번호다. */
  expect(parseAdminGiftRow({ ...orderedRow, orderNumber: '2026101410000042' })?.orderNumber).toBe('2026101410000042');
});
it('주문번호 키가 없는 응답도 줄은 읽고 번호만 비운다 — 화면은 링크 글자를 돌려 말한다', () => {
  const { orderNumber: _removed, ...withoutKey } = orderedRow; void _removed;
  expect(parseAdminGiftRow(withoutKey)).toEqual({ ...orderedRow, orderNumber: null });
});
it('주문번호 모양이 아니거나 주문이 없는 줄에 번호가 있으면 줄을 거절한다', () => {
  for (const orderNumber of ['', 'ABC', '1234567', ORDER_NUMBER + '0', `${ORDER_NUMBER.slice(0, 12)}2${ORDER_NUMBER.slice(13)}`, 20261014100010000042, {}]) {
    expect(parseAdminGiftRow({ ...orderedRow, orderNumber }), String(orderNumber)).toBeNull();
  }
  expect(parseAdminGiftRow({ ...adminGiftRow, orderNumber: ORDER_NUMBER })).toBeNull();
});
it('엑셀의 연결 주문 열은 주문번호이고, 주문이 없으면 비어 있다', () => {
  const [ordered, waiting] = giftExportRows([orderedRow, adminGiftRow]);
  expect(ordered[9]).toBe(ORDER_NUMBER); expect(waiting[9]).toBeNull();
  expect(JSON.stringify(giftExportRows([orderedRow]))).not.toContain(giftConsoleId(20));
});
