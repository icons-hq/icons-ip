\set ON_ERROR_STOP on
-- 택배 추적 실시간 표시(20261130100000). 스위치가 꺼져 있으면 고객·운영자 진행 칸·즉시 조회 대상·변경 알림 대상·배송 확인 필요가 모두 비어 있다.
-- 켜면 (1) 주문 본인과 운영자만 배송 진행(기준 시각 이후 이벤트, 원본 없음)을 읽고, (2) 새로 기록된 '배송 출발'은 배송 건당 한 번 앱 알림이
-- 되며(같은 기록에 배달완료가 함께 오거나 18시간보다 오래된 것은 제외), (3) 반송·배송 이상·기록 없음·이동 멈춤이 확인할 일로 잡히고
-- 운영 알림 요약에 한 번 올라오며, (4) 즉시 조회 대상과 변경 알림 대상은 1분 안에 조회한 운송장을 뺀다.
-- 합성 계정·주문만 쓰고 끝에서 모두 되돌린다.
begin;
update private.delivery_tracking_settings set auto_delivery_enabled=false where singleton;
update public.shipping_carriers set tracking_number_pattern=null,tracking_number_rule=null where tracking_number_pattern is not null;
do $$ begin
 if to_regclass('private.operator_legacy_fixture_control') is not null then
  raise exception 'Delivery tracking tests must run without the legacy fixture helper';end if;
end $$;
update private.operator_access_state set configured=false,revision=1 where id;

create function pg_temp.tl_id(kind integer,n integer) returns uuid language sql immutable as $$
 select ('f13c0000-0000-'||lpad(kind::text,4,'0')||'-8000-'||lpad(n::text,12,'0'))::uuid;
$$;
create function pg_temp.tl_assert(ok boolean,label text) returns void language plpgsql as $$begin
 if ok is distinct from true then raise exception 'Delivery tracking live assertion: %',label;end if;
end $$;
create function pg_temp.tl_error(statement text,expected text) returns void language plpgsql as $$begin
 begin execute statement;
 exception when others then if sqlstate=expected or sqlerrm=expected then return;end if;raise;end;
 raise exception 'Expected error % from %',expected,statement;
end $$;
create function pg_temp.tl_events(tracking text,events jsonb) returns jsonb language sql immutable as $$
 select jsonb_build_object('carrier','hanjin','trackingNumber',tracking,'outcome','ok','events',
  (select jsonb_agg(e||jsonb_build_object('raw',jsonb_build_object('receiverName','받는분 이름'))) from jsonb_array_elements(events) e));
$$;

-- 계정: 1 주매니저, 2 구매자, 3 다른 회원. 주문 1~5는 구매자의 발주확인·배송 중 택배 주문(배송 건 n = 주문 n).
insert into auth.users(id,aud,role,email,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
select pg_temp.tl_id(1,n),'authenticated','authenticated','tracking-live-'||n||'@example.test',now(),'{}','{}',now(),now()
from generate_series(1,3) n;
update public.profiles set role=(case when right(id::text,2)='01' then 'staff' else 'user' end)::public.user_role,
 nickname='tracking_live_'||right(id::text,2),birth_date='1990-01-01',onboarded_at=now(),consents='{"terms":true,"privacy":true}'
where id::text like 'f13c0000-0000-0001-8000-%';
insert into private.operator_memberships(profile_id,manager_role) values (pg_temp.tl_id(1,1),'primary');
insert into public.ips(id,title,vertical_key) values('tracking-live-ip','합성 추적 IP','character');
insert into public.goods(id,ip_id,name,price,stock,stock_qty) values('tracking-live-good','tracking-live-ip','합성 추적 상품',1000,'ok',100);
insert into public.orders(id,user_id,status,total,shipping_fee,address,confirmed_at)
select pg_temp.tl_id(2,n),pg_temp.tl_id(1,2),'confirmed'::public.order_status,5000,3000,
 jsonb_build_object('recipientName','합성수령인'||n,'phone','0105555100'||n,'postalCode','00123','address1','합성 주소','address2',n||'층','deliveryNote',''),now()-interval '6 days'
from generate_series(1,5) n;
insert into public.order_items(id,order_id,good_id,variant_id,qty,unit_price,good_name_snapshot,good_ip_id_snapshot)
select pg_temp.tl_id(3,n),pg_temp.tl_id(2,n),'tracking-live-good',v.id,1,1000,'합성 추적 상품','tracking-live-ip'
from generate_series(1,5) n cross join (select id from public.goods_variants where good_id='tracking-live-good' and is_default) v;
insert into public.order_shipments(id,order_id,origin_id,origin_name_snapshot,shipping_fee,shipping_fee_snapshot,exported_at)
select pg_temp.tl_id(4,n),pg_temp.tl_id(2,n),'00000000-0000-4000-8000-000000042201'::uuid,'김포',3000,'{}',now()-interval '5 days'
from generate_series(1,5) n;
insert into public.order_shipment_items(order_id,shipment_id,order_item_id,qty)
select pg_temp.tl_id(2,n),pg_temp.tl_id(4,n),pg_temp.tl_id(3,n),1 from generate_series(1,5) n;
set local role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.tl_id(1,1)::text,true);
select pg_temp.tl_assert(bool_and((value->>'ok')::boolean),'fixture dispatch') from jsonb_array_elements(public.admin_import_shipment_tracking_batch(
 (select jsonb_agg(jsonb_build_object('line',n,'reference',pg_temp.tl_id(4,n)::text,'carrier','hanjin','trackingNumber','TL'||lpad(n::text,8,'0'))) from generate_series(1,5) n)));
reset role;
update public.order_shipments set shipped_at=now()-interval '3 days' where id in (select pg_temp.tl_id(4,n) from generate_series(1,5) n);

-- A. 꺼져 있으면 모두 비어 있다. 새 RPC는 운영자(authenticated + 가드) 또는 service_role만 부른다.
select pg_temp.tl_assert(not has_function_privilege('anon','public.shipment_tracking_timeline(public.order_shipments)','execute')
 and not has_function_privilege('anon','public.admin_shipment_tracking_refresh_targets(uuid)','execute')
 and not has_function_privilege('authenticated','public.service_delivery_tracking_due(text,text)','execute')
 and has_function_privilege('service_role','public.service_delivery_tracking_due(text,text)','execute'),'function grants');
set local role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.tl_id(1,2)::text,true);
select pg_temp.tl_assert((select tracking from (select public.shipment_tracking_timeline(s) tracking from public.order_shipments s where s.id=pg_temp.tl_id(4,1)) t) is null,
 'owner sees no progress while off');
select set_config('request.jwt.claim.sub',pg_temp.tl_id(1,1)::text,true);
select pg_temp.tl_assert(public.admin_shipment_tracking_refresh_targets(pg_temp.tl_id(4,1))='{"enabled":false,"targets":[]}'::jsonb,'refresh targets off');
reset role;
set local role service_role;
select pg_temp.tl_assert(public.service_delivery_tracking_due('hanjin','TL00000001')='{"due":false,"enabled":false}'::jsonb,'webhook due off');
reset role;
select pg_temp.tl_assert(private.raise_tracking_attention_alerts(now())=0,'no attention alerts while off');

-- B. 켠다.
update private.delivery_tracking_settings set auto_delivery_enabled=true,provider='fake',enabled_at=now() where singleton;

-- C. 기록: 1 = 배송 출발(1시간 전, 알림), 2 = 배송 출발 뒤 배달완료가 같은 기록에 옴(알림 없음), 3 = 18시간보다 오래된 배송 출발(알림 없음) + 배송 이상,
-- 4 = 기준 시각(출고지시 5일 전)보다 이른 옛 이력 + 5일 전 이동(멈춤), 5 = 기록 없음.
set local role service_role;
select public.service_record_delivery_tracking('fake',jsonb_build_array(
 pg_temp.tl_events('TL00000001',jsonb_build_array(
  jsonb_build_object('eventKey','a1','status','accepted','occurredAt',now()-interval '2 days','description','집화처리','location','김포터미널'),
  jsonb_build_object('eventKey','o1','status','out_for_delivery','occurredAt',now()-interval '1 hour','description','배송출발','location','부천대리점'))),
 pg_temp.tl_events('TL00000002',jsonb_build_array(
  jsonb_build_object('eventKey','o2','status','out_for_delivery','occurredAt',now()-interval '3 hours'),
  jsonb_build_object('eventKey','d2','status','delivered','occurredAt',now()-interval '1 hour'))),
 pg_temp.tl_events('TL00000003',jsonb_build_array(
  jsonb_build_object('eventKey','o3','status','out_for_delivery','occurredAt',now()-interval '30 hours'),
  jsonb_build_object('eventKey','x3','status','exception','occurredAt',now()-interval '20 hours','description','수취인 부재'))),
 pg_temp.tl_events('TL00000004',jsonb_build_array(
  jsonb_build_object('eventKey','old4','status','delivered','occurredAt',now()-interval '40 days'),
  jsonb_build_object('eventKey','t4','status','in_transit','occurredAt',now()-interval '5 days'))),
 jsonb_build_object('carrier','hanjin','trackingNumber','TL00000005','outcome','not_found'))) as recorded \gset
reset role;
select pg_temp.tl_assert(:'recorded'::jsonb='{"recorded":8,"duplicates":0,"ignored":0,"invalid":0}'::jsonb,'events recorded');
-- 배송 출발 알림은 커밋 때 판단한다(지연 제약 트리거) — 시험에서는 즉시로 바꿔 지금 판단하게 한다.
set constraints all immediate;
select pg_temp.tl_assert((select count(*) from public.notifications where user_id=pg_temp.tl_id(1,2) and type='order_out_for_delivery')=1
 and (select dedupe_key||'|'||link_path from public.notifications where user_id=pg_temp.tl_id(1,2) and type='order_out_for_delivery')
  ='order:out_for_delivery:'||pg_temp.tl_id(4,1)||'|/orders/'||pg_temp.tl_id(2,1),'one fresh out-for-delivery notification only');
set constraints all deferred;
-- 같은 이벤트를 다시 받거나 같은 배송 건에 다른 배송 출발이 와도 알림은 한 번이다.
set local role service_role;
select public.service_record_delivery_tracking('fake',jsonb_build_array(pg_temp.tl_events('TL00000001',jsonb_build_array(
 jsonb_build_object('eventKey','o1','status','out_for_delivery','occurredAt',now()-interval '1 hour'),
 jsonb_build_object('eventKey','o1b','status','out_for_delivery','occurredAt',now()-interval '30 minutes')))));
reset role;
set constraints all immediate;
select pg_temp.tl_assert((select count(*) from public.notifications where user_id=pg_temp.tl_id(1,2) and type='order_out_for_delivery')=1,'deduped per shipment');
set constraints all deferred;

-- D. 배송 진행 읽기: 주문 본인은 기준 시각 이후 이벤트만(최근 것부터, 원본 없음), 다른 회원은 행도 계산 칸도 받지 못한다.
set local role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.tl_id(1,2)::text,true);
select tracking as owner_view from public.order_shipments s, lateral (select public.shipment_tracking_timeline(s) tracking) t where s.id=pg_temp.tl_id(4,1) \gset
select tracking as owner_old from public.order_shipments s, lateral (select public.shipment_tracking_timeline(s) tracking) t where s.id=pg_temp.tl_id(4,4) \gset
reset role;
-- 다른 회원이 행을 직접 만들어 계산 함수를 불러도 id로 다시 읽어 막는다.
create temp table tl_row as select * from public.order_shipments where id=pg_temp.tl_id(4,1);
grant select on tl_row to authenticated;
set local role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.tl_id(1,3)::text,true);
select pg_temp.tl_assert(not exists(select 1 from public.order_shipments where id=pg_temp.tl_id(4,1))
 and (select public.shipment_tracking_timeline(row(r.*)::public.order_shipments) from tl_row r) is null,'other member cannot read progress through a crafted row');
select set_config('request.jwt.claim.sub',pg_temp.tl_id(1,1)::text,true);
select pg_temp.tl_assert((select public.shipment_tracking_timeline(row(r.*)::public.order_shipments) from tl_row r)->'trackings'->0->>'trackingNumber'='TL00000001','operator reads progress');
reset role;
select pg_temp.tl_assert(:'owner_view'::jsonb->'trackings'->0->>'trackingNumber'='TL00000001'
 and (select array_agg(e->>'status') from jsonb_array_elements(:'owner_view'::jsonb->'trackings'->0->'events') e)=array['out_for_delivery','out_for_delivery','accepted']
 and :'owner_view'::jsonb->'trackings'->0->'events'->0 ?& array['status','occurredAt','description','location']
 and not (:'owner_view'::text like '%받는분 이름%') and not (:'owner_view'::text like '%raw%')
 and :'owner_view'::jsonb->>'checkedAt' is not null,'owner progress newest first without raw payload');
select pg_temp.tl_assert((select array_agg(e->>'status') from jsonb_array_elements(:'owner_old'::jsonb->'trackings'->0->'events') e)=array['in_transit'],
 'events before the baseline are not shown');

-- E. 배송 확인 필요: 3 배송 이상, 4 이동 멈춤(5일), 5 기록 없음(조회했고 발송 3일 전). 1·2는 없다.
select pg_temp.tl_assert(private.shipment_tracking_attention(pg_temp.tl_id(4,1)) is null
 and private.shipment_tracking_attention(pg_temp.tl_id(4,2)) is null
 and private.shipment_tracking_attention(pg_temp.tl_id(4,3))='exception'
 and private.shipment_tracking_attention(pg_temp.tl_id(4,4))='stalled'
 and private.shipment_tracking_attention(pg_temp.tl_id(4,5))='no_record','attention kinds');
set local role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.tl_id(1,1)::text,true);
select public.admin_shipment_tracking_summaries(array[pg_temp.tl_id(4,1),pg_temp.tl_id(4,3),pg_temp.tl_id(4,5)]) as summaries \gset
reset role;
select pg_temp.tl_assert(:'summaries'::jsonb#>array['shipments',pg_temp.tl_id(4,1)::text,'tracking']
  @>'{"latestStatus":"out_for_delivery","attention":null}'::jsonb
 and :'summaries'::jsonb#>>array['shipments',pg_temp.tl_id(4,1)::text,'tracking','latestEventAt'] is not null
 and :'summaries'::jsonb#>array['shipments',pg_temp.tl_id(4,3)::text,'tracking']@>'{"attention":"exception","latestDescription":"수취인 부재"}'::jsonb
 and :'summaries'::jsonb#>>array['shipments',pg_temp.tl_id(4,5)::text,'tracking','attention']='no_record'
 and :'summaries'::jsonb#>>array['shipments',pg_temp.tl_id(4,5)::text,'tracking','checkedAt'] is not null,'summaries carry attention and latest place');
-- 운영 알림 요약: 한 번 올라오고, 새 건이 없으면 다시 올라오지 않는다.
-- (함수가 넣은 행은 같은 문장의 다른 부분에 보이지 않으므로 문장을 나눈다.)
select private.raise_tracking_attention_alerts(now()) as first_alert \gset
select private.raise_tracking_attention_alerts(now()) as second_alert \gset
select pg_temp.tl_assert(:first_alert=1 and :second_alert=0
 and (select title from private.admin_operation_alerts where event_key like 'system_tracking_attention:%') like '배송 확인 필요 3건%','attention digest alert once');

-- F. 즉시 조회 대상·변경 알림 대상: 방금(1분 안) 조회한 운송장은 빠진다. 1분이 지나면 다시 대상이다. 구매자는 운영자 RPC를 못 부른다.
set local role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.tl_id(1,1)::text,true);
select pg_temp.tl_assert(public.admin_shipment_tracking_refresh_targets(pg_temp.tl_id(4,1))='{"enabled":true,"provider":"fake","targets":[]}'::jsonb,'just polled is skipped');
select set_config('request.jwt.claim.sub',pg_temp.tl_id(1,2)::text,true);
select pg_temp.tl_error(format('select public.admin_shipment_tracking_refresh_targets(%L)',pg_temp.tl_id(4,1)),'42501');
reset role;
update private.shipment_tracking_polls set last_polled_at=now()-interval '2 minutes' where tracking_number='TL00000001';
set local role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.tl_id(1,1)::text,true);
select pg_temp.tl_assert(public.admin_shipment_tracking_refresh_targets(pg_temp.tl_id(4,1))->'targets'='[{"carrier":"hanjin","trackingNumber":"TL00000001"}]'::jsonb,'refresh target after a minute');
reset role;
set local role service_role;
select pg_temp.tl_assert(public.service_delivery_tracking_due('hanjin','tl00000001')->>'due'='true'
 and public.service_delivery_tracking_due('hanjin','TL00000003')->>'due'='false'
 and public.service_delivery_tracking_due('hanjin','TL99999999')->>'due'='false'
 and public.service_delivery_tracking_due('epost','TL00000001')->>'due'='false','webhook due only for known, not just polled numbers');
reset role;

-- G. 배송완료가 되면 진행 칸은 남고(배송 완료 단계까지 보인다) 즉시 조회 대상에서는 빠진다.
set local role service_role;
select public.service_record_delivery_tracking('fake',jsonb_build_array(pg_temp.tl_events('TL00000001',jsonb_build_array(
 jsonb_build_object('eventKey','d1','status','delivered','occurredAt',now()-interval '10 minutes','description','배달완료','location','부천대리점')))));
select pg_temp.tl_assert(jsonb_array_length(public.service_complete_tracked_deliveries(50)->'completed')>=1,'delivered after the final event');
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.tl_id(1,2)::text,true);
select pg_temp.tl_assert((select s.status='delivered' and public.shipment_tracking_timeline(s)->'trackings'->0->'events'->0->>'status'='delivered'
 from public.order_shipments s where s.id=pg_temp.tl_id(4,1)),'delivered shipment keeps its progress');
select set_config('request.jwt.claim.sub',pg_temp.tl_id(1,1)::text,true);
select pg_temp.tl_assert(public.admin_shipment_tracking_refresh_targets(pg_temp.tl_id(4,1))->'targets'='[]'::jsonb,'delivered shipment is not refreshed');
reset role;

-- I. 반송: 반송 기록 뒤 보낸 곳에 '배달완료'가 와도 자동 배송완료하지 않고 '반송 기록'으로 남는다. 반송 구간의 배송 출발은 알림이 없다.
-- 또 먼저 발송한 건(5일 전 발송)에 새로 생긴 반송도 운영 알림 요약에 다시 올라온다.
update public.order_shipments set shipped_at=now()-interval '5 days' where id=pg_temp.tl_id(4,2);
set local role service_role;
select public.service_record_delivery_tracking('fake',jsonb_build_array(pg_temp.tl_events('TL00000002',jsonb_build_array(
 jsonb_build_object('eventKey','r2','status','returned','occurredAt',now()-interval '50 minutes','description','반송'),
 jsonb_build_object('eventKey','o2b','status','out_for_delivery','occurredAt',now()-interval '40 minutes','description','배송출발'),
 jsonb_build_object('eventKey','d2b','status','delivered','occurredAt',now()-interval '20 minutes','description','배달완료','location','김포터미널')))));
reset role;
set constraints all immediate;
select pg_temp.tl_assert((select count(*) from public.notifications where user_id=pg_temp.tl_id(1,2) and type='order_out_for_delivery'
 and dedupe_key='order:out_for_delivery:'||pg_temp.tl_id(4,2))=0,'no arriving-today notification on the way back to the sender');
set constraints all deferred;
-- 주문 2는 이미 배송완료(G 이전 기록의 d2)였으니 반송 판정은 아직 배송 중인 주문 4로 본다.
set local role service_role;
select public.service_record_delivery_tracking('fake',jsonb_build_array(pg_temp.tl_events('TL00000004',jsonb_build_array(
 jsonb_build_object('eventKey','r4','status','returned','occurredAt',now()-interval '30 minutes','description','반송'),
 jsonb_build_object('eventKey','d4','status','delivered','occurredAt',now()-interval '10 minutes','description','배달완료','location','김포터미널')))));
select public.service_complete_tracked_deliveries(50) as after_return \gset
reset role;
select pg_temp.tl_assert(not exists(select 1 from jsonb_array_elements(:'after_return'::jsonb->'completed') c where c->>'shipmentId'=pg_temp.tl_id(4,4)::text)
 and (select status from public.order_shipments where id=pg_temp.tl_id(4,4))='shipping'
 and private.shipment_tracking_attention(pg_temp.tl_id(4,4))='returned','returned parcel delivered back to the sender is not auto-completed');
-- 이 시험은 한 트랜잭션이라 받은 시각(now())이 모두 같다. 운영에서는 기록마다 트랜잭션이 따로라 나중 기록의 받은 시각이 늦다 — 그렇게 맞춘다.
update private.shipment_tracking_events set received_at=now()+interval '1 minute' where event_key='r4';
select private.raise_tracking_attention_alerts(now()) as late_alert \gset
select pg_temp.tl_assert(:late_alert=1,'a new return on an older shipment raises a new digest alert');

-- H. 다시 끄면 진행 칸이 사라진다.
update private.delivery_tracking_settings set auto_delivery_enabled=false where singleton;
set local role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.tl_id(1,2)::text,true);
select pg_temp.tl_assert((select public.shipment_tracking_timeline(s) from public.order_shipments s where s.id=pg_temp.tl_id(4,1)) is null,'switched off hides progress');
reset role;
rollback;
