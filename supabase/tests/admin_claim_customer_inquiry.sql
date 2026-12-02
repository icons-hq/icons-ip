\set ON_ERROR_STOP on
-- 반품·교환 요청에서 고객에게 1:1 문의 보내기(migration 20261202110000).
-- 운영자가 요청 고객의 문의를 새로 열고 첫 메시지를 답변으로 남긴다: 알림·감사·영수증, 같은 작업 재전송, 고객 답장, 권한·입력 거절.
begin;
load 'safeupdate';
create function pg_temp.ci_id(kind text,n integer) returns uuid language sql immutable as $$
 select (substr(md5('claim-inquiry:'||kind),1,8)||'-2222-4222-8222-'||lpad(n::text,12,'0'))::uuid;
$$;
create function pg_temp.ci_assert(condition boolean,label text) returns void language plpgsql as $$begin
 if condition is distinct from true then raise exception 'Assertion failed: %',label;end if;end $$;
create function pg_temp.ci_error(statement text,expected text) returns void language plpgsql as $$begin
 begin execute statement;exception when others then if sqlstate=expected or sqlerrm=expected then return;end if;raise;end;
 raise exception 'Expected claim inquiry error: %',expected;end $$;
insert into auth.users(id,aud,role,email,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
 select pg_temp.ci_id('user',n),'authenticated','authenticated','claim-inquiry-'||n||'@example.test',now(),'{}','{}' from generate_series(1,4)n;
-- 1 운영자(primary) · 2 구매자 · 3 출고 전용 운영자(logistics, sales.manage 없음) · 4 일반 회원
update public.profiles set role='staff' where id in(pg_temp.ci_id('user',1),pg_temp.ci_id('user',3));
insert into private.operator_memberships(profile_id,manager_role) values
 (pg_temp.ci_id('user',1),'primary'),(pg_temp.ci_id('user',3),'logistics');
insert into public.orders(id,user_id,status,total,shipping_fee,address,created_at,delivered_at)
 select pg_temp.ci_id('order',n),pg_temp.ci_id('user',2),'delivered'::public.order_status,13000,3000,
 '{"recipientName":"합성 고객","phone":"01000000000","postalCode":"12345","address1":"합성시 검증로 1"}','2026-11-25T00:00:00Z','2026-11-30T00:00:00Z'
 from generate_series(1,2)n;
insert into public.order_cancellation_requests(id,order_id,requested_by,reason,reason_type,claim_type,stage,requested_at)
 values(pg_temp.ci_id('claim',1),pg_temp.ci_id('order',1),pg_temp.ci_id('user',2),'상품 하자·오배송 반품 · 상자 안 키링 고리가 부러져 있어요','defect','return','requested','2026-11-30T08:29:00Z'),
  (pg_temp.ci_id('claim',2),pg_temp.ci_id('order',2),pg_temp.ci_id('user',2),'사용자 주문 취소','change_of_mind','cancel','requested','2026-11-30T08:29:00Z');

set local role authenticated;
-- 권한: 일반 회원·sales.manage 없는 운영자는 보낼 수 없다.
select set_config('request.jwt.claim.sub',pg_temp.ci_id('user',4)::text,true);
select pg_temp.ci_error('select public.admin_start_claim_inquiry(pg_temp.ci_id(''claim'',1),''회수 상품 확인 결과 안내드립니다.'',pg_temp.ci_id(''op'',1))','42501');
select set_config('request.jwt.claim.sub',pg_temp.ci_id('user',3)::text,true);
select pg_temp.ci_error('select public.admin_start_claim_inquiry(pg_temp.ci_id(''claim'',1),''회수 상품 확인 결과 안내드립니다.'',pg_temp.ci_id(''op'',1))','42501');

select set_config('request.jwt.claim.sub',pg_temp.ci_id('user',1)::text,true);
-- 입력: 빈 글·한 글자·2,000자 초과·작업 번호 없음, 취소 요청은 받지 않는다.
select pg_temp.ci_error('select public.admin_start_claim_inquiry(pg_temp.ci_id(''claim'',1),''   '',pg_temp.ci_id(''op'',9))','22023');
select pg_temp.ci_error('select public.admin_start_claim_inquiry(pg_temp.ci_id(''claim'',1),''안'',pg_temp.ci_id(''op'',9))','22023');
select pg_temp.ci_error('select public.admin_start_claim_inquiry(pg_temp.ci_id(''claim'',1),repeat(''가'',2001),pg_temp.ci_id(''op'',9))','22023');
select pg_temp.ci_error('select public.admin_start_claim_inquiry(pg_temp.ci_id(''claim'',1),''회수 상품 확인 결과 안내드립니다.'',null)','22023');
select pg_temp.ci_error('select public.admin_start_claim_inquiry(pg_temp.ci_id(''claim'',2),''취소 요청 안내드립니다.'',pg_temp.ci_id(''op'',9))','claim_inquiry_not_applicable');
select pg_temp.ci_error('select public.admin_start_claim_inquiry(pg_temp.ci_id(''claim'',9),''없는 요청 안내드립니다.'',pg_temp.ci_id(''op'',9))','claim_not_found');

select public.admin_start_claim_inquiry(pg_temp.ci_id('claim',1),'  회수한 상품을 확인했는데 하자가 보이지 않아요. 사진을 이 문의에 보내주세요.  ',pg_temp.ci_id('op',1)) as sent \gset
reset role;
select pg_temp.ci_assert((select count(*) from public.inquiries where user_id=pg_temp.ci_id('user',2))=1,'one inquiry opened for the requester');
select pg_temp.ci_assert(exists(select 1 from public.inquiries i join public.order_cancellation_requests c on c.id=pg_temp.ci_id('claim',1)
  where i.id=(:'sent'::jsonb->>'inquiryId')::uuid
  and i.user_id=pg_temp.ci_id('user',2) and i.category='claim' and i.status='answered' and i.order_id=pg_temp.ci_id('order',1)
  and i.handled_by=pg_temp.ci_id('user',1) and i.assignee_id=pg_temp.ci_id('user',1) and i.answered_at is not null and i.waiting_since is null
  and i.title=format('반품 요청 C%s 안내',lpad(c.reference::text,5,'0')) and i.reference=(:'sent'::jsonb->>'reference')::bigint),
  'inquiry is linked to the order and waits for the customer');
select pg_temp.ci_assert((select count(*) from public.inquiry_messages m where m.inquiry_id=(:'sent'::jsonb->>'inquiryId')::uuid
  and m.id=(:'sent'::jsonb->>'messageId')::uuid and m.author='staff' and m.author_id=pg_temp.ci_id('user',1)
  and m.body='회수한 상품을 확인했는데 하자가 보이지 않아요. 사진을 이 문의에 보내주세요.')=1,'first message is the trimmed operator text');
select pg_temp.ci_assert(:'sent'::jsonb->>'recipientEmail'='claim-inquiry-2@example.test' and :'sent'::jsonb->>'operationId'=pg_temp.ci_id('op',1)::text,'receipt returns the customer email for the mail');
select pg_temp.ci_assert(exists(select 1 from public.notifications n where n.user_id=pg_temp.ci_id('user',2) and n.type='inquiry_answered'
  and n.title='반품 요청에 대한 안내가 도착했어요' and n.link_path='/my/inquiries/'||(:'sent'::jsonb->>'inquiryId')
  and n.dedupe_key='inquiry:answered:'||(:'sent'::jsonb->>'messageId')),'customer gets an in-app notification');
select pg_temp.ci_assert(exists(select 1 from public.audit_log a where a.action='admin.order.claim_inquiry_started'
  and a.target='order:'||pg_temp.ci_id('order',1)::text and a.actor_id=pg_temp.ci_id('user',1)
  and a.diff->>'claimId'=pg_temp.ci_id('claim',1)::text and a.diff->>'inquiryId'=:'sent'::jsonb->>'inquiryId'),'claim timeline records the inquiry');
select pg_temp.ci_assert(exists(select 1 from public.audit_log a where a.action='admin.inquiry.answered'
  and a.target='inquiries:'||(:'sent'::jsonb->>'inquiryId') and a.diff->>'source'='claim'),'inquiry history records the first answer');

-- 같은 작업 번호로 다시 누르면 처음 결과다. 내용이 바뀌면 보내지 않는다.
set local role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.ci_id('user',1)::text,true);
select pg_temp.ci_assert(public.admin_start_claim_inquiry(pg_temp.ci_id('claim',1),'회수한 상품을 확인했는데 하자가 보이지 않아요. 사진을 이 문의에 보내주세요.',pg_temp.ci_id('op',1))=:'sent'::jsonb,'same operation replays the receipt');
select pg_temp.ci_error('select public.admin_start_claim_inquiry(pg_temp.ci_id(''claim'',1),''다른 안내 문구입니다.'',pg_temp.ci_id(''op'',1))','PT409');
reset role;
select pg_temp.ci_assert((select count(*) from public.inquiries where user_id=pg_temp.ci_id('user',2))=1
  and (select count(*) from public.notifications where user_id=pg_temp.ci_id('user',2) and type='inquiry_answered')=1,'replay does not open a second inquiry');

-- 고객이 같은 문의에 답장하면 상담 대기열('open')로 돌아온다.
set local role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.ci_id('user',2)::text,true);
select public.append_inquiry_message((:'sent'::jsonb->>'inquiryId')::uuid,'사진 보내드려요. 고리 쪽이 부러져 있어요.','{}');
reset role;
select pg_temp.ci_assert((select status='open' and waiting_since is not null from public.inquiries where id=(:'sent'::jsonb->>'inquiryId')::uuid),'customer reply reopens the inquiry for staff');

-- 비로그인은 실행 권한이 없다(선언적 확인 — 런타임 호출은 CI 이미지에서 백엔드를 죽인다).
select pg_temp.ci_assert(not has_function_privilege('anon','public.admin_start_claim_inquiry(uuid,text,uuid)','execute')
  and has_function_privilege('authenticated','public.admin_start_claim_inquiry(uuid,text,uuid)','execute')
  and not has_function_privilege('service_role','public.admin_start_claim_inquiry(uuid,text,uuid)','execute'),'execute is sealed to authenticated operators');
rollback;
