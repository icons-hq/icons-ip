\set ON_ERROR_STOP on

-- 결제사 밖 환불로 취소 완료(ADR-0055) — 20261203150000_claim_outside_provider_refund.sql
-- 고정하는 것: 실행 권한 봉인·계약 등록, 신원(결제 담당·본인 세션), 대상 판정(가상계좌 계좌 사유 결제확인필요에서 보류한 취소만),
-- 보류 필수·최근 변경 3분 대기(그 사이 자동 재시도 차단), 토스 조회값 대조,
-- 완료 결과(주문 취소·재고 복원·환불 원장 수단·송금 감시 닫힘·감사·구매자 알림), 같은 요청 재생, 완료 뒤 계좌 재시도 차단.

begin;

-- ---------------------------------------------------------------------------
-- 실행 권한(선언적)
-- ---------------------------------------------------------------------------
select 1 / case when
  has_function_privilege('service_role', 'public.service_complete_order_claim_outside_refund(uuid,text,date,text,text,bigint,uuid,uuid)', 'execute')
  and not has_function_privilege('authenticated', 'public.service_complete_order_claim_outside_refund(uuid,text,date,text,text,bigint,uuid,uuid)', 'execute')
  and not has_function_privilege('anon', 'public.service_complete_order_claim_outside_refund(uuid,text,date,text,text,bigint,uuid,uuid)', 'execute')
  and (select count(*) from private.operator_rpc_contracts
    where signature = 'public.service_complete_order_claim_outside_refund(uuid,text,date,text,text,bigint,uuid,uuid)'
      and capability = 'sales.manage' and guard_kind = 'service_finish') = 1
  and (select relrowsecurity from pg_class where oid = 'private.order_claim_outside_refunds'::regclass)
  and not has_table_privilege('service_role', 'private.order_claim_outside_refunds', 'select')
  and not has_table_privilege('authenticated', 'private.order_claim_outside_refunds', 'select')
  and pg_get_constraintdef((select oid from pg_constraint where conname = 'refunds_method_check')) like '%outside_provider%'
then 1 else 0 end as assert_outside_refund_acl;

-- ---------------------------------------------------------------------------
-- 고정 데이터
--   4971: 가상계좌 입금 → 취소 → 결제사가 환불 계좌를 거절(결제확인필요) → 결제사 밖 환불로 완료
--   4972: 카드 결제 취소(가상계좌 아님) — 같은 사유로 멈춰도 대상 아님
--   4973: 가상계좌 입금 → 취소 → 결제사 응답 없음(다른 사유) — 대상 아님
-- ---------------------------------------------------------------------------
create function pg_temp.expect_error(statement text, expected text) returns void language plpgsql as $$
begin
  begin
    execute statement;
  exception when others then
    if position(expected in sqlerrm) > 0 then return; end if;
    raise;
  end;
  raise exception 'Expected error: % (statement %)', expected, statement;
end $$;
grant execute on function pg_temp.expect_error(text, text) to service_role;

insert into auth.users (id, aud, role, email, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values
  ('00000000-0000-4000-8000-000000004971', 'authenticated', 'authenticated', 'outside-buyer@example.test', now(), '{}', '{}', now(), now()),
  ('00000000-0000-4000-8000-000000004979', 'authenticated', 'authenticated', 'outside-operator@example.test', now(), '{}', '{}', now(), now())
on conflict (id) do nothing;
insert into public.profiles (id, email, nickname, birth_date, consents, onboarded_at)
values
  ('00000000-0000-4000-8000-000000004971', 'outside-buyer@example.test', 'outside_buyer', '2000-01-01', '{"terms":true,"privacy":true}'::jsonb, now()),
  ('00000000-0000-4000-8000-000000004979', 'outside-operator@example.test', 'outside_operator', '2000-01-01', '{"terms":true,"privacy":true}'::jsonb, now())
on conflict (id) do update set suspended_at = null, suspension_reason = null;
update public.profiles set role = 'admin' where id = '00000000-0000-4000-8000-000000004979';
insert into private.operator_memberships(profile_id, manager_role) values ('00000000-0000-4000-8000-000000004979', 'primary')
on conflict do nothing;
update private.operator_access_state set configured = true where id;
insert into auth.sessions (id, user_id, created_at, updated_at, not_after)
values
  ('00000000-0000-4000-8000-0000000049a1', '00000000-0000-4000-8000-000000004971', now(), now(), now() + interval '1 hour'),
  ('00000000-0000-4000-8000-0000000049a9', '00000000-0000-4000-8000-000000004979', now(), now(), now() + interval '1 hour');

insert into public.verticals (key, label, color) values ('outside-refund', '결제사 밖 환불', '#000000') on conflict (key) do nothing;
insert into public.ips (id, title, vertical_key) values ('outside-refund-ip', '결제사 밖 환불 IP', 'outside-refund')
on conflict (id) do update set title = excluded.title;
insert into public.goods (id, ip_id, name, price, stock, stock_qty)
values ('outside-refund-good', 'outside-refund-ip', '결제사 밖 환불 상품', 28000, 'ok', 10)
on conflict (id) do update set price = excluded.price, stock = excluded.stock, stock_qty = excluded.stock_qty;

insert into public.orders (id, user_id, status, total, shipping_fee, expires_at, checkout_key, address)
select ('26000000-0000-4000-8000-00000000' || n)::uuid, '00000000-0000-4000-8000-000000004971', 'pending', 31000, 3000,
  now() + interval '15 minutes', ('16000000-0000-4000-8000-00000000' || n)::uuid,
  '{"recipientName":"합성 고객","phone":"01000000000","postalCode":"12345","address1":"합성 주소"}'::jsonb
from unnest(array['4971', '4972', '4973']) as n;
insert into public.order_items (order_id, good_id, qty, unit_price, good_name_snapshot, good_ip_id_snapshot, variant_id)
select o.id, 'outside-refund-good', 1, 28000, '결제사 밖 환불 상품', 'outside-refund-ip',
  (select id from public.goods_variants where good_id = 'outside-refund-good' and is_default)
from public.orders o where o.id::text like '26000000-0000-4000-8000-0000000049%';
update public.goods_variants set stock_qty = stock_qty - 3 where good_id = 'outside-refund-good' and is_default;

insert into public.payment_attempts (
  id, provider, user_id, purpose, ref_id, amount, currency, state, idempotency_key,
  provider_order_id, provider_product_code, claim_token, claim_expires_at, expires_at)
select ('36000000-0000-4000-8000-00000000' || n)::uuid, 'toss', '00000000-0000-4000-8000-000000004971', 'order',
  ('26000000-0000-4000-8000-00000000' || n)::uuid, 31000, 'KRW', 'confirming', 'goods:outside:' || n,
  'O36000000000040008000' || lpad(n, 11, '0'), 'P36000000000040008000' || lpad(n, 11, '0'),
  ('46000000-0000-4000-8000-00000000' || n)::uuid, now() + interval '10 minutes', now() + interval '10 minutes'
from unnest(array['4971', '4972', '4973']) as n;

select 1 / case when public.finalize_goods_payment_awaiting_deposit(
  '36000000-0000-4000-8000-000000004971', '46000000-0000-4000-8000-000000004971', 'outside-key-4971',
  '20', 'X6505636518371', now() + interval '24 hours', false, '88', '110123456789', 'ZHANG SAN') = 'awaiting_deposit'
  and public.finalize_goods_payment_awaiting_deposit(
  '36000000-0000-4000-8000-000000004973', '46000000-0000-4000-8000-000000004973', 'outside-key-4973',
  '20', 'X6505636518373', now() + interval '24 hours', false) = 'awaiting_deposit'
then 1 else 0 end as assert_virtual_accounts_issued;
select (public.claim_goods_payment_reconciliation('36000000-0000-4000-8000-000000004971', '56000000-0000-4000-8000-000000004971', 'outside-smoke-4971'))->>'claim_status' = 'claimed' as claimed_4971 \gset
select (public.claim_goods_payment_reconciliation('36000000-0000-4000-8000-000000004973', '56000000-0000-4000-8000-000000004973', 'outside-smoke-4973'))->>'claim_status' = 'claimed' as claimed_4973 \gset
select 1 / case when public.finalize_goods_payment_reconciliation('36000000-0000-4000-8000-000000004971', '56000000-0000-4000-8000-000000004971', 'approved',
    'outside-key-4971', 'OUTSIDETX4971', null, 'DONE', '가상계좌', '가상계좌', now()) = 'approved'
  and public.finalize_goods_payment_reconciliation('36000000-0000-4000-8000-000000004973', '56000000-0000-4000-8000-000000004973', 'approved',
    'outside-key-4973', 'OUTSIDETX4973', null, 'DONE', '가상계좌', '가상계좌', now()) = 'approved'
  and public.finalize_goods_payment_attempt(
    '36000000-0000-4000-8000-000000004972', '46000000-0000-4000-8000-000000004972', 'approved',
    'card-key-4972', 'CARDTX4972', null, 'DONE', '카드', '4330****', now()) = 'approved'
then 1 else 0 end as assert_payments_approved;

select 1 / case when public.request_order_claim('26000000-0000-4000-8000-000000004971', '00000000-0000-4000-8000-000000004971',
    'cancel', '사용자 주문 취소', 'change_of_mind', null, null, null) = 'auto_approved'
  and public.request_order_claim('26000000-0000-4000-8000-000000004972', '00000000-0000-4000-8000-000000004971',
    'cancel', '사용자 주문 취소', 'change_of_mind', null, null, null) = 'auto_approved'
  and public.request_order_claim('26000000-0000-4000-8000-000000004973', '00000000-0000-4000-8000-000000004971',
    'cancel', '사용자 주문 취소', 'change_of_mind', null, null, null) = 'auto_approved'
then 1 else 0 end as assert_cancel_claims_auto_approved;
select id as claim_4971 from public.order_cancellation_requests where order_id = '26000000-0000-4000-8000-000000004971' \gset
select id as claim_4972 from public.order_cancellation_requests where order_id = '26000000-0000-4000-8000-000000004972' \gset
select id as claim_4973 from public.order_cancellation_requests where order_id = '26000000-0000-4000-8000-000000004973' \gset
select stock_qty as stock_before from public.goods_variants where good_id = 'outside-refund-good' and is_default \gset

-- 부르는 모양: 결제 담당 운영자·본인 세션, 알리페이, 오늘, 송금 내역, 토스 조회값(완료·잔액 그대로).
create function pg_temp.complete_sql(claim uuid, channel text default 'alipay', transferred date default (now() at time zone 'Asia/Seoul')::date,
  evidence text default '알리페이 1,560위안 송금, 거래번호 2026120300001', observed_status text default 'DONE', observed_balance bigint default 31000,
  actor uuid default '00000000-0000-4000-8000-000000004979', session uuid default '00000000-0000-4000-8000-0000000049a9') returns text
language sql immutable as $$
  select format('select public.service_complete_order_claim_outside_refund(%L, %L, %L, %L, %L, %s, %L, %L)',
    claim, channel, transferred, evidence, observed_status, observed_balance, actor, session)
$$;
grant execute on function pg_temp.complete_sql(uuid, text, date, text, text, bigint, uuid, uuid) to service_role;

-- 결제확인필요에서 [취소 보류]를 건 상태(보류 결정과 같은 칸)를 만들고, 3분 대기를 지나도록 마지막 변경 시각을 10분 전으로 옮긴다.
create function pg_temp.hold(claim uuid) returns void language plpgsql as $$
begin
  update public.order_cancellation_requests
  set stage = 'on_hold', held_from = stage, hold_reason = '알리페이 환불 준비 중, 12/28 송금 예정', held_at = now()
  where id = claim;
end $$;
create function pg_temp.age(claim uuid) returns void language plpgsql as $$
begin
  alter table public.order_cancellation_requests disable trigger trg_order_cancellation_requests_updated;
  update public.order_cancellation_requests set updated_at = clock_timestamp() - interval '10 minutes' where id = claim;
  alter table public.order_cancellation_requests enable trigger trg_order_cancellation_requests_updated;
end $$;

-- ---------------------------------------------------------------------------
-- 1. 처리 중(결제사 환불이 진행 중일 수 있음)에는 받지 않는다
-- ---------------------------------------------------------------------------
set local role service_role;
select pg_temp.expect_error(pg_temp.complete_sql(:'claim_4971'), 'outside_refund_claim_not_needs_review');
reset role;

select public.mark_order_cancellation_needs_review(:'claim_4971', null, 'provider_refund_account_invalid');
select public.mark_order_cancellation_needs_review(:'claim_4972', null, 'provider_refund_account_invalid');
select public.mark_order_cancellation_needs_review(:'claim_4973', null, 'provider_unavailable');

-- 보류하지 않은 결제확인필요는 받지 않는다(고객이 계좌를 넣으면 토스 환불이 자동으로 다시 나간다).
set local role service_role;
select pg_temp.expect_error(pg_temp.complete_sql(:'claim_4971'), 'outside_refund_hold_required');
reset role;
-- 보류하면 고객 계좌 입력에 따른 자동 재시도가 시작되지 않는다(이 기능이 기대는 전제).
select pg_temp.hold(:'claim_4971');
select public.service_begin_virtual_account_refund_retry(:'claim_4971') as retry_while_held \gset
select 1 / case when :'retry_while_held' <> 'started'
  and (select stage = 'on_hold' and held_from = 'needs_review' from public.order_cancellation_requests where id = :'claim_4971')
then 1 else 0 end as assert_hold_blocks_auto_retry;
-- 방금 보류한 요청은 3분이 지나야 받는다.
set local role service_role;
select pg_temp.expect_error(pg_temp.complete_sql(:'claim_4971'), 'outside_refund_recently_changed');
reset role;
select pg_temp.age(:'claim_4971');
select pg_temp.hold(:'claim_4972');
select pg_temp.age(:'claim_4972');
select pg_temp.hold(:'claim_4973');
select pg_temp.age(:'claim_4973');
-- 처리 중(결제사 호출 중)에 건 보류는 받지 않는다.
savepoint held_from_processing;
update public.order_cancellation_requests set held_from = 'processing' where id = :'claim_4971';
set local role service_role;
select pg_temp.expect_error(pg_temp.complete_sql(:'claim_4971'), 'outside_refund_claim_not_needs_review');
reset role;
rollback to savepoint held_from_processing;

-- ---------------------------------------------------------------------------
-- 2. 신원·대상·입력 판정(모두 아무것도 바꾸지 않는다)
-- ---------------------------------------------------------------------------
set local role service_role;
-- 운영자가 아닌 사용자(본인 세션), 다른 사람의 세션, 없는 세션, 세션 없음
select pg_temp.expect_error(pg_temp.complete_sql(:'claim_4971', actor => '00000000-0000-4000-8000-000000004971',
  session => '00000000-0000-4000-8000-0000000049a1'), 'outside_refund_permission_required');
select pg_temp.expect_error(pg_temp.complete_sql(:'claim_4971', session => '00000000-0000-4000-8000-0000000049a1'), 'outside_refund_auth_changed');
select pg_temp.expect_error(pg_temp.complete_sql(:'claim_4971', session => '00000000-0000-4000-8000-0000000049ff'), 'outside_refund_auth_changed');
select pg_temp.expect_error(format('select public.service_complete_order_claim_outside_refund(%L, %L, current_date, %L, %L, 31000, %L, null)',
  :'claim_4971', 'alipay', '알리페이 송금 기록', 'DONE', '00000000-0000-4000-8000-000000004979'), 'outside_refund_auth_changed');
-- 대상: 카드 결제, 다른 사유의 결제확인필요
select pg_temp.expect_error(pg_temp.complete_sql(:'claim_4972'), 'outside_refund_payment_unsupported');
select pg_temp.expect_error(pg_temp.complete_sql(:'claim_4973'), 'outside_refund_claim_not_needs_review');
-- 입력: 수단, 송금 내역, 날짜(미래·요청 전)
select pg_temp.expect_error(pg_temp.complete_sql(:'claim_4971', channel => 'paypal'), 'outside_refund_channel_invalid');
select pg_temp.expect_error(pg_temp.complete_sql(:'claim_4971', evidence => ' 송금 '), 'outside_refund_evidence_required');
select pg_temp.expect_error(pg_temp.complete_sql(:'claim_4971', evidence => '알리페이 송금' || chr(7)), 'outside_refund_evidence_required');
select pg_temp.expect_error(pg_temp.complete_sql(:'claim_4971', transferred => (now() at time zone 'Asia/Seoul')::date + 1), 'outside_refund_date_invalid');
select pg_temp.expect_error(pg_temp.complete_sql(:'claim_4971', transferred => (now() at time zone 'Asia/Seoul')::date - 3), 'outside_refund_date_invalid');
-- 토스 조회값: 이미 일부라도 환불됐거나 완료가 아니면 받지 않는다
select pg_temp.expect_error(pg_temp.complete_sql(:'claim_4971', observed_balance => 30000), 'outside_refund_provider_moved');
select pg_temp.expect_error(pg_temp.complete_sql(:'claim_4971', observed_status => 'PARTIAL_CANCELED'), 'outside_refund_provider_moved');
reset role;

select 1 / case when (select stage = 'on_hold' from public.order_cancellation_requests where id = :'claim_4971')
  and (select status = 'paid' from public.orders where id = '26000000-0000-4000-8000-000000004971')
  and not exists (select 1 from private.order_claim_outside_refunds where claim_id = :'claim_4971')
  and not exists (select 1 from public.audit_log where action = 'admin.order.claim_outside_refund_completed')
then 1 else 0 end as assert_rejections_change_nothing;

-- 에스크로 가상계좌는 토스가 구매확정 전까지 정산을 묶어 두므로 받지 않는다(저장점으로 되돌린다).
savepoint escrow_payment;
update private.payment_attempt_virtual_accounts set use_escrow = true where attempt_id = '36000000-0000-4000-8000-000000004971';
set local role service_role;
select pg_temp.expect_error(pg_temp.complete_sql(:'claim_4971'), 'outside_refund_payment_unsupported');
reset role;
rollback to savepoint escrow_payment;

-- 계좌 송금이 접수된 환불은 이미 돈이 나갔을 수 있다 — 받지 않는다(같은 트랜잭션 안의 저장점으로 되돌린다).
savepoint bank_transfer_filed;
update public.refunds set method = 'bank_transfer'
where payment_id = (select id from public.payments where ref_id = '26000000-0000-4000-8000-000000004971' and purpose = 'order');
set local role service_role;
select pg_temp.expect_error(pg_temp.complete_sql(:'claim_4971'), 'outside_refund_ledger_conflict');
reset role;
rollback to savepoint bank_transfer_filed;

-- ---------------------------------------------------------------------------
-- 3. 완료 — 주문 취소·재고 복원·환불 원장·송금 감시·감사·알림
-- ---------------------------------------------------------------------------
set local role service_role;
select public.service_complete_order_claim_outside_refund(:'claim_4971', 'alipay', (now() at time zone 'Asia/Seoul')::date,
  '  알리페이 1,560위안 송금, 거래번호 2026120300001  ', 'DONE', 31000,
  '00000000-0000-4000-8000-000000004979', '00000000-0000-4000-8000-0000000049a9') as result_4971 \gset
reset role;

select 1 / case when (:'result_4971')::jsonb->>'state' = 'completed' and not ((:'result_4971')::jsonb->>'replayed')::boolean
  and ((:'result_4971')::jsonb->>'amount')::bigint = 31000
then 1 else 0 end as assert_completed_result;

select 1 / case when (select stage = 'completed' and status = 'completed' and completed_at is not null
    and held_from is null and hold_reason is null and held_at is null
    from public.order_cancellation_requests where id = :'claim_4971')
  and (select status = 'canceled' from public.orders where id = '26000000-0000-4000-8000-000000004971')
  and (select status = 'refunded' from public.payments where ref_id = '26000000-0000-4000-8000-000000004971' and purpose = 'order')
  and not exists (select 1 from public.order_cancellation_claims where order_id = '26000000-0000-4000-8000-000000004971')
  and (select stock_qty = :stock_before + 1 from public.goods_variants where good_id = 'outside-refund-good' and is_default)
then 1 else 0 end as assert_order_canceled_and_stock_restored;

select 1 / case when (
  select r.status = 'done' and r.method = 'outside_provider' and r.amount = 31000 and r.cancellation_request_id = :'claim_4971'
    and r.handled_by = '00000000-0000-4000-8000-000000004979' and r.filed_at is not null and r.completed_at is not null
    and r.settlement_note = '알리페이 · ' || to_char((now() at time zone 'Asia/Seoul')::date, 'YYYY-MM-DD')
      || ' 송금 · 알리페이 1,560위안 송금, 거래번호 2026120300001'
  from public.refunds r join public.payments p on p.id = r.payment_id
  where p.ref_id = '26000000-0000-4000-8000-000000004971' and p.purpose = 'order'
) and (
  select o.channel = 'alipay' and o.amount = 31000 and o.evidence = '알리페이 1,560위안 송금, 거래번호 2026120300001'
    and o.observed_provider_status = 'DONE' and o.observed_balance = 31000 and o.recorded_by = '00000000-0000-4000-8000-000000004979'
    and o.order_id = '26000000-0000-4000-8000-000000004971'
  from private.order_claim_outside_refunds o where o.claim_id = :'claim_4971'
) then 1 else 0 end as assert_refund_ledger_outside_provider;

-- 결제사 송금이 없는 환불이라 가상계좌 송금 감시는 바로 '처리 완료(결제사 밖)'로 닫혀 7일 뒤 경고로 올라오지 않는다.
select 1 / case when (
  select count(*) = 1 and bool_and(w.state = 'resolved' and w.resolved_at is not null
    and w.resolved_by = '00000000-0000-4000-8000-000000004979' and w.resolution_note = '결제사 밖 환불 기록 · 알리페이')
  from private.virtual_account_refund_watches w where w.order_id = '26000000-0000-4000-8000-000000004971'
) then 1 else 0 end as assert_refund_watch_resolved;

select 1 / case when (
  select count(*) = 1 and bool_and(l.actor_id = '00000000-0000-4000-8000-000000004979' and l.diff->>'claimId' = :'claim_4971'
    and l.diff->>'channel' = 'alipay' and (l.diff->>'amount')::bigint = 31000 and l.diff->>'observedStatus' = 'DONE'
    and l.diff->>'previousCode' = 'provider_refund_account_invalid' and l.diff->>'from' = 'on_hold')
  from public.audit_log l where l.action = 'admin.order.claim_outside_refund_completed'
    and l.target = 'order:26000000-0000-4000-8000-000000004971'
) and exists (
  select 1 from public.notifications n where n.source_id = :'claim_4971' and n.user_id = '00000000-0000-4000-8000-000000004971'
    and n.title = '환불이 완료됐어요' and n.body = '알리페이로 31,000원을 돌려드렸습니다. 이 주문은 취소됐습니다.'
    and n.dedupe_key like 'claim:refund_completed:%'
) then 1 else 0 end as assert_audited_and_buyer_notified;

-- 알림톡 환불 완료 판정은 결제사 취소·계좌 송금만 확인된 환불로 본다 — 이 환불은 해당하지 않는다(문구가 사실과 달라서).
select 1 / case when not exists (select 1 from private.kakao_claim_settlement(:'claim_4971'))
then 1 else 0 end as assert_no_alimtalk_settlement;

-- ---------------------------------------------------------------------------
-- 4. 같은 요청 재생, 완료 뒤 계좌 재시도·다른 기록 차단
-- ---------------------------------------------------------------------------
set local role service_role;
select 1 / case when (public.service_complete_order_claim_outside_refund(:'claim_4971', 'wechat_pay', (now() at time zone 'Asia/Seoul')::date,
    '위챗페이 다른 내용', 'DONE', 31000, '00000000-0000-4000-8000-000000004979', '00000000-0000-4000-8000-0000000049a9'))->>'replayed' = 'true'
then 1 else 0 end as assert_replay_returns_completed;
reset role;
select 1 / case when (select channel = 'alipay' from private.order_claim_outside_refunds where claim_id = :'claim_4971')
  and (select count(*) = 1 from public.audit_log where action = 'admin.order.claim_outside_refund_completed')
  and public.service_begin_virtual_account_refund_retry(:'claim_4971') = 'not_applicable'
then 1 else 0 end as assert_replay_changes_nothing;

-- 운영자가 고르는 환불 수단에는 결제사 밖 환불이 없다(기록 전용).
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000004979', true);
select set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', '00000000-0000-4000-8000-000000004979')::text, true);
select pg_temp.expect_error(format('select public.admin_record_order_claim_refund(%L, %L, %L, null)', :'claim_4972', 'outside_provider', 'filed'),
  'invalid refund method');
reset role;

rollback;
