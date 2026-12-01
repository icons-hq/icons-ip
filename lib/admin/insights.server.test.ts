import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAdminInsights, type AdminInsights } from './insights.server';

interface QueryState {
  head: boolean;
}

type RpcResult = { data: unknown; error: { message: string } | null };

const EMPTY_SALES = {
  payments: { current: { amount: 0, count: 0 }, previous: { amount: 0, count: 0 } },
  daily: [],
  pipeline: { pending: 0, paid: 0, confirmed: 0, shipping: 0, delivered: 0, done: 0, canceled: 0 },
  topIps: [],
};

const mocks = vi.hoisted(() => ({
  fromTables: [] as string[],
  rpcCalls: [] as Array<{ name: string; args: Record<string, unknown> }>,
  profileRows: [{ id: '11111111-1111-4111-8111-111111111111', nickname: '구매자' }],
  ordersError: null as { message: string } | null,
  signups: { data: [{ current_count: '2', previous_count: 1 }], error: null } as RpcResult,
  sales: { data: null, error: null } as RpcResult,
}));

vi.mock('@/lib/supabase/server', () => ({
  createClient: () => ({
    rpc: vi.fn(async (name: string, args: Record<string, unknown>) => {
      mocks.rpcCalls.push({ name, args });
      return name === 'admin_home_insights' ? mocks.sales : mocks.signups;
    }),
    from: (table: string) => {
      mocks.fromTables.push(table);
      const state: QueryState = { head: false };
      const result = () => {
        if (state.head) return { data: null, error: null, count: 0 };
        if (table === 'orders') {
          if (mocks.ordersError) return { data: null, error: mocks.ordersError };
          return {
            data: [{
              id: 'order-1',
              user_id: '11111111-1111-4111-8111-111111111111',
              total: 1000,
              status: 'paid',
              created_at: '2026-07-17T02:00:00.000Z',
            }],
            error: null,
          };
        }
        if (table === 'ticket_orders') {
          return {
            data: [{
              id: 'ticket-order-1',
              user_id: '22222222-2222-4222-8222-222222222222',
              total: 2000,
              status: 'paid',
              created_at: '2026-07-17T01:00:00.000Z',
            }],
            error: null,
          };
        }
        if (table === 'public_profiles') return { data: mocks.profileRows, error: null };
        return { data: [], error: null };
      };
      const query = {
        select: (_columns: string, options?: { head?: boolean }) => {
          state.head = options?.head === true;
          return query;
        },
        eq: () => (state.head ? Promise.resolve(result()) : query),
        in: () => (table === 'public_profiles' ? Promise.resolve(result()) : query),
        gte: () => query,
        lt: () => query,
        order: () => query,
        range: () => Promise.resolve(result()),
        limit: () => Promise.resolve(result()),
      };
      return query;
    },
  }),
}));

const salesCall = () => mocks.rpcCalls.find((call) => call.name === 'admin_home_insights');

describe('getAdminInsights', () => {
  beforeEach(() => {
    mocks.fromTables = [];
    mocks.rpcCalls = [];
    mocks.profileRows = [{ id: '11111111-1111-4111-8111-111111111111', nickname: '구매자' }];
    mocks.ordersError = null;
    mocks.signups = { data: [{ current_count: '2', previous_count: 1 }], error: null };
    mocks.sales = { data: structuredClone(EMPTY_SALES), error: null };
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('가입 집계 RPC와 공개 프로필 닉네임만 사용한다', async () => {
    const result = await getAdminInsights();

    expect(result.signupCount).toEqual({ current: 2, previous: 1 });
    expect(result.recentOrders).toEqual([
      expect.objectContaining({ id: 'order-1', buyerName: '구매자' }),
      expect.objectContaining({ id: 'ticket-order-1', buyerName: 'fan_222222' }),
    ]);
    expect(mocks.fromTables).not.toContain('payments');
  });

  /* 주문 1만 건에서 홈이 30초 넘게 걸리고 3만 5천 건에서 열리지 않던 원인이다(T2-F03): 주문 상품 줄과 결제를 1,000행씩 전부 읽어 앱에서 더했다. */
  it('판매 집계는 DB 집계 한 번으로 받고 주문 상품 줄·결제 줄을 읽지 않는다', async () => {
    await getAdminInsights();

    expect(mocks.rpcCalls.filter((call) => call.name === 'admin_home_insights')).toHaveLength(1);
    expect(mocks.fromTables).not.toContain('order_items');
    expect(mocks.fromTables).not.toContain('payment_summaries');
    /* 판매 단계 건수도 같은 집계에서 온다 — 상태마다 주문을 세는 조회가 없다(orders는 최근 주문 한 번뿐). */
    expect(mocks.fromTables.filter((table) => table === 'orders')).toHaveLength(1);
  });

  it('주문 파이프라인은 사다리 전 단계를 enum 순서대로 낸다', async () => {
    mocks.sales = { data: { ...EMPTY_SALES, pipeline: { canceled: 7, done: 6, delivered: 5, shipping: 4, confirmed: 3, paid: 2, pending: 1 } }, error: null };
    const result = await getAdminInsights();

    expect(result.pipeline).toEqual([
      { status: 'pending', count: 1 },
      { status: 'paid', count: 2 },
      { status: 'confirmed', count: 3 },
      { status: 'shipping', count: 4 },
      { status: 'delivered', count: 5 },
      { status: 'done', count: 6 },
      { status: 'canceled', count: 7 },
    ]);
  });

  it.each([1, 7, 30] as const)('성과 기간 %s일에 맞춰 KST 일별 버킷을 만들고 창 경계를 KST 자정으로 넘긴다', async (days) => {
    /* KST 2026-12-02 00:30 — UTC로는 아직 12-01이다. 날짜 칸과 창 시작이 UTC 날짜로 밀리지 않아야 한다. */
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-01T15:30:00.000Z'));
    const result = await getAdminInsights(days);

    expect(result.dailyRevenue).toHaveLength(days);
    expect(new Set(result.dailyRevenue?.map((row) => row.date)).size).toBe(days);
    expect(result.dailyRevenue?.at(-1)?.date).toBe('2026-12-02');
    const args = salesCall()?.args as { p_current_start: string; p_previous_start: string };
    const dayMs = 24 * 60 * 60 * 1000;
    /* 창 시작 = (오늘 - (일수-1)일)의 KST 자정, 직전 창 시작 = 창 시작 - 일수. */
    expect(Date.parse(args.p_current_start)).toBe(Date.parse('2026-12-01T15:00:00.000Z') - (days - 1) * dayMs);
    expect(Date.parse(args.p_previous_start)).toBe(Date.parse(args.p_current_start) - days * dayMs);
    /* 신규 가입도 같은 창을 쓴다. */
    const signupArgs = mocks.rpcCalls.find((call) => call.name === 'admin_profile_signup_counts')?.args;
    expect(signupArgs).toMatchObject({ target_current_start: args.p_current_start, target_previous_start: args.p_previous_start });
  });

  it('결제가 없는 날은 0으로 채우고, 표시 날짜에 없는 날의 매출은 일별 칸에 넣지 않는다', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-01T03:00:00.000Z'));
    mocks.sales = {
      data: {
        ...EMPTY_SALES,
        payments: { current: { amount: 10_001, count: 3 }, previous: { amount: 500, count: 2 } },
        /* 12-02는 미래 시각 결제다 — 합계에는 들었지만 표시 날짜(11-29 ~ 12-01)에 없다. */
        daily: [{ date: '2026-11-29', goods: 4000, tickets: 1 }, { date: '2026-12-01', goods: 0, tickets: 5000 }, { date: '2026-12-02', goods: 1000, tickets: 0 }],
      },
      error: null,
    };
    const result = await getAdminInsights(7);

    expect(result.dailyRevenue?.slice(-3)).toEqual([
      { date: '2026-11-29', goods: 4000, tickets: 1 },
      { date: '2026-11-30', goods: 0, tickets: 0 },
      { date: '2026-12-01', goods: 0, tickets: 5000 },
    ]);
    expect(result.dailyRevenue?.some((row) => row.date === '2026-12-02')).toBe(false);
    expect(result.revenue).toEqual({ current: 10_001, previous: 500 });
    expect(result.paymentCount).toEqual({ current: 3, previous: 2 });
    /* 평균 결제액은 반올림한다(10,001 / 3 = 3,333.67 → 3,334). 건수가 0이면 0이다. */
    expect(result.avgPayment).toEqual({ current: 3334, previous: 250 });
  });

  it('IP별 판매는 DB가 정한 순서와 값을 그대로 쓴다', async () => {
    const topIps = [
      { ipId: 'ip-b', title: 'B', revenue: 3000, orderCount: 2 },
      { ipId: 'ip-a', title: 'A', revenue: 3000, orderCount: 1 },
      { ipId: 'ip-missing', title: 'ip-missing', revenue: 10, orderCount: 1 },
    ];
    mocks.sales = { data: { ...EMPTY_SALES, topIps }, error: null };

    expect((await getAdminInsights()).topIps).toEqual(topIps);
  });

  /* 한 묶음의 실패가 나머지 칸을 지우지 않는다. 주문 3만 5천 건에서는 집계 하나가 시한에 걸려 판매 단계 건수·결제 현황까지 통째로 비었다. */
  describe('한 묶음을 읽지 못해도 나머지는 보인다', () => {
    const SALES_KEYS = ['revenue', 'paymentCount', 'avgPayment', 'dailyRevenue', 'pipeline', 'topIps'] as const satisfies readonly (keyof AdminInsights)[];

    it('판매 집계 실패: 판매 칸만 비고 신규 가입·최근 주문은 그대로다', async () => {
      mocks.sales = { data: null, error: { message: 'canceling statement due to statement timeout' } };
      const result = await getAdminInsights();

      for (const key of SALES_KEYS) expect(result[key], key).toBeNull();
      expect(result.signupCount).toEqual({ current: 2, previous: 1 });
      expect(result.recentOrders).toHaveLength(2);
    });

    it('가입 집계 오류와 잘못된 집계는 그 칸만 닫힌 상태(null)로 둔다', async () => {
      mocks.signups = { data: [], error: { message: 'private detail' } };
      let result = await getAdminInsights();
      expect(result.signupCount).toBeNull();
      expect(result.revenue).toEqual({ current: 0, previous: 0 });
      expect(result.recentOrders).toHaveLength(2);

      mocks.signups = { data: [{ current_count: 'invalid', previous_count: 1 }], error: null };
      result = await getAdminInsights();
      expect(result.signupCount).toBeNull();
      expect(result.pipeline).toHaveLength(7);
    });

    it('최근 주문 실패: 그 칸만 비고 판매 집계·신규 가입은 그대로다', async () => {
      mocks.ordersError = { message: 'canceling statement due to statement timeout' };
      const result = await getAdminInsights();

      expect(result.recentOrders).toBeNull();
      expect(result.revenue).toEqual({ current: 0, previous: 0 });
      expect(result.signupCount).toEqual({ current: 2, previous: 1 });
    });

    it.each([
      ['빈 응답', null],
      ['상태 하나가 빠진 판매 단계', { ...EMPTY_SALES, pipeline: { pending: 0, paid: 0 } }],
      ['음수 금액', { ...EMPTY_SALES, payments: { current: { amount: -1, count: 0 }, previous: { amount: 0, count: 0 } } }],
      ['글자로 온 건수', { ...EMPTY_SALES, payments: { current: { amount: 0, count: '3' }, previous: { amount: 0, count: 0 } } }],
      ['날짜가 아닌 일별 칸', { ...EMPTY_SALES, daily: [{ date: 'today', goods: 1, tickets: 0 }] }],
      ['여섯 개가 넘는 IP', { ...EMPTY_SALES, topIps: Array.from({ length: 6 }, (_, index) => ({ ipId: `ip-${index}`, title: 'IP', revenue: 1, orderCount: 1 })) }],
      ['이름이 없는 IP', { ...EMPTY_SALES, topIps: [{ ipId: 'ip', revenue: 1, orderCount: 1 }] }],
    ])('모양이 다른 판매 집계(%s)는 값을 지어내지 않고 판매 칸을 비운다', async (_label, data) => {
      mocks.sales = { data, error: null };
      const result = await getAdminInsights();

      for (const key of SALES_KEYS) expect(result[key], key).toBeNull();
      expect(result.signupCount).toEqual({ current: 2, previous: 1 });
    });
  });

  /*
   * 옛 구현(결제·주문 상품 줄을 전부 읽어 앱에서 더하기)과 같은 숫자인지 작은 데이터로 맞댄다.
   * legacyInsights는 옮기기 전 getAdminInsights의 합산 부분을 그대로 가져온 것이다. databaseAggregate는 DB 함수(migration 20261201230000)의
   * 정의를 같은 줄에 적용한 것으로, 실제 SQL이 그 정의대로 세는지는 supabase/tests/admin_home_insights.sql이 실제 DB에서 옛 방식과 맞대어 본다.
   */
  describe('옛 구현과 같은 숫자', () => {
    const DAY_MS = 24 * 60 * 60 * 1000;
    const kst = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' });
    const REVENUE_STATUSES = ['paid', 'confirmed', 'shipping', 'delivered', 'done'];
    interface Payment { purpose: 'order' | 'ticket' | 'wallet' | 'prize_sale'; status: string; amount: number; created_at: string }
    interface Item { id: string; qty: number; unit_price: number; good_ip_id_snapshot: string; order: { id: string; status: string; created_at: string } }

    const NOW = '2026-12-01T16:10:00.000Z'; // KST 12-02 01:10
    /* 창 경계: 1일 창 시작 12-01T15:00Z, 7일 11-25T15:00Z, 30일 11-02T15:00Z. 직전 창 시작: 11-30T15:00Z, 11-18T15:00Z, 10-03T15:00Z. */
    const payments: Payment[] = [
      { purpose: 'order', status: 'paid', amount: 1, created_at: '2026-12-01T15:00:00.000Z' },
      { purpose: 'ticket', status: 'paid', amount: 2, created_at: '2026-12-01T14:59:59.999Z' },
      { purpose: 'order', status: 'paid', amount: 4, created_at: '2026-11-30T15:00:00.000Z' },
      { purpose: 'order', status: 'paid', amount: 8, created_at: '2026-11-30T14:59:59.999Z' },
      { purpose: 'ticket', status: 'paid', amount: 16, created_at: '2026-11-25T15:00:00.000Z' },
      { purpose: 'order', status: 'paid', amount: 32, created_at: '2026-11-25T14:59:59.999Z' },
      { purpose: 'order', status: 'paid', amount: 64, created_at: '2026-11-18T15:00:00.000Z' },
      { purpose: 'ticket', status: 'paid', amount: 128, created_at: '2026-11-18T14:59:59.999Z' },
      { purpose: 'order', status: 'paid', amount: 256, created_at: '2026-11-02T15:00:00.000Z' },
      { purpose: 'ticket', status: 'paid', amount: 512, created_at: '2026-11-02T14:59:59.999Z' },
      { purpose: 'order', status: 'paid', amount: 1024, created_at: '2026-10-03T15:00:00.000Z' },
      { purpose: 'order', status: 'paid', amount: 2048, created_at: '2026-10-03T14:59:59.999Z' },
      { purpose: 'order', status: 'paid', amount: 4096, created_at: '2026-12-02T18:00:00.000Z' }, // 미래
      { purpose: 'ticket', status: 'paid', amount: 8192, created_at: '2026-11-28T03:00:00.000Z' },
      { purpose: 'order', status: 'paid', amount: 16384, created_at: '2026-11-28T04:00:00.000Z' },
      { purpose: 'wallet', status: 'paid', amount: 32768, created_at: '2026-12-01T15:30:00.000Z' },
      { purpose: 'prize_sale', status: 'paid', amount: 65536, created_at: '2026-12-01T15:30:00.000Z' },
      { purpose: 'order', status: 'pending', amount: 131072, created_at: '2026-12-01T15:30:00.000Z' },
      { purpose: 'order', status: 'refunded', amount: 262144, created_at: '2026-12-01T15:30:00.000Z' },
      { purpose: 'order', status: 'paid', amount: 1001, created_at: '2026-12-01T15:40:00.000Z' }, // 평균 결제액이 나누어떨어지지 않게
    ];
    const order = (id: string, status: string, created_at: string) => ({ id, status, created_at });
    const o1 = order('o1', 'paid', '2026-12-01T15:00:00.000Z');
    const o2 = order('o2', 'confirmed', '2026-12-01T14:59:59.999Z');
    const o3 = order('o3', 'shipping', '2026-11-25T15:00:00.000Z');
    const o4 = order('o4', 'delivered', '2026-11-25T14:59:59.999Z');
    const o5 = order('o5', 'done', '2026-11-02T15:00:00.000Z');
    const o6 = order('o6', 'done', '2026-11-02T14:59:59.999Z');
    const o7 = order('o7', 'pending', '2026-12-01T15:01:00.000Z');
    const o8 = order('o8', 'canceled', '2026-12-01T15:02:00.000Z');
    const o9 = order('o9', 'paid', '2026-12-01T15:03:00.000Z');
    /* 상품 줄 id 순서를 IP 이름 순서와 어긋나게 준다 — 매출이 같은 IP는 먼저 만난(상품 줄 id가 가장 작은) IP가 앞이다. */
    const items: Item[] = [
      { id: '05', qty: 1, unit_price: 150, good_ip_id_snapshot: 'ip-g', order: o9 },
      { id: '10', qty: 1, unit_price: 2100, good_ip_id_snapshot: 'ip-d', order: o3 },
      { id: '21', qty: 1, unit_price: 1000, good_ip_id_snapshot: 'ip-a', order: o2 },
      { id: '22', qty: 3, unit_price: 700, good_ip_id_snapshot: 'ip-c', order: o2 },
      { id: '30', qty: 2, unit_price: 1000, good_ip_id_snapshot: 'ip-a', order: o1 },
      { id: '31', qty: 1, unit_price: 500, good_ip_id_snapshot: 'ip-b', order: o1 },
      { id: '32', qty: 1, unit_price: 300, good_ip_id_snapshot: 'ip-a', order: o1 },
      { id: '40', qty: 1, unit_price: 300, good_ip_id_snapshot: 'ip-e', order: o4 },
      { id: '50', qty: 1, unit_price: 200, good_ip_id_snapshot: 'ip-f', order: o5 },
      { id: '51', qty: 1, unit_price: 99999, good_ip_id_snapshot: 'ip-f', order: o6 },
      { id: '60', qty: 1, unit_price: 50000, good_ip_id_snapshot: 'ip-a', order: o7 },
      { id: '61', qty: 1, unit_price: 60000, good_ip_id_snapshot: 'ip-b', order: o8 },
      { id: '70', qty: 1, unit_price: 150, good_ip_id_snapshot: 'ip-e', order: o9 },
    ];
    const orders = [o1, o2, o3, o4, o5, o6, o7, o8, o9];
    const ipTitles = new Map([['ip-a', 'A'], ['ip-b', 'B'], ['ip-c', 'C'], ['ip-d', 'D'], ['ip-e', 'E'], ['ip-f', 'F']]); // ip-g는 이름이 없다

    const windowOf = (days: number) => {
      const now = Date.parse(NOW);
      const dayKeys: string[] = [];
      for (let i = days - 1; i >= 0; i -= 1) dayKeys.push(kst.format(new Date(now - i * DAY_MS)));
      const windowStartMs = Date.parse(`${dayKeys[0]}T00:00:00+09:00`);
      return { dayKeys, windowStartMs, prevWindowStartMs: windowStartMs - days * DAY_MS };
    };

    /** 옮기기 전 getAdminInsights의 합산(결제 메트릭·일별 매출·파이프라인·IP별 매출)을 그대로 옮긴 것. 줄은 옛 조회 조건대로 고른다. */
    function legacyInsights(days: number) {
      const { dayKeys, windowStartMs, prevWindowStartMs } = windowOf(days);
      const paymentRows = payments
        .filter((payment) => payment.status === 'paid' && ['order', 'ticket'].includes(payment.purpose) && Date.parse(payment.created_at) >= prevWindowStartMs)
        .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
      const itemRows = items
        .filter((item) => REVENUE_STATUSES.includes(item.order.status) && Date.parse(item.order.created_at) >= windowStartMs)
        .sort((a, b) => (a.id < b.id ? -1 : 1));

      const revenue = { current: 0, previous: 0 };
      const paymentCount = { current: 0, previous: 0 };
      const dailyBuckets = new Map<string, { goods: number; tickets: number }>(dayKeys.map((key) => [key, { goods: 0, tickets: 0 }]));
      for (const payment of paymentRows) {
        const createdMs = new Date(payment.created_at).getTime();
        const inCurrentWindow = createdMs >= windowStartMs;
        const windowKey = inCurrentWindow ? 'current' : 'previous';
        revenue[windowKey] += payment.amount;
        paymentCount[windowKey] += 1;
        if (inCurrentWindow) {
          const bucket = dailyBuckets.get(kst.format(new Date(createdMs)));
          if (bucket) {
            if (payment.purpose === 'ticket') bucket.tickets += payment.amount;
            else bucket.goods += payment.amount;
          }
        }
      }
      const avgPayment = {
        current: paymentCount.current ? Math.round(revenue.current / paymentCount.current) : 0,
        previous: paymentCount.previous ? Math.round(revenue.previous / paymentCount.previous) : 0,
      };
      const pipeline = (['pending', 'paid', 'confirmed', 'shipping', 'delivered', 'done', 'canceled'] as const)
        .map((status) => ({ status, count: orders.filter((row) => row.status === status).length }));
      const byIp = new Map<string, { revenue: number; orderIds: Set<string> }>();
      for (const item of itemRows) {
        const entry = byIp.get(item.good_ip_id_snapshot) ?? { revenue: 0, orderIds: new Set<string>() };
        entry.revenue += item.qty * item.unit_price;
        entry.orderIds.add(item.order.id);
        byIp.set(item.good_ip_id_snapshot, entry);
      }
      const rankedIps = [...byIp.entries()].sort((a, b) => b[1].revenue - a[1].revenue).slice(0, 5);
      return {
        revenue,
        paymentCount,
        avgPayment,
        dailyRevenue: [...dailyBuckets.entries()].map(([date, bucket]) => ({ date, ...bucket })),
        pipeline,
        topIps: rankedIps.map(([ipId, entry]) => ({ ipId, title: ipTitles.get(ipId) ?? ipId, revenue: entry.revenue, orderCount: entry.orderIds.size })),
      };
    }

    /** DB 함수의 정의를 같은 줄에 적용한 응답. 기간 경계는 앱이 넘긴 값(args)만 쓴다. */
    function databaseAggregate(args: { p_current_start: string; p_previous_start: string }) {
      const currentStart = Date.parse(args.p_current_start);
      const previousStart = Date.parse(args.p_previous_start);
      const paid = payments.filter((payment) => payment.status === 'paid' && (payment.purpose === 'order' || payment.purpose === 'ticket')
        && Date.parse(payment.created_at) >= previousStart);
      const total = (rows: Payment[]) => ({ amount: rows.reduce((sum, row) => sum + row.amount, 0), count: rows.length });
      const current = paid.filter((payment) => Date.parse(payment.created_at) >= currentStart);
      const days = new Map<string, { goods: number; tickets: number }>();
      for (const payment of current) {
        const key = kst.format(new Date(payment.created_at));
        const day = days.get(key) ?? { goods: 0, tickets: 0 };
        if (payment.purpose === 'ticket') day.tickets += payment.amount; else day.goods += payment.amount;
        days.set(key, day);
      }
      const ips = new Map<string, { revenue: number; orders: Set<string>; first: string }>();
      for (const item of items.filter((row) => REVENUE_STATUSES.includes(row.order.status) && Date.parse(row.order.created_at) >= currentStart)) {
        const ip = ips.get(item.good_ip_id_snapshot) ?? { revenue: 0, orders: new Set<string>(), first: item.id };
        ip.revenue += item.qty * item.unit_price;
        ip.orders.add(item.order.id);
        if (item.id < ip.first) ip.first = item.id;
        ips.set(item.good_ip_id_snapshot, ip);
      }
      return {
        payments: { current: total(current), previous: total(paid.filter((payment) => Date.parse(payment.created_at) < currentStart)) },
        daily: [...days.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([date, day]) => ({ date, ...day })),
        pipeline: Object.fromEntries(['pending', 'paid', 'confirmed', 'shipping', 'delivered', 'done', 'canceled']
          .map((status) => [status, orders.filter((row) => row.status === status).length])),
        topIps: [...ips.entries()]
          .sort(([, a], [, b]) => b.revenue - a.revenue || (a.first < b.first ? -1 : 1))
          .slice(0, 5)
          .map(([ipId, ip]) => ({ ipId, title: ipTitles.get(ipId) ?? ipId, revenue: ip.revenue, orderCount: ip.orders.size })),
      };
    }

    it.each([1, 7, 30] as const)('%s일 기간: 매출·결제 건수·평균 결제액·일별 매출·판매 단계 건수·IP별 판매가 옛 구현과 같다', async (days) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(NOW));
      const { windowStartMs, prevWindowStartMs } = windowOf(days);
      const windowArgs = { p_current_start: new Date(windowStartMs).toISOString(), p_previous_start: new Date(prevWindowStartMs).toISOString() };
      mocks.sales = { data: databaseAggregate(windowArgs), error: null };

      const result = await getAdminInsights(days);

      /* 앱이 실제로 넘긴 창이 집계를 만든 창과 같다(다르면 위 집계가 다른 기간의 것이다). */
      expect(salesCall()?.args).toEqual(windowArgs);
      const legacy = legacyInsights(days);
      expect({
        revenue: result.revenue, paymentCount: result.paymentCount, avgPayment: result.avgPayment,
        dailyRevenue: result.dailyRevenue, pipeline: result.pipeline, topIps: result.topIps,
      }).toEqual(legacy);
    });

    it('준비물이 경계를 실제로 가른다(옛 구현의 값)', () => {
      /* 1일: 이번 = 1 + 4096(미래) + 1001, 직전 = 2 + 4. 용도·상태가 다른 결제는 어디에도 없다. */
      expect(legacyInsights(1)).toMatchObject({
        revenue: { current: 5098, previous: 6 }, paymentCount: { current: 3, previous: 2 }, avgPayment: { current: 1699, previous: 3 },
        topIps: [
          { ipId: 'ip-a', title: 'A', revenue: 2300, orderCount: 1 },
          { ipId: 'ip-b', title: 'B', revenue: 500, orderCount: 1 },
          { ipId: 'ip-g', title: 'ip-g', revenue: 150, orderCount: 1 },
          { ipId: 'ip-e', title: 'E', revenue: 150, orderCount: 1 },
        ],
      });
      /* 7일: 매출이 같은 d·c는 상품 줄이 먼저인 d가 앞이고, 여섯 번째 IP(e)는 잘린다. */
      expect(legacyInsights(7).topIps.map((ip) => ip.ipId)).toEqual(['ip-a', 'ip-d', 'ip-c', 'ip-b', 'ip-g']);
      expect(legacyInsights(7).revenue).toEqual({ current: 1 + 2 + 4 + 8 + 16 + 4096 + 8192 + 16384 + 1001, previous: 32 + 64 });
      expect(legacyInsights(30).revenue.previous).toBe(512 + 1024);
    });
  });
});
