import 'server-only';

import { kstDay } from '@/lib/admin/kst';
import { createClient } from '@/lib/supabase/server';
import { adminInsightPeriod, type AdminInsightPeriod } from './home-summary';

const DAY_MS = 24 * 60 * 60 * 1000;
const RECENT_ORDER_LIMIT = 5;
/** IP별 판매는 DB 집계(admin_home_insights)가 상위 다섯 개만 돌려준다. */
const TOP_IP_LIMIT = 5;

// 주문 파이프라인 카드의 단계. DB의 order_status enum 순서를 그대로 따른다(#250).
export const ADMIN_ORDER_STATUSES = [
  'pending',
  'paid',
  'confirmed',
  'shipping',
  'delivered',
  'done',
  'canceled',
] as const;
export type AdminOrderStatus = (typeof ADMIN_ORDER_STATUSES)[number];

export interface AdminMetricWindow {
  current: number;
  previous: number;
}

export interface AdminDailyRevenue {
  date: string; // KST YYYY-MM-DD
  goods: number;
  tickets: number;
}

export interface AdminPipelineStage {
  status: AdminOrderStatus;
  count: number;
}

export interface AdminRecentOrder {
  id: string;
  kind: 'good' | 'ticket';
  buyerName: string;
  total: number;
  status: string;
  createdAt: string;
}

export interface AdminTopIp {
  ipId: string;
  title: string;
  revenue: number;
  orderCount: number;
}

/**
 * 홈의 판매 숫자. 판매 집계(매출·결제 건수·평균 결제액·일별 매출·판매 단계 건수·IP별 판매), 신규 가입, 최근 주문을 따로 읽는다.
 * 읽지 못한 묶음의 칸만 null이다 — 한 묶음의 실패가 나머지 칸을 지우지 않는다. null은 0과 다르다(화면은 "확인 필요"로 보인다).
 */
export interface AdminInsights {
  revenue: AdminMetricWindow | null;
  paymentCount: AdminMetricWindow | null;
  avgPayment: AdminMetricWindow | null;
  signupCount: AdminMetricWindow | null;
  dailyRevenue: AdminDailyRevenue[] | null;
  pipeline: AdminPipelineStage[] | null;
  recentOrders: AdminRecentOrder[] | null;
  topIps: AdminTopIp[] | null;
}

type AdminSalesInsights = {
  [Key in 'revenue' | 'paymentCount' | 'avgPayment' | 'dailyRevenue' | 'pipeline' | 'topIps']: NonNullable<AdminInsights[Key]>;
};

interface OrderListRow {
  id: string;
  user_id: string;
  total: number;
  status: string;
  created_at: string;
}

interface PublicProfileRow {
  id: string;
  nickname: string | null;
}

interface SignupCountsRow {
  current_count: number | string;
  previous_count: number | string;
}

type Client = Awaited<ReturnType<typeof createClient>>;

function buyerName(nickname: string | null | undefined, userId: string) {
  return nickname?.trim() || `fan_${userId.slice(0, 6)}`;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
/** DB 집계의 건수·금액. 0 이상의 안전한 정수만 받는다. */
const isAmount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

const INVALID_AGGREGATE = 'Failed to load admin insights sales: invalid aggregate';

/**
 * DB 집계(admin_home_insights) 응답을 화면 값으로 옮긴다. 모양이 조금이라도 다르면 값을 지어내지 않고 실패한다.
 * 일별 매출은 표시 날짜(dayKeys)마다 한 칸이다 — 결제가 없는 날은 0, 표시 날짜에 없는 날은 버린다. 평균 결제액은 반올림한다.
 */
function parseSalesInsights(value: unknown, dayKeys: readonly string[]): AdminSalesInsights {
  if (!isRecord(value) || !isRecord(value.payments) || !Array.isArray(value.daily) || !isRecord(value.pipeline) || !Array.isArray(value.topIps)) {
    throw new Error(INVALID_AGGREGATE);
  }
  const totals = (window: unknown) => {
    if (!isRecord(window) || !isAmount(window.amount) || !isAmount(window.count)) throw new Error(INVALID_AGGREGATE);
    return { amount: window.amount, count: window.count };
  };
  const current = totals(value.payments.current);
  const previous = totals(value.payments.previous);

  const dailyBuckets = new Map<string, { goods: number; tickets: number }>(
    dayKeys.map((key) => [key, { goods: 0, tickets: 0 }]),
  );
  for (const day of value.daily) {
    if (!isRecord(day) || typeof day.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day.date) || !isAmount(day.goods) || !isAmount(day.tickets)) {
      throw new Error(INVALID_AGGREGATE);
    }
    const bucket = dailyBuckets.get(day.date);
    if (bucket) {
      bucket.goods = day.goods;
      bucket.tickets = day.tickets;
    }
  }

  const statusCounts = value.pipeline;
  const pipeline: AdminPipelineStage[] = ADMIN_ORDER_STATUSES.map((status) => {
    const count = statusCounts[status];
    if (!isAmount(count)) throw new Error(INVALID_AGGREGATE);
    return { status, count };
  });

  if (value.topIps.length > TOP_IP_LIMIT) throw new Error(INVALID_AGGREGATE);
  const topIps: AdminTopIp[] = value.topIps.map((ip) => {
    if (!isRecord(ip) || typeof ip.ipId !== 'string' || typeof ip.title !== 'string' || !isAmount(ip.revenue) || !isAmount(ip.orderCount)) {
      throw new Error(INVALID_AGGREGATE);
    }
    return { ipId: ip.ipId, title: ip.title, revenue: ip.revenue, orderCount: ip.orderCount };
  });

  return {
    revenue: { current: current.amount, previous: previous.amount },
    paymentCount: { current: current.count, previous: previous.count },
    avgPayment: {
      current: current.count ? Math.round(current.amount / current.count) : 0,
      previous: previous.count ? Math.round(previous.amount / previous.count) : 0,
    },
    dailyRevenue: [...dailyBuckets.entries()].map(([date, bucket]) => ({ date, ...bucket })),
    pipeline,
    topIps,
  };
}

/**
 * 판매 집계 — 결제(결제완료, 상품·티켓) 합계·건수와 KST 일별 매출, 전체 기간 주문의 상태별 건수, IP별 판매 상위.
 * DB가 한 번에 세어 준다. 주문 상품 줄이나 결제를 앱으로 가져와 더하지 않는다(주문이 쌓이면 홈이 열리지 않았다).
 * 매출에 드는 주문 상태(결제 확정 이후의 모든 단계, #250)와 기간 경계의 정의는 migration 20261201230000에 있다.
 */
async function loadSalesInsights(
  supabase: Client,
  window: { dayKeys: readonly string[]; windowStart: string; prevWindowStart: string },
): Promise<AdminSalesInsights> {
  const { data, error } = await supabase.rpc('admin_home_insights', {
    p_current_start: window.windowStart,
    p_previous_start: window.prevWindowStart,
  });
  if (error) throw new Error(`Failed to load admin insights sales: ${error.message}`);
  return parseSalesInsights(data, window.dayKeys);
}

async function loadSignupCount(
  supabase: Client,
  window: { now: number; windowStart: string; prevWindowStart: string },
): Promise<AdminMetricWindow> {
  const { data, error } = await supabase.rpc('admin_profile_signup_counts', {
    target_current_end: new Date(window.now + 1).toISOString(),
    target_current_start: window.windowStart,
    target_previous_start: window.prevWindowStart,
  });
  if (error) throw new Error(`Failed to count admin profiles: ${error.message}`);
  const signupCounts = (data ?? []) as SignupCountsRow[];
  const signupCount = signupCounts.length === 1 ? signupCounts[0] : null;
  const current = Number(signupCount?.current_count);
  const previous = Number(signupCount?.previous_count);
  if (!Number.isSafeInteger(current) || current < 0 || !Number.isSafeInteger(previous) || previous < 0) {
    throw new Error('Failed to count admin profiles: invalid aggregate');
  }
  return { current, previous };
}

/** 최근 주문(상품 + 티켓 병합). 낱건을 보여 주는 칸이라 집계 함수에 넣지 않고 운영자 세션의 열람 정책으로 읽는다. */
async function loadRecentOrders(supabase: Client): Promise<AdminRecentOrder[]> {
  const [ordersResult, ticketOrdersResult] = await Promise.all([
    supabase
      .from('orders')
      .select('id,user_id,total,status,created_at')
      .order('created_at', { ascending: false })
      .limit(RECENT_ORDER_LIMIT),
    supabase
      .from('ticket_orders')
      .select('id,user_id,total,status,created_at')
      .order('created_at', { ascending: false })
      .limit(RECENT_ORDER_LIMIT),
  ]);
  for (const [label, result] of [
    ['orders', ordersResult],
    ['ticket_orders', ticketOrdersResult],
  ] as const) {
    if (result.error) throw new Error(`Failed to load admin insights ${label}: ${result.error.message}`);
  }

  const goodOrderRows = (ordersResult.data ?? []) as unknown as OrderListRow[];
  const ticketOrderRows = (ticketOrdersResult.data ?? []) as unknown as OrderListRow[];
  const profileIds = [...new Set([...goodOrderRows, ...ticketOrderRows].map((row) => row.user_id))];
  let profileNicknames = new Map<string, string | null>();
  if (profileIds.length) {
    const { data: profiles, error: profilesError } = await supabase
      .from('public_profiles')
      .select('id,nickname')
      .in('id', profileIds);
    if (profilesError) {
      throw new Error(`Failed to load admin insights public_profiles: ${profilesError.message}`);
    }
    profileNicknames = new Map(
      ((profiles ?? []) as PublicProfileRow[]).map((profile) => [profile.id, profile.nickname]),
    );
  }

  const goodOrders = goodOrderRows.map((row) => ({
    id: row.id,
    kind: 'good' as const,
    buyerName: buyerName(profileNicknames.get(row.user_id), row.user_id),
    total: row.total,
    status: row.status,
    createdAt: row.created_at,
  }));
  const ticketOrders = ticketOrderRows.map((row) => ({
    id: row.id,
    kind: 'ticket' as const,
    buyerName: buyerName(profileNicknames.get(row.user_id), row.user_id),
    total: row.total,
    status: row.status,
    createdAt: row.created_at,
  }));
  return [...goodOrders, ...ticketOrders]
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
    .slice(0, RECENT_ORDER_LIMIT);
}

/** 한 묶음을 읽지 못하면 그 묶음만 비운다. 원인은 서버 기록에 남긴다(값·개인정보는 싣지 않는다). */
async function settle<T>(block: string, load: Promise<T>): Promise<T | null> {
  try {
    return await load;
  } catch (error) {
    console.error('[admin-home] 판매 숫자 일부를 읽지 못했습니다.', { block, reason: error instanceof Error ? error.message : 'unknown' });
    return null;
  }
}

export async function getAdminInsights(period: AdminInsightPeriod = 30): Promise<AdminInsights> {
  const supabase = await createClient();
  const now = Date.now();
  const windowDays = adminInsightPeriod(period);

  // 윈도우 경계를 일별 버킷과 같은 KST 자정 기준으로 정렬 — 차트 30일 합계 = 매출 카드
  const dayKeys: string[] = [];
  for (let i = windowDays - 1; i >= 0; i -= 1) {
    dayKeys.push(kstDay(new Date(now - i * DAY_MS)));
  }
  const windowStartMs = Date.parse(`${dayKeys[0]}T00:00:00+09:00`);
  const prevWindowStartMs = windowStartMs - windowDays * DAY_MS;
  const windowStart = new Date(windowStartMs).toISOString();
  const prevWindowStart = new Date(prevWindowStartMs).toISOString();

  const [sales, signupCount, recentOrders] = await Promise.all([
    settle('sales', loadSalesInsights(supabase, { dayKeys, windowStart, prevWindowStart })),
    settle('signups', loadSignupCount(supabase, { now, windowStart, prevWindowStart })),
    settle('recent-orders', loadRecentOrders(supabase)),
  ]);

  return {
    revenue: sales?.revenue ?? null,
    paymentCount: sales?.paymentCount ?? null,
    avgPayment: sales?.avgPayment ?? null,
    signupCount,
    dailyRevenue: sales?.dailyRevenue ?? null,
    pipeline: sales?.pipeline ?? null,
    recentOrders,
    topIps: sales?.topIps ?? null,
  };
}
