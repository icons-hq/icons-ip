begin;

-- 오픈 전 점검(2026-12-01, 발견 T2-F07·T2-F15) — 주문통합검색의 조회기간과 목록·건수가 주문이 쌓여도 느려지지 않게 한다.
--
-- 왜: 주문통합검색의 목록(admin_search_orders_console → private.admin_search_orders_console_before_numbers)과 상태별 건수
-- (admin_sales_order_counts)는 주문 한 줄마다 private.admin_sales_order_matches를 부르고, 그 함수가 조회기간을 볼 때
-- private.admin_sales_order_date를 두 번 더 부른다. 함수 안에서 부르는 SQL 함수는 바깥 함수가 불릴 때마다 실행 계획을 새로 세워서
-- 주문 한 줄에 약 0.27ms가 든다 — 조회기간에 드는 주문이 몇 건이든 전체 주문 수만큼 걸린다. 주문 35,346건에서 목록 9.7초·건수 9.4초로
-- 로그인 사용자 질의 제한(8초)을 넘어 화면이 열리지 않았다. 조회기간이 없어도 줄마다 함수를 불러 주문 수에 비례해 느려졌다(0.85초).
--
-- 무엇을:
--   1) private.admin_sales_matched_orders(새 함수): 조건에 맞는 주문을 한 번의 질의로 고른다. 조회기준일이 주문·발주확인·발송·배송완료·
--      거래확정일이면 주문의 그 칸을 바로 비교하고(주문일은 색인을 탄다), 결제일이면 주문마다 private.admin_sales_order_date를 한 번만 부른다.
--      검색어가 있을 때만 private.admin_sales_order_matches(검색어 조건의 정의는 그대로 그 함수에 있다)를 부른다.
--   2) 목록과 상태별 건수가 주문 표 전체 대신 1)이 고른 주문에서 시작하게 고친다. 정렬 기준일도 1)이 돌려준 값을 쓴다.
--   3) private.admin_sales_order_matches의 조회기간 비교도 주문의 칸을 바로 보게 고친다(결제일만 예전처럼 함수를 부른다).
--      이 함수에 조회기간을 넘기는 곳은 거래확정 엑셀(private.collect_settled_export_for_date·_for_search)이 남는다.
--   4) public.admin_sales_order_export_size(새 함수): 같은 조건의 주문 수와 엑셀 행 수(주문의 상품 줄 수, 줄이 없으면 1)를 센다.
--      주문 목록 엑셀이 상한(10,000행)을 넘는지 주문을 읽기 전에 알기 위한 것이다. 집계 두 개만 돌려준다.
--
-- 결과는 같다: 어떤 주문이 조건에 맞는지, 정렬 순서, 전체 건수, 상태별 건수 모두 옮기기 전과 같다
-- (supabase/tests/admin_order_search_scale.sql이 옮기기 전 정의를 그대로 적어 맞대어 본다). 시그니처·실행 권한·소유자도 그대로다.
--
-- 방법: 목록·건수·검색 조건 함수는 이미 배포돼 있고 여러 migration이 다시 정의했다. 정의 전체를 다시 쓰지 않고 지금 배포된 정의
-- (pg_get_functiondef)에서 해당 줄만 앵커 치환한다. 앵커가 정확히 한 번 나오지 않으면 실패해 엉뚱한 곳을 고치지 않는다.
-- 주문일 색인(orders_created_at_idx)은 20261201230000에서 만든다.

-- 1) 조건에 맞는 주문 고르기.
--    부르는 쪽이 운영자 권한과 입력값(private.admin_validate_sales_search, 상태 값)을 확인한 뒤 부른다. 앱 롤은 직접 실행할 수 없다.
--    p_status·p_query·p_payment_method는 null이면 그 조건이 없다. p_query는 다듬은 값(앞뒤 공백 제거, 빈 글은 null)을 받는다.
--    basis_at은 조회기준일(p_date_field)의 시각으로 private.admin_sales_order_date(주문, p_date_field)와 같은 값이다.
--    plan_cache_mode: 호출 때마다 넘어온 값으로 계획을 세워야 조회기준일 CASE가 주문의 칸 하나로 접혀 주문일 색인을 탄다.
create function private.admin_sales_matched_orders(
  p_status text, p_from date, p_to date, p_query text, p_field text, p_date_field text, p_payment_method text)
returns table(order_id uuid, order_status public.order_status, basis_at timestamptz)
language plpgsql
stable
security invoker
set search_path = ''
set plan_cache_mode = 'force_custom_plan'
as $$
begin
  return query
  select matched.id, matched.status, matched.basis_at
  from (
    select o.id, o.status,
      case p_date_field
        when 'ordered' then o.created_at
        when 'confirmed' then o.confirmed_at
        when 'shipped' then o.shipped_at
        when 'delivered' then o.delivered_at
        when 'settled' then o.done_at
        when 'paid' then paid.at
      end as basis_at
    from public.orders as o
    -- 결제일은 주문의 칸이 아니다(결제 승인·입금 확인 기록에서 나온다). 정의는 admin_sales_order_date 한 곳에 두고 주문마다 한 번만 부른다.
    left join lateral (
      select private.admin_sales_order_date(o, 'paid') as at where p_date_field = 'paid' offset 0
    ) as paid on true
    where (p_status is null or o.status::text = p_status)
      and (p_payment_method is null or o.payment_method::text = p_payment_method)
      and (p_query is null or private.admin_sales_order_matches(o, null, null, p_query, p_field, p_date_field, null))
  ) as matched
  where (p_from is null or matched.basis_at >= (p_from::timestamp at time zone 'Asia/Seoul'))
    and (p_to is null or matched.basis_at < ((p_to + 1)::timestamp at time zone 'Asia/Seoul'));
end
$$;

-- 앵커 치환 도우미. 짝(앵커, 바꿀 글)을 차례로 적용하고, 앵커가 정확히 한 번 나오지 않으면 멈춘다.
-- create or replace가 소유자·실행 권한·설정을 그대로 두는지도 치환 전후로 확인한다.
create function pg_temp.order_search_patch(fn regprocedure, pairs text[]) returns void language plpgsql as $$
declare
  definition text := pg_get_functiondef(fn);
  before_meta text;
  after_meta text;
  i integer;
begin
  select concat_ws('|', p.proowner::text, coalesce(p.proacl::text, ''), coalesce(p.proconfig::text, ''), p.prosecdef::text, p.provolatile::text,
    p.prolang::text, p.prorettype::text, p.proretset::text, p.proargtypes::text, coalesce(p.proargnames::text, ''))
  into before_meta from pg_proc p where p.oid = fn;
  for i in 1 .. cardinality(pairs) / 2 loop
    if cardinality(string_to_array(definition, pairs[2 * i - 1])) <> 2 then
      raise exception 'unexpected order search function %: anchor % does not appear exactly once', fn, i;
    end if;
    definition := replace(definition, pairs[2 * i - 1], pairs[2 * i]);
  end loop;
  execute definition;
  select concat_ws('|', p.proowner::text, coalesce(p.proacl::text, ''), coalesce(p.proconfig::text, ''), p.prosecdef::text, p.provolatile::text,
    p.prolang::text, p.prorettype::text, p.proretset::text, p.proargtypes::text, coalesce(p.proargnames::text, ''))
  into after_meta from pg_proc p where p.oid = fn;
  if before_meta is distinct from after_meta then
    raise exception 'order search function % changed owner, privileges or settings', fn;
  end if;
end $$;

-- 3) 검색 조건 함수의 조회기간 비교. 바뀌는 곳은 조회기준일을 읽는 두 줄뿐이다: 주문의 칸이면 바로 읽고, 결제일이면 예전처럼 함수를 부른다.
--    검색어·결제수단 조건은 그대로다.
select pg_temp.order_search_patch(
  'private.admin_sales_order_matches(public.orders,date,date,text,text,text,text)'::regprocedure, array[
$old$  and (p_from is null or private.admin_sales_order_date(p_order,p_date_field)>=(p_from::timestamp at time zone 'Asia/Seoul'))
$old$,
$new$  and (p_from is null or (case p_date_field when 'ordered' then (p_order).created_at when 'confirmed' then (p_order).confirmed_at when 'shipped' then (p_order).shipped_at when 'delivered' then (p_order).delivered_at when 'settled' then (p_order).done_at else private.admin_sales_order_date(p_order,p_date_field) end)>=(p_from::timestamp at time zone 'Asia/Seoul'))
$new$,
$old$  and (p_to is null or private.admin_sales_order_date(p_order,p_date_field)<((p_to+1)::timestamp at time zone 'Asia/Seoul'))
$old$,
$new$  and (p_to is null or (case p_date_field when 'ordered' then (p_order).created_at when 'confirmed' then (p_order).confirmed_at when 'shipped' then (p_order).shipped_at when 'delivered' then (p_order).delivered_at when 'settled' then (p_order).done_at else private.admin_sales_order_date(p_order,p_date_field) end)<((p_to+1)::timestamp at time zone 'Asia/Seoul'))
$new$]);

-- 2-가) 목록. 바뀌는 곳은 셋이다: 주문 표 전체 대신 고른 주문에서 시작하고, 고르는 조건(상태·검색·조회기간·결제수단)은 1)로 넘기고,
--       정렬 기준일은 1)이 돌려준 값을 쓴다. 입력 검사·돌려주는 칸·쪽 나눔·나머지 정렬 순서는 그대로다.
select pg_temp.order_search_patch(
  'private.admin_search_orders_console_before_numbers(text,date,date,text,integer,integer,timestamp with time zone,text,text,text,text)'::regprocedure, array[
$old$  from public.orders as orders
  join public.profiles as profile on profile.id = orders.user_id
$old$,
$new$  from private.admin_sales_matched_orders(p_status,p_from,p_to,v_query,v_field,p_date_field,p_payment_method) as matched
  join public.orders as orders on orders.id = matched.order_id
  join public.profiles as profile on profile.id = orders.user_id
$new$,
$old$  where (p_status is null or orders.status::text = p_status)
    and private.admin_sales_order_matches(orders,p_from,p_to,v_query,v_field,p_date_field,p_payment_method)
    and (p_confirmed_before is null or orders.confirmed_at < p_confirmed_before)
$old$,
$new$  where (p_confirmed_before is null or orders.confirmed_at < p_confirmed_before)
$new$,
$old$    case when p_sort='oldest' then private.admin_sales_order_date(orders,p_date_field) end asc nulls last,
    case when p_sort<>'oldest' then private.admin_sales_order_date(orders,p_date_field) end desc nulls last,
$old$,
$new$    case when p_sort='oldest' then matched.basis_at end asc nulls last,
    case when p_sort<>'oldest' then matched.basis_at end desc nulls last,
$new$]);

-- 2-나) 상태별 건수. 바뀌는 곳은 세는 대상뿐이다: 주문 표 전체에 조건 함수를 대던 것을 1)이 고른 주문으로 바꾼다(상태 조건 없이 고른다).
select pg_temp.order_search_patch(
  'public.admin_sales_order_counts(date,date,text,text,text,text)'::regprocedure, array[
$old$ left join (select o.status,count(*) total from public.orders o
  where private.admin_sales_order_matches(o,p_from,p_to,needle,p_field,p_date_field,p_payment_method)
  group by o.status) matched on matched.status=known.value$old$,
$new$ left join (select o.order_status as status,count(*) total
  from private.admin_sales_matched_orders(null,p_from,p_to,needle,p_field,p_date_field,p_payment_method) o
  group by o.order_status) matched on matched.status=known.value$new$]);

drop function pg_temp.order_search_patch(regprocedure, text[]);

-- 4) 주문 목록 엑셀의 크기 미리 세기. 목록(admin_search_orders_console)과 같은 권한·같은 입력 검사·같은 조건이다.
--    orders = 조건에 맞는 주문 수(목록의 전체 건수와 같다), rows = 엑셀 행 수(주문의 상품 줄 수, 상품 줄이 없는 주문은 1행).
create function public.admin_sales_order_export_size(
  p_status text default null, p_from date default null, p_to date default null, p_query text default null,
  p_field text default 'all', p_date_field text default 'ordered', p_payment_method text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_query text := nullif(btrim(coalesce(p_query, '')), '');
  v_field text := coalesce(nullif(btrim(p_field), ''), 'all');
  result jsonb;
begin
  if (select auth.uid()) is null or not coalesce(public.has_operator_capability('sales.read', false), false) then
    raise insufficient_privilege using message = 'operator_capability_required';
  end if;
  if p_status is not null and not exists (
    select 1 from unnest(enum_range(null::public.order_status)) as allowed(value) where allowed.value::text = p_status
  ) then
    raise check_violation using message = 'invalid order status filter';
  end if;
  perform private.admin_validate_sales_search(v_field, p_date_field, 'newest', p_payment_method, p_from, p_to, v_query);

  select jsonb_build_object(
    'orders', count(*),
    'rows', coalesce(sum(greatest(1, (select count(*) from public.order_items as item where item.order_id = matched.order_id))), 0)
  )
  into result
  from private.admin_sales_matched_orders(p_status, p_from, p_to, v_query, v_field, p_date_field, p_payment_method) as matched;
  return result;
end
$$;

-- 봉인. 새 private 함수는 앱 롤이 직접 부르지 못한다(부르는 운영자 함수가 postgres 권한으로 읽는다).
-- 새 public 함수는 Supabase default privileges가 붙인 실행 권한을 모두 거둔 뒤 로그인 사용자에게만 준다(함수 안에서 운영자 권한을 확인한다).
alter function private.admin_sales_matched_orders(text, date, date, text, text, text, text) owner to postgres;
revoke all on function private.admin_sales_matched_orders(text, date, date, text, text, text, text)
  from public, anon, authenticated, service_role;
alter function public.admin_sales_order_export_size(text, date, date, text, text, text, text) owner to postgres;
revoke all on function public.admin_sales_order_export_size(text, date, date, text, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_sales_order_export_size(text, date, date, text, text, text, text) to authenticated;

-- 운영자 계약. 다시 정의한 세 함수는 본문 지문을 재등록하고(권한·구분은 전과 같다), 새 함수 둘을 등록한다
-- (봉인한 뒤에 한다 — 내부 계약의 지문에 실행 권한이 들어간다).
select private.register_operator_internal_contract('private.admin_sales_order_matches(public.orders,date,date,text,text,text,text)'::regprocedure);
select private.register_operator_internal_contract('private.admin_search_orders_console_before_numbers(text,date,date,text,integer,integer,timestamp with time zone,text,text,text,text)'::regprocedure);
select private.register_operator_internal_contract('private.admin_sales_matched_orders(text,date,date,text,text,text,text)'::regprocedure);
do $$
declare fn regprocedure := 'public.admin_sales_order_counts(date,date,text,text,text,text)'::regprocedure; contract record;
begin
  select * into strict contract from private.operator_rpc_contracts r where to_regprocedure(r.signature) = fn;
  perform private.register_operator_rpc_contract(fn, contract.capability, contract.guard_kind, contract.legacy_admin_only);
end $$;
select private.register_operator_rpc_contract('public.admin_sales_order_export_size(text,date,date,text,text,text,text)'::regprocedure, 'sales.read', 'read', false);

commit;
