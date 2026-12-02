-- 고객 직접 회원 탈퇴(30일 유예·철회) — ADR-0054, 2026-12-02 사용자 결정.
--
-- 1) 고객이 설정 > 회원 탈퇴에서 직접 신청한다(최근 10분 안에 로그인한 현재 세션, 운영 권한·정기배송이 없을 것).
--    신청하면 '탈퇴 예정'(private.member_withdrawal_requests)이 되고 광고 수신 동의를 바로 철회한다. 정지하지 않는다 —
--    유예 동안 로그인·주문 조회·취소·반품·교환·문의·거래 안내는 그대로이고 새 주문(상품·티켓)만 막는다(주문 표 BEFORE INSERT).
--    옛 #137 Phase 1 fence(account_action_fences)는 쓰지 않는다: 그 fence는 다운로드·알림톡·문자·반품비 조회까지 막는 '삭제 직전 동결'이다.
-- 2) 30일 안에는 언제든 철회한다(예정 행 삭제). 광고 수신 동의는 되살리지 않는다.
-- 3) 예정일이 지나면 앱 cron(/api/cron/member-withdrawals)이 service_process_due_member_withdrawal로 기존 처리 본체
--    private.process_member_withdrawal을 basis 'self'로 부른다. 진행 중 거래가 남아 있으면 처리하지 않고 다음 실행에 다시 본다.
--    운영자가 문의·카카오 근거로 먼저 처리해도 처리 본체가 예정 행을 지운다.
-- 4) 처리 뒤 앱 cron이 후속을 마무리한다: 재로그인 차단(Auth ban) 확인, 프로필 사진 삭제 확인, 카카오 쪽 연결 끊기, 완료 안내 메일.
--    어드민 처리분의 미완료 후속도 같은 cron이 다시 시도한다.

begin;

-- 앵커 치환 헬퍼(이 migration 전용 이름 — CLI는 migration 전체를 한 연결로 적용한다). 앵커가 정확히 1번이 아니면 멈춘다.
create function pg_temp.self_withdrawal_patch(p_function regprocedure, p_anchor text, p_replacement text)
returns void language plpgsql as $$
declare v_definition text := pg_catalog.pg_get_functiondef(p_function); v_found integer;
begin
  v_found := (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, p_anchor, ''))) / pg_catalog.length(p_anchor);
  if v_found <> 1 then
    raise exception 'self_withdrawal_patch_anchor_changed: % (% matches, expected 1)', p_function, v_found;
  end if;
  execute pg_catalog.replace(v_definition, p_anchor, p_replacement);
end $$;

-- 1. 저장소 ----------------------------------------------------------------------------------------------------------

-- 탈퇴 예정. 회원당 하나. 처리되거나 철회하면 지운다.
create table private.member_withdrawal_requests (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  request_key uuid not null unique,
  requested_at timestamptz not null default pg_catalog.clock_timestamp(),
  scheduled_for timestamptz not null,
  -- 사유는 여기 두지 않는다(회원과 연결하지 않는 집계표에만, 방침 제3조).
  last_checked_at timestamptz,
  last_blockers jsonb not null default '[]'::jsonb check (pg_catalog.jsonb_typeof(last_blockers) = 'array'),
  -- 예정일 처리가 예외로 끝났을 때의 SQLSTATE(1시간 뒤 다시 본다). 성공·보류면 비운다.
  last_error text check (last_error is null or pg_catalog.char_length(last_error) <= 16),
  constraint member_withdrawal_requests_schedule check (scheduled_for > requested_at)
);
alter table private.member_withdrawal_requests enable row level security;
revoke all on table private.member_withdrawal_requests from public, anon, authenticated, service_role;
create index member_withdrawal_requests_due on private.member_withdrawal_requests (scheduled_for);
comment on table private.member_withdrawal_requests is
  '고객이 직접 신청한 탈퇴의 예정(30일 유예). 처리되거나 철회하면 지운다. 유예 중에는 새 주문만 막는다 — ADR-0054.';

-- 탈퇴 신청 사유 집계. 회원과 연결하지 않는다(철회해도 남는 통계). reason null은 '고르지 않음'.
create table private.member_withdrawal_reason_tallies (
  id bigint generated always as identity primary key,
  reason text check (reason is null or reason in
    ('no_products', 'price', 'delivery', 'usability', 'privacy', 'other_account', 'not_using', 'other')),
  requested_on date not null
);
alter table private.member_withdrawal_reason_tallies enable row level security;
revoke all on table private.member_withdrawal_reason_tallies from public, anon, authenticated, service_role;
create index member_withdrawal_reason_tallies_day on private.member_withdrawal_reason_tallies (requested_on);

-- 카카오 쪽 '연결 끊기' 대기. 처리 본체가 로그인 연결을 지우기 전에 카카오 회원번호를 담고, 앱 cron이 끊으면 지운다.
-- 끊지 못해도 7일 뒤에는 지운다(방침 제3조). 카카오 근거 처리는 이미 끊겨 담지 않는다.
create table private.member_withdrawal_kakao_unlinks (
  user_id uuid not null references public.profiles(id) on delete cascade,
  provider_id text not null check (provider_id ~ '^[1-9][0-9]{0,19}$'),
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  attempts integer not null default 0 check (attempts >= 0),
  next_attempt_at timestamptz not null default pg_catalog.clock_timestamp(),
  last_error text check (last_error is null or pg_catalog.char_length(last_error) <= 64),
  primary key (user_id, provider_id)
);
alter table private.member_withdrawal_kakao_unlinks enable row level security;
revoke all on table private.member_withdrawal_kakao_unlinks from public, anon, authenticated, service_role;

alter table private.member_withdrawal_processings drop constraint member_withdrawal_processings_basis_check;
alter table private.member_withdrawal_processings add constraint member_withdrawal_processings_basis_check
  check (basis = any (array['inquiry', 'kakao_unlink', 'self']));
-- 'self'는 두 근거가 모두 null이다(기존 basis_evidence 제약이 그대로 강제한다).
alter table private.member_withdrawal_processings add column completion_notice_at timestamptz;
-- 앱 cron 후속(재로그인 차단·사진 삭제·카카오·완료 메일)의 재시도 간격. 목록에 내줄 때마다 늘린다(10분부터 두 배, 최대 12시간).
alter table private.member_withdrawal_processings add column followup_attempts integer not null default 0 check (followup_attempts >= 0);
alter table private.member_withdrawal_processings add column followup_next_at timestamptz;
alter table private.member_withdrawal_processings add constraint member_withdrawal_processings_completion_notice
  check (completion_notice_at is null or (basis = 'self' and completion_notice_at >= processed_at));
comment on table private.member_withdrawal_processings is
  '회원 탈퇴 처리 기록 — 1:1 문의(basis inquiry, admin_process_member_withdrawal), 카카오계정 탈퇴 알림(basis kakao_unlink, admin_process_kakao_unlink_withdrawal), 고객 직접 신청의 예정일 처리(basis self, service_process_due_member_withdrawal). 처리 때 보존 근거 없는 개인정보·로그인 연결을 지우고, 이메일 원문은 카카오 근거면 처리 때·그 밖은 3일 뒤(email_erased_at) 정리 잡이 지운다. 남는 항목과 근거는 docs/account-deletion-retention-policy.md §5.';

-- 2. 내부 헬퍼 -------------------------------------------------------------------------------------------------------

-- 신청을 막는 사유(운영 권한·정기배송)와 처리를 기다리게 하는 사유(진행 중 거래)를 나눈다. 판정은 처리 본체와 같은
-- private.account_deletion_blockers에 운영자 소속(매니저 역할)을 더한 것이다.
create function private.member_withdrawal_blocker_groups(p_user uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare all_blockers jsonb := private.account_deletion_blockers(p_user);
begin
  if exists (select 1 from private.operator_memberships m where m.profile_id = p_user)
    and not all_blockers @> '[{"code":"staff_handover"}]'::jsonb then
    all_blockers := all_blockers || jsonb_build_array(jsonb_build_object('code', 'staff_handover', 'count', 1, 'path', '/settings'));
  end if;
  return jsonb_build_object(
    'request', coalesce((select jsonb_agg(b) from jsonb_array_elements(all_blockers) b
      where b->>'code' in ('staff_handover', 'subscription_active', 'subscription_payment_pending',
        'billing_registration_pending', 'billing_card_cleanup')), '[]'::jsonb),
    'pending', coalesce((select jsonb_agg(b) from jsonb_array_elements(all_blockers) b
      where b->>'code' not in ('staff_handover', 'subscription_active', 'subscription_payment_pending',
        'billing_registration_pending', 'billing_card_cleanup')), '[]'::jsonb));
end $$;
alter function private.member_withdrawal_blocker_groups(uuid) owner to postgres;
revoke all on function private.member_withdrawal_blocker_groups(uuid) from public, anon, authenticated, service_role;

-- 본인 탈퇴 처리의 정지. admin_suspend_user와 같은 효과(정지 시각·사유, 이미 정지면 사유 보존, 감사 admin.member.suspended)를
-- 운영자 없이 한다 — 처리 주체는 예정일 cron(service_role)이다.
create function private.suspend_withdrawing_member(p_target uuid) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare selected_suspended_at timestamptz; changed_at timestamptz;
begin
  select p.suspended_at into selected_suspended_at from public.profiles p where p.id = p_target for update;
  if not found then raise exception 'profile_not_found' using errcode = 'P0002'; end if;
  if selected_suspended_at is not null then
    return jsonb_build_object('profileId', p_target, 'changed', false, 'suspendedAt', selected_suspended_at);
  end if;
  changed_at := pg_catalog.clock_timestamp();
  update public.profiles set suspended_at = changed_at, suspension_reason = '탈퇴 처리 · 본인 탈퇴 신청' where id = p_target;
  insert into public.audit_log (actor_id, action, target, diff)
  values (null, 'admin.member.suspended', 'profile:' || p_target::text,
    jsonb_build_object('from', 'active', 'to', 'suspended', 'basis', 'self'));
  return jsonb_build_object('profileId', p_target, 'changed', true, 'suspendedAt', changed_at);
end $$;
alter function private.suspend_withdrawing_member(uuid) owner to postgres;
revoke all on function private.suspend_withdrawing_member(uuid) from public, anon, authenticated, service_role;

-- 3. 처리 본체: basis 'self' -------------------------------------------------------------------------------------------

select pg_temp.self_withdrawal_patch('private.process_member_withdrawal(uuid,uuid,text,bigint,text,text)'::regprocedure,
$a$  elsif p_basis = 'kakao_unlink' then$a$,
$r$  elsif p_basis = 'self' then
    -- 고객 직접 신청의 예정일 처리(service_process_due_member_withdrawal). 근거 칸은 둘 다 비고 처리자는 없다(시스템).
    if p_inquiry_reference is not null or p_kakao_event_id is not null or p_actor is not null then
      raise invalid_parameter_value using message = 'invalid_member_withdrawal';
    end if;
  elsif p_basis = 'kakao_unlink' then$r$);

select pg_temp.self_withdrawal_patch('private.process_member_withdrawal(uuid,uuid,text,bigint,text,text)'::regprocedure,
$a$  suspension := public.admin_suspend_user(p_target, pg_catalog.left(case when p_basis = 'inquiry'
    then '탈퇴 요청 처리 · 문의 #' || p_inquiry_reference::text || ' · ' || p_note
    else '탈퇴 처리 · 카카오계정 탈퇴 알림 · ' || p_note end, 200));$a$,
$r$  if p_basis = 'self' then
    suspension := private.suspend_withdrawing_member(p_target);
  else
    suspension := public.admin_suspend_user(p_target, pg_catalog.left(case when p_basis = 'inquiry'
      then '탈퇴 요청 처리 · 문의 #' || p_inquiry_reference::text || ' · ' || p_note
      else '탈퇴 처리 · 카카오계정 탈퇴 알림 · ' || p_note end, 200));
  end if;
  -- 고객이 직접 신청한 탈퇴 예정은 어느 근거로 처리하든 이 처리로 끝난다(운영자 즉시 처리·카카오 근거 포함, 20261202200000).
  delete from private.member_withdrawal_requests where user_id = p_target;$r$);

select pg_temp.self_withdrawal_patch('private.process_member_withdrawal(uuid,uuid,text,bigint,text,text)'::regprocedure,
$a$  perform private.block_withdrawn_member_signin(p_target, changed_at);$a$,
$r$  perform private.block_withdrawn_member_signin(p_target, changed_at);
  -- 카카오 쪽 '연결 끊기'(앱 cron)에 쓸 카카오 회원번호를 로그인 연결을 지우기 전에 남긴다. 카카오 근거는 이미 끊겼다(20261202200000).
  if p_basis <> 'kakao_unlink' then
    insert into private.member_withdrawal_kakao_unlinks (user_id, provider_id)
    select p_target, i.provider_id from auth.identities i
    where i.user_id = p_target and i.provider = 'kakao' and i.provider_id ~ '^[1-9][0-9]{0,19}$'
    on conflict do nothing;
  end if;$r$);

select pg_temp.self_withdrawal_patch('private.process_member_withdrawal(uuid,uuid,text,bigint,text,text)'::regprocedure,
$a$      else jsonb_build_object('basis', p_basis, 'kakaoUnlinkReason', kakao_event.reason, 'kakaoUnlinkEventAt', kakao_event.event_at) end$a$,
$r$      when p_basis = 'self' then jsonb_build_object('basis', p_basis)
      else jsonb_build_object('basis', p_basis, 'kakaoUnlinkReason', kakao_event.reason, 'kakaoUnlinkEventAt', kakao_event.event_at) end$r$);

-- 처리 상태 문서: 본인 신청 처리는 basis 'self', 처리 전이면 예정(request)을 더한다(어드민 고객 상세).
create or replace function private.member_withdrawal_document(p_user_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select jsonb_build_object('processed', true, 'processedAt', w.processed_at, 'inquiryReference', w.inquiry_reference,
       'signinBlocked', w.signin_blocked_at is not null, 'signinBlockedAt', w.signin_blocked_at,
       'avatarErasePending', w.avatar_erase_pending)
       || case when w.basis = 'kakao_unlink' then jsonb_build_object('basis', w.basis, 'kakaoUnlink', jsonb_build_object(
            'reason', e.reason, 'eventAt', e.event_at, 'accountClosed', private.kakao_unlink_closes_account(e.reason)))
          when w.basis = 'self' then jsonb_build_object('basis', w.basis)
          else '{}'::jsonb end
     from private.member_withdrawal_processings w
     left join private.kakao_unlink_events e on e.event_id = w.kakao_unlink_event_id
     where w.user_id = p_user_id),
    jsonb_build_object('processed', false, 'processedAt', null, 'inquiryReference', null,
      'signinBlocked', false, 'signinBlockedAt', null)
      || coalesce((select jsonb_build_object('kakaoUnlink', jsonb_build_object('reason', q.reason, 'eventAt', q.event_at,
           'accountClosed', private.kakao_unlink_closes_account(q.reason)))
         from private.kakao_unlink_withdrawal_queue q where q.user_id = p_user_id), '{}'::jsonb)
      || coalesce((select jsonb_build_object('request', jsonb_build_object('requestedAt', r.requested_at,
           'scheduledFor', r.scheduled_for, 'due', r.scheduled_for <= pg_catalog.now(),
           'blockers', private.member_withdrawal_blocker_groups(p_user_id)->'pending'))
         from private.member_withdrawal_requests r where r.user_id = p_user_id), '{}'::jsonb));
$$;

-- 4. 유예 중 새 주문 차단 ------------------------------------------------------------------------------------------------

-- 상품 주문은 새 결제 경로(place_goods_transaction)와 옛 경로(place_order_before_shipments)가 모두 public.orders에, 티켓은
-- public.ticket_orders에 넣는다. 그 자리(기존 정지·fence 트리거와 같은 곳)에서 막는다.
create function private.guard_withdrawal_scheduled_order() returns trigger
language plpgsql volatile security definer set search_path = '' as $$
begin
  if new.user_id is not null and exists (select 1 from private.member_withdrawal_requests r where r.user_id = new.user_id) then
    raise insufficient_privilege using message = 'member_withdrawal_scheduled';
  end if;
  return new;
end $$;
alter function private.guard_withdrawal_scheduled_order() owner to postgres;
revoke all on function private.guard_withdrawal_scheduled_order() from public, anon, authenticated, service_role;
create trigger trg_orders_withdrawal_scheduled before insert on public.orders
  for each row execute function private.guard_withdrawal_scheduled_order();
create trigger trg_ticket_orders_withdrawal_scheduled before insert on public.ticket_orders
  for each row execute function private.guard_withdrawal_scheduled_order();

-- 견적 단계(새 결제 경로)에서 먼저 알린다 — 결제 화면이 '탈퇴 신청 중'을 처음부터 보이게.
select pg_temp.self_withdrawal_patch('private.assert_goods_transaction_actor(uuid)'::regprocedure,
$a$begin
 if p_actor is null or private.is_account_write_fenced(p_actor) or not exists($a$,
$r$begin
 if p_actor is not null and exists(select 1 from private.member_withdrawal_requests r where r.user_id=p_actor) then
  raise insufficient_privilege using message='member_withdrawal_scheduled';end if;
 if p_actor is null or private.is_account_write_fenced(p_actor) or not exists($r$);

-- 5. 고객 RPC ------------------------------------------------------------------------------------------------------------

create function public.preview_my_member_withdrawal() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  uid uuid := (select auth.uid());
  groups jsonb;
  req private.member_withdrawal_requests;
begin
  if uid is null then raise exception 'auth_required' using errcode = '28000'; end if;
  if exists (select 1 from private.member_withdrawal_processings w where w.user_id = uid) then
    raise exception 'member_withdrawal_already_processed' using errcode = '55000';
  end if;
  groups := private.member_withdrawal_blocker_groups(uid);
  select * into req from private.member_withdrawal_requests r where r.user_id = uid;
  return jsonb_build_object(
    'state', case when req.user_id is null then 'none' else 'scheduled' end,
    'recentAuth', private.has_recent_account_authentication(uid),
    'requestBlockers', groups->'request',
    'pendingBlockers', groups->'pending',
    'losses', jsonb_build_object(
      'storeCredit', greatest(coalesce((private.store_credit_balance(uid)->>'available')::bigint, 0), 0),
      'coupons', (select pg_catalog.count(*) from public.user_coupons c where c.user_id = uid and c.status = 'active'
        and c.revoked_at is null and (c.expires_at is null or c.expires_at > pg_catalog.now())),
      'coins', greatest(coalesce((select b.balance from public.coin_balances b where b.user_id = uid), 0), 0)),
    'requestedAt', req.requested_at,
    'scheduledFor', req.scheduled_for,
    'due', coalesce(req.scheduled_for <= pg_catalog.now(), false));
end $$;
alter function public.preview_my_member_withdrawal() owner to postgres;
revoke all on function public.preview_my_member_withdrawal() from public, anon, authenticated, service_role;
grant execute on function public.preview_my_member_withdrawal() to authenticated;

create function public.request_my_member_withdrawal(p_request_key uuid, p_reason text default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  uid uuid := (select auth.uid());
  existing private.member_withdrawal_requests;
  groups jsonb;
  now_at timestamptz;
  scheduled timestamptz;
  consent record;
  withdrawn integer := 0;
begin
  if uid is null then raise exception 'auth_required' using errcode = '28000'; end if;
  if p_request_key is null or (p_reason is not null and p_reason not in
    ('no_products', 'price', 'delivery', 'usability', 'privacy', 'other_account', 'not_using', 'other')) then
    raise invalid_parameter_value using message = 'invalid_member_withdrawal_request';
  end if;
  -- 주문(lock_goods_transaction_actor)·예정일 처리(lock_operator_subjects)와 같은 회원 잠금으로 순서를 정한다.
  perform private.lock_account_action_subject(uid);
  if exists (select 1 from private.member_withdrawal_processings w where w.user_id = uid) then
    raise exception 'member_withdrawal_already_processed' using errcode = '55000';
  end if;
  select * into existing from private.member_withdrawal_requests r where r.user_id = uid for update;
  if found then
    return jsonb_build_object('status', 'scheduled', 'replayed', true,
      'requestedAt', existing.requested_at, 'scheduledFor', existing.scheduled_for);
  end if;
  if exists (select 1 from private.member_withdrawal_requests r where r.request_key = p_request_key) then
    raise unique_violation using message = 'member_withdrawal_request_key_conflict';
  end if;
  if not private.has_recent_account_authentication(uid) then
    raise insufficient_privilege using message = 'member_withdrawal_reauthentication_required';
  end if;
  groups := private.member_withdrawal_blocker_groups(uid);
  if groups->'request' <> '[]'::jsonb then
    raise check_violation using message = 'member_withdrawal_request_blocked', detail = (groups->'request')::text;
  end if;

  now_at := pg_catalog.clock_timestamp();
  scheduled := now_at + interval '30 days';
  insert into private.member_withdrawal_requests (user_id, request_key, requested_at, scheduled_for)
  values (uid, p_request_key, now_at, scheduled);
  insert into private.member_withdrawal_reason_tallies (reason, requested_on)
  values (p_reason, (now_at at time zone 'Asia/Seoul')::date);

  -- 광고 수신 동의 철회: 원장 먼저(처리 본체와 같은 순서 — 동기화 트리거는 같으면 아무것도 하지 않는다). 철회(취소)해도 되살리지 않는다.
  for consent in
    select c.channel, c.notice_version from private.customer_marketing_consents c
    where c.user_id = uid and c.agreed order by c.channel
  loop
    perform private.write_customer_marketing_consent(uid, consent.channel, false, consent.notice_version, 'member_withdrawal', now_at);
    withdrawn := withdrawn + 1;
  end loop;
  update public.profiles set consents = jsonb_set(coalesce(consents, '{}'::jsonb), '{marketing}', 'false'::jsonb, true)
  where id = uid and consents->'marketing' is distinct from 'false'::jsonb;

  insert into public.audit_log (actor_id, action, target, diff)
  values (uid, 'member.withdrawal.requested', 'profile:' || uid::text,
    jsonb_build_object('scheduledFor', scheduled, 'marketingConsentsWithdrawn', withdrawn,
      'pendingBlockers', groups->'pending'));
  return jsonb_build_object('status', 'scheduled', 'replayed', false, 'requestedAt', now_at, 'scheduledFor', scheduled,
    'marketingConsentsWithdrawn', withdrawn);
end $$;
alter function public.request_my_member_withdrawal(uuid, text) owner to postgres;
revoke all on function public.request_my_member_withdrawal(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.request_my_member_withdrawal(uuid, text) to authenticated;

create function public.cancel_my_member_withdrawal() returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare uid uuid := (select auth.uid()); removed private.member_withdrawal_requests;
begin
  if uid is null then raise exception 'auth_required' using errcode = '28000'; end if;
  perform private.lock_account_action_subject(uid);
  if exists (select 1 from private.member_withdrawal_processings w where w.user_id = uid) then
    raise exception 'member_withdrawal_already_processed' using errcode = '55000';
  end if;
  delete from private.member_withdrawal_requests r where r.user_id = uid returning * into removed;
  if not found then raise no_data_found using message = 'member_withdrawal_not_scheduled'; end if;
  insert into public.audit_log (actor_id, action, target, diff)
  values (uid, 'member.withdrawal.cancelled', 'profile:' || uid::text,
    jsonb_build_object('requestedAt', removed.requested_at, 'scheduledFor', removed.scheduled_for));
  return jsonb_build_object('status', 'none');
end $$;
alter function public.cancel_my_member_withdrawal() owner to postgres;
revoke all on function public.cancel_my_member_withdrawal() from public, anon, authenticated, service_role;
grant execute on function public.cancel_my_member_withdrawal() to authenticated;

-- 마이페이지 안내 띠용 가벼운 조회: 탈퇴 예정이면 처리 예정 시각, 아니면 null(진행 중 거래·적립금 집계를 하지 않는다).
create function public.get_my_member_withdrawal_schedule() returns timestamptz
language sql stable security definer set search_path = '' as $$
  select r.scheduled_for from private.member_withdrawal_requests r where r.user_id = (select auth.uid());
$$;
alter function public.get_my_member_withdrawal_schedule() owner to postgres;
revoke all on function public.get_my_member_withdrawal_schedule() from public, anon, authenticated, service_role;
grant execute on function public.get_my_member_withdrawal_schedule() to authenticated;

-- 6. 예정일 처리·후속(service_role, 앱 cron) ----------------------------------------------------------------------------

create function public.service_list_due_member_withdrawals(p_limit integer default 20) returns uuid[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(user_id order by scheduled_for), '{}'::uuid[]) from (
    select r.user_id, r.scheduled_for from private.member_withdrawal_requests r
    where r.scheduled_for <= pg_catalog.now()
      and (r.last_checked_at is null or r.last_checked_at < pg_catalog.now() - interval '1 hour')
    order by r.scheduled_for limit least(greatest(coalesce(p_limit, 20), 1), 100)) due;
$$;
alter function public.service_list_due_member_withdrawals(integer) owner to postgres;
revoke all on function public.service_list_due_member_withdrawals(integer) from public, anon, authenticated, service_role;
grant execute on function public.service_list_due_member_withdrawals(integer) to service_role;

create function public.service_process_due_member_withdrawal(p_user uuid) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare req private.member_withdrawal_requests; result jsonb;
begin
  if p_user is null then raise invalid_parameter_value using message = 'invalid_member_withdrawal'; end if;
  -- 운영자 즉시 처리(lock_operator_subjects)·고객 철회(lock_account_action_subject)와 같은 회원 잠금.
  perform private.lock_operator_subjects(array[p_user]);
  select * into req from private.member_withdrawal_requests r where r.user_id = p_user for update;
  if not found then return jsonb_build_object('status', 'not_scheduled'); end if;
  if req.scheduled_for > pg_catalog.now() then return jsonb_build_object('status', 'not_due'); end if;
  if exists (select 1 from private.member_withdrawal_processings w where w.user_id = p_user) then
    delete from private.member_withdrawal_requests where user_id = p_user;
    return jsonb_build_object('status', 'already_processed');
  end if;
  begin
    result := private.process_member_withdrawal(null, p_user, 'self', null, null, '본인 탈퇴 신청');
  exception when others then
    -- 처리 중 오류는 이 회원의 처리만 되돌리고(하위 트랜잭션) 1시간 뒤 다시 본다 — 같은 회원이 매 실행 앞자리를 차지하지 않게.
    update private.member_withdrawal_requests
    set last_checked_at = pg_catalog.clock_timestamp(), last_error = pg_catalog.left(sqlstate, 16)
    where user_id = p_user;
    return jsonb_build_object('status', 'error', 'code', sqlstate);
  end;
  if result->>'status' = 'blocked' then
    update private.member_withdrawal_requests
    set last_checked_at = pg_catalog.clock_timestamp(), last_blockers = result->'blockers', last_error = null
    where user_id = p_user;
    return jsonb_build_object('status', 'blocked', 'blockers', result->'blockers');
  end if;
  return jsonb_build_object('status', result->>'status', 'revokedSessions', result->'revokedSessions');
end $$;
alter function public.service_process_due_member_withdrawal(uuid) owner to postgres;
revoke all on function public.service_process_due_member_withdrawal(uuid) from public, anon, authenticated, service_role;
grant execute on function public.service_process_due_member_withdrawal(uuid) to service_role;

-- 처리한 회원 가운데 앱 쪽 후속이 남은 회원. 7일 넘게 끊지 못한 카카오 회원번호는 여기서 지운다(번호 원문 없이 감사).
create function public.service_member_withdrawal_followups(p_limit integer default 20) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare abandoned record; ids uuid[];
begin
  for abandoned in
    delete from private.member_withdrawal_kakao_unlinks k where k.created_at < pg_catalog.now() - interval '7 days'
    returning k.user_id, k.attempts, k.last_error
  loop
    insert into public.audit_log (actor_id, action, target, diff)
    values (null, 'member.withdrawal.kakao_unlink_abandoned', 'profile:' || abandoned.user_id::text,
      jsonb_build_object('attempts', abandoned.attempts, 'lastError', abandoned.last_error));
  end loop;
  -- 내줄 회원을 고르면서 다음 시도 시각을 미룬다(lease). 성공한 단계는 조건에서 빠지고, 실패한 회원은 점점 늦게 다시 나온다.
  with leased as (
    update private.member_withdrawal_processings w
    set followup_attempts = w.followup_attempts + 1,
        followup_next_at = pg_catalog.clock_timestamp()
          + least(interval '10 minutes' * power(2, least(w.followup_attempts, 7))::integer, interval '12 hours')
    where w.user_id in (
      select c.user_id from private.member_withdrawal_processings c
      where (c.followup_next_at is null or c.followup_next_at <= pg_catalog.clock_timestamp())
        and (c.signin_blocked_at is null or c.avatar_erase_pending
          or exists (select 1 from private.member_withdrawal_kakao_unlinks k where k.user_id = c.user_id
            and k.next_attempt_at <= pg_catalog.clock_timestamp())
          or (c.basis = 'self' and c.completion_notice_at is null and c.email_erased_at is null))
      order by c.processed_at
      limit least(greatest(coalesce(p_limit, 20), 1), 100)
      for update skip locked)
    returning w.user_id)
  select coalesce(array_agg(user_id), '{}'::uuid[]) into ids from leased;
  return coalesce((
  select jsonb_agg(item order by processed_at) from (
    select w.processed_at, jsonb_build_object(
      'userId', w.user_id,
      'basis', w.basis,
      'processedAt', w.processed_at,
      'signinBlockPending', w.signin_blocked_at is null,
      'avatarErasePending', w.avatar_erase_pending,
      'kakaoUserIds', coalesce((select jsonb_agg(k.provider_id order by k.provider_id) from private.member_withdrawal_kakao_unlinks k
        where k.user_id = w.user_id and k.next_attempt_at <= pg_catalog.clock_timestamp()), '[]'::jsonb),
      'completionNotice', case when w.basis = 'self' and w.completion_notice_at is null and w.email_erased_at is null
        then nullif(pg_catalog.btrim(coalesce(p.email, u.email, '')), '') end) as item
    from private.member_withdrawal_processings w
    join public.profiles p on p.id = w.user_id
    left join auth.users u on u.id = w.user_id
    where w.user_id = any(ids)) rows), '[]'::jsonb);
end $$;
alter function public.service_member_withdrawal_followups(integer) owner to postgres;
revoke all on function public.service_member_withdrawal_followups(integer) from public, anon, authenticated, service_role;
grant execute on function public.service_member_withdrawal_followups(integer) to service_role;

-- 재로그인 차단 확인(admin_confirm_member_withdrawal_signin_block과 같은 판정, 처리자 없음).
create function public.service_confirm_member_withdrawal_signin_block(p_user uuid) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare processing private.member_withdrawal_processings; banned timestamptz; revoked integer; confirmed_at timestamptz;
begin
  perform private.lock_operator_subjects(array[p_user]);
  select * into processing from private.member_withdrawal_processings w where w.user_id = p_user for update;
  if not found then raise no_data_found using message = 'member_withdrawal_not_processed'; end if;
  if processing.signin_blocked_at is not null then return false; end if;
  select u.banned_until into banned from auth.users u where u.id = p_user;
  if banned is null or banned < pg_catalog.clock_timestamp() + interval '50 years' then
    raise check_violation using message = 'member_withdrawal_signin_not_blocked';
  end if;
  revoked := private.revoke_member_auth_sessions(p_user);
  confirmed_at := greatest(pg_catalog.clock_timestamp(), processing.processed_at);
  update private.member_withdrawal_processings set signin_blocked_at = confirmed_at where user_id = p_user;
  insert into public.audit_log (actor_id, action, target, diff)
  values (null, 'admin.member.withdrawal_signin_blocked', 'profile:' || p_user::text,
    jsonb_build_object('inquiryReference', processing.inquiry_reference, 'revokedSessions', revoked, 'via', 'cron')
      || case when processing.basis = 'inquiry' then '{}'::jsonb else jsonb_build_object('basis', processing.basis) end);
  return true;
end $$;
alter function public.service_confirm_member_withdrawal_signin_block(uuid) owner to postgres;
revoke all on function public.service_confirm_member_withdrawal_signin_block(uuid) from public, anon, authenticated, service_role;
grant execute on function public.service_confirm_member_withdrawal_signin_block(uuid) to service_role;

create function public.service_member_withdrawal_avatar_prefix(p_user uuid) returns text
language sql stable security definer set search_path = '' as $$
  select p_user::text || '/profile/' from private.member_withdrawal_processings w where w.user_id = p_user and w.avatar_erase_pending;
$$;
alter function public.service_member_withdrawal_avatar_prefix(uuid) owner to postgres;
revoke all on function public.service_member_withdrawal_avatar_prefix(uuid) from public, anon, authenticated, service_role;
grant execute on function public.service_member_withdrawal_avatar_prefix(uuid) to service_role;

-- 프로필 사진 삭제 확인(admin_confirm_member_withdrawal_avatar_erased와 같은 판정 — storage.objects에 그 접두 객체가 0개).
create function public.service_confirm_member_withdrawal_avatar_erased(p_user uuid) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare processing private.member_withdrawal_processings; confirmed_at timestamptz;
begin
  perform private.lock_operator_subjects(array[p_user]);
  select * into processing from private.member_withdrawal_processings w where w.user_id = p_user for update;
  if not found then raise no_data_found using message = 'member_withdrawal_not_processed'; end if;
  if not processing.avatar_erase_pending then return false; end if;
  if exists (select 1 from storage.objects o where o.bucket_id = 'user-uploads' and o.name like p_user::text || '/profile/%') then
    raise check_violation using message = 'member_withdrawal_avatar_not_erased';
  end if;
  confirmed_at := greatest(pg_catalog.clock_timestamp(), processing.processed_at);
  update private.member_withdrawal_processings
  set avatar_erase_pending = false, avatar_erased_at = confirmed_at where user_id = p_user;
  insert into public.audit_log (actor_id, action, target, diff)
  values (null, 'admin.member.withdrawal_avatar_erased', 'profile:' || p_user::text,
    jsonb_build_object('inquiryReference', processing.inquiry_reference, 'via', 'cron')
      || case when processing.basis = 'inquiry' then '{}'::jsonb else jsonb_build_object('basis', processing.basis) end);
  return true;
end $$;
alter function public.service_confirm_member_withdrawal_avatar_erased(uuid) owner to postgres;
revoke all on function public.service_confirm_member_withdrawal_avatar_erased(uuid) from public, anon, authenticated, service_role;
grant execute on function public.service_confirm_member_withdrawal_avatar_erased(uuid) to service_role;

-- 카카오 연결 끊기 결과. 성공이면 회원번호를 지우고, 실패면 점점 길게 미룬다(10분·20분·40분… 최대 12시간).
-- 어드민 키가 없으면(unconfigured) 시도 횟수를 늘리지 않고 1시간 뒤 다시 본다. 7일이 지나면 followups가 지운다.
create function public.service_finish_member_withdrawal_kakao_unlink(p_user uuid, p_provider_id text, p_ok boolean, p_error text default null)
returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare row_ private.member_withdrawal_kakao_unlinks;
begin
  select * into row_ from private.member_withdrawal_kakao_unlinks k where k.user_id = p_user and k.provider_id = p_provider_id for update;
  if not found then return false; end if;
  if p_ok then
    delete from private.member_withdrawal_kakao_unlinks where user_id = p_user and provider_id = p_provider_id;
    insert into public.audit_log (actor_id, action, target, diff)
    values (null, 'member.withdrawal.kakao_unlinked', 'profile:' || p_user::text, jsonb_build_object('attempts', row_.attempts + 1));
    return true;
  end if;
  update private.member_withdrawal_kakao_unlinks
  set attempts = case when p_error = 'unconfigured' then attempts else attempts + 1 end,
      next_attempt_at = pg_catalog.clock_timestamp() + case when p_error = 'unconfigured' then interval '1 hour'
        else least(interval '10 minutes' * power(2, least(attempts, 7))::integer, interval '12 hours') end,
      last_error = pg_catalog.left(coalesce(p_error, 'failed'), 64)
  where user_id = p_user and provider_id = p_provider_id;
  return false;
end $$;
alter function public.service_finish_member_withdrawal_kakao_unlink(uuid, text, boolean, text) owner to postgres;
revoke all on function public.service_finish_member_withdrawal_kakao_unlink(uuid, text, boolean, text) from public, anon, authenticated, service_role;
grant execute on function public.service_finish_member_withdrawal_kakao_unlink(uuid, text, boolean, text) to service_role;

create function public.service_mark_member_withdrawal_completion_notice(p_user uuid) returns boolean
language sql volatile security definer set search_path = '' as $$
  with marked as (
    update private.member_withdrawal_processings set completion_notice_at = greatest(pg_catalog.clock_timestamp(), processed_at)
    where user_id = p_user and basis = 'self' and completion_notice_at is null returning 1)
  select exists (select 1 from marked);
$$;
alter function public.service_mark_member_withdrawal_completion_notice(uuid) owner to postgres;
revoke all on function public.service_mark_member_withdrawal_completion_notice(uuid) from public, anon, authenticated, service_role;
grant execute on function public.service_mark_member_withdrawal_completion_notice(uuid) to service_role;

-- 7. 어드민 RPC -------------------------------------------------------------------------------------------------------

-- 회원 목록 상태 배지('탈퇴 예정'·'탈퇴'). 지금 화면에 보이는 회원 id만 받는다.
create function public.admin_member_withdrawal_states(target_profile_ids uuid[]) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not public.has_operator_capability('platform.manage', false) then
    raise insufficient_privilege using message = 'operator_capability_required';
  end if;
  if target_profile_ids is null or pg_catalog.cardinality(target_profile_ids) > 100 then
    raise invalid_parameter_value using message = 'invalid_member_withdrawal';
  end if;
  return coalesce((select jsonb_object_agg(id, state) from (
    select w.user_id as id, 'processed' as state from private.member_withdrawal_processings w where w.user_id = any(target_profile_ids)
    union all
    select r.user_id, 'scheduled' from private.member_withdrawal_requests r
    where r.user_id = any(target_profile_ids)
      and not exists (select 1 from private.member_withdrawal_processings w where w.user_id = r.user_id)) s), '{}'::jsonb);
end $$;
alter function public.admin_member_withdrawal_states(uuid[]) owner to postgres;
revoke all on function public.admin_member_withdrawal_states(uuid[]) from public, anon, authenticated, service_role;
grant execute on function public.admin_member_withdrawal_states(uuid[]) to authenticated;

-- 최근 탈퇴 신청 수·사유(회원과 연결하지 않은 집계). 지금 탈퇴 예정인 회원 수도 함께.
create function public.admin_member_withdrawal_reason_summary(target_days integer default 30) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare days integer := least(greatest(coalesce(target_days, 30), 1), 365); since date;
begin
  if auth.uid() is null or not public.has_operator_capability('platform.manage', false) then
    raise insufficient_privilege using message = 'operator_capability_required';
  end if;
  since := (pg_catalog.now() at time zone 'Asia/Seoul')::date - (days - 1);
  return jsonb_build_object(
    'days', days,
    'requests', (select pg_catalog.count(*) from private.member_withdrawal_reason_tallies t where t.requested_on >= since),
    'scheduled', (select pg_catalog.count(*) from private.member_withdrawal_requests),
    'reasons', coalesce((select jsonb_agg(jsonb_build_object('reason', t.reason, 'count', t.n) order by t.n desc, t.reason)
      from (select coalesce(reason, 'none') as reason, pg_catalog.count(*) as n from private.member_withdrawal_reason_tallies
        where requested_on >= since group by 1) t), '[]'::jsonb));
end $$;
alter function public.admin_member_withdrawal_reason_summary(integer) owner to postgres;
revoke all on function public.admin_member_withdrawal_reason_summary(integer) from public, anon, authenticated, service_role;
grant execute on function public.admin_member_withdrawal_reason_summary(integer) to authenticated;

-- 8. 메일 템플릿 허용 목록(제약과 claim_email_delivery 본문 두 곳) ----------------------------------------------------------

alter table public.email_deliveries drop constraint email_deliveries_template_check;
alter table public.email_deliveries add constraint email_deliveries_template_check check (template = any (array[
  'order_confirmation', 'order_shipped', 'inquiry_answered', 'restock_alert', 'order_virtual_account', 'order_deposit_reversal',
  'order_refund_account', 'order_closed_payment_refund', 'member_withdrawal_requested', 'member_withdrawal_completed'
]));
select pg_temp.self_withdrawal_patch(
  'public.claim_email_delivery(text,text,text,text,interval)'::regprocedure,
  $a$target_template not in ('order_confirmation', 'order_shipped', 'inquiry_answered', 'restock_alert', 'order_virtual_account', 'order_deposit_reversal', 'order_refund_account', 'order_closed_payment_refund')$a$,
  $r$target_template not in ('order_confirmation', 'order_shipped', 'inquiry_answered', 'restock_alert', 'order_virtual_account', 'order_deposit_reversal', 'order_refund_account', 'order_closed_payment_refund', 'member_withdrawal_requested', 'member_withdrawal_completed')$r$
);

-- 9. 운영자 계약 지문: 재정의한 등록 함수와 새 어드민 RPC(ACL을 맞춘 뒤 적는다) ----------------------------------------

select private.register_operator_internal_contract('private.assert_goods_transaction_actor(uuid)'::regprocedure);
select private.register_operator_rpc_contract('public.admin_member_withdrawal_states(uuid[])'::regprocedure, 'platform.manage', 'read', false);
select private.register_operator_internal_contract('public.admin_member_withdrawal_states(uuid[])'::regprocedure);
select private.register_operator_rpc_contract('public.admin_member_withdrawal_reason_summary(integer)'::regprocedure, 'platform.manage', 'read', false);
select private.register_operator_internal_contract('public.admin_member_withdrawal_reason_summary(integer)'::regprocedure);

drop function pg_temp.self_withdrawal_patch(regprocedure, text, text);

commit;
