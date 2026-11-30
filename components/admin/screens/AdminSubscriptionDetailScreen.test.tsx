import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const request = vi.hoisted(() => ({ blocked: false, locked: false, pending: false, failure: null, retry: vi.fn(), run: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }), usePathname: () => '/admin/sales/subscriptions' }));
vi.mock('@/app/admin/subscription-actions', () => ({ inspectGoodsSubscriptionPaymentAction: vi.fn() }));
vi.mock('@/components/subscriptions/useSubscriptionRequest', () => ({ useSubscriptionRequest: () => request }));
import { AdminSubscriptionDetailScreen } from './AdminSubscriptionDetailScreen';
const ID = 'c00000a3-0000-4000-8000-00000000a301';
/* 회차 줄이 싣는 주문번호(주문 시각 형식 20자리). 운영자가 쓰는 번호는 이것이고 주문 내부 번호(UUID)는 링크 주소에만 있다. */
const ORDER_NUMBER = '20261025123010000042';
const data = { cycles: { rows: [{ id: 'cycle', number: 1, state: 'approved', scheduledAt: '2026-10-25T04:29:00Z', orderId: 'c0000010-0000-4000-8000-000000000042', orderNumber: ORDER_NUMBER, orderStatus: 'paid', amount: 19000, settledAt: null }], total: 1, hasMore: false, nextBeforeNumber: null },
  subscription: { id: ID, ownerId: 'owner', buyerName: '춘식이집사', state: 'paused', revision: 1, createdAt: '2026-10-25T04:29:00Z', updatedAt: '2026-10-25T04:29:00Z', nextRunAt: null, schedule: { unit: 'month', count: 1 }, goodsLabel: '스타포스 강화 스티커 1개', renewalOnlineTotal: 7500, renewalCollectTotal: 0, paidCycleCount: 1, paidOnlineTotal: 19000, reason: 'customer_paused', latestCycle: null } } as never;
const render = () => renderToStaticMarkup(<AdminSubscriptionDetailScreen actorId="actor" canManage data={data} older={false} />);
describe('정기구매 상세', () => {
  beforeEach(() => { request.blocked = false; });
  /* 사람 눈 판정: 구매자·상태·금액이 표 안에 작게 묻혔다. 정기구매에는 운영자가 쓰는 번호가 없다(고객 화면에도 번호가 없다) — 내부 번호는 머리에도 신청 내용에도 적지 않는다. */
  it('머리에 구매자·상태·금액을 먼저 보이고 내부 번호는 적지 않는다', () => {
    const html = render();
    const strip = html.slice(html.indexOf('data-subscription-status-strip'), html.indexOf('</section>'));
    expect(strip).toContain('>춘식이집사<'); expect(strip).toContain('일시정지'); expect(strip).toContain('₩7,500');
    expect(html).not.toContain('신청번호'); expect(html.replace(/<[^>]*>/g, ' ')).not.toContain(ID); expect(html).not.toMatch(/title="[0-9a-f]{8}-[0-9a-f]{4}-/);
  });
  /* 회차 조회가 주문번호를 준다 — 번호가 링크 글자이고, 번호 조각(내부 번호 일부)은 보이지 않는다. */
  it('회차의 주문은 주문번호로 보이고 그 주문 상세로 연결한다', () => {
    const html = render(), orderId = 'c0000010-0000-4000-8000-000000000042', visible = html.replace(/<[^>]*>/g, ' ');
    expect(html).toMatch(new RegExp(`<a[^>]*href="/admin/sales/orders/${orderId}"[^>]*>${ORDER_NUMBER}</a>`));
    expect(html).not.toContain('>주문 상세<'); expect(html).toContain('>주문번호<');
    expect(visible).not.toMatch(/\b[0-9A-Fa-f]{8}\b/); expect(visible).not.toContain(orderId);
  });
  it('주문이 없는 회차는 줄표로 두고, 번호를 못 받은 회차는 주문 상세로 가는 길만 남긴다', () => {
    const named = data as unknown as { cycles: { rows: Record<string, unknown>[] } }, before = named.cycles.rows;
    named.cycles.rows = [{ ...before[0], id: 'no-order', number: 2, orderId: null, orderNumber: null, orderStatus: null, amount: null },
      { ...before[0], id: 'no-number', number: 3, orderId: 'c0000010-0000-4000-8000-000000000043', orderNumber: null }];
    try {
      const html = render();
      expect(html).toMatch(/<a[^>]*href="\/admin\/sales\/orders\/c0000010-0000-4000-8000-000000000043"[^>]*>주문 상세<\/a>/);
      expect(html.match(/\/admin\/sales\/orders\//g)).toHaveLength(1); expect(html).not.toContain(ORDER_NUMBER);
    } finally { named.cycles.rows = before; }
  });
  it('구매자 이름이 비어 있으면 머리와 신청 내용에 회원으로 적는다', () => {
    const named = data as unknown as { subscription: { buyerName: string } }, before = named.subscription.buyerName;
    named.subscription.buyerName = '  ';
    try {
      const html = render(), strip = html.slice(html.indexOf('data-subscription-status-strip'), html.indexOf('</section>'));
      expect(strip).toContain('>회원<'); expect(html).toContain('<dd class="min-w-0 wrap-anywhere">회원</dd>');
    } finally { named.subscription.buyerName = before; }
  });
  it('운영자가 할 일이 없으면 그렇게 말하고, 안내와 버튼을 구역 안에 둔다', () => {
    const html = render();
    expect(html).toContain('운영자가 처리할 일은 없습니다');
    const card = html.slice(html.indexOf('aria-label="신청 내용"'));
    expect(card.indexOf('고객의 동의를 받아')).toBeLessThan(card.indexOf('</section>'));
    expect(html.indexOf('최신 상태 확인')).toBeLessThan(html.indexOf('aria-label="신청 내용"'));
  });
  it('로그인 계정이 바뀌면 머리의 신청 정보와 처리 버튼까지 감춘다', () => {
    request.blocked = true;
    const html = render();
    expect(html).not.toContain(ID); expect(html).not.toContain('춘식이집사'); expect(html).not.toContain('최신 상태 확인');
    expect(html).toContain('정기구매 목록');
  });
});
