-- 예약판매 중인 옵션의 재고수량을 운영자가 고치면, 재고수량을 따라가던 예약 물량도 함께 바뀐다 (2026-12-02 MD 문의).
--
-- 무엇이 문제였나
--   예약판매가 걸린 옵션은 재고수량이 아니라 예약 물량(goods_preorder_policies.capacity_qty)에서 이미 받은 예약 주문을 뺀 수만큼
--   팔린다(private.resolve_goods_variant_supply). 2026-11-19 결정으로 MD는 재고수량 하나만 입력하고 예약 물량은 그 값을 따라가지만,
--   그것은 예약을 저장하는 순간까지였다. 저장한 예약은 불변(guard_preorder_policy)이라, 그 뒤 상품 목록·옵션별 재고 창·상품 편집에서
--   재고수량을 고쳐도 예약 물량은 그대로 남았다. 12/2 운영: 랜덤 봉제 인형 키링 재고 1,916→956에도 예약 물량 1,916(판매 가능
--   1,772, 입고 때 부족), 랜덤 인형 키링 세트 358→478에도 예약 물량 358(판매 가능 127).
--
-- 무엇을 바꾸나
--   1. 운영자가 재고수량을 바꾸는 두 경로(admin_adjust_stock, private.save_goods_options)에서, 그 옵션에 걸린 예약이 접수 중(또는
--      접수 예정, state='active')이고 예약 물량이 재고수량을 따라가던 예약이면 예약 물량을 새 재고수량에 맞춘다.
--      따라가던 예약 = 예약 물량이 재고수량 + 입고 확인 수량과 같다(11/19 '예약 물량 = 재고수량'. 입고 확인은 재고만 빼고 물량은
--      그대로라 그만큼 더한다). 새 예약 물량 = 새 재고수량 + 입고 확인 수량.
--   2. 재고를 0으로 두고 예약 물량을 직접 넣은 예약처럼 따라가지 않던 예약은 그대로 둔다 — 입고 때 실물을 재고 조정으로 더해도
--      예약 물량이 늘어 더 팔리면 안 된다(supabase/tests/goods_preorders.sql의 실입고 흐름).
--   3. 이미 받은 예약 주문(풀리지 않은 예약, 결제 대기 포함)보다 적게 줄여도 예약 물량은 새 재고수량 그대로다(받은 예약보다
--      작을 수 있다). 남은 수량은 goods_preorder_remaining이 0 아래로 내리지 않으므로 더 팔지 않고, 결제 대기 예약이 풀려도
--      새 재고수량까지만 판다 — 받은 수량에 멈춰 두면 예약이 풀릴 때 그만큼 다시 팔렸다(PR #805 리뷰). 모자란 실물은 입고 확인 때
--      그대로 드러난다(admin_allocate_goods_preorders의 preorder_physical_stock_shortfall).
--   4. 그래서 예약 물량 0을 허용한다(재고를 0으로 줄인 경우). 새 예약 저장은 지금처럼 1 이상만 받는다.
--   5. 불변 트리거는 이 경로(트랜잭션 로컬 설정 private.preorder_capacity_follow = 그 정책 id)에서 접수 중 정책의 예약 물량만 바꾸게
--      허용한다. 일정·상태·승인 기록은 지금처럼 바꿀 수 없다. revision은 올리지 않는다 — 결제 중인 고객의 주문 스냅숏(정책 revision)이
--      깨지지 않게 하고, 남은 수량은 예약을 잡을 때 다시 센다(reserve_goods_preorder_item).
--   6. 옮길 때마다 감사 기록 admin.good.preorder_capacity_followed를 남긴다(재고 조정 기록의 diff는 재요청 판정에 쓰여 건드리지 않는다).
--
-- 바꾸지 않는 것
--   입고 확인(admin_allocate_goods_preorders)·취소 복원·재고 실사(admin_apply_stock_reconcile)·묶음 전환은 실물 재고 흐름이라
--   예약 물량을 옮기지 않는다. 중지한 예약(state='stopped')도 옮기지 않는다.
--
-- 잠금 순서: 상품 행 → 옵션 행 → 예약 정책 행. 주문 생성도 상품 행을 먼저 잠그므로(20261201200000) 교착이 없다.

begin;

-- ---------------------------------------------------------------------------
-- 1. 예약 물량 0 허용(옮긴 결과만 0이 될 수 있다. 저장 RPC는 1 이상만 받는다).
-- ---------------------------------------------------------------------------
alter table private.goods_preorder_policies drop constraint goods_preorder_policies_capacity_qty_check;
alter table private.goods_preorder_policies add constraint goods_preorder_policies_capacity_qty_check check (capacity_qty >= 0);

-- ---------------------------------------------------------------------------
-- 2. 불변 트리거: 재고 따라가기 경로에서만 접수 중 정책의 예약 물량 변경을 허용한다.
-- ---------------------------------------------------------------------------
create or replace function private.guard_preorder_policy()
 returns trigger
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  capacity_follows_stock boolean := old.state = 'active' and new.state = 'active'
    and coalesce(pg_catalog.current_setting('private.preorder_capacity_follow', true), '') = old.id::text;
begin
  if new.id<>old.id or new.variant_id<>old.variant_id or new.created_at<>old.created_at or new.created_by<>old.created_by then
    raise check_violation using message='preorder_policy_identity_immutable';
  end if;
  if old.state<>'draft' and ((new.capacity_qty is distinct from old.capacity_qty and not capacity_follows_stock)
    or new.starts_at is distinct from old.starts_at
    or new.ends_at is distinct from old.ends_at or new.expected_ship_date is distinct from old.expected_ship_date
    or new.approval_reference is distinct from old.approval_reference or new.activated_at is distinct from old.activated_at
    or new.activated_by is distinct from old.activated_by or (new.state<>old.state and not (old.state='active' and new.state='stopped'))) then
    raise check_violation using message='preorder_policy_immutable';
  end if;
  return new;
end $function$;

-- ---------------------------------------------------------------------------
-- 3. 재고수량 변경을 접수 중이고 재고를 따라가던 예약 물량에 옮긴다. 호출하는 쪽이 상품·옵션 행을 이미 잠그고 재고를 바꾼 뒤 부른다.
-- ---------------------------------------------------------------------------
create function private.follow_goods_preorder_capacity(p_good_id text, p_variant_id uuid, p_stock_delta bigint, p_actor uuid, p_source text)
 returns void
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  policy private.goods_preorder_policies;
  stock_after bigint;
  stock_before bigint;
  sold_qty bigint;
  allocated_qty bigint;
  next_capacity bigint;
begin
  if p_stock_delta is null or p_stock_delta = 0 then return; end if;
  select policy_row.* into policy
  from public.goods_variants as variant
  join private.goods_preorder_policies as policy_row on policy_row.id = variant.preorder_policy_id and policy_row.variant_id = variant.id
  where variant.id = p_variant_id and variant.good_id = p_good_id
  for update of policy_row;
  if not found or policy.state <> 'active' then return; end if;
  select stock_qty into stock_after from public.goods_variants where id = p_variant_id;
  stock_before := stock_after - p_stock_delta;
  -- 받은 예약: 결제 대기·결제 완료·입고 확인 모두 물량을 쓴다(풀린 예약만 뺀다) — goods_preorder_remaining과 같은 기준. 감사 기록용.
  -- 입고 확인 수량: 재고에서 빠졌지만 물량은 그대로인 수량(환불로 재고가 돌아온 'returned'는 뺀다).
  select coalesce(sum(reservation.qty::bigint) filter (where reservation.state <> 'released'), 0),
         coalesce(sum(reservation.qty::bigint) filter (where reservation.state = 'allocated'), 0)
    into sold_qty, allocated_qty
  from private.goods_preorder_reservations as reservation
  where reservation.policy_id = policy.id;
  -- 예약 물량이 재고수량을 따라가던 예약만 옮긴다. 재고 0으로 두고 물량만 넣은 예약은 입고 때 재고를 더해도 물량이 그대로다.
  if policy.capacity_qty <> stock_before + allocated_qty then return; end if;
  -- 받은 예약보다 작아도 그대로 둔다: 남은 수량은 0에서 멈추고, 결제 대기 예약이 풀려도 새 재고수량까지만 판다.
  next_capacity := stock_after + allocated_qty;
  if next_capacity > 2147483647 then raise numeric_value_out_of_range using message = 'stock_out_of_range'; end if;
  if next_capacity = policy.capacity_qty then return; end if;
  perform pg_catalog.set_config('private.preorder_capacity_follow', policy.id::text, true);
  update private.goods_preorder_policies set capacity_qty = next_capacity::integer, updated_at = pg_catalog.clock_timestamp()
  where id = policy.id;
  perform pg_catalog.set_config('private.preorder_capacity_follow', '', true);
  insert into public.audit_log(actor_id, action, target, diff)
  values (p_actor, 'admin.good.preorder_capacity_followed', 'goods:' || p_good_id,
    jsonb_build_object('policyId', policy.id, 'variantId', p_variant_id, 'from', policy.capacity_qty, 'to', next_capacity,
      'stockFrom', stock_before, 'stockTo', stock_after, 'allocatedQty', allocated_qty, 'soldQty', sold_qty,
      'belowSold', next_capacity < sold_qty, 'source', p_source));
end $function$;
revoke all on function private.follow_goods_preorder_capacity(text, uuid, bigint, uuid, text) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. 재고수량을 바꾸는 두 운영자 경로: 재고를 바꾼 바로 뒤에 예약 물량을 옮긴다(앵커 한 줄 뒤에 더하기만).
-- ---------------------------------------------------------------------------
create function pg_temp.preorder_capacity_follow_patch(p_function regprocedure, p_anchor text, p_follow text)
returns void
language plpgsql
set search_path = ''
as $patch$
declare
  v_definition text := pg_catalog.pg_get_functiondef(p_function);
  v_found integer := (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, p_anchor, '')))
    / pg_catalog.length(p_anchor);
  v_before text;
  v_after text;
begin
  if v_found <> 1 then
    raise exception 'preorder_capacity_follow_anchor_changed: % (% matches, expected 1)', p_function, v_found;
  end if;
  -- 정의 밖 속성(소유자·SECURITY DEFINER·search_path·ACL·인자·반환형)은 그대로여야 한다.
  select pg_catalog.md5(pg_catalog.concat_ws('|', p.prolang::text, p.provolatile::text, p.prosecdef::text, p.proisstrict::text,
      p.proparallel::text, coalesce(p.proconfig::text, ''), coalesce(p.proacl::text, ''), p.proowner::text, p.prorettype::text,
      p.proretset::text, p.proargtypes::text, coalesce(p.proallargtypes::text, ''), coalesce(p.proargmodes::text, ''),
      coalesce(p.proargnames::text, ''), coalesce(p.proargdefaults::text, '')))
    into v_before from pg_catalog.pg_proc as p where p.oid = p_function;
  execute pg_catalog.replace(v_definition, p_anchor, p_anchor || p_follow);
  select pg_catalog.md5(pg_catalog.concat_ws('|', p.prolang::text, p.provolatile::text, p.prosecdef::text, p.proisstrict::text,
      p.proparallel::text, coalesce(p.proconfig::text, ''), coalesce(p.proacl::text, ''), p.proowner::text, p.prorettype::text,
      p.proretset::text, p.proargtypes::text, coalesce(p.proallargtypes::text, ''), coalesce(p.proargmodes::text, ''),
      coalesce(p.proargnames::text, ''), coalesce(p.proargdefaults::text, '')))
    into v_after from pg_catalog.pg_proc as p where p.oid = p_function;
  if v_before is distinct from v_after then
    raise exception 'preorder_capacity_follow_metadata_changed: %', p_function;
  end if;
  -- 운영자 계약에 등록된 함수는 지문을 다시 등록한다(operator_capability_coverage).
  perform private.register_operator_rpc_contract(p_function, contract.capability, contract.guard_kind, contract.legacy_admin_only)
  from private.operator_rpc_contracts as contract
  where pg_catalog.to_regprocedure(contract.signature) = p_function;
  if exists (select 1 from private.operator_internal_contracts as contract
             where pg_catalog.to_regprocedure(contract.signature) = p_function) then
    perform private.register_operator_internal_contract(p_function);
  end if;
end;
$patch$;

-- 4-1. 상품 목록·옵션별 재고 창의 재고수량 조정.
select pg_temp.preorder_capacity_follow_patch(
  'public.admin_adjust_stock(uuid,text,uuid,integer,integer,text)',
  $anchor$  next_stock:=private.change_goods_variant_stock(target_good_id,target_variant_id,target_delta::bigint);$anchor$,
  $follow$
  -- 재고를 따라가던 예약 물량도 함께(20261202210000).
  perform private.follow_goods_preorder_capacity(target_good_id,target_variant_id,target_delta::bigint,actor,'stock_adjustment');$follow$);

-- 4-2. 상품 편집(옵션 저장)의 재고수량.
select pg_temp.preorder_capacity_follow_patch(
  'private.save_goods_options(text,jsonb,jsonb,boolean)',
  $anchor$       perform private.change_goods_variant_stock(target_id,option_id,desired_qty::bigint-variant.stock_qty);$anchor$,
  $follow$
       -- 재고를 따라가던 예약 물량도 함께(20261202210000).
       perform private.follow_goods_preorder_capacity(target_id,option_id,desired_qty::bigint-variant.stock_qty,actor_id,'goods_options');$follow$);

drop function pg_temp.preorder_capacity_follow_patch(regprocedure, text, text);

commit;
