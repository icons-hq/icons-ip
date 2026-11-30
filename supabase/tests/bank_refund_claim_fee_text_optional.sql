\set ON_ERROR_STOP on
-- 무통장 환불 3단계(admin_record_bank_transfer_refund)와 배송비 청구 변경(admin_change_claim_fee → private.change_claim_fee)에서
-- 돈의 증빙이 아닌 글을 비워도 받는지 본다(migration 20261128104000). 한 트랜잭션 안에서 합성 주문을 만들고 끝에 되돌린다 — 실제 송금·결제사 호출 없음.
--  A. 무통장 환불
--   1. 근거·메모 없이 취소 확정 → 환불 접수 → (송금 증빙만 적고) 송금 완료까지 간다. 주문 취소·재고 복원·환불 완료·고객 알림이 전과 같다.
--   2. 비운 글은 ''로 저장된다(null 아님). 환불 기록의 메모(settlement_note)는 비우면 앞서 적힌 값이 그대로 남는다.
--   3. 같은 내용을 다시 보내면 처음 영수증을 돌려주고(null로 보내도 ''와 같다), 내용이 다르면 bank_refund_request_conflict다.
--   4. 송금 완료의 송금 증빙은 여전히 2~300자 필수다. 300자를 넘거나 앞뒤 공백·제어 문자가 있는 글은 전처럼 거절한다.
--   5. 근거·메모·확인 값을 채워 보내는 옛 호출은 그대로 되고, 재전송 지문도 전과 같은 식으로 계산된다.
--   6. 앞선 부분 취소가 결제액을 모두 돌려준 주문의 '송금 없이 완료'(0원) 가지도 근거·메모 없이 닫힌다.
--  B. 배송비 청구
--   1. 면제·취소는 사유 없이(evidence '') 된다. 처리 이력의 evidence는 ''이고 키는 그대로 있다.
--   2. 청구의 '고객과 합의한 내용', 입금 확인·반환의 근거는 여전히 2자 이상이어야 한다.
--   3. evidence·confirmed 키가 빠지거나 evidence가 문자열이 아니면, 1000자를 넘거나 제어 문자가 있으면 전처럼 거절한다.
--   4. 운영자 종류는 confirmed 값을 보지 않는다. 고객의 입금 알림은 confirmed=true여야 한다.
--   5. 같은 작업 번호로 같은 내용을 다시 보내면 처음 결과, 내용이 다르면 claim_fee_conflict다.
--  C. 실행 권한과 운영자 계약(권한·구분·본문 지문)이 그대로다.
begin;
create function pg_temp.to_id(kind text,n integer) returns uuid language sql immutable as $$select md5('bank-refund-text-optional:'||kind||':'||n)::uuid$$;
create function pg_temp.to_assert(ok boolean,label text) returns void language plpgsql as $$begin if ok is distinct from true then raise exception 'text optional assertion: %',label;end if;end$$;
create function pg_temp.to_error(q text,expected text) returns void language plpgsql as $$begin
 begin execute q;exception when others then if sqlstate=expected or sqlerrm=expected then return;end if;raise;end;
 raise exception 'Expected text optional rejection: % for %',expected,q;end $$;
create function pg_temp.to_auth(actor integer default 1) returns void language plpgsql as $$begin
 perform set_config('request.jwt.claim.sub','',true);
 perform set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',pg_temp.to_id('user',actor),
  'session_id',pg_temp.to_id('session',actor))::text,true);
end $$;

-- user 1: 판매 관리 권한이 있는 기존 관리자(무통장 환불은 기존 관리자 전용). user 2: 구매자.
insert into auth.users(id,aud,role,email,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
 select pg_temp.to_id('user',n),'authenticated','authenticated','bank-refund-text-optional-'||n||'@example.test',clock_timestamp(),'{}','{}' from generate_series(1,2)n;
insert into auth.sessions(id,user_id,created_at,updated_at,aal,not_after)
 select pg_temp.to_id('session',n),pg_temp.to_id('user',n),clock_timestamp(),clock_timestamp(),'aal1',clock_timestamp()+interval '1 hour' from generate_series(1,2)n;
update public.profiles set nickname='TEST 글선택 '||right(id::text,6),
 role=case when id=pg_temp.to_id('user',1) then 'admin'::public.user_role else 'user'::public.user_role end
 where id in(select pg_temp.to_id('user',n) from generate_series(1,2)n);
insert into private.operator_memberships(profile_id,manager_role) values(pg_temp.to_id('user',1),'primary');
insert into public.fulfillment_origins(id,code,name,default_carrier,base_fee,return_address,is_active)
 values(pg_temp.to_id('origin',1),'brto-origin','TEST 글선택 출고지','hanjin',0,'TEST 반품 주소',true);
insert into public.ips(id,title,vertical_key) values('brto-ip','TEST 글선택 IP','character');
insert into public.goods(id,ip_id,name,price,stock,stock_qty,origin_id)
 select 'brto-good-'||n,'brto-ip','TEST 글선택 상품 '||n,5000,'ok',98,pg_temp.to_id('origin',1) from generate_series(1,16)n;

-- 주문 1~5: 무통장 결제 10,000원, 승인된 취소 요청(환불계좌 있음). 5는 앞선 부분 취소가 결제액을 모두 돌려준 주문.
insert into public.orders(id,user_id,status,total,shipping_fee,address,payment_method,created_at)
 select pg_temp.to_id('order',n),pg_temp.to_id('user',2),'paid'::public.order_status,10000,0,
 '{"recipientName":"TEST 구매자","phone":"01000000000","postalCode":"12345","address1":"TEST 합성 주소"}',
 'bank_transfer'::public.order_payment_method,clock_timestamp()-interval '2 days' from generate_series(1,5)n;
insert into public.order_items(id,order_id,good_id,variant_id,good_name_snapshot,good_ip_id_snapshot,qty,unit_price)
 select pg_temp.to_id('item',n),pg_temp.to_id('order',n),'brto-good-'||n,v.id,'TEST 글선택 상품','brto-ip',2,5000
 from generate_series(1,5)n join public.goods_variants v on v.good_id='brto-good-'||n and v.is_default;
create function pg_temp.to_shipments(n integer) returns void language plpgsql as $$declare lines jsonb;quote jsonb;begin
 select jsonb_agg(jsonb_build_object('origin_id',origin_id_snapshot,'good_id',good_id,'qty',qty,'unit_price',unit_price,'fee_type',shipping_fee_type_snapshot,'individual_fee',individual_fee_snapshot)) into lines
 from public.order_items where order_id=pg_temp.to_id('order',n);
 quote:=private.apply_shipping_region_quote(private.calculate_goods_shipping(lines),lines,'{"postalCode":"12345","address1":"TEST 합성 주소"}',clock_timestamp());
 update public.orders set shipping_fee_breakdown=quote->'groups' where id=pg_temp.to_id('order',n);
 perform private.create_order_shipments(pg_temp.to_id('order',n));end $$;
select pg_temp.to_shipments(n) from generate_series(1,5)n;
insert into public.payments(id,user_id,provider,purpose,ref_id,amount,status,payment_key,idempotency_key,created_at)
 select pg_temp.to_id('payment',n),pg_temp.to_id('user',2),'bank_transfer'::public.payment_provider,'order',pg_temp.to_id('order',n),10000,'paid'::public.payment_status,
 'bank_transfer:'||pg_temp.to_id('order',n),'bank-refund-text-optional-'||n,clock_timestamp()-interval '1 hour' from generate_series(1,5)n;
insert into public.payment_attempts(id,provider,user_id,purpose,ref_id,amount,currency,state,idempotency_key,provider_order_id,provider_product_code,payment_id,expires_at)
 select pg_temp.to_id('attempt',n),'bank_transfer',pg_temp.to_id('user',2),'order',pg_temp.to_id('order',n),10000,'KRW','approved'::public.payment_attempt_state,
 'bank-refund-text-optional-attempt-'||n,'TEST-BRTO-ORDER-'||n,'TEST-BRTO-PRODUCT-'||n,pg_temp.to_id('payment',n),clock_timestamp()+interval '1 hour' from generate_series(1,5)n;
-- 주문 5: 재고 부족 부분 취소(무통장 송금 완료)가 결제액 10,000원을 모두 돌려줬다. 남은 잔액 0원.
insert into private.order_partial_cancellations(order_id,payment_id,provider,sequence,reason_code,customer_decision,warehouse_stop_confirmed,payment_amount,balance_before,
  goods_refund_amount,shipping_refund_amount,refund_amount,state,operation_id,created_by,applied_at,completed_at,filed_at,filed_by,
  transfer_operation_id,transferred_by,transferred_at,transfer_evidence,transfer_note)
 values(pg_temp.to_id('order',5),pg_temp.to_id('payment',5),'bank_transfer',1,'out_of_stock','TEST 고객이 부분 취소에 동의',true,10000,10000,
  10000,0,10000,'completed',pg_temp.to_id('partial-op',5),pg_temp.to_id('user',1),clock_timestamp()-interval '50 minutes',clock_timestamp()-interval '45 minutes',
  clock_timestamp()-interval '50 minutes',pg_temp.to_id('user',1),pg_temp.to_id('partial-transfer',5),pg_temp.to_id('user',1),clock_timestamp()-interval '45 minutes','TEST 부분 취소 송금 증빙','TEST 부분 취소 메모');
insert into public.order_cancellation_requests(id,order_id,requested_by,reason,claim_type,stage,collection_policy,requested_at)
 select pg_temp.to_id('claim',n),pg_temp.to_id('order',n),pg_temp.to_id('user',2),'TEST 무통장 환불 글 선택 검증','cancel','processing','origin',clock_timestamp()-interval '40 minutes'
 from generate_series(1,5)n;
insert into public.order_cancellation_claims(order_id,requested_by,previous_status)
 select pg_temp.to_id('order',n),pg_temp.to_id('user',2),'paid' from generate_series(1,5)n;
insert into public.refunds(id,payment_id,amount,status,cancellation_request_id)
 select pg_temp.to_id('refund',n),pg_temp.to_id('payment',n),case when n=5 then 0 else 10000 end,'requested',pg_temp.to_id('claim',n) from generate_series(1,5)n;
insert into private.claim_refund_accounts(claim_id,bank_name,account_number,account_holder,masked_account,masked_holder)
 select pg_temp.to_id('claim',n),'TEST 합성은행','000000001234','TEST 합성구매자','TEST 합성은행 ********1234','T*********' from generate_series(1,5)n;

-- 주문 11~16: 배송완료 주문의 교환 요청(배송비 청구 대상).
insert into public.orders(id,user_id,status,total,shipping_fee,address,shipped_at,delivered_at)
 select pg_temp.to_id('order',n),pg_temp.to_id('user',2),'delivered',5000,0,
 jsonb_build_object('recipientName','TEST 수령인','phone','010-1234-5678','postalCode','12345','address1','TEST 합성 주소','address2','TEST 상세'),
 clock_timestamp()-interval '45 days',clock_timestamp()-interval '44 days' from generate_series(11,16)n;
insert into public.order_items(id,order_id,good_id,variant_id,qty,unit_price,good_name_snapshot,good_ip_id_snapshot)
 select pg_temp.to_id('item',n),pg_temp.to_id('order',n),'brto-good-'||n,v.id,1,5000,'TEST 글선택 상품','brto-ip'
 from generate_series(11,16)n join public.goods_variants v on v.good_id='brto-good-'||n and v.is_default;
insert into public.order_shipments(id,order_id,origin_id,origin_name_snapshot,shipping_fee,shipping_fee_snapshot,status,carrier,tracking_number,shipped_at,delivered_at)
 select pg_temp.to_id('shipment',n),pg_temp.to_id('order',n),pg_temp.to_id('origin',1),'TEST 글선택 출고지',0,'{}','delivered','hanjin','BRTO'||lpad(n::text,8,'0'),
 clock_timestamp()-interval '45 days',clock_timestamp()-interval '44 days' from generate_series(11,16)n;
insert into public.order_shipment_items(shipment_id,order_id,order_item_id,qty)
 select pg_temp.to_id('shipment',n),pg_temp.to_id('order',n),pg_temp.to_id('item',n),1 from generate_series(11,16)n;
insert into public.order_cancellation_requests(id,order_id,requested_by,reason,claim_type,stage,collection_policy,collection_required)
 select pg_temp.to_id('claim',n),pg_temp.to_id('order',n),pg_temp.to_id('user',2),'TEST 배송비 청구 글 선택 검증','exchange','requested','legacy',false from generate_series(11,16)n;
-- 운영 값은 쓰지 않는다: 배송비 청구 설정과 입금 받을 계좌를 이 시험의 값으로 둔다.
update private.claim_fee_policy set enabled=true,return_amount=3000,exchange_amount=6000 where singleton;
update public.store_settings set bank_transfer='{"bank":"TEST BANK","accountNumber":"TEST-0000","holder":"TEST SHOP"}' where singleton;

-- 무통장 환불 기록: 화면이 보내는 값 그대로(지금 요청 번호·주문 금액). 다시 보낼 때는 처음과 같은 요청 번호·시각을 준다.
create function pg_temp.to_refund(n integer,operation integer,kind text,evidence text,note text,confirmed boolean default true,revision integer default null,occurred timestamptz default null) returns jsonb language plpgsql as $$
declare current_revision integer:=revision;begin
 if current_revision is null then
  current_revision:=(public.admin_bank_transfer_refund_context(pg_temp.to_id('order',n),pg_temp.to_id('claim',n),pg_temp.to_id('user',1),pg_temp.to_id('session',1))->>'revision')::integer;end if;
 return public.admin_record_bank_transfer_refund(pg_temp.to_id('order',n),pg_temp.to_id('claim',n),pg_temp.to_id('operation',operation),kind,current_revision,10000,
  coalesce(occurred,clock_timestamp()),evidence,note,confirmed,pg_temp.to_id('user',1),pg_temp.to_id('session',1));end $$;
-- 배송비 청구 변경: 화면이 읽은 지금 번호(revision·claimRevision)로 보낸다. 다시 보낼 때는 처음 번호를 준다.
create function pg_temp.to_fee(n integer,op integer,kind text,invoice integer,p_values jsonb,p_revision bigint default null,p_claim_revision integer default null) returns jsonb language plpgsql as $$
declare d jsonb;begin
 d:=public.admin_get_claim_fees(pg_temp.to_id('claim',n),pg_temp.to_id('user',1),pg_temp.to_id('session',1));
 return public.admin_change_claim_fee(pg_temp.to_id('claim',n),case when invoice is null then null else pg_temp.to_id('fee-op',invoice) end,kind,p_values,
  coalesce(p_revision,(d->>'revision')::bigint),coalesce(p_claim_revision,(d->>'claimRevision')::integer),pg_temp.to_id('fee-op',op),pg_temp.to_id('user',1),pg_temp.to_id('session',1));end $$;
create function pg_temp.to_issue(n integer,evidence text default 'TEST 11/26 전화로 왕복 배송비 입금에 동의') returns jsonb language sql as $$
 select jsonb_build_object('amount',6000,'payerRole','buyer','customerNote','TEST 교환 왕복 배송비 안내','evidence',evidence,'confirmed',true)$$;
create function pg_temp.to_fee_state(n integer,invoice integer) returns text language sql as $$
 select state from private.claim_fee_invoices where id=pg_temp.to_id('fee-op',invoice) and claim_id=pg_temp.to_id('claim',n)$$;
create function pg_temp.to_stock(n integer) returns integer language sql as $$select stock_qty from public.goods where id='brto-good-'||n$$;
grant execute on function pg_temp.to_id(text,integer),pg_temp.to_assert(boolean,text),pg_temp.to_error(text,text),pg_temp.to_auth(integer),
 pg_temp.to_refund(integer,integer,text,text,text,boolean,integer,timestamptz),pg_temp.to_fee(integer,integer,text,integer,jsonb,bigint,integer),
 pg_temp.to_issue(integer,text) to authenticated;

-- C. 실행 권한과 운영자 계약 ---------------------------------------------------------------------------------------------
select pg_temp.to_assert(has_function_privilege('authenticated','public.admin_record_bank_transfer_refund(uuid,uuid,uuid,text,integer,integer,timestamptz,text,text,boolean,uuid,uuid)','execute')
 and not has_function_privilege('anon','public.admin_record_bank_transfer_refund(uuid,uuid,uuid,text,integer,integer,timestamptz,text,text,boolean,uuid,uuid)','execute')
 and not has_function_privilege('service_role','public.admin_record_bank_transfer_refund(uuid,uuid,uuid,text,integer,integer,timestamptz,text,text,boolean,uuid,uuid)','execute')
 and not has_function_privilege('authenticated','private.change_claim_fee(uuid,uuid,text,jsonb,bigint,integer,uuid,uuid,uuid,boolean)','execute')
 and not has_function_privilege('anon','private.change_claim_fee(uuid,uuid,text,jsonb,bigint,integer,uuid,uuid,uuid,boolean)','execute')
 and not has_function_privilege('service_role','private.change_claim_fee(uuid,uuid,text,jsonb,bigint,integer,uuid,uuid,uuid,boolean)','execute')
 and has_function_privilege('authenticated','public.admin_change_claim_fee(uuid,uuid,text,jsonb,bigint,integer,uuid,uuid,uuid)','execute'),'execute privileges unchanged');
select pg_temp.to_assert(exists(select 1 from private.operator_rpc_contracts c join pg_proc p on p.oid=to_regprocedure(c.signature)
  where c.signature='public.admin_record_bank_transfer_refund(uuid,uuid,uuid,text,integer,integer,timestamp with time zone,text,text,boolean,uuid,uuid)'
   and c.capability='sales.manage' and c.guard_kind='write' and c.legacy_admin_only and c.body_md5=md5(p.prosrc))
 and exists(select 1 from private.operator_rpc_contracts c join pg_proc p on p.oid=to_regprocedure(c.signature)
  where c.signature='public.admin_change_claim_fee(uuid,uuid,text,jsonb,bigint,integer,uuid,uuid,uuid)'
   and c.capability='sales.manage' and c.guard_kind='write' and not c.legacy_admin_only and c.body_md5=md5(p.prosrc))
 and exists(select 1 from private.operator_internal_contracts where signature='private.change_claim_fee(uuid,uuid,text,jsonb,bigint,integer,uuid,uuid,uuid,boolean)')
 and exists(select 1 from private.operator_internal_contracts
  where signature='public.admin_record_bank_transfer_refund(uuid,uuid,uuid,text,integer,integer,timestamp with time zone,text,text,boolean,uuid,uuid)'),'operator contracts registered with current bodies');

-- A. 무통장 환불 ---------------------------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.to_auth();
-- A-4(먼저): 글이 넘치거나 모양이 틀리면 어느 단계든 거절한다. 송금 증빙이 없는 송금 완료도 거절한다.
select pg_temp.to_error($q$select pg_temp.to_refund(1,901,'confirm_cancellation',repeat('가',301),'')$q$,'invalid_bank_refund_operation');
select pg_temp.to_error($q$select pg_temp.to_refund(1,902,'confirm_cancellation','',repeat('나',301))$q$,'invalid_bank_refund_operation');
select pg_temp.to_error($q$select pg_temp.to_refund(1,903,'confirm_cancellation','',' 앞 공백')$q$,'invalid_bank_refund_operation');
select pg_temp.to_error($q$select pg_temp.to_refund(1,904,'confirm_cancellation','뒤 공백 ','')$q$,'invalid_bank_refund_operation');
select pg_temp.to_error($q$select pg_temp.to_refund(1,905,'file_transfer','',E'줄\n바꿈')$q$,'invalid_bank_refund_operation');
select pg_temp.to_error($q$select pg_temp.to_refund(1,906,'complete_transfer','','')$q$,'invalid_bank_refund_operation');
select pg_temp.to_error($q$select pg_temp.to_refund(1,907,'complete_transfer',null,'TEST 메모만 있음')$q$,'invalid_bank_refund_operation');
select pg_temp.to_error($q$select pg_temp.to_refund(1,908,'complete_transfer','가','')$q$,'invalid_bank_refund_operation');
select pg_temp.to_error($q$select pg_temp.to_refund(1,909,'complete_transfer',repeat('가',301),'')$q$,'invalid_bank_refund_operation');

reset role;
select pg_temp.to_assert(not exists(select 1 from private.bank_transfer_refund_operations where order_id=pg_temp.to_id('order',1))
 and not exists(select 1 from private.bank_transfer_claim_refunds where order_id=pg_temp.to_id('order',1))
 and (select status='paid' from public.orders where id=pg_temp.to_id('order',1)),'rejected texts write nothing');

-- A-1·A-3. 주문 1: 근거·메모 없이 취소 확정. 같은 내용을 다시 보내면 처음 영수증, 내용이 다르면 충돌.
create temp table to_receipt(step text primary key,value jsonb);
grant all on to_receipt to authenticated;
select claim_revision as rev1 from public.order_cancellation_requests where id=pg_temp.to_id('claim',1) \gset
select clock_timestamp() as at1 \gset
set local role authenticated;
select pg_temp.to_auth();
insert into to_receipt select 'confirm-1',pg_temp.to_refund(1,1,'confirm_cancellation','','',true,:rev1,:'at1');
select pg_temp.to_assert((select value->>'state'='recorded' and value->>'kind'='confirm_cancellation' and (value->>'resultRevision')::integer>(value->>'revision')::integer
  from to_receipt where step='confirm-1'),'confirmation recorded without evidence or memo');
select pg_temp.to_assert(pg_temp.to_refund(1,1,'confirm_cancellation','','',true,:rev1,:'at1')=(select value from to_receipt where step='confirm-1'),'same empty request returns the first receipt');
select pg_temp.to_assert(pg_temp.to_refund(1,1,'confirm_cancellation',null,null,true,:rev1,:'at1')=(select value from to_receipt where step='confirm-1'),'null texts replay as empty strings');
select pg_temp.to_error(format($q$select pg_temp.to_refund(1,1,'confirm_cancellation','','TEST 뒤늦게 적은 메모',true,%s,%L)$q$,:rev1,:'at1'),'bank_refund_request_conflict');
select pg_temp.to_error(format($q$select pg_temp.to_refund(1,1,'confirm_cancellation','TEST 뒤늦게 적은 근거','',true,%s,%L)$q$,:rev1,:'at1'),'bank_refund_request_conflict');
reset role;
select pg_temp.to_assert((select status='canceled' from public.orders where id=pg_temp.to_id('order',1))
 and (select status='paid' from public.payments where id=pg_temp.to_id('payment',1))
 and (select status='awaiting_transfer' and amount=10000 and completed_at is null from public.refunds where payment_id=pg_temp.to_id('payment',1))
 and pg_temp.to_stock(1)=100
 and (select state='awaiting_transfer' and amount=10000 and confirmation_evidence='' and confirmation_note='' and transfer_evidence is null and transfer_note is null
   from private.bank_transfer_claim_refunds where claim_id=pg_temp.to_id('claim',1))
 and (select count(*)=1 and bool_and(state='recorded' and evidence='' and note='') from private.bank_transfer_refund_operations where claim_id=pg_temp.to_id('claim',1)),
 'empty confirmation cancels the order, restores stock once and stores empty strings');

-- 환불 접수도 근거·메모 없이. 환불 기록의 메모는 비어 있다(null) — 안쪽 함수가 ''를 거절하므로 null로 넘어간다.
set local role authenticated;
select pg_temp.to_auth();
select pg_temp.to_refund(1,2,'file_transfer','','');
reset role;
select pg_temp.to_assert((select filed_at is not null and method='bank_transfer' and status='awaiting_transfer' and settlement_note is null from public.refunds where payment_id=pg_temp.to_id('payment',1))
 and exists(select 1 from public.notifications where source_id=pg_temp.to_id('claim',1)::text and title='환불 접수가 완료됐어요' and body='등록하신 환불계좌로 송금을 접수했습니다.')
 and (select evidence='' and note='' from private.bank_transfer_refund_operations where id=pg_temp.to_id('operation',2)),'filing recorded without evidence or memo and notifies the buyer');

-- A-4. 송금 완료는 송금 증빙 없이는 여전히 안 된다(앞 단계를 다 마친 지금도). 증빙만 적으면 메모 없이 끝난다.
set local role authenticated;
select pg_temp.to_auth();
select pg_temp.to_error($q$select pg_temp.to_refund(1,3,'complete_transfer','','')$q$,'invalid_bank_refund_operation');
select pg_temp.to_error($q$select pg_temp.to_refund(1,3,'complete_transfer',null,null)$q$,'invalid_bank_refund_operation');
select pg_temp.to_error($q$select pg_temp.to_refund(1,3,'complete_transfer','가','TEST 메모')$q$,'invalid_bank_refund_operation');
reset role;
select pg_temp.to_assert((select status='awaiting_transfer' from public.refunds where payment_id=pg_temp.to_id('payment',1))
 and not exists(select 1 from private.bank_transfer_refund_operations where id=pg_temp.to_id('operation',3)),'transfer completion still needs transfer evidence');
set local role authenticated;
select pg_temp.to_auth();
select pg_temp.to_refund(1,3,'complete_transfer','TEST 11/26 14:05 이체 완료 화면 확인','');
reset role;
select pg_temp.to_assert((select status='canceled' from public.orders where id=pg_temp.to_id('order',1))
 and (select status='refunded' and amount=10000 from public.payments where id=pg_temp.to_id('payment',1))
 and (select status='done' and completed_at is not null and amount=10000 and settlement_note is null from public.refunds where payment_id=pg_temp.to_id('payment',1))
 and (select stage='completed' from public.order_cancellation_requests where id=pg_temp.to_id('claim',1))
 and pg_temp.to_stock(1)=100
 and (select state='completed' and transfer_evidence='TEST 11/26 14:05 이체 완료 화면 확인' and transfer_note='' and confirmation_evidence='' and confirmation_note=''
   from private.bank_transfer_claim_refunds where claim_id=pg_temp.to_id('claim',1))
 and (select count(*)=3 from private.bank_transfer_refund_operations where claim_id=pg_temp.to_id('claim',1))
 and exists(select 1 from public.notifications where source_id=pg_temp.to_id('claim',1)::text and title='환불이 완료됐어요'),
 'empty texts reach the completed refund with transfer evidence only');
-- 법정 증빙 문서는 값을 그대로 싣는다: 비운 글은 null이 아니라 빈 문자열이다.
select pg_temp.to_assert((select proof->>'confirmationEvidence'='' and proof->>'confirmationNote'='' and proof->>'transferNote'=''
   and jsonb_typeof(proof->'transferNote')='string' and proof->>'transferEvidence'='TEST 11/26 14:05 이체 완료 화면 확인' and proof->>'state'='completed'
  from (select private.bank_transfer_refund_legal_proof(pg_temp.to_id('payment',1)) proof) s),'legal proof keeps empty strings');
-- 감사 기록은 전과 같은 모양이다(작업마다 한 줄, 글은 싣지 않는다).
select pg_temp.to_assert((select count(*)=3 and bool_and(diff ?& array['claimId','kind','amount','occurredAt','revision','resultRevision']) and bool_and(diff::text!~'이체 완료 화면')
  from public.audit_log where id in(pg_temp.to_id('operation',1),pg_temp.to_id('operation',2),pg_temp.to_id('operation',3))
   and action like 'admin.order.bank_refund_%' and target='order:'||pg_temp.to_id('order',1)),'audit rows unchanged in shape');

-- A-2. 주문 3: 접수 때 적은 환불 메모는 완료 때 비워도 그대로 남는다. p_confirmed는 false·null이어도 받는다(검사하지 않는다).
set local role authenticated;
select pg_temp.to_auth();
select pg_temp.to_refund(3,31,'confirm_cancellation','','',false);
select pg_temp.to_refund(3,32,'file_transfer','','TEST 11/27 오전 송금 예정',null);
reset role;
select pg_temp.to_assert((select settlement_note='TEST 11/27 오전 송금 예정' from public.refunds where payment_id=pg_temp.to_id('payment',3)),'filing memo is saved to the refund record');
set local role authenticated;
select pg_temp.to_auth();
select pg_temp.to_refund(3,33,'complete_transfer','TEST 이체 확인증 0456','',null);
reset role;
select pg_temp.to_assert((select status='done' and settlement_note='TEST 11/27 오전 송금 예정' from public.refunds where payment_id=pg_temp.to_id('payment',3))
 and (select transfer_note='' and state='completed' from private.bank_transfer_claim_refunds where claim_id=pg_temp.to_id('claim',3))
 and (select status='refunded' from public.payments where id=pg_temp.to_id('payment',3))
 and (select stage='completed' from public.order_cancellation_requests where id=pg_temp.to_id('claim',3)),'empty completion memo keeps the filing memo');

-- A-5. 주문 2: 근거·메모·확인 값을 모두 채워 보내는 옛 호출은 그대로 된다. 완료 때 적은 메모가 접수 메모를 대신한다(전과 같다).
set local role authenticated;
select pg_temp.to_auth();
select pg_temp.to_refund(2,21,'confirm_cancellation','TEST 11/26 고객 전화 확인','TEST 특이사항 없음');
select pg_temp.to_refund(2,22,'file_transfer','TEST 등록된 환불계좌와 금액 확인','TEST 접수 메모');
select pg_temp.to_refund(2,23,'complete_transfer','TEST 기업뱅킹 이체 완료 화면 확인','TEST 완료 메모');
reset role;
select pg_temp.to_assert((select status='done' and settlement_note='TEST 완료 메모' from public.refunds where payment_id=pg_temp.to_id('payment',2))
 and (select state='completed' and confirmation_evidence='TEST 11/26 고객 전화 확인' and confirmation_note='TEST 특이사항 없음'
     and transfer_evidence='TEST 기업뱅킹 이체 완료 화면 확인' and transfer_note='TEST 완료 메모' from private.bank_transfer_claim_refunds where claim_id=pg_temp.to_id('claim',2))
 and (select status='refunded' from public.payments where id=pg_temp.to_id('payment',2))
 and (select stage='completed' from public.order_cancellation_requests where id=pg_temp.to_id('claim',2)) and pg_temp.to_stock(2)=100,'old calls with evidence and memo still complete');
-- 재전송 지문은 전과 같은 식이다: 받은 값 12개의 배열(비운 글은 '') → sha256. 글을 채운 호출(주문 2)과 비운 호출(주문 1) 모두.
select pg_temp.to_assert((select count(*)=6 and bool_and(request_hash=encode(extensions.digest(jsonb_build_array(order_id,claim_id,id,kind,expected_revision,10000,
    occurred_at,evidence,note,true,actor_id,session_id)::text,'sha256'),'hex'))
  from private.bank_transfer_refund_operations where claim_id in(pg_temp.to_id('claim',1),pg_temp.to_id('claim',2))),'request fingerprint formula unchanged');

-- 주문 4: 글자 수 경계. 300자는 받고, 한 글자 근거·메모도 받는다(하한이 없어졌다). 송금 증빙은 2자부터.
set local role authenticated;
select pg_temp.to_auth();
select pg_temp.to_refund(4,41,'confirm_cancellation',repeat('가',300),repeat('나',300));
select pg_temp.to_refund(4,42,'file_transfer','가','나');
select pg_temp.to_refund(4,43,'complete_transfer','가나','');
reset role;
select pg_temp.to_assert((select char_length(confirmation_evidence)=300 and char_length(confirmation_note)=300 and transfer_evidence='가나' and transfer_note='' and state='completed'
   from private.bank_transfer_claim_refunds where claim_id=pg_temp.to_id('claim',4))
 and (select settlement_note='나' and status='done' from public.refunds where payment_id=pg_temp.to_id('payment',4)),'length bounds: 300 accepted, lower bound only on transfer evidence');

-- A-6. 주문 5: 앞선 부분 취소가 결제액을 모두 돌려줘 송금할 돈이 없다. 취소 확정 하나로 닫히고, 근거·메모 없이 된다.
select pg_temp.to_assert(private.bank_transfer_zero_refund_payment(pg_temp.to_id('order',5))=pg_temp.to_id('payment',5)
 and private.bank_transfer_zero_refund_payment(pg_temp.to_id('order',1)) is null,'zero remaining fixture');
set local role authenticated;
select pg_temp.to_auth();
select pg_temp.to_refund(5,51,'confirm_cancellation','','');
reset role;
select pg_temp.to_assert((select status='canceled' from public.orders where id=pg_temp.to_id('order',5))
 and (select status='refunded' from public.payments where id=pg_temp.to_id('payment',5))
 and (select amount=0 and status='done' and method='bank_transfer' and settlement_note is null from public.refunds where payment_id=pg_temp.to_id('payment',5))
 and (select stage='completed' from public.order_cancellation_requests where id=pg_temp.to_id('claim',5))
 and (select amount=0 and state='completed' and confirmation_evidence='' and confirmation_note='' and transfer_operation_id is null and transfer_evidence is null and transfer_note is null
   from private.bank_transfer_claim_refunds where claim_id=pg_temp.to_id('claim',5)),'zero remaining cancellation closes without evidence or memo');

-- B. 배송비 청구 ---------------------------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.to_auth();
-- B-2. 청구의 '고객과 합의한 내용'은 여전히 2자 이상이어야 한다.
select pg_temp.to_error($q$select pg_temp.to_fee(11,110,'issue',null,pg_temp.to_issue(11,''))$q$,'22023');
select pg_temp.to_error($q$select pg_temp.to_fee(11,110,'issue',null,pg_temp.to_issue(11,'가'))$q$,'22023');
select pg_temp.to_error($q$select pg_temp.to_fee(11,110,'issue',null,pg_temp.to_issue(11,'   '))$q$,'22023');
-- B-4. 운영자 종류는 confirmed 값을 보지 않는다(false로 보내도 청구된다). 키는 있어야 한다.
insert into to_receipt select 'issue-11',pg_temp.to_fee(11,111,'issue',null,pg_temp.to_issue(11)||'{"confirmed":false}');
select pg_temp.to_assert((select value#>>'{invoices,0,state}'='unpaid' and value#>>'{invoices,0,amount}'='6000'
   and value#>>'{invoices,0,agreementEvidence}'='TEST 11/26 전화로 왕복 배송비 입금에 동의' from to_receipt where step='issue-11'),'issue ignores the confirmed value and keeps the agreement');
select pg_temp.to_error($q$select pg_temp.to_fee(11,112,'waive',111,pg_temp.to_issue(11)-'confirmed')$q$,'22023');
-- B-3. 면제·취소의 사유는 비울 수 있지만 모양은 그대로 본다: 키 둘이 정확히 있어야 하고, evidence는 문자열, 1000자 이하, 제어 문자 없음.
select pg_temp.to_error($q$select pg_temp.to_fee(11,112,'waive',111,'{"evidence":""}')$q$,'22023');
select pg_temp.to_error($q$select pg_temp.to_fee(11,112,'waive',111,'{"confirmed":true}')$q$,'22023');
select pg_temp.to_error($q$select pg_temp.to_fee(11,112,'waive',111,'{"evidence":null,"confirmed":true}')$q$,'22023');
select pg_temp.to_error($q$select pg_temp.to_fee(11,112,'waive',111,'{"evidence":"","confirmed":true,"extra":1}')$q$,'22023');
select pg_temp.to_error($q$select pg_temp.to_fee(11,112,'waive',111,jsonb_build_object('evidence',repeat('가',1001),'confirmed',true))$q$,'22023');
select pg_temp.to_error($q$select pg_temp.to_fee(11,112,'cancel',111,jsonb_build_object('evidence',E'줄\n바꿈','confirmed',true))$q$,'22023');
-- B-1·B-5. 사유 없이 면제. 같은 작업 번호로 같은 내용은 처음 결과, 다른 내용은 충돌.
select (d->>'revision')::bigint as fee_rev11,(d->>'claimRevision')::integer as fee_claim_rev11
 from (select public.admin_get_claim_fees(pg_temp.to_id('claim',11),pg_temp.to_id('user',1),pg_temp.to_id('session',1)) d) s \gset
insert into to_receipt select 'waive-11',pg_temp.to_fee(11,112,'waive',111,'{"evidence":"","confirmed":true}',:fee_rev11,:fee_claim_rev11);
select pg_temp.to_assert((select value#>>'{invoices,0,state}'='waived'
   and exists(select 1 from jsonb_array_elements(value->'history') h where h->>'id'=pg_temp.to_id('fee-op',112)::text and h->>'kind'='waive' and h->>'evidence'='' and jsonb_typeof(h->'evidence')='string')
  from to_receipt where step='waive-11'),'waive without a reason shows an empty history text');
select pg_temp.to_assert(pg_temp.to_fee(11,112,'waive',111,'{"evidence":"","confirmed":true}',:fee_rev11,:fee_claim_rev11)=(select value from to_receipt where step='waive-11'),'same waive request returns the first result');
select pg_temp.to_error(format($q$select pg_temp.to_fee(11,112,'waive',111,'{"evidence":"TEST 뒤늦게 적은 사유","confirmed":true}',%s,%s)$q$,:fee_rev11,:fee_claim_rev11),'claim_fee_conflict');
reset role;
-- 처리 이력 줄의 values는 키 집합이 그대로다(evidence 키가 있고 값이 '').
select pg_temp.to_assert((select request->'values'='{"evidence":"","confirmed":true}'::jsonb and kind='waive' from private.claim_fee_events where id=pg_temp.to_id('fee-op',112))
 and (select count(*)=2 from private.claim_fee_events where claim_id=pg_temp.to_id('claim',11))
 and pg_temp.to_fee_state(11,111)='waived','waive event keeps the evidence key with an empty value');
-- B-2. 면제한 청구에 늦게 들어온 돈: 입금 확인과 반환의 근거는 여전히 필수다.
set local role authenticated;
select pg_temp.to_auth();
select pg_temp.to_error($q$select pg_temp.to_fee(11,113,'confirm_payment',111,jsonb_build_object('amount',6000,'occurredAt',clock_timestamp(),'evidence','','confirmed',true))$q$,'22023');
select pg_temp.to_error($q$select pg_temp.to_fee(11,113,'confirm_payment',111,jsonb_build_object('amount',6000,'occurredAt',clock_timestamp(),'evidence','가','confirmed',true))$q$,'22023');
select pg_temp.to_fee(11,113,'confirm_payment',111,jsonb_build_object('amount',6000,'occurredAt',clock_timestamp(),'evidence','TEST 11/26 14:02 통장 입금 확인 0123','confirmed',true));
select pg_temp.to_error($q$select pg_temp.to_fee(11,114,'refund',111,jsonb_build_object('amount',6000,'occurredAt',clock_timestamp(),'evidence','','confirmed',true))$q$,'22023');
select pg_temp.to_error($q$select pg_temp.to_fee(11,114,'refund',111,jsonb_build_object('amount',6000,'occurredAt',clock_timestamp(),'evidence','가','confirmed',true))$q$,'22023');
reset role;
select pg_temp.to_assert(pg_temp.to_fee_state(11,111)='refund_due','money evidence still required: nothing recorded without it');
set local role authenticated;
select pg_temp.to_auth();
select pg_temp.to_fee(11,114,'refund',111,jsonb_build_object('amount',6000,'occurredAt',clock_timestamp(),'evidence','TEST 11/27 10:15 이체 확인증 0456','confirmed',true));
-- 주문 12: 사유 없이 취소(입금 전) → 청구 취소. 주문 13: 입금 확인 뒤 사유 없이 취소 → 반환 대기(돌려줄 돈은 따로 기록한다).
select pg_temp.to_fee(12,121,'issue',null,pg_temp.to_issue(12));
select pg_temp.to_fee(12,122,'cancel',121,'{"evidence":"","confirmed":true}');
select pg_temp.to_fee(13,131,'issue',null,pg_temp.to_issue(13));
select pg_temp.to_fee(13,132,'confirm_payment',131,jsonb_build_object('amount',6000,'occurredAt',clock_timestamp(),'evidence','TEST 통장 입금 확인 0789','confirmed',true));
select pg_temp.to_fee(13,133,'cancel',131,'{"evidence":"","confirmed":null}');
-- 주문 14: 사유를 적어 보내는 옛 호출은 그대로 되고 처리 이력에 보인다. 주문 15: 1000자 사유도 받는다.
select pg_temp.to_fee(14,141,'issue',null,pg_temp.to_issue(14));
insert into to_receipt select 'waive-14',pg_temp.to_fee(14,142,'waive',141,'{"evidence":"TEST 고객과 다시 합의해 받지 않기로 함","confirmed":true}');
select pg_temp.to_fee(15,151,'issue',null,pg_temp.to_issue(15));
select pg_temp.to_fee(15,152,'cancel',151,jsonb_build_object('evidence',repeat('가',1000),'confirmed',true));
reset role;
select pg_temp.to_assert(pg_temp.to_fee_state(11,111)='refunded' and pg_temp.to_fee_state(12,121)='voided' and pg_temp.to_fee_state(13,131)='refund_due'
 and pg_temp.to_fee_state(14,141)='waived' and pg_temp.to_fee_state(15,151)='voided'
 and (select received_at is not null and refunded_at is null from private.claim_fee_invoices where id=pg_temp.to_id('fee-op',131))
 and (select exists(select 1 from jsonb_array_elements(value->'history') h where h->>'id'=pg_temp.to_id('fee-op',142)::text and h->>'evidence'='TEST 고객과 다시 합의해 받지 않기로 함')
   from to_receipt where step='waive-14'),'waive and cancel reach the same states with or without a reason');

-- B-4. 고객의 입금 알림은 confirmed=true여야 한다(공개 함수가 늘 true를 넣는다). 안쪽 함수를 직접 불러 검사가 남아 있는지 본다.
set local role authenticated;
select pg_temp.to_auth();
select pg_temp.to_fee(16,161,'issue',null,pg_temp.to_issue(16));
reset role;
select pg_temp.to_auth(2);
select pg_temp.to_error(format($q$select private.change_claim_fee(%L,%L,'report_payment','{"confirmed":false}',1,0,%L,%L,%L,false)$q$,
 pg_temp.to_id('claim',16),pg_temp.to_id('fee-op',161),pg_temp.to_id('fee-op',162),pg_temp.to_id('user',2),pg_temp.to_id('session',2)),'22023');
select pg_temp.to_error(format($q$select private.change_claim_fee(%L,%L,'report_payment','{"confirmed":null}',1,0,%L,%L,%L,false)$q$,
 pg_temp.to_id('claim',16),pg_temp.to_id('fee-op',161),pg_temp.to_id('fee-op',162),pg_temp.to_id('user',2),pg_temp.to_id('session',2)),'22023');
select pg_temp.to_assert(pg_temp.to_fee_state(16,161)='unpaid','customer report still needs confirmed=true');
set local role authenticated;
select (d->>'revision')::bigint as fee_rev16,(d->>'claimRevision')::integer as fee_claim_rev16
 from (select public.get_my_claim_fees(pg_temp.to_id('claim',16),pg_temp.to_id('user',2),pg_temp.to_id('session',2)) d) s \gset
select public.report_my_claim_fee_payment(pg_temp.to_id('claim',16),pg_temp.to_id('fee-op',161),:fee_rev16,:fee_claim_rev16,pg_temp.to_id('fee-op',163),pg_temp.to_id('user',2),pg_temp.to_id('session',2));
-- 고객에게는 운영자의 글이 전처럼 보이지 않는다(빈 문자열).
select pg_temp.to_assert((select d#>>'{invoices,0,state}'='reported' and d#>>'{invoices,0,agreementEvidence}'='' and d->'policy'='null'::jsonb
   and not exists(select 1 from jsonb_array_elements(d->'history') h where h->>'evidence'<>'')
  from (select public.get_my_claim_fees(pg_temp.to_id('claim',16),pg_temp.to_id('user',2),pg_temp.to_id('session',2)) d) s)
 and (select not exists(select 1 from jsonb_array_elements(d->'history') h where h->>'evidence'<>'') and d#>>'{invoices,0,agreementEvidence}'=''
  from (select public.get_my_claim_fees(pg_temp.to_id('claim',14),pg_temp.to_id('user',2),pg_temp.to_id('session',2)) d) s),'customer view unchanged');
reset role;
-- 배송비 청구는 주문의 돈·배송 상태를 건드리지 않는다. 감사 기록의 모양도 그대로다(글을 싣지 않는다).
select pg_temp.to_assert(not exists(select 1 from public.refunds where cancellation_request_id in(select pg_temp.to_id('claim',n) from generate_series(11,16)n))
 and (select bool_and(total=5000 and shipping_fee=0 and status='delivered') from public.orders where id in(select pg_temp.to_id('order',n) from generate_series(11,16)n))
 and (select count(*)=2 and bool_and(diff ?& array['operationId','invoiceId','amount','revision'] and not diff ? 'evidence')
  from public.audit_log where action in('admin.order.claim_fee_waive','admin.order.claim_fee_cancel')
   and diff->>'operationId' in(pg_temp.to_id('fee-op',112)::text,pg_temp.to_id('fee-op',122)::text)),'no order money or fulfilment change, audit shape unchanged');
rollback;
