begin;

-- 오픈 전 점검(2026-12-01, 발견 T2-F03) — 관리자 홈(/admin)의 판매 집계를 DB에서 한 번에 낸다.
--
-- 왜: 홈은 최근 30일의 주문 상품 줄(order_items, 주문과 inner join)과 결제(payment_summaries)를 1,000행씩 끊어 전부 읽은 뒤
-- 앱에서 더했다. 한 쪽을 읽을 때마다 전체를 정렬해 잘라 내고 줄마다 열람 권한 함수를 불러, 주문 1만 건에서 32~36초가 걸렸고
-- 3만 5천 건에서는 한 번 읽기가 로그인 사용자 질의 제한(8초)에 걸려 판매 단계 건수·결제 현황·판매 성과가 통째로 비었다.
-- 판매 단계 건수도 상태마다 전체 주문을 세면서 줄마다 열람 권한 함수를 불렀다(3만 5천 건에서 상태 하나에 2초).
--
-- 무엇을: 집계만 돌려주는 읽기 함수 public.admin_home_insights 하나와 색인 둘을 더한다. 있던 함수·정책은 바꾸지 않는다.
-- 돌려주는 값은 합계·건수·IP 이름뿐이다. 주문·결제·회원의 낱건이나 개인정보는 없다. 최근 주문 다섯 건과 신규 가입 수는
-- 지금처럼 앱이 따로 읽는다(orders·ticket_orders·public_profiles, admin_profile_signup_counts).
--
-- 숫자의 정의는 옮기기 전 앱(lib/admin/insights.server.ts)과 같다. 기간 경계(KST 자정 기준 창 시작)는 앱이 계산해 넘긴다.
--   · 결제금액·결제 건수: payments 가운데 status = 'paid' 이고 purpose 가 'order'·'ticket' 인 것.
--       이번 기간 = created_at >= p_current_start (끝은 닫지 않는다), 직전 기간 = p_previous_start <= created_at < p_current_start.
--   · 일별 매출: 이번 기간 결제를 KST 날짜로 묶는다. tickets = purpose 'ticket', goods = 그 밖('order'). 결제가 없는 날은 앱이 0으로 채운다.
--   · 판매 단계 건수: 전체 기간 주문을 상태별로 센다(order_status 의 모든 값).
--   · IP별 판매 상위 5: 주문 상태가 paid·confirmed·shipping·delivered·done 이고 주문 생성이 p_current_start 이후인 주문의 상품 줄.
--       IP(good_ip_id_snapshot)별 매출 = 합(qty * unit_price), 주문 수 = 서로 다른 주문 수. 매출 큰 순, 같으면 그 IP의 가장 작은
--       상품 줄 id 순(앱이 줄을 id 순으로 읽어 먼저 만난 IP를 앞에 두던 것과 같다). 이름은 ips.title, 없으면 IP id.
-- 평균 결제액(반올림)과 날짜 칸 채우기는 앱에 그대로 둔다.
--
-- 권한: 홈 요약은 platform.manage 운영자에게만 보인다. 옮기기 전에는 열람 정책이 결제에 sales.manage, 주문·상품 줄에
-- sales.read 를 요구했으므로 세 권한을 모두 확인한다(지금 역할 표에서 platform.manage 를 가진 대표·주매니저는 셋을 다 가진다).
-- 운영자 계약에는 화면 권한(platform.manage) 읽기로 등록한다.

-- 주문일 색인. 홈의 최근 주문 다섯 건(created_at 내림차순)과 IP별 판매의 기간 조건, 주문통합검색의 주문일 조회기간이 쓴다.
create index if not exists orders_created_at_idx on public.orders (created_at);
-- 결제완료 결제의 결제 시각 색인. 홈의 결제금액·건수·일별 매출이 최근 두 기간만 읽게 한다.
create index if not exists payments_paid_created_at_idx on public.payments (created_at) where status = 'paid';

create function public.admin_home_insights(p_previous_start timestamptz, p_current_start timestamptz)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  payment_totals record;
  daily jsonb;
  pipeline jsonb;
  top_ips jsonb;
begin
  if (select auth.uid()) is null
    or not coalesce(public.has_operator_capability('platform.manage', false), false)
    or not coalesce(public.has_operator_capability('sales.manage', false), false)
    or not coalesce(public.has_operator_capability('sales.read', false), false) then
    raise insufficient_privilege using message = 'operator_capability_required';
  end if;
  -- 화면이 쓰는 기간은 1·7·30일이다. 읽는 범위가 끝없이 커지지 않게 한 기간 366일, 직전 기간 시작은 2년 전까지만 받는다.
  if p_previous_start is null or p_current_start is null
    or p_previous_start >= p_current_start
    or p_current_start - p_previous_start > interval '366 days'
    or p_previous_start < statement_timestamp() - interval '732 days' then
    raise invalid_parameter_value using message = 'invalid_home_insights_window';
  end if;

  select
    coalesce(sum(payment.amount) filter (where payment.created_at >= p_current_start), 0)::bigint as current_amount,
    (count(*) filter (where payment.created_at >= p_current_start))::bigint as current_count,
    coalesce(sum(payment.amount) filter (where payment.created_at < p_current_start), 0)::bigint as previous_amount,
    (count(*) filter (where payment.created_at < p_current_start))::bigint as previous_count
  into payment_totals
  from public.payments as payment
  where payment.status = 'paid'
    and payment.purpose in ('order', 'ticket')
    and payment.created_at >= p_previous_start;

  select coalesce(jsonb_agg(jsonb_build_object(
      'date', to_char(bucket.kst_date, 'YYYY-MM-DD'), 'goods', bucket.goods, 'tickets', bucket.tickets
    ) order by bucket.kst_date), '[]'::jsonb)
  into daily
  from (
    select (payment.created_at at time zone 'Asia/Seoul')::date as kst_date,
      coalesce(sum(payment.amount) filter (where payment.purpose <> 'ticket'), 0)::bigint as goods,
      coalesce(sum(payment.amount) filter (where payment.purpose = 'ticket'), 0)::bigint as tickets
    from public.payments as payment
    where payment.status = 'paid'
      and payment.purpose in ('order', 'ticket')
      and payment.created_at >= p_current_start
    group by 1
  ) as bucket;

  select jsonb_object_agg(known.value::text, coalesce(counted.total, 0))
  into pipeline
  from unnest(enum_range(null::public.order_status)) as known(value)
  left join (
    select ordered.status, count(*)::bigint as total from public.orders as ordered group by ordered.status
  ) as counted on counted.status = known.value;

  -- uuid 는 min() 이 없어(PostgreSQL 17) 글자로 바꿔 "C" 정렬로 가장 작은 줄을 고른다. 소문자 16진 표기라 uuid 순서와 같다.
  select coalesce(jsonb_agg(jsonb_build_object(
      'ipId', ranked.ip_id, 'title', coalesce(ip.title, ranked.ip_id), 'revenue', ranked.revenue, 'orderCount', ranked.order_count
    ) order by ranked.revenue desc, ranked.first_item_id), '[]'::jsonb)
  into top_ips
  from (
    select item.good_ip_id_snapshot as ip_id,
      sum(item.qty::bigint * item.unit_price::bigint)::bigint as revenue,
      count(distinct item.order_id)::bigint as order_count,
      min(item.id::text collate "C") as first_item_id
    from public.order_items as item
    join public.orders as ordered on ordered.id = item.order_id
    where ordered.status = any (array['paid', 'confirmed', 'shipping', 'delivered', 'done']::public.order_status[])
      and ordered.created_at >= p_current_start
    group by item.good_ip_id_snapshot
    order by 2 desc, 4
    limit 5
  ) as ranked
  left join public.ips as ip on ip.id = ranked.ip_id;

  return jsonb_build_object(
    'payments', jsonb_build_object(
      'current', jsonb_build_object('amount', payment_totals.current_amount, 'count', payment_totals.current_count),
      'previous', jsonb_build_object('amount', payment_totals.previous_amount, 'count', payment_totals.previous_count)
    ),
    'daily', daily,
    'pipeline', pipeline,
    'topIps', top_ips
  );
end
$$;

-- Supabase default privileges가 새 public 함수에 anon·authenticated·service_role 실행 권한을 붙인다. 모두 거둔 뒤 로그인 사용자에게만 준다
-- (함수 안에서 운영자 권한을 확인한다).
alter function public.admin_home_insights(timestamptz, timestamptz) owner to postgres;
revoke all on function public.admin_home_insights(timestamptz, timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.admin_home_insights(timestamptz, timestamptz) to authenticated;

-- 운영자 계약: 홈 요약 화면과 같은 권한(platform.manage) 읽기.
select private.register_operator_rpc_contract(
  'public.admin_home_insights(timestamp with time zone,timestamp with time zone)'::regprocedure, 'platform.manage', 'read', false);

commit;
