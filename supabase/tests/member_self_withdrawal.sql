\set ON_ERROR_STOP on
begin;

-- ============================================================================
-- ICONS · 고객 직접 회원 탈퇴(30일 유예·철회, 20261202200000 · ADR-0054)
--
-- 이 스모크가 DB 안에 고정하는 것:
--   · 봉인: 고객 RPC 3개는 authenticated만, service_* 7개는 service_role만, 새 어드민 RPC 2개는 authenticated(platform.manage 가드·계약 등록),
--     새 표 3개는 RLS·직접 권한 없음, 내부 헬퍼는 어느 API 롤에도 없음
--   · 신청: 최근 세션이 아니면 member_withdrawal_reauthentication_required, 운영 권한이면 member_withdrawal_request_blocked,
--     진행 중 주문은 신청을 막지 않는다. 예정은 30일 뒤, 같은 회원의 재제출은 replayed, 다른 회원이 같은 키를 쓰면 거절.
--     광고 수신 동의를 원장(source member_withdrawal)과 프로필에서 철회하고, 사유는 회원과 연결하지 않고 집계한다
--   · 유예 중: 새 주문(public.orders insert)과 견적 관문이 member_withdrawal_scheduled로 막히고, 정지는 되지 않는다
--   · 철회: 예정을 지우고 감사한다. 없으면 member_withdrawal_not_scheduled. 광고 동의는 되살리지 않는다
--   · 예정일 처리: 예정일 전 not_due, 진행 중 거래가 있으면 blocked(검사 시각 기록, 1시간 동안 목록에서 빠짐),
--     없으면 basis 'self'로 처리(처리자 없음, 정지 사유·감사, 예정 행 삭제, 카카오 회원번호 보관, 이메일은 3일 보관)
--   · 후속: 재로그인 차단 확인·카카오 연결 끊기 실패/성공·7일 지난 회원번호 삭제·완료 메일 표시(한 번)
--   · 운영자: 탈퇴 예정 회원을 문의 근거로 즉시 처리하면 예정 행이 지워지고, 상태 배지·사유 집계를 읽는다
-- ============================================================================

select 1/case when (
  (select bool_and(has_function_privilege('authenticated', p, 'execute') and not has_function_privilege('anon', p, 'execute')
      and not has_function_privilege('service_role', p, 'execute'))
    from unnest(array['public.preview_my_member_withdrawal()'::regprocedure,
      'public.request_my_member_withdrawal(uuid,text)'::regprocedure,
      'public.cancel_my_member_withdrawal()'::regprocedure,
      'public.admin_member_withdrawal_states(uuid[])'::regprocedure,
      'public.admin_member_withdrawal_reason_summary(integer)'::regprocedure]) p)
  and (select bool_and(has_function_privilege('service_role', p, 'execute') and not has_function_privilege('anon', p, 'execute')
      and not has_function_privilege('authenticated', p, 'execute'))
    from unnest(array['public.service_list_due_member_withdrawals(integer)'::regprocedure,
      'public.service_process_due_member_withdrawal(uuid)'::regprocedure,
      'public.service_member_withdrawal_followups(integer)'::regprocedure,
      'public.service_confirm_member_withdrawal_signin_block(uuid)'::regprocedure,
      'public.service_member_withdrawal_avatar_prefix(uuid)'::regprocedure,
      'public.service_confirm_member_withdrawal_avatar_erased(uuid)'::regprocedure,
      'public.service_finish_member_withdrawal_kakao_unlink(uuid,text,boolean,text)'::regprocedure,
      'public.service_mark_member_withdrawal_completion_notice(uuid)'::regprocedure]) p)
  and (select bool_and(not has_function_privilege(r, p, 'execute'))
    from unnest(array['anon', 'authenticated', 'service_role']) r,
      unnest(array['private.member_withdrawal_blocker_groups(uuid)'::regprocedure,
        'private.suspend_withdrawing_member(uuid)'::regprocedure,
        'private.guard_withdrawal_scheduled_order()'::regprocedure]) p)
  and (select bool_and(c.relrowsecurity) from pg_class c where c.oid in ('private.member_withdrawal_requests'::regclass,
    'private.member_withdrawal_reason_tallies'::regclass, 'private.member_withdrawal_kakao_unlinks'::regclass))
  and (select bool_and(not has_table_privilege(r, t, 'select,insert,update,delete'))
    from unnest(array['anon', 'authenticated', 'service_role']) r,
      unnest(array['private.member_withdrawal_requests', 'private.member_withdrawal_reason_tallies',
        'private.member_withdrawal_kakao_unlinks']) t)
  and (select count(*) from private.operator_rpc_contracts where capability = 'platform.manage' and guard_kind = 'read'
    and signature in ('public.admin_member_withdrawal_states(uuid[])', 'public.admin_member_withdrawal_reason_summary(integer)')) = 2
  and exists (select 1 from pg_trigger where tgrelid = 'public.orders'::regclass and tgname = 'trg_orders_withdrawal_scheduled')
  and exists (select 1 from pg_trigger where tgrelid = 'public.ticket_orders'::regclass and tgname = 'trg_ticket_orders_withdrawal_scheduled')
  and (select pg_get_constraintdef(oid) like '%member_withdrawal_completed%' from pg_constraint
    where conrelid = 'public.email_deliveries'::regclass and conname = 'email_deliveries_template_check')
  and pg_get_functiondef('public.claim_email_delivery(text,text,text,text,interval)'::regprocedure) like '%member_withdrawal_requested%'
  and to_regproc('pg_temp.self_withdrawal_patch') is null
) then 1 else 0 end as assert_sealed_acl_and_contracts;

-- ---------------------------------------------------------------------------
-- 픽스처(합성 값)
-- ---------------------------------------------------------------------------
create function pg_temp.expect_error(statement text, expected text) returns void language plpgsql as $$
begin
  begin execute statement; exception when others then
    if position(expected in sqlerrm) > 0 then return; end if;
    raise;
  end;
  raise exception 'Expected error: % (statement %)', expected, statement;
end $$;
create function pg_temp.uid(n integer) returns uuid language sql immutable as $$
  select ('a5e10000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.sid(n integer) returns uuid language sql immutable as $$
  select ('a5e15e55-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
-- p 회원으로, 세션 s(없으면 세션 없음)를 들고 부른다.
create function pg_temp.as_member(p uuid, s uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(p::text, ''), true);
  perform set_config('request.jwt.claims', case when p is null then '' else (jsonb_build_object('sub', p, 'role', 'authenticated')
    || case when s is null then '{}'::jsonb else jsonb_build_object('session_id', s) end)::text end, true);
end $$;

-- 1: 운영자(계정 주매니저), 2: 탈퇴 신청 회원, 3: 결제완료 주문이 있는 회원, 4: staff 역할 회원, 5: 오래된 세션 회원,
-- 6: 탈퇴 예정 중 문의로 즉시 처리되는 회원, 7: 다른 회원
insert into auth.users(id, aud, role, email, email_confirmed_at, raw_app_meta_data, raw_user_meta_data)
select pg_temp.uid(n), 'authenticated', 'authenticated', 'self-withdrawal-' || n || '@example.test', now(), '{}', '{}'
from generate_series(1, 7) n;
update public.profiles
set nickname = 'TEST 본인 탈퇴 ' || right(id::text, 1), birth_date = '1990-01-01', onboarded_at = now(),
  consents = '{"terms":true,"privacy":true,"marketing":true}'::jsonb,
  role = case when id = pg_temp.uid(1) then 'admin'::public.user_role
    when id = pg_temp.uid(4) then 'staff'::public.user_role else 'user'::public.user_role end
where id in (select pg_temp.uid(n) from generate_series(1, 7) n);
insert into private.operator_memberships(profile_id, manager_role) values (pg_temp.uid(1), 'primary');
update private.operator_access_state set configured = true where id;
select private.write_customer_marketing_consent(pg_temp.uid(n), 'email', true, 'marketing-channels-v1', 'onboarding',
  clock_timestamp() - interval '1 day') from unnest(array[2, 7]) n;
-- 회원 2는 카카오 로그인 연결이 있다(처리 때 카카오 회원번호를 남긴다).
insert into auth.identities(id, user_id, provider, provider_id, identity_data, created_at, updated_at)
values (gen_random_uuid(), pg_temp.uid(2), 'kakao', '900000000002', jsonb_build_object('sub', '900000000002'), now(), now());
insert into auth.sessions(id, user_id, created_at, updated_at) values
  (pg_temp.sid(2), pg_temp.uid(2), now(), now()),
  (pg_temp.sid(3), pg_temp.uid(3), now(), now()),
  (pg_temp.sid(4), pg_temp.uid(4), now(), now()),
  (pg_temp.sid(5), pg_temp.uid(5), now() - interval '2 hours', now()),
  (pg_temp.sid(6), pg_temp.uid(6), now(), now());

-- 회원 3: 결제완료 주문(진행 중 의무 — 신청은 받고 처리는 기다린다).
set local session_replication_role = replica;
insert into public.orders(user_id, total, order_number, status) values (pg_temp.uid(3), 10000, '2026120219990301', 'paid');
set local session_replication_role = origin;

insert into public.inquiries(user_id, category, title) values (pg_temp.uid(6), 'account', '바로 탈퇴하고 싶어요');
select max(reference) as ref6 from public.inquiries where user_id = pg_temp.uid(6) \gset

-- ---------------------------------------------------------------------------
-- 신청 조건
-- ---------------------------------------------------------------------------
select pg_temp.as_member(null, null);
set local role authenticated;
select pg_temp.expect_error('select public.preview_my_member_withdrawal()', 'auth_required');
reset role;

-- 오래된 세션(2시간 전 로그인)은 다시 로그인해야 한다. 미리보기는 recentAuth=false.
select pg_temp.as_member(pg_temp.uid(5), pg_temp.sid(5));
set local role authenticated;
select 1/case when (public.preview_my_member_withdrawal()->>'recentAuth')::boolean = false then 1 else 0 end as stale_session_preview;
select pg_temp.expect_error(format('select public.request_my_member_withdrawal(%L, null)', gen_random_uuid()),
  'member_withdrawal_reauthentication_required');
reset role;

-- 운영 권한(staff 역할)은 신청을 막는다.
select pg_temp.as_member(pg_temp.uid(4), pg_temp.sid(4));
set local role authenticated;
select 1/case when public.preview_my_member_withdrawal()->'requestBlockers' @> '[{"code":"staff_handover"}]' then 1 else 0 end as staff_preview;
select pg_temp.expect_error(format('select public.request_my_member_withdrawal(%L, null)', gen_random_uuid()),
  'member_withdrawal_request_blocked');
select pg_temp.expect_error(format('select public.request_my_member_withdrawal(%L, %L)', gen_random_uuid(), 'free text'),
  'invalid_member_withdrawal_request');
reset role;

-- 회원 2: 미리보기(없음·최근 세션) → 신청.
select pg_temp.as_member(pg_temp.uid(2), pg_temp.sid(2));
set local role authenticated;
select 1/case when p->>'state' = 'none' and (p->>'recentAuth')::boolean and p->'requestBlockers' = '[]'::jsonb
  and p->'pendingBlockers' = '[]'::jsonb and p->'losses' ? 'storeCredit' and p->'losses' ? 'coupons' and p->'losses' ? 'coins'
  and p->'requestedAt' = 'null'::jsonb then 1 else 0 end as preview_none
from (select public.preview_my_member_withdrawal() p) x;
select public.request_my_member_withdrawal('a5e1ae00-0000-4000-8000-000000000201', 'price') as first_request \gset
reset role;
select 1/case when (:'first_request'::jsonb->>'replayed')::boolean = false
  and (:'first_request'::jsonb->>'marketingConsentsWithdrawn')::integer = 1
  and r.scheduled_for = r.requested_at + interval '30 days'
  -- 사유는 회원과 연결된 예정 표에 두지 않는다(집계표에만).
  and not exists (select 1 from information_schema.columns where table_schema = 'private'
    and table_name = 'member_withdrawal_requests' and column_name = 'reason')
  and (select p.suspended_at is null and p.consents->>'marketing' = 'false' from public.profiles p where p.id = pg_temp.uid(2))
  and (select not c.agreed and c.source = 'member_withdrawal' from private.customer_marketing_consents c
    where c.user_id = pg_temp.uid(2) and c.channel = 'email')
  and (select c.agreed from private.customer_marketing_consents c where c.user_id = pg_temp.uid(7) and c.channel = 'email')
  and (select count(*) from private.member_withdrawal_reason_tallies where reason = 'price') >= 1
  and not exists (select 1 from information_schema.columns where table_schema = 'private'
    and table_name = 'member_withdrawal_reason_tallies' and column_name = 'user_id')
  and (select count(*) from public.audit_log where action = 'member.withdrawal.requested'
    and target = 'profile:' || pg_temp.uid(2)::text and actor_id = pg_temp.uid(2)) = 1
  then 1 else 0 end as request_scheduled_and_marketing_withdrawn
from private.member_withdrawal_requests r where r.user_id = pg_temp.uid(2);

-- 같은 회원의 재제출은 replayed(같은 키·다른 키 모두 같은 예정), 다른 회원이 같은 키를 쓰면 거절.
select pg_temp.as_member(pg_temp.uid(2), pg_temp.sid(2));
set local role authenticated;
select 1/case when (public.request_my_member_withdrawal('a5e1ae00-0000-4000-8000-000000000201', null)->>'replayed')::boolean
  and (public.request_my_member_withdrawal(gen_random_uuid(), null)->>'replayed')::boolean
  and public.preview_my_member_withdrawal()->>'state' = 'scheduled' then 1 else 0 end as request_replayed;
reset role;
select pg_temp.as_member(pg_temp.uid(3), pg_temp.sid(3));
set local role authenticated;
select pg_temp.expect_error($s$select public.request_my_member_withdrawal('a5e1ae00-0000-4000-8000-000000000201', null)$s$,
  'member_withdrawal_request_key_conflict');
-- 진행 중 주문은 신청을 막지 않고 처리를 기다리게 한다.
select 1/case when public.preview_my_member_withdrawal()->'pendingBlockers' @> '[{"code":"active_order"}]'
  and public.preview_my_member_withdrawal()->'requestBlockers' = '[]'::jsonb then 1 else 0 end as active_order_is_pending_only;
select public.request_my_member_withdrawal(gen_random_uuid(), null);
reset role;

-- ---------------------------------------------------------------------------
-- 유예 중: 새 주문·견적 관문 차단, 정지 안 됨
-- ---------------------------------------------------------------------------
select pg_temp.expect_error(format($s$insert into public.orders(user_id, total, status) values (%L, 10000, 'pending')$s$,
  pg_temp.uid(2)), 'member_withdrawal_scheduled');
select pg_temp.expect_error(format('select private.assert_goods_transaction_actor(%L)', pg_temp.uid(2)), 'member_withdrawal_scheduled');

-- ---------------------------------------------------------------------------
-- 철회
-- ---------------------------------------------------------------------------
select pg_temp.as_member(pg_temp.uid(2), pg_temp.sid(2));
set local role authenticated;
select 1/case when public.cancel_my_member_withdrawal()->>'status' = 'none' then 1 else 0 end as cancelled;
select 1/case when public.preview_my_member_withdrawal()->>'state' = 'none' then 1 else 0 end as cancelled_preview;
select pg_temp.expect_error('select public.cancel_my_member_withdrawal()', 'member_withdrawal_not_scheduled');
reset role;
select 1/case when not exists (select 1 from private.member_withdrawal_requests where user_id = pg_temp.uid(2))
  and (select count(*) from public.audit_log where action = 'member.withdrawal.cancelled' and target = 'profile:' || pg_temp.uid(2)::text) = 1
  -- 광고 동의는 되살리지 않는다.
  and (select not c.agreed from private.customer_marketing_consents c where c.user_id = pg_temp.uid(2) and c.channel = 'email')
  then 1 else 0 end as cancel_recorded;
do $$ begin
  begin
    perform private.assert_goods_transaction_actor(pg_temp.uid(2));
  exception when others then
    if position('member_withdrawal_scheduled' in sqlerrm) > 0 then raise exception 'cancelled member is still blocked'; end if;
  end;
end $$;

-- 다시 신청(회원 2·6).
select pg_temp.as_member(pg_temp.uid(2), pg_temp.sid(2));
set local role authenticated;
select public.request_my_member_withdrawal(gen_random_uuid(), 'other');
reset role;
select pg_temp.as_member(pg_temp.uid(6), pg_temp.sid(6));
set local role authenticated;
select public.request_my_member_withdrawal(gen_random_uuid(), null);
reset role;

-- ---------------------------------------------------------------------------
-- 예정일 처리
-- ---------------------------------------------------------------------------
set local role service_role;
select 1/case when public.service_process_due_member_withdrawal(pg_temp.uid(2))->>'status' = 'not_due'
  and pg_temp.uid(2) <> all(public.service_list_due_member_withdrawals(100)) then 1 else 0 end as not_due_yet;
reset role;
update private.member_withdrawal_requests set requested_at = now() - interval '31 days', scheduled_for = now() - interval '1 day'
where user_id in (pg_temp.uid(2), pg_temp.uid(3));
set local role service_role;
select 1/case when array[pg_temp.uid(2), pg_temp.uid(3)] <@ public.service_list_due_member_withdrawals(100) then 1 else 0 end as due_listed;
select public.service_process_due_member_withdrawal(pg_temp.uid(3)) as blocked3 \gset
select 1/case when :'blocked3'::jsonb->>'status' = 'blocked' and :'blocked3'::jsonb->'blockers' @> '[{"code":"active_order"}]'
  and pg_temp.uid(3) <> all(public.service_list_due_member_withdrawals(100)) then 1 else 0 end as blocked_waits;
select public.service_process_due_member_withdrawal(pg_temp.uid(2)) as processed2 \gset
reset role;
select 1/case when :'processed2'::jsonb->>'status' = 'processed'
  and w.basis = 'self' and w.processed_by is null and w.inquiry_reference is null and w.kakao_unlink_event_id is null
  and w.email_erased_at is null
  and (select p.suspended_at is not null and p.suspension_reason = '탈퇴 처리 · 본인 탈퇴 신청' from public.profiles p where p.id = pg_temp.uid(2))
  and (select p.email is not null from public.profiles p where p.id = pg_temp.uid(2))
  and not exists (select 1 from private.member_withdrawal_requests where user_id = pg_temp.uid(2))
  and not exists (select 1 from auth.sessions where user_id = pg_temp.uid(2))
  and not exists (select 1 from auth.identities where user_id = pg_temp.uid(2))
  and (select array_agg(provider_id) from private.member_withdrawal_kakao_unlinks where user_id = pg_temp.uid(2)) = array['900000000002']
  and (select count(*) from public.audit_log where action = 'admin.member.withdrawal_processed' and target = 'profile:' || pg_temp.uid(2)::text
    and actor_id is null and diff->>'basis' = 'self' and not diff ? 'kakaoUnlinkReason') = 1
  and (select count(*) from public.audit_log where action = 'admin.member.suspended' and target = 'profile:' || pg_temp.uid(2)::text
    and actor_id is null and diff->>'basis' = 'self') = 1
  and private.member_withdrawal_document(pg_temp.uid(2))->>'basis' = 'self'
  then 1 else 0 end as processed_self
from private.member_withdrawal_processings w where w.user_id = pg_temp.uid(2);

-- 처리된 회원은 미리보기·신청·철회가 모두 거절된다.
select pg_temp.as_member(pg_temp.uid(2), pg_temp.sid(2));
set local role authenticated;
select pg_temp.expect_error('select public.preview_my_member_withdrawal()', 'member_withdrawal_already_processed');
select pg_temp.expect_error(format('select public.request_my_member_withdrawal(%L, null)', gen_random_uuid()), 'member_withdrawal_already_processed');
select pg_temp.expect_error('select public.cancel_my_member_withdrawal()', 'member_withdrawal_already_processed');
reset role;

-- 진행 중 거래가 끝나면 다음 실행에 처리된다.
set local session_replication_role = replica;
update public.orders set status = 'delivered' where user_id = pg_temp.uid(3);
set local session_replication_role = origin;
update private.member_withdrawal_requests set last_checked_at = now() - interval '2 hours' where user_id = pg_temp.uid(3);
set local role service_role;
select 1/case when public.service_process_due_member_withdrawal(pg_temp.uid(3))->>'status' = 'processed' then 1 else 0 end as processed_after_order;
reset role;

-- ---------------------------------------------------------------------------
-- 후속(앱 cron)
-- ---------------------------------------------------------------------------
set local role service_role;
select public.service_member_withdrawal_followups(100) as followups \gset
reset role;
select 1/case when exists (select 1 from jsonb_array_elements(:'followups'::jsonb) f
    where f->>'userId' = pg_temp.uid(2)::text and (f->>'signinBlockPending')::boolean
      and f->'kakaoUserIds' = '["900000000002"]'::jsonb and f->>'completionNotice' = 'self-withdrawal-2@example.test')
  then 1 else 0 end as followups_listed;

set local role service_role;
select pg_temp.expect_error(format('select public.service_confirm_member_withdrawal_signin_block(%L)', pg_temp.uid(2)), 'member_withdrawal_signin_not_blocked');
reset role;
update auth.users set banned_until = now() + interval '100 years' where id = pg_temp.uid(2);
set local role service_role;
select 1/case when public.service_confirm_member_withdrawal_signin_block(pg_temp.uid(2)) then 1 else 0 end as signin_block_confirmed;
select 1/case when not public.service_confirm_member_withdrawal_signin_block(pg_temp.uid(2)) then 1 else 0 end as signin_block_once;
-- 카카오 연결 끊기: 실패하면 미루고(목록에서 빠짐), 성공하면 회원번호를 지운다.
select 1/case when not public.service_finish_member_withdrawal_kakao_unlink(pg_temp.uid(2), '900000000002', false, 'http_error')
  then 1 else 0 end as kakao_failed;
select 1/case when not exists (select 1 from jsonb_array_elements(public.service_member_withdrawal_followups(100)) f
    where f->>'userId' = pg_temp.uid(2)::text and f->'kakaoUserIds' <> '[]'::jsonb) then 1 else 0 end as kakao_backoff;
reset role;
select 1/case when (select attempts = 1 and next_attempt_at > now() and last_error = 'http_error' from private.member_withdrawal_kakao_unlinks
  where user_id = pg_temp.uid(2)) then 1 else 0 end as kakao_attempt_recorded;
set local role service_role;
select 1/case when public.service_finish_member_withdrawal_kakao_unlink(pg_temp.uid(2), '900000000002', true, null)
  then 1 else 0 end as kakao_unlinked;
select 1/case when public.service_mark_member_withdrawal_completion_notice(pg_temp.uid(2)) then 1 else 0 end as notice_marked;
select 1/case when not public.service_mark_member_withdrawal_completion_notice(pg_temp.uid(2)) then 1 else 0 end as notice_marked_once;
reset role;
select 1/case when not exists (select 1 from private.member_withdrawal_kakao_unlinks where user_id = pg_temp.uid(2))
  and (select count(*) from public.audit_log where action = 'member.withdrawal.kakao_unlinked' and target = 'profile:' || pg_temp.uid(2)::text) = 1
  and (select completion_notice_at is not null from private.member_withdrawal_processings where user_id = pg_temp.uid(2))
  then 1 else 0 end as followups_recorded;
-- 7일 넘게 끊지 못한 회원번호는 followups가 지운다(번호 원문 없이 감사).
insert into private.member_withdrawal_kakao_unlinks(user_id, provider_id, created_at, attempts)
values (pg_temp.uid(3), '900000000003', now() - interval '8 days', 9);
set local role service_role;
select public.service_member_withdrawal_followups(100) is not null;
reset role;
select 1/case when not exists (select 1 from private.member_withdrawal_kakao_unlinks where user_id = pg_temp.uid(3))
  and (select count(*) from public.audit_log where action = 'member.withdrawal.kakao_unlink_abandoned'
    and target = 'profile:' || pg_temp.uid(3)::text and not diff::text like '%900000000003%') = 1 then 1 else 0 end as kakao_abandoned;

-- ---------------------------------------------------------------------------
-- 운영자
-- ---------------------------------------------------------------------------
select pg_temp.as_member(pg_temp.uid(1), null);
set local role authenticated;
select 1/case when public.admin_member_withdrawal_states(array[pg_temp.uid(2), pg_temp.uid(6), pg_temp.uid(7)])
  = jsonb_build_object(pg_temp.uid(2)::text, 'processed', pg_temp.uid(6)::text, 'scheduled') then 1 else 0 end as admin_states;
select 1/case when (s->>'requests')::integer >= 4 and (s->>'scheduled')::integer >= 1
  and s->'reasons' @> '[{"reason":"price"}]' and s->'reasons' @> '[{"reason":"none"}]' then 1 else 0 end as admin_reason_summary
from (select public.admin_member_withdrawal_reason_summary(30) s) x;
select 1/case when (public.admin_member_withdrawal_status(pg_temp.uid(6))->'request'->>'scheduledFor') is not null then 1 else 0 end as admin_sees_request;
-- 탈퇴 예정 회원을 문의 근거로 즉시 처리하면 예정이 함께 끝난다.
select 1/case when public.admin_process_member_withdrawal(pg_temp.uid(6), :ref6, '즉시 탈퇴 요청')->>'status' = 'processed' then 1 else 0 end as admin_processed;
reset role;
select 1/case when not exists (select 1 from private.member_withdrawal_requests where user_id = pg_temp.uid(6))
  and (select basis = 'inquiry' from private.member_withdrawal_processings where user_id = pg_temp.uid(6)) then 1 else 0 end as admin_cleared_request;

select pg_temp.as_member(pg_temp.uid(7), null);
set local role authenticated;
select pg_temp.expect_error(format('select public.admin_member_withdrawal_states(array[%L]::uuid[])', pg_temp.uid(2)), 'operator_capability_required');
select pg_temp.expect_error('select public.admin_member_withdrawal_reason_summary(30)', 'operator_capability_required');
reset role;

rollback;
