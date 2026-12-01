\set ON_ERROR_STOP on
-- Prepend helpers/goods_kc_fixture.sql. Transaction rolls back every fixture.
begin;

-- ============================================================================
-- 결제 일시정지 스위치 (20261201130000)
--
-- 이 스모크가 DB 안에 고정하는 것:
--   1. migration 직후 꺼짐. 표는 어떤 API 롤에도 닫혀 있고, 켜고 끄는 함수는 authenticated(관리자 가드)만 부른다
--   2. 꺼짐: 결제 준비·결제 시도 잡기가 예전처럼 된다
--   3. platform.manage 권한이 없는 회원·staff·비로그인은 켜지 못하고, 거절은 아무것도 바꾸지 않는다
--   4. 켬: 결제 준비는 payment_paused로 거절(시도 행 없음), 결제창에서 돌아온 시도는 결제사 승인 전에
--      canceled로 닫히고 종결 응답이 나온다(결제 원장 없음). 주문은 미결제로 남고 만료 정리가 취소·재고 복원한다
--   5. 켬: 이미 발급된 가상계좌의 입금 확인(재확인 경로)과 무통장 입금 확인은 그대로 결제완료가 된다
--   6. 켜고 끌 때마다 감사 기록 한 줄(누가·켬/끔·사유). 같은 상태로 다시 부르면 기록이 늘지 않는다
--   7. 행이 없어도 결제를 막지 않는다
-- ============================================================================

create function pg_temp.expect_pause_error(statement text,expected text) returns void language plpgsql as $$begin
 begin execute statement;exception when others then if position(expected in sqlerrm)>0 then return;end if;raise;end;
 raise exception 'Expected error: %',expected;
end$$;

select 1/case when (
  not has_table_privilege('anon','private.payment_pause_settings','select,insert,update,delete')
  and not has_table_privilege('authenticated','private.payment_pause_settings','select,insert,update,delete')
  and not has_table_privilege('service_role','private.payment_pause_settings','select,insert,update,delete')
  and (select relrowsecurity from pg_class where oid='private.payment_pause_settings'::regclass)
  and has_function_privilege('authenticated','public.admin_set_payment_pause(boolean,text)','execute')
  and not has_function_privilege('anon','public.admin_set_payment_pause(boolean,text)','execute')
  and not has_function_privilege('service_role','public.admin_set_payment_pause(boolean,text)','execute')
  and has_function_privilege('authenticated','public.admin_get_payment_pause()','execute')
  and not has_function_privilege('anon','public.admin_get_payment_pause()','execute')
  and not has_function_privilege('service_role','public.admin_get_payment_pause()','execute')
  and has_function_privilege('anon','public.get_payment_pause()','execute')
  and has_function_privilege('service_role','public.get_payment_pause()','execute')
  and not has_function_privilege('authenticated','private.payment_pause_active()','execute')
  and not has_function_privilege('authenticated','private.payment_pause_document()','execute')
  and not has_function_privilege('authenticated','public.prepare_goods_payment_attempt(uuid,uuid,public.payment_provider)','execute')
  and has_function_privilege('service_role','public.prepare_goods_payment_attempt(uuid,uuid,public.payment_provider)','execute')
  and not has_function_privilege('authenticated','public.claim_goods_payment_attempt(public.payment_provider,text,text,uuid)','execute')
  and has_function_privilege('service_role','public.claim_goods_payment_attempt(public.payment_provider,text,text,uuid)','execute')
  and (select count(*)=2 from private.operator_rpc_contracts where signature in ('public.admin_get_payment_pause()','public.admin_set_payment_pause(boolean,text)')
    and capability='platform.manage' and legacy_admin_only and guard_kind in ('read','write'))
) then 1 else 0 end as assert_sealed_acl_and_contracts;

-- 운영자가 이미 켠 DB에서 돌려도 같은 출발점에서 본다(롤백된다).
update private.payment_pause_settings set paused=false,reason=null,changed_by=null,changed_at=null where singleton;
select 1/case when (select count(*)=1 from private.payment_pause_settings where singleton and not paused)
 and not (public.get_payment_pause()->>'paused')::boolean then 1 else 0 end as assert_default_off;

-- Fixtures — 관리자(A)·구매자(B)·권한 없는 staff(S), 상품 하나
insert into auth.users(id,aud,role,email,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at) values
 ('9a05e000-0000-4000-8000-000000000001','authenticated','authenticated','pay-pause-admin@example.test',now(),'{}','{}',now(),now()),
 ('9a05e000-0000-4000-8000-000000000002','authenticated','authenticated','pay-pause-buyer@example.test',now(),'{}','{}',now(),now()),
 ('9a05e000-0000-4000-8000-000000000003','authenticated','authenticated','pay-pause-staff@example.test',now(),'{}','{}',now(),now());
update public.profiles set role='admin',nickname='정지관리' where id='9a05e000-0000-4000-8000-000000000001';
update public.profiles set role='staff',nickname='정지스태프' where id='9a05e000-0000-4000-8000-000000000003';
insert into private.operator_memberships(profile_id,manager_role) values('9a05e000-0000-4000-8000-000000000001','primary');
update private.operator_access_state set configured=true where id;
update public.profiles set nickname='정지구매',birth_date='2000-01-01',onboarded_at=now(),consents='{"terms":true,"privacy":true}' where id='9a05e000-0000-4000-8000-000000000002';
insert into public.ips(id,title,vertical_key,published_at) values('pay-pause-tests','정지 검증','character',now());
insert into public.fulfillment_origins(id,code,name,base_fee,return_address,is_active) values('9a05e000-0000-4000-8000-000000000010','pay-pause-tests','합성 출고지',0,'합성 주소',true);
set local role authenticated;
select set_config('request.jwt.claim.sub','9a05e000-0000-4000-8000-000000000001',true);
select public.admin_save_good(jsonb_build_object('id','pay-pause-good','ip_id','pay-pause-tests','name','정지 상품','price',10000,'origin_id','9a05e000-0000-4000-8000-000000000010',
 'variant_baseline','[]'::jsonb,'variants','[{"name":"기본 옵션","attributes":{},"code":"PAY-PAUSE-01","extraPrice":0,"stockQty":20}]'::jsonb));
select id as variant from public.goods_variants where good_id='pay-pause-good' \gset
reset role;
select set_config('request.jwt.claim.sub','',true);
insert into auth.users(id,aud,role,email,raw_app_meta_data,created_at,updated_at) values(('47c47700'||left(md5('pay-pause-good'),24))::uuid,'authenticated','authenticated','pay-pause-kc@example.test','{"testFixture":"goods-kc"}',now(),now());
insert into private.operator_memberships(profile_id,manager_role) values(('47c47700'||left(md5('pay-pause-good'),24))::uuid,'primary');
select public.service_prepare_admin_artwork_upload('9a05e000-0000-4000-8000-000000000001','catalog/good/9a05e000-0000-4000-8000-000000000099.webp','good','image/webp',100,now()+interval '10 minutes');
select public.service_begin_admin_artwork_verification('9a05e000-0000-4000-8000-000000000001','catalog/good/9a05e000-0000-4000-8000-000000000099.webp');
select public.service_verify_admin_artwork_upload('9a05e000-0000-4000-8000-000000000001','catalog/good/9a05e000-0000-4000-8000-000000000099.webp',100);
select set_config('request.jwt.claim.sub','9a05e000-0000-4000-8000-000000000001',true);
update public.goods set image_path='public-media/catalog/good/9a05e000-0000-4000-8000-000000000099.webp',notice_maker='합성',notice_origin='한국',notice_material='종이',notice_size='A5',notice_made_on='2026-10',notice_as_manager='합성 CS',notice_as_contact='02-0000' where id='pay-pause-good';
select set_config('request.jwt.claim.sub','',true);
select pg_temp.publish_goods_kc_fixture('pay-pause-good');

-- 2. 꺼짐: 준비·잡기가 예전처럼 된다. 이 시도는 가상계좌 입금 대기로 넘겨 5번에서 쓴다.
set local role authenticated;
select set_config('request.jwt.claim.sub','9a05e000-0000-4000-8000-000000000002',true);
select public.set_cart_item_quantity('pay-pause-good',:'variant',1);
set local role service_role;
select public.place_order('9a05e000-0000-4000-8000-000000000002'::uuid,'{"recipientName":"합성 수취인","phone":"01000000000","postalCode":"12345","address1":"합성 주소"}'::jsonb,'9a05e000-0000-4000-8000-000000000021'::uuid,'card') as deposit_order \gset
set local role authenticated;
reset role;
select public.prepare_goods_payment_attempt('9a05e000-0000-4000-8000-000000000002',:'deposit_order','toss')->>'id' as deposit_attempt \gset
select public.bind_goods_payment_callback_nonce(:'deposit_attempt',repeat('a',64));
select provider_order_id as deposit_provider_id from public.payment_attempts where id=:'deposit_attempt' \gset
select 1/case when public.claim_goods_payment_attempt('toss',:'deposit_provider_id',repeat('a',64),'9a05e000-0000-4000-8000-000000000031')->>'claim_status'='claimed' then 1 else 0 end as assert_off_claim_claimed;
select 1/case when public.finalize_goods_payment_awaiting_deposit(:'deposit_attempt','9a05e000-0000-4000-8000-000000000031','TEST-PAUSE-VA-KEY','88','TEST-0000000001',
 now()+interval '1 day',false,null,null,null)='awaiting_deposit' then 1 else 0 end as assert_off_virtual_account_issued;

-- 결제창에 들어간 채 정지를 맞는 시도.
set local role authenticated;
select public.set_cart_item_quantity('pay-pause-good',:'variant',1);
set local role service_role;
select public.place_order('9a05e000-0000-4000-8000-000000000002'::uuid,'{"recipientName":"합성 수취인","phone":"01000000000","postalCode":"12345","address1":"합성 주소"}'::jsonb,'9a05e000-0000-4000-8000-000000000022'::uuid,'card') as window_order \gset
set local role authenticated;
reset role;
select public.prepare_goods_payment_attempt('9a05e000-0000-4000-8000-000000000002',:'window_order','toss')->>'id' as window_attempt \gset
select public.bind_goods_payment_callback_nonce(:'window_attempt',repeat('b',64));
select provider_order_id as window_provider_id from public.payment_attempts where id=:'window_attempt' \gset
-- 정지 전에 만든 미결제 카드 주문과 무통장 주문.
set local role authenticated;
select public.set_cart_item_quantity('pay-pause-good',:'variant',1);
set local role service_role;
select public.place_order('9a05e000-0000-4000-8000-000000000002'::uuid,'{"recipientName":"합성 수취인","phone":"01000000000","postalCode":"12345","address1":"합성 주소"}'::jsonb,'9a05e000-0000-4000-8000-000000000023'::uuid,'card') as unpaid_order \gset
set local role authenticated;
select public.set_cart_item_quantity('pay-pause-good',:'variant',1);
set local role service_role;
select public.place_order('9a05e000-0000-4000-8000-000000000002'::uuid,'{"recipientName":"합성 수취인","phone":"01000000000","postalCode":"12345","address1":"합성 주소"}'::jsonb,'9a05e000-0000-4000-8000-000000000024'::uuid,'bank_transfer') as bank_order \gset
set local role authenticated;
reset role;

-- 3. 관리자가 아니면 켜지 못한다. 거절은 아무것도 바꾸지 않는다.
set local role authenticated;
select set_config('request.jwt.claim.sub','9a05e000-0000-4000-8000-000000000002',true);
select pg_temp.expect_pause_error($q$select public.admin_set_payment_pause(true,'합성 회원 시도')$q$,'operator_capability_required');
select pg_temp.expect_pause_error($q$select public.admin_get_payment_pause()$q$,'operator_capability_required');
select set_config('request.jwt.claim.sub','9a05e000-0000-4000-8000-000000000003',true);
select pg_temp.expect_pause_error($q$select public.admin_set_payment_pause(true,'합성 staff 시도')$q$,'operator_capability_required');
select set_config('request.jwt.claim.sub','',true);
select pg_temp.expect_pause_error($q$select public.admin_set_payment_pause(true,null)$q$,'auth_required');
reset role;
select 1/case when not (public.get_payment_pause()->>'paused')::boolean
 and (select count(*)=0 from public.audit_log where action like 'admin.payment_pause.%') then 1 else 0 end as assert_rejections_change_nothing;

-- 4·6. 관리자가 켠다.
set local role authenticated;
select set_config('request.jwt.claim.sub','9a05e000-0000-4000-8000-000000000001',true);
select pg_temp.expect_pause_error(format('select public.admin_set_payment_pause(true,%L)',repeat('가',201)),'invalid_payment_pause');
select 1/case when (public.admin_set_payment_pause(true,'  합성 가격 오입력  ')->>'paused')::boolean then 1 else 0 end as assert_admin_turns_on;
select 1/case when (public.admin_set_payment_pause(true,'다시 누름')->>'reason')='합성 가격 오입력' then 1 else 0 end as assert_same_state_is_noop;
select 1/case when d->>'reason'='합성 가격 오입력' and d->>'changedBy'='정지관리' and (d->>'changedAt') is not null and (d->>'paused')::boolean then 1 else 0 end as assert_admin_readback
 from public.admin_get_payment_pause() as d;
reset role;
select set_config('request.jwt.claim.sub','',true);
select 1/case when (public.get_payment_pause()->>'paused')::boolean
 and (select count(*)=1 from public.audit_log where action='admin.payment_pause.on' and actor_id='9a05e000-0000-4000-8000-000000000001'
   and target='payment_pause' and diff->>'reason'='합성 가격 오입력' and (diff->>'after')::boolean and not (diff->>'before')::boolean)
 and (select count(*)=1 from public.audit_log where action like 'admin.payment_pause.%') then 1 else 0 end as assert_one_audit_row_for_on;

-- 켬: 새 결제 준비는 거절되고 시도 행이 생기지 않는다. 이미 준비해 둔 시도의 재준비도 거절된다.
select pg_temp.expect_pause_error(format('select public.prepare_goods_payment_attempt(%L,%L,%L)','9a05e000-0000-4000-8000-000000000002',:'unpaid_order','toss'),'payment_paused');
select pg_temp.expect_pause_error(format('select public.prepare_goods_payment_attempt(%L,%L,%L)','9a05e000-0000-4000-8000-000000000002',:'window_order','toss'),'payment_paused');
select 1/case when (select count(*)=0 from public.payment_attempts where ref_id=:'unpaid_order') then 1 else 0 end as assert_paused_prepare_creates_no_attempt;

-- 켬: 결제창에서 돌아온 시도는 결제사 승인 전에 '결제 없음'으로 닫힌다(종결 응답 = 서버가 승인 API를 부르지 않는다).
select public.claim_goods_payment_attempt('toss',:'window_provider_id',repeat('b',64),'9a05e000-0000-4000-8000-000000000032') as paused_claim \gset
select 1/case when (:'paused_claim'::jsonb)->>'claim_status'='terminal' and (:'paused_claim'::jsonb)->>'outcome'='canceled'
 and (:'paused_claim'::jsonb)#>>'{attempt,id}'=:'window_attempt' then 1 else 0 end as assert_paused_claim_closes_without_capture;
select 1/case when (select state='canceled' and claim_token is null and payment_id is null from public.payment_attempts where id=:'window_attempt')
 and (select count(*)=0 from public.payments where ref_id=:'window_order')
 and (select status='pending' from public.orders where id=:'window_order')
 and (select count(*)=1 from private.payment_provider_evidence where payment_attempt_id=:'window_attempt' and evidence_kind='confirm_canceled' and result_code='payment_paused')
 then 1 else 0 end as assert_paused_attempt_closed_no_money;
-- 같은 콜백이 다시 와도 종결 응답이다.
select 1/case when public.claim_goods_payment_attempt('toss',:'window_provider_id',repeat('b',64),'9a05e000-0000-4000-8000-000000000033')->>'outcome'='canceled' then 1 else 0 end as assert_paused_claim_replay_terminal;

-- 닫힌 시도의 주문은 미결제로 남았다가 기존 만료 정리가 결제 없이 취소하고 재고를 되돌린다.
select stock_qty as stock_before from public.goods_variants where id=:'variant' \gset
update public.orders set expires_at=now()-interval '10 minutes' where id=:'window_order';
select public.expire_stale_checkouts();
select 1/case when (select status='canceled' from public.orders where id=:'window_order')
 and (select stock_qty from public.goods_variants where id=:'variant')=:stock_before+1
 and (select count(*)=0 from public.payments where ref_id=:'window_order') then 1 else 0 end as assert_paused_order_expires_and_returns_stock;

-- 5. 켬: 이미 발급된 가상계좌의 입금 확인(재확인 경로)은 그대로 결제완료가 된다.
select 1/case when public.claim_goods_payment_reconciliation(:'deposit_attempt','9a05e000-0000-4000-8000-000000000034','case_payment_pause_deposit')->>'claim_status'='claimed' then 1 else 0 end as assert_paused_reconciliation_claims;
select 1/case when public.finalize_goods_payment_reconciliation(:'deposit_attempt','9a05e000-0000-4000-8000-000000000034','approved','TEST-PAUSE-VA-KEY')='approved' then 1 else 0 end as assert_paused_deposit_approved;
select 1/case when (select status='paid' from public.orders where id=:'deposit_order')
 and (select count(*)=1 from public.payments where ref_id=:'deposit_order' and status='paid') then 1 else 0 end as assert_paused_deposit_paid_readback;
-- 켬: 정지 전에 접수한 무통장 주문의 입금 확인도 그대로다.
set local role authenticated;
select set_config('request.jwt.claim.sub','9a05e000-0000-4000-8000-000000000001',true);
select 1/case when public.admin_confirm_bank_transfer_deposit(:'bank_order','TEST-ONLY 정지 중 합성 입금')='approved' then 1 else 0 end as assert_paused_bank_deposit_confirms;

-- 6. 끈다. 감사 기록이 한 줄 더 남고 결제 준비가 다시 된다.
select 1/case when not (public.admin_set_payment_pause(false,null)->>'paused')::boolean then 1 else 0 end as assert_admin_turns_off;
reset role;
select set_config('request.jwt.claim.sub','',true);
select 1/case when (select count(*)=1 from public.audit_log where action='admin.payment_pause.off' and actor_id='9a05e000-0000-4000-8000-000000000001' and (diff->>'before')::boolean)
 and (select count(*)=2 from public.audit_log where action like 'admin.payment_pause.%') then 1 else 0 end as assert_one_audit_row_for_off;
select 1/case when public.prepare_goods_payment_attempt('9a05e000-0000-4000-8000-000000000002',:'unpaid_order','toss')->>'id' is not null then 1 else 0 end as assert_prepare_resumes_after_off;

-- 7. 행이 없어도 결제를 막지 않는다(스위치 고장이 판매를 멈추지 않는다). 관리자 저장은 행을 다시 만든다.
delete from private.payment_pause_settings;
select 1/case when not (public.get_payment_pause()->>'paused')::boolean
 and public.prepare_goods_payment_attempt('9a05e000-0000-4000-8000-000000000002',:'unpaid_order','toss')->>'id' is not null then 1 else 0 end as assert_missing_row_does_not_block;
set local role authenticated;
select set_config('request.jwt.claim.sub','9a05e000-0000-4000-8000-000000000001',true);
select 1/case when not (public.admin_get_payment_pause()->>'paused')::boolean
 and (public.admin_set_payment_pause(true,null)->>'paused')::boolean then 1 else 0 end as assert_missing_row_recreated_on_save;
reset role;
rollback;
