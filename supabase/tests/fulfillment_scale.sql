\set ON_ERROR_STOP on
-- 출고·배송 대량 처리의 규모 회귀(migration 20261201220000 · 20261201220100 · 20261201220200, 총점검 T2-F04 · T2-F06 · T2-F11).
-- 주문이 쌓여도 운영자의 하루 업무가 문장 시한(8초)에 걸리지 않는지를 본다.
--   1. 운송장 회신 반입: 배송 건이 8,000개 더 쌓여도 1,000줄 반입 시간이 늘지 않는다(전에는 배송 건 수 × 줄 수만큼 늘었다).
--      참조 형식(배송 건 id · 주문 id · 끝 8자리)마다 전과 같이 찾아 등록한다.
--   2. 택배 추적: 배송 중 5,000건에서 대상 고르기와 배송완료 판정이 금방 끝난다(전에는 배송 중인 모든 건에 판정 함수를 불렀다).
--      조회하지 못하는 택배사는 하루 동안 차례를 차지하지 않고, 배달완료 기록이 있는 건은 전과 같이 발송 순으로 상한까지 배송완료된다.
--   3. 자동 거래확정: 기한이 오래된 주문부터 확정한다(전에는 고객 id 순).
-- 시간 비교는 같은 실행 안에서 잰 값끼리 한다(장비 속도와 무관하게, 고치기 전 모양이면 수 초씩 벌어지는 차이만 잡는다).
-- 합성 계정·주문만 쓰고 끝에서 모두 되돌린다.
begin;
-- 합성 운송장번호를 쓴다. 택배사별 번호 형식은 tracking_number_integrity.sql이 보므로 이 트랜잭션에서만 끈다.
update public.shipping_carriers set tracking_number_pattern=null,tracking_number_rule=null where tracking_number_pattern is not null;
do $$ begin
 if to_regclass('private.operator_legacy_fixture_control') is not null then
  raise exception 'Fulfillment scale tests must run without the legacy fixture helper';end if;
end $$;
update private.operator_access_state set configured=false,revision=1 where id;

create function pg_temp.fs_id(kind integer,n integer) returns uuid language sql immutable as $$
 select ('f5ca1e00-0000-'||lpad(kind::text,4,'0')||'-8000-'||lpad(n::text,12,'0'))::uuid;
$$;
create function pg_temp.fs_assert(ok boolean,label text) returns void language plpgsql as $$begin
 if ok is distinct from true then raise exception 'Fulfillment scale assertion: %',label;end if;
end $$;
create function pg_temp.fs_error(statement text,expected text) returns void language plpgsql as $$begin
 begin execute statement;
 exception when others then if sqlstate=expected or sqlerrm=expected then return;end if;raise;end;
 raise exception 'Expected error % from %',expected,statement;
end $$;

-- 계정: 1 주매니저, 2~4 구매자(자동 거래확정의 순서가 고객 id와 무관한지 보려고 셋을 둔다).
insert into auth.users(id,aud,role,email,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
select pg_temp.fs_id(1,n),'authenticated','authenticated','fulfillment-scale-'||n||'@example.test',now(),'{}','{}',now(),now()
from generate_series(1,4) n;
update public.profiles set role=(case when right(id::text,2)='01' then 'staff' else 'user' end)::public.user_role,
 nickname='fulfillment_scale_'||right(id::text,2),birth_date='1990-01-01',onboarded_at=now(),consents='{"terms":true,"privacy":true}'
where id::text like 'f5ca1e00-0000-0001-8000-%';
insert into private.operator_memberships(profile_id,manager_role) values (pg_temp.fs_id(1,1),'primary');
insert into public.ips(id,title,vertical_key) values('fulfillment-scale-ip','합성 규모 IP','character');
insert into public.goods(id,ip_id,name,price,stock,stock_qty) values('fulfillment-scale-good','fulfillment-scale-ip','합성 규모 상품',1000,'ok',100000);

-- 등록할 배송 건 400개(주문 1~400, 발주확인 · 출고지시 전달). 주문 n의 구매자는 2 + n % 3.
insert into public.orders(id,user_id,status,total,shipping_fee,address,confirmed_at)
select pg_temp.fs_id(2,n),pg_temp.fs_id(1,2+n%3),'confirmed'::public.order_status,5000,3000,
 jsonb_build_object('recipientName','합성수령인'||n,'phone','01055550000','postalCode','00123','address1','합성 주소','address2',n||'호','deliveryNote',''),now()-interval '3 days'
from generate_series(1,400) n;
insert into public.order_items(id,order_id,good_id,variant_id,qty,unit_price,good_name_snapshot,good_ip_id_snapshot)
select pg_temp.fs_id(3,n),pg_temp.fs_id(2,n),'fulfillment-scale-good',v.id,1,2000,'합성 규모 상품','fulfillment-scale-ip'
from generate_series(1,400) n cross join (select id from public.goods_variants where good_id='fulfillment-scale-good' and is_default) v;
insert into public.payments(user_id,purpose,ref_id,provider,amount,status,idempotency_key)
select pg_temp.fs_id(1,2+n%3),'order',pg_temp.fs_id(2,n),'toss',5000,'paid','fulfillment-scale-payment-'||n from generate_series(1,400) n;
insert into public.order_shipments(id,order_id,origin_id,origin_name_snapshot,shipping_fee,shipping_fee_snapshot,exported_at)
select pg_temp.fs_id(4,n),pg_temp.fs_id(2,n),'00000000-0000-4000-8000-000000042201'::uuid,'김포',3000,'{}',now()-interval '2 days'
from generate_series(1,400) n;
insert into public.order_shipment_items(order_id,shipment_id,order_item_id,qty)
select pg_temp.fs_id(2,n),pg_temp.fs_id(4,n),pg_temp.fs_id(3,n),1 from generate_series(1,400) n;

-- ---------------------------------------------------------------------------
-- 1. 운송장 회신 반입
-- ---------------------------------------------------------------------------
-- 없는 배송 건을 가리키는 1,000줄(줄마다 '배송 건 없음'으로 바로 끝난다 — 줄별 처리 시간을 빼고 주문 잠금 질의의 시간만 남긴다).
create temp table fs_unknown_rows on commit drop as
 select jsonb_agg(jsonb_build_object('line',n,'reference',md5('fulfillment-scale-unknown-'||n)::uuid::text,'carrier','hanjin','trackingNumber','FSU'||lpad(n::text,9,'0')) order by n) target_rows
 from generate_series(1,1000) n;
grant select on fs_unknown_rows to authenticated;
set local role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.fs_id(1,1)::text,true);
select clock_timestamp() as started \gset
select pg_temp.fs_assert(count(*)=1000 and bool_and(value->>'error'='shipment_not_found'),'unknown references fail per row')
 from jsonb_array_elements(public.admin_import_shipment_tracking_batch((select target_rows from fs_unknown_rows)));
select extract(epoch from clock_timestamp()-:'started'::timestamptz) as import_seconds_before \gset
reset role;

-- 채움 배송 건 8,000개(주문 10001~18000). 반입 대상이 아니다 — 배송 건 표만 키운다.
insert into public.orders(id,user_id,status,total,shipping_fee,address,confirmed_at)
select pg_temp.fs_id(2,10000+n),pg_temp.fs_id(1,2+n%3),'confirmed'::public.order_status,5000,3000,
 jsonb_build_object('recipientName','합성채움'||n,'phone','01055550000','postalCode','00123','address1','합성 주소','address2',n||'호','deliveryNote',''),now()-interval '3 days'
from generate_series(1,8000) n;
insert into public.order_shipments(id,order_id,origin_id,origin_name_snapshot,shipping_fee,shipping_fee_snapshot,exported_at)
select pg_temp.fs_id(4,10000+n),pg_temp.fs_id(2,10000+n),'00000000-0000-4000-8000-000000042201'::uuid,'김포',3000,'{}',now()-interval '2 days'
from generate_series(1,8000) n;
analyze public.orders;
analyze public.order_shipments;

set local role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.fs_id(1,1)::text,true);
select clock_timestamp() as started \gset
select pg_temp.fs_assert(count(*)=1000 and bool_and(value->>'error'='shipment_not_found'),'unknown references fail per row at scale')
 from jsonb_array_elements(public.admin_import_shipment_tracking_batch((select target_rows from fs_unknown_rows)));
select extract(epoch from clock_timestamp()-:'started'::timestamptz) as import_seconds_after \gset
reset role;
-- 배송 건이 8,000개 늘어도 같은 1,000줄의 시간이 1.5초 넘게 늘지 않는다(전에는 배송 건마다 1,000줄을 비교해 수 초가 늘었다).
select pg_temp.fs_assert(:import_seconds_after-:import_seconds_before<1.5,
 'import time must not grow with the number of shipments: before '||:'import_seconds_before'||'s, after '||:'import_seconds_after'||'s');

-- 참조 형식마다 전과 같이 찾아 등록한다: 배송 건 id(1~300, 대문자·앞뒤 공백 포함), 주문 id(301~350 — 배송 건이 하나인 주문), 배송 건 id 끝 8자리(351~400).
set local role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.fs_id(1,1)::text,true);
select clock_timestamp() as started \gset
select pg_temp.fs_assert(count(*)=400 and bool_and((value->>'ok')::boolean) and bool_and((value->>'dispatched')::boolean),'every reference form dispatches')
 from jsonb_array_elements(public.admin_import_shipment_tracking_batch((select jsonb_agg(jsonb_build_object('line',n,
  'reference',case when n<=100 then pg_temp.fs_id(4,n)::text when n<=200 then upper(pg_temp.fs_id(4,n)::text) when n<=300 then '  '||pg_temp.fs_id(4,n)::text||' '
   when n<=350 then pg_temp.fs_id(2,n)::text else right(pg_temp.fs_id(4,n)::text,8) end,
  -- 1~200은 한진(이 시험에서 '조회하지 못하는 택배사'로 쓴다), 201~400은 우체국.
  'carrier',case when n<=200 then 'hanjin' else 'epost' end,'trackingNumber','FSR'||lpad(n::text,9,'0')) order by n) from generate_series(1,400) n)));
select extract(epoch from clock_timestamp()-:'started'::timestamptz) as import_real_seconds \gset
reset role;
select pg_temp.fs_assert((select count(*)=400 from public.order_shipments where id in (select pg_temp.fs_id(4,n) from generate_series(1,400) n) and status='shipping')
 and (select count(*)=400 from public.orders where id in (select pg_temp.fs_id(2,n) from generate_series(1,400) n) and status='shipping'),'targets are shipping');
-- 주문 잠금 질의는 파일의 참조를 색인으로 찾는다(전체 배송 건을 줄마다 비교하던 모양이 돌아오면 여기서 멈춘다).
select pg_temp.fs_assert((select prosrc like '%where s.id=any(reference_ids)%' and prosrc like '%where s.order_id=any(reference_ids)%'
  and prosrc like '%where right(s.id::text,8)=any(reference_tails)%' and prosrc like '%where right(s.order_id::text,8)=any(reference_tails))%'
  and prosrc like '%order by o.id for update;%' and prosrc not like '%in (s.id::text,o.id::text,right(s.id::text,8),right(o.id::text,8))%'
  from pg_proc where oid='public.admin_import_shipment_tracking_batch(jsonb)'::regprocedure)
 and (select count(*)=2 from pg_indexes where schemaname='public' and tablename='order_shipments'
  and indexname in ('order_shipments_id_tail_idx','order_shipments_order_id_tail_idx')),'order lock query looks up the file references by index');

-- ---------------------------------------------------------------------------
-- 2. 택배 추적
-- ---------------------------------------------------------------------------
-- 채움 배송 건 가운데 5,000개를 배송 중(우체국, 하루 전 발송)으로 둔다. 등록한 400개는 이틀 전 발송으로 맞춰 먼저 조회되게 한다.
update public.order_shipments set status='shipping',carrier='epost',tracking_number='FSF'||right(id::text,9),shipped_at=now()-interval '1 day'
 where id in (select pg_temp.fs_id(4,10000+n) from generate_series(1,5000) n);
update public.order_shipments set shipped_at=now()-interval '2 days'+make_interval(secs=>right(id::text,4)::integer)
 where id in (select pg_temp.fs_id(4,n) from generate_series(1,400) n);
analyze public.order_shipments;
update private.delivery_tracking_settings set auto_delivery_enabled=true,provider='fake',poll_interval_minutes=60,enabled_at=clock_timestamp(),updated_at=clock_timestamp() where singleton;
delete from private.shipment_tracking_polls;
set local role service_role;
-- 배달완료 기록이 하나도 없으면 판정할 배송 건이 없다. 배송 중 5,400건에서도 금방 끝난다(전에는 건마다 판정 함수를 불러 수 초가 걸렸다).
select clock_timestamp() as started \gset
select pg_temp.fs_assert(public.service_complete_tracked_deliveries(100)=jsonb_build_object('enabled',true,'completed','[]'::jsonb,'held','[]'::jsonb,'skipped',0),'nothing to complete');
select extract(epoch from clock_timestamp()-:'started'::timestamptz) as complete_idle_seconds \gset
select pg_temp.fs_assert(:complete_idle_seconds<0.5,'idle completion round must not call the judgment for every shipping shipment: '||:'complete_idle_seconds'||'s');
-- 대상 고르기: 한 번도 조회하지 않은 것 가운데 먼저 발송한 것부터 상한만큼(등록한 400개가 이틀 전 발송이라 앞선다).
select clock_timestamp() as started \gset
select public.service_delivery_tracking_targets(55) as first_targets \gset
select extract(epoch from clock_timestamp()-:'started'::timestamptz) as targets_seconds \gset
select pg_temp.fs_assert(:targets_seconds<1.0,'target selection at scale: '||:'targets_seconds'||'s');
select pg_temp.fs_assert(jsonb_array_length(:'first_targets'::jsonb->'targets')=55
 and (select array_agg(t->>'trackingNumber' order by ord) from jsonb_array_elements(:'first_targets'::jsonb->'targets') with ordinality x(t,ord))
  =(select array_agg(s.tracking_number order by s.shipped_at,s.carrier,s.tracking_number) from (
     select * from public.order_shipments where id in (select pg_temp.fs_id(4,n) from generate_series(1,400) n) order by shipped_at,carrier,tracking_number limit 55) s),
 'targets are the oldest never-polled numbers in dispatch order');
-- 조회하지 못하는 택배사: 한진 운송장 하나가 carrier_unsupported로 답하면 한진은 하루 동안 고르지 않는다(다른 택배사는 그대로).
select pg_temp.fs_assert((public.service_record_delivery_tracking('fake',jsonb_build_array(
  jsonb_build_object('carrier','hanjin','trackingNumber','FSR000000001','outcome','error','errorCode','carrier_unsupported'),
  jsonb_build_object('carrier','epost','trackingNumber','FSR000000201','outcome','not_found')))->>'invalid')::integer=0,'record lookup outcomes');
select public.service_delivery_tracking_targets(200) as quiet_targets \gset
select pg_temp.fs_assert(jsonb_array_length(:'quiet_targets'::jsonb->'targets')=200
 and not exists(select 1 from jsonb_array_elements(:'quiet_targets'::jsonb->'targets') t where t->>'carrier'='hanjin')
 and not exists(select 1 from jsonb_array_elements(:'quiet_targets'::jsonb->'targets') t where t->>'trackingNumber'='FSR000000201')
 and (:'quiet_targets'::jsonb->'targets'->0)=jsonb_build_object('carrier','epost','trackingNumber','FSR000000202'),
 'an unsupported carrier does not take slots; other carriers keep their order');
reset role;
-- 마지막 '조회 못 함' 답에서 하루가 지나면 그 택배사를 다시 물어본다(키를 넣었으면 그때부터 조회된다).
update private.shipment_tracking_polls set last_polled_at=now()-interval '25 hours' where last_error_code='carrier_unsupported';
set local role service_role;
select pg_temp.fs_assert((select count(*)=55 and count(*) filter (where t->>'carrier'='hanjin')=55
  from jsonb_array_elements(public.service_delivery_tracking_targets(55)->'targets') t),'the unsupported carrier is asked again after a day');
reset role;
-- 다시 '조회 못 함'으로 돌려 둔다(뒤 시험의 대상 순서를 고정한다).
update private.shipment_tracking_polls set last_polled_at=now() where last_error_code='carrier_unsupported';

-- 배달완료 기록 150건(우체국 201~350). 판정은 전과 같이 발송 순으로 상한까지 배송완료로 바꾼다.
set local role service_role;
select pg_temp.fs_assert((public.service_record_delivery_tracking('fake',(select jsonb_agg(jsonb_build_object('carrier','epost','trackingNumber','FSR'||lpad(n::text,9,'0'),
  'outcome','ok','events',jsonb_build_array(jsonb_build_object('eventKey','d','status','delivered','occurredAt',now()-interval '1 hour','description','합성 배달완료','location','합성 지점','raw',jsonb_build_object('code','delivered'))))) from generate_series(201,350) n))->>'recorded')::integer=150,'record delivered events');
-- 배달완료 기록이 있는 운송장은 조회 대상에서 빠진다.
select pg_temp.fs_assert(not exists(select 1 from jsonb_array_elements(public.service_delivery_tracking_targets(200)->'targets') t
  where t->>'trackingNumber' in (select 'FSR'||lpad(n::text,9,'0') from generate_series(201,350) n)),'delivered numbers are not polled again');
select public.service_complete_tracked_deliveries(100) as first_completion \gset
select public.service_complete_tracked_deliveries(100) as second_completion \gset
select pg_temp.fs_assert(public.service_complete_tracked_deliveries(100)->'completed'='[]'::jsonb,'nothing left to complete');
reset role;
select pg_temp.fs_assert(jsonb_array_length(:'first_completion'::jsonb->'completed')=100 and jsonb_array_length(:'second_completion'::jsonb->'completed')=50
 -- 첫 회차는 발송 순(발송 시각 → 배송 건 id)으로 앞선 100건이다.
 and (select array_agg((c->>'shipmentId')::uuid order by ord) from jsonb_array_elements(:'first_completion'::jsonb->'completed') with ordinality x(c,ord))
  =(select array_agg(s.id order by s.shipped_at,s.id) from (select * from public.order_shipments
     where id in (select pg_temp.fs_id(4,n) from generate_series(201,350) n) order by shipped_at,id limit 100) s)
 and (select count(*)=150 from public.order_shipments where id in (select pg_temp.fs_id(4,n) from generate_series(201,350) n) and status='delivered')
 and (select count(*)=150 from public.orders where id in (select pg_temp.fs_id(2,n) from generate_series(201,350) n) and status='delivered')
 and (select count(*)=250 from public.order_shipments where id in (select pg_temp.fs_id(4,n) from generate_series(1,400) n) and status='shipping'),
 'delivered shipments complete in dispatch order up to the limit');

-- ---------------------------------------------------------------------------
-- 3. 자동 거래확정
-- ---------------------------------------------------------------------------
-- 배송완료 150건(주문 201~350)의 기한을 고객 id와 엇갈리게 둔다: 주문 번호가 클수록 기한이 오래됐다(구매자는 2 + n % 3이라 고객 순서와 무관하다).
update private.purchase_confirmation_policy set auto_enabled=true,auto_after_days=8,revision=revision+1 where singleton;
insert into private.order_purchase_confirmations(order_id,policy_snapshot) select pg_temp.fs_id(2,n),'{}'::jsonb from generate_series(201,350) n on conflict (order_id) do nothing;
update private.order_purchase_confirmations set auto_due_at=now()-make_interval(mins=>right(order_id::text,4)::integer)
 where order_id in (select pg_temp.fs_id(2,n) from generate_series(201,350) n);
select pg_temp.fs_assert((select count(*)=150 from public.orders o join private.order_purchase_confirmations pc on pc.order_id=o.id
 where o.id in (select pg_temp.fs_id(2,n) from generate_series(201,350) n) and o.status='delivered' and not pc.held and pc.confirmed_at is null and pc.auto_due_at<=now()),'due fixtures');
set local role service_role;
select pg_temp.fs_assert(public.settle_delivered_orders()=150 and public.settle_delivered_orders()=0,'due orders settle in one batch');
reset role;
-- 확정한 순서(done_at)가 기한이 오래된 순서와 같다. 고객 id 순이 아니다.
select pg_temp.fs_assert((select array_agg(o.id order by o.done_at,o.id) from public.orders o where o.id in (select pg_temp.fs_id(2,n) from generate_series(201,350) n))
  =(select array_agg(pc.order_id order by pc.auto_due_at,pc.order_id) from private.order_purchase_confirmations pc where pc.order_id in (select pg_temp.fs_id(2,n) from generate_series(201,350) n))
 and (select array_agg(o.id order by o.done_at,o.id) from public.orders o where o.id in (select pg_temp.fs_id(2,n) from generate_series(201,350) n))
  <>(select array_agg(o.id order by o.user_id,pc.auto_due_at,o.id) from public.orders o join private.order_purchase_confirmations pc on pc.order_id=o.id
     where o.id in (select pg_temp.fs_id(2,n) from generate_series(201,350) n))
 and (select count(*)=150 from public.orders where id in (select pg_temp.fs_id(2,n) from generate_series(201,350) n) and status='done'),
 'automatic confirmation takes the oldest due orders first');
-- 야간 작업 프로시저는 묶음 수를 1~1,000으로만 받는다(묶음마다 커밋하므로 이 트랜잭션 안에서는 돌리지 않는다 — 등록·본문은 order_status_ladder.sql이 본다).
select pg_temp.fs_error('call private.settle_delivered_orders_until_done(0)','invalid_settlement_batches');
select pg_temp.fs_error('call private.settle_delivered_orders_until_done(1001)','invalid_settlement_batches');

select 'import 1,000 unknown rows: '||:'import_seconds_before'||'s -> '||:'import_seconds_after'||'s with 8,000 more shipments; 400 real rows '||:'import_real_seconds'
 ||'s; idle completion '||:'complete_idle_seconds'||'s; targets '||:'targets_seconds'||'s' as fulfillment_scale_timings;
rollback;
