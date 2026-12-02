import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
/* password(계좌번호 파일의 비밀번호 창)를 켜고 불렀는지 data-password로 드러내는 대역이다. */
vi.mock('@/components/admin/WorkbookDownloadButton', () => ({ WorkbookDownloadButton: ({ href, label, password }: { href: string; label: string; password?: boolean }) => <a data-password={String(Boolean(password))} href={href}>{label}</a> }));
import { AdminGiftsScreen } from './AdminGiftsScreen';
import { adminGiftRow, giftConsoleId } from '../../../test/fixtures/admin-gifts';
import { normalizeAdminGiftFilters } from '@/lib/admin/gifts';
/* 주문 시각 형식(20자리) 주문번호: 날짜 8 + 시각 4 + 종류 1 + 일련번호 7. */
const ORDER_NUMBER = '20261014100010000042';
it('수락 전 결제 안내·빈 수령인·50/100/200 선택과 검색 전체 파일을 표시한다', () => {
  const html = renderToStaticMarkup(<AdminGiftsScreen data={{ rows: [adminGiftRow], total: 201, page: 1, pageSize: 100,
    asOf: adminGiftRow.createdAt, filters: normalizeAdminGiftFilters({}) }} />);
  expect(html).toContain('받는 사람이 수락한 뒤 보낸 사람이 결제합니다.'); expect(html).toContain('TEST 보낸 사람');
  expect(html).toContain('>수락 전<'); expect(html).toContain('>주문 전<');
  for (const size of [50, 100, 200]) expect(html).toContain(`${size}개씩`);
  /* 목록 수 변경은 GET 폼 제출이다 — kit Button은 type이 없으면 button이 된다. */
  expect(html).toMatch(/<button[^>]*type="submit"[^>]*>적용</);
  expect(html).toMatch(/<button[^>]*type="submit"[^>]*>검색</);
  expect(html).toContain('/api/admin/gifts/export'); expect(html).toContain('page=2');
});
/* 2026-12-02 사용자 결정 "계좌 파일만 유지": 선물 엑셀은 비밀번호 창 없이 바로 받는다. 안내도 기록이 남는다는 말뿐이다. */
it('엑셀은 비밀번호 없이 바로 받고, 현재 검색 조건 전체를 받는다는 안내만 둔다', () => {
  const html = renderToStaticMarkup(<AdminGiftsScreen data={{ rows: [adminGiftRow], total: 201, page: 1, pageSize: 100,
    asOf: adminGiftRow.createdAt, filters: normalizeAdminGiftFilters({}) }} />);
  expect(html).toMatch(/<a data-password="false" href="\/api\/admin\/gifts\/export[^"]*">엑셀 다운로드<\/a>/);
  expect(html).toContain('현재 검색 조건의 전체 선물을 받습니다. 최대 10,000건이며 내려받은 기록이 남습니다.');
  expect(html).not.toContain('비밀번호');
});
it('주문 생성 상태는 결제완료로 표시하지 않고 실제 주문 상세로 연결한다', () => {
  const orderId = giftConsoleId(20), row = { ...adminGiftRow, state: 'ordered' as const, recipientName: 'TEST 받는 사람', orderId, orderNumber: ORDER_NUMBER };
  const html = renderToStaticMarkup(<AdminGiftsScreen data={{ rows: [row], total: 1, page: 1, pageSize: 100,
    asOf: row.createdAt, filters: normalizeAdminGiftFilters({ state: 'all' }) }} />);
  expect(html).toContain(`/admin/sales/orders/${orderId}`); expect(html).toContain('>주문 생성<'); expect(html).toContain('state=all');
});
/* G-01: 선물에는 운영자가 쓰는 번호가 없다. 내부 번호 끝 8자(선물번호)는 번호가 아니라 화면에서 뺀다. 연결 주문은 고객에게 보이는 주문번호를 링크 글자로 쓴다. */
it('선물번호와 번호 조각을 보이지 않고, 연결 주문은 주문번호로 보이며 그 주문 상세로 연결한다', () => {
  const orderId = giftConsoleId(20), row = { ...adminGiftRow, id: giftConsoleId(7), state: 'ordered' as const, recipientName: 'TEST 받는 사람', orderId, orderNumber: ORDER_NUMBER };
  const html = renderToStaticMarkup(<AdminGiftsScreen data={{ rows: [row], total: 1, page: 1, pageSize: 100, asOf: row.createdAt, filters: normalizeAdminGiftFilters({ state: 'all' }) }} />);
  const visible = html.replace(/<[^>]*>/g, ' ');
  expect(html).not.toContain('선물번호'); expect(visible).not.toMatch(/\b[0-9A-Fa-f]{8}\b/);
  expect(html).not.toMatch(/title="[0-9a-f]{8}-[0-9a-f]{4}-/);
  expect(html).toMatch(new RegExp(`<a[^>]*href="/admin/sales/orders/${orderId}"[^>]*>${ORDER_NUMBER}</a>`));
  expect(html).not.toContain('>주문 상세<'); expect(html).toContain('>연결 주문번호<');
  /* 주문 안 내부 번호(UUID)는 링크 주소에만 있고 보이는 글자에는 없다. */
  expect(visible).not.toContain(orderId);
});
it('주문번호를 못 받은 줄도 주문 상세로 가는 길은 남기고, 주문이 없는 선물은 주문 전으로 적는다', () => {
  const orderId = giftConsoleId(21), ordered = { ...adminGiftRow, id: giftConsoleId(8), state: 'ordered' as const, recipientName: 'TEST 받는 사람', orderId, orderNumber: null };
  const html = renderToStaticMarkup(<AdminGiftsScreen data={{ rows: [ordered, adminGiftRow], total: 2, page: 1, pageSize: 100, asOf: ordered.createdAt, filters: normalizeAdminGiftFilters({ state: 'all' }) }} />);
  expect(html).toMatch(new RegExp(`<a[^>]*href="/admin/sales/orders/${orderId}"[^>]*>주문 상세</a>`));
  expect(html).toContain('>주문 전<');
});
/* G-02·G-03: 이름은 모든 상태를 보이는 '선물 내역'이고, 검색 안내는 화면에 보이는 값만 말하며, 메뉴설명은 한 문단이다. */
it('화면 이름은 선물 내역이고 메뉴설명은 한 문단이다', () => {
  const html = renderToStaticMarkup(<AdminGiftsScreen data={{ rows: [adminGiftRow], total: 1, page: 1, pageSize: 100, asOf: adminGiftRow.createdAt, filters: normalizeAdminGiftFilters({}) }} />);
  expect(html).toContain('aria-label="선물 내역"'); expect(html).not.toContain('선물 수락');
  expect(html).toMatch(/id="sales-gifts-query-hint">보낸 사람 · 받는 사람 · 상품</);
  const guide = html.slice(html.indexOf('data-sales-guide'), html.indexOf('</details>', html.indexOf('data-sales-guide')));
  expect(guide.match(/<p>/g)).toHaveLength(1); expect(guide).toContain('연결 주문번호를 눌러 주문 상세에서 봅니다'); expect(guide).not.toContain('[주문 상세]');
});
/* 사람 눈 판정: 전 행이 같은 회색이라 내일 끝나는 건을 찾을 수 없었다. */
it('오늘·내일 끝나는 선물에만 표시를 붙이고 건수를 목록 머리에 적는다', () => {
  const at = (expiresAt: string, index: number) => ({ ...adminGiftRow, id: giftConsoleId(index), expiresAt });
  const asOf = '2026-11-09T06:00:00Z';
  const html = renderToStaticMarkup(<AdminGiftsScreen data={{ rows: [at('2026-11-09T12:00:00Z', 1), at('2026-11-10T06:00:00Z', 2), at('2026-11-14T06:00:00Z', 3)], total: 3, page: 1, pageSize: 100, asOf, filters: normalizeAdminGiftFilters({}) }} />);
  expect(html).toMatch(/data-tone="warning"[^>]*>오늘 종료</);
  expect(html).toMatch(/data-tone="warning"[^>]*>내일 종료</);
  expect(html).toContain('>5일 남음<');
  expect(html).toContain('오늘·내일 종료 2건');
});
