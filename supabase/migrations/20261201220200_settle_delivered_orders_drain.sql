-- 자동 거래확정(구매확정): 기한이 오래된 주문부터, 남은 건이 없을 때까지 처리한다(2026-11-30 총점검 T2-F11 · T8-F04).
--
-- public.settle_delivered_orders()는 하루 한 번(03:00 KST) 1,000건만, 그것도 고객 id 순으로 집어 들었다. 기한이 지난 배송완료 주문이
-- 하루 1,000건을 넘으면 나머지가 끝없이 밀리고, id가 큰 고객의 주문은 계속 뒤로 밀렸다(evidence/T2/measure/b5-settle.txt — 7,512건 중
-- 1,000건만 확정).
--
-- 1. 집어 드는 순서: 고객 → 기한 → 주문 에서 기한 → 주문 으로 바꾼다(기한이 오래된 주문부터). 한 번에 1,000건, 주문마다 하위 트랜잭션에서
--    기다리지 않고 잠그는 방식(행위자 → 계정 작업 → 프로필 → 주문 → 확정 행), 확정 조건, 확정 이력, 적립금 지급은 그대로다.
--    후보 검사(주문마다 함수 호출)는 기한 순으로 세운 뒤 앞에서부터 1,000건이 찰 때까지만 한다 — 전에는 기한이 지난 주문 전부에 했다.
-- 2. 야간 작업: cron이 함수를 한 번 부르는 대신 프로시저(private.settle_delivered_orders_until_done)를 부른다. 프로시저는
--    1,000건 묶음을 처리할 때마다 커밋하고(묶음마다 잠금을 풀어 결제 · 선물 · 리뷰 경로가 기다리는 시간은 전과 같이 묶음 하나만큼이다)
--    확정한 주문이 없는 묶음이 나오거나 안전 상한(100묶음 = 하루 최대 100,000건)에 닿으면 멈춘다. 시각(매일 03:00 KST)은 그대로다.
--    함수 자체의 시그니처 · 반환값(이번 묶음에서 확정한 건수) · 권한(service_role) · lock_timeout 100ms는 바꾸지 않는다.
-- 3. 켜기 전 미리 읽기(admin_preview_purchase_confirmation_auto): 같은 순서(기한 → 주문)로 늘어놓고 먼저 처리되는 1,000건까지만
--    후보 검사 · 적립금 계산을 한다(조회가 문장 시한에 걸리지 않게 하는 상한은 그대로). 기한 순서에서는 같은 고객의 주문이 떨어져 나오므로
--    고객마다 이용 정지 여부와 적립금 잔액(앞선 주문에서 받을 적립금 반영)을 기억해 둔다. 돌려주는 칸은 그대로이고 뜻만 달라진다:
--    remainingDueCount는 "다음 날로 넘어가는 주문"이 아니라 "같은 날 밤 이어서 처리되는, 이 조회가 세지 않은 주문"이다.
--
-- 거래확정에 따라붙는 일은 주문 상태 트리거가 주문마다 같은 트랜잭션에서 한다(적립금 지급 — 정책이 켜진 주문만, 첫 구매 쿠폰 · 리뷰 자격
-- 정리). 알림 · 메일 · 외부 호출은 없다(주문 상태 알림은 결제 · 배송 시작 · 배송완료에만 있다). 묶음마다 커밋하므로 한 번에 몰려도
-- 한 트랜잭션이 커지지 않는다.
begin;

-- 1. 자동 처리 함수: 지금 정의에서 후보를 고르는 질의만 앵커 치환한다(앵커가 정확히 한 번 나오지 않으면 멈춘다).
--    값싼 조건(배송완료 · 보류 아님 · 미확정 · 기한 지남)으로 고른 주문을 기한 순으로 세운 뒤, 앞에서부터 후보 검사
--    (purchase_confirmation_candidate — 주문마다 함수 호출)를 하며 1,000건이 차면 멈춘다. 전에는 기한이 지난 주문 전부에 후보 검사를 한
--    뒤 정렬해서, 쌓인 주문이 많을수록 묶음 하나가 느려졌다(묶음을 이어서 돌리면 쌓인 건수의 제곱으로 는다).
--    offset 0은 후보 검사가 안쪽 훑기로 내려가 모든 주문에 불리는 것을 막는다.
do $patch$
declare definition text := pg_get_functiondef('public.settle_delivered_orders()'::regprocedure);
  anchor text := $a$ for item in select o.id,o.user_id from public.orders o join private.order_purchase_confirmations pc on pc.order_id=o.id
  where o.status='delivered' and not pc.held and pc.confirmed_at is null and pc.auto_due_at<=clock_timestamp()
   and private.purchase_confirmation_candidate(o.id)
  order by o.user_id,pc.auto_due_at,o.id limit 1000 loop$a$;
begin
  if (length(definition) - length(replace(definition, anchor, ''))) / length(anchor) <> 1 then
    raise exception 'settle_delivered_orders_anchor_changed';
  end if;
  execute replace(definition, anchor, $r$ -- 기한이 오래된 주문부터 집어 든다(2026-12-01). 값싼 조건으로 고른 주문을 기한 순으로 세우고, 앞에서부터 후보 검사를 하며 1,000건이 차면 멈춘다.
 for item in select o.id,o.user_id from (
   select o.id,o.user_id,pc.auto_due_at from public.orders o join private.order_purchase_confirmations pc on pc.order_id=o.id
   where o.status='delivered' and not pc.held and pc.confirmed_at is null and pc.auto_due_at<=clock_timestamp()
   order by pc.auto_due_at,o.id offset 0) o
  where private.purchase_confirmation_candidate(o.id)
  order by o.auto_due_at,o.id limit 1000 loop$r$);
end $patch$;
revoke all on function public.settle_delivered_orders() from public, anon, authenticated, service_role;
grant execute on function public.settle_delivered_orders() to service_role;

-- 2. 야간 작업 프로시저. 묶음마다 커밋해야 하므로 SECURITY DEFINER · SET 절을 달지 않는다(달면 트랜잭션 제어를 쓸 수 없다).
--    cron(postgres)만 부른다. 모든 이름을 스키마까지 적는다.
create procedure private.settle_delivered_orders_until_done(p_max_batches integer default 100)
language plpgsql as $$
declare settled integer; batches integer := 0;
begin
  if p_max_batches is null or p_max_batches not between 1 and 1000 then
    raise invalid_parameter_value using message = 'invalid_settlement_batches';
  end if;
  loop
    settled := public.settle_delivered_orders();
    -- 묶음마다 커밋한다: 이 묶음이 잡은 고객 · 주문 잠금을 풀고, 다음 묶음이 실패해도 여기까지는 남는다.
    commit;
    batches := batches + 1;
    -- 확정한 주문이 없으면 끝이다(남은 것은 지금 확정할 수 없는 주문뿐이다 — 다음 날 다시 본다). 안전 상한에 닿아도 멈춘다.
    exit when settled = 0 or batches >= p_max_batches;
  end loop;
end $$;
revoke all on procedure private.settle_delivered_orders_until_done(integer) from public, anon, authenticated, service_role;

-- cron.schedule은 이름 기준 upsert라 같은 이름의 일정 · 명령을 바꾼다. 시각은 그대로(UTC 18:00 = KST 03:00)다.
select cron.schedule('settle-delivered-orders', '0 18 * * *', 'call private.settle_delivered_orders_until_done()');

-- 3. 켜기 전 미리 읽기. 지금 정의에서 출발했는지 확인한 뒤 다시 정의한다(배포된 본문이 다르면 덮어쓰지 않고 멈춘다).
do $guard$
begin
  if (select md5(p.prosrc) from pg_proc p where p.oid = 'public.admin_preview_purchase_confirmation_auto(integer)'::regprocedure)
    is distinct from '92536ebc5d228d66241901506df03147' then
    raise exception 'admin_preview_purchase_confirmation_auto_definition_changed';
  end if;
end $guard$;

create or replace function public.admin_preview_purchase_confirmation_auto(p_auto_after_days integer) returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  at_value timestamptz := statement_timestamp();
  -- settle_delivered_orders가 한 번에 집어 드는 건수(그 함수의 limit과 같아야 한다 — 스모크가 고정한다).
  -- 야간 작업은 이 묶음을 남은 건이 없을 때까지 이어서 처리하고, 이 조회는 먼저 처리되는 첫 묶음까지만 센다.
  run_limit constant integer := 1000;
  item record;
  ordered record;
  due_total bigint := 0;
  examined bigint := 0;
  slots integer := 0;
  -- 고객별 상태(이용 정지 여부 · 적립금 잔액). 기한 순서에서는 같은 고객의 주문이 이어져 나오지 않는다.
  user_states jsonb := '{}'::jsonb;
  user_state jsonb;
  user_active boolean := false;
  balance jsonb;
  available bigint := 0;
  reserved bigint := 0;
  debt bigint := 0;
  policy jsonb;
  basis bigint;
  earned bigint;
  take bigint;
  order_count integer := 0;
  credit_total bigint := 0;
begin
  if (select auth.uid()) is null or not coalesce(public.has_operator_capability('sales.manage', false), false) then
    raise insufficient_privilege using message = 'operator_capability_required';
  end if;
  if p_auto_after_days is null or p_auto_after_days not between 1 and 36500 then
    raise invalid_parameter_value using message = 'invalid_purchase_confirmation_preview_days';
  end if;

  -- 값싼 조건만으로 고르고 자동 처리와 같은 순서(기한 → 주문)로 늘어놓는다. 전체 건수는 같은 질의가 함께 센다.
  -- 후보 검사(주문마다 함수 호출)는 여기 넣지 않는다 — 넣으면 쌓인 주문 전부에 실행된다.
  for item in
    select due.id, due.user_id, count(*) over () as due_total
    from (
      select o.id, o.user_id,
        coalesce(pc.auto_due_at, o.delivered_at + make_interval(days => p_auto_after_days)) as due_at
      from public.orders o
      left join private.order_purchase_confirmations pc on pc.order_id = o.id
      where o.status = 'delivered'
        and not coalesce(pc.held, false)
        and pc.confirmed_at is null
        and coalesce(pc.auto_due_at, o.delivered_at + make_interval(days => p_auto_after_days)) <= at_value
    ) due
    order by due.due_at, due.id
  loop
    due_total := item.due_total;
    exit when slots >= run_limit;
    examined := examined + 1;
    if not private.purchase_confirmation_candidate(item.id) then continue; end if;
    slots := slots + 1;
    user_state := user_states -> item.user_id::text;
    if user_state is null then
      user_active := exists(select 1 from public.profiles profile where profile.id = item.user_id and profile.suspended_at is null);
      available := 0; reserved := 0; debt := 0;
      if user_active then
        -- 거래확정 때는 만료된 적립금을 먼저 만료시키고 잔액을 본다. 여기서는 만료분을 빼고 읽기만 한다.
        balance := private.store_credit_preview_balance(item.user_id);
        available := (balance->>'available')::bigint;
        reserved := (balance->>'reserved')::bigint;
        debt := (balance->>'debt')::bigint;
      end if;
      user_states := user_states || jsonb_build_object(item.user_id::text,
        jsonb_build_object('active', user_active, 'available', available, 'reserved', reserved, 'debt', debt));
    else
      user_active := (user_state->>'active')::boolean;
      available := (user_state->>'available')::bigint;
      reserved := (user_state->>'reserved')::bigint;
      debt := (user_state->>'debt')::bigint;
    end if;
    if not user_active then continue; end if;
    order_count := order_count + 1;
    select o.total, o.shipping_fee, o.store_credit_policy_snapshot into ordered from public.orders o where o.id = item.id;
    policy := ordered.store_credit_policy_snapshot;
    if policy is null then continue; end if;
    if exists(select 1 from private.store_credit_lots lot where lot.source_order_id = item.id and lot.source_kind = 'order_done') then continue; end if;
    basis := greatest(0, ordered.total - ordered.shipping_fee - private.order_partial_canceled_goods_amount(item.id));
    if basis = 0 then continue; end if;
    earned := case when policy->>'earnKind' = 'rate_bps' then floor(basis::numeric * (policy->>'earnValue')::numeric / 10000)::bigint else (policy->>'earnValue')::bigint end;
    earned := least(earned, (policy->>'earnMaxPerOrder')::bigint);
    earned := least(earned, greatest(0, (policy->>'maxBalance')::bigint - available - reserved) + debt);
    if earned > 0 then
      credit_total := credit_total + earned;
      -- 지급한 적립금은 갚을 적립금부터 상계하고 남은 만큼이 보유액이 된다(issue_store_credit_lot).
      take := least(earned, debt);
      debt := debt - take;
      available := available + earned - take;
      user_states := user_states || jsonb_build_object(item.user_id::text,
        jsonb_build_object('active', true, 'available', available, 'reserved', reserved, 'debt', debt));
    end if;
  end loop;

  return jsonb_build_object(
    'autoAfterDays', p_auto_after_days,
    'orderCount', order_count,
    'storeCreditTotal', credit_total,
    'perRunLimit', run_limit,
    'remainingDueCount', due_total - examined,
    'asOf', at_value
  );
end
$$;
revoke all on function public.admin_preview_purchase_confirmation_auto(integer) from public, anon, authenticated, service_role;
grant execute on function public.admin_preview_purchase_confirmation_auto(integer) to authenticated;

-- 운영자 계약: 다시 정의한 조회의 본문 지문을 재등록한다(권한 · 구분은 전과 같다).
select private.register_operator_rpc_contract('public.admin_preview_purchase_confirmation_auto(integer)'::regprocedure, 'sales.manage', 'read', false);

notify pgrst, 'reload schema';
commit;
