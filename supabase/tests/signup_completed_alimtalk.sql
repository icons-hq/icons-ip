\set ON_ERROR_STOP on
begin;
create function pg_temp.signup_uid(n integer) returns uuid language sql immutable as $$
 select ('a5a90000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid
$$;
insert into auth.users (id,aud,role,email,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
  select pg_temp.signup_uid(n),'authenticated','authenticated','signup-notice-'||n||'@example.test',now(),'{}','{}',now(),now()
  from generate_series(1,5) n;
update public.profiles set nickname='가입테스트'||right(id::text,2), birth_date='1990-01-01', residence_country_code='KR',
  consents='{"terms":true,"privacy":true}' where id::text like 'a5a90000-%';
insert into private.member_phone_numbers (user_id,phone_e164,verified_at) values
  (pg_temp.signup_uid(1),'+821000000001',now()), (pg_temp.signup_uid(2),'+14155550123',now()),
  (pg_temp.signup_uid(4),'+821000000004',now()), (pg_temp.signup_uid(5),'+821000000005',now());
select 1/case when not has_function_privilege('authenticated','public.service_complete_member_onboarding_with_signup_notice(uuid,boolean)','execute')
  and not has_function_privilege('anon','public.service_complete_member_onboarding_with_signup_notice(uuid,boolean)','execute')
  and has_function_privilege('service_role','public.service_complete_member_onboarding_with_signup_notice(uuid,boolean)','execute')
  then 1 else 0 end as service_only;
set local role service_role;
select public.service_complete_member_onboarding_with_signup_notice(pg_temp.signup_uid(1),true) as first_claim \gset
select 1/case when (:'first_claim'::jsonb)->>'ok'='true' and (:'first_claim'::jsonb)->>'recipientNo'='01000000001'
  and public.service_complete_member_onboarding_with_signup_notice(pg_temp.signup_uid(1),true)->>'reason'='already_onboarded'
  then 1 else 0 end as single_signup;
select 1/case when public.service_complete_kakao_alimtalk_delivery((:'first_claim'::jsonb->>'deliveryId')::uuid,
  (:'first_claim'::jsonb->>'claimToken')::uuid,'sent','test-local',null) then 1 else 0 end as completed_once;
select 1/case when public.service_complete_member_onboarding_with_signup_notice(pg_temp.signup_uid(2),true)->>'reason'='unsupported_number'
  and public.service_complete_member_onboarding_with_signup_notice(pg_temp.signup_uid(3),false)->>'reason'='no_verified_phone'
  then 1 else 0 end as ineligible_numbers;
select public.service_complete_member_onboarding_v2(pg_temp.signup_uid(4),true);
select 1/case when public.service_complete_member_onboarding_with_signup_notice(pg_temp.signup_uid(4),true)->>'reason'='already_onboarded'
  then 1 else 0 end as no_backfill;
select public.service_complete_member_onboarding_with_signup_notice(pg_temp.signup_uid(5),true) as lost_ack \gset
select public.service_complete_kakao_alimtalk_delivery((:'lost_ack'::jsonb->>'deliveryId')::uuid,
  (:'lost_ack'::jsonb->>'claimToken')::uuid,'unknown',null,'provider_timeout');
select 1/case when public.service_complete_member_onboarding_with_signup_notice(pg_temp.signup_uid(5),true)->>'reason'='already_onboarded'
  then 1 else 0 end as no_duplicate_after_timeout;
reset role;
select 1/case when (select count(*)=2 and bool_and(order_id is null and shipment_id is null)
 from private.kakao_alimtalk_deliveries where recipient_user_id::text like 'a5a90000-%')
 and (select count(*)=5 from public.profiles where id::text like 'a5a90000-%' and onboarded_at is not null)
 then 1 else 0 end as signup_and_ledger;
rollback;
