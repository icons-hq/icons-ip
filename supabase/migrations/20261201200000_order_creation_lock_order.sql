-- 주문 생성의 상품 잠금 순서를 맞춰 재주문 교착을 없앤다
-- (오픈 전 총점검 2026-11-30 T9-F01 · T3-F03, 같은 원인의 T3-F06 · T9-F12).
--
-- 무엇이 문제였나
--   주문 번호는 주문 INSERT의 트리거가 (날짜, 종류)별 한 줄(private.commerce_number_counters)을 올려 매긴다.
--   그 줄의 잠금은 트랜잭션이 끝날 때까지 남으므로, 주문 INSERT부터 커밋까지는 모든 주문 생성이 한 줄로 선다.
--     · 새 주문: 주문 INSERT(채번 줄 잠금) → 상품 행 FOR UPDATE.
--     · 결제하지 않은 주문이 있는 고객의 재주문: 이전 주문 닫기(재고 복원이 상품 행 잠금) → 주문 INSERT(채번 줄 잠금).
--   두 순서가 반대라 같은 상품에서 겹치면 교착했다. 교착 한 번은 채번 줄을 1초(deadlock_timeout) 세워 모든 상품의
--   주문 생성을 멈추고, 그동안 쌓인 주문·재시도가 다음 교착을 만든다(구매 고객 초당 20명·재주문 30%에서 판매 시작
--   15~20초 뒤 주문 생성이 초당 0~3건으로 떨어져 돌아오지 않았다).
--
-- 잠금 순서(이 migration이 맞추는 계약 — 앱이 쓰는 진입 경로는 모두 이 순서다: 주문서 래퍼 다섯 개, 선물, 정기배송)
--   ① 회원 advisory 잠금 → ② 그 회원의 주문 행(주문서 초안이 가리키는 주문, 결제 대기 보류가 걸린 이전 미결제 주문은
--   id 순) → ③ account-action advisory 잠금 → ④ 상품 행: '이번 주문의 상품 + 닫을 이전 미결제 주문의 상품'을 한 번에
--   상품 id 순으로 FOR UPDATE → ⑤ 이전 미결제 주문 닫기(재고 복원의 NOWAIT는 이미 쥔 행이라 기다리지도 실패하지도
--   않는다) → ⑥ 주문 INSERT = 주문 번호 채번 줄(종류 1) → ⑦ 옵션 행·상품주문 번호(종류 2)·예약 정책 행·쿠폰·적립금
--   → ⑧ 배송 건 번호(종류 3).
--   상품 행을 기다리는 동안에는 채번 줄을 쥐지 않고, 채번 줄을 쥔 뒤에는 새 상품 행을 기다리지 않는다. 옵션·예약 정책
--   행은 늘 부모 상품 행을 쥔 뒤에 잠그므로 따로 순서를 두지 않는다.
--   ②·③을 ④보다 앞에 두는 이유: 결제 확정·취소·만료 정리는 '주문 행 → account-action → (장바구니 줄 정리의 상품 행
--   FOR SHARE)' 순서다. 상품 행을 먼저 쥐고 주문 행을 기다리면 같은 회원의 결제 확정과 엇갈린다.
--   (선물·정기배송은 닫을 이전 주문이 없어 ②가 없고, 첫 문장이 ①·③을 잡은 뒤 코어가 ④ → ⑥으로 간다.)
--   예외 — 래퍼를 거치지 않는 코어 직접 호출(public.place_order, place_order_with_store_credits: 앱 호출자 없음,
--   service_role 전용)은 ③을 미리 잡지 않는다. 주문 INSERT의 BEFORE 트리거는 이름순으로 돌아 채번(orders_assign_number)
--   뒤에 계정 fence(trg_account_fence_orders → account-action)를 잡으므로, 그 경로는 '상품 행 → 채번 줄 → account-action'
--   이다. 같은 회원의 결제 준비·승인 확인(주문 행 → account-action → 상품 행 FOR SHARE)과 엇갈릴 수 있으니, 이 경로를
--   앱에서 쓰게 되면 래퍼처럼 ③을 먼저 잡아야 한다. 부하로 잰 정의를 그대로 내보내려고 이번에는 코어에 ③을 더하지 않았다.
--
-- 무엇을 바꾸나(잠금 문장만 더한다 — 판정·금액·재고·쿠폰·적립금·주문 번호 형식은 한 글자도 바꾸지 않는다)
--   1. private.lock_order_creation_goods(회원, 상품 id들): ②(이전 미결제 주문 행) → ③ → ④를 한 번에 잡는다.
--   2. 이전 미결제 주문을 닫는 진입 함수 다섯 개가 닫기 직전에 1을 부른다:
--      place_direct_order · place_order_with_cart_selection · place_order_with_cart_snapshot ·
--      place_cart_goods_transaction · place_direct_goods_transaction.
--   3. 주문 INSERT가 있는 코어 두 개가 INSERT 직전에 이번 주문의 상품 행을 id 순으로 잠근다(이전 주문을 닫지 않는
--      경로 — place_order 직접 호출, 선물, 정기배송 — 도 ④ → ⑥ 순서가 된다). 뒤에 있던 같은 잠금 문장은 그대로 둔다.
--      private.place_order_before_shipments · private.place_goods_transaction.
--   기존 함수는 현재 정의(pg_get_functiondef)에서 앵커 한 줄 앞에 문장을 끼워 다시 실행한다. 앵커가 정확히 한 번
--   나오지 않거나, 소유자·SECURITY DEFINER·search_path·ACL 등 정의 밖 속성이 달라지면 실패한다.
--
-- 바꾸지 않는 것
--   · 주문 번호: 채번 시점·형식·일련번호 연속성(docs/runbooks/order-reference-numbers.md) 그대로다. 채번을 트랜잭션
--     끝으로 옮기거나 시퀀스로 바꾸는 안은 INSERT 트리거 발급·UNIQUE·불변 계약과 입금코드 규칙을 건드려 고르지 않았다.
--   · private.restore_order_item_supply의 FOR UPDATE NOWAIT(다른 변경이 재시도로 다룬다). 재주문 경로는 ④에서 상품
--     행을 이미 쥐므로 그 NOWAIT에 걸리지 않는다. 만료 정리·고객 취소·장바구니 복귀는 종전대로다. 묶음 전환으로
--     복원 대상 상품이 주문한 상품과 달라진 드문 주문은 그 상품 행을 ④에서 쥐지 않아 종전처럼 NOWAIT(PT409)로
--     끝난다 — 기다리지 않으므로 교착은 만들지 않는다.
--   · 주문 번호 채번 줄 자체. 주문 INSERT부터 커밋까지 모든 주문 생성이 한 줄로 서는 것은 그대로라, 이 줄의 처리량이
--     주문 생성의 상한이다(교착이 없어도 그 상한을 넘게 몰리면 대기 줄이 생기고, 몰림이 지나면 풀린다).
--   · 장바구니 담기의 상품 행 FOR SHARE(T9-F09). 담기는 그 회원 자신의 잠금만 쥔 채 상품 행을 기다려 채번 줄과
--     얽히지 않는다(같은 회원의 만료 정리와 엇갈릴 수 있는 기존 조합은 그대로다).
--   · 인기 상품 행을 쥐는 시간. ④부터 커밋까지(채번 줄을 기다리는 시간 포함)라 전보다 길다. 그 행을 FOR SHARE로 읽는
--     결제 준비·승인 확인·담기는 같은 줄에 서고, NOWAIT로 잡는 만료 정리·고객 취소·일괄 변경은 그만큼 더 튕길 수 있다.
begin;

-- ---------------------------------------------------------------------------
-- 1. 주문 생성이 쓸 상품 행을 한 번에, id 순으로 잠근다.
-- ---------------------------------------------------------------------------
create function private.lock_order_creation_goods(p_user_id uuid, p_good_ids text[])
returns void
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if p_user_id is null then
    raise invalid_parameter_value using message = 'order_creation_lock_invalid';
  end if;
  -- ② 닫을 수 있는 이전 미결제 주문(결제 대기 보류). supersede_unpaid_checkout_orders와 같은 행·같은 순서다.
  perform 1
  from public.orders as o
  join private.cart_order_holds as hold on hold.order_id = o.id
  where hold.user_id = p_user_id and hold.state = 'awaiting_payment'
  order by o.id
  for update of o;
  -- ③ 결제 확정·취소·만료 정리와 같은 순서(주문 → account-action).
  perform private.lock_account_action_subject(p_user_id);
  -- ④ 이번 주문의 상품 + 이전 미결제 주문의 상품. 주문 번호를 채번하기 전에, 한 번에, 상품 id 순으로.
  perform 1
  from public.goods as g
  where g.id in (
    select requested.good_id from pg_catalog.unnest(coalesce(p_good_ids, '{}'::text[])) as requested(good_id)
    union
    select item.good_id
    from public.order_items as item
    join private.cart_order_holds as hold on hold.order_id = item.order_id
    where hold.user_id = p_user_id and hold.state = 'awaiting_payment'
  )
  order by g.id
  for update of g;
end;
$function$;
revoke all on function private.lock_order_creation_goods(uuid, text[]) from public, anon, authenticated, service_role;
comment on function private.lock_order_creation_goods(uuid, text[]) is
  'Order creation lock order: this member''s unpaid held orders (by id) -> account-action -> goods rows of the new order and of those unpaid orders, in one pass ordered by goods id. Call it before closing unpaid orders and before the orders INSERT that takes the order-number counter row.';

-- ---------------------------------------------------------------------------
-- 2. 현재 정의에서 앵커 한 줄 앞에 잠금 문장을 끼운다.
-- ---------------------------------------------------------------------------
create function pg_temp.order_lock_patch(p_function regprocedure, p_anchor text, p_lock text)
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
    raise exception 'order_creation_lock_order_anchor_changed: % (% matches, expected 1)', p_function, v_found;
  end if;
  -- 정의 밖 속성(소유자·SECURITY DEFINER·search_path·ACL·인자·반환형)은 그대로여야 한다.
  select pg_catalog.md5(pg_catalog.concat_ws('|', p.prolang::text, p.provolatile::text, p.prosecdef::text, p.proisstrict::text,
      p.proparallel::text, coalesce(p.proconfig::text, ''), coalesce(p.proacl::text, ''), p.proowner::text, p.prorettype::text,
      p.proretset::text, p.proargtypes::text, coalesce(p.proallargtypes::text, ''), coalesce(p.proargmodes::text, ''),
      coalesce(p.proargnames::text, ''), coalesce(p.proargdefaults::text, '')))
    into v_before from pg_catalog.pg_proc as p where p.oid = p_function;
  -- 더하기만 한다: 앵커 줄은 그대로 남고 그 앞에 잠금 문장이 온다.
  execute pg_catalog.replace(v_definition, p_anchor, p_lock || p_anchor);
  select pg_catalog.md5(pg_catalog.concat_ws('|', p.prolang::text, p.provolatile::text, p.prosecdef::text, p.proisstrict::text,
      p.proparallel::text, coalesce(p.proconfig::text, ''), coalesce(p.proacl::text, ''), p.proowner::text, p.prorettype::text,
      p.proretset::text, p.proargtypes::text, coalesce(p.proallargtypes::text, ''), coalesce(p.proargmodes::text, ''),
      coalesce(p.proargnames::text, ''), coalesce(p.proargdefaults::text, '')))
    into v_after from pg_catalog.pg_proc as p where p.oid = p_function;
  if v_before is distinct from v_after then
    raise exception 'order_creation_lock_order_metadata_changed: %', p_function;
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

-- 2-1. 이전 미결제 주문을 닫는 진입 함수: 닫기 직전에 ②③④.
select pg_temp.order_lock_patch(
  'public.place_direct_order(uuid,uuid,jsonb,uuid,public.order_payment_method,bigint,uuid)',
  $anchor$  perform private.supersede_unpaid_checkout_orders(p_user_id, true, null, 'new_direct_order');$anchor$,
  $lock$  -- 잠금 순서(20261201200000): 이전 미결제 주문을 닫고 주문 번호를 채번하기 전에, 이번 주문의 상품과 이전 미결제 주문의 상품 행을 id 순으로 먼저 잠근다.
  perform private.lock_order_creation_goods(p_user_id,
    array(select line ->> 'goodId' from jsonb_array_elements(v_draft.lines) as line));
$lock$);

select pg_temp.order_lock_patch(
  'public.place_order_with_cart_selection(uuid,uuid,jsonb,uuid,public.order_payment_method,bigint,uuid)',
  $anchor$  perform private.supersede_unpaid_cart_orders(p_user_id, true);$anchor$,
  $lock$  -- 잠금 순서(20261201200000): 이전 미결제 주문을 닫고 주문 번호를 채번하기 전에, 이번 주문의 상품과 이전 미결제 주문의 상품 행을 id 순으로 먼저 잠근다.
  perform private.lock_order_creation_goods(p_user_id,
    array(select line ->> 'goodId' from jsonb_array_elements(v_draft.lines) as line));
$lock$);

select pg_temp.order_lock_patch(
  'public.place_order_with_cart_snapshot(uuid,jsonb,uuid,public.order_payment_method,bigint,uuid,jsonb)',
  $anchor$ perform private.supersede_unpaid_cart_orders(p_user_id,true);$anchor$,
  $lock$ -- 잠금 순서(20261201200000): 이전 미결제 주문을 닫고 주문 번호를 채번하기 전에, 이번 주문의 상품과 이전 미결제 주문의 상품 행을 id 순으로 먼저 잠근다.
 perform private.lock_order_creation_goods(p_user_id,
   array(select value->>'good_id' from jsonb_array_elements(p_expected_cart)));
$lock$);

select pg_temp.order_lock_patch(
  'public.place_cart_goods_transaction(uuid,jsonb,jsonb,uuid,uuid,public.order_payment_method)',
  $anchor$ perform private.supersede_unpaid_cart_orders(p_user_id,true);$anchor$,
  $lock$ -- 잠금 순서(20261201200000): 이전 미결제 주문을 닫고 주문 번호를 채번하기 전에, 이번 주문의 상품(집계 대표 상품 포함)과 이전 미결제 주문의 상품 행을 id 순으로 먼저 잠근다.
 perform private.lock_order_creation_goods(p_user_id,
   array(select value->>'goodId' from jsonb_array_elements(selection)
     union select private.goods_aggregation_owner(value->>'goodId') from jsonb_array_elements(selection)));
$lock$);

select pg_temp.order_lock_patch(
  'public.place_direct_goods_transaction(uuid,uuid,jsonb,uuid,uuid,public.order_payment_method)',
  $anchor$  perform private.supersede_unpaid_checkout_orders(p_user_id, true, null, 'new_direct_order');$anchor$,
  $lock$  -- 잠금 순서(20261201200000): 이전 미결제 주문을 닫고 주문 번호를 채번하기 전에, 이번 주문의 상품(집계 대표 상품 포함)과 이전 미결제 주문의 상품 행을 id 순으로 먼저 잠근다.
  perform private.lock_order_creation_goods(p_user_id,
    array(select value ->> 'goodId' from jsonb_array_elements(selection)
      union select private.goods_aggregation_owner(value ->> 'goodId') from jsonb_array_elements(selection)));
$lock$);

-- 2-2. 주문 INSERT가 있는 코어: INSERT(주문 번호 채번) 직전에 이번 주문의 상품 행을 id 순으로 잠근다.
--      각 코어가 INSERT 뒤에 하던 것과 같은 문장이다(뒤의 문장은 그대로 남아 이미 쥔 행을 다시 확인한다).
select pg_temp.order_lock_patch(
  'private.place_order_before_shipments(jsonb,uuid,public.order_payment_method)',
  $anchor$  insert into public.orders ($anchor$,
  $lock$  -- 잠금 순서(20261201200000): 주문 번호를 채번하는 주문 INSERT보다 먼저 이번 주문의 상품 행을 id 순으로 잠근다.
  -- 상품 행을 기다리는 동안 채번 줄을 쥐지 않아야 다른 상품의 주문이 함께 서지 않는다.
  perform 1 from public.goods good
    join (select distinct source.good_id from private.checkout_source_lines(v_user,false) as source) selected on selected.good_id=good.id
    order by good.id for update of good;
$lock$);

select pg_temp.order_lock_patch(
  'private.place_goods_transaction(uuid,jsonb,jsonb,jsonb,uuid,uuid,public.order_payment_method)',
  $anchor$ insert into public.orders(user_id,status,total,shipping_fee,address,expires_at,checkout_key,payment_method,calculation_version)$anchor$,
  $lock$ -- 잠금 순서(20261201200000): 주문 번호를 채번하는 주문 INSERT보다 먼저 이번 주문의 상품 행(집계 대표 상품 포함)을 id 순으로 잠근다.
 perform 1 from public.goods g where g.id in(select value->>'goodId' from jsonb_array_elements(selection) union select private.goods_aggregation_owner(value->>'goodId') from jsonb_array_elements(selection)) order by g.id for update;
$lock$);

drop function pg_temp.order_lock_patch(regprocedure, text, text);

commit;
