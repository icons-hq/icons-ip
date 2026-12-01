-- ==========================================================================
-- 자동 재확인: 결제사 증거 없는 확인 필요 시도 + 회차당 상한 100건 — 오픈 전 점검 T3-F02(나)·T2-F14(2026-12-01)
--
-- 1. T3-F02(나). 굿즈 토스 시도가 결제사 증거 없이 확인 필요(needs_review)로 남으면 만료 정리(expire_stale_checkouts)가 그
--    주문을 건너뛰고 자동 재확인도 고르지 않아, 운영자가 [결제 상태 다시 확인]을 누를 때까지 재고·쿠폰·적립금이 기한 없이
--    묶였다. 이제 자동 재확인이 그런 시도를 고른다 — 운영자 버튼과 같은 재정합 seam(claim 리스 → 결제사 조회 → DB 멱등
--    finalizer)이고 새 확정 경로는 없다. 닫는 근거는 결제사 조회뿐이다: 승인 가능 시한(시도 기한 + 45분)이 지난 뒤에도
--    그 주문번호의 결제가 없으면(조회 404) 결제 없음으로 닫히고, 결제가 있으면 그 상태대로(승인·확인 필요) 판정되며, 조회가
--    실패하거나 애매하면 닫히지 않고 미종결(결과 불명)로 남아 다음 회차가 다시 본다.
--      대상: purpose = order · provider = toss · state = needs_review · 결제 행 없음 · 결제사 증거(payment_provider_evidence)·
--            가상계좌 원장(payment_attempt_virtual_accounts) 없음 · 시도 기한 + 45분 경과(한 번의 조회로 결론이 난다).
--      결제사 응답이 한 번이라도 남은 확인 필요(상점 불일치·금액 불일치·가상계좌 반납 실패·키 설정 오류 등)는 지금처럼
--      고르지 않는다 — 사람이 본다.
--      순서: 1단계(입금 기한 + 30분이 지난 입금 대기와 같은 단계, 기한 이른 순). 돈이 빠졌을 수 있는 결과 불명(0단계)이 먼저다.
-- 2. T2-F14. 회차당 상한을 1~30에서 1~100으로 넓힌다. 가상계좌 입금 기한이 같은 시각에 몰리면 10분에 30건(시간당 180건)으로는
--    만료 주문의 재고가 반나절 묶였다. 앱 라우트가 100건을 8건씩 동시에 조회한다(시간당 최대 600건). 고르는 대상·같은 시도의
--    조회 간격·뽑기 표식은 그대로다.
-- ==========================================================================

begin;

create or replace function public.service_claim_payment_reconciliation_candidates(p_limit integer, p_providers text[])
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare at timestamptz := clock_timestamp(); result jsonb;
begin
  if p_limit is null or p_limit not between 1 and 100 or p_providers is null or cardinality(p_providers) > 4
    or array_position(p_providers, null) is not null or not (p_providers <@ array['toss', 'nicepay']::text[]) then
    raise invalid_parameter_value using message = 'invalid_reconciliation_candidate_filter';
  end if;
  with candidates as (
    select a.id, a.purpose, a.provider, a.ref_id, a.updated_at, a.state, a.expires_at,
      greatest(
        (select max(g.requested_at) from private.goods_payment_reconciliation_audits g where g.target_id = a.id),
        (select max(t.requested_at) from private.ticket_payment_reconciliation_audits t where t.target_id = a.id),
        (select m.last_picked_at from private.payment_reconciliation_auto_checks m where m.attempt_id = a.id)) as last_checked_at,
      (select max(g.requested_at) from private.goods_payment_reconciliation_audits g
        where g.target_id = a.id and g.operation = 'payment') as last_reconciled_at,
      case
        when a.state = 'needs_review' then 1
        when a.state <> 'awaiting_deposit' then 0
        when a.expires_at <= at - interval '30 minutes' then 1
        when a.expires_at <= at - interval '2 minutes' then 2
        else 3
      end as tier
    from public.payment_attempts a
    where a.provider::text = any(p_providers)
      and a.created_at >= at - interval '7 days'
      and (
        (a.state in ('unknown', 'confirming')
          and private.payment_attempt_unresolved(a.state, a.claim_expires_at, at)
          and ((a.purpose = 'order' and a.provider in ('toss', 'nicepay')) or (a.purpose = 'ticket' and a.provider = 'toss'))
          and a.updated_at <= at - interval '10 minutes')
        or (a.state = 'awaiting_deposit' and a.purpose = 'order' and a.provider = 'toss'
          and (a.expires_at <= at - interval '2 minutes' or a.updated_at <= at - interval '6 hours'))
        -- 결제사 증거 없는 확인 필요(T3-F02): 승인 가능 시한(시도 기한 + 45분, 앱 게이트웨이의 조회 404 종결 기준)이 지난 것만.
        or (a.state = 'needs_review' and a.purpose = 'order' and a.provider = 'toss'
          and a.payment_id is null
          and a.expires_at <= at - interval '45 minutes'
          and not exists (select 1 from private.payment_provider_evidence e where e.payment_attempt_id = a.id)
          and not exists (select 1 from private.payment_attempt_virtual_accounts va where va.attempt_id = a.id))
      )
  ), ranked as (
    select c.*, row_number() over (
      order by c.tier, case when c.tier in (1, 2) then c.expires_at end, c.last_checked_at nulls first, c.updated_at, c.id) as rank
    from candidates c
    where (c.last_checked_at is null
        or c.last_checked_at <= at - case when c.state = 'awaiting_deposit' then interval '10 minutes' else interval '30 minutes' end)
      -- 유예 안 조회는 입금 기한 뒤 한 번만 — 조회했는데 닫히지 않았으면 1단계(기한 + 30분)에서 다시 본다.
      and (c.tier <> 2 or c.last_reconciled_at is null or c.last_reconciled_at < c.expires_at)
  ), picked as (
    select r.id, r.purpose, r.provider, r.ref_id, r.rank from ranked r where r.rank <= p_limit
  ), marked as (
    insert into private.payment_reconciliation_auto_checks as m(attempt_id, last_picked_at)
    select id, at from picked
    on conflict (attempt_id) do update set last_picked_at = excluded.last_picked_at, picks = m.picks + 1
    returning m.attempt_id
  )
  select coalesce(jsonb_agg(jsonb_build_object('attemptId', p.id, 'purpose', p.purpose, 'provider', p.provider, 'refId', p.ref_id)
    order by p.rank), '[]'::jsonb)
  into result
  from picked p where p.id in (select attempt_id from marked);
  return result;
end $function$;

revoke all on function public.service_claim_payment_reconciliation_candidates(integer, text[]) from public, anon, authenticated, service_role;
grant execute on function public.service_claim_payment_reconciliation_candidates(integer, text[]) to service_role;

-- 재정의한 함수의 운영자 계약 지문 — 등록돼 있으면 같은 분류로 다시 등록한다(지금은 등록 대상이 아니다).
do $register$
declare
  v_function regprocedure := 'public.service_claim_payment_reconciliation_candidates(integer,text[])'::regprocedure;
  v_contract record;
begin
  select * into v_contract from private.operator_rpc_contracts as contract
  where contract.signature::regprocedure = v_function;
  if found then
    perform private.register_operator_rpc_contract(
      v_function, v_contract.capability, v_contract.guard_kind, v_contract.legacy_admin_only);
  end if;
  if exists (select 1 from private.operator_internal_contracts as contract where contract.signature::regprocedure = v_function) then
    perform private.register_operator_internal_contract(v_function);
  end if;
end;
$register$;

commit;

notify pgrst, 'reload schema';
