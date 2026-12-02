\set ON_ERROR_STOP on
-- 닫힌 주문 시도의 결제 마무리(20261202140000). 합성 데이터만 쓰고 전부 롤백한다. 격리 DB 또는 CI에서만 실행한다.
begin;
create function pg_temp.ok(ok boolean, label text) returns void language plpgsql as $$begin
  if ok is distinct from true then raise exception 'Closed attempt payment assertion: %', label; end if;
end $$;
create function pg_temp.expect_error(statement text, expected text) returns void language plpgsql as $$begin
  begin execute statement; exception when others then if position(expected in sqlerrm) > 0 then return; end if; raise; end;
  raise exception 'Expected error: %', expected;
end $$;

-- 0) 서버 전용: 표·함수는 service_role만, 고객 역할은 닿지 않는다.
select pg_temp.ok(not exists(
  select 1 from unnest(array[
    'public.service_note_closed_attempt_payment(uuid,text,text)', 'public.service_claim_closed_attempt_payment(uuid)',
    'public.service_claim_due_closed_attempt_payments(integer)', 'public.service_settle_closed_attempt_payment(uuid,text,text,text)',
    'public.service_claim_closed_attempt_refund_notices(integer)', 'public.service_mark_closed_attempt_refund_notified(uuid)']) f,
    unnest(array['anon', 'authenticated']) r where has_function_privilege(r, f, 'execute'))
  and has_function_privilege('service_role', 'public.service_note_closed_attempt_payment(uuid,text,text)', 'execute')
  and has_function_privilege('service_role', 'public.service_settle_closed_attempt_payment(uuid,text,text,text)', 'execute')
  and not has_function_privilege('service_role', 'private.closed_attempt_payment_attempt_json(uuid)', 'execute')
  and not exists(select 1 from unnest(array['anon', 'authenticated', 'service_role']) r
    where has_table_privilege(r, 'private.goods_closed_attempt_payments', 'select,insert,update,delete')),
  'closed attempt payment surface is service_role only');

insert into auth.users(id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values ('c7010000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'closed-attempt@example.test', '{}', '{}', now(), now());
insert into public.orders(id, user_id, status, total, address, created_at)
values ('c7020000-0000-4000-8000-000000000001', 'c7010000-0000-4000-8000-000000000001', 'canceled', 104000, '{}', now()),
       ('c7020000-0000-4000-8000-000000000002', 'c7010000-0000-4000-8000-000000000001', 'canceled', 107000, '{}', now()),
       ('c7020000-0000-4000-8000-000000000003', 'c7010000-0000-4000-8000-000000000001', 'pending', 5000, '{}', now());
insert into public.payment_attempts(id, provider, user_id, purpose, ref_id, amount, state, idempotency_key,
  provider_order_id, provider_product_code, expires_at)
values
  ('c7030000-0000-4000-8000-000000000001', 'toss', 'c7010000-0000-4000-8000-000000000001', 'order', 'c7020000-0000-4000-8000-000000000001',
   104000, 'canceled', 'closed-attempt-1', 'Oc703000000004000800000000000001', 'Pc703000000004000800000000000001', now() - interval '20 minutes'),
  ('c7030000-0000-4000-8000-000000000002', 'toss', 'c7010000-0000-4000-8000-000000000001', 'order', 'c7020000-0000-4000-8000-000000000002',
   107000, 'declined', 'closed-attempt-2', 'Oc703000000004000800000000000002', 'Pc703000000004000800000000000002', now() - interval '20 minutes'),
  ('c7030000-0000-4000-8000-000000000003', 'toss', 'c7010000-0000-4000-8000-000000000001', 'order', 'c7020000-0000-4000-8000-000000000003',
   5000, 'prepared', 'closed-attempt-3', 'Oc703000000004000800000000000003', 'Pc703000000004000800000000000003', now() + interval '5 minutes');

-- 1) 관측: 닫힌 시도만 받는다. 열린 시도·없는 시도는 not_applicable이고 행을 만들지 않는다. 잘못된 출처는 거절한다.
select pg_temp.ok(public.service_note_closed_attempt_payment('c7030000-0000-4000-8000-000000000003', 'pk-open', 'webhook') = 'not_applicable'
  and public.service_note_closed_attempt_payment('c7030000-0000-4000-8000-0000000000ff', 'pk-none', 'webhook') = 'not_applicable'
  and not exists(select 1 from private.goods_closed_attempt_payments where attempt_id = 'c7030000-0000-4000-8000-000000000003'),
  'open or missing attempts are not recorded');
select pg_temp.expect_error($q$select public.service_note_closed_attempt_payment('c7030000-0000-4000-8000-000000000001', null, 'browser')$q$,
  'closed_attempt_payment_invalid_source');

-- 결제창 복귀(callback)는 토스 만료 뒤(11분)에 처음 본다. 형식이 틀린 결제 키는 버린다.
select pg_temp.ok(public.service_note_closed_attempt_payment('c7030000-0000-4000-8000-000000000001', 'bad key', 'callback') = 'detected',
  'callback note on closed attempt');
select pg_temp.ok((select provider_payment_key is null and detected_via = 'callback' and next_check_at > now() + interval '10 minutes'
  and status = 'detected' and order_id = 'c7020000-0000-4000-8000-000000000001'
  from private.goods_closed_attempt_payments where attempt_id = 'c7030000-0000-4000-8000-000000000001'),
  'callback note waits for the provider expiry and drops malformed keys');
-- 같은 시도에 웹훅 관측이 오면 결제 키를 채우고 조회 시각을 앞당긴다(늦추지 않는다).
select public.service_note_closed_attempt_payment('c7030000-0000-4000-8000-000000000001', 'pk-1', 'webhook');
select pg_temp.ok((select provider_payment_key = 'pk-1' and next_check_at <= now() and detected_via = 'callback'
  from private.goods_closed_attempt_payments where attempt_id = 'c7030000-0000-4000-8000-000000000001'),
  'later webhook fills the key and brings the check forward');

-- 2) 처리 차례: 임대 중에는 다시 잡히지 않는다. 시도 모양은 앱 어댑터 계약 그대로다.
select pg_temp.ok((select (c->'attempt'->>'id') = 'c7030000-0000-4000-8000-000000000001' and c->>'paymentKey' = 'pk-1'
    and (c->'attempt'->>'amount')::integer = 104000 and c->'attempt'->>'provider_order_id' = 'Oc703000000004000800000000000001'
  from (select public.service_claim_closed_attempt_payment('c7030000-0000-4000-8000-000000000001') c) x),
  'single claim returns the attempt and key');
select pg_temp.ok(public.service_claim_closed_attempt_payment('c7030000-0000-4000-8000-000000000001') is null
  and public.service_claim_due_closed_attempt_payments(5) = '[]'::jsonb,
  'leased rows are not claimed again');
select pg_temp.expect_error($q$select public.service_claim_due_closed_attempt_payments(0)$q$, 'closed_attempt_payment_invalid_limit');

-- 3) 미룸: 임대를 풀고 10분 × 횟수 뒤로 미룬다.
select pg_temp.ok((public.service_settle_closed_attempt_payment('c7030000-0000-4000-8000-000000000001', 'pending', 'provider_payment_in_progress', null)->>'status') = 'detected',
  'pending keeps the row open');
select pg_temp.ok((select lease_until is null and next_check_at > now() + interval '9 minutes' and reason_code = 'provider_payment_in_progress'
  from private.goods_closed_attempt_payments where attempt_id = 'c7030000-0000-4000-8000-000000000001'), 'pending backs off');
update private.goods_closed_attempt_payments set next_check_at = now() - interval '1 second' where attempt_id = 'c7030000-0000-4000-8000-000000000001';
select pg_temp.ok(jsonb_array_length(public.service_claim_due_closed_attempt_payments(5)) = 1, 'due rows are claimed by the sweep');

-- 4) 청구 없음으로 닫으면 운영 알림을 남기지 않는다. 닫힌 건은 다시 바뀌지 않는다(멱등).
select pg_temp.ok((select r->>'status' = 'not_charged' and (r->>'transitioned')::boolean
  from (select public.service_settle_closed_attempt_payment('c7030000-0000-4000-8000-000000000001', 'not_charged', 'provider_payment_expired', null) r) x),
  'not_charged closes the row');
select pg_temp.ok((select r->>'status' = 'not_charged' and not (r->>'transitioned')::boolean
  from (select public.service_settle_closed_attempt_payment('c7030000-0000-4000-8000-000000000001', 'refunded', 'provider_refunded', 'pk-x') r) x)
  and (select status = 'not_charged' and resolved_at is not null and provider_payment_key = 'pk-1'
       from private.goods_closed_attempt_payments where attempt_id = 'c7030000-0000-4000-8000-000000000001')
  and not exists(select 1 from private.admin_operation_alerts where event_key like 'closed_attempt_payment:%:c7030000-0000-4000-8000-000000000001'),
  'resolved rows are immutable and not_charged raises no alert');

-- 5) 닫힌 뒤 승인(DONE) → 자동 환불: 운영 알림(system)을 한 번 남기고 주문 상세로 잇는다. 같은 결과를 다시 남겨도 알림은 하나다.
select public.service_note_closed_attempt_payment('c7030000-0000-4000-8000-000000000002', 'pk-2', 'webhook');
select public.service_claim_closed_attempt_payment('c7030000-0000-4000-8000-000000000002');
select pg_temp.ok((select r->>'status' = 'refunded' and (r->>'transitioned')::boolean and r->>'orderId' = 'c7020000-0000-4000-8000-000000000002'
  from (select public.service_settle_closed_attempt_payment('c7030000-0000-4000-8000-000000000002', 'refunded', 'provider_refunded', 'pk-2') r) x),
  'refunded transition');
select public.service_settle_closed_attempt_payment('c7030000-0000-4000-8000-000000000002', 'refunded', 'provider_refunded', 'pk-2');
select pg_temp.ok((select count(*) = 1 from private.admin_operation_alerts a
  where a.event_key = 'closed_attempt_payment:refunded:c7030000-0000-4000-8000-000000000002' and a.category = 'system'
    and a.href = '/admin/sales/orders/c7020000-0000-4000-8000-000000000002' and a.title like '닫힌 주문에 승인된 결제를 자동 환불했습니다%'),
  'refund raises one system alert');
select pg_temp.expect_error($q$select public.service_settle_closed_attempt_payment('c7030000-0000-4000-8000-000000000002', 'approved', null, null)$q$,
  'closed_attempt_payment_invalid_status');

-- 5a) 자동 환불 안내 메일: 환불로 닫은 처리자가 바로 보내므로 10분 안에는 재시도 대상이 아니다. 10분이 지나도 안 보냈으면 다시 고르고,
--     보냄을 남기면 더는 고르지 않는다.
select pg_temp.ok((select notice_attempted_at is not null and customer_notified_at is null
  from private.goods_closed_attempt_payments where attempt_id = 'c7030000-0000-4000-8000-000000000002')
  and public.service_claim_closed_attempt_refund_notices(10) = '[]'::jsonb, 'fresh refund is not retried within 10 minutes');
update private.goods_closed_attempt_payments set notice_attempted_at = now() - interval '11 minutes' where attempt_id = 'c7030000-0000-4000-8000-000000000002';
select pg_temp.ok(public.service_claim_closed_attempt_refund_notices(10)
  = jsonb_build_array(jsonb_build_object('attemptId', 'c7030000-0000-4000-8000-000000000002', 'orderId', 'c7020000-0000-4000-8000-000000000002')),
  'unsent refund notice is picked again');
select pg_temp.ok(public.service_mark_closed_attempt_refund_notified('c7030000-0000-4000-8000-000000000002')
  and not public.service_mark_closed_attempt_refund_notified('c7030000-0000-4000-8000-000000000002'), 'notified is recorded once');
update private.goods_closed_attempt_payments set notice_attempted_at = now() - interval '11 minutes' where attempt_id = 'c7030000-0000-4000-8000-000000000002';
select pg_temp.ok(public.service_claim_closed_attempt_refund_notices(10) = '[]'::jsonb, 'notified refunds are not picked');

-- 5b) '청구 없음'으로 닫힌 뒤 승인(DONE) 웹훅 관측이 오면 다시 열어 바로 조회한다. 결제창 복귀 관측은 다시 열지 않는다.
select pg_temp.ok(public.service_note_closed_attempt_payment('c7030000-0000-4000-8000-000000000001', 'pk-1', 'callback') = 'not_charged',
  'callback note does not reopen');
select pg_temp.ok(public.service_note_closed_attempt_payment('c7030000-0000-4000-8000-000000000001', 'pk-1', 'webhook') = 'detected',
  'DONE webhook after not_charged reopens');
select pg_temp.ok((select resolved_at is null and next_check_at <= now() from private.goods_closed_attempt_payments where attempt_id = 'c7030000-0000-4000-8000-000000000001'),
  'reopened row is due immediately');

-- 5c) 결론 없이 너무 오래 미뤄지면 사람이 본다(8회 또는 6시간) — 운영 알림이 한 번 올라간다.
update private.goods_closed_attempt_payments set check_count = 8 where attempt_id = 'c7030000-0000-4000-8000-000000000001';
select pg_temp.ok((select r->>'status' = 'needs_review' and (r->>'transitioned')::boolean
  from (select public.service_settle_closed_attempt_payment('c7030000-0000-4000-8000-000000000001', 'pending', 'provider_refund_pending', null) r) x),
  'stale pending escalates to needs_review');
select pg_temp.ok((select reason_code = 'closed_attempt_pending_timeout' from private.goods_closed_attempt_payments where attempt_id = 'c7030000-0000-4000-8000-000000000001')
  and (select count(*) = 1 from private.admin_operation_alerts where event_key = 'closed_attempt_payment:needs_review:c7030000-0000-4000-8000-000000000001'),
  'escalation keeps the reason and raises one alert');

-- 6) 안내 메일 템플릿이 발송 계약(제약·발송 클레임 허용 목록)에 들어 있다.
select pg_temp.ok(pg_get_constraintdef((select oid from pg_constraint where conname = 'email_deliveries_template_check')) like '%order_closed_payment_refund%'
  and position('order_closed_payment_refund' in pg_get_functiondef('public.claim_email_delivery(text,text,text,text,interval)'::regprocedure)) > 0,
  'refund email template is registered');

rollback;
