begin;

-- ============================================================================
-- 결제 일시정지 (2026-12-01, 오픈 전 점검 V1-N03)
--
-- 가격 오입력 같은 사고 때 재배포 없이 결제를 멈추는 비상 스위치다. 켜면
--   · 새 결제 준비(prepare_goods_payment_attempt)를 payment_paused로 거절하고
--   · 결제창에서 돌아온 결제 시도(claim_goods_payment_attempt)를 결제사 승인 전에 '결제 없음'(canceled)으로 닫는다.
-- 이미 받은 돈을 다루는 경로는 손대지 않는다 — 가상계좌 입금 확인·결제 재확인(claim_goods_payment_reconciliation)·
-- 취소·환불·반품·무통장 입금 확인은 정지 중에도 그대로 돈다.
--
-- 행이 없으면 '멈추지 않음'으로 읽는다. 스위치 고장이 판매 전체를 멈추면 안 되기 때문이다.
-- ============================================================================

create table private.payment_pause_settings (
  singleton boolean primary key default true check (singleton),
  paused boolean not null default false,
  reason text check (reason is null or (reason = btrim(reason) and char_length(reason) between 1 and 200)),
  changed_by uuid,
  changed_at timestamptz
);
insert into private.payment_pause_settings (singleton) values (true);
-- 정책 없는 RLS: 어떤 API 롤도 표를 직접 읽거나 바꾸지 못한다. 바꾸는 길은 아래 관리자 함수 하나다.
alter table private.payment_pause_settings enable row level security;
revoke all on private.payment_pause_settings from public, anon, authenticated, service_role;

create function private.payment_pause_active() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from private.payment_pause_settings where singleton and paused);
$$;
revoke all on function private.payment_pause_active() from public, anon, authenticated, service_role;

-- 주문서 화면과 주문 서버 액션이 읽는다. 멈췄는지만 돌려주고 사유·바꾼 사람은 싣지 않는다.
create function public.get_payment_pause() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('paused', private.payment_pause_active());
$$;
revoke all on function public.get_payment_pause() from public, anon, authenticated, service_role;
grant execute on function public.get_payment_pause() to anon, authenticated, service_role;

create function private.payment_pause_document() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select jsonb_build_object(
      'paused', setting.paused,
      'reason', setting.reason,
      'changedAt', setting.changed_at,
      'changedBy', (select coalesce(nullif(btrim(profile.nickname), ''), '관리자')
        from public.profiles as profile where profile.id = setting.changed_by))
    from private.payment_pause_settings as setting where setting.singleton
  ), jsonb_build_object('paused', false, 'reason', null, 'changedAt', null, 'changedBy', null));
$$;
revoke all on function private.payment_pause_document() from public, anon, authenticated, service_role;

create function public.admin_get_payment_pause() returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
begin
  -- 다른 운영 스위치와 같은 가드다: platform.manage 운영자(권한표를 쓰기 전 계정은 관리자 역할)만 통과한다.
  perform private.require_operator_capability('platform.manage', true);
  return private.payment_pause_document();
end;
$$;
revoke all on function public.admin_get_payment_pause() from public, anon, authenticated, service_role;
grant execute on function public.admin_get_payment_pause() to authenticated;

-- 비상 스위치라 낡은 화면에서 눌러도 그대로 반영한다(revision 대조 없음). 이미 같은 상태면 아무것도 바꾸지 않는다.
create function public.admin_set_payment_pause(p_paused boolean, p_reason text default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  actor uuid;
  previous private.payment_pause_settings;
  normalized_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  actor := private.require_operator_capability('platform.manage', true);
  if p_paused is null or char_length(coalesce(normalized_reason, '')) > 200 then
    raise invalid_parameter_value using message = 'invalid_payment_pause';
  end if;
  insert into private.payment_pause_settings (singleton) values (true) on conflict (singleton) do nothing;
  select * into strict previous from private.payment_pause_settings where singleton for update;
  if previous.paused = p_paused then return private.payment_pause_document(); end if;
  update private.payment_pause_settings
    set paused = p_paused, reason = normalized_reason, changed_by = actor, changed_at = pg_catalog.clock_timestamp()
    where singleton;
  insert into public.audit_log (actor_id, action, target, diff)
    values (actor, case when p_paused then 'admin.payment_pause.on' else 'admin.payment_pause.off' end, 'payment_pause',
      jsonb_build_object('before', previous.paused, 'after', p_paused, 'reason', normalized_reason));
  return private.payment_pause_document();
end;
$$;
revoke all on function public.admin_set_payment_pause(boolean, text) from public, anon, authenticated, service_role;
grant execute on function public.admin_set_payment_pause(boolean, text) to authenticated;

-- 새 결제 준비. 정지 중이면 시도를 만들기 전에 거절한다(진실원). 나머지는 20261020085302와 같다.
-- 정기결제 자동 청구(service_prepare_goods_subscription_work)도 이 함수를 부르지만, 그 주기의 주문을 먼저
-- goods_subscription_cycles.order_id에 적은 뒤 부른다. 일시정지는 고객이 결제창에서 하는 결제만 멈추고 정기결제는
-- 자체 운영 스위치(goods_subscription_runtime.charge_enabled)를 따르므로, 정기결제 주기에 묶인 주문은 건너뛴다.
create or replace function public.prepare_goods_payment_attempt(p_user_id uuid,p_order_id uuid,p_provider public.payment_provider) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare result jsonb;begin
 if private.payment_pause_active()
  and not exists (select 1 from private.goods_subscription_cycles as cycle where cycle.order_id=p_order_id) then
  raise object_not_in_prerequisite_state using message='payment_paused';end if;
 -- Delegate first to retain all user/provider/TTL checks and the existing
 -- order -> attempt locks. A closed period rolls the prepared attempt back.
 result:=private.prepare_goods_payment_before_sale_period(p_user_id,p_order_id,p_provider);
 perform private.assert_order_goods_sale_period(p_order_id);
 return result;
end $$;
revoke all on function public.prepare_goods_payment_attempt(uuid,uuid,public.payment_provider) from public,anon,authenticated,service_role;
grant execute on function public.prepare_goods_payment_attempt(uuid,uuid,public.payment_provider) to service_role;

-- 결제창에서 돌아온 시도. 정지 중이면 방금 잡은 시도를 같은 트랜잭션에서 '결제 없음'(canceled)으로 닫고 종결 응답을
-- 돌려준다 — 서버는 종결 응답을 받으면 결제사 승인 API를 부르지 않으므로 돈이 빠지지 않고, 결제사 인증은 저절로 만료된다.
-- 주문은 미결제로 남아 기존 만료 정리가 재고·쿠폰·적립금을 되돌린다. 이미 종결됐거나 처리 중인 시도의 재요청,
-- 재확인(claim_goods_payment_reconciliation)·확정 함수는 정지와 무관하게 예전 그대로다.
create or replace function public.claim_goods_payment_attempt(p_provider public.payment_provider,p_provider_order_id text,p_callback_nonce_digest text,p_claim_token uuid) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare result jsonb;order_id uuid;paused_attempt public.payment_attempts%rowtype;begin
 result:=private.claim_goods_payment_before_sale_period(p_provider,p_provider_order_id,p_callback_nonce_digest,p_claim_token);
 if result->>'claim_status'='claimed' and private.payment_pause_active() then
  perform public.finalize_goods_payment_attempt((result->'attempt'->>'id')::uuid,p_claim_token,'canceled',null,null,null,'payment_paused');
  select attempt.* into strict paused_attempt from public.payment_attempts as attempt where attempt.id=(result->'attempt'->>'id')::uuid;
  return pg_catalog.jsonb_build_object('claim_status','terminal',
   'attempt',private.goods_payment_attempt_json(paused_attempt),'outcome',paused_attempt.state);
 end if;
 if result->>'claim_status'='claimed' then
  select ref_id into order_id from public.payment_attempts where provider=p_provider and provider_order_id=p_provider_order_id and purpose='order';
  perform private.assert_order_goods_sale_period(order_id);
 end if;
 -- Terminal/in-progress retries and all reconciliation/finalizer paths retain
 -- their original snapshot contract after money has already been approved.
 return result;
end $$;
revoke all on function public.claim_goods_payment_attempt(public.payment_provider,text,text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.claim_goods_payment_attempt(public.payment_provider,text,text,uuid) to service_role;

select private.register_operator_rpc_contract('public.admin_get_payment_pause()'::regprocedure, 'platform.manage', 'read', true);
select private.register_operator_rpc_contract('public.admin_set_payment_pause(boolean,text)'::regprocedure, 'platform.manage', 'write', true);
select private.register_operator_internal_contract('public.prepare_goods_payment_attempt(uuid,uuid,public.payment_provider)'::regprocedure);
select private.register_operator_internal_contract('public.claim_goods_payment_attempt(public.payment_provider,text,text,uuid)'::regprocedure);
notify pgrst, 'reload schema';

commit;
