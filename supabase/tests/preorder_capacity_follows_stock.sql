\set ON_ERROR_STOP on
-- Prepend supabase/tests/helpers/goods_kc_fixture.sql in the same psql session.
-- 예약판매 중인 옵션의 재고수량을 운영자가 고치면 재고수량을 따라가던 예약 물량도 함께 바뀐다(20261202210000, 2026-12-02 MD 문의).
-- 상품 목록·옵션별 재고 창(admin_adjust_stock)과 상품 편집 옵션 저장(save_goods_options) 두 경로, 받은 예약보다 작게 줄여도
-- 결제 대기가 풀릴 때 다시 팔리지 않음과 다시 늘리기, 예약 물량 0, 같은 조정 재요청, 재고 0으로 두고 물량만 넣은 예약(입고 때
-- 재고를 더해도 물량 그대로)·중지한 예약·일반 재고 옵션은 그대로, 불변 트리거는 그 경로 밖에서 여전히 막음, 결제 중인 주문 스냅숏(정책 revision)이 그대로인지를 본다.
begin;
select set_config('request.jwt.claim.sub','',true);
create function pg_temp.expect_error(statement text,expected_message text,expected_code text default null)
returns void language plpgsql as $$ begin
  begin execute statement;
  exception when others then
    if position(expected_message in sqlerrm)=0 or (expected_code is not null and sqlstate<>expected_code) then raise; end if;
    return;
  end;
  raise exception 'Expected rejection: %',expected_message;
end $$;
create function pg_temp.assert(ok boolean,label text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception 'assertion failed: %',label; end if; end $$;
create function pg_temp.policy_capacity(p_policy uuid) returns integer language sql as $$
  select capacity_qty from private.goods_preorder_policies where id=p_policy $$;
create function pg_temp.stock(p_variant uuid) returns integer language sql as $$
  select stock_qty from public.goods_variants where id=p_variant $$;
create function pg_temp.followed(p_good text) returns bigint language sql as $$
  select count(*) from public.audit_log where target='goods:'||p_good and action='admin.good.preorder_capacity_followed' $$;
create function pg_temp.save_payload(p_id text,p_stock integer) returns jsonb language sql as $$
  select jsonb_build_object('id',g.id,'previous_id',g.id,'ip_id',g.ip_id,'name',g.name,'price',g.price,
    'variant_baseline',(select jsonb_agg(v.id order by v.sort_order) from public.goods_variants v where v.good_id=g.id and v.archived_at is null),
    'variants',(select jsonb_agg(jsonb_build_object('id',v.id,'name',v.name,'attributes',v.attributes,'code',v.code,
      'extraPrice',v.price-g.price,'stockQty',p_stock,'expectedStockQty',v.stock_qty) order by v.sort_order)
      from public.goods_variants v where v.good_id=g.id and v.archived_at is null))
  from public.goods g where g.id=p_id $$;

-- 1201 상품 담당 운영자(deputy: catalog.manage), 1202 구매자
insert into auth.users(id,aud,role,email,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at) values
 ('00000000-0000-4000-8000-000000121201','authenticated','authenticated','capacity-follow-staff@example.test',now(),'{}','{}',now(),now()),
 ('00000000-0000-4000-8000-000000121202','authenticated','authenticated','capacity-follow-buyer@example.test',now(),'{}','{}',now(),now());
update public.profiles set role='staff',nickname='물량따라운영' where id='00000000-0000-4000-8000-000000121201';
update public.profiles set nickname='물량따라구매',birth_date='2000-01-01',onboarded_at=now(),consents='{"terms":true,"privacy":true}'
 where id='00000000-0000-4000-8000-000000121202';
insert into private.operator_memberships(profile_id,manager_role) values('00000000-0000-4000-8000-000000121201','deputy');
insert into public.verticals(key,label,color) values('capacity-follow-tests','예약 물량 따라가기 검증','#000000');
insert into public.ips(id,title,vertical_key,published_at) values('capacity-follow-tests','예약 물량 따라가기 검증','capacity-follow-tests',now());
insert into public.fulfillment_origins(id,code,name,default_carrier,base_fee,free_threshold,return_address,is_active) values
 ('00000000-0000-4000-8000-000000121230','capacity-follow-one','검증 출고지','hanjin',3000,null,'배송 금지 검증 주소',true);

set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000121201',true);
select public.admin_save_good('{"id":"cf-sold","ip_id":"capacity-follow-tests","name":"예약 물량 따라가기 상품","price":10000,
 "variant_baseline":[],"variants":[{"name":"기본 옵션","code":"CF-SOLD","attributes":{},"extraPrice":0,"stockQty":10}]}');
select public.admin_save_good('{"id":"cf-empty","ip_id":"capacity-follow-tests","name":"받은 예약 없는 상품","price":10000,
 "variant_baseline":[],"variants":[{"name":"기본 옵션","code":"CF-EMPTY","attributes":{},"extraPrice":0,"stockQty":5}]}');
select public.admin_save_good('{"id":"cf-stock","ip_id":"capacity-follow-tests","name":"일반 재고 상품","price":10000,
 "variant_baseline":[],"variants":[{"name":"기본 옵션","code":"CF-STOCK","attributes":{},"extraPrice":0,"stockQty":5}]}');
select public.admin_save_good('{"id":"cf-manual","ip_id":"capacity-follow-tests","name":"재고 0 예약 상품","price":10000,
 "variant_baseline":[],"variants":[{"name":"기본 옵션","code":"CF-MANUAL","attributes":{},"extraPrice":0,"stockQty":0}]}');
reset role;
select id as sold_variant from public.goods_variants where code='CF-SOLD' \gset
select id as empty_variant from public.goods_variants where code='CF-EMPTY' \gset
select id as stock_variant from public.goods_variants where code='CF-STOCK' \gset
select id as manual_variant from public.goods_variants where code='CF-MANUAL' \gset
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000121201',true);
select public.admin_save_goods_preorder('cf-sold',:'sold_variant',null,jsonb_build_object('state','active','capacityQty',10,
 'startsAt',now()-interval '1 hour','endsAt',now()+interval '1 day','expectedShipDate',(now() at time zone 'Asia/Seoul')::date+7))->>'id' as sold_policy \gset
select public.admin_save_goods_preorder('cf-empty',:'empty_variant',null,jsonb_build_object('state','active','capacityQty',5,
 'startsAt',now()-interval '1 hour','endsAt',now()+interval '1 day','expectedShipDate',(now() at time zone 'Asia/Seoul')::date+7))->>'id' as empty_policy \gset
-- 재고는 0으로 두고 예약 물량만 직접 넣은 예약(입고 때 실물을 재고 조정으로 더하는 흐름).
select public.admin_save_goods_preorder('cf-manual',:'manual_variant',null,jsonb_build_object('state','active','capacityQty',5,
 'startsAt',now()-interval '1 hour','endsAt',now()+interval '1 day','expectedShipDate',(now() at time zone 'Asia/Seoul')::date+7))->>'id' as manual_policy \gset
reset role;

-- 공개하고 구매자가 예약 주문 4개를 받는다(결제 대기 — 결제 대기 예약도 물량을 쓴다).
do $$declare good_id text;image_id uuid;path text;begin
 for good_id,image_id in values ('cf-sold','00000000-0000-4000-8000-000000121290'::uuid) loop
  path:='catalog/good/'||image_id::text||'.webp';
  perform public.service_prepare_admin_artwork_upload('00000000-0000-4000-8000-000000121201',path,'good','image/webp',100,now()+interval '10 minutes');
  perform public.service_begin_admin_artwork_verification('00000000-0000-4000-8000-000000121201',path);
  perform public.service_verify_admin_artwork_upload('00000000-0000-4000-8000-000000121201',path,100);
  perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000121201',true);
  update public.goods set image_path='public-media/'||path where id=good_id;
 end loop;
end $$;
select set_config('request.jwt.claim.sub','',true);
update public.goods set notice_maker='제조사',notice_origin='한국',notice_material='종이',notice_size='A5',notice_made_on='2026-09',
 notice_as_manager='CS',notice_as_contact='02-000',origin_id='00000000-0000-4000-8000-000000121230' where id='cf-sold';
-- The normal KC fixture reviewer gets an explicit scoped operator membership.
insert into auth.users(id,aud,role,email,raw_app_meta_data,created_at,updated_at) values(('47c47700'||left(md5('cf-sold'),24))::uuid,
 'authenticated','authenticated','capacity-follow-kc@example.test','{"testFixture":"goods-kc"}',now(),now());
insert into private.operator_memberships(profile_id,manager_role) values(('47c47700'||left(md5('cf-sold'),24))::uuid,'primary');
select pg_temp.publish_goods_kc_fixture('cf-sold');
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000121202',true);
select public.set_cart_item_quantity('cf-sold',:'sold_variant',4);
set local role service_role;
select public.place_order('00000000-0000-4000-8000-000000121202'::uuid,'{"recipientName":"예약 검증","phone":"01012345678","postalCode":"00000","address1":"배송 금지 검증 주소"}'::jsonb,
 '00000000-0000-4000-8000-000000121220'::uuid,'card'::public.order_payment_method) as sold_order \gset
reset role;
select set_config('request.jwt.claim.sub','',true);
select pg_temp.assert(private.goods_preorder_remaining(:'sold_policy')=6 and pg_temp.stock(:'sold_variant')=10
  and (select revision from private.goods_preorder_policies where id=:'sold_policy')=1,'fixture: 10 capacity, 4 reserved, stock untouched');

-- 1. 상품 목록의 재고 조정 10→6: 예약 물량도 10→6, 남은 수량 2. 감사 기록 하나, revision 그대로(결제 중 스냅숏 유지).
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000121201',true);
select public.admin_adjust_stock('00000000-0000-4000-8000-000000121240','cf-sold',:'sold_variant',10,-4,'상품 목록에서 재고수량 수정 (10 → 6)');
reset role;
select pg_temp.assert(pg_temp.stock(:'sold_variant')=6 and pg_temp.policy_capacity(:'sold_policy')=6
  and private.goods_preorder_remaining(:'sold_policy')=2
  and (select available_qty from private.resolve_goods_variant_supply(:'sold_variant',now()))=2
  and (select revision from private.goods_preorder_policies where id=:'sold_policy')=1
  and pg_temp.followed('cf-sold')=1
  and (select diff @> jsonb_build_object('policyId',:'sold_policy','variantId',:'sold_variant','from',10,'to',6,'stockFrom',10,'stockTo',6,
         'allocatedQty',0,'soldQty',4,'belowSold',false,'source','stock_adjustment')
       and actor_id='00000000-0000-4000-8000-000000121201'
       from public.audit_log where target='goods:cf-sold' and action='admin.good.preorder_capacity_followed'),
  'stock adjustment moves an active preorder capacity by the same delta');

-- 2. 같은 조정 재요청: 재고도 예약 물량도 두 번 옮기지 않는다.
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000121201',true);
select pg_temp.assert(public.admin_adjust_stock('00000000-0000-4000-8000-000000121240','cf-sold',:'sold_variant',10,-4,'상품 목록에서 재고수량 수정 (10 → 6)')=6,
  'replay returns the stored stock');
reset role;
select pg_temp.assert(pg_temp.stock(:'sold_variant')=6 and pg_temp.policy_capacity(:'sold_policy')=6 and pg_temp.followed('cf-sold')=1,
  'replay does not move capacity twice');

-- 3. 받은 예약(4개)보다 적게 줄이면(6→2) 예약 물량도 2 — 받은 예약보다 작아도 그대로 두고, 남은 수량은 0에서 멈춘다(더 팔지 않는다).
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000121201',true);
select public.admin_adjust_stock('00000000-0000-4000-8000-000000121241','cf-sold',:'sold_variant',6,-4,'상품 목록에서 재고수량 수정 (6 → 2)');
reset role;
select pg_temp.assert(pg_temp.stock(:'sold_variant')=2 and pg_temp.policy_capacity(:'sold_policy')=2
  and private.goods_preorder_remaining(:'sold_policy')=0
  and (select available_qty from private.resolve_goods_variant_supply(:'sold_variant',now()))=0 and pg_temp.followed('cf-sold')=2
  and exists(select 1 from public.audit_log where target='goods:cf-sold' and action='admin.good.preorder_capacity_followed'
       and diff @> '{"from":6,"to":2,"stockFrom":6,"stockTo":2,"soldQty":4,"belowSold":true}'::jsonb),
  'capacity follows stock below the reserved quantity and sells nothing more');
-- 결제 대기 주문의 예약은 재고·물량을 옮겨도 그대로다.
select pg_temp.assert((select count(*) from private.goods_preorder_reservations where order_id=:'sold_order' and state='reserved' and qty=4)=1,
  'pending order reservation is untouched');
-- 그 결제 대기 주문이 취소돼 예약 4개가 풀려도 고친 재고수량(2)까지만 판다(물량을 받은 수량에 멈춰 두면 4개가 다시 팔렸다).
select public.finalize_order_cancellation_with_provider_evidence(:'sold_order'::uuid,'합성 결제 대기 취소','{}'::text[]);
select pg_temp.assert(exists(select 1 from private.goods_preorder_reservations where order_id=:'sold_order' and state='released')
  and pg_temp.policy_capacity(:'sold_policy')=2 and private.goods_preorder_remaining(:'sold_policy')=2
  and (select available_qty from private.resolve_goods_variant_supply(:'sold_variant',now()))=2,
  'released reservations do not reopen more than the corrected stock');
-- 그 뒤에도 재고를 늘리면(2→9) 따라 올라간다: 예약 물량 9, 남은 수량 9.
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000121201',true);
select public.admin_adjust_stock('00000000-0000-4000-8000-000000121246','cf-sold',:'sold_variant',2,7,'상품 목록에서 재고수량 수정 (2 → 9)');
reset role;
select pg_temp.assert(pg_temp.stock(:'sold_variant')=9 and pg_temp.policy_capacity(:'sold_policy')=9
  and private.goods_preorder_remaining(:'sold_policy')=9 and pg_temp.followed('cf-sold')=3,'capacity keeps following stock after releases');

-- 4. 상품 편집 옵션 저장(공개 전 상품)으로 5→8: 예약 물량도 5→8.
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000121201',true);
select public.admin_save_good(pg_temp.save_payload('cf-empty',8));
reset role;
select pg_temp.assert(pg_temp.stock(:'empty_variant')=8 and pg_temp.policy_capacity(:'empty_policy')=8
  and private.goods_preorder_remaining(:'empty_policy')=8 and pg_temp.followed('cf-empty')=1
  and exists(select 1 from public.audit_log where target='goods:cf-empty' and action='admin.good.preorder_capacity_followed'
       and diff @> '{"from":5,"to":8,"stockFrom":5,"stockTo":8,"soldQty":0,"source":"goods_options"}'::jsonb),
  'goods editor option save moves capacity too');
-- 재고수량을 바꾸지 않은 옵션 저장은 예약 물량을 건드리지 않는다.
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000121201',true);
select public.admin_save_good(pg_temp.save_payload('cf-empty',8));
reset role;
select pg_temp.assert(pg_temp.policy_capacity(:'empty_policy')=8 and pg_temp.followed('cf-empty')=1,'unchanged stock keeps capacity');

-- 5. 받은 예약 없는 옵션을 재고 0으로 줄이면 예약 물량도 0(남은 수량 0) — 새 예약 저장은 여전히 1 이상만 받는다.
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000121201',true);
select public.admin_adjust_stock('00000000-0000-4000-8000-000000121242','cf-empty',:'empty_variant',8,-8,'상품 목록에서 재고수량 수정 (8 → 0)');
select pg_temp.expect_error(format('select public.admin_save_goods_preorder(%L,%L,null,%L::jsonb)','cf-stock',:'stock_variant',
 jsonb_build_object('state','active','capacityQty',0,'startsAt',now()-interval '1 hour','endsAt',now()+interval '1 day',
 'expectedShipDate',(now() at time zone 'Asia/Seoul')::date+7)),'invalid_preorder_policy','23514');
reset role;
select pg_temp.assert(pg_temp.stock(:'empty_variant')=0 and pg_temp.policy_capacity(:'empty_policy')=0
  and (select available_qty from private.resolve_goods_variant_supply(:'empty_variant',now()))=0,'capacity can follow stock down to zero');
-- 다시 늘리면 0에서 다시 따라 올라간다.
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000121201',true);
select public.admin_adjust_stock('00000000-0000-4000-8000-000000121245','cf-empty',:'empty_variant',0,3,'상품 목록에서 재고수량 수정 (0 → 3)');
reset role;
select pg_temp.assert(pg_temp.policy_capacity(:'empty_policy')=3 and private.goods_preorder_remaining(:'empty_policy')=3,'capacity follows back up from zero');

-- 6. 일반 재고 옵션은 예약 물량 기록이 없다.
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000121201',true);
select public.admin_adjust_stock('00000000-0000-4000-8000-000000121243','cf-stock',:'stock_variant',5,3,'상품 목록에서 재고수량 수정 (5 → 8)');
reset role;
select pg_temp.assert(pg_temp.stock(:'stock_variant')=8 and pg_temp.followed('cf-stock')=0,'stock-mode variant has no capacity to follow');

-- 6-1. 재고 0으로 두고 물량만 넣은 예약: 입고 때 실물(3개)을 재고 조정으로 더해도 예약 물량은 5 그대로다(더 팔리지 않는다).
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000121201',true);
select public.admin_adjust_stock('00000000-0000-4000-8000-000000121247','cf-manual',:'manual_variant',0,3,'TEST-ONLY 실입고 3개');
select public.admin_save_good(pg_temp.save_payload('cf-manual',4));
reset role;
select pg_temp.assert(pg_temp.stock(:'manual_variant')=4 and pg_temp.policy_capacity(:'manual_policy')=5
  and private.goods_preorder_remaining(:'manual_policy')=5 and pg_temp.followed('cf-manual')=0,
  'manually set capacity does not follow arrival stock');

-- 7. 불변 트리거: 이 경로 밖에서 접수 중 예약 물량을 바꾸면 거절된다(다른 정책 id 설정으로도 안 된다). 일정은 여전히 못 바꾼다.
select pg_temp.expect_error(format('update private.goods_preorder_policies set capacity_qty=99 where id=%L',:'sold_policy'),
 'preorder_policy_immutable','23514');
select set_config('private.preorder_capacity_follow',:'empty_policy',true);
select pg_temp.expect_error(format('update private.goods_preorder_policies set capacity_qty=99 where id=%L',:'sold_policy'),
 'preorder_policy_immutable','23514');
select set_config('private.preorder_capacity_follow',:'sold_policy',true);
select pg_temp.expect_error(format('update private.goods_preorder_policies set ends_at=ends_at+interval ''1 day'' where id=%L',:'sold_policy'),
 'preorder_policy_immutable','23514');
select set_config('private.preorder_capacity_follow','',true);

-- 8. 중지한 예약은 옮기지 않는다(접수가 닫혀 팔 물량이 아니다).
select revision as sold_revision from private.goods_preorder_policies where id=:'sold_policy' \gset
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000121201',true);
select public.admin_save_goods_preorder('cf-sold',:'sold_variant',:'sold_policy','{"state":"stopped"}'::jsonb,:sold_revision);
select public.admin_adjust_stock('00000000-0000-4000-8000-000000121244','cf-sold',:'sold_variant',9,1,'상품 목록에서 재고수량 수정 (9 → 10)');
reset role;
select pg_temp.assert(pg_temp.stock(:'sold_variant')=10 and pg_temp.policy_capacity(:'sold_policy')=9 and pg_temp.followed('cf-sold')=3,
  'stopped preorder keeps its capacity');

-- 9. 실행 권한: 따라가기 함수는 운영자 RPC 안에서만 부른다.
select pg_temp.assert(not has_function_privilege('anon','private.follow_goods_preorder_capacity(text,uuid,bigint,uuid,text)','execute')
  and not has_function_privilege('authenticated','private.follow_goods_preorder_capacity(text,uuid,bigint,uuid,text)','execute')
  and not has_function_privilege('service_role','private.follow_goods_preorder_capacity(text,uuid,bigint,uuid,text)','execute'),
  'follow helper is sealed');

rollback;
