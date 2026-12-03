-- 결제사 밖 환불로 취소 완료(ADR-0055, 2026-12-03).
--
-- 입금된 토스 가상계좌 주문의 고객 취소가 환불 계좌 때문에 결제확인필요(provider_refund_account_invalid·provider_refund_account_required)로
-- 멈췄는데 고객에게 한국 은행 계좌가 없을 때(해외 거주 구매자), 운영자가 알리페이·위챗페이 같은 결제사 밖 경로로 돌려준 환불을 기록하고
-- 취소를 끝낸다. 토스 결제는 취소하지 않는다 — 결제사에서는 완료 그대로이고 정산도 그대로 들어온다. 돈은 우리가 따로 돌려줬다.
--
-- 진실원: 서버(app/admin/claim-outside-refund-actions.ts)가 토스를 조회만 해 결제가 완료(DONE)이고 잔액이 결제액 그대로(아무것도 환불되지
-- 않음)인지 확인한 값을 넘기고, 이 함수가 잠금 아래 같은 값을 원장 금액과 다시 대조한다. 운영자는 송금 수단·날짜·송금 내역을 적는다.
-- 주문 취소·재고 복원은 결제사 취소 뒤와 같은 확정 함수(finalize_order_cancellation_with_provider_evidence)를 지난다.
--
-- 순서는 보류 → 송금 → 기록이다. 기록은 결제확인필요에서 [취소 보류]를 건 요청(held_from='needs_review')만 받는다. 보류 중에는 고객의 계좌
-- 입력에 따른 자동 재시도(service_begin_virtual_account_refund_retry)와 운영자 재확인(preflight claim_on_hold)이 멈추므로, 밖으로 돈을 보낸 뒤
-- 기록하기 전에 토스 환불이 끼어들지 않는다. 또 요청이 3분 안에 바뀌었으면(재시도·보류 등) 받지 않는다 — 그 전에 시작된 결제사 호출
-- (라우트 최대 90초)이 끝난 뒤에만 토스 조회값을 믿는다.
--
-- 바꾸는 것:
--   1. refunds.method에 'outside_provider'(결제사 밖 환불)를 더한다 — 기록 전용 값이다. 운영자가 고르는 환불 수단(admin_record_order_claim_refund)은
--      그대로 pg_cancel·bank_transfer뿐이다.
--   2. private.order_claim_outside_refunds — 송금 수단·날짜·내역·토스 조회값·기록자.
--   3. public.service_complete_order_claim_outside_refund — service_role 전용, 결제 담당(sales.manage 결제 권한)의 로그인 세션을 서버가 증명해 넘긴다.
-- 알림톡 환불 완료(private.kakao_claim_settlement)는 수단이 pg_cancel·bank_transfer일 때만 보내므로 이 환불에는 가지 않는다(문구가 '결제사 취소'·
-- '계좌 환불'이라 사실과 다르다). 구매자에게는 앱 알림이 간다.

begin;

-- ---------------------------------------------------------------------------
-- 1. 환불 수단
-- ---------------------------------------------------------------------------
alter table public.refunds drop constraint refunds_method_check;
alter table public.refunds add constraint refunds_method_check
  check (method is null or method in ('pg_cancel', 'bank_transfer', 'outside_provider'));

-- ---------------------------------------------------------------------------
-- 2. 결제사 밖 환불 기록
-- ---------------------------------------------------------------------------
create table private.order_claim_outside_refunds (
  claim_id uuid primary key references public.order_cancellation_requests(id) on delete cascade,
  order_id uuid not null references public.orders(id) on delete cascade,
  payment_id uuid not null unique references public.payments(id),
  channel text not null check (channel in ('alipay', 'wechat_pay', 'other')),
  amount bigint not null check (amount > 0),
  transferred_on date not null,
  evidence text not null check (
    evidence = pg_catalog.btrim(evidence) and pg_catalog.char_length(evidence) between 5 and 200 and evidence !~ '[[:cntrl:]]'),
  observed_provider_status text not null check (observed_provider_status = 'DONE'),
  observed_balance bigint not null check (observed_balance = amount),
  recorded_by uuid references public.profiles(id) on delete set null,
  recorded_at timestamptz not null default pg_catalog.clock_timestamp()
);
comment on table private.order_claim_outside_refunds is
  '결제사 밖 환불(ADR-0055). 토스 결제는 완료 그대로 두고 운영자가 알리페이·위챗페이 등으로 돌려준 취소 환불의 증빙.';
alter table private.order_claim_outside_refunds enable row level security;
revoke all on table private.order_claim_outside_refunds from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. 기록하고 취소를 끝낸다
-- ---------------------------------------------------------------------------
create function public.service_complete_order_claim_outside_refund(
  p_claim_id uuid,
  p_channel text,
  p_transferred_on date,
  p_evidence text,
  p_observed_status text,
  p_observed_balance bigint,
  p_actor_id uuid,
  p_session_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := p_actor_id;
  v_evidence text := pg_catalog.btrim(coalesce(p_evidence, ''));
  v_today date := (pg_catalog.clock_timestamp() at time zone 'Asia/Seoul')::date;
  v_claim public.order_cancellation_requests;
  v_order public.orders;
  v_payment public.payments;
  v_refund public.refunds;
  v_buyer uuid;
  v_payment_count integer;
  v_attempt_id uuid;
  v_attempt_count integer;
  v_from_stage text;
  v_channel_label text;
  v_channel_phrase text;
begin
  -- 신원: 서버가 증명한 로그인 세션의 결제 담당만(부분 취소 해소·환불 계좌 내보내기와 같은 규칙).
  if v_actor is null or p_session_id is null
    or not exists (select 1 from auth.sessions where id = p_session_id and user_id = v_actor
      and (not_after is null or not_after > pg_catalog.statement_timestamp()))
    or not exists (select 1 from public.profiles where id = v_actor) then
    raise insufficient_privilege using message = 'outside_refund_auth_changed';
  end if;
  if not private.has_operator_capability(v_actor, 'sales.manage', true)
    or not private.operator_mfa_service_session_ok(v_actor, p_session_id) then
    raise insufficient_privilege using message = 'outside_refund_permission_required';
  end if;

  if p_channel is null or p_channel not in ('alipay', 'wechat_pay', 'other') then
    raise invalid_parameter_value using message = 'outside_refund_channel_invalid';
  end if;
  if pg_catalog.char_length(v_evidence) not between 5 and 200 or v_evidence ~ '[[:cntrl:]]' then
    raise check_violation using message = 'outside_refund_evidence_required';
  end if;

  select * into v_claim from public.order_cancellation_requests where id = p_claim_id;
  if not found then
    raise no_data_found using message = 'cancellation_request_not_found';
  end if;
  select o.user_id into v_buyer from public.orders as o where o.id = v_claim.order_id;

  -- 잠금 순서: 운영자·구매자 → 세션 → 주문 → 배송 건 → 요청 → 결제(취소 확정 경로와 같은 순서).
  perform private.lock_operator_subjects(array[v_actor, v_buyer]);
  perform private.require_actor_operator_capability(v_actor, 'sales.manage', true);
  perform id from auth.sessions where id = p_session_id and user_id = v_actor
    and (not_after is null or not_after > pg_catalog.clock_timestamp()) for share;
  if not found then
    raise insufficient_privilege using message = 'outside_refund_auth_changed';
  end if;
  select * into v_order from public.orders where id = v_claim.order_id for update;
  perform s.id from public.order_shipments as s where s.order_id = v_order.id order by s.id for update;
  select * into v_claim from public.order_cancellation_requests where id = p_claim_id for update;
  perform p.id from public.payments as p where p.purpose = 'order' and p.ref_id = v_order.id order by p.id for update;

  -- 같은 요청을 다시 누른 경우(응답을 못 받은 재시도): 이미 이 기록으로 끝났으면 그 결과를 돌려준다.
  if v_claim.stage = 'completed' then
    if exists (select 1 from private.order_claim_outside_refunds where claim_id = p_claim_id) then
      return pg_catalog.jsonb_build_object('state', 'completed', 'replayed', true, 'orderId', v_order.id);
    end if;
    raise check_violation using message = 'outside_refund_claim_not_needs_review';
  end if;

  if v_claim.claim_type <> 'cancel' or v_claim.withdrawn_at is not null then
    raise check_violation using message = 'outside_refund_cancel_only';
  end if;
  -- 결제사가 환불 계좌를 받지 않았거나 계좌가 없어 멈춘 결제확인필요만. 다른 사유(결제사 응답 없음 등)는 돈이 움직였을 수 있어 받지 않는다.
  v_from_stage := case when v_claim.stage = 'on_hold' then v_claim.held_from else v_claim.stage end;
  if v_from_stage is distinct from 'needs_review'
    or coalesce(v_claim.last_error_code, '') not in ('provider_refund_account_invalid', 'provider_refund_account_required') then
    raise check_violation using message = 'outside_refund_claim_not_needs_review';
  end if;
  -- 보류를 걸지 않은 결제확인필요는 고객이 계좌를 넣으면 토스 환불이 자동으로 다시 나간다 — 먼저 보류한다.
  if v_claim.stage <> 'on_hold' then
    raise check_violation using message = 'outside_refund_hold_required';
  end if;
  -- 방금 바뀐 요청(재시도·보류 등)은 그 전에 시작된 결제사 호출이 아직 끝나지 않았을 수 있다.
  if v_claim.updated_at > pg_catalog.clock_timestamp() - interval '3 minutes' then
    raise check_violation using message = 'outside_refund_recently_changed';
  end if;
  if not exists (select 1 from public.order_cancellation_claims where order_id = v_order.id) then
    raise exception using message = 'cancellation_claim_missing';
  end if;
  if p_transferred_on is null or p_transferred_on > v_today
    or p_transferred_on < (v_claim.requested_at at time zone 'Asia/Seoul')::date then
    raise check_violation using message = 'outside_refund_date_invalid';
  end if;

  -- 결제: 살아 있는 결제 하나, 입금된 토스 가상계좌 결제.
  select count(*) into v_payment_count from public.payments
  where purpose = 'order' and ref_id = v_order.id and status <> 'failed';
  select * into v_payment from public.payments
  where purpose = 'order' and ref_id = v_order.id and status <> 'failed' order by id limit 1;
  if v_payment_count <> 1 or v_payment.provider <> 'toss' or v_payment.status <> 'paid'
    or v_payment.payment_key is null or v_payment.amount <= 0 then
    raise check_violation using message = 'outside_refund_payment_unsupported';
  end if;
  -- 계좌 원장이 이 결제 키와 맞는 가상계좌만. 에스크로 결제는 토스가 구매확정 전까지 정산을 묶어 두므로(주문을 취소하면 배송 등록도
  -- 없다) 결제를 그대로 둔 채 밖에서 돌려주면 정산이 끝나지 않는다 — 받지 않는다. 계좌 원장이 없는 가상계좌(발급 콜백 실패 뒤 재정합으로
  -- 확정된 결제)는 에스크로 여부를 알 수 없어 받지 않는다.
  select count(*), min(a.id::text)::uuid into v_attempt_count, v_attempt_id from public.payment_attempts as a
  where a.payment_id = v_payment.id and a.purpose = 'order' and a.provider = 'toss';
  if v_attempt_count <> 1 or not exists (select 1 from private.payment_attempt_virtual_accounts as va
      where va.attempt_id = v_attempt_id and va.provider_payment_key = v_payment.payment_key and va.use_escrow is false) then
    raise check_violation using message = 'outside_refund_payment_unsupported';
  end if;
  -- 은행이 입금을 되돌렸으면(입금 오류 되돌림) 돌려줄 돈이 우리에게 없다.
  if exists (select 1 from private.virtual_account_deposit_reversals as r
    where r.payment_id = v_payment.id and (r.state <> 'closed' or r.release_evidence is not null)) then
    raise check_violation using message = 'outside_refund_deposit_reversal_open';
  end if;
  -- 부분 취소·반품배송비 차감이 걸린 결제는 금액을 추측하지 않는다(전액 환불만).
  if exists (select 1 from private.order_partial_cancellations as h where h.order_id = v_order.id and h.state <> 'rejected')
    or exists (select 1 from private.claim_refund_deductions as d
      where d.payment_id = v_payment.id and d.state in ('planned', 'provider_confirmed', 'applied')) then
    raise check_violation using message = 'outside_refund_partial_refund_exists';
  end if;
  -- 계좌 송금으로 접수된 환불은 이미 돈이 나갔을 수 있다.
  select * into v_refund from public.refunds where payment_id = v_payment.id;
  if found and (v_refund.status not in ('requested', 'failed')
    or (v_refund.method is not null and v_refund.method <> 'pg_cancel')) then
    raise check_violation using message = 'outside_refund_ledger_conflict';
  end if;

  -- 토스 조회값: 결제 완료, 잔액이 결제액 그대로 — 결제사에서는 한 푼도 환불되지 않았다.
  if p_observed_status is distinct from 'DONE' or p_observed_balance is distinct from v_payment.amount::bigint then
    raise check_violation using message = 'outside_refund_provider_moved';
  end if;

  -- 주문 취소·재고 복원·환불 원장(done)은 결제사 취소 뒤와 같은 확정 함수가 맡는다. 결제 키를 넘기는 것은 '이 결제의 환불이
  -- 끝났다'는 표시이고, 근거는 위 토스 조회값과 운영자가 적은 송금 기록이다.
  perform public.finalize_order_cancellation_with_provider_evidence(v_order.id, v_claim.reason, array[v_payment.payment_key]);

  update public.refunds set cancellation_request_id = p_claim_id
  where payment_id = v_payment.id and (cancellation_request_id is null or cancellation_request_id = p_claim_id);
  select * into v_refund from public.refunds where payment_id = v_payment.id;
  if not found or v_refund.status <> 'done' or v_refund.amount <> v_payment.amount
    or v_refund.cancellation_request_id is distinct from p_claim_id then
    raise exception using message = 'outside_refund_ledger_conflict';
  end if;

  v_channel_label := case p_channel when 'alipay' then '알리페이' when 'wechat_pay' then '위챗페이' else '기타 해외 송금' end;
  v_channel_phrase := case p_channel when 'alipay' then '알리페이로' when 'wechat_pay' then '위챗페이로' else '안내드린 해외 송금으로' end;

  update public.refunds
  set method = 'outside_provider',
    handled_by = v_actor,
    filed_at = coalesce(filed_at, pg_catalog.clock_timestamp()),
    completed_at = pg_catalog.clock_timestamp(),
    settlement_note = v_channel_label || ' · ' || pg_catalog.to_char(p_transferred_on, 'YYYY-MM-DD') || ' 송금 · ' || v_evidence
  where id = v_refund.id;

  insert into private.order_claim_outside_refunds (
    claim_id, order_id, payment_id, channel, amount, transferred_on, evidence, observed_provider_status, observed_balance, recorded_by)
  values (p_claim_id, v_order.id, v_payment.id, p_channel, v_payment.amount, p_transferred_on, v_evidence,
    p_observed_status, p_observed_balance, v_actor);

  -- 결제 상태가 환불로 바뀌며 열린 가상계좌 환불 송금 감시는 결제사 송금이 없으니 지금 '처리 완료(결제사 밖)'로 닫는다 — 열어 두면
  -- 7일 뒤 '환불 송금 확인 필요'로 잘못 올라온다.
  update private.virtual_account_refund_watches
  set state = 'resolved', resolved_at = pg_catalog.clock_timestamp(), resolved_by = v_actor,
    resolution_note = '결제사 밖 환불 기록 · ' || v_channel_label, updated_at = pg_catalog.clock_timestamp()
  where payment_id = v_payment.id and state in ('pending', 'failed');

  update public.order_cancellation_requests
  set stage = 'completed', completed_at = coalesce(completed_at, pg_catalog.clock_timestamp()),
    held_from = null, hold_reason = null, held_at = null, updated_at = pg_catalog.clock_timestamp()
  where id = p_claim_id;

  insert into public.audit_log (actor_id, action, target, diff)
  values (v_actor, 'admin.order.claim_outside_refund_completed', 'order:' || v_order.id::text,
    pg_catalog.jsonb_build_object(
      'claimId', p_claim_id, 'paymentId', v_payment.id, 'channel', p_channel, 'amount', v_payment.amount,
      'transferredOn', p_transferred_on, 'evidence', v_evidence, 'observedStatus', p_observed_status,
      'observedBalance', p_observed_balance, 'previousCode', v_claim.last_error_code, 'from', v_claim.stage, 'to', 'completed'));

  perform private.notify_order_claim(p_claim_id, 'refund_completed', '환불이 완료됐어요',
    v_channel_phrase || ' ' || pg_catalog.to_char(v_payment.amount, 'FM999,999,999,999') || '원을 돌려드렸습니다. 이 주문은 취소됐습니다.');

  return pg_catalog.jsonb_build_object('state', 'completed', 'replayed', false, 'orderId', v_order.id, 'amount', v_payment.amount);
end;
$function$;

revoke all on function public.service_complete_order_claim_outside_refund(uuid, text, date, text, text, bigint, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.service_complete_order_claim_outside_refund(uuid, text, date, text, text, bigint, uuid, uuid)
  to service_role;

select private.register_operator_rpc_contract(
  'public.service_complete_order_claim_outside_refund(uuid,text,date,text,text,bigint,uuid,uuid)'::regprocedure,
  'sales.manage', 'service_finish', true);

commit;
notify pgrst, 'reload schema';
