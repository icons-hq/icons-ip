import { expect, it } from 'vitest';
import { adminSubscriptionRow, subscriptionCycle, subscriptionId } from '../../test/fixtures/goods-subscriptions';
import { parseSubscriptionCyclePage } from '../subscriptions/customer';
import { adminSubscriptionsHref, normalizeAdminSubscriptionFilters, parseAdminSubscriptionCyclePage, parseAdminSubscriptionData, parseAdminSubscriptionDetail, parseAdminSubscriptionRow, subscriptionExportRows } from './subscriptions';
it('화면 검색 조건과 페이지를 정규화하고 링크에 같은 조건을 보존한다', () => {
  const filters = normalizeAdminSubscriptionFilters({ state: 'active', query: '  상품 & 가  ', page: '3' });
  expect(filters).toEqual({ state: 'active', query: '상품 & 가', page: 3 });
  expect(new URL(adminSubscriptionsHref(filters, 4), 'https://example.test').searchParams.get('query')).toBe('상품 & 가');
  expect(normalizeAdminSubscriptionFilters({ state: 'bogus', page: '-1' })).toEqual({ state: null, query: '', page: 1 });
});
it('운영 DTO는 주소·카드·binding 원문을 넘기지 않고 금액형 오류를 거절한다', () => {
  expect(parseAdminSubscriptionRow({ ...adminSubscriptionRow, envelope: {}, address: { phone: 'secret' } })).toEqual(adminSubscriptionRow);
  expect(parseAdminSubscriptionRow({ ...adminSubscriptionRow, renewalOnlineTotal: '16000' })).toBeNull();
  expect(parseAdminSubscriptionData({ rows: [adminSubscriptionRow], total: 105, page: 3, pageSize: 50, asOf: adminSubscriptionRow.updatedAt }, { state: null, query: '', page: 2 })).toBeNull();
});
it('파일은 온라인 금액·별도 착불·결제완료 누계의 서로 다른 열을 보존한다', () => {
  const values = subscriptionExportRows([adminSubscriptionRow])[0];
  expect(values.slice(7, 12)).toEqual([16000, 3000, 2, 1, 16000]); expect(values).not.toContain('customerKey');
  expect(String(values[12])).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/); expect(String(values[13])).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
});
/* 회차 줄의 주문번호(고객에게 보이는 번호). 회차 목록은 고객 화면과 같은 DB 함수가 만들어 키가 하나 늘어도 고객 파서는 그대로 읽어야 한다. */
const ORDER_NUMBER = '20261014100010000042';
const rawCycle = { ...subscriptionCycle, orderNumber: ORDER_NUMBER };
const unordered = { ...subscriptionCycle, id: subscriptionId(30), number: 1, orderId: null, orderStatus: null, amount: null, settledAt: null, orderNumber: null };
const rawPage = (rows: unknown[], extra: Record<string, unknown> = {}) => ({ rows, total: rows.length, hasMore: false, nextBeforeNumber: null, ...extra });
it('운영자 회차 목록은 줄마다 주문번호를 더하고 주문이 없는 회차는 null로 둔다', () => {
  const page = parseAdminSubscriptionCyclePage(rawPage([{ ...rawCycle, number: 2 }, unordered]));
  expect(page?.rows.map(row => [row.number, row.orderNumber])).toEqual([[2, ORDER_NUMBER], [1, null]]);
  expect(page?.rows[0]).toEqual({ ...subscriptionCycle, number: 2, orderNumber: ORDER_NUMBER });
  expect(page?.rows[1]).toEqual({ ...unordered }); expect(page).toMatchObject({ total: 2, hasMore: false, nextBeforeNumber: null });
});
it('고객 파서는 주문번호 키가 늘어도 같은 줄을 읽고 그 키를 넘기지 않는다', () => {
  const page = rawPage([rawCycle]);
  const customer = parseSubscriptionCyclePage(page);
  expect(customer?.rows).toEqual([subscriptionCycle]); expect(customer?.rows[0]).not.toHaveProperty('orderNumber');
  expect(parseAdminSubscriptionCyclePage(page)?.rows[0]).toEqual({ ...subscriptionCycle, orderNumber: ORDER_NUMBER });
});
it('주문번호 키가 없는 응답도 줄은 읽고, 주문번호 모양이 아니거나 주문 없는 회차에 번호가 있으면 거절한다', () => {
  const { orderNumber: _removed, ...withoutKey } = rawCycle; void _removed;
  expect(parseAdminSubscriptionCyclePage(rawPage([withoutKey]))?.rows[0]).toEqual({ ...subscriptionCycle, orderNumber: null });
  for (const orderNumber of ['', 'ABC', '1234567', ORDER_NUMBER + '0', subscriptionId(4), 42, {}]) {
    expect(parseAdminSubscriptionCyclePage(rawPage([{ ...rawCycle, orderNumber }])), String(orderNumber)).toBeNull();
  }
  expect(parseAdminSubscriptionCyclePage(rawPage([{ ...unordered, orderNumber: ORDER_NUMBER }]))).toBeNull();
});
it('줄 순서·페이지 규칙은 고객 파서와 같다', () => {
  const older = { ...rawCycle, id: subscriptionId(31), number: 1 }, newer = { ...rawCycle, id: subscriptionId(32), number: 2, orderId: subscriptionId(33) };
  expect(parseAdminSubscriptionCyclePage(rawPage([newer, older], { total: 66, hasMore: true, nextBeforeNumber: 1 }))).not.toBeNull();
  expect(parseAdminSubscriptionCyclePage(rawPage([older, newer]))).toBeNull();
  expect(parseAdminSubscriptionCyclePage(rawPage([newer], { total: 66, hasMore: true, nextBeforeNumber: 5 }))).toBeNull();
  expect(parseAdminSubscriptionCyclePage(rawPage([newer], { hasMore: 'yes' }))).toBeNull();
  expect(parseAdminSubscriptionCyclePage(null)).toBeNull(); expect(parseAdminSubscriptionCyclePage({ rows: 'x' })).toBeNull();
});
it('정기구매 상세는 회차의 주문번호까지 읽는다', () => {
  const detail = parseAdminSubscriptionDetail({ subscription: adminSubscriptionRow, cycles: rawPage([rawCycle]) });
  expect(detail?.cycles.rows[0].orderNumber).toBe(ORDER_NUMBER); expect(detail?.subscription.id).toBe(adminSubscriptionRow.id);
  expect(parseAdminSubscriptionDetail({ subscription: adminSubscriptionRow, cycles: rawPage([{ ...rawCycle, orderNumber: 'bad' }]) })).toBeNull();
  expect(parseAdminSubscriptionDetail({ subscription: { ...adminSubscriptionRow, id: 'x' }, cycles: rawPage([rawCycle]) })).toBeNull();
});
