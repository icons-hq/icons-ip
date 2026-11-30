\set ON_ERROR_STOP on
-- 운송장·합포장의 사유 선택(migration 20261128100000_shipment_tracking_pack_reason_optional.sql).
-- 합포장 묶기·풀기, 운송장 맞바꾸기, 같은 운송장 중복 등록, 추가 운송장 더하기·지우기는 사유를 비워도 끝까지 간다.
-- 사유를 보내는 옛 호출은 전과 같이 저장되고, 500자를 넘기면 전과 같은 오류 이름으로 거절한다. 저장 모양은 열마다 다르다:
--   운송장 사유(승인 표·이력 표·맞바꾸기 감사 기록) = '' / 합포장 해제 이유(release_reason) = null / 합포장 요청·감사 기록의 reason = ''.
-- 합성 계정·주문만 쓰고 끝에서 모두 되돌린다. legacy fixture 없이 역할 설정 전 DB에서 돈다.
begin;
do $$ begin
 if to_regclass('private.operator_legacy_fixture_control') is not null then
  raise exception 'Reason-optional tests must run without the legacy fixture helper';end if;
end $$;
update private.operator_access_state set configured=false,revision=1 where id;

create function pg_temp.rp_id(kind integer,n integer) returns uuid language sql immutable as $$
 select ('f13b0000-0000-'||lpad(kind::text,4,'0')||'-8000-'||lpad(n::text,12,'0'))::uuid;
$$;
create function pg_temp.rp_assert(ok boolean,label text) returns void language plpgsql as $$begin
 if ok is distinct from true then raise exception 'Reason-optional assertion: %',label;end if;
end $$;
create function pg_temp.rp_error(statement text,expected text) returns void language plpgsql as $$begin
 begin execute statement;
 exception when others then if sqlstate=expected or sqlerrm=expected then return;end if;raise;end;
 raise exception 'Expected error % from %',expected,statement;
end $$;
create function pg_temp.rp_as(n integer) returns void language plpgsql as $$begin
 perform set_config('request.jwt.claim.sub',pg_temp.rp_id(1,n)::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.rp_id(1,n),'role','authenticated','session_id',pg_temp.rp_id(7,n))::text,true);
end $$;
-- 배송 건 상태 읽기. 물류출고관리 역할로 처리한 뒤에도 같은 줄을 읽도록 소유자 권한으로 돈다(행 보안 정책을 거치지 않는다).
create function pg_temp.rp_state(n integer) returns text language sql stable security definer set search_path='' as $$
 select status||':'||coalesce(tracking_number,'-') from public.order_shipments where id=pg_temp.rp_id(4,n);
$$;

-- 계정: 1 주매니저, 2 물류출고관리(출고 권한만), 3 부매니저(판매 권한 없음), 4~6 구매자, 7 합포장 구매자.
insert into auth.users(id,aud,role,email,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
select pg_temp.rp_id(1,n),'authenticated','authenticated','reason-optional-'||n||'@example.test',now(),'{}','{}',now(),now()
from generate_series(1,7) n;
update public.profiles set role=(case when id in(pg_temp.rp_id(1,1),pg_temp.rp_id(1,2),pg_temp.rp_id(1,3)) then 'staff' else 'user' end)::public.user_role,
 nickname='reason_optional_'||right(id::text,2),birth_date='1990-01-01',onboarded_at=now(),consents='{"terms":true,"privacy":true}'
where id::text like 'f13b0000-0000-0001-8000-%';
insert into private.operator_memberships(profile_id,manager_role) values
 (pg_temp.rp_id(1,1),'primary'),(pg_temp.rp_id(1,2),'logistics'),(pg_temp.rp_id(1,3),'deputy');
insert into auth.sessions(id,user_id,created_at,updated_at,not_after)
select pg_temp.rp_id(7,n),pg_temp.rp_id(1,n),now(),now(),now()+interval '1 hour' from generate_series(1,3) n;

-- 주문: 1·2 발송된 배송 건(추가 운송장·중복 번호의 원본) / 3·5 발송 대기(중복 등록으로 발송) / 4·6·7 발송된 배송 건(정정·맞바꾸기)
--       11~14 같은 구매자·같은 받는 분의 발송 대기 건(합포장). 받는 분은 주문마다 다르다(합포장 11~14만 같다).
insert into public.ips(id,title,vertical_key) values('reason-optional-ip','합성 사유 선택 IP','character');
insert into public.goods(id,ip_id,name,price,stock,stock_qty) values('reason-optional-good','reason-optional-ip','합성 사유 선택 상품',1000,'ok',100);
create temporary table rp_orders(n integer,buyer integer,dest text,order_status public.order_status,shipment_status text,tracking text,exported boolean) on commit drop;
insert into rp_orders values
 (1,4,'A','shipping','shipping','810000000001',true),(2,5,'B','shipping','shipping','820000000002',true),
 (3,6,'C','confirmed','ready',null,true),(4,6,'D','shipping','shipping','840000000004',true),
 (5,5,'E','confirmed','ready',null,true),(6,4,'F','shipping','shipping','860000000006',true),
 (7,5,'G','shipping','shipping','870000000007',true),
 (11,7,'P','confirmed','ready',null,false),(12,7,'P','confirmed','ready',null,false),
 (13,7,'P','confirmed','ready',null,false),(14,7,'P','confirmed','ready',null,false);
insert into public.orders(id,user_id,status,total,shipping_fee,address,confirmed_at,shipped_at)
select pg_temp.rp_id(2,n),pg_temp.rp_id(1,buyer),order_status,5000,0,
 jsonb_build_object('recipientName','합성수령인'||dest,'phone','0107777'||lpad(ascii(dest)::text,4,'0'),'postalCode','04524','address1','합성시 사유선택로 '||dest,'address2',dest||'동','deliveryNote',''),
 now()-interval '3 days',case when order_status='shipping' then now()-interval '1 day' end
from rp_orders;
insert into public.order_items(id,order_id,good_id,variant_id,qty,unit_price,good_name_snapshot,good_ip_id_snapshot)
select pg_temp.rp_id(3,n),pg_temp.rp_id(2,n),'reason-optional-good',v.id,1,5000,'합성 사유 선택 상품','reason-optional-ip'
from rp_orders cross join (select id from public.goods_variants where good_id='reason-optional-good' and is_default) v;
insert into public.payments(id,user_id,purpose,ref_id,provider,amount,status,idempotency_key)
select pg_temp.rp_id(5,n),pg_temp.rp_id(1,buyer),'order',pg_temp.rp_id(2,n),'toss',5000,'paid','reason-optional-payment-'||n from rp_orders;
insert into public.order_shipments(id,order_id,origin_id,origin_name_snapshot,shipping_fee,shipping_fee_snapshot,exported_at,status,carrier,tracking_number,shipped_at)
select pg_temp.rp_id(4,n),pg_temp.rp_id(2,n),'00000000-0000-4000-8000-000000042201'::uuid,'김포',0,'{}',case when exported then now()-interval '2 days' end,
 shipment_status,case when tracking is not null then 'hanjin' end,tracking,case when shipment_status='shipping' then now()-interval '1 day' end
from rp_orders;
insert into public.order_shipment_items(order_id,shipment_id,order_item_id,qty)
select pg_temp.rp_id(2,n),pg_temp.rp_id(4,n),pg_temp.rp_id(3,n),1 from rp_orders;

-- A. 계약: 다섯 함수의 권한·구분은 그대로이고(합포장 sales.manage, 나머지 sales.dispatch), 본문 지문이 다시 등록돼 있으며, 봉인돼 있다.
select pg_temp.rp_assert((select count(*) from private.operator_rpc_contracts c join (values
  ('public.admin_change_shipment_pack(uuid[],text,text,text,uuid,uuid,uuid)','sales.manage'),
  ('public.admin_swap_shipment_trackings(uuid,text,text,text,text)','sales.dispatch'),
  ('public.admin_register_shipment_tracking_duplicate(uuid,text,text,text)','sales.dispatch'),
  ('public.admin_add_shipment_extra_tracking(uuid,text,text,text,uuid)','sales.dispatch'),
  ('public.admin_remove_shipment_extra_tracking(uuid,text,uuid)','sales.dispatch')) expected(signature,capability) on expected.signature=c.signature
  where c.capability=expected.capability and c.guard_kind='write' and not c.legacy_admin_only and c.body_md5=md5((select prosrc from pg_proc where oid=c.signature::regprocedure)))=5
 and (select bool_and(not has_function_privilege('anon',f::regprocedure,'execute') and not has_function_privilege('service_role',f::regprocedure,'execute')
   and has_function_privilege('authenticated',f::regprocedure,'execute')) from unnest(array[
  'public.admin_change_shipment_pack(uuid[],text,text,text,uuid,uuid,uuid)','public.admin_swap_shipment_trackings(uuid,text,text,text,text)',
  'public.admin_register_shipment_tracking_duplicate(uuid,text,text,text)','public.admin_add_shipment_extra_tracking(uuid,text,text,text,uuid)',
  'public.admin_remove_shipment_extra_tracking(uuid,text,uuid)']) f),'operator contracts and seals are unchanged');

-- B. 추가 운송장: 사유 없이(빈 글·null·공백) 더하고, 사유를 보내는 옛 호출도 같이 저장한다. 같은 operation ID 재전송은 그대로 한 번만 반영한다.
set local role authenticated;
select pg_temp.rp_as(2);
select pg_temp.rp_assert((public.admin_add_shipment_extra_tracking(pg_temp.rp_id(4,1),'hanjin','910000000001','',pg_temp.rp_id(6,1)))->>'status'='added','extra tracking added with an empty reason');
select pg_temp.rp_assert((public.admin_add_shipment_extra_tracking(pg_temp.rp_id(4,1),'hanjin','910000000001','',pg_temp.rp_id(6,1)))->>'status'='unchanged','the same operation replays');
select pg_temp.rp_error(format('select public.admin_add_shipment_extra_tracking(%L,%L,%L,%L,%L)',pg_temp.rp_id(4,1),'hanjin','910000000009','',pg_temp.rp_id(6,1)),'extra_tracking_operation_conflict');
select pg_temp.rp_assert((public.admin_add_shipment_extra_tracking(pg_temp.rp_id(4,1),'hanjin','910000000002',null,pg_temp.rp_id(6,2)))->>'status'='added','extra tracking added with a null reason');
select pg_temp.rp_assert((public.admin_add_shipment_extra_tracking(pg_temp.rp_id(4,1),'hanjin','910000000003','   ',pg_temp.rp_id(6,3)))->>'status'='added','extra tracking added with a blank reason');
select pg_temp.rp_assert((public.admin_add_shipment_extra_tracking(pg_temp.rp_id(4,1),'hanjin','910000000004','  분리배송 연결 송장 확인  ',pg_temp.rp_id(6,4)))->>'status'='added','the old call with a reason still passes');
select pg_temp.rp_assert((public.admin_add_shipment_extra_tracking(pg_temp.rp_id(4,1),'hanjin','910000000005',repeat('가',500),pg_temp.rp_id(6,5)))->>'status'='added','a 500 character reason is the longest allowed');
select pg_temp.rp_error(format('select public.admin_add_shipment_extra_tracking(%L,%L,%L,%L,%L)',pg_temp.rp_id(4,1),'hanjin','910000000006',repeat('가',501),pg_temp.rp_id(6,6)),'extra_tracking_reason_required');
-- 남은 검사는 그대로다: 형식·대표와 같은 번호·다른 주문이 쓰는 번호.
select pg_temp.rp_error(format('select public.admin_add_shipment_extra_tracking(%L,%L,%L,%L,%L)',pg_temp.rp_id(4,1),'hanjin','12','',pg_temp.rp_id(6,7)),'invalid_tracking_input');
select pg_temp.rp_error(format('select public.admin_add_shipment_extra_tracking(%L,%L,%L,%L,%L)',pg_temp.rp_id(4,1),'hanjin','810000000001','',pg_temp.rp_id(6,8)),'extra_tracking_is_representative');
select pg_temp.rp_error(format('select public.admin_add_shipment_extra_tracking(%L,%L,%L,%L,%L)',pg_temp.rp_id(4,1),'hanjin','820000000002','',pg_temp.rp_id(6,9)),'tracking_number_in_use');
select pg_temp.rp_as(3);
select pg_temp.rp_error(format('select public.admin_add_shipment_extra_tracking(%L,%L,%L,%L,%L)',pg_temp.rp_id(4,1),'hanjin','910000000007','',pg_temp.rp_id(6,10)),'42501');
select pg_temp.rp_as(2);
reset role;
select pg_temp.rp_assert((select array_agg(tracking_number||'='||coalesce(reason,'<null>') order by tracking_number) from private.order_shipment_tracking_changes
  where shipment_id=pg_temp.rp_id(4,1) and action='added' and source='operator')
 =array['910000000001=','910000000002=','910000000003=','910000000004=분리배송 연결 송장 확인','910000000005='||repeat('가',500)]
 and (select count(*) from public.audit_log where action='admin.shipment.extra_tracking_added' and target='order:'||pg_temp.rp_id(2,1) and diff->>'reason'='')=3
 and (select count(*) from public.audit_log where action='admin.shipment.extra_tracking_added' and target='order:'||pg_temp.rp_id(2,1) and diff->>'reason'='분리배송 연결 송장 확인')=1
 and (select count(*) from public.order_shipment_extra_trackings where shipment_id=pg_temp.rp_id(4,1))=5,
 'empty reasons are stored as empty text, never null, and the failed calls stored nothing');

-- 추가 운송장 삭제: 사유 없이 지운다. 이력(removed 줄)에 ''가 남고 같은 요청 재전송은 unchanged다.
select id as extra_1 from public.order_shipment_extra_trackings where shipment_id=pg_temp.rp_id(4,1) and tracking_number='910000000001' \gset
select id as extra_2 from public.order_shipment_extra_trackings where shipment_id=pg_temp.rp_id(4,1) and tracking_number='910000000002' \gset
select id as extra_3 from public.order_shipment_extra_trackings where shipment_id=pg_temp.rp_id(4,1) and tracking_number='910000000003' \gset
select id as extra_4 from public.order_shipment_extra_trackings where shipment_id=pg_temp.rp_id(4,1) and tracking_number='910000000004' \gset
select id as extra_5 from public.order_shipment_extra_trackings where shipment_id=pg_temp.rp_id(4,1) and tracking_number='910000000005' \gset
set local role authenticated;
select pg_temp.rp_as(2);
select pg_temp.rp_assert((public.admin_remove_shipment_extra_tracking(:'extra_1','',pg_temp.rp_id(6,21)))->>'status'='removed','extra tracking removed with an empty reason');
select pg_temp.rp_assert((public.admin_remove_shipment_extra_tracking(:'extra_1','',pg_temp.rp_id(6,21)))->>'status'='unchanged','the same removal replays');
select pg_temp.rp_assert((public.admin_remove_shipment_extra_tracking(:'extra_2',null,pg_temp.rp_id(6,22)))->>'status'='removed','extra tracking removed with a null reason');
select pg_temp.rp_assert((public.admin_remove_shipment_extra_tracking(:'extra_3','  ',pg_temp.rp_id(6,23)))->>'status'='removed','extra tracking removed with a blank reason');
select pg_temp.rp_error(format('select public.admin_remove_shipment_extra_tracking(%L,%L,%L)',:'extra_4',repeat('가',501),pg_temp.rp_id(6,24)),'extra_tracking_reason_required');
select pg_temp.rp_assert((public.admin_remove_shipment_extra_tracking(:'extra_4','회신 오기 정정',pg_temp.rp_id(6,24)))->>'status'='removed','the old call with a reason still passes');
select pg_temp.rp_error(format('select public.admin_remove_shipment_extra_tracking(%L,%L,%L)',:'extra_1','',pg_temp.rp_id(6,25)),'extra_tracking_not_found');
select pg_temp.rp_as(3);
select pg_temp.rp_error(format('select public.admin_remove_shipment_extra_tracking(%L,%L,%L)',:'extra_5','',pg_temp.rp_id(6,26)),'42501');
reset role;
select pg_temp.rp_assert((select array_agg(tracking_number||'='||coalesce(reason,'<null>') order by tracking_number) from private.order_shipment_tracking_changes
  where shipment_id=pg_temp.rp_id(4,1) and action='removed')=array['910000000001=','910000000002=','910000000003=','910000000004=회신 오기 정정']
 and (select count(*) from public.audit_log where action='admin.shipment.extra_tracking_removed' and target='order:'||pg_temp.rp_id(2,1) and diff->>'reason'='')=3
 and (select array_agg(tracking_number) from public.order_shipment_extra_trackings where shipment_id=pg_temp.rp_id(4,1))=array['910000000005'],
 'removals without a reason keep their history lines');

-- C. 같은 운송장 중복 등록: 주문 3(발송 대기)은 주문 1의 번호로 등록할 수 없다 — 사유 없이 [중복 확인 후 등록]하면 발송된다.
set local role authenticated;
select pg_temp.rp_as(2);
select pg_temp.rp_error(format('select public.admin_update_shipment_status(%L,%L,%L,%L)',pg_temp.rp_id(4,3),'shipping','hanjin','810000000001'),'tracking_number_in_use');
select pg_temp.rp_error(format('select public.admin_register_shipment_tracking_duplicate(%L,%L,%L,%L)',pg_temp.rp_id(4,5),'hanjin','810000000001',repeat('가',501)),'tracking_duplicate_reason_required');
select pg_temp.rp_assert(pg_temp.rp_state(5)='ready:-','an over-long reason changes nothing');
select pg_temp.rp_error(format('select public.admin_register_shipment_tracking_duplicate(%L,%L,%L,%L)',pg_temp.rp_id(4,3),'hanjin','AB12345678',''),'tracking_number_format_mismatch');
select pg_temp.rp_error(format('select public.admin_register_shipment_tracking_duplicate(%L,%L,%L,%L)',pg_temp.rp_id(4,3),'hanjin','930000000003',''),'tracking_duplicate_not_needed');
select pg_temp.rp_error(format('select public.admin_register_shipment_tracking_duplicate(%L,%L,%L,%L)',pg_temp.rp_id(4,3),'','810000000001',''),'invalid_tracking_input');
select public.admin_register_shipment_tracking_duplicate(pg_temp.rp_id(4,3),'hanjin','810000000001','') as dup_empty \gset
select pg_temp.rp_assert(:'dup_empty'::jsonb->>'status'='dispatched' and pg_temp.rp_state(3)='shipping:810000000001','duplicate registration dispatches with an empty reason');
-- 발송된 배송 건(주문 4)의 번호를 고친다: null 사유.
select public.admin_register_shipment_tracking_duplicate(pg_temp.rp_id(4,4),'hanjin','810000000001',null) as dup_null \gset
select pg_temp.rp_assert(:'dup_null'::jsonb->>'status'='corrected' and pg_temp.rp_state(4)='shipping:810000000001','duplicate registration corrects with a null reason');
-- 사유를 보내는 옛 호출: 앞뒤 공백을 뺀 글이 저장된다.
select public.admin_register_shipment_tracking_duplicate(pg_temp.rp_id(4,5),'hanjin','810000000001','  창고 확인: 같은 상자  ') as dup_text \gset
select pg_temp.rp_assert(:'dup_text'::jsonb->>'status'='dispatched' and pg_temp.rp_state(5)='shipping:810000000001','the old call with a reason still passes');
-- 같은 승인을 다시 저장해도(재등록) 승인 줄은 하나이고 사유만 새 값으로 바뀐다.
select pg_temp.rp_assert((public.admin_register_shipment_tracking_duplicate(pg_temp.rp_id(4,3),'hanjin','810000000001','   '))->>'status'='corrected','registering again updates the same approval');
select pg_temp.rp_as(3);
select pg_temp.rp_error(format('select public.admin_register_shipment_tracking_duplicate(%L,%L,%L,%L)',pg_temp.rp_id(4,3),'hanjin','810000000001',''),'42501');
reset role;
select pg_temp.rp_assert((select array_agg(shipment_id::text||'='||reason order by shipment_id) from private.tracking_duplicate_approvals
  where tracking_number='810000000001')
 =array[pg_temp.rp_id(4,3)::text||'=',pg_temp.rp_id(4,4)::text||'=',pg_temp.rp_id(4,5)::text||'=창고 확인: 같은 상자']
 and (select count(*) from public.audit_log where action='admin.shipment.tracking_duplicate_registered' and diff->>'trackingNumber'='810000000001' and diff->>'reason'='')=3
 and (select count(*) from public.audit_log where action='admin.shipment.tracking_duplicate_registered' and diff->>'reason'='창고 확인: 같은 상자')=1,
 'approvals keep empty text (not null) and the audit record keeps the same shape');

-- D. 운송장 맞바꾸기: 주문 6·7의 운송장을 사유 없이 맞바꾼다. 화면이 본 번호가 지금 값과 같아야 하므로 같은 요청을 다시 보내도 되돌아가지 않는다.
select shipment_number as s7_number from public.order_shipments where id=pg_temp.rp_id(4,7) \gset
select shipment_number as s6_number from public.order_shipments where id=pg_temp.rp_id(4,6) \gset
set local role authenticated;
select pg_temp.rp_as(2);
select pg_temp.rp_error(format('select public.admin_swap_shipment_trackings(%L,%L,%L,%L,%L)',pg_temp.rp_id(4,6),'860000000006',:'s7_number','870000000007',repeat('가',501)),'tracking_swap_reason_required');
select pg_temp.rp_assert(pg_temp.rp_state(6)='shipping:860000000006' and pg_temp.rp_state(7)='shipping:870000000007','an over-long reason swaps nothing');
select public.admin_swap_shipment_trackings(pg_temp.rp_id(4,6),'860000000006',:'s7_number','870000000007','') as swap_empty \gset
select pg_temp.rp_assert(:'swap_empty'::jsonb->>'status'='swapped' and pg_temp.rp_state(6)='shipping:870000000007' and pg_temp.rp_state(7)='shipping:860000000006','swap with an empty reason');
select pg_temp.rp_error(format('select public.admin_swap_shipment_trackings(%L,%L,%L,%L,%L)',pg_temp.rp_id(4,6),'860000000006',:'s7_number','870000000007',''),'shipment_tracking_changed');
select pg_temp.rp_assert(pg_temp.rp_state(6)='shipping:870000000007' and pg_temp.rp_state(7)='shipping:860000000006','a replay never swaps back');
select public.admin_swap_shipment_trackings(pg_temp.rp_id(4,6),'870000000007',:'s7_number','860000000006',null) as swap_null \gset
select pg_temp.rp_assert(:'swap_null'::jsonb->>'status'='swapped' and pg_temp.rp_state(6)='shipping:860000000006' and pg_temp.rp_state(7)='shipping:870000000007','swap back with a null reason');
select public.admin_swap_shipment_trackings(pg_temp.rp_id(4,6),'860000000006',:'s7_number','870000000007','  창고 회신 뒤바뀜  ') as swap_text \gset
select pg_temp.rp_assert(:'swap_text'::jsonb->>'status'='swapped' and pg_temp.rp_state(6)='shipping:870000000007' and pg_temp.rp_state(7)='shipping:860000000006','the old call with a reason still passes');
select pg_temp.rp_as(3);
select pg_temp.rp_error(format('select public.admin_swap_shipment_trackings(%L,%L,%L,%L,%L)',pg_temp.rp_id(4,6),'870000000007',:'s7_number','860000000006',''),'42501');
reset role;
select pg_temp.rp_assert((select count(*) from public.audit_log where action='admin.shipment.tracking_updated' and diff->>'swappedWithShipmentId' is not null and diff->>'reason'=''
   and target in('order:'||pg_temp.rp_id(2,6),'order:'||pg_temp.rp_id(2,7)))=4
 and (select count(*) from public.audit_log where action='admin.shipment.tracking_updated' and diff->>'reason'='창고 회신 뒤바뀜'
   and target in('order:'||pg_temp.rp_id(2,6),'order:'||pg_temp.rp_id(2,7)))=2,
 'swap audit records keep an empty reason as empty text on both shipments');

-- E. 합포장: 주문 11·12를 사유 없이 묶고 풀고, 사유를 보내는 옛 호출도 같이 저장한다. 합포장은 주매니저(sales.manage) 권한이다.
select array[pg_temp.rp_id(4,11),pg_temp.rp_id(4,12)]::text as pack_a \gset
select array[pg_temp.rp_id(4,13),pg_temp.rp_id(4,14)]::text as pack_b \gset
select pg_temp.rp_id(1,1) as actor1, pg_temp.rp_id(7,1) as session1, pg_temp.rp_id(1,2) as actor2, pg_temp.rp_id(7,2) as session2 \gset
set local role authenticated;
select pg_temp.rp_as(1);
select public.admin_get_shipment_packs(:'pack_a') as preview_a \gset
select pg_temp.rp_assert(:'preview_a'::jsonb->>'canCreate'='true','the two orders can be packed together');
select public.admin_change_shipment_pack(:'pack_a','create',:'preview_a'::jsonb->>'version','',pg_temp.rp_id(8,1),:'actor1',:'session1') as pack_created \gset
select pg_temp.rp_assert(:'pack_created'::jsonb->>'kind'='create' and :'pack_created'::jsonb->>'packId'=pg_temp.rp_id(8,1)::text,'pack created with an empty reason');
-- 같은 operation ID 재전송: 빈 글·null·공백은 모두 같은 요청이라 처음 결과를 그대로 돌려준다. 다른 사유는 충돌이다.
select pg_temp.rp_assert(public.admin_change_shipment_pack(:'pack_a','create',:'preview_a'::jsonb->>'version','',pg_temp.rp_id(8,1),:'actor1',:'session1')=:'pack_created'::jsonb,'replay with an empty reason');
select pg_temp.rp_assert(public.admin_change_shipment_pack(:'pack_a','create',:'preview_a'::jsonb->>'version',null,pg_temp.rp_id(8,1),:'actor1',:'session1')=:'pack_created'::jsonb,'replay with a null reason');
select pg_temp.rp_assert(public.admin_change_shipment_pack(:'pack_a','create',:'preview_a'::jsonb->>'version','   ',pg_temp.rp_id(8,1),:'actor1',:'session1')=:'pack_created'::jsonb,'replay with a blank reason');
select pg_temp.rp_error(format('select public.admin_change_shipment_pack(%L,%L,%L,%L,%L,%L,%L)',:'pack_a','create',:'preview_a'::jsonb->>'version','다른 사유',pg_temp.rp_id(8,1),:'actor1',:'session1'),'shipment_pack_conflict');
-- 낡은 미리보기는 사유가 없어도 그대로 거절한다.
select pg_temp.rp_error(format('select public.admin_change_shipment_pack(%L,%L,%L,%L,gen_random_uuid(),%L,%L)',:'pack_a','create',:'preview_a'::jsonb->>'version','',:'actor1',:'session1'),'shipment_pack_changed');
select public.admin_get_shipment_packs(:'pack_a') as packed_a \gset
select public.admin_change_shipment_pack(:'pack_a','release',:'packed_a'::jsonb->>'version',null,pg_temp.rp_id(8,2),:'actor1',:'session1') as pack_released \gset
select pg_temp.rp_assert(:'pack_released'::jsonb->>'kind'='release','pack released with a null reason');
reset role;
select pg_temp.rp_assert((select request->>'reason' from private.shipment_pack_events where id=pg_temp.rp_id(8,1))=''
 and (select request->>'reason' from private.shipment_pack_events where id=pg_temp.rp_id(8,2))=''
 and (select release_reason is null and released_at is not null from private.shipment_packs where id=pg_temp.rp_id(8,1))
 and (select count(*) from public.audit_log where action in('admin.shipment.pack_create','admin.shipment.pack_release') and diff->>'reason'=''
   and diff->>'operationId' in(pg_temp.rp_id(8,1)::text,pg_temp.rp_id(8,2)::text))=2
 and (select count(*) from private.shipment_pack_members where pack_id=pg_temp.rp_id(8,1) and released_at is not null)=2,
 'an empty pack reason is stored as empty text in the request and audit, and as null in release_reason');
-- 사유를 보내는 옛 호출: 앞뒤 공백을 뺀 글이 저장된다. 풀 때의 이유는 release_reason에 남는다.
set local role authenticated;
select pg_temp.rp_as(1);
select public.admin_get_shipment_packs(:'pack_a') as preview_a2 \gset
select public.admin_change_shipment_pack(:'pack_a','create',:'preview_a2'::jsonb->>'version','  합성 같은 받는 분 확인  ',pg_temp.rp_id(8,3),:'actor1',:'session1') as pack_created2 \gset
select public.admin_get_shipment_packs(:'pack_a') as packed_a2 \gset
select public.admin_change_shipment_pack(:'pack_a','release',:'packed_a2'::jsonb->>'version','한 건만 먼저 보내기로 함',pg_temp.rp_id(8,4),:'actor1',:'session1') as pack_released2 \gset
select pg_temp.rp_assert(:'pack_created2'::jsonb->>'kind'='create' and :'pack_released2'::jsonb->>'kind'='release','the old calls with reasons still pass');
-- 500자까지는 받는다. 501자와 제어 문자는 전과 같이 거절한다(상태는 바뀌지 않는다).
select public.admin_get_shipment_packs(:'pack_a') as preview_a3 \gset
select pg_temp.rp_error(format('select public.admin_change_shipment_pack(%L,%L,%L,%L,gen_random_uuid(),%L,%L)',:'pack_a','create',:'preview_a3'::jsonb->>'version',repeat('가',501),:'actor1',:'session1'),'22023');
select pg_temp.rp_error(format('select public.admin_change_shipment_pack(%L,%L,%L,%L,gen_random_uuid(),%L,%L)',:'pack_a','create',:'preview_a3'::jsonb->>'version',E'합성\n사유',:'actor1',:'session1'),'22023');
select pg_temp.rp_assert(public.admin_get_shipment_packs(:'pack_a')::jsonb->>'canCreate'='true','rejected reasons packed nothing');
select public.admin_change_shipment_pack(:'pack_b','create',public.admin_get_shipment_packs(:'pack_b')->>'version',repeat('가',500),pg_temp.rp_id(8,5),:'actor1',:'session1') as pack_created3 \gset
select pg_temp.rp_assert(:'pack_created3'::jsonb->>'kind'='create','a 500 character reason is accepted');
-- 물류출고관리(출고 권한만)는 합포장을 바꾸지 못한다.
select pg_temp.rp_as(2);
select pg_temp.rp_error(format('select public.admin_change_shipment_pack(%L,%L,%L,%L,gen_random_uuid(),%L,%L)',:'pack_a','create',:'preview_a3'::jsonb->>'version','',:'actor2',:'session2'),'42501');
reset role;
select pg_temp.rp_assert((select request->>'reason' from private.shipment_pack_events where id=pg_temp.rp_id(8,3))='합성 같은 받는 분 확인'
 and (select release_reason from private.shipment_packs where id=pg_temp.rp_id(8,3))='한 건만 먼저 보내기로 함'
 and (select request->>'reason' from private.shipment_pack_events where id=pg_temp.rp_id(8,5))=repeat('가',500)
 and (select count(*) from private.shipment_pack_events where actor_id in(pg_temp.rp_id(1,1),pg_temp.rp_id(1,2)) and id::text like 'f13b0000-0000-0008-%')=5
 and (select count(*) from private.shipment_packs where id::text like 'f13b0000-0000-0008-%')=3,
 'old calls store their reason; rejected calls stored nothing');

-- F. 사유 칸 표의 하한: 빈 글은 받고, 500자를 넘는 글은 표가 거절한다(가장 아래 안전망).
select pg_temp.rp_error($q$update private.order_shipment_tracking_changes set reason=repeat('가',501) where shipment_id=(select pg_temp.rp_id(4,1)) and action='added'$q$,'23514');
select pg_temp.rp_error($q$update private.tracking_duplicate_approvals set reason=repeat('가',501) where tracking_number='810000000001'$q$,'23514');
update private.order_shipment_tracking_changes set reason='' where shipment_id=pg_temp.rp_id(4,1) and action='added' and tracking_number='910000000004';
update private.tracking_duplicate_approvals set reason='' where tracking_number='810000000001' and shipment_id=pg_temp.rp_id(4,5);
select pg_temp.rp_error($q$insert into private.order_shipment_tracking_changes(order_id,shipment_id,action,carrier,tracking_number,source,reason,actor_id,operation_id)
 values((select pg_temp.rp_id(2,1)),(select pg_temp.rp_id(4,1)),'added','hanjin','910000000099','operator',null,null,gen_random_uuid())$q$,'23514');
rollback;
