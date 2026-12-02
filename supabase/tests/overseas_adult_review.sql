\set ON_ERROR_STOP on
begin;
create function pg_temp.uid(n int) returns uuid language sql as $$ select ('ac260000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid $$;
create function pg_temp.actor(n int, assurance text default 'aal1') returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub',pg_temp.uid(n)::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.uid(n),'role','authenticated','aal',assurance,'session_id',pg_temp.uid(n+10))::text,true);
end $$;
create function pg_temp.assert(ok boolean,label text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception 'overseas test: %',label; end if; end $$;
-- 문장을 실행해 실패하면 'SQLSTATE:메시지'를, 성공하면 null을 돌려준다(실패한 문장의 변경은 되돌린다).
create function pg_temp.error_of(statement text) returns text language plpgsql as $$
begin execute statement; return null;
exception when others then return sqlstate||':'||sqlerrm; end $$;
insert into auth.users(id,email,aud,role,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
select pg_temp.uid(n),'overseas-'||n||'@example.test','authenticated','authenticated','{}','{}',now(),now() from generate_series(1,3) n;
update public.profiles set nickname='합성회원'||right(id::text,1),onboarded_at=now(),birth_date=case when id=pg_temp.uid(3) then make_date(extract(year from now() at time zone 'Asia/Seoul')::int-18,1,1) else make_date(extract(year from now() at time zone 'Asia/Seoul')::int-19,12,31) end,consents='{"terms":true,"privacy":true}',
  role=case when id=pg_temp.uid(1) then 'admin' else 'user' end::public.user_role where id in (pg_temp.uid(1),pg_temp.uid(2),pg_temp.uid(3));
-- 거주 국가·인증한 휴대폰 번호가 다른 회원들(국내 회원 차단 시험). 2·3번은 거주 국가도 번호도 기록이 없는 기존 회원이다.
--   4 거주 KR / 5 거주 JP + 인증 번호 +82 / 6 거주 US + 인증 번호 +1 / 7 거주 미기록 + 번호를 다른 계정에 넘겨 해제됨 / 8 거주 US(번호 없음)
--   9 거주 KR(차단 전에 접수된 대기 신청이 있는 회원)
insert into auth.users(id,email,aud,role,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
select pg_temp.uid(n),'overseas-'||n||'@example.test','authenticated','authenticated','{}','{}',now(),now() from generate_series(4,9) n;
update public.profiles set nickname='합성회원'||right(id::text,1),onboarded_at=now(),birth_date=make_date(extract(year from now() at time zone 'Asia/Seoul')::int-19,12,31),consents='{"terms":true,"privacy":true}',
  residence_country_code=case id when pg_temp.uid(4) then 'KR' when pg_temp.uid(5) then 'JP' when pg_temp.uid(6) then 'US' when pg_temp.uid(8) then 'US' when pg_temp.uid(9) then 'KR' end
  where id in (select pg_temp.uid(n) from generate_series(4,9) n);
insert into private.member_phone_numbers(user_id,phone_e164,verified_at) values (pg_temp.uid(5),'+821012345678',now()),(pg_temp.uid(6),'+14155550123',now());
insert into private.member_phone_numbers(user_id,released_at) values (pg_temp.uid(7),now());
update private.operator_access_state set configured=false where id;
insert into private.operator_legacy_cohort(profile_id,legacy_role) values(pg_temp.uid(1),'admin') on conflict do nothing;
insert into auth.sessions(id,user_id,aal,created_at,updated_at) values
  (pg_temp.uid(11),pg_temp.uid(1),'aal1',now(),now()),
  (pg_temp.uid(14),pg_temp.uid(1),'aal1',now(),now()),
  (pg_temp.uid(12),pg_temp.uid(2),'aal1',now(),now());
insert into public.ips(id,title,vertical_key,published_at) values('overseas-test','검증용','character',now());
insert into public.fulfillment_origins(id,code,name,default_carrier,base_fee,return_address,is_active) values(pg_temp.uid(55),'overseas-local','합성 출고지','hanjin',1000,'시험 주소',true);
insert into public.goods(id,ip_id,name,price,stock,stock_qty,origin_id,shipping_fee_type,individual_fee,sale_restriction) values
  ('overseas-yes','overseas-test','합성 A',1000,'ok',9,pg_temp.uid(55),'policy',0,'adult'),('overseas-no','overseas-test','합성 B',1000,'ok',9,pg_temp.uid(55),'policy',0,'adult');
insert into auth.users(id,aud,role,email,raw_app_meta_data,created_at,updated_at)
  select ('47c47700'||left(md5(id),24))::uuid,'authenticated','authenticated','overseas-kc-'||md5(id)||'@example.test','{"testFixture":"goods-kc"}',now(),now() from public.goods where ip_id='overseas-test';
insert into private.operator_memberships(profile_id,manager_role)
  select ('47c47700'||left(md5(id),24))::uuid,'primary' from public.goods where ip_id='overseas-test';
select pg_temp.publish_goods_kc_fixture('overseas-yes');
update private.adult_goods_storefront_settings set enabled=true where singleton;
select pg_temp.assert(not has_function_privilege('authenticated','public.service_finish_overseas_adult_cleanup(uuid)','execute')
  and not has_function_privilege('anon','public.open_overseas_adult_review(uuid,text)','execute')
  and not has_function_privilege('authenticated','public.begin_overseas_adult_request()','execute')
  and not has_function_privilege('authenticated','public.reserve_overseas_adult_upload(uuid,text)','execute')
  and not has_function_privilege('authenticated','public.reserve_overseas_adult_document(uuid,text)','execute')
  and not has_function_privilege('anon','public.reserve_overseas_adult_photo(uuid,text,boolean)','execute')
  and not has_function_privilege('authenticated','private.overseas_domestic_member(uuid)','execute')
  and not has_function_privilege('service_role','private.overseas_domestic_member(uuid)','execute')
  and not has_function_privilege('authenticated','private.record_overseas_review_access(uuid,uuid,bigint,text,text)','execute')
  and not has_function_privilege('service_role','private.record_overseas_review_access(uuid,uuid,bigint,text,text)','execute')
  and not has_table_privilege('authenticated','private.overseas_adult_requests','select'),'grants');
-- 동일한 가입 정보의 저장은 멱등이며, 가입 완료 후에는 회원이 그 값을 변경하거나 비울 수 없다.
select pg_temp.actor(2);
set local role authenticated;
update public.profiles set birth_date=birth_date where id=pg_temp.uid(2);
do $$ begin
  begin
    update public.profiles set birth_date=date '1990-04-02' where id=pg_temp.uid(2);
    raise exception 'completed signup date changed';
  exception when insufficient_privilege then
    if sqlerrm <> 'onboarded_birth_date_locked' then raise; end if;
  end;
  begin
    update public.profiles set birth_date=null where id=pg_temp.uid(2);
    raise exception 'completed signup date cleared';
  exception when insufficient_privilege then
    if sqlerrm <> 'onboarded_birth_date_locked' then raise; end if;
  end;
end $$;
reset role;
select pg_temp.actor(2);
set local role authenticated;
do $$ begin
  begin perform public.overseas_review_queue(); raise exception 'customer read review queue'; exception when insufficient_privilege then null; end;
end $$;
reset role;
select pg_temp.actor(1);
select pg_temp.assert(not exists(select 1 from private.overseas_adult_reviewers where user_id=pg_temp.uid(1))
  and not exists(select 1 from auth.mfa_factors where user_id=pg_temp.uid(1)), 'unassigned admin without an authenticator');
set local role authenticated;
select pg_temp.assert(public.overseas_review_queue() is not null,'ordinary admin session');
reset role;
savepoint global_mfa;
update private.operator_mfa_policy set required=true where singleton;
select pg_temp.assert(not private.overseas_reviewer(pg_temp.uid(1)), 'global operator policy still applies');
rollback to global_mfa;
select pg_temp.assert((select effective_at = timestamptz '2026-11-26 00:00+09' from private.overseas_adult_policy where singleton), 'prelaunch intake effective date');
update private.overseas_adult_policy set effective_at=now()+interval '1 day' where singleton;
select pg_temp.assert(not private.overseas_intake_open() and public.my_overseas_adult_request()->>'intakeStatus'='policy_pending','notice period');
update private.overseas_adult_policy set effective_at=now()-interval '1 day' where singleton;
select pg_temp.actor(2);
select pg_temp.assert((public.my_overseas_adult_request()->>'open')::boolean and public.my_overseas_adult_request()->>'intakeStatus'='open','customer can apply without product designations');
savepoint no_storefront;
update private.adult_goods_storefront_settings set enabled=false where singleton;
select pg_temp.assert(not private.overseas_intake_open() and public.my_overseas_adult_request()->>'intakeStatus'='store_closed','storefront pause');
rollback to no_storefront;
-- 이전 화면에서 이미 만들어 둔 미제출 신청도 새 동의로 바로 제출한다.
insert into private.overseas_adult_requests(user_id,challenge,policy_version)
values(pg_temp.uid(2),'OLDCODE','overseas_manual_all@2026-11-26') returning id as rid \gset
select pg_temp.assert(not ((public.my_overseas_adult_request()->'request') ? 'challenge'),'customer never receives a code');
select pg_temp.actor(3);
select pg_temp.assert(not public.cancel_overseas_adult_request(:'rid') and (public.my_overseas_adult_request()->'request')='null'::jsonb,'ownership');
select pg_temp.actor(2);
set local role authenticated;
do $$ begin
  begin perform public.reserve_overseas_adult_photo(pg_temp.uid(40),'overseas_manual_all@2026-11-26',true);
  exception when insufficient_privilege then return; end;
  raise exception 'old consent accepted';
end $$;
do $$ begin
  begin perform public.reserve_overseas_adult_photo(pg_temp.uid(40),'overseas_photo@2026-11-26',null);
  exception when insufficient_privilege then return; end;
  raise exception 'unspecified document number handling';
end $$;
select pg_temp.assert(public.reserve_overseas_adult_photo(pg_temp.uid(40),'overseas_photo@2026-11-26',true)->>'id'=:'rid','resume draft on actual submission');
select pg_temp.assert(public.reserve_overseas_adult_photo(pg_temp.uid(40),'overseas_photo@2026-11-26',true)->>'status'='existing','duplicate upload cannot reserve twice');
reset role;
select pg_temp.assert((select challenge is null and document_number_consent is true and consent_version='overseas_photo@2026-11-26' from private.overseas_adult_requests where id=:'rid'),'document method');
insert into storage.objects(bucket_id,name) values('overseas-adult-evidence',:'rid');
select pg_temp.assert(public.service_submit_overseas_adult_upload(:'rid',pg_temp.uid(2),repeat('a',64)),'submission');
select pg_temp.assert(public.reserve_overseas_adult_photo(pg_temp.uid(40),'overseas_photo@2026-11-26',true)->>'status'='received','lost successful response');
select pg_temp.assert(public.reserve_overseas_adult_photo(pg_temp.uid(49),'overseas_photo@2026-11-26',true)->>'status'='existing','another tab cannot replace a pending document');
-- 국내 회원은 해외 신분증 접수를 열 수 없고 휴대폰 본인확인으로 가야 한다(T5-F01).
-- 거주 국가가 KR이거나 인증한 번호가 +82면 국내 회원이다. 거주 국가도 번호도 기록이 없으면 막지 않는다.
select pg_temp.actor(4);
set local role authenticated;
select pg_temp.assert((public.my_overseas_adult_request()->>'domesticMember')::boolean,'KR residence is a domestic member');
select pg_temp.assert(pg_temp.error_of(format('select public.reserve_overseas_adult_photo(%L,%L,true)',pg_temp.uid(60),'overseas_photo@2026-11-26'))
  ='42501:overseas_domestic_member','KR residence cannot start an overseas request');
reset role;
select pg_temp.actor(5);
set local role authenticated;
select pg_temp.assert((public.my_overseas_adult_request()->>'domesticMember')::boolean,'+82 number is a domestic member');
select pg_temp.assert(pg_temp.error_of(format('select public.reserve_overseas_adult_photo(%L,%L,false)',pg_temp.uid(61),'overseas_photo@2026-11-26'))
  ='42501:overseas_domestic_member','+82 number cannot start an overseas request');
reset role;
select pg_temp.assert(not exists(select 1 from private.overseas_adult_requests where user_id in (pg_temp.uid(4),pg_temp.uid(5))),'blocked members leave no request');
select pg_temp.actor(6);
set local role authenticated;
select pg_temp.assert(not (public.my_overseas_adult_request()->>'domesticMember')::boolean
  and public.reserve_overseas_adult_photo(pg_temp.uid(62),'overseas_photo@2026-11-26',false)->>'status'='reserved','US residence with a +1 number can apply');
reset role;
select pg_temp.actor(7);
set local role authenticated;
select pg_temp.assert(not (public.my_overseas_adult_request()->>'domesticMember')::boolean
  and public.reserve_overseas_adult_photo(pg_temp.uid(63),'overseas_photo@2026-11-26',false)->>'status'='reserved','a released number does not count and an unrecorded residence is not blocked');
reset role;
select pg_temp.actor(8);
set local role authenticated;
select pg_temp.assert(not (public.my_overseas_adult_request()->>'domesticMember')::boolean
  and public.reserve_overseas_adult_photo(pg_temp.uid(64),'overseas_photo@2026-11-26',false)->>'status'='reserved','US residence without a verified number can apply');
reset role;
select pg_temp.actor(2);
select pg_temp.assert(not (public.my_overseas_adult_request()->>'domesticMember')::boolean
  and not (public.my_overseas_adult_request()->>'domesticVerified')::boolean,'unrecorded residence and no verified number is not blocked');
-- 차단 전에 접수된 국내 회원의 대기 신청은 심사 대상에서 빠진다.
insert into private.overseas_adult_requests(user_id,state,key_share,submitted_at,consent_version,policy_version,document_number_consent)
values(pg_temp.uid(9),'pending',repeat('c',64),now(),'overseas_photo@2026-11-26','overseas_photo@2026-11-26',false) returning id as domestic_rid \gset
select pg_temp.actor(1);
select pg_temp.assert(private.overseas_reviewer(pg_temp.uid(1)),'AAL1 admin can review');
select pg_temp.assert(exists(select 1 from jsonb_array_elements(public.overseas_review_queue()) q where q->>'id'=:'rid')
  and not exists(select 1 from jsonb_array_elements(public.overseas_review_queue()) q where q->>'id'=:'domestic_rid'),'queue holds overseas members only');
select pg_temp.assert(pg_temp.error_of(format('select public.open_overseas_adult_review(%L,%L)',:'domestic_rid',repeat('e',64)))='P0002:no_data_found','a domestic request cannot be opened');
select pg_temp.assert((select state='pending' from private.overseas_adult_requests where id=:'domestic_rid'),'the skipped request stays untouched until it expires');
savepoint legacy_pending;
update private.overseas_adult_requests set consent_version='overseas_manual_all@2026-11-26', challenge='OLDPHOTO' where id=:'rid';
select pg_temp.assert(public.open_overseas_adult_review(:'rid',repeat('b',64))->>'challenge'='OLDPHOTO','existing submitted photo remains reviewable under its original consent');
rollback to legacy_pending;
select pg_temp.assert(public.open_overseas_adult_review(:'rid',repeat('b',64))@> '{"method":"overseas_photo@2026-11-26","numberConsent":true}'::jsonb,'review uses actual consent');
-- 사진을 여는 순간 감사 기록 한 줄과 개인정보 접속기록 한 줄이 같은 트랜잭션에 남는다(T4-F04). 되돌린 시도는 남지 않는다.
select request_no as rno from private.overseas_adult_requests where id=:'rid' \gset
select pg_temp.assert((select count(*)=1 from public.audit_log where actor_id=pg_temp.uid(1) and action='admin.overseas_adult.review_opened'
    and target='overseas_adult_request:'||:'rno' and diff=jsonb_build_object('requestNo',:'rno'::bigint))
  and (select count(*)=1 from private.operator_pii_access_log where actor_id=pg_temp.uid(1) and action='reveal' and surface='overseas_adult'
    and path='/api/admin/overseas-adult' and subject_kind='member' and subject_ids=array[pg_temp.uid(2)] and member_ids=array[pg_temp.uid(2)]
    and subject_count=1 and client_ip is null and actor_access='legacy_admin' and detail=jsonb_build_object('step','opened','requestNo',:'rno'::bigint)),
  'opening a photo writes one audit row and one access record');
select pg_temp.assert(not public.deliver_overseas_adult_review(:'rid',repeat('f',64)),'one-tab ticket');
select pg_temp.assert(public.deliver_overseas_adult_review(:'rid',repeat('b',64)),'first view');
select pg_temp.assert(not public.deliver_overseas_adult_review(:'rid',repeat('b',64)),'single delivery');
select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.uid(1),'role','authenticated','aal','aal1','session_id',pg_temp.uid(14))::text,true);
select pg_temp.assert(not public.overseas_adult_review_live(:'rid',repeat('b',64)),'another session cannot reuse the review');
select pg_temp.actor(1);
savepoint signed_out;
delete from auth.sessions where id=pg_temp.uid(11);
select pg_temp.assert(not public.overseas_adult_review_live(:'rid',repeat('b',64)) and
  not public.decide_overseas_adult_review(:'rid',repeat('b',64),null,false), 'signed-out session cannot read or decide');
rollback to signed_out;
savepoint revoked_admin;
update public.profiles set role='user' where id=pg_temp.uid(1);
select pg_temp.assert(not public.overseas_adult_review_live(:'rid',repeat('b',64)) and
  not public.decide_overseas_adult_review(:'rid',repeat('b',64),null,false), 'revoked role cannot read or decide');
rollback to revoked_admin;
savepoint mismatched_date;
select pg_temp.assert(public.decide_overseas_adult_review(:'rid',repeat('b',64),'1980-01-01',true),'mismatch handled');
select pg_temp.assert((select outcome='rejected' and valid_until is null from private.overseas_adult_requests where id=:'rid'),'different birthday cannot grant access');
rollback to mismatched_date;
select pg_temp.assert(not exists(select 1 from public.audit_log where action='admin.overseas_adult.review_decided')
  and not exists(select 1 from private.operator_pii_access_log where surface='overseas_adult' and detail->>'step'='decided'),'a rolled-back decision leaves no record');
select pg_temp.assert(public.decide_overseas_adult_review(:'rid',repeat('b',64),make_date(extract(year from now() at time zone 'Asia/Seoul')::int-19,12,31),true),'decision');
select pg_temp.assert((select count(*)=1 from public.audit_log where actor_id=pg_temp.uid(1) and action='admin.overseas_adult.review_decided'
    and target='overseas_adult_request:'||:'rno' and diff=jsonb_build_object('requestNo',:'rno'::bigint,'decision','approved'))
  and (select count(*)=1 from private.operator_pii_access_log where actor_id=pg_temp.uid(1) and action='reveal' and surface='overseas_adult'
    and subject_kind='member' and subject_ids=array[pg_temp.uid(2)] and subject_count=1
    and detail=jsonb_build_object('step','decided','requestNo',:'rno'::bigint,'decision','approved'))
  and (select count(*)=1 from public.audit_log where action='admin.overseas_adult.review_opened' and target='overseas_adult_request:'||:'rno'),
  'a decision writes one audit row and one access record');
-- 어느 기록에도 생년월일·사진·이름·열람 열쇠 같은 문서 내용은 없다.
select pg_temp.assert(not exists(select 1 from public.audit_log where action in ('admin.overseas_adult.review_opened','admin.overseas_adult.review_decided')
    and (diff::text ~* '(birth|photo|name|gender|challenge|share|digest|token)' or coalesce(target,'') ~* '(birth|photo|name)'))
  and not exists(select 1 from private.operator_pii_access_log where surface='overseas_adult'
    and (detail::text ~* '(birth|photo|name|gender|challenge|share|digest|token)' or path ~* '(birth|photo|name)')),'records carry no document details');
select pg_temp.assert(not public.overseas_adult_review_live(:'rid',repeat('b',64)),'decision closes review');
select pg_temp.assert((select key_share is null from private.overseas_adult_requests where id=:'rid'),'key destroyed');
select * from public.service_overseas_adult_cleanup(:'rid');
select pg_temp.assert(not public.service_finish_overseas_adult_cleanup(:'rid') and private.overseas_valid_until(pg_temp.uid(2)) is null,'failed deletion blocks entitlement');
-- 실제 Storage 바이트 이동·삭제는 브라우저 통합 시험에서 확인한다. 여기서는 파기 후 메타데이터 부재를 모의한다.
update storage.objects set name='purged-fixture' where bucket_id='overseas-adult-evidence' and name=:'rid';
select pg_temp.assert(public.service_finish_overseas_adult_cleanup(:'rid') and public.service_finish_overseas_adult_cleanup(:'rid'),'idempotent finalization');
select pg_temp.publish_goods_kc_fixture('overseas-no');
select pg_temp.actor(2);
set local role authenticated;
select pg_temp.assert(public.get_my_adult_verification()->>'method'='overseas_manual','account approval');
select pg_temp.assert((select count(*) from public.goods where id in ('overseas-yes','overseas-no'))=2,'all adult products visible through RLS');
reset role;
select pg_temp.assert(private.good_sale_restriction_visible('adult',pg_temp.uid(2))
  and private.good_sale_restriction_visible('adult',pg_temp.uid(2),'overseas-no'),'both goods visibility signatures accept the approval');
select pg_temp.assert(not private.good_sale_restriction_visible('adult',pg_temp.uid(3),'overseas-yes'),'approval is personal');
select id as first_variant from public.goods_variants where good_id='overseas-yes' and is_default \gset
select id as second_variant from public.goods_variants where good_id='overseas-no' and is_default \gset
set local role authenticated;
select public.add_cart_selection('overseas-yes',jsonb_build_array(jsonb_build_object('good_id','overseas-yes','variant_id',:'first_variant','qty',1,'expected_qty',0)));
select public.set_cart_item_quantity('overseas-no',:'second_variant',1);
reset role;
select public.place_order(pg_temp.uid(2),'{"recipientName":"시험","phone":"01000000000","postalCode":"12345","address1":"TEST 합성 주소"}'::jsonb,pg_temp.uid(88),'card'::public.order_payment_method) as adult_order \gset
select pg_temp.assert((select adult_readable from public.my_order_line_goods(array['overseas-yes'])),'authorized order image');
select pg_temp.assert((select count(*) from public.order_items where order_id=:'adult_order' and good_id in ('overseas-yes','overseas-no'))=2,'order created');
select pg_temp.assert(public.prepare_goods_payment_attempt(pg_temp.uid(2),:'adult_order','toss')->>'provider'='toss','Toss preparation');
select public.bind_goods_payment_callback_nonce((select id from public.payment_attempts where ref_id=:'adult_order'),repeat('9',64));
select pg_temp.assert(public.claim_goods_payment_attempt('toss',(select provider_order_id from public.payment_attempts where ref_id=:'adult_order'),repeat('9',64),pg_temp.uid(89))->>'claim_status'='claimed','payment pre-capture DB check');
-- 다음 출생 연도 경계의 신분증은 판정·파기에 성공해도 권한을 얻지 못한다.
select pg_temp.actor(3);
select public.reserve_overseas_adult_photo(pg_temp.uid(41),'overseas_photo@2026-11-26',true)->>'id' as minor_id \gset
insert into storage.objects(bucket_id,name) values('overseas-adult-evidence',:'minor_id');
select public.service_submit_overseas_adult_upload(:'minor_id',pg_temp.uid(3),repeat('a',64));
select pg_temp.actor(1);
select public.open_overseas_adult_review(:'minor_id',repeat('b',64));
select public.deliver_overseas_adult_review(:'minor_id',repeat('b',64));
select pg_temp.assert(public.decide_overseas_adult_review(:'minor_id',repeat('b',64),make_date(extract(year from now() at time zone 'Asia/Seoul')::int-18,1,1),true),'underage boundary');
select * from public.service_overseas_adult_cleanup(:'minor_id');
update storage.objects set name='purged-minor-fixture' where bucket_id='overseas-adult-evidence' and name=:'minor_id';
select public.service_finish_overseas_adult_cleanup(:'minor_id');
select pg_temp.assert(private.overseas_valid_until(pg_temp.uid(3)) is null and (select outcome='underage' from private.overseas_adult_requests where id=:'minor_id'),'underage stays restricted');
select pg_temp.actor(3);
select public.reserve_overseas_adult_photo(pg_temp.uid(42),'overseas_photo@2026-11-26',false)->>'id' as aborted_id \gset
select pg_temp.assert((select document_number_consent is false from private.overseas_adult_requests where id=:'aborted_id'),'photo without a number');
select pg_temp.assert(public.cancel_overseas_adult_request(:'aborted_id'),'cancel while uploading');
select pg_temp.assert(not public.service_submit_overseas_adult_upload(:'aborted_id',pg_temp.uid(3),repeat('d',64)),'late upload cannot re-open');
update private.overseas_adult_requests set upload_until=now()-interval '1 minute',cleanup_after=now()-interval '1 second' where id=:'aborted_id';
select * from public.service_overseas_adult_cleanup(:'aborted_id');
select pg_temp.assert(public.service_finish_overseas_adult_cleanup(:'aborted_id'),'abandoned upload destroyed');
update public.goods set description='내용 변경' where id='overseas-yes';
select pg_temp.assert(private.adult_allowed_for_good(pg_temp.uid(2),'overseas-yes'),'product edits preserve account approval');
select pg_temp.actor(2);
select pg_temp.assert((select adult_readable from public.my_order_line_goods(array['overseas-yes'])),'order history stays readable');
update private.overseas_adult_requests set valid_until=now()-interval '1 second' where id=:'rid';
select pg_temp.assert(not private.adult_allowed_for_good(pg_temp.uid(2),'overseas-yes')
  and (select not adult_readable and image_path is null from public.my_order_line_goods(array['overseas-yes'])),'expiry masks every product again');
-- 열어 보기만 하고 결정하지 못한 신청도 열람 기록이 남고, 신청 행이 지워져도 기록은 남는다(T4-F04).
select id as open_only, request_no as open_only_no from private.overseas_adult_requests where user_id=pg_temp.uid(6) and state='uploading' \gset
insert into storage.objects(bucket_id,name) values('overseas-adult-evidence',:'open_only');
select pg_temp.assert(public.service_submit_overseas_adult_upload(:'open_only',pg_temp.uid(6),repeat('a',64)),'second overseas member submission');
select pg_temp.actor(1);
select pg_temp.assert(public.open_overseas_adult_review(:'open_only',repeat('d',64)) ? 'share','opened without deciding');
update private.overseas_adult_requests set review_until=now()-interval '1 second' where id=:'open_only';
select * from public.service_overseas_adult_cleanup(:'open_only');
update storage.objects set name='purged-open-only-fixture' where bucket_id='overseas-adult-evidence' and name=:'open_only';
select pg_temp.assert(public.service_finish_overseas_adult_cleanup(:'open_only'),'expired request destroyed');
select pg_temp.assert((select state='closed' and outcome='expired' from private.overseas_adult_requests where id=:'open_only'),'a viewed but undecided request expires');
delete from private.overseas_adult_requests where id=:'open_only';
select pg_temp.assert(not exists(select 1 from private.overseas_adult_requests where id=:'open_only')
  and (select count(*)=1 from public.audit_log where action='admin.overseas_adult.review_opened' and target='overseas_adult_request:'||:'open_only_no')
  and not exists(select 1 from public.audit_log where action='admin.overseas_adult.review_decided' and target='overseas_adult_request:'||:'open_only_no')
  and (select count(*)=1 from private.operator_pii_access_log where surface='overseas_adult' and subject_ids=array[pg_temp.uid(6)] and detail->>'step'='opened'),
  'the viewing stays on record after the request row is gone');
-- 이미 받은 승인은 그대로 둔다. 새 접수·대기 신청·사진 열람만 막는다.
insert into private.overseas_adult_requests(user_id,state,outcome,decided_at,purged_at,valid_until,policy_version)
values(pg_temp.uid(4),'closed','approved',now(),now(),now()+interval '1 year','overseas_photo@2026-11-26');
select pg_temp.assert(private.overseas_valid_until(pg_temp.uid(4)) is not null and private.adult_allowed_for_good(pg_temp.uid(4),'overseas-yes'),'an approval granted earlier stays valid');
-- 회원은 설정에서 거주 국가를 바꿀 수 있다(2026-12-02). 바꾼 기록이 감사 기록에 남고, 국내 회원 판정은 새 값을 따른다.
-- 거주 국가만으로 국내 회원이면 domesticByPhone=false(화면이 거주 국가 변경으로 안내하고), +82 번호면 true다.
select pg_temp.assert(not has_function_privilege('authenticated','private.overseas_domestic_phone(uuid)','execute')
  and not has_function_privilege('service_role','private.overseas_domestic_phone(uuid)','execute')
  and not has_function_privilege('authenticated','private.record_member_residence_country_change()','execute')
  and not has_function_privilege('authenticated','private.overseas_domestic_member(uuid)','execute'),'residence helpers stay sealed');
select pg_temp.assert(not exists(select 1 from public.audit_log where action='member.residence_country_changed'),'choosing a residence during signup is not a change');
select pg_temp.actor(4);
set local role authenticated;
select pg_temp.assert((public.my_overseas_adult_request()->>'domesticMember')::boolean
  and not (public.my_overseas_adult_request()->>'domesticByPhone')::boolean,'KR residence without a +82 number is domestic by residence only');
update public.profiles set residence_country_code='CN' where id=pg_temp.uid(4);
select pg_temp.assert(not (public.my_overseas_adult_request()->>'domesticMember')::boolean,'a member who sets a residence abroad is no longer domestic');
update public.profiles set residence_country_code='CN' where id=pg_temp.uid(4);
reset role;
select pg_temp.assert((select count(*)=1 from public.audit_log where action='member.residence_country_changed' and target='profile:'||pg_temp.uid(4)
  and actor_id is null and diff=jsonb_build_object('actorId',pg_temp.uid(4),'from','KR','to','CN')),'the change is recorded once with the member and both values, without an account foreign key');
select pg_temp.actor(5);
set local role authenticated;
select pg_temp.assert((public.my_overseas_adult_request()->>'domesticByPhone')::boolean,'a +82 number is domestic by phone');
update public.profiles set residence_country_code='US' where id=pg_temp.uid(5);
select pg_temp.assert((public.my_overseas_adult_request()->>'domesticMember')::boolean
  and pg_temp.error_of(format('select public.reserve_overseas_adult_photo(%L,%L,false)',pg_temp.uid(65),'overseas_photo@2026-11-26'))
    ='42501:overseas_domestic_member','a +82 number stays domestic whatever residence is chosen');
select pg_temp.assert(pg_temp.error_of('update public.profiles set residence_country_code=null where id='''||pg_temp.uid(5)||'''')
  ='23514:onboarding_residence_country_required','a member cannot clear the residence');
reset role;
select pg_temp.actor(6);
set local role authenticated;
select pg_temp.assert(not (public.my_overseas_adult_request()->>'domesticByPhone')::boolean,'a +1 number is not domestic by phone');
reset role;
rollback;
