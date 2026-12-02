-- 닫힌 주문 시도에 들어온 결제를 사람 손 없이 마무리한다(2026-12-02 판매 첫날 CS 두 건).
--
-- 1) 닫힌 결제창 결제: 고객이 재주문 등으로 이미 닫힌(canceled) 시도의 결제창에서 결제를 마치고 돌아온다. confirm은 승인 API를
--    부르지 않는다(이중 결제 방지) — 토스는 인증 뒤 10분 안에 승인하지 않은 결제를 EXPIRED로 끝낸다(공식문서 /reference
--    결제 상태). 그 결과를 이 표에 남기고, EXPIRED·ABORTED 웹훅이나 10분 주기 재확인이 '청구 없음(not_charged)'으로 닫는다.
-- 2) 닫힌 시도의 승인: 결제 없이 닫힌(declined·canceled) 시도에 결제사 DONE이 관측되면 돈은 들어왔는데 주문이 없는 것이다. 조회로
--    상점·주문·금액을 대조한 뒤 전액 취소하고 다시 조회해 확인한다(refunded). 확인이 안 되면 다음 재확인이 다시 보고, 결제사가
--    취소를 거절하는 등 사람이 봐야 하면 needs_review다.
-- 판정·돈 이동은 앱(조회·취소 어댑터)이, 상태 전이·임대(lease)·운영 알림·멱등은 이 함수들이 맡는다. 모두 service_role 전용이다.
begin;

create table private.goods_closed_attempt_payments (
  attempt_id uuid primary key references public.payment_attempts(id) on delete restrict,
  order_id uuid not null,
  provider_payment_key text check (provider_payment_key is null or provider_payment_key ~ '^[\x21-\x7e]{1,200}$'),
  detected_via text not null check (detected_via in ('callback', 'webhook')),
  status text not null default 'detected' check (status in ('detected', 'refunded', 'not_charged', 'needs_review')),
  reason_code text check (reason_code is null or reason_code ~ '^[a-z0-9_]{1,80}$'),
  check_count integer not null default 0 check (check_count >= 0),
  next_check_at timestamptz not null default pg_catalog.now(),
  lease_until timestamptz,
  detected_at timestamptz not null default pg_catalog.now(),
  resolved_at timestamptz,
  -- 자동 환불 고객 안내 메일: 보낸(또는 보낼 수 없음이 확정된) 시각과 마지막 시도 시각. 보내지 못했으면 10분 주기 재확인이 다시 보낸다.
  customer_notified_at timestamptz,
  notice_attempted_at timestamptz,
  updated_at timestamptz not null default pg_catalog.now(),
  check ((status = 'detected') = (resolved_at is null))
);
create index goods_closed_attempt_payments_due_idx
  on private.goods_closed_attempt_payments (next_check_at) where status = 'detected';
alter table private.goods_closed_attempt_payments enable row level security;
revoke all on private.goods_closed_attempt_payments from public, anon, authenticated, service_role;
comment on table private.goods_closed_attempt_payments is
  'Payments observed on goods attempts that were already closed (canceled/declined): closed-window returns and DONE after close. The app inquires and fully cancels at the provider; these rows hold the lifecycle (detected -> refunded | not_charged | needs_review).';

-- 앱 어댑터(parseGoodsPaymentAttemptRow)가 읽는 시도 모양.
create function private.closed_attempt_payment_attempt_json(p_attempt_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select pg_catalog.jsonb_build_object(
    'id', a.id, 'provider', a.provider, 'purpose', a.purpose, 'ref_id', a.ref_id, 'amount', a.amount, 'currency', a.currency,
    'idempotency_key', a.idempotency_key, 'provider_order_id', a.provider_order_id,
    'provider_product_code', a.provider_product_code, 'expires_at', a.expires_at)
  from public.payment_attempts a where a.id = p_attempt_id;
$$;
revoke all on function private.closed_attempt_payment_attempt_json(uuid) from public, anon, authenticated, service_role;

-- 관측을 남긴다. 닫힌(canceled·declined) 토스 굿즈 시도만 받는다. 결제창 복귀(callback)는 토스가 미승인 결제를 만료시키는 10분 뒤에
-- 처음 조회하고, 웹훅 관측은 바로 조회한다. 이미 있으면 결제 키만 채우고 조회 시각은 앞당길 수만 있다. '청구 없음'으로 닫힌 건에
-- 웹훅(DONE) 관측이 오면 다시 열어 바로 조회한다.
create function public.service_note_closed_attempt_payment(p_attempt_id uuid, p_payment_key text, p_detected_via text)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  v_attempt public.payment_attempts;
  v_key text := p_payment_key;
  v_row private.goods_closed_attempt_payments;
begin
  if p_detected_via is null or p_detected_via not in ('callback', 'webhook') then
    raise invalid_parameter_value using message = 'closed_attempt_payment_invalid_source';
  end if;
  if v_key is not null and v_key !~ '^[\x21-\x7e]{1,200}$' then v_key := null; end if;
  select * into v_attempt from public.payment_attempts a where a.id = p_attempt_id;
  if not found or v_attempt.provider <> 'toss' or v_attempt.purpose <> 'order' or v_attempt.ref_id is null
    or v_attempt.state not in ('canceled', 'declined') then
    return 'not_applicable';
  end if;
  insert into private.goods_closed_attempt_payments as c (attempt_id, order_id, provider_payment_key, detected_via, next_check_at)
  values (v_attempt.id, v_attempt.ref_id, v_key, p_detected_via,
    case when p_detected_via = 'callback' then pg_catalog.now() + interval '11 minutes' else pg_catalog.now() end)
  on conflict (attempt_id) do update set
    provider_payment_key = coalesce(c.provider_payment_key, excluded.provider_payment_key),
    -- '청구 없음'으로 닫은 뒤 승인(DONE) 웹훅이 오면 다시 연다 — 뒤늦은 승인일 수 있다. 위조된 DONE이면 재조회가 다시 '청구 없음'으로 닫는다.
    status = case when c.status = 'not_charged' and excluded.detected_via = 'webhook' then 'detected' else c.status end,
    resolved_at = case when c.status = 'not_charged' and excluded.detected_via = 'webhook' then null else c.resolved_at end,
    next_check_at = case
      when c.status = 'not_charged' and excluded.detected_via = 'webhook' then pg_catalog.now()
      when c.status = 'detected' then least(c.next_check_at, excluded.next_check_at)
      else c.next_check_at end,
    updated_at = pg_catalog.now()
  returning * into v_row;
  return v_row.status;
end $$;
revoke all on function public.service_note_closed_attempt_payment(uuid, text, text) from public, anon, authenticated, service_role;
grant execute on function public.service_note_closed_attempt_payment(uuid, text, text) to service_role;

-- 한 건의 처리 차례를 잡는다(웹훅이 바로 처리할 때). 처리 중(lease)이거나 이미 닫혔으면 null.
create function public.service_claim_closed_attempt_payment(p_attempt_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_row private.goods_closed_attempt_payments;
begin
  update private.goods_closed_attempt_payments c
     set lease_until = pg_catalog.now() + interval '5 minutes', check_count = c.check_count + 1, updated_at = pg_catalog.now()
   where c.attempt_id = p_attempt_id and c.status = 'detected' and (c.lease_until is null or c.lease_until < pg_catalog.now())
  returning * into v_row;
  if not found then return null; end if;
  return pg_catalog.jsonb_build_object('attempt', private.closed_attempt_payment_attempt_json(v_row.attempt_id),
    'paymentKey', v_row.provider_payment_key);
end $$;
revoke all on function public.service_claim_closed_attempt_payment(uuid) from public, anon, authenticated, service_role;
grant execute on function public.service_claim_closed_attempt_payment(uuid) to service_role;

-- 재확인할 때가 된 건들의 처리 차례를 잡는다(10분 주기 결제 재확인 크론).
create function public.service_claim_due_closed_attempt_payments(p_limit integer)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_result jsonb;
begin
  if p_limit is null or p_limit < 1 or p_limit > 50 then
    raise invalid_parameter_value using message = 'closed_attempt_payment_invalid_limit';
  end if;
  with due as (
    select c.attempt_id from private.goods_closed_attempt_payments c
     where c.status = 'detected' and c.next_check_at <= pg_catalog.now()
       and (c.lease_until is null or c.lease_until < pg_catalog.now())
     order by c.next_check_at
     limit p_limit
     for update skip locked
  ), claimed as (
    update private.goods_closed_attempt_payments c
       set lease_until = pg_catalog.now() + interval '5 minutes', check_count = c.check_count + 1, updated_at = pg_catalog.now()
      from due where c.attempt_id = due.attempt_id
    returning c.attempt_id, c.provider_payment_key, c.next_check_at
  )
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'attempt', private.closed_attempt_payment_attempt_json(claimed.attempt_id), 'paymentKey', claimed.provider_payment_key)
      order by claimed.next_check_at), '[]'::jsonb)
    into v_result from claimed;
  return v_result;
end $$;
revoke all on function public.service_claim_due_closed_attempt_payments(integer) from public, anon, authenticated, service_role;
grant execute on function public.service_claim_due_closed_attempt_payments(integer) to service_role;

-- 처리 결과를 남긴다. pending은 다음 재확인으로 미룬다(10분 × 횟수, 최대 1시간 — 8회·6시간을 넘기면 needs_review). refunded·needs_review는 운영 알림(system)을 한 번
-- 남긴다 — 자동 환불은 고객 문의에 대비한 안내이고, needs_review만 사람이 볼 일이다. 이미 닫힌 건은 바꾸지 않는다(멱등).
create function public.service_settle_closed_attempt_payment(p_attempt_id uuid, p_status text, p_reason text, p_payment_key text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_row private.goods_closed_attempt_payments;
  v_reason text := case when p_reason ~ '^[a-z0-9_]{1,80}$' then p_reason else null end;
  v_key text := case when p_payment_key ~ '^[\x21-\x7e]{1,200}$' then p_payment_key else null end;
  v_order_number text;
begin
  if p_status is null or p_status not in ('refunded', 'not_charged', 'needs_review', 'pending') then
    raise invalid_parameter_value using message = 'closed_attempt_payment_invalid_status';
  end if;
  select * into v_row from private.goods_closed_attempt_payments c where c.attempt_id = p_attempt_id for update;
  if not found then return null; end if;
  if v_row.status <> 'detected' then
    return pg_catalog.jsonb_build_object('status', v_row.status, 'orderId', v_row.order_id, 'transitioned', false);
  end if;
  -- 결론 없이 8회(약 4~5시간 간격 누적)를 넘기거나 관측 뒤 6시간이 지나면 사람이 본다(돈이 묶였을 수 있다).
  if p_status = 'pending' and (v_row.check_count >= 8 or v_row.detected_at < pg_catalog.now() - interval '6 hours') then
    p_status := 'needs_review';
    v_reason := 'closed_attempt_pending_timeout';
  end if;
  if p_status = 'pending' then
    update private.goods_closed_attempt_payments c
       set lease_until = null, reason_code = coalesce(v_reason, c.reason_code),
           provider_payment_key = coalesce(c.provider_payment_key, v_key),
           next_check_at = pg_catalog.now() + least(interval '1 hour', interval '10 minutes' * greatest(c.check_count, 1)),
           updated_at = pg_catalog.now()
     where c.attempt_id = p_attempt_id;
    return pg_catalog.jsonb_build_object('status', 'detected', 'orderId', v_row.order_id, 'transitioned', false);
  end if;
  update private.goods_closed_attempt_payments c
     set status = p_status, reason_code = coalesce(v_reason, c.reason_code), provider_payment_key = coalesce(c.provider_payment_key, v_key),
         lease_until = null, resolved_at = pg_catalog.now(), updated_at = pg_catalog.now(),
         -- 환불로 닫는 처리자가 바로 안내 메일을 보낸다. 그 사이 재확인이 같은 메일을 다시 집지 않게 시도 시각을 남긴다.
         notice_attempted_at = case when p_status = 'refunded' then pg_catalog.now() else c.notice_attempted_at end
   where c.attempt_id = p_attempt_id;
  if p_status in ('refunded', 'needs_review') then
    select o.order_number into v_order_number from public.orders o where o.id = v_row.order_id;
    insert into private.admin_operation_alerts (event_key, category, title, href)
    values ('closed_attempt_payment:' || p_status || ':' || v_row.attempt_id, 'system',
      left(case when p_status = 'refunded'
        then '닫힌 주문에 승인된 결제를 자동 환불했습니다 · 주문 ' || coalesce(v_order_number, '')
        else '닫힌 주문에 승인된 결제를 자동 환불하지 못했습니다 · 주문 ' || coalesce(v_order_number, '') end, 120),
      '/admin/sales/orders/' || v_row.order_id)
    on conflict (event_key) do nothing;
  end if;
  return pg_catalog.jsonb_build_object('status', p_status, 'orderId', v_row.order_id, 'transitioned', true);
end $$;
revoke all on function public.service_settle_closed_attempt_payment(uuid, text, text, text) from public, anon, authenticated, service_role;
grant execute on function public.service_settle_closed_attempt_payment(uuid, text, text, text) to service_role;

-- 보내지 못한 자동 환불 안내 메일(환불 뒤 3일 안, 마지막 시도 10분 뒤)을 고른다. 고르는 순간 시도 시각을 남긴다.
create function public.service_claim_closed_attempt_refund_notices(p_limit integer)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_result jsonb;
begin
  if p_limit is null or p_limit < 1 or p_limit > 50 then
    raise invalid_parameter_value using message = 'closed_attempt_payment_invalid_limit';
  end if;
  with due as (
    select c.attempt_id from private.goods_closed_attempt_payments c
     where c.status = 'refunded' and c.customer_notified_at is null and c.resolved_at > pg_catalog.now() - interval '3 days'
       and (c.notice_attempted_at is null or c.notice_attempted_at < pg_catalog.now() - interval '10 minutes')
     order by c.resolved_at
     limit p_limit
     for update skip locked
  ), claimed as (
    update private.goods_closed_attempt_payments c set notice_attempted_at = pg_catalog.now(), updated_at = pg_catalog.now()
      from due where c.attempt_id = due.attempt_id
    returning c.attempt_id, c.order_id, c.resolved_at
  )
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('attemptId', claimed.attempt_id, 'orderId', claimed.order_id)
      order by claimed.resolved_at), '[]'::jsonb)
    into v_result from claimed;
  return v_result;
end $$;
revoke all on function public.service_claim_closed_attempt_refund_notices(integer) from public, anon, authenticated, service_role;
grant execute on function public.service_claim_closed_attempt_refund_notices(integer) to service_role;

-- 자동 환불 안내 메일을 보냈다(또는 보낼 수 없음이 확정됐다 — 받는 사람 없음 등). 다시 보내지 않는다.
create function public.service_mark_closed_attempt_refund_notified(p_attempt_id uuid)
returns boolean language sql volatile security definer set search_path = '' as $$
  with marked as (
    update private.goods_closed_attempt_payments c set customer_notified_at = pg_catalog.now(), updated_at = pg_catalog.now()
     where c.attempt_id = p_attempt_id and c.status = 'refunded' and c.customer_notified_at is null
    returning 1)
  select exists(select 1 from marked);
$$;
revoke all on function public.service_mark_closed_attempt_refund_notified(uuid) from public, anon, authenticated, service_role;
grant execute on function public.service_mark_closed_attempt_refund_notified(uuid) to service_role;

-- 고객 안내 메일 템플릿(dedupe 'order_closed_payment_refund:<시도 uuid>'). 운영자 재발송 대상은 아니다.
create function pg_temp.closed_attempt_patch(p_function regprocedure, p_anchor text, p_replacement text)
returns void language plpgsql as $$
declare v_definition text := pg_catalog.pg_get_functiondef(p_function); v_found integer;
begin
  v_found := (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, p_anchor, ''))) / pg_catalog.length(p_anchor);
  if v_found <> 1 then
    raise exception 'closed_attempt_patch_anchor_changed: % (% matches, expected 1)', p_function, v_found;
  end if;
  execute pg_catalog.replace(v_definition, p_anchor, p_replacement);
end $$;

alter table public.email_deliveries drop constraint email_deliveries_template_check;
alter table public.email_deliveries add constraint email_deliveries_template_check check (template = any (array[
  'order_confirmation', 'order_shipped', 'inquiry_answered', 'restock_alert', 'order_virtual_account', 'order_deposit_reversal',
  'order_refund_account', 'order_closed_payment_refund'
]));
select pg_temp.closed_attempt_patch(
  'public.claim_email_delivery(text,text,text,text,interval)'::regprocedure,
  $a$target_template not in ('order_confirmation', 'order_shipped', 'inquiry_answered', 'restock_alert', 'order_virtual_account', 'order_deposit_reversal', 'order_refund_account')$a$,
  $r$target_template not in ('order_confirmation', 'order_shipped', 'inquiry_answered', 'restock_alert', 'order_virtual_account', 'order_deposit_reversal', 'order_refund_account', 'order_closed_payment_refund')$r$
);

commit;
