\set ON_ERROR_STOP on
-- 회수 확인 근거, 교환품 배송완료 확인 근거, 운영 확인액의 메모·확인 근거를 비워도 되는지(migration 20261128103000),
-- 그리고 비운 값이 NULL이 아니라 빈 글('')로 남아 상태 판정이 끝까지 가는지 본다.
--   1. 회수 확인: 빈 근거(null·'')로 확인 → 저장은 '' → 회수 완료 → 환불 접수·확정 → 연락처 파기 판정이 막히지 않는다.
--      같은 빈 근거 재전송은 멱등, 다른 근거는 충돌. 근거를 보내는 옛 호출은 그대로. 500자 초과·앞뒤 공백·제어 문자는 여전히 거절.
--      배송 건 회수 행 → 묶음 반영(private.sync_single_collection_bundle_receipt)도 ''를 '확인됨'으로 본다.
--   2. 교환품 배송완료: 빈 근거로 확인 → 배송중이던 주문이 배송완료로 넘어간다(배송 건 기록 경로와 옛 단일 열 경로 둘 다).
--   3. 운영 확인액: 메모·근거 없이 저장('')과 지우기(null), 옛 호출, 남은 검사(금액·유형·글자 수·제어 문자·먼저 바뀜).
--   4. 사유 정정 문맥의 returnFee.skipReason(반품배송비를 빼지 않는 이유).
--   5. 품목별 재고 처리 목록: 부분 반품은 요청한 수량, 요청에 없는 품목은 싣지 않는다(저장 함수와 같은 식).
-- 합성 데이터만 쓰고 롤백한다. 결제사 API는 부르지 않는다(환불 확정은 결제사 결과를 받은 뒤의 finalizer를 직접 부른다).
begin;
-- 합성 운송장번호를 쓴다. 택배사별 번호 형식은 tracking_number_integrity.sql이 보므로 이 트랜잭션에서만 끈다.
update public.shipping_carriers set tracking_number_pattern=null,tracking_number_rule=null where tracking_number_pattern is not null;
create function pg_temp.eo_id(kind text,n integer) returns uuid language sql immutable as $$select md5('claim-evidence-optional:'||kind||':'||n)::uuid$$;
create function pg_temp.eo_assert(ok boolean,label text) returns void language plpgsql as $$begin if ok is distinct from true then raise exception 'claim evidence optional assertion: %',label;end if;end$$;
create function pg_temp.eo_error(q text,expected text) returns void language plpgsql as $$begin
 begin execute q;exception when others then if sqlstate=expected or sqlerrm=expected then return;end if;raise;end;
 raise exception 'Expected claim evidence optional rejection: % for %',expected,q;end$$;
create function pg_temp.eo_today() returns date language sql stable as $$select (clock_timestamp() at time zone 'Asia/Seoul')::date$$;
create function pg_temp.eo_claim(n integer) returns public.order_cancellation_requests language sql stable as $$
 select * from public.order_cancellation_requests where order_id=pg_temp.eo_id('order',n) order by requested_at desc,reference desc limit 1$$;
create function pg_temp.eo_context(n integer) returns jsonb language sql stable as $$select public.admin_order_claim_reason_context((pg_temp.eo_claim(n)).id)$$;

-- 0. 실행 권한과 운영자 계약: 다시 정의한 함수는 authenticated만 실행하고(회수 확인 본체는 아무 롤도 직접 못 부른다), 계약의 본문 지문이 지금 함수와 같다.
select pg_temp.eo_assert((select bool_and(has_function_privilege('authenticated',f,'execute') and not has_function_privilege('anon',f,'execute')
   and not has_function_privilege('service_role',f,'execute')) from unnest(array[
  'public.admin_record_order_claim_shipment_reshipment_delivery(uuid,uuid,text)','public.admin_record_order_claim_reshipment_delivery(uuid,text)',
  'public.admin_record_order_claim_operational_fee(uuid,text,bigint,text,text,timestamptz)','public.admin_order_claim_reason_context(uuid)',
  'public.admin_claim_defective_items(uuid[])','public.admin_record_order_claim_origin_collection(uuid,uuid,text,date)',
  'public.admin_record_order_claim_collection_bundle(uuid,uuid,text,date)'])f)
 and not has_function_privilege('authenticated','private.record_order_claim_collection_bundle(uuid,uuid,uuid,text,date)','execute')
 and not has_function_privilege('anon','private.record_order_claim_collection_bundle(uuid,uuid,uuid,text,date)','execute')
 and not has_function_privilege('service_role','private.record_order_claim_collection_bundle(uuid,uuid,uuid,text,date)','execute'),'execute sealed');
select pg_temp.eo_assert((select count(*)=5 from private.operator_rpc_contracts c join pg_proc p on p.oid=to_regprocedure(c.signature)
  where c.body_md5=md5(p.prosrc) and not c.legacy_admin_only and (c.signature,c.capability,c.guard_kind) in(
   ('public.admin_record_order_claim_shipment_reshipment_delivery(uuid,uuid,text)','sales.manage','write'),
   ('public.admin_record_order_claim_reshipment_delivery(uuid,text)','sales.manage','write'),
   ('public.admin_record_order_claim_operational_fee(uuid,text,bigint,text,text,timestamp with time zone)','sales.manage','write'),
   ('public.admin_order_claim_reason_context(uuid)','sales.manage','read'),
   ('public.admin_claim_defective_items(uuid[])','sales.read','read'))),'operator contracts registered with current bodies');

insert into auth.users(id,aud,role,email,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
 select pg_temp.eo_id('user',n),'authenticated','authenticated','claim-evidence-optional-'||n||'@example.test',now(),'{}','{}' from generate_series(1,4)n;
update public.profiles set nickname='TEST 근거선택 '||right(id::text,6),
 role=case when id in(pg_temp.eo_id('user',1),pg_temp.eo_id('user',3),pg_temp.eo_id('user',4)) then 'admin'::public.user_role else 'user'::public.user_role end
 where id in(select pg_temp.eo_id('user',n) from generate_series(1,4)n);
-- user 1·4: 판매 관리 권한이 있는 운영자. user 2: 고객. user 3: owner 자리를 채우는 운영자(없을 때만).
insert into private.operator_memberships(profile_id,manager_role) select pg_temp.eo_id('user',3),'owner' where not exists(select 1 from private.operator_memberships where manager_role='owner');
insert into private.operator_memberships(profile_id,manager_role) values(pg_temp.eo_id('user',1),'primary'),(pg_temp.eo_id('user',4),'primary');
update private.operator_access_state set configured=true where id;
-- 반품배송비 차감은 4번에서만 켠다. 1~3번은 꺼진 상태(전액 환불)로 본다.
update private.return_fee_deduction_settings set enabled=false where singleton;

insert into public.ips(id,title,vertical_key) values('eo-ip','TEST 근거선택','character');
insert into public.fulfillment_origins(id,code,name,default_carrier,base_fee,return_address,is_active)
 select pg_temp.eo_id('origin',k),'eo-origin-'||k,'TEST 근거 출고지 '||k,'hanjin',3000,'TEST 근거 반품지 '||k,true from generate_series(1,2)k;
insert into public.goods(id,ip_id,name,price,stock,stock_qty,origin_id)
 select 'eo-good-'||k,'eo-ip','TEST 근거 상품 '||k,case k when 1 then 5000 else 10000 end,'ok',10,pg_temp.eo_id('origin',k) from generate_series(1,2)k;

-- 주문 n: 상품 1 ×2(출고지 1, 품목·배송 건 n*10+1). p_two면 상품 2 ×1(출고지 2, n*10+2)을 더한다. 결제는 p_provider(없으면 결제 없음).
-- p_delivered가 아니면 배송 건이 배송중이라 주문도 배송중이다.
create function pg_temp.eo_order(n integer,p_delivered boolean default true,p_two boolean default false,p_provider text default 'toss',p_amount bigint default null) returns void
language plpgsql as $$
declare total bigint:=coalesce(p_amount,10000+case when p_two then 10000 else 0 end+3000);parts integer:=case when p_two then 2 else 1 end;
begin
 insert into public.orders(id,user_id,status,total,shipping_fee,address,payment_method,created_at)
 values(pg_temp.eo_id('order',n),pg_temp.eo_id('user',2),'confirmed',total,3000,
  jsonb_build_object('recipientName','TEST 수령인','phone','01000000000','postalCode','12345','address1','TEST 합성 주소','address2','101호'),
  'card',clock_timestamp()-interval '5 days');
 insert into public.order_items(id,order_id,good_id,variant_id,qty,unit_price,good_name_snapshot,good_ip_id_snapshot)
 select pg_temp.eo_id('item',n*10+k),pg_temp.eo_id('order',n),'eo-good-'||k,v.id,case k when 1 then 2 else 1 end,case k when 1 then 5000 else 10000 end,'TEST 근거 상품 '||k,'eo-ip'
 from generate_series(1,parts)k join public.goods_variants v on v.good_id='eo-good-'||k and v.is_default;
 insert into public.order_shipments(id,order_id,origin_id,origin_name_snapshot,shipping_fee,shipping_fee_snapshot)
 select pg_temp.eo_id('shipment',n*10+k),pg_temp.eo_id('order',n),pg_temp.eo_id('origin',k),'TEST 근거 출고지 '||k,case k when 1 then 3000 else 0 end,'{}' from generate_series(1,parts)k;
 insert into public.order_shipment_items(order_id,shipment_id,order_item_id,qty)
 select pg_temp.eo_id('order',n),pg_temp.eo_id('shipment',n*10+k),pg_temp.eo_id('item',n*10+k),case k when 1 then 2 else 1 end from generate_series(1,parts)k;
 if p_provider is not null then
  insert into public.payments(id,user_id,provider,purpose,ref_id,amount,status,payment_key,idempotency_key,created_at)
  values(pg_temp.eo_id('payment',n),pg_temp.eo_id('user',2),p_provider::public.payment_provider,'order',pg_temp.eo_id('order',n),total,'paid',
   'TEST-EO-KEY-'||n,'claim-evidence-optional-'||n,clock_timestamp()-interval '5 days');
 end if;
 update public.order_shipments set status='shipping',carrier='hanjin',tracking_number='EOSALE'||upper(right(replace(id::text,'-',''),10)),
  shipped_at=clock_timestamp()-interval '3 days' where order_id=pg_temp.eo_id('order',n);
 if p_delivered then
  update public.order_shipments set status='delivered',delivered_at=clock_timestamp()-interval '2 days' where order_id=pg_temp.eo_id('order',n);
 end if;
end $$;
select pg_temp.eo_order(1,true,true),pg_temp.eo_order(2),pg_temp.eo_order(3),pg_temp.eo_order(4,false),pg_temp.eo_order(5,false),pg_temp.eo_order(6,false);
select pg_temp.eo_assert((select count(*)=3 from public.orders where id in(select pg_temp.eo_id('order',n) from generate_series(1,3)n) and status='delivered')
 and (select count(*)=3 from public.orders where id in(select pg_temp.eo_id('order',n) from generate_series(4,6)n) and status='shipping' and delivered_at is null),'fixture orders: three delivered, three in transit');

select set_config('request.jwt.claim.role','service_role',true);
select set_config('request.jwt.claim.sub',pg_temp.eo_id('user',1)::text,true);

-- 1. 회수 확인 -----------------------------------------------------------------------------------------------------------
-- 주문 1: 출고지 둘인 단순 변심 반품(토스). 승인하면 배송 건마다 회수 행과 묶음이 하나씩 열린다.
select pg_temp.eo_assert(public.request_order_claim(pg_temp.eo_id('order',1),pg_temp.eo_id('user',2),'return','TEST 빈 근거 반품','change_of_mind')='requested','return requested');
select public.admin_decide_order_claim((pg_temp.eo_claim(1)).id,'approve',null);
select pg_temp.eo_assert((pg_temp.eo_claim(1)).stage='collecting'
 and (select count(*)=2 and bool_and(evidence is null and collected_at is null) from public.order_claim_collections where claim_id=(pg_temp.eo_claim(1)).id)
 and (select count(*)=2 from public.order_claim_collection_bundles where claim_id=(pg_temp.eo_claim(1)).id),'approval opens two collections and two bundles');
-- 남은 검사는 그대로다: 500자 초과, 앞뒤 공백(공백만 있는 글 포함), 줄바꿈·탭 밖의 제어 문자. 거절된 뒤 회수 행은 그대로 열려 있다.
do $$declare v text;begin
 foreach v in array array[repeat('가',501),' 앞 공백','뒤 공백 ','   ',E'앞\x01뒤'] loop
  perform pg_temp.eo_error(format('select public.admin_record_order_claim_origin_collection(%L,%L,%L,null::date)',(pg_temp.eo_claim(1)).id,pg_temp.eo_id('shipment',11),v),'invalid_collection_evidence');
 end loop;
end$$;
select pg_temp.eo_assert((select bool_and(collected_at is null and evidence is null) from public.order_claim_collections where claim_id=(pg_temp.eo_claim(1)).id),'rejected evidence leaves collections open');

-- 출고지 1: 근거를 보내지 않는다(null). 저장은 NULL이 아니라 ''이고, 요청은 남은 출고지를 기다린다.
select pg_temp.eo_assert(public.admin_record_order_claim_origin_collection((pg_temp.eo_claim(1)).id,pg_temp.eo_id('shipment',11),null,pg_temp.eo_today()-1)='collecting','null evidence accepted');
select pg_temp.eo_assert((select evidence='' and collected_at is not null and collected_by=pg_temp.eo_id('user',1) and received_on=pg_temp.eo_today()-1
   from public.order_claim_collections where claim_id=(pg_temp.eo_claim(1)).id and shipment_id=pg_temp.eo_id('shipment',11))
 and (select evidence='' and collected_at is not null from public.order_claim_collection_bundles where claim_id=(pg_temp.eo_claim(1)).id and shipment_id=pg_temp.eo_id('shipment',11))
 and (select count(*)=1 and bool_and(diff->>'evidence'='' and diff->>'shipmentCollected'='true') from public.audit_log
   where action='admin.order.claim_origin_collected' and diff->>'shipmentId'=pg_temp.eo_id('shipment',11)::text)
 and (pg_temp.eo_claim(1)).stage='collecting' and (pg_temp.eo_claim(1)).collected_at is null
 and not private.claim_collections_complete((pg_temp.eo_claim(1)).id),'empty evidence is stored as an empty string, not NULL');
select pg_temp.eo_assert(public.admin_order_claim_bulk_context(array[(pg_temp.eo_claim(1)).id])->0->>'refundBlocker'='claim_collections_incomplete','one origin left blocks the refund');
select pg_temp.eo_error(format('select public.admin_record_order_claim_refund(%L,''pg_cancel'',''filed'',null)',(pg_temp.eo_claim(1)).id),'claim_collections_incomplete');
-- 재전송: 같은 빈 근거(null·'' 모두 ''로 읽힌다)는 멱등하고 기록이 늘지 않는다. 다른 근거나 다른 입고일은 충돌이다.
select pg_temp.eo_assert(public.admin_record_order_claim_origin_collection((pg_temp.eo_claim(1)).id,pg_temp.eo_id('shipment',11),'',pg_temp.eo_today()-1)='collecting'
 and public.admin_record_order_claim_origin_collection((pg_temp.eo_claim(1)).id,pg_temp.eo_id('shipment',11),null,pg_temp.eo_today()-1)='collecting'
 and public.admin_record_order_claim_origin_collection((pg_temp.eo_claim(1)).id,pg_temp.eo_id('shipment',11),null)='collecting','same empty evidence replays');
select pg_temp.eo_assert((select count(*)=1 from public.audit_log where action='admin.order.claim_origin_collected' and diff->>'shipmentId'=pg_temp.eo_id('shipment',11)::text)
 and (select evidence='' from public.order_claim_collections where claim_id=(pg_temp.eo_claim(1)).id and shipment_id=pg_temp.eo_id('shipment',11)),'replays do not record twice');
select pg_temp.eo_error(format('select public.admin_record_order_claim_origin_collection(%L,%L,''TEST 다른 근거'',%L::date)',(pg_temp.eo_claim(1)).id,pg_temp.eo_id('shipment',11),pg_temp.eo_today()-1),'claim_collection_conflict');
select pg_temp.eo_error(format('select public.admin_record_order_claim_origin_collection(%L,%L,'''',%L::date)',(pg_temp.eo_claim(1)).id,pg_temp.eo_id('shipment',11),pg_temp.eo_today()),'claim_collection_conflict');

-- 출고지 2: 반품지 묶음 경로로 빈 글('')을 보낸다. 마지막 출고지라 회수가 끝난다 — 회수 완료일·알림·환불 가능 판정이 근거 없이도 간다.
select pg_temp.eo_assert(public.admin_record_order_claim_collection_bundle((pg_temp.eo_claim(1)).id,
  (select id from public.order_claim_collection_bundles where claim_id=(pg_temp.eo_claim(1)).id and shipment_id=pg_temp.eo_id('shipment',12)),'',pg_temp.eo_today())='collected','empty evidence on the bundle path completes the collection');
select pg_temp.eo_assert((pg_temp.eo_claim(1)).stage='collected' and (pg_temp.eo_claim(1)).collected_at is not null and (pg_temp.eo_claim(1)).collection_received_on=pg_temp.eo_today()
 and private.claim_collections_complete((pg_temp.eo_claim(1)).id)
 and (select count(*)=2 and bool_and(evidence='' and collected_at is not null and collected_by is not null) from public.order_claim_collections where claim_id=(pg_temp.eo_claim(1)).id)
 and (select count(*)=2 and bool_and(evidence='' and collected_at is not null) from public.order_claim_collection_bundles where claim_id=(pg_temp.eo_claim(1)).id)
 and (select count(*)=1 from public.notifications where user_id=pg_temp.eo_id('user',2) and source_id=(pg_temp.eo_claim(1)).id::text and title='반송한 상품이 모두 입고됐어요'),
 'collection completes with empty evidence on every origin');
-- 요청 상세의 회수 기록은 근거를 빈 글로 싣는다(값이 없는 것이 아니라 확인된 기록이다).
select pg_temp.eo_assert((select count(*)=2 and bool_and(x->>'evidence'='' and x->>'collectedAt' is not null and x#>>'{bundles,0,evidence}'='')
  from jsonb_array_elements(public.admin_order_claim_detail((pg_temp.eo_claim(1)).id)#>'{claim,collections}') x),'detail shows the confirmed collections with empty evidence');
-- 환불 가능: 일괄 환불 사실에 막힘이 없고, 환불 접수와 확정(결제사 결과를 받은 뒤의 finalizer)이 끝까지 간다.
select pg_temp.eo_assert((select r->'refundBlocker'='null'::jsonb and (r->>'refundAmount')::bigint=23000 from (select public.admin_order_claim_bulk_context(array[(pg_temp.eo_claim(1)).id])->0 r)s),'refund is no longer blocked');
select pg_temp.eo_assert(public.admin_record_order_claim_refund((pg_temp.eo_claim(1)).id,'pg_cancel','filed',null)='filed','refund filed after empty-evidence collection');
select pg_temp.eo_assert((pg_temp.eo_claim(1)).stage='processing','filing moves the claim to processing');
select public.complete_order_cancellation_request((pg_temp.eo_claim(1)).id,array['TEST-EO-KEY-1'],pg_temp.eo_id('user',1));
select pg_temp.eo_assert((pg_temp.eo_claim(1)).stage='completed' and (select status='canceled' from public.orders where id=pg_temp.eo_id('order',1))
 and (select amount=23000 and status='done' from public.refunds where payment_id=pg_temp.eo_id('payment',1))
 and (select stock_qty=12 from public.goods_variants where good_id='eo-good-1' and is_default)
 and (select stock_qty=11 from public.goods_variants where good_id='eo-good-2' and is_default),'refund finalizes and stock returns');
-- 연락처 파기 판정(private.contact_order_obligations)은 회수 행의 근거가 NULL이면 '확인 안 됨'으로 막는다. ''는 확인된 것으로 읽는다.
select pg_temp.eo_assert(private.contact_order_obligations(pg_temp.eo_id('order',1)) is null,'contact obligations settle with empty collection evidence');

-- 주문 2: 근거를 보내는 옛 호출은 그대로다. 줄바꿈·탭은 받는다. 그 뒤 빈 근거 재전송은 다른 근거라 충돌이다.
select public.request_order_claim(pg_temp.eo_id('order',2),pg_temp.eo_id('user',2),'return','TEST 근거 있는 반품','change_of_mind');
select public.admin_decide_order_claim((pg_temp.eo_claim(2)).id,'approve',null);
select pg_temp.eo_assert(public.admin_record_order_claim_origin_collection((pg_temp.eo_claim(2)).id,pg_temp.eo_id('shipment',21),E'TEST 창고 회신 G-001\n\t수량 2개 맞음')='collected','old call with evidence');
select pg_temp.eo_assert(public.admin_record_order_claim_origin_collection((pg_temp.eo_claim(2)).id,pg_temp.eo_id('shipment',21),E'TEST 창고 회신 G-001\n\t수량 2개 맞음')='collected','old call replays');
select pg_temp.eo_assert((select evidence=E'TEST 창고 회신 G-001\n\t수량 2개 맞음' from public.order_claim_collections where claim_id=(pg_temp.eo_claim(2)).id)
 and (select count(*)=1 and bool_and(diff->>'evidence'=E'TEST 창고 회신 G-001\n\t수량 2개 맞음') from public.audit_log
   where action='admin.order.claim_origin_collected' and diff->>'shipmentId'=pg_temp.eo_id('shipment',21)::text)
 and (pg_temp.eo_claim(2)).stage='collected','old call with evidence still records once');
select pg_temp.eo_error(format('select public.admin_record_order_claim_origin_collection(%L,%L,'''')',(pg_temp.eo_claim(2)).id,pg_temp.eo_id('shipment',21)),'claim_collection_conflict');
select pg_temp.eo_error(format('select public.admin_record_order_claim_origin_collection(%L,%L,null)',(pg_temp.eo_claim(2)).id,pg_temp.eo_id('shipment',21)),'claim_collection_conflict');

-- 주문 3: 배송 건 회수 행이 묶음보다 먼저 확인된 경우(옛 본문이 남긴 모양)의 묶음 반영. private.sync_single_collection_bundle_receipt는
-- 회수 행의 근거가 NULL이 아니어야 묶음에 반영한다 — ''도 확인된 기록으로 옮겨진다.
select public.request_order_claim(pg_temp.eo_id('order',3),pg_temp.eo_id('user',2),'return','TEST 묶음 반영','defect');
select public.admin_decide_order_claim((pg_temp.eo_claim(3)).id,'approve',null);
update public.order_claim_collections set collected_at=clock_timestamp(),collected_by=pg_temp.eo_id('user',1),evidence=''
 where claim_id=(pg_temp.eo_claim(3)).id and shipment_id=pg_temp.eo_id('shipment',31);
select pg_temp.eo_assert((select collected_at is not null and collected_by=pg_temp.eo_id('user',1) and evidence=''
  from public.order_claim_collection_bundles where claim_id=(pg_temp.eo_claim(3)).id and shipment_id=pg_temp.eo_id('shipment',31)),'bundle receipt syncs from a collection row with empty evidence');
-- 표의 제약은 글자 수 하한만 풀렸다: 확인된 줄의 근거 NULL, 500자 초과, 앞뒤 공백은 여전히 막힌다.
select pg_temp.eo_error(format('update public.order_claim_collections set evidence=null where claim_id=%L',(pg_temp.eo_claim(3)).id),'23514');
select pg_temp.eo_error(format('update public.order_claim_collections set evidence=repeat(''가'',501) where claim_id=%L',(pg_temp.eo_claim(3)).id),'23514');
select pg_temp.eo_error(format('update public.order_claim_collection_bundles set evidence='' '' where claim_id=%L',(pg_temp.eo_claim(3)).id),'23514');
select pg_temp.eo_error(format('update public.order_claim_collection_bundles set evidence=null where claim_id=%L',(pg_temp.eo_claim(3)).id),'23514');

-- 2. 교환품 배송완료 확인 ---------------------------------------------------------------------------------------------------
-- 주문 4: 배송중 주문의 하자 교환. 빈 근거로 회수를 확인하고 재출고한 뒤(배송 건 재출고 기록), 근거 없이 배송완료를 확인한다.
select pg_temp.eo_assert(public.request_order_claim(pg_temp.eo_id('order',4),pg_temp.eo_id('user',2),'exchange','TEST 배송 중 교환','defect')='requested','exchange requested in transit');
select public.admin_decide_order_claim((pg_temp.eo_claim(4)).id,'approve',null);
select pg_temp.eo_assert(public.admin_record_order_claim_origin_collection((pg_temp.eo_claim(4)).id,pg_temp.eo_id('shipment',41),null)='collected','exchange collection with empty evidence');
select public.admin_plan_claim_exchange_defective_stock((pg_temp.eo_claim(4)).id,pg_temp.eo_id('shipment',41),'{}'::uuid[]);
select private.record_order_claim_reshipment_physical((pg_temp.eo_claim(4)).id,'hanjin','EORESHIP0004','[]');
select pg_temp.eo_assert((pg_temp.eo_claim(4)).stage='completed' and (select count(*)=1 and bool_and(delivered_at is null) from public.order_claim_reshipments where claim_id=(pg_temp.eo_claim(4)).id)
 and private.claim_reshipment_delivery_pending(pg_temp.eo_claim(4)) and not private.order_all_items_delivered(pg_temp.eo_id('order',4))
 and (select status='shipping' and delivered_at is null from public.orders where id=pg_temp.eo_id('order',4)),'replacement in transit keeps the order shipping');
do $$declare v text;begin
 foreach v in array array[repeat('가',501),' 앞 공백','뒤 공백 ','   ',E'앞\x01뒤'] loop
  perform pg_temp.eo_error(format('select public.admin_record_order_claim_reshipment_delivery(%L,%L)',(pg_temp.eo_claim(4)).id,v),'invalid_reshipment_delivery_evidence');
  perform pg_temp.eo_error(format('select public.admin_record_order_claim_shipment_reshipment_delivery(%L,%L,%L)',(pg_temp.eo_claim(4)).id,pg_temp.eo_id('shipment',41),v),'invalid_reshipment_delivery_evidence');
 end loop;
end$$;
select pg_temp.eo_assert(public.admin_record_order_claim_reshipment_delivery((pg_temp.eo_claim(4)).id,null)='delivered','delivery confirmed without evidence');
-- 배송 건 기록과 옛 단일 열 모두 ''로 남고, 대기 판정이 풀려 주문이 배송완료로 넘어간다.
select pg_temp.eo_assert((select delivered_at is not null and delivered_by=pg_temp.eo_id('user',1) and delivery_evidence='' from public.order_claim_reshipments where claim_id=(pg_temp.eo_claim(4)).id)
 and (pg_temp.eo_claim(4)).reship_delivered_at is not null and (pg_temp.eo_claim(4)).reship_delivered_by=pg_temp.eo_id('user',1) and (pg_temp.eo_claim(4)).reship_delivery_evidence=''
 and not private.claim_reshipment_delivery_pending(pg_temp.eo_claim(4))
 and (select status='delivered' and delivered_at is not null from public.orders where id=pg_temp.eo_id('order',4))
 and private.order_all_items_delivered(pg_temp.eo_id('order',4)) and private.order_return_intake_eligible(pg_temp.eo_id('order',4))
 and (select count(*)=1 and bool_and(diff->>'evidence'='' and diff->>'shipmentId'=pg_temp.eo_id('shipment',41)::text) from public.audit_log
   where action='admin.order.claim_reshipment_delivered' and target='order:'||pg_temp.eo_id('order',4)::text),'empty delivery evidence moves the order to delivered');
select pg_temp.eo_assert(private.contact_order_obligations(pg_temp.eo_id('order',4)) is null,'contact obligations settle after an exchange confirmed without evidence');
select pg_temp.eo_assert((select d#>>'{claim,reshipDeliveryEvidence}'='' and d#>>'{claim,reshipments,0,deliveryEvidence}'='' and d#>>'{claim,reshipments,0,deliveredAt}' is not null
  from (select public.admin_order_claim_detail((pg_temp.eo_claim(4)).id) d)s),'detail shows the delivery record with empty evidence');
-- 재전송: 같은 처리자의 같은 빈 근거는 멱등(두 진입점 모두), 다른 근거나 다른 처리자는 충돌이다.
select pg_temp.eo_assert(public.admin_record_order_claim_reshipment_delivery((pg_temp.eo_claim(4)).id,'')='delivered'
 and public.admin_record_order_claim_reshipment_delivery((pg_temp.eo_claim(4)).id,null)='delivered'
 and public.admin_record_order_claim_shipment_reshipment_delivery((pg_temp.eo_claim(4)).id,pg_temp.eo_id('shipment',41),null)='delivered','same empty delivery evidence replays');
select pg_temp.eo_assert((select count(*)=1 from public.audit_log where action='admin.order.claim_reshipment_delivered' and target='order:'||pg_temp.eo_id('order',4)::text),'delivery replays do not record twice');
select pg_temp.eo_error(format('select public.admin_record_order_claim_reshipment_delivery(%L,''TEST 다른 근거'')',(pg_temp.eo_claim(4)).id),'reshipment_delivery_conflict');
select set_config('request.jwt.claim.sub',pg_temp.eo_id('user',4)::text,true);
select pg_temp.eo_error(format('select public.admin_record_order_claim_reshipment_delivery(%L,null)',(pg_temp.eo_claim(4)).id),'reshipment_delivery_conflict');
select set_config('request.jwt.claim.sub',pg_temp.eo_id('user',1)::text,true);

-- 주문 5·6: 배송 건 재출고 기록이 없는 옛 교환(택배사·운송장 한 쌍). 이 경로는 요청의 reship_delivery_evidence가 NULL인지로
-- '배송완료 대기'를 가른다(private.claim_reshipment_delivery_pending). ''로 남겨야 주문이 배송완료로 넘어간다.
insert into public.order_cancellation_requests(id,order_id,requested_by,reason,reason_type,claim_type,stage,collection_policy,reship_carrier,reship_tracking_number,reshipped_at,completed_at)
 select pg_temp.eo_id('claim',n),pg_temp.eo_id('order',n),pg_temp.eo_id('user',2),'TEST 옛 교환 '||n,'defect','exchange','completed','legacy','hanjin','EOLEGACY000'||n,
  clock_timestamp()-interval '1 day',clock_timestamp()-interval '1 day' from generate_series(5,6)n;
select pg_temp.eo_assert(private.claim_reshipment_delivery_pending(pg_temp.eo_claim(5)) and private.claim_reshipment_delivery_pending(pg_temp.eo_claim(6))
 and (select count(*)=2 from public.orders where id in(pg_temp.eo_id('order',5),pg_temp.eo_id('order',6)) and status='shipping' and delivered_at is null),'legacy exchanges wait for delivery');
select pg_temp.eo_error(format('select public.admin_record_order_claim_reshipment_delivery(%L,%L)',pg_temp.eo_id('claim',5),repeat('가',501)),'invalid_reshipment_delivery_evidence');
select pg_temp.eo_assert(public.admin_record_order_claim_reshipment_delivery(pg_temp.eo_id('claim',5),'')='delivered','legacy delivery confirmed without evidence');
select pg_temp.eo_assert((pg_temp.eo_claim(5)).reship_delivery_evidence='' and (pg_temp.eo_claim(5)).reship_delivered_at is not null
 and not private.claim_reshipment_delivery_pending(pg_temp.eo_claim(5))
 and (select status='delivered' and delivered_at is not null from public.orders where id=pg_temp.eo_id('order',5))
 and (select count(*)=1 and bool_and(diff->>'evidence'='') from public.audit_log where action='admin.order.claim_reshipment_delivered' and target='order:'||pg_temp.eo_id('order',5)::text)
 and (select status='shipping' from public.orders where id=pg_temp.eo_id('order',6)),'legacy empty delivery evidence moves only its order to delivered');
select pg_temp.eo_assert(public.admin_record_order_claim_reshipment_delivery(pg_temp.eo_id('claim',5),null)='delivered','legacy empty delivery replays');
select pg_temp.eo_error(format('select public.admin_record_order_claim_reshipment_delivery(%L,''TEST 다른 근거'')',pg_temp.eo_id('claim',5)),'reshipment_delivery_conflict');
-- 근거를 보내는 옛 호출은 그대로다(줄바꿈 포함). 그 뒤 빈 근거 재전송은 충돌이다.
select pg_temp.eo_assert(public.admin_record_order_claim_reshipment_delivery(pg_temp.eo_id('claim',6),E'TEST 택배사 조회\n배송완료 확인')='delivered','legacy old call with evidence');
select pg_temp.eo_assert((pg_temp.eo_claim(6)).reship_delivery_evidence=E'TEST 택배사 조회\n배송완료 확인'
 and (select status='delivered' from public.orders where id=pg_temp.eo_id('order',6)),'legacy old call still records the evidence');
select pg_temp.eo_error(format('select public.admin_record_order_claim_reshipment_delivery(%L,'''')',pg_temp.eo_id('claim',6)),'reshipment_delivery_conflict');
-- 표의 제약은 글자 수 하한만 풀렸다: 옛 단일 열은 확인된 줄의 근거 NULL을, 두 표 모두 500자 초과를 여전히 막는다.
select pg_temp.eo_error(format('update public.order_cancellation_requests set reship_delivery_evidence=null where id=%L',pg_temp.eo_id('claim',5)),'23514');
select pg_temp.eo_error(format('update public.order_cancellation_requests set reship_delivery_evidence=repeat(''가'',501) where id=%L',pg_temp.eo_id('claim',5)),'23514');
select pg_temp.eo_error(format('update public.order_claim_reshipments set delivery_evidence=repeat(''가'',501) where claim_id=%L',(pg_temp.eo_claim(4)).id),'23514');

-- 3. 운영 확인액 -----------------------------------------------------------------------------------------------------------
-- 주문 7: 접수 단계의 단순 변심 반품. 금액과 비용 유형만 적어도 저장되고, 비운 메모·근거는 ''로 남는다.
select pg_temp.eo_order(7);
insert into public.order_cancellation_requests(id,order_id,requested_by,reason,reason_type,claim_type,stage)
 values(pg_temp.eo_id('claim',7),pg_temp.eo_id('order',7),pg_temp.eo_id('user',2),'TEST 운영 확인액','change_of_mind','return','requested');
create function pg_temp.eo_fee(p_kind text,p_amount bigint,p_note text,p_evidence text) returns jsonb language sql as $$
 select public.admin_record_order_claim_operational_fee(pg_temp.eo_id('claim',7),p_kind,p_amount,p_note,p_evidence,
  (select updated_at from public.order_cancellation_requests where id=pg_temp.eo_id('claim',7)))$$;
create temp table eo_fee_receipt(step integer primary key,value jsonb) on commit drop;
insert into eo_fee_receipt select 1,pg_temp.eo_fee('return_shipping',3000,null,null);
select pg_temp.eo_assert((select value->>'amount'='3000' and value->>'kind'='return_shipping' and value->>'note'='' and value->>'evidence'=''
   and value->>'confirmedBy'=pg_temp.eo_id('user',1)::text and value->>'confirmedAt' is not null from eo_fee_receipt where step=1)
 and (select operational_fee_amount=3000 and operational_fee_kind='return_shipping' and operational_fee_note='' and operational_fee_evidence=''
   and operational_fee_confirmed_by=pg_temp.eo_id('user',1) and operational_fee_confirmed_at is not null from public.order_cancellation_requests where id=pg_temp.eo_id('claim',7))
 and (select count(*)=1 and bool_and(diff#>'{before,amount}'='null'::jsonb and diff#>>'{after,amount}'='3000' and diff#>>'{after,note}'='' and diff#>>'{after,evidence}'='')
   from public.audit_log where action='admin.order.claim_operational_fee_recorded' and diff->>'claimId'=pg_temp.eo_id('claim',7)::text),
 'fee saved without note or evidence, stored as empty strings');
-- 요청 상세와 사유 정정 문맥은 메모를 빈 글(문자열)로 싣는다.
select pg_temp.eo_assert((select d#>>'{claim,operationalFee,amount}'='3000' and d#>>'{claim,operationalFee,note}'='' and d#>>'{claim,operationalFee,evidence}'=''
   from (select public.admin_order_claim_detail(pg_temp.eo_id('claim',7)) d)s)
 and (select c#>>'{fee,amount}'='3000' and jsonb_typeof(c#>'{fee,note}')='string' and c#>>'{fee,note}'='' and c->>'allowed'='true' from (select pg_temp.eo_context(7) c)s),
 'detail and reason context carry the empty note as a string');
-- 공백만 보내도 빈 글로 남고, 0원(비용 없음 확인)도 된다. 글을 보내는 옛 호출은 앞뒤 공백을 떼어 그대로 남는다.
insert into eo_fee_receipt select 2,pg_temp.eo_fee('other',0,'   ','  ');
select pg_temp.eo_assert((select value->>'amount'='0' and value->>'kind'='other' and value->>'note'='' and value->>'evidence'='' from eo_fee_receipt where step=2),'blank note and evidence save as empty strings');
insert into eo_fee_receipt select 3,pg_temp.eo_fee('exchange_shipping',6000,'  TEST 고객 귀책 왕복 택배비  ',E'TEST 정산서 확인\n고객 통화');
select pg_temp.eo_assert((select value->>'amount'='6000' and value->>'note'='TEST 고객 귀책 왕복 택배비' and value->>'evidence'=E'TEST 정산서 확인\n고객 통화' from eo_fee_receipt where step=3)
 and (select count(*)=1 from public.audit_log where action='admin.order.claim_operational_fee_recorded' and diff->>'claimId'=pg_temp.eo_id('claim',7)::text
   and diff#>>'{before,note}'='' and diff#>>'{before,amount}'='0' and diff#>>'{after,note}'='TEST 고객 귀책 왕복 택배비' and diff#>>'{after,evidence}'=E'TEST 정산서 확인\n고객 통화'),
 'old call with note and evidence still saves');
-- 적어 둔 메모·근거를 비워 다시 저장하면 빈 글로 바뀐다(화면이 지금 값을 채워 보내므로 비운 칸은 지운 것이다). 글자 수 상한은 그대로 받는다.
insert into eo_fee_receipt select 4,pg_temp.eo_fee('exchange_shipping',6000,null,'');
select pg_temp.eo_assert((select value->>'note'='' and value->>'evidence'='' and value->>'amount'='6000' from eo_fee_receipt where step=4),'cleared note and evidence are saved empty');
insert into eo_fee_receipt select 5,pg_temp.eo_fee('exchange_shipping',6000,repeat('가',500),repeat('나',1000));
select pg_temp.eo_assert((select char_length(value->>'note')=500 and char_length(value->>'evidence')=1000 from eo_fee_receipt where step=5),'upper bounds still accepted');
-- 남은 검사(모두 22023 invalid_claim_operational_fee, 저장되지 않는다): 금액 범위, 비용 유형, 글자 수 상한, 제어 문자, 금액 없이 다른 값.
do $$declare c record;begin
 for c in select * from (values
   (null::text,3000::bigint,null::text,null::text),('',3000,'TEST 메모','TEST 근거'),('unknown',3000,null,null),
   ('return_shipping',-1,null,null),('return_shipping',1000001,null,null),
   ('return_shipping',3000,repeat('가',501),null),('return_shipping',3000,null,repeat('가',1001)),
   ('return_shipping',3000,E'앞\x01뒤',null),('return_shipping',3000,null,E'앞\x7f뒤'),
   (null,null,'TEST 메모만',null),(null,null,null,'TEST 근거만'),('return_shipping',null,null,null)) v(kind,amount,note,evidence) loop
  begin perform pg_temp.eo_fee(c.kind,c.amount,c.note,c.evidence);raise exception 'Expected operational fee rejection: % % % %',c.kind,c.amount,left(c.note,20),left(c.evidence,20);
  exception when invalid_parameter_value then if sqlerrm<>'invalid_claim_operational_fee' then raise;end if;end;
 end loop;
end$$;
select pg_temp.eo_assert((select operational_fee_amount=6000 and char_length(operational_fee_note)=500 from public.order_cancellation_requests where id=pg_temp.eo_id('claim',7)),'rejected fees are not saved');
-- 다른 사람이 먼저 바꿨으면(옛 시각) 저장하지 않는다.
select pg_temp.eo_error(format('select public.admin_record_order_claim_operational_fee(%L,''return_shipping'',1000,null,null,''2000-01-01T00:00:00Z''::timestamptz)',pg_temp.eo_id('claim',7)),'PT409');
-- 표의 제약: 금액이 있으면 두 열은 NULL일 수 없다(그대로). 글자 수 상한도 그대로다.
select pg_temp.eo_error(format('update public.order_cancellation_requests set operational_fee_note=null where id=%L',pg_temp.eo_id('claim',7)),'23514');
select pg_temp.eo_error(format('update public.order_cancellation_requests set operational_fee_evidence=null where id=%L',pg_temp.eo_id('claim',7)),'23514');
select pg_temp.eo_error(format('update public.order_cancellation_requests set operational_fee_note=repeat(''가'',501) where id=%L',pg_temp.eo_id('claim',7)),'23514');
select pg_temp.eo_error(format('update public.order_cancellation_requests set operational_fee_evidence=repeat(''가'',1001) where id=%L',pg_temp.eo_id('claim',7)),'23514');
-- 지우기: 모두 비워 저장하면 기록이 사라진다(NULL). 운영 확인액은 요청 단계·환불에 닿지 않는다.
insert into eo_fee_receipt select 6,pg_temp.eo_fee(null,null,null,'');
select pg_temp.eo_assert((select value->'amount'='null'::jsonb and value->'kind'='null'::jsonb and value->'note'='null'::jsonb and value->'evidence'='null'::jsonb
   and value->'confirmedBy'='null'::jsonb from eo_fee_receipt where step=6)
 and (select operational_fee_amount is null and operational_fee_kind is null and operational_fee_note is null and operational_fee_evidence is null
   and operational_fee_confirmed_by is null and operational_fee_confirmed_at is null and stage='requested' from public.order_cancellation_requests where id=pg_temp.eo_id('claim',7))
 and pg_temp.eo_context(7)->'fee'='null'::jsonb
 and not exists(select 1 from public.refunds where payment_id=pg_temp.eo_id('payment',7)),'clearing removes the record and nothing else moves');

-- 4. 사유 정정 문맥: 반품배송비를 빼지 않는 이유 ------------------------------------------------------------------------------
-- 차감을 켠다(켠 시각은 열흘 전). 주문 7은 차감 대상이라 이유가 없다(null).
update private.return_fee_deduction_settings set enabled=true,one_way_amount=3000,evidence='TEST 반품배송비 차감',enabled_at=clock_timestamp()-interval '10 days' where singleton;
-- 주문 8: 선물 주문. 9: 부분 취소를 받지 않는 결제(나이스페이). 10: 반품배송비가 결제 금액 이상. 11: 결제 없음. 12: 차감을 켜기 전 접수.
-- 13: 배송비 청구가 이미 있음. 14: 하자·오배송. 15: 배송 분실(회수 없이 환불).
select pg_temp.eo_order(8),pg_temp.eo_order(9,true,false,'nicepay'),pg_temp.eo_order(10,true,false,'toss',3000),pg_temp.eo_order(11,true,false,null),
 pg_temp.eo_order(12),pg_temp.eo_order(13),pg_temp.eo_order(14),pg_temp.eo_order(15);
insert into public.order_cancellation_requests(id,order_id,requested_by,reason,reason_type,claim_type,stage,requested_at)
 select pg_temp.eo_id('claim',n),pg_temp.eo_id('order',n),pg_temp.eo_id('user',2),'TEST 차감 이유 '||n,case when n=14 then 'defect' else 'change_of_mind' end,'return','requested',
  case when n=12 then clock_timestamp()-interval '20 days' else clock_timestamp() end from generate_series(8,14)n;
insert into private.gift_intents(id,sender_id,recipient_id,state,sender_label,recipient_label,expires_at,order_id,ordered_source_revision)
 values(pg_temp.eo_id('gift',8),pg_temp.eo_id('user',2),pg_temp.eo_id('user',4),'ordered','TEST 보낸 분','TEST 받는 분',clock_timestamp()+interval '1 day',pg_temp.eo_id('order',8),'test');
insert into private.claim_fee_invoices(id,claim_id,payer_id,payer_role,amount,state,claim_type,reason_type,policy_revision,bank_account,customer_note,agreement_evidence)
 values(pg_temp.eo_id('invoice',13),pg_temp.eo_id('claim',13),pg_temp.eo_id('user',2),'buyer',3000,'unpaid','return','change_of_mind',1,'{}','TEST 반품 배송비 안내','TEST 고객 합의');
select public.request_order_claim(pg_temp.eo_id('order',15),pg_temp.eo_id('user',2),'return','TEST 배송 분실 반품','change_of_mind');
select public.admin_decide_order_claim((pg_temp.eo_claim(15)).id,'approve',null);
insert into public.order_claim_collection_waivers(claim_id,shipment_id,order_id,reason,evidence_file_ids,waived_by,waived_at,kind,carrier_accident_number,operation_id)
 values((pg_temp.eo_claim(15)).id,pg_temp.eo_id('shipment',151),pg_temp.eo_id('order',15),'TEST 택배사 분실 확인 회신',array[pg_temp.eo_id('file',15)],pg_temp.eo_id('user',1),clock_timestamp(),
  'carrier_loss','TEST-ACC-15',pg_temp.eo_id('operation',15));
create function pg_temp.eo_skip(n integer) returns text language sql stable as $$select pg_temp.eo_context(n)#>>'{returnFee,skipReason}'$$;
create function pg_temp.eo_deduction(n integer) returns text language sql stable as $$select pg_temp.eo_context(n)#>>'{returnFee,deductionAmount}'$$;
-- 빼는 반품은 이유가 없고(키는 있고 값이 null), 하자·오배송도 이유를 싣지 않는다(사유 자체가 이유다).
select pg_temp.eo_assert(pg_temp.eo_context(7)->'returnFee'='{"enabled": true, "oneWayAmount": 3000, "partialReturn": false, "deductionAmount": 3000, "skipReason": null, "feeInvoiceOpen": false}'::jsonb
 and pg_temp.eo_deduction(2)='3000' and pg_temp.eo_context(2)#>'{returnFee,skipReason}'='null'::jsonb
 and pg_temp.eo_deduction(14)='0' and pg_temp.eo_context(14)#>'{returnFee,skipReason}'='null'::jsonb,'deducting and defect returns carry no skip reason');
-- 단순 변심인데 빼지 않는 반품은 이유를 싣는다. 계획이 정한 이유는 차감 계획(private.return_fee_deduction_plan)의 reason 그대로다.
select pg_temp.eo_assert((select bool_and(pg_temp.eo_skip(v.n)=v.reason and pg_temp.eo_deduction(v.n)='0'
   and private.return_fee_deduction_plan((pg_temp.eo_claim(v.n)).id)->>'reason'=v.reason and (pg_temp.eo_context(v.n))->>'allowed'='true')
  from (values(8,'gift_order'),(9,'partial_cancel_unsupported'),(10,'fee_exceeds_payment'),(11,'payment_unavailable'),(13,'claim_fee_invoiced')) v(n,reason)),
 'skip reason follows the deduction plan');
-- 계획을 세우지 않는 두 경우(켜기 전 접수, 배송 분실)는 문맥 함수가 같은 순서로 가른다.
select pg_temp.eo_assert(pg_temp.eo_skip(12)='requested_before_enabled' and pg_temp.eo_deduction(12)='0' and private.return_fee_deduction_plan(pg_temp.eo_id('claim',12)) is null
 and pg_temp.eo_skip(15)='carrier_loss' and pg_temp.eo_deduction(15)='0' and private.claim_has_effective_carrier_loss((pg_temp.eo_claim(15)).id)
 and private.return_fee_deduction_plan((pg_temp.eo_claim(15)).id) is null,'skip reasons where no plan is made');
-- 교환에는 반품배송비 정보가 없고, 정정할 수 없는 요청(처리완료)은 차감액도 이유도 싣지 않는다.
select pg_temp.eo_assert(pg_temp.eo_context(4)->'returnFee'='null'::jsonb
 and (select c->>'allowed'='false' and c#>'{returnFee,deductionAmount}'='null'::jsonb and c#>'{returnFee,skipReason}'='null'::jsonb from (select pg_temp.eo_context(1) c)s),
 'exchange has no return fee; blocked claims carry neither amount nor reason');
-- 차감 설정이 꺼져 있으면 이유를 싣지 않는다(화면은 설정이 꺼져 있다고 말한다).
update private.return_fee_deduction_settings set enabled=false where singleton;
select pg_temp.eo_assert(pg_temp.eo_context(8)#>>'{returnFee,enabled}'='false' and pg_temp.eo_context(8)#>'{returnFee,skipReason}'='null'::jsonb and pg_temp.eo_deduction(8)='0','no skip reason while the switch is off');

-- 5. 품목별 재고 처리 목록: 부분 반품의 수량과 품목 -----------------------------------------------------------------------------
-- 주문 16: 상품 1 ×2·상품 2 ×1 가운데 상품 1 한 개만 반품(부분 반품). 주문 17: 같은 구성의 주문 전체 반품.
select pg_temp.eo_order(16,true,true),pg_temp.eo_order(17,true,true);
insert into public.order_cancellation_requests(id,order_id,requested_by,reason,reason_type,claim_type,stage,collection_policy,collected_at)
 select pg_temp.eo_id('claim',n),pg_temp.eo_id('order',n),pg_temp.eo_id('user',2),'TEST 재고 처리 수량 '||n,'defect','return','collected','legacy',clock_timestamp() from generate_series(16,17)n;
insert into public.order_claim_items(claim_id,order_id,order_item_id,shipment_id,qty)
 values(pg_temp.eo_id('claim',16),pg_temp.eo_id('order',16),pg_temp.eo_id('item',161),pg_temp.eo_id('shipment',161),1);
select pg_temp.eo_assert(private.claim_is_partial_return(pg_temp.eo_id('claim',16)) and not private.claim_is_partial_return(pg_temp.eo_id('claim',17)),'fixture: one partial return, one whole return');
-- 부분 반품: 요청에 담긴 품목만, 요청한 수량(1개)으로. 주문에 남은 수량(2개)이 아니다. 요청에 없는 상품 2는 목록에 없다.
select pg_temp.eo_assert((select jsonb_array_length(c->'items')=1 and c#>>'{items,0,orderItemId}'=pg_temp.eo_id('item',161)::text and c#>>'{items,0,qty}'='1'
   and c#>>'{items,0,defective}'='false' and c->>'frozen'='false'
  from (select public.admin_claim_defective_items(array[pg_temp.eo_id('claim',16)])->0 c)s),'partial return lists only the requested item with the requested quantity');
-- 주문 전체 반품은 전과 같다: 모든 품목, 남은 주문 수량.
select pg_temp.eo_assert((select jsonb_array_length(c->'items')=2
   and (select bool_and((i->>'qty')::integer=case i->>'orderItemId' when pg_temp.eo_id('item',171)::text then 2 else 1 end) from jsonb_array_elements(c->'items') i)
  from (select public.admin_claim_defective_items(array[pg_temp.eo_id('claim',17)])->0 c)s),'whole return still lists every item with its remaining quantity');
-- 읽기와 저장이 같은 식이다: 목록에 없는 품목은 저장도 거절되고, 목록의 수량이 그대로 불량 수량으로 저장된다.
select pg_temp.eo_error(format('select public.admin_plan_claim_defective_stock(%L,array[%L]::uuid[])',pg_temp.eo_id('claim',16),pg_temp.eo_id('item',162)),'defective_stock_item_not_in_claim');
select public.admin_plan_claim_defective_stock(pg_temp.eo_id('claim',16),array[pg_temp.eo_id('item',161)]);
select pg_temp.eo_assert((select count(*)=1 and bool_and(qty=1 and state='planned') from private.claim_defective_stock where claim_id=pg_temp.eo_id('claim',16))
 and (select jsonb_array_length(c->'items')=1 and c#>>'{items,0,qty}'='1' and c#>>'{items,0,defective}'='true' and c#>>'{items,0,state}'='planned' and c->>'pending'='1'
  from (select public.admin_claim_defective_items(array[pg_temp.eo_id('claim',16)])->0 c)s),'saved defective quantity equals the listed quantity');
rollback;
