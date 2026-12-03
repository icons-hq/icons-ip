\set ON_ERROR_STOP on
begin;
create function pg_temp.kid(k int,n int) returns uuid language sql immutable as $$
 select ('ca110000-'||lpad(k::text,4,'0')||'-4000-8000-'||lpad(n::text,12,'0'))::uuid;
$$;
create function pg_temp.verify(ok boolean,label text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception '알림톡 검증 실패: %',label; end if; end $$;
create function pg_temp.take_jobs() returns jsonb language sql volatile as $$
 select public.service_claim_kakao_order_updates(array['claim_received','refund_completed','claim_closed_zero','dispatch_delayed','dispatch_rescheduled','out_for_delivery','shipment_delivered'],50)->'jobs';
$$;
select pg_temp.verify(not has_function_privilege('anon','public.service_claim_kakao_order_updates(text[],int)','execute')
  and not has_function_privilege('authenticated','public.service_claim_kakao_order_updates(text[],int)','execute')
  and has_function_privilege('service_role','public.service_claim_kakao_order_updates(text[],int)','execute')
  and not has_function_privilege('service_role','private.enqueue_kakao_order_update(text,text,uuid,uuid,uuid)','execute'),'서비스 경계');
select pg_temp.verify((select count(*)=2 and bool_and(c.body_md5=md5(p.prosrc))
  from private.operator_rpc_contracts c join pg_proc p on p.oid=to_regprocedure(c.signature)
  where c.signature in ('public.admin_prepare_order_delay_notice(uuid,uuid[],text,text,date,date)','public.admin_get_order_delay_notice(uuid)')
    and c.capability='sales.manage'),'운영자 권한 계약');

insert into auth.users(id,aud,role,email,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
 select pg_temp.kid(1,n),'authenticated','authenticated','kakao-update-'||n||'@example.test',now(),'{}','{}',now(),now() from generate_series(1,3)n;
update public.profiles set role='staff' where id=pg_temp.kid(1,1);
insert into private.operator_memberships(profile_id,manager_role) values(pg_temp.kid(1,1),'primary');
insert into private.member_phone_numbers(user_id,phone_e164,verified_at) values(pg_temp.kid(1,2),'+821000000002',now());
insert into public.ips(id,title,vertical_key) values('kakao-update-ip','합성 시험','character');
insert into public.goods(id,ip_id,name,price,stock,stock_qty) values('kakao-update-good','kakao-update-ip','합성 상품',1000,'ok',50);
insert into public.fulfillment_origins(id,code,name,default_carrier,base_fee,free_threshold,export_template,is_active)
 select pg_temp.kid(7,n),'kakao-update-'||n,'합성 출고지'||n,'hanjin',0,0,'standard',true from generate_series(1,2)n;
insert into public.orders(id,user_id,status,total,shipping_fee,address,confirmed_at)
 select pg_temp.kid(2,n),pg_temp.kid(1,case when n=8 then 3 else 2 end),
   case when n=3 then 'pending' else 'confirmed' end::public.order_status,2000,0,'{}',
   case when n<>3 then now()-interval '6 days' end from generate_series(1,9)n;
insert into public.order_items(id,order_id,good_id,variant_id,qty,unit_price,good_name_snapshot,good_ip_id_snapshot)
 select pg_temp.kid(3,n*10+m),pg_temp.kid(2,n),'kakao-update-good',v.id,1,1000,'합성 상품 '||m,'kakao-update-ip'
 from generate_series(1,9)n cross join generate_series(1,2)m cross join (select id from public.goods_variants where good_id='kakao-update-good' and is_default) v;
insert into public.order_shipments(id,order_id,origin_id,origin_name_snapshot,shipping_fee,shipping_fee_snapshot,status)
 select pg_temp.kid(4,n*10+m),pg_temp.kid(2,n),pg_temp.kid(7,m),'합성 출고지'||m,0,'{}','ready'
 from generate_series(1,9)n cross join generate_series(1,2)m;
insert into public.order_shipment_items(order_id,shipment_id,order_item_id,qty)
 select pg_temp.kid(2,n),pg_temp.kid(4,n*10+m),pg_temp.kid(3,n*10+m),1 from generate_series(1,9)n cross join generate_series(1,2)m;

-- 활성화 전 접수는 과거 주문을 찾아 다시 만들지 않는다.
savepoint prospective_only;
select pg_temp.verify(not has_function_privilege('authenticated','public.service_claim_new_kakao_order_notice(text,uuid,uuid)','execute')
  and not has_table_privilege('service_role','private.kakao_order_notice_activation','insert'),'운영 발송 시작 시각 권한');
select pg_temp.verify(public.service_claim_new_kakao_order_notice('order_confirmation',pg_temp.kid(2,1),null)->>'reason'='before_order_notice_activation','활성화 전 접수 발송 보류');
insert into private.kakao_order_notice_activation(started_at) values(now()-interval '1 hour');
insert into public.orders(id,user_id,status,total,shipping_fee,address,created_at) values
 (pg_temp.kid(2,20),pg_temp.kid(1,2),'paid',1000,0,'{}',now()-interval '2 days'),
 (pg_temp.kid(2,21),pg_temp.kid(1,2),'pending',1000,0,'{}',now()-interval '2 days');
select pg_temp.verify(public.service_claim_new_kakao_order_notice('order_confirmation',pg_temp.kid(2,20),null)->>'reason'='before_order_notice_activation','기존 결제 재처리 보류');
update public.orders set status='paid' where id=pg_temp.kid(2,21);
select pg_temp.verify((public.service_claim_new_kakao_order_notice('order_confirmation',pg_temp.kid(2,21),null)->>'ok')::boolean,'이전 주문의 신규 입금 확인');
update public.order_shipments set status='shipping',shipped_at=now()-interval '2 hours' where id=pg_temp.kid(4,11);
update public.order_shipments set status='shipping',shipped_at=now() where id=pg_temp.kid(4,12);
select pg_temp.verify(public.service_claim_new_kakao_order_notice('order_shipped',pg_temp.kid(2,1),pg_temp.kid(4,11))->>'reason'='before_order_notice_activation','과거 출고 재처리 보류');
select pg_temp.verify((public.service_claim_new_kakao_order_notice('order_shipped',pg_temp.kid(2,1),pg_temp.kid(4,12))->>'ok')::boolean,'기존 주문이라도 새 배송 건은 출고 안내');
rollback to prospective_only;

insert into public.order_cancellation_requests(id,order_id,requested_by,reason) values(pg_temp.kid(5,1),pg_temp.kid(2,1),pg_temp.kid(1,2),'합성 취소');
set local role service_role;
select pg_temp.verify(jsonb_array_length(pg_temp.take_jobs())=0,'활성화 전 소급 없음');
reset role;

insert into public.order_cancellation_requests(id,order_id,requested_by,reason) values(pg_temp.kid(5,2),pg_temp.kid(2,2),pg_temp.kid(1,2),'합성 취소');
insert into public.order_claim_items(claim_id,order_id,order_item_id,shipment_id,qty)
 values(pg_temp.kid(5,2),pg_temp.kid(2,2),pg_temp.kid(3,22),pg_temp.kid(4,22),1);
select pg_temp.take_jobs() as receipt \gset
select pg_temp.verify(jsonb_array_length(:'receipt')=1 and (:'receipt'::jsonb->0) @> '{"template":"claim_received","itemNames":["합성 상품 2"],"recipientNo":"01000000002","fields":{"신청유형":"취소"}}','실제 선택한 품목과 인증 번호');
select pg_temp.verify(pg_temp.take_jobs()='[]','중복 작업자가 동일 안내 점유 불가');
select public.service_complete_kakao_alimtalk_delivery((:'receipt'::jsonb->0->>'deliveryId')::uuid,(:'receipt'::jsonb->0->>'claimToken')::uuid,'sent','synthetic',null);

insert into public.payments(id,user_id,purpose,ref_id,provider,amount,status,payment_key,idempotency_key)
 values(pg_temp.kid(6,2),pg_temp.kid(1,2),'order',pg_temp.kid(2,2),'toss',1000,'paid','synthetic-card-2','synthetic-kakao-p2');
insert into public.refunds(id,payment_id,amount,status,cancellation_request_id,method,filed_at)
 values(pg_temp.kid(8,2),pg_temp.kid(6,2),1000,'requested',pg_temp.kid(5,2),'pg_cancel',now());
update public.order_cancellation_requests set stage='completed',completed_at=now() where id=pg_temp.kid(5,2);
select pg_temp.verify(pg_temp.take_jobs()='[]','환불 접수만으로 환불 완료 발송 금지');
update public.refunds set status='done',completed_at=now() where id=pg_temp.kid(8,2);
select pg_temp.take_jobs() as settled \gset
select pg_temp.verify(jsonb_array_length(:'settled')=1 and (:'settled'::jsonb->0) @> '{"template":"refund_completed","itemNames":["합성 상품 2"],"fields":{"환불금액":"1,000","처리내역":"결제사 취소 확인"}}','결제 취소 증거 금액');
select public.service_complete_kakao_alimtalk_delivery((:'settled'::jsonb->0->>'deliveryId')::uuid,(:'settled'::jsonb->0->>'claimToken')::uuid,'unknown',null,'provider_timeout');
update public.refunds set completed_at=completed_at where id=pg_temp.kid(8,2);
select pg_temp.verify(pg_temp.take_jobs()='[]','응답 불명 및 중복 변경 재발송 금지');

insert into public.order_cancellation_requests(id,order_id,requested_by,reason) values(pg_temp.kid(5,3),pg_temp.kid(2,3),pg_temp.kid(1,2),'합성 미입금');
update public.orders set status='canceled',confirmed_at=null where id=pg_temp.kid(2,3);
update public.order_cancellation_requests set stage='completed',completed_at=now() where id=pg_temp.kid(5,3);
select pg_temp.take_jobs() as unpaid \gset
select pg_temp.verify(jsonb_array_length(:'unpaid')=1 and (:'unpaid'::jsonb->0->>'template')='claim_closed_zero','미입금 종결은 0원 양식만');
update public.order_cancellation_requests set stage='completed',completed_at=now() where id=pg_temp.kid(5,1);
select pg_temp.verify(pg_temp.take_jobs()='[]','이미 확정된 주문에 결제 장부가 빠졌을 때 0원으로 간주하지 않음');

-- 카드 부분 반품·무통장 부분 취소. 결제한 2,000원 중 두 번째 상품에 실제 돌려준 금액만 사용한다.
insert into public.payments(id,user_id,purpose,ref_id,provider,amount,status,payment_key,idempotency_key)
 select pg_temp.kid(6,n),pg_temp.kid(1,2),'order',pg_temp.kid(2,n),
   case when n=6 then 'toss' else 'bank_transfer' end::public.payment_provider,2000,'paid','synthetic-key-'||n,'synthetic-paid-'||n
 from generate_series(6,7)n;
insert into public.order_cancellation_requests(id,order_id,requested_by,reason,claim_type)
 values(pg_temp.kid(5,6),pg_temp.kid(2,6),pg_temp.kid(1,2),'합성 부분 반품','return');
insert into public.order_claim_items(claim_id,order_id,order_item_id,shipment_id,qty)
 values(pg_temp.kid(5,6),pg_temp.kid(2,6),pg_temp.kid(3,62),pg_temp.kid(4,62),1);
insert into private.order_partial_cancellations(id,order_id,payment_id,provider,sequence,reason_code,claim_id,customer_decision,
  warehouse_stop_confirmed,payment_amount,balance_before,goods_refund_amount,shipping_refund_amount,refund_amount,state,
  operation_id,created_by,filed_at,filed_by)
 select pg_temp.kid(10,n),pg_temp.kid(2,n),pg_temp.kid(6,n),p.provider,1,case when n=6 then 'return' else 'out_of_stock' end,
  case when n=6 then pg_temp.kid(5,n) end,'합성 상품 한 개 처리',true,2000,2000,750,0,750,'processing',pg_temp.kid(11,n),pg_temp.kid(1,1),
  case when n=7 then now() end,case when n=7 then pg_temp.kid(1,1) end
 from generate_series(6,7)n join public.payments p on p.id=pg_temp.kid(6,n);
insert into private.order_partial_cancellation_items(partial_cancellation_id,order_id,order_item_id,shipment_id,qty,canceled_qty_before,
  gross_amount,volume_discount,coupon_discount,store_credit_discount,goods_refund_amount)
 select pg_temp.kid(10,n),pg_temp.kid(2,n),pg_temp.kid(3,n*10+2),pg_temp.kid(4,n*10+2),1,0,1000,0,250,0,750 from generate_series(6,7)n;
select pg_temp.take_jobs() as partial_receipts \gset
select pg_temp.verify(jsonb_array_length(:'partial_receipts')=2 and
 (select bool_and(j->>'template'='claim_received' and j->'itemNames'='["합성 상품 2"]') from jsonb_array_elements(:'partial_receipts') j),
 '부분 반품 접수 한 통과 부분 취소 접수 한 통');
update public.order_cancellation_requests set stage='completed',completed_at=now() where id=pg_temp.kid(5,6);
update private.order_partial_cancellations set state='awaiting_transfer',applied_at=now() where id=pg_temp.kid(10,7);
select pg_temp.verify(pg_temp.take_jobs()='[]','부분 반품 장부 확인 전·무통장 송금 대기에는 완료 안내 없음');
update private.order_partial_cancellations set state='completed',applied_at=now(),completed_at=now(),
  provider_confirmed_at=now(),provider_transaction_key='synthetic-partial-result' where id=pg_temp.kid(10,6);
select pg_temp.take_jobs() as partial_pg \gset
select pg_temp.verify(jsonb_array_length(:'partial_pg')=1 and (:'partial_pg'::jsonb->0) @>
 '{"template":"refund_completed","itemNames":["합성 상품 2"],"fields":{"환불금액":"750","처리내역":"결제사 취소 확인"}}','부분 반품 확인 금액과 품목, 전액 환불 중복 억제');
update private.order_partial_cancellations set state='completed',completed_at=now(),transfer_operation_id=pg_temp.kid(12,7),
  transferred_by=pg_temp.kid(1,1),transferred_at=now(),transfer_evidence='합성 송금 증빙',transfer_note='합성 확인' where id=pg_temp.kid(10,7);
select pg_temp.take_jobs() as partial_bank \gset
select pg_temp.verify(jsonb_array_length(:'partial_bank')=1 and (:'partial_bank'::jsonb->0) @>
 '{"template":"refund_completed","itemNames":["합성 상품 2"],"fields":{"환불금액":"750","처리내역":"계좌 환불 송금 완료"}}','실제 송금 금액과 선택 품목');
select public.service_complete_kakao_alimtalk_delivery((:'partial_bank'::jsonb->0->>'deliveryId')::uuid,(:'partial_bank'::jsonb->0->>'claimToken')::uuid,'failed',null,'provider_rejected');
select pg_temp.verify(pg_temp.take_jobs()='[]','확정 거절 후 즉시 반복 금지');
update private.kakao_alimtalk_deliveries set retry_at=clock_timestamp()-interval '1 second' where id=(:'partial_bank'::jsonb->0->>'deliveryId')::uuid;
select pg_temp.take_jobs() as retry \gset
select pg_temp.verify(jsonb_array_length(:'retry')=1 and (:'retry'::jsonb->0->>'deliveryId')=(:'partial_bank'::jsonb->0->>'deliveryId')
 and (:'retry'::jsonb->0->>'claimToken')<>(:'partial_bank'::jsonb->0->>'claimToken'),'안전한 재시도만 새 토큰으로 점유');
select pg_temp.verify(not public.service_complete_kakao_alimtalk_delivery((:'retry'::jsonb->0->>'deliveryId')::uuid,(:'partial_bank'::jsonb->0->>'claimToken')::uuid,'sent','synthetic-old',null),'이전 발송 작업자 결과 거절');
update private.kakao_alimtalk_deliveries set claimed_at=now()-interval '16 minutes' where id=(:'retry'::jsonb->0->>'deliveryId')::uuid;
select pg_temp.verify(pg_temp.take_jobs()='[]','기한 지난 발송은 재점유하지 않음');
select pg_temp.verify((select status='unknown' and error_code='claim_expired' from private.kakao_alimtalk_deliveries where id=(:'retry'::jsonb->0->>'deliveryId')::uuid),'발송 여부 불명으로 보존');

-- 운영자가 확정한 지연 안내와 다음 안내일을 동일 요청으로 재조회한다.
update private.order_delay_notice_delivery_control set enabled=true where singleton;
set local role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.kid(1,1)::text,true);
select public.admin_upsert_order_dispatch_delay(pg_temp.kid(2,4),'합성 내부 메모',null);
select public.admin_prepare_order_delay_notice(pg_temp.kid(9,1),array[pg_temp.kid(4,41)],'합성 지연','고객용 문구',null,current_date+4);
select pg_temp.verify((public.admin_get_order_delay_notice(pg_temp.kid(9,1))->>'nextUpdateDate')::date=current_date+4,'다음 안내일 재조회');
do $$ begin
 perform public.admin_prepare_order_delay_notice(pg_temp.kid(9,1),array[pg_temp.kid(4,41)],'합성 지연','고객용 문구',null,current_date+5);
 raise exception '다른 날짜로 같은 요청을 재사용';
exception when check_violation then if sqlerrm<>'delay_notice_idempotency_conflict' then raise; end if; end $$;
reset role;
select pg_temp.verify(pg_temp.take_jobs()='[]','지연 안내 미리보기 발송 금지');
set local role authenticated;
select public.admin_request_order_delay_notice(pg_temp.kid(9,1));
reset role;
select pg_temp.take_jobs() as delayed \gset
select pg_temp.verify(jsonb_array_length(:'delayed')=1 and (:'delayed'::jsonb->0) @> '{"template":"dispatch_delayed","itemNames":["합성 상품 1"]}'
 and (:'delayed'::jsonb->0->'fields'->>'다음안내일')::date=current_date+4,'미정 일정에 다음 안내일');
set local role authenticated;
select public.admin_prepare_order_delay_notice(pg_temp.kid(9,2),array[pg_temp.kid(4,41)],'출고 일정 확정','고객용 문구',current_date+7);
select public.admin_request_order_delay_notice(pg_temp.kid(9,2));
reset role;
select pg_temp.take_jobs() as changed \gset
select pg_temp.verify(jsonb_array_length(:'changed')=1 and (:'changed'::jsonb->0->>'template')='dispatch_rescheduled'
 and (:'changed'::jsonb->0->'fields'->>'변경일정')::date=current_date+7,'확정된 새 출고일');

-- 운송장 등록만으로 배달 출발을 보내지 않는다. 택배사 이벤트·분할 배송 건의 실제 품목을 읽는다.
update public.order_shipments set carrier='hanjin',tracking_number='000000000051',status='shipping',shipped_at=now()-interval '2 hours' where id=pg_temp.kid(4,51);
select pg_temp.verify(pg_temp.take_jobs()='[]','운송장 입력만으로 도착 예상 금지');
insert into private.shipment_tracking_events(provider,carrier,tracking_number,event_key,status,occurred_at,payload)
 values('router','hanjin','000000000051','synthetic-departure','out_for_delivery',now()-interval '2 minutes','{}');
set constraints all immediate;
select pg_temp.take_jobs() as departure \gset
select pg_temp.verify(jsonb_array_length(:'departure')=1 and (:'departure'::jsonb->0) @> '{"template":"out_for_delivery","itemNames":["합성 상품 1"],"fields":{"송장번호":"000000000051"}}','택배사 배달 출발 및 해당 배송 건 한정');
update public.order_shipments set status='delivered',delivered_at=now() where id=pg_temp.kid(4,51);
select pg_temp.take_jobs() as arrived \gset
select pg_temp.verify(jsonb_array_length(:'arrived')=1 and (:'arrived'::jsonb->0) @> '{"template":"shipment_delivered","itemNames":["합성 상품 1"]}','분할 배송 완료에 다른 상품 제외');
update public.order_shipments set status='delivered' where id=pg_temp.kid(4,51);
select pg_temp.verify(pg_temp.take_jobs()='[]','배송 완료 재확인 중복 없음');
update public.order_shipments set carrier='hanjin',tracking_number='000000000052',status='shipping',shipped_at=now()-interval '2 hours' where id=pg_temp.kid(4,52);
insert into private.shipment_tracking_events(provider,carrier,tracking_number,event_key,status,occurred_at,payload) values
 ('router','hanjin','000000000052','synthetic-second-departure','out_for_delivery',now()-interval '10 minutes','{}');
insert into private.shipment_tracking_events(provider,carrier,tracking_number,event_key,status,occurred_at,payload) values
 ('router','hanjin','000000000052','synthetic-later-exception','exception',now()-interval '5 minutes','{}');
select pg_temp.verify(pg_temp.take_jobs()='[]','택배사가 후속 배송 예외를 기록한 건은 배달 출발 안내 억제');

insert into public.order_cancellation_requests(id,order_id,requested_by,reason) values(pg_temp.kid(5,8),pg_temp.kid(2,8),pg_temp.kid(1,3),'합성 번호 미인증');
select pg_temp.verify(pg_temp.take_jobs()='[]','미인증 회원 발송 제외');
insert into public.order_cancellation_requests(id,order_id,requested_by,reason) values(pg_temp.kid(5,9),pg_temp.kid(2,9),pg_temp.kid(1,2),'합성 중단 경계');
select public.service_claim_kakao_order_updates('{}',50);
select pg_temp.verify(pg_temp.take_jobs()='[]','스위치 재활성화 시 옛 대기 건 제외');
rollback;
