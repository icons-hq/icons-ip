\set ON_ERROR_STOP on
begin;

-- ============================================================================
-- ICONS · 택배 외 방식·주문제작·예약 발송·착불의 글 필수 해제 (migration 20261128101000, PR #760 후속)
--
--   · 글을 비워도 처리가 끝까지 간다. 글을 채워 보내는 옛 호출은 전과 똑같이 저장된다.
--   · 저장 모양은 읽는 쪽에 맞춘다:
--       배송 방식 변경의 두 글 = 키는 남기고 값 ''(고객 화면의 '고객 요청으로…' 판정이 키 유무)
--       인계·수령 기록의 담당자·확인 내용 = 키 생략
--       예약 발송 예정일 변경 사유 = NULL(발송관리 '지연 메모'가 앞서 적은 메모로 이어진다), 이력 조회의 reason은 문자열 ''
--       주문제작 request.evidence = 키는 남기고 값 ''
--       착불 수납 기록의 note = jsonb null
--   · 남긴 필수는 여전히 거절한다: 배송 업체·기사, 업체 연락처, 수령인 구분, 수령 확인값,
--       발송관리에서 고객이 고른 방식과 다르게 바꾸는 이유, 착불의 수납·반환한 곳·증빙 번호. 길이 상한도 그대로다.
--   · 배송비·결제 금액, 봉인(authenticated만 실행), 운영자 계약 지문은 그대로다.
-- ============================================================================

select 1/case when (select bool_and(has_function_privilege('authenticated',signature,'execute')
   and not has_function_privilege('anon',signature,'execute') and not has_function_privilege('service_role',signature,'execute'))
  from unnest(array[
   'public.admin_select_shipment_delivery_method(uuid,text,uuid,text,text,boolean,timestamptz,uuid)',
   'public.admin_record_shipment_delivery(uuid,text,jsonb,text,timestamptz,uuid)',
   'public.admin_dispatch_apply_delivery(jsonb,text,text,jsonb,uuid)',
   'public.admin_change_shipment_preorder_date(uuid,date,text,timestamptz)',
   'public.admin_list_shipment_promise_changes(uuid)',
   'public.admin_change_order_production(uuid,text,bigint,uuid,uuid,uuid,text)',
   'public.admin_record_shipping_collect_event(uuid,uuid,integer,uuid,text,bigint,timestamptz,text,uuid,text,text,uuid)']) signature)
 then 1 else 0 end as assert_sealed_acl;
-- 다시 정의한 일곱 함수의 계약(권한·구분)이 전과 같고 본문 지문이 지금 정의와 맞는다.
select 1/case when (select count(*)=7 and bool_and(md5(p.prosrc)=c.body_md5 and not c.legacy_admin_only) and
   array_agg(c.capability||'|'||c.guard_kind order by p.proname)=array['sales.manage|manual','sales.manage|write','sales.dispatch|write',
    'sales.manage|read','sales.dispatch|write','sales.manage|manual','sales.manage|write']
  from private.operator_rpc_contracts c join pg_proc p on p.oid=to_regprocedure(c.signature)
  where p.proname in('admin_select_shipment_delivery_method','admin_record_shipment_delivery','admin_dispatch_apply_delivery',
   'admin_change_shipment_preorder_date','admin_list_shipment_promise_changes','admin_change_order_production','admin_record_shipping_collect_event'))
 then 1 else 0 end as assert_contracts_reregistered;

create function pg_temp.expect_error(statement text,expected text,expected_state text default null) returns void language plpgsql as $$begin
 begin execute statement;exception when others then
  if position(expected in sqlerrm)>0 and (expected_state is null or sqlstate=expected_state) then return;end if;raise;end;
 raise exception 'Expected error: %',expected;
end $$;
insert into auth.users(id,aud,role,email,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at) values
 ('b3de0000-0000-4000-8000-000000000001','authenticated','authenticated','delivery-text-operator@example.test',now(),'{}','{}',now(),now()),
 ('b3de0000-0000-4000-8000-000000000002','authenticated','authenticated','delivery-text-buyer@example.test',now(),'{}','{}',now(),now());
update public.profiles set nickname='TEST 글 선택 '||right(id::text,1),birth_date='2000-01-01',onboarded_at=now(),consents='{"terms":true,"privacy":true}',
 role=case when id='b3de0000-0000-4000-8000-000000000001' then 'admin'::public.user_role else 'user'::public.user_role end
 where id in('b3de0000-0000-4000-8000-000000000001','b3de0000-0000-4000-8000-000000000002');
insert into private.operator_memberships(profile_id,manager_role) values('b3de0000-0000-4000-8000-000000000001','primary');
update private.operator_access_state set configured=true where id;
-- 주문제작 기록은 로그인 세션까지 본다(private.production_identity).
insert into auth.sessions(id,user_id,created_at,updated_at,not_after)
 values('b3de0000-0000-4000-9000-000000000001','b3de0000-0000-4000-8000-000000000001',now(),now(),now()+interval '1 hour');
create function pg_temp.as_actor(p uuid,session uuid default null) returns void language plpgsql as $$begin
 perform set_config('request.jwt.claim.sub',p::text,true);
 perform set_config('request.jwt.claims',jsonb_strip_nulls(jsonb_build_object('sub',p,'role','authenticated','session_id',session))::text,true);
end $$;
insert into public.ips(id,title,vertical_key) values('delivery-text-ip','TEST 글 선택 IP','character');
insert into public.goods(id,ip_id,name,price,stock,stock_qty) values('delivery-text-goods','delivery-text-ip','TEST 글 선택 상품',10000,'ok',100);
insert into public.fulfillment_origins(id,code,name,base_fee,return_address,is_active)
 values('b3de0000-0000-4000-8000-0000000000f1','delivery-text-origin','TEST 글 선택 출고지',0,'합성 반송 주소',true);
insert into private.fulfillment_delivery_policies(id,origin_id,method,state,terms,revision,activated_at) values
 ('b3de0000-0000-4000-8000-0000000000a1','b3de0000-0000-4000-8000-0000000000f1','quick','active',
  '{"contactName":"합성 퀵 담당","contactPhone":"02-0000-0000","handoffLocation":"TEST 인계 장소","handoffInstructions":"TEST 인계 안내","appointmentInstructions":"TEST 예약 안내","allowDelegate":false,"completionInstructions":"TEST 완료 기준","cancellationInstructions":"TEST 취소 안내","approvalReference":null}',1,now());
-- 주문 1건 = 배송 건 1건. 예약 상품이면 주문 당시 발송 예정일을 함께 넣는다. 돌려주는 값은 배송 건 번호다.
create function pg_temp.order_with(n integer,status public.order_status,promised date default null) returns uuid language plpgsql as $$
declare oid uuid:=('b3de0000-0000-4001-8000-'||lpad(n::text,12,'0'))::uuid;item uuid:=('b3de0000-0000-4003-8000-'||lpad(n::text,12,'0'))::uuid;
 sid uuid:=('b3de0000-0000-4002-8000-'||lpad(n::text,12,'0'))::uuid;
begin
 insert into public.orders(id,user_id,status,total,shipping_fee,address,confirmed_at) values(oid,'b3de0000-0000-4000-8000-000000000002',status,13000,3000,
  '{"recipientName":"TEST 수령인","phone":"01000000000","postalCode":"12345","address1":"합성 주소"}',case when status<>'paid' then now() end);
 insert into public.order_items(id,order_id,good_id,qty,unit_price,good_name_snapshot,good_ip_id_snapshot,variant_id)
  values(item,oid,'delivery-text-goods',1,10000,'TEST 글 선택 상품','delivery-text-ip',(select id from public.goods_variants where good_id='delivery-text-goods' and is_default));
 insert into public.order_shipments(id,order_id,origin_id,origin_name_snapshot,shipping_fee,shipping_fee_snapshot,status,original_expected_ship_date,expected_ship_date)
  values(sid,oid,'b3de0000-0000-4000-8000-0000000000f1','TEST 글 선택 출고지',3000,'{}','ready',promised,promised);
 insert into public.order_shipment_items(order_id,shipment_id,order_item_id,qty) values(oid,sid,item,1);
 insert into public.payments(id,user_id,purpose,ref_id,provider,amount,status,payment_key,idempotency_key)
  values(('b3de0000-0000-4004-8000-'||lpad(n::text,12,'0'))::uuid,'b3de0000-0000-4000-8000-000000000002','order',oid,'toss',13000,'paid','pk-delivery-text-'||n,'idem-delivery-text-'||n);
 return sid;
end $$;
select pg_temp.order_with(1,'confirmed') as s1 \gset
select pg_temp.order_with(2,'confirmed') as s2 \gset
select pg_temp.order_with(3,'confirmed') as s3 \gset
select pg_temp.order_with(4,'confirmed',(now() at time zone 'Asia/Seoul')::date+7) as s4 \gset
select pg_temp.order_with(5,'paid') as s5 \gset
select pg_temp.order_with(6,'confirmed') as s6 \gset
\set operator 'b3de0000-0000-4000-8000-000000000001'
\set buyer 'b3de0000-0000-4000-8000-000000000002'
\set session 'b3de0000-0000-4000-9000-000000000001'
\set quick_policy 'b3de0000-0000-4000-8000-0000000000a1'
select jsonb_agg(jsonb_build_object('id',id,'total',total,'shippingFee',shipping_fee) order by id) as money_before
 from public.orders where id::text like 'b3de0000-0000-4001-8000-%' \gset
select jsonb_agg(jsonb_build_object('id',id,'fee',shipping_fee,'snapshot',shipping_fee_snapshot) order by id) as fees_before
 from public.order_shipments where id::text like 'b3de0000-0000-4002-8000-%' \gset

-- ----------------------------------------------------------------------------
-- [O9] 배송 방식 바꾸기(고객 요청 길): 두 글이 비어도 바뀌고, '고객 요청' 판정은 그대로다.
-- ----------------------------------------------------------------------------
select updated_at as s1_version from public.order_shipments where id=:'s1' \gset
select updated_at as s2_version from public.order_shipments where id=:'s2' \gset
select pg_temp.as_actor(:'operator');
set local role authenticated;
-- 글 없이(null), 배송비 유지 확인 값도 없이 바꾼다.
select public.admin_select_shipment_delivery_method(:'s1','quick',:'quick_policy',null,null,null,:'s1_version','b3de0000-0000-4005-8000-000000000001') as s1_selected \gset
select 1/case when :'s1_selected'::jsonb->>'ok'='true' and :'s1_selected'::jsonb->>'replayed'='false' then 1 else 0 end as assert_method_changed_without_text;
-- 같은 처리 번호를 빈 글('')·확인 false로 다시 보내도 같은 요청이다. 다른 글로 다시 보내면 충돌이다.
select 1/case when public.admin_select_shipment_delivery_method(:'s1','quick',:'quick_policy','','  ',false,:'s1_version','b3de0000-0000-4005-8000-000000000001')->>'replayed'='true'
 then 1 else 0 end as assert_empty_text_replay_is_one_record;
select pg_temp.expect_error(format('select public.admin_select_shipment_delivery_method(%L,%L,%L,%L,null,true,%L,%L)',
 :'s1','quick',:'quick_policy','다른 요청 글',:'s1_version','b3de0000-0000-4005-8000-000000000001'),'delivery_operation_conflict','PT409');
-- 글을 채워 보내는 옛 호출은 전과 같이 앞뒤 공백만 떼고 저장된다.
select public.admin_select_shipment_delivery_method(:'s2','quick',:'quick_policy','  TEST 고객 전화 요청 ','TEST 배송비 유지 동의',true,:'s2_version','b3de0000-0000-4005-8000-000000000002');
-- 2,000자 상한은 그대로다.
select pg_temp.expect_error(format('select public.admin_select_shipment_delivery_method(%L,%L,%L,%L,null,true,%L,gen_random_uuid())',
 :'s3','quick',:'quick_policy',repeat('가',2001),now()::text),'invalid_delivery_selection','22023');
select pg_temp.expect_error(format('select public.admin_select_shipment_delivery_method(%L,%L,%L,null,%L,true,%L,gen_random_uuid())',
 :'s3','quick',:'quick_policy',repeat('가',2001),now()::text),'invalid_delivery_selection','22023');
-- 어드민 이력에는 두 글이 문자열 ''로 실린다(화면의 '고객 요청' 꼬리표가 문자열인지로 가른다).
select public.admin_read_shipment_delivery(:'s1') as s1_read \gset
select 1/case when :'s1_read'::jsonb#>'{history,0,evidence,customerRequestReference}'='""'::jsonb
 and :'s1_read'::jsonb#>'{history,0,evidence,feeConsentReference}'='""'::jsonb
 and :'s1_read'::jsonb#>>'{summary,changedBy}'='customer' and :'s1_read'::jsonb#>>'{summary,method}'='quick'
 then 1 else 0 end as assert_admin_history_keeps_string_keys;
reset role;
select 1/case when (select evidence ? 'customerRequestReference' and evidence ? 'feeConsentReference'
   and evidence->>'customerRequestReference'='' and evidence->>'feeConsentReference'=''
   and evidence->>'fromMethod'='parcel' and evidence->>'toMethod'='quick' and evidence->>'feeRule'='order_fee_unchanged'
  from private.shipment_delivery_operations where id='b3de0000-0000-4005-8000-000000000001')
 and (select count(*)=1 from private.shipment_delivery_operations where shipment_id=:'s1')
 -- 고객 주문 화면의 "고객 요청으로 배송 방식을 변경…" 문구가 이 값에 묶여 있다.
 and private.shipment_delivery_summary(:'s1')->>'changedBy'='customer'
 and (select delivery_method='quick' and delivery_method_snapshot->>'feeRule'='order_fee_unchanged' and status='ready' from public.order_shipments where id=:'s1')
 and (select evidence->>'customerRequestReference'='TEST 고객 전화 요청' and evidence->>'feeConsentReference'='TEST 배송비 유지 동의'
  from private.shipment_delivery_operations where id='b3de0000-0000-4005-8000-000000000002')
 and private.shipment_delivery_summary(:'s2')->>'changedBy'='customer'
 and (select delivery_method='parcel' from public.order_shipments where id=:'s3')
 -- 감사 기록에는 전처럼 글이 없다.
 and (select count(*)=1 from public.audit_log where action='admin.shipment.delivery_method_selected' and target='order:b3de0000-0000-4001-8000-000000000001'
  and diff->>'operationId'='b3de0000-0000-4005-8000-000000000001' and not diff ? 'customerRequestReference')
 then 1 else 0 end as assert_empty_text_keeps_customer_request_meaning;

-- ----------------------------------------------------------------------------
-- [O10] 인계·수령 기록: 담당자·확인 내용 없이 기록하고, 그 키는 기록에 싣지 않는다.
-- ----------------------------------------------------------------------------
select updated_at as s1_version from public.order_shipments where id=:'s1' \gset
select updated_at as s2_version from public.order_shipments where id=:'s2' \gset
select jsonb_build_object('providerName','TEST 퀵 업체','providerPhone','02-1234-5678','occurredAt',to_jsonb(clock_timestamp())#>>'{}') as s1_handoff \gset
select pg_temp.as_actor(:'operator');
set local role authenticated;
-- 남긴 필수: 배송 업체·기사와 업체 연락처가 없으면 거절한다. 적은 담당자·확인 내용의 형식·길이 검사도 그대로다.
select pg_temp.expect_error(format('select public.admin_record_shipment_delivery(%L,%L,%L::jsonb,null,%L,gen_random_uuid())',
 :'s1','quick_handoff',(:'s1_handoff'::jsonb-'providerName')::text,:'s1_version'),'invalid_delivery_evidence','22023');
select pg_temp.expect_error(format('select public.admin_record_shipment_delivery(%L,%L,%L::jsonb,null,%L,gen_random_uuid())',
 :'s1','quick_handoff',(:'s1_handoff'::jsonb||'{"providerPhone":""}')::text,:'s1_version'),'invalid_delivery_evidence','22023');
select pg_temp.expect_error(format('select public.admin_record_shipment_delivery(%L,%L,%L::jsonb,null,%L,gen_random_uuid())',
 :'s1','quick_handoff',(:'s1_handoff'::jsonb||jsonb_build_object('operatorName',repeat('가',101)))::text,:'s1_version'),'invalid_delivery_evidence','22023');
select pg_temp.expect_error(format('select public.admin_record_shipment_delivery(%L,%L,%L::jsonb,null,%L,gen_random_uuid())',
 :'s1','quick_handoff',(:'s1_handoff'::jsonb||'{"handoffReference":7}')::text,:'s1_version'),'invalid_delivery_evidence','22023');
select pg_temp.expect_error(format('select public.admin_record_shipment_delivery(%L,%L,%L::jsonb,null,%L,gen_random_uuid())',
 :'s1','quick_handoff',(:'s1_handoff'::jsonb||'{"memo":"TEST"}')::text,:'s1_version'),'invalid_delivery_evidence','22023');
select public.admin_record_shipment_delivery(:'s1','quick_handoff',:'s1_handoff',null,:'s1_version','b3de0000-0000-4005-8000-000000000011') as s1_handed \gset
select 1/case when :'s1_handed'::jsonb->>'ok'='true' and :'s1_handed'::jsonb->>'replayed'='false' then 1 else 0 end as assert_handoff_without_operator;
-- 빈 글·null로 보낸 같은 처리 번호는 같은 요청이다(키를 뺀 것과 같은 지문).
select 1/case when public.admin_record_shipment_delivery(:'s1','quick_handoff',:'s1_handoff'::jsonb||'{"operatorName":"","handoffReference":null}',null,
 :'s1_version','b3de0000-0000-4005-8000-000000000011')->>'replayed'='true' then 1 else 0 end as assert_blank_optional_fields_replay;
-- 글을 채워 보내는 옛 호출은 전과 같이 모든 키가 남는다.
select public.admin_record_shipment_delivery(:'s2','quick_handoff',:'s1_handoff'::jsonb||'{"operatorName":" TEST 출고 담당 ","handoffReference":"TEST 접수번호 12345"}',null,
 :'s2_version','b3de0000-0000-4005-8000-000000000012');
reset role;
select updated_at as s1_version from public.order_shipments where id=:'s1' \gset
-- 수령은 고객이 발급한 확인값으로 끝낸다(확인값 검사는 그대로).
select pg_temp.as_actor(:'buyer');
set local role authenticated;
select public.issue_shipment_receipt_confirmation(:'s1')->>'code' as s1_code \gset
select pg_temp.as_actor(:'operator');
select jsonb_build_object('recipientKind','self','occurredAt',to_jsonb(clock_timestamp())#>>'{}') as s1_receipt \gset
select pg_temp.expect_error(format('select public.admin_record_shipment_delivery(%L,%L,%L::jsonb,%L,%L,gen_random_uuid())',
 :'s1','quick_receive',(:'s1_receipt'::jsonb-'recipientKind')::text,:'s1_code',:'s1_version'),'invalid_delivery_evidence','22023');
select pg_temp.expect_error(format('select public.admin_record_shipment_delivery(%L,%L,%L::jsonb,null,%L,gen_random_uuid())',
 :'s1','quick_receive',:'s1_receipt',:'s1_version'),'invalid_delivery_evidence','22023');
select public.admin_record_shipment_delivery(:'s1','quick_receive',:'s1_receipt',:'s1_code',:'s1_version','b3de0000-0000-4005-8000-000000000013') as s1_received \gset
select 1/case when :'s1_received'::jsonb->>'ok'='true' then 1 else 0 end as assert_receive_without_operator;
-- 이력에는 있는 키만 실린다.
select public.admin_read_shipment_delivery(:'s1')->'history' as s1_history \gset
select 1/case when (select count(*)=3 from jsonb_array_elements(:'s1_history'::jsonb))
 and not exists(select 1 from jsonb_array_elements(:'s1_history'::jsonb) row where row->'evidence' ?| array['operatorName','handoffReference','receiptReference'])
 then 1 else 0 end as assert_history_omits_blank_fields;
reset role;
select 1/case when (select not evidence ?| array['operatorName','handoffReference','receiptReference']
   and evidence->>'providerName'='TEST 퀵 업체' and evidence->>'providerPhone'='02-1234-5678' and evidence ? 'occurredAt' and evidence ? 'selectionId'
  from private.shipment_delivery_operations where id='b3de0000-0000-4005-8000-000000000011')
 and (select not evidence ?| array['operatorName','handoffReference','receiptReference'] and evidence->>'recipientKind'='self'
  from private.shipment_delivery_operations where id='b3de0000-0000-4005-8000-000000000013')
 and (select evidence->>'operatorName'='TEST 출고 담당' and evidence->>'handoffReference'='TEST 접수번호 12345'
  from private.shipment_delivery_operations where id='b3de0000-0000-4005-8000-000000000012')
 and (select status='delivered' and shipped_at is not null and delivered_at is not null and carrier is null and tracking_number is null from public.order_shipments where id=:'s1')
 and (select status='delivered' from public.orders where id='b3de0000-0000-4001-8000-000000000001')
 and (select status='shipping' from public.order_shipments where id=:'s2')
 -- 고객 화면의 배송 업체는 전처럼 인계 기록에서 온다.
 and private.shipment_delivery_summary(:'s1')->>'providerName'='TEST 퀵 업체'
 and (select consumed_at is not null and consumed_operation_id='b3de0000-0000-4005-8000-000000000013' from private.shipment_receipt_confirmations where shipment_id=:'s1')
 then 1 else 0 end as assert_handoff_and_receipt_complete_without_text;

-- ----------------------------------------------------------------------------
-- [O11] 발송관리 [택배 외 발송처리]: 인계 담당자·인계 확인 내용 없이. 고객이 고른 방식과 다르게 바꾸는 이유는 여전히 필수다.
-- ----------------------------------------------------------------------------
select jsonb_build_array(jsonb_build_object('shipmentId',id,'updatedAt',updated_at)) as s3_targets from public.order_shipments where id=:'s3' \gset
select jsonb_build_object('providerName','TEST 직배 업체','providerPhone','02-9876-5432','occurredAt',to_jsonb(clock_timestamp())#>>'{}') as s3_handoff \gset
select pg_temp.as_actor(:'operator');
set local role authenticated;
select pg_temp.expect_error(format('select public.admin_dispatch_apply_delivery(%L::jsonb,%L,%L,%L::jsonb,gen_random_uuid())',
 :'s3_targets','quick','TEST 이유',(:'s3_handoff'::jsonb-'providerPhone')::text),'invalid_delivery_evidence','22023');
select pg_temp.expect_error(format('select public.admin_dispatch_apply_delivery(%L::jsonb,%L,%L,%L::jsonb,gen_random_uuid())',
 :'s3_targets','quick','TEST 이유',(:'s3_handoff'::jsonb||jsonb_build_object('handoffReference',repeat('가',2001)))::text),'invalid_delivery_evidence','22023');
select public.admin_dispatch_apply_delivery(:'s3_targets'::jsonb,'quick',null,:'s3_handoff'::jsonb,gen_random_uuid()) as s3_no_reason \gset
select 1/case when :'s3_no_reason'::jsonb#>>'{results,0,error}'='dispatch_method_reason_required' and :'s3_no_reason'::jsonb->>'failed'='1'
 then 1 else 0 end as assert_dispatch_reason_still_required;
select public.admin_dispatch_apply_delivery(:'s3_targets'::jsonb,'quick','TEST 근거리 퀵 발송',:'s3_handoff'::jsonb,'b3de0000-0000-4005-8000-000000000021') as s3_applied \gset
select 1/case when :'s3_applied'::jsonb->>'changed'='1' and :'s3_applied'::jsonb->>'handedOff'='1' and :'s3_applied'::jsonb->>'failed'='0'
 and :'s3_applied'::jsonb->>'replayed'='false' then 1 else 0 end as assert_dispatch_handoff_without_operator;
select 1/case when public.admin_dispatch_apply_delivery(:'s3_targets'::jsonb,'quick','TEST 근거리 퀵 발송',:'s3_handoff'::jsonb||'{"operatorName":" ","handoffReference":null}','b3de0000-0000-4005-8000-000000000021')
  =(:'s3_applied'::jsonb||'{"replayed":true}') then 1 else 0 end as assert_dispatch_blank_fields_replay;
reset role;
select 1/case when (select status='shipping' and delivery_method='quick' and shipped_at is not null from public.order_shipments where id=:'s3')
 and (select count(*)=1 from private.shipment_delivery_operations where shipment_id=:'s3' and kind='quick_handoff'
  and not evidence ?| array['operatorName','handoffReference'] and evidence->>'providerName'='TEST 직배 업체' and evidence->>'source'='dispatch_console')
 and (select count(*)=1 from private.shipment_delivery_operations where shipment_id=:'s3' and kind='method_selected' and evidence->>'dispatchReason'='TEST 근거리 퀵 발송')
 and private.shipment_delivery_summary(:'s3')->>'changedBy'='store'
 and (select not (diff#>'{request,handoff}') ?| array['operatorName','handoffReference'] and diff#>>'{request,handoff,providerPhone}'='02-9876-5432'
  from public.audit_log where id='b3de0000-0000-4005-8000-000000000021')
 then 1 else 0 end as assert_dispatch_handoff_omits_blank_fields;

-- ----------------------------------------------------------------------------
-- [O12] 예약 발송 예정일: 이유 없이 바꾸면 사유는 NULL이고, 발송관리의 지연 메모는 앞서 적은 메모로 이어진다.
-- ----------------------------------------------------------------------------
\set s4_order 'b3de0000-0000-4001-8000-000000000004'
select (now() at time zone 'Asia/Seoul')::date+10 as date_a,(now() at time zone 'Asia/Seoul')::date+12 as date_b,(now() at time zone 'Asia/Seoul')::date+14 as date_c \gset
select pg_temp.as_actor(:'operator');
set local role authenticated;
select public.admin_upsert_order_dispatch_delay(:'s4_order','TEST 앞서 적은 지연 메모',null);
reset role;
select updated_at as s4_version from public.order_shipments where id=:'s4' \gset
set local role authenticated;
select pg_temp.expect_error(format('select public.admin_change_shipment_preorder_date(%L,%L,%L,%L)',:'s4',:'date_a',repeat('가',2001),:'s4_version'),'invalid_preorder_shipment_promise','22023');
select public.admin_change_shipment_preorder_date(:'s4',:'date_a',null,:'s4_version') as s4_changed \gset
select 1/case when :'s4_changed'::jsonb->>'changed'='true' then 1 else 0 end as assert_promise_changed_without_reason;
-- 이력 조회는 전과 같이 문자열을 돌려준다(없으면 '').
select 1/case when public.admin_list_shipment_promise_changes(:'s4')#>'{0,reason}'='""'::jsonb
 and public.admin_read_shipment_preorder_promise(:'s4')#>'{changes,0,reason}'='""'::jsonb
 and public.admin_read_shipment_preorder_promise(:'s4')->>'expectedShipDate'=:'date_a'
 then 1 else 0 end as assert_promise_history_reason_is_empty_string;
-- 발송관리 세 조회의 지연 메모가 앞서 적은 메모 그대로다.
select 1/case when (select row->>'delayReason' from jsonb_array_elements(public.admin_search_shipments_notice_console('ready',p_origin_id:='b3de0000-0000-4000-8000-0000000000f1')->'rows') row where row->>'id'=:'s4')='TEST 앞서 적은 지연 메모'
 and (select row->>'delayReason' from jsonb_array_elements(public.admin_search_shipments_console('ready',p_origin_id:='b3de0000-0000-4000-8000-0000000000f1')->'rows') row where row->>'id'=:'s4')='TEST 앞서 적은 지연 메모'
 and (select row->>'delayReason' from jsonb_array_elements(public.admin_search_shipments('ready','b3de0000-0000-4000-8000-0000000000f1')->'rows') row where row->>'id'=:'s4')='TEST 앞서 적은 지연 메모'
 then 1 else 0 end as assert_delay_memo_survives_reasonless_change;
reset role;
select updated_at as s4_version from public.order_shipments where id=:'s4' \gset
set local role authenticated;
-- 이유를 적으면 전과 같이 그 이유가 이력과 지연 메모에 보인다.
select public.admin_change_shipment_preorder_date(:'s4',:'date_b','  TEST 공장 입고 지연 ',:'s4_version');
select 1/case when public.admin_list_shipment_promise_changes(:'s4')#>>'{0,reason}'='TEST 공장 입고 지연'
 and (select row->>'delayReason' from jsonb_array_elements(public.admin_search_shipments_notice_console('ready',p_origin_id:='b3de0000-0000-4000-8000-0000000000f1')->'rows') row where row->>'id'=:'s4')='TEST 공장 입고 지연'
 then 1 else 0 end as assert_reason_still_shown_when_written;
reset role;
select updated_at as s4_version from public.order_shipments where id=:'s4' \gset
set local role authenticated;
-- 빈 글('')로 또 바꾸면 다시 NULL이라 지연 메모가 보인다.
select public.admin_change_shipment_preorder_date(:'s4',:'date_c','   ',:'s4_version');
select 1/case when (select row->>'delayReason' from jsonb_array_elements(public.admin_search_shipments_notice_console('ready',p_origin_id:='b3de0000-0000-4000-8000-0000000000f1')->'rows') row where row->>'id'=:'s4')='TEST 앞서 적은 지연 메모'
 and jsonb_array_length(public.admin_list_shipment_promise_changes(:'s4'))=3
 then 1 else 0 end as assert_blank_reason_is_null_again;
reset role;
select 1/case when (select array_agg(reason order by created_at,id) from private.order_shipment_promise_changes where shipment_id=:'s4')=array[null,'TEST 공장 입고 지연',null]::text[]
 and (select expected_ship_date=:'date_c'::date and original_expected_ship_date=(now() at time zone 'Asia/Seoul')::date+7 from public.order_shipments where id=:'s4')
 and (select count(*)=2 from public.audit_log where action='admin.shipment.preorder_promise_changed' and target='order:'||:'s4_order' and diff->'reason'='null'::jsonb)
 and (select count(*)=1 from public.audit_log where action='admin.shipment.preorder_promise_changed' and target='order:'||:'s4_order' and diff->>'reason'='TEST 공장 입고 지연')
 then 1 else 0 end as assert_promise_reason_null_storage;
-- 테이블은 빈 글('')을 받지 않는다 — 비운 사유는 NULL 하나로만 남는다.
select pg_temp.expect_error(format('insert into private.order_shipment_promise_changes(shipment_id,from_date,to_date,reason,actor_id) values(%L,%L,%L,%L,%L)',
 :'s4',:'date_a',:'date_b','',:'operator'),'order_shipment_promise_changes_reason_check','23514');

-- ----------------------------------------------------------------------------
-- [O13] 주문제작: 제작 확인 내용 없이 시작·완료를 기록한다. 기록의 evidence 키는 ''로 남는다.
-- ----------------------------------------------------------------------------
\set s5_order 'b3de0000-0000-4001-8000-000000000005'
\set job 'b3de0000-0000-4006-8000-000000000001'
insert into public.payment_attempts(id,provider,user_id,purpose,ref_id,amount,state,idempotency_key,provider_order_id,provider_product_code,payment_id,expires_at)
 values('b3de0000-0000-4007-8000-000000000005','toss',:'buyer','order',:'s5_order',13000,'approved','attempt-delivery-text-5','provider-delivery-text-5','delivery-text-code',
  'b3de0000-0000-4004-8000-000000000005',now()+interval '1 hour');
insert into private.payment_provider_evidence(payment_attempt_id,evidence_kind,approved_at) values('b3de0000-0000-4007-8000-000000000005','confirm',now());
insert into private.order_production_jobs(id,order_id,order_item_id,terms,basis_at,due_at)
 values(:'job',:'s5_order','b3de0000-0000-4003-8000-000000000005',
  '{"version":1,"goodId":"delivery-text-goods","revision":1,"leadDays":5,"dayBasis":"calendar","closedDates":[],"publicNote":"TEST 결제 확인 후 제작"}',now(),now()+interval '5 days');
select pg_temp.as_actor(:'operator',:'session');
set local role authenticated;
-- 1,000자 상한과 제어 문자 검사는 그대로다.
select pg_temp.expect_error(format('select public.admin_change_order_production(%L,%L,1,gen_random_uuid(),%L,%L,%L)',:'job','start',:'operator',:'session',repeat('가',1001)),'invalid_parameter_value','22023');
select pg_temp.expect_error(format('select public.admin_change_order_production(%L,%L,1,gen_random_uuid(),%L,%L,%L)',:'job','start',:'operator',:'session',E'TEST\n줄바꿈'),'invalid_parameter_value','22023');
select public.admin_change_order_production(:'job','start',1,'b3de0000-0000-4005-8000-000000000031',:'operator',:'session',null) as job_started \gset
select 1/case when :'job_started'::jsonb->>'state'='started' and :'job_started'::jsonb->>'revision'='2' then 1 else 0 end as assert_production_started_without_text;
-- null로 보낸 요청을 ''로 다시 보내도 같은 요청이다.
select 1/case when public.admin_change_order_production(:'job','start',1,'b3de0000-0000-4005-8000-000000000031',:'operator',:'session','  ')=:'job_started'::jsonb
 then 1 else 0 end as assert_production_blank_replay;
select pg_temp.expect_error(format('select public.admin_change_order_production(%L,%L,1,%L,%L,%L,%L)',:'job','start','b3de0000-0000-4005-8000-000000000031',:'operator',:'session','다른 글'),
 'production_operation_conflict','PT409');
select public.admin_change_order_production(:'job','complete',2,'b3de0000-0000-4005-8000-000000000032',:'operator',:'session','') as job_completed \gset
select 1/case when :'job_completed'::jsonb->>'state'='completed' then 1 else 0 end as assert_production_completed_without_text;
-- 운영자 이력의 evidence는 전과 같이 문자열이다(없으면 '').
select 1/case when public.admin_get_order_production(:'s5_order')#>'{jobs,0,history,0,evidence}'='""'::jsonb
 and public.admin_get_order_production(:'s5_order')#>'{jobs,0,history,1,evidence}'='""'::jsonb
 and public.admin_get_order_production(:'s5_order')#>>'{jobs,0,state}'='completed'
 then 1 else 0 end as assert_production_history_evidence_is_empty_string;
reset role;
select 1/case when (select state='completed' and started_at is not null and completed_at is not null and revision=3 from private.order_production_jobs where id=:'job')
 and (select count(*)=2 and bool_and(request ? 'evidence' and request->>'evidence'='') from private.order_production_events where job_id=:'job')
 and (select count(*)=2 and bool_and(diff ? 'evidence' and diff->>'evidence'='') from public.audit_log where id in('b3de0000-0000-4005-8000-000000000031','b3de0000-0000-4005-8000-000000000032'))
 then 1 else 0 end as assert_production_evidence_key_kept_empty;

-- ----------------------------------------------------------------------------
-- [O14] 착불 수납 기록: '확인한 내용' 없이 기록한다(note = null). 수납·반환한 곳과 증빙 번호는 여전히 필수다.
-- ----------------------------------------------------------------------------
\set s6_order 'b3de0000-0000-4001-8000-000000000006'
insert into private.shipping_collect_obligations(shipment_id,order_id,amount,contract_snapshot) values(:'s6',:'s6_order',3000,'{}');
select clock_timestamp() as collected_at \gset
select pg_temp.as_actor(:'operator');
set local role authenticated;
select pg_temp.expect_error(format('select public.admin_record_shipping_collect_event(%L,%L,1,gen_random_uuid(),%L,3000,%L,null,null,%L,null,%L)',
 :'s6_order',:'s6','collected',:'collected_at','TEST-REF',:'operator'),'invalid_shipping_collect_evidence','22023');
select pg_temp.expect_error(format('select public.admin_record_shipping_collect_event(%L,%L,1,gen_random_uuid(),%L,3000,%L,%L,null,%L,null,%L)',
 :'s6_order',:'s6','collected',:'collected_at','TEST 운송사','',:'operator'),'invalid_shipping_collect_evidence','22023');
select pg_temp.expect_error(format('select public.admin_record_shipping_collect_event(%L,%L,1,gen_random_uuid(),%L,3000,%L,%L,null,null,null,%L)',
 :'s6_order',:'s6','collected',:'collected_at','TEST 운송사',:'operator'),'invalid_shipping_collect_evidence','22023');
-- 적은 '확인한 내용'의 형식 검사(앞뒤 공백·1,000자·제어 문자)는 그대로다.
select pg_temp.expect_error(format('select public.admin_record_shipping_collect_event(%L,%L,1,gen_random_uuid(),%L,3000,%L,%L,null,%L,%L,%L)',
 :'s6_order',:'s6','collected',:'collected_at','TEST 운송사','TEST-REF',' 앞 공백',:'operator'),'invalid_shipping_collect_evidence','22023');
select pg_temp.expect_error(format('select public.admin_record_shipping_collect_event(%L,%L,1,gen_random_uuid(),%L,3000,%L,%L,null,%L,%L,%L)',
 :'s6_order',:'s6','collected',:'collected_at','TEST 운송사','TEST-REF',repeat('가',1001),:'operator'),'invalid_shipping_collect_evidence','22023');
select public.admin_record_shipping_collect_event(:'s6_order',:'s6',1,'b3de0000-0000-4005-8000-000000000041','collected',3000,:'collected_at','TEST 운송사',null,
 'TEST-REF',null,:'operator') as collected \gset
select 1/case when :'collected'::jsonb#>>'{obligation,state}'='collected' and :'collected'::jsonb#>'{obligation,events,0,note}'='null'::jsonb
 and :'collected'::jsonb#>>'{obligation,events,0,reference}'='TEST-REF' and :'collected'::jsonb#>>'{obligation,events,0,party}'='TEST 운송사'
 then 1 else 0 end as assert_collect_recorded_without_note;
-- null로 보낸 요청을 ''로 다시 보내도 같은 요청이고, 같은 영수증을 돌려준다.
select 1/case when public.admin_record_shipping_collect_event(:'s6_order',:'s6',1,'b3de0000-0000-4005-8000-000000000041','collected',3000,:'collected_at','TEST 운송사',null,
  'TEST-REF','',:'operator')=:'collected'::jsonb
 and public.admin_get_shipping_collect_event_operation('b3de0000-0000-4005-8000-000000000041',:'operator')=:'collected'::jsonb
 then 1 else 0 end as assert_collect_blank_note_replay;
select pg_temp.expect_error(format('select public.admin_record_shipping_collect_event(%L,%L,1,%L,%L,3000,%L,%L,null,%L,%L,%L)',
 :'s6_order',:'s6','b3de0000-0000-4005-8000-000000000041','collected',:'collected_at','TEST 운송사','TEST-REF','다른 글',:'operator'),'operation_conflict');
-- 글을 채워 보내는 옛 호출은 전과 같이 저장된다.
select public.admin_record_shipping_collect_event(:'s6_order',:'s6',2,'b3de0000-0000-4005-8000-000000000042','refund_review',3000,:'collected_at','TEST 운송사',null,
 'TEST-REF-2','TEST 환불 확인 필요',:'operator') as reviewed \gset
select 1/case when :'reviewed'::jsonb#>>'{obligation,state}'='refund_review' and :'reviewed'::jsonb#>>'{obligation,events,1,note}'='TEST 환불 확인 필요'
 and public.admin_get_order_shipping_collect(:'s6_order')#>'{0,events,0,note}'='null'::jsonb
 then 1 else 0 end as assert_collect_note_still_stored_when_written;
reset role;
select 1/case when (select evidence ? 'note' and evidence->'note'='null'::jsonb and evidence->>'party'='TEST 운송사' and evidence->>'reference'='TEST-REF'
  from private.shipping_collect_events where operation_id='b3de0000-0000-4005-8000-000000000041')
 and (select evidence->>'note'='TEST 환불 확인 필요' from private.shipping_collect_events where operation_id='b3de0000-0000-4005-8000-000000000042')
 and (select state='refund_review' and revision=3 and amount=3000 from private.shipping_collect_obligations where shipment_id=:'s6')
 and (select diff#>'{request,note}'='null'::jsonb from public.audit_log where id='b3de0000-0000-4005-8000-000000000041')
 then 1 else 0 end as assert_collect_note_null_storage;

-- 배송비·결제 금액은 어느 처리에서도 바뀌지 않았다.
select 1/case when (select jsonb_agg(jsonb_build_object('id',id,'total',total,'shippingFee',shipping_fee) order by id)
  from public.orders where id::text like 'b3de0000-0000-4001-8000-%')=:'money_before'::jsonb
 and (select jsonb_agg(jsonb_build_object('id',id,'fee',shipping_fee,'snapshot',shipping_fee_snapshot) order by id)
  from public.order_shipments where id::text like 'b3de0000-0000-4002-8000-%')=:'fees_before'::jsonb
 then 1 else 0 end as assert_money_unchanged;
rollback;
