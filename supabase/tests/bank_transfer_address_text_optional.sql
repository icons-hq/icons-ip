\set ON_ERROR_STOP on
-- 무통장 입금·배송지 변경·부분 취소 송금: 근거 옆의 메모·사유를 적지 않아도 처리된다(migration 20261128102000).
-- KC 도우미(helpers/goods_kc_fixture.sql)를 앞에 붙여 돌린다. 한 트랜잭션 안에서 합성 주문을 실제 경로
-- (place_order → 입금 확인 → 배송지 변경 → 부분 취소 → 송금 완료 기록)로 만들고 끝에 되돌린다 — 실결제·실송금 없음.
--  1. 기한 연장: 사유 없이도 연장된다 / 사유를 적은 호출도 그대로 / 200자 초과는 거절 / 주문당 한 번은 그대로
--  2. 입금 내역 연결 확정: 입금액이 주문 금액과 같으면 메모 없이도 결제완료까지 가고 확인 메모는 입금 내역으로 만들어진다 /
--     짧은 메모는 뒤에 붙는다 / 메모를 적은 호출은 적은 글 그대로 / 200자 초과는 거절 /
--     입금액이 주문 금액과 다르면 이유(5자 이상)가 없을 때 거절하고, 이유를 적으면 전처럼 확정한다 /
--     직접 확인의 '입금 근거'는 여전히 필수 / 확정이 안 된 입금은 목록에 남는다
--  3. 배송지 변경: 사유·고객 동의 값 없이도 바뀌고 이력의 사유는 빈 글('')이다 / 같은 요청 재전송은 같은 결과 /
--     사유만 다른 재전송은 충돌 / 500자 초과·제어 문자는 거절 / 사유를 적은 호출도 그대로 / 결제금액·배송비는 그대로 /
--     감사 기록의 고객 동의 값은 넘어온 그대로(값 없음·true·false)
--  4. 부분 취소 송금 완료 기록: 확인 메모 없이도 완료된다(빈 글로 저장) / 송금 근거는 여전히 필수 / 300자 초과는 거절 /
--     같은 요청 재전송은 같은 결과 / 메모를 적은 호출도 그대로
begin;
create function pg_temp.bt_id(kind text, n integer) returns uuid language sql immutable as $$select md5('bank-text-optional:'||kind||':'||n)::uuid$$;
create function pg_temp.bt_assert(ok boolean, label text) returns void language plpgsql as $$begin
 if ok is distinct from true then raise exception 'Bank transfer text assertion failed: %', label; end if; end $$;
create function pg_temp.bt_error(q text, expected text) returns void language plpgsql as $$begin
 begin execute q; exception when others then if sqlstate = expected or sqlerrm = expected then return; end if; raise; end;
 raise exception 'Expected rejection: %', expected; end $$;
-- 운영자 1(관리자·주매니저)의 로그인 세션. 송금 완료 기록은 세션까지 확인한다.
create function pg_temp.bt_auth() returns void language plpgsql as $$begin
 perform set_config('request.jwt.claim.sub', '', true);
 perform set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', pg_temp.bt_id('user', 1),
  'session_id', pg_temp.bt_id('session', 1))::text, true);
end $$;
grant execute on function pg_temp.bt_id(text, integer), pg_temp.bt_assert(boolean, text), pg_temp.bt_error(text, text), pg_temp.bt_auth() to authenticated;

insert into auth.users(id, aud, role, email, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
 select pg_temp.bt_id('user', n), 'authenticated', 'authenticated', 'bank-text-optional-'||n||'@example.test', now(), '{}', '{}', now(), now() from generate_series(1, 2) n;
insert into auth.sessions(id, user_id, created_at, updated_at, not_after)
 values (pg_temp.bt_id('session', 1), pg_temp.bt_id('user', 1), clock_timestamp(), clock_timestamp(), clock_timestamp() + interval '1 hour');
insert into public.profiles(id, email, nickname, birth_date, consents, onboarded_at, role)
 select pg_temp.bt_id('user', n), 'bank-text-optional-'||n||'@example.test', 'bto_'||n, '2000-01-01', '{"terms":true,"privacy":true}'::jsonb, now(),
  (case when n = 1 then 'admin' else 'user' end)::public.user_role from generate_series(1, 2) n
 on conflict (id) do update set email = excluded.email, nickname = excluded.nickname, birth_date = excluded.birth_date, consents = excluded.consents,
  onboarded_at = excluded.onboarded_at, role = excluded.role;
insert into private.operator_memberships(profile_id, manager_role) values (pg_temp.bt_id('user', 1), 'primary');
insert into public.ips(id, title, vertical_key, published_at) values ('bank-text-optional-ip', 'TEST 무통장 메모 IP', 'character', now());
insert into public.goods(id, ip_id, name, price, stock, stock_qty, allow_bank_transfer, published_at)
 values ('bank-text-optional-good', 'bank-text-optional-ip', 'TEST 무통장 메모 상품', 20000, 'ok', 50, true, null);
-- KC 합성 검토자(helpers/goods_kc_fixture.sql)는 역할 설정 전 DB에서 운영자가 아니므로 미리 주매니저로 둔다.
insert into auth.users(id, aud, role, email, raw_app_meta_data, created_at, updated_at)
 values (('47c47700'||left(md5('bank-text-optional-good'), 24))::uuid, 'authenticated', 'authenticated', 'bank-text-optional-kc@example.test', '{"testFixture":"goods-kc"}', now(), now());
insert into private.operator_memberships(profile_id, manager_role) values (('47c47700'||left(md5('bank-text-optional-good'), 24))::uuid, 'primary');
select pg_temp.publish_goods_kc_fixture('bank-text-optional-good');
-- 재고 부족 부분 취소 스위치(4절). 운영에서는 운영 스위치 화면이 켠다.
update private.return_fee_deduction_settings set partial_cancel_enabled = true, partial_cancel_evidence = 'TEST 무통장 메모 선택 스모크',
 partial_cancel_enabled_at = clock_timestamp() where singleton;

-- 무통장 주문 n: 상품 2개. 주문과 함께 입금 대기 기록(결제 시도)이 열린다.
create function pg_temp.bt_order(n integer) returns uuid language plpgsql as $$
begin
 insert into public.cart_items(user_id, good_id, qty, variant_id)
  values (pg_temp.bt_id('user', 2), 'bank-text-optional-good', 2, (select id from public.goods_variants where good_id = 'bank-text-optional-good' and is_default));
 return public.place_order(pg_temp.bt_id('user', 2),
  jsonb_build_object('recipientName', 'TEST 수령인', 'phone', '01012345678', 'postalCode', '06236', 'address1', 'TEST 합성 주소 '||n),
  pg_temp.bt_id('checkout', n), 'bank_transfer'::public.order_payment_method);
end $$;
-- 입금 내역 n: 금액을 따로 주지 않으면 주문 n의 금액 그대로, 입금 시각은 고정(만들어지는 확인 메모를 글자 그대로 비교한다).
create function pg_temp.bt_deposit(n integer, order_id uuid, amount bigint default null) returns uuid language plpgsql as $$
begin
 perform public.record_bank_deposits('bank-text-optional', jsonb_build_array(jsonb_build_object('externalId', 'bto-dep-'||n,
  'depositedAt', '2026-11-27T01:05:00Z', 'depositorName', 'TEST 입금자'||n, 'amount', coalesce(amount, (select total from public.orders where id = order_id)))));
 return (select id from public.bank_deposits where source = 'bank-text-optional' and external_id = 'bto-dep-'||n);
end $$;
create function pg_temp.bt_memo(order_id uuid) returns text language sql security definer as $$
 select memo from public.bank_transfer_confirmations where bank_transfer_confirmations.order_id = bt_memo.order_id$$;
create function pg_temp.bt_generated_memo(n integer, order_id uuid) returns text language sql security definer as $$
 select '입금 내역 연결 · TEST 입금자'||n||' · '||to_char(total, 'FM999,999,999,999,999,990')||'원 · 2026-11-27 10:05 KST' from public.orders where id = order_id$$;
create function pg_temp.bt_head(op integer) returns private.order_partial_cancellations language sql security definer as $$
 select * from private.order_partial_cancellations where operation_id = pg_temp.bt_id('partial', op)$$;
grant execute on function pg_temp.bt_memo(uuid), pg_temp.bt_generated_memo(integer, uuid), pg_temp.bt_head(integer) to authenticated;

select pg_temp.bt_order(1) as order_a \gset
select pg_temp.bt_order(2) as order_b \gset
select pg_temp.bt_order(3) as order_c \gset
select pg_temp.bt_order(4) as order_d \gset
select pg_temp.bt_order(5) as order_e \gset
select pg_temp.bt_deposit(1, :'order_a') as deposit_a \gset
select pg_temp.bt_deposit(2, :'order_b') as deposit_b \gset
select pg_temp.bt_deposit(3, :'order_c') as deposit_c \gset
select pg_temp.bt_deposit(4, :'order_d') as deposit_d \gset
-- 입금 내역 5는 주문 5의 금액과 다르다(1,000원 — 부분 입금이거나 남의 입금일 수 있는 줄).
select pg_temp.bt_deposit(5, :'order_e', 1000) as deposit_e \gset
select pg_temp.bt_assert((select count(*) = 5 and bool_and(o.status = 'pending' and o.payment_method = 'bank_transfer' and a.state = 'prepared' and a.amount = o.total)
  from public.orders o join public.payment_attempts a on a.purpose = 'order' and a.ref_id = o.id
  where o.id in (:'order_a', :'order_b', :'order_c', :'order_d', :'order_e'))
 and (select count(*) = 4 from (values (:'deposit_a'::uuid, :'order_a'::uuid), (:'deposit_b', :'order_b'), (:'deposit_c', :'order_c'), (:'deposit_d', :'order_d')) pair(deposit_id, order_id)
   join public.bank_deposits d on d.id = pair.deposit_id join public.orders o on o.id = pair.order_id where d.amount = o.total)
 and (select d.amount = 1000 and d.amount <> o.total from public.bank_deposits d, public.orders o where d.id = :'deposit_e' and o.id = :'order_e'),
 'fixture_orders_wait_for_deposit');
create temp table bt_money_before as select id, total, shipping_fee, discount_total, store_credit_total from public.orders
 where id in (:'order_a', :'order_b', :'order_c', :'order_d', :'order_e');
grant select on bt_money_before to authenticated;

-- 1. 기한 연장 ------------------------------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.bt_auth();
-- 사유 없이(null·빈 글·공백)도 연장된다. 감사 기록의 사유는 빈 글이다.
select public.admin_extend_bank_transfer_deadline(:'order_b', null) as extended_b \gset
select pg_temp.bt_assert(:'extended_b'::timestamptz between now() + interval '23 hours' and now() + interval '25 hours', 'extension_without_reason');
-- 주문당 한 번은 그대로다(사유가 비어도 사유가 아니라 이 조건으로 거절된다).
select pg_temp.bt_error(format('select public.admin_extend_bank_transfer_deadline(%L, %L)', :'order_b', '   '), 'bank_transfer_already_extended');
-- 200자를 넘는 사유는 거절하고, 사유를 적은 호출은 전과 같다.
select pg_temp.bt_error(format('select public.admin_extend_bank_transfer_deadline(%L, %L)', :'order_c', repeat('가', 201)), 'invalid extension reason');
select pg_temp.bt_assert(public.admin_extend_bank_transfer_deadline(:'order_c', '  TEST 구매자가 밤에 입금하겠다고 연락  ') > now() + interval '23 hours', 'extension_with_reason');
reset role;
select pg_temp.bt_assert((select count(*) = 2 and bool_and(o.bank_transfer_extended_at is not null and a.expires_at = o.expires_at)
   from public.orders o join public.payment_attempts a on a.purpose = 'order' and a.ref_id = o.id where o.id in (:'order_b', :'order_c'))
 and (select diff->>'reason' = '' and jsonb_typeof(diff->'reason') = 'string' and diff->>'to' is not null from public.audit_log
   where action = 'admin.order.bank_transfer_extended' and target = 'order:'||:'order_b')
 and (select diff->>'reason' = 'TEST 구매자가 밤에 입금하겠다고 연락' from public.audit_log
   where action = 'admin.order.bank_transfer_extended' and target = 'order:'||:'order_c')
 and (select bank_transfer_extended_at is null from public.orders where id = :'order_a'), 'extension_moves_order_and_attempt_and_audits_reason');

-- 2. 입금 내역 연결 확정 ----------------------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.bt_auth();
-- 직접 확인의 '입금 근거'는 여전히 필수다(이 migration이 건드리지 않는다).
select pg_temp.bt_error(format('select public.admin_confirm_bank_transfer_deposit(%L, %L)', :'order_a', ''), 'invalid deposit memo');
select pg_temp.bt_error(format('select public.admin_confirm_bank_transfer_deposit(%L, %L)', :'order_a', '입금'), 'invalid deposit memo');
-- 200자를 넘는 메모는 전처럼 거절하고 입금은 목록에 남는다.
select pg_temp.bt_error(format('select public.admin_confirm_bank_deposit(%L, %L, %L)', :'deposit_a', :'order_a', repeat('가', 201)), 'invalid deposit memo');
-- 입금액이 주문 금액과 같으면 메모 없이 확정된다: 결제완료까지 가고, 확인 메모는 입금 내역(입금자명·금액·입금 시각)으로 만들어진다.
select pg_temp.bt_assert(public.admin_confirm_bank_deposit(:'deposit_a', :'order_a', null) = 'approved', 'deposit_confirmed_without_memo');
select pg_temp.bt_assert(pg_temp.bt_memo(:'order_a') = pg_temp.bt_generated_memo(1, :'order_a') and char_length(pg_temp.bt_memo(:'order_a')) between 5 and 200,
 'confirmation_memo_built_from_deposit_row');
-- 5자보다 짧게 적은 메모는 만든 메모 뒤에 붙는다(짧다고 거절하지 않는다).
select pg_temp.bt_assert(public.admin_confirm_bank_deposit(:'deposit_b', :'order_b', ' 일치 ') = 'approved', 'deposit_confirmed_with_short_memo');
select pg_temp.bt_assert(pg_temp.bt_memo(:'order_b') = pg_temp.bt_generated_memo(2, :'order_b')||' · 일치', 'short_memo_appended');
-- 메모를 적은 호출은 적은 글 그대로 남는다.
select pg_temp.bt_assert(public.admin_confirm_bank_deposit(:'deposit_c', :'order_c', '  TEST 입금자명·금액 대조 완료  ') = 'approved', 'deposit_confirmed_with_memo');
select pg_temp.bt_assert(pg_temp.bt_memo(:'order_c') = 'TEST 입금자명·금액 대조 완료', 'typed_memo_kept');
-- 이미 연결한 입금은 다시 쓰지 못한다(메모가 비어도 그대로).
select pg_temp.bt_error(format('select public.admin_confirm_bank_deposit(%L, %L, %L)', :'deposit_a', :'order_d', ''), 'deposit_already_decided');
reset role;
select pg_temp.bt_assert((select count(*) = 3 and bool_and(status = 'paid' and expires_at is null) from public.orders where id in (:'order_a', :'order_b', :'order_c'))
 and (select count(*) = 3 and bool_and(p.provider = 'bank_transfer' and p.status = 'paid' and p.amount = o.total)
   from public.payments p join public.orders o on o.id = p.ref_id where p.purpose = 'order' and o.id in (:'order_a', :'order_b', :'order_c'))
 and (select status = 'matched' and matched_order_id = :'order_a' and decision_note = '' and decided_by = pg_temp.bt_id('user', 1) from public.bank_deposits where id = :'deposit_a')
 and (select status = 'matched' and decision_note = '일치' from public.bank_deposits where id = :'deposit_b')
 and (select status = 'matched' and decision_note = 'TEST 입금자명·금액 대조 완료' from public.bank_deposits where id = :'deposit_c')
 and (select count(*) = 3 from public.audit_log where action = 'admin.bank_deposit.matched' and target in ('order:'||:'order_a', 'order:'||:'order_b', 'order:'||:'order_c'))
 and (select diff->>'memo' = pg_temp.bt_generated_memo(1, :'order_a') from public.audit_log where action = 'admin.order.bank_transfer_confirmed' and target = 'order:'||:'order_a')
 and (select status = 'pending' from public.orders where id = :'order_d') and (select status = 'unmatched' and decision_note is null from public.bank_deposits where id = :'deposit_d'),
 'matched_deposits_pay_orders_and_keep_only_typed_notes');
-- 입금액이 주문 금액과 다르면(입금 제안의 '금액 다름'과 같은 기준: 입금액 <> 주문 금액) 이유를 5자 이상 적어야 한다.
-- 입금 내역 줄만으로는 근거가 되지 않기 때문이다. 메모가 없거나 5자보다 짧으면 전과 같은 오류(23514 invalid deposit memo)로 거절한다.
set local role authenticated;
select pg_temp.bt_auth();
select pg_temp.bt_error(format('select public.admin_confirm_bank_deposit(%L, %L, null)', :'deposit_e', :'order_e'), 'invalid deposit memo');
select pg_temp.bt_error(format('select public.admin_confirm_bank_deposit(%L, %L, %L)', :'deposit_e', :'order_e', '   '), 'invalid deposit memo');
select pg_temp.bt_error(format('select public.admin_confirm_bank_deposit(%L, %L, %L)', :'deposit_e', :'order_e', ' 일부입금 '), '23514');
reset role;
select pg_temp.bt_assert((select status = 'unmatched' and matched_order_id is null and decision_note is null and decided_by is null from public.bank_deposits where id = :'deposit_e')
 and (select o.status = 'pending' and a.state = 'prepared' from public.orders o join public.payment_attempts a on a.purpose = 'order' and a.ref_id = o.id where o.id = :'order_e')
 and not exists(select 1 from public.bank_transfer_confirmations where order_id = :'order_e')
 and not exists(select 1 from public.audit_log where target = 'order:'||:'order_e' and action like 'admin.bank_deposit.%'), 'amount_mismatch_without_reason_changes_nothing');
-- 이유를 적으면 금액이 달라도 전처럼 확정된다(금액 대조는 이유를 요구할지만 정한다 — 승인·거절은 그대로다).
set local role authenticated;
select pg_temp.bt_auth();
select pg_temp.bt_assert(public.admin_confirm_bank_deposit(:'deposit_e', :'order_e', '  TEST 나머지 금액은 다른 입금으로 확인  ') = 'approved', 'amount_mismatch_with_reason_approves');
reset role;
select pg_temp.bt_assert(pg_temp.bt_memo(:'order_e') = 'TEST 나머지 금액은 다른 입금으로 확인'
 and (select status = 'paid' from public.orders where id = :'order_e')
 and (select count(*) = 1 and bool_and(p.status = 'paid' and p.amount = o.total and p.amount <> 1000)
   from public.payments p join public.orders o on o.id = p.ref_id where p.purpose = 'order' and o.id = :'order_e')
 and (select status = 'matched' and matched_order_id = :'order_e' and decision_note = 'TEST 나머지 금액은 다른 입금으로 확인' from public.bank_deposits where id = :'deposit_e')
 and (select (diff->>'amount')::bigint = 1000 and diff->>'outcome' = 'approved' from public.audit_log where action = 'admin.bank_deposit.matched' and target = 'order:'||:'order_e')
 and (select (diff->>'amount')::bigint = (select total from public.orders where id = :'order_e') and diff->>'memo' = 'TEST 나머지 금액은 다른 입금으로 확인'
   from public.audit_log where action = 'admin.order.bank_transfer_confirmed' and target = 'order:'||:'order_e'), 'amount_mismatch_reason_recorded_and_order_paid_in_full');
-- 확정이 결제완료로 끝나지 않으면(구매자 계정 정지) 입금을 닫지 않는다. 메모가 비어도 실패 사유만 남는다.
update public.profiles set suspended_at = now(), suspension_reason = 'TEST 무통장 메모 스모크 정지' where id = pg_temp.bt_id('user', 2);
set local role authenticated;
select pg_temp.bt_auth();
select pg_temp.bt_assert(public.admin_confirm_bank_deposit(:'deposit_d', :'order_d', '') = 'needs_review', 'suspended_buyer_does_not_approve');
reset role;
update public.profiles set suspended_at = null, suspension_reason = null where id = pg_temp.bt_id('user', 2);
select pg_temp.bt_assert((select status = 'unmatched' and matched_order_id is null and decision_note = '확정 실패: needs_review' from public.bank_deposits where id = :'deposit_d')
 and (select status = 'pending' from public.orders where id = :'order_d')
 and exists(select 1 from public.audit_log where action = 'admin.bank_deposit.match_failed' and target = 'order:'||:'order_d'), 'unapproved_deposit_stays_in_queue');

-- 3. 배송지 변경 ------------------------------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.bt_auth();
select public.admin_order_address_context(:'order_a') as ctx \gset
select pg_temp.bt_assert(:'ctx'::jsonb->>'allowed' = 'true' and :'ctx'::jsonb->'history' = '[]'::jsonb, 'paid_order_address_editable');
select (:'ctx'::jsonb->'address')||'{"recipientName":"TEST 바뀐 수령인","phone":"01099998888"}'::jsonb as next_address \gset
-- 500자를 넘거나 제어 문자가 든 사유는 거절한다.
select pg_temp.bt_error(format('select public.admin_change_order_address(%L, %L, %L, %L, %L, true)', pg_temp.bt_id('address', 1), :'order_a',
 :'ctx'::jsonb->>'revision', :'next_address', repeat('가', 501)), 'invalid_order_address_change');
select pg_temp.bt_error(format('select public.admin_change_order_address(%L, %L, %L, %L, %L, true)', pg_temp.bt_id('address', 1), :'order_a',
 :'ctx'::jsonb->>'revision', :'next_address', E'줄\n바꿈'), 'invalid_order_address_change');
-- 사유도 고객 동의 값도 없이 바뀐다. 사유는 빈 글('')로 남는다.
select public.admin_change_order_address(pg_temp.bt_id('address', 1), :'order_a', (:'ctx'::jsonb->>'revision')::integer, :'next_address'::jsonb, null, null) as receipt \gset
select pg_temp.bt_assert(:'receipt'::jsonb->>'reason' = '' and jsonb_typeof(:'receipt'::jsonb->'reason') = 'string' and :'receipt'::jsonb->>'currentMatches' = 'true'
 and :'receipt'::jsonb#>>'{address,recipientName}' = 'TEST 바뀐 수령인' and public.admin_get_order_address_change(pg_temp.bt_id('address', 1)) = :'receipt'::jsonb,
 'address_changed_without_reason');
-- 같은 요청 재전송은 같은 결과다(빈 글·공백·false 모두 같은 빈 사유). 사유만 다른 재전송은 충돌이다.
select pg_temp.bt_assert(public.admin_change_order_address(pg_temp.bt_id('address', 1), :'order_a', (:'ctx'::jsonb->>'revision')::integer, :'next_address'::jsonb, '', false) = :'receipt'::jsonb
 and public.admin_change_order_address(pg_temp.bt_id('address', 1), :'order_a', (:'ctx'::jsonb->>'revision')::integer, :'next_address'::jsonb, '   ', true) = :'receipt'::jsonb,
 'empty_reason_replay_is_idempotent');
select pg_temp.bt_error(format('select public.admin_change_order_address(%L, %L, %L, %L, %L, true)', pg_temp.bt_id('address', 1), :'order_a',
 :'ctx'::jsonb->>'revision', :'next_address', '다른 사유'), '23505');
-- 낡은 화면(이전 변경 번호)은 전처럼 거절한다.
select pg_temp.bt_error(format('select public.admin_change_order_address(%L, %L, %L, %L, %L, null)', pg_temp.bt_id('address', 2), :'order_a',
 :'ctx'::jsonb->>'revision', :'ctx'::jsonb->'address', ''), 'PT409');
select public.admin_order_address_context(:'order_a') as ctx2 \gset
select pg_temp.bt_assert(jsonb_array_length(:'ctx2'::jsonb->'history') = 1 and :'ctx2'::jsonb#>>'{history,0,reason}' = ''
 and jsonb_typeof(:'ctx2'::jsonb#>'{history,0,reason}') = 'string' and :'ctx2'::jsonb#>>'{history,0,after,phone}' = '01099998888'
 and :'ctx2'::jsonb#>>'{address,recipientName}' = 'TEST 바뀐 수령인', 'history_keeps_empty_reason_as_string');
-- 사유를 적은 호출은 전과 같다.
select public.admin_change_order_address(pg_temp.bt_id('address', 3), :'order_a', (:'ctx2'::jsonb->>'revision')::integer,
 (:'ctx2'::jsonb->'address')||'{"deliveryNote":"TEST 문 앞"}'::jsonb, '  TEST 11/27 고객 전화 요청  ', true) as receipt2 \gset
select pg_temp.bt_assert(:'receipt2'::jsonb->>'reason' = 'TEST 11/27 고객 전화 요청'
 and public.admin_order_address_context(:'order_a')#>>'{history,0,reason}' = 'TEST 11/27 고객 전화 요청', 'address_changed_with_reason');
-- 고객 동의 값은 검사하지 않는다. false로 불러도 바뀌고, 감사 기록에는 넘어온 값이 그대로 남는다(아래 단언).
select public.admin_order_address_context(:'order_a') as ctx3 \gset
select public.admin_change_order_address(pg_temp.bt_id('address', 4), :'order_a', (:'ctx3'::jsonb->>'revision')::integer,
 (:'ctx3'::jsonb->'address')||'{"deliveryNote":"TEST 경비실"}'::jsonb, '', false) as receipt3 \gset
select pg_temp.bt_assert(:'receipt3'::jsonb->>'reason' = '' and :'receipt3'::jsonb#>>'{address,deliveryNote}' = 'TEST 경비실', 'address_changed_without_agreement_flag');
reset role;
select pg_temp.bt_assert((select count(*) = 3 and bool_and(diff ? 'customerAgreed' and diff->>'agreementParty' = 'buyer' and diff->>'shippingFeeUnchanged' = 'true'
    and not (diff ? 'reason')) from public.audit_log where action = 'admin.order.address_changed' and target = 'order:'||:'order_a')
 -- 고객 동의 값은 넘어온 그대로다: 값 없이 부른 1번은 null, true로 부른 3번은 true, false로 부른 4번은 false.
 and (select diff->'customerAgreed' = 'null'::jsonb from public.audit_log where id = pg_temp.bt_id('address', 1))
 and (select diff->'customerAgreed' = 'true'::jsonb from public.audit_log where id = pg_temp.bt_id('address', 3))
 and (select diff->'customerAgreed' = 'false'::jsonb from public.audit_log where id = pg_temp.bt_id('address', 4))
 and (select array_agg(reason order by created_at) = array['', 'TEST 11/27 고객 전화 요청', ''] from private.order_address_changes where order_id = :'order_a')
 and not exists(select 1 from bt_money_before b join public.orders o using (id)
   where (b.total, b.shipping_fee, b.discount_total, b.store_credit_total) is distinct from (o.total, o.shipping_fee, o.discount_total, o.store_credit_total)),
 'address_change_audited_and_money_unchanged');

-- 4. 부분 취소 송금 완료 기록 -------------------------------------------------------------------------------------------------
create function pg_temp.bt_items(order_id uuid) returns jsonb language sql security definer as $$
 select jsonb_build_array(jsonb_build_object('orderItemId', id, 'qty', 1)) from public.order_items where order_items.order_id = bt_items.order_id$$;
create function pg_temp.bt_partial(order_id uuid, op integer) returns jsonb language plpgsql as $$
declare plan jsonb := public.admin_preview_order_partial_cancellation(order_id, pg_temp.bt_items(order_id));
begin
 return public.admin_start_order_partial_cancellation(order_id, pg_temp.bt_items(order_id), 'TEST 11/27 통화 — 품절 상품 1개만 취소', null, false,
  (plan->>'refundAmount')::bigint, pg_temp.bt_id('partial', op), '{"bankName":"TEST 합성은행","accountNumber":"000000001234","accountHolder":"TEST 구매자"}'::jsonb);
end $$;
grant execute on function pg_temp.bt_items(uuid), pg_temp.bt_partial(uuid, integer) to authenticated;
set local role authenticated;
select pg_temp.bt_auth();
select pg_temp.bt_assert(pg_temp.bt_partial(:'order_a', 1) @> '{"state": "awaiting_transfer", "provider": "bank_transfer"}'
 and pg_temp.bt_partial(:'order_c', 2) @> '{"state": "awaiting_transfer", "provider": "bank_transfer"}', 'partial_cancellations_await_transfer');
-- 송금 근거는 여전히 필수다(확인 메모를 적어도 근거가 없거나 짧으면 거절).
select pg_temp.bt_error(format('select public.admin_record_order_partial_cancellation_transfer(%L, %L, %L, %L)', (pg_temp.bt_head(1)).id, '', 'TEST 확인 메모', pg_temp.bt_id('transfer', 1)),
 'partial_cancel_transfer_evidence_required');
select pg_temp.bt_error(format('select public.admin_record_order_partial_cancellation_transfer(%L, %L, %L, %L)', (pg_temp.bt_head(1)).id, 'x', '', pg_temp.bt_id('transfer', 1)),
 'partial_cancel_transfer_evidence_required');
select pg_temp.bt_error(format('select public.admin_record_order_partial_cancellation_transfer(%L, null, null, %L)', (pg_temp.bt_head(1)).id, pg_temp.bt_id('transfer', 1)),
 'partial_cancel_transfer_evidence_required');
-- 300자를 넘는 확인 메모는 거절한다.
select pg_temp.bt_error(format('select public.admin_record_order_partial_cancellation_transfer(%L, %L, %L, %L)', (pg_temp.bt_head(1)).id, 'TEST 이체확인 0001', repeat('가', 301),
 pg_temp.bt_id('transfer', 1)), 'partial_cancel_transfer_evidence_required');
-- 확인 메모 없이 완료된다. 같은 요청 재전송은 같은 결과다.
select pg_temp.bt_assert(public.admin_record_order_partial_cancellation_transfer((pg_temp.bt_head(1)).id, 'TEST 이체확인 0001', null, pg_temp.bt_id('transfer', 1))
  @> '{"state": "completed", "replayed": false}'
 and public.admin_record_order_partial_cancellation_transfer((pg_temp.bt_head(1)).id, 'TEST 이체확인 0001', '', pg_temp.bt_id('transfer', 1)) @> '{"state": "completed", "replayed": true}',
 'transfer_recorded_without_note');
select pg_temp.bt_error(format('select public.admin_record_order_partial_cancellation_transfer(%L, %L, %L, %L)', (pg_temp.bt_head(1)).id, 'TEST 다른 증빙', '', pg_temp.bt_id('transfer', 9)),
 'partial_cancel_transfer_already_recorded');
-- 메모를 적은 호출은 전과 같다.
select pg_temp.bt_assert(public.admin_record_order_partial_cancellation_transfer((pg_temp.bt_head(2)).id, '  TEST 이체확인 0002  ', '  TEST 은행 앱 이체 내역으로 확인  ', pg_temp.bt_id('transfer', 2))
  @> '{"state": "completed", "replayed": false}', 'transfer_recorded_with_note');
-- 화면이 읽는 기록: 빈 메모는 빈 글(문자열)로, 송금 근거는 적은 글 그대로 내려온다.
select pg_temp.bt_assert((select entry->>'state' = 'completed' and entry->>'transferEvidence' = 'TEST 이체확인 0001' and entry->>'transferNote' = ''
    and jsonb_typeof(entry->'transferNote') = 'string' and entry->>'transferredAt' is not null
   from jsonb_array_elements(public.admin_order_partial_cancellation_context(:'order_a')->'history') entry where entry->>'id' = (pg_temp.bt_head(1)).id::text)
 and (select entry->>'transferNote' = 'TEST 은행 앱 이체 내역으로 확인'
   from jsonb_array_elements(public.admin_order_partial_cancellation_context(:'order_c')->'history') entry where entry->>'id' = (pg_temp.bt_head(2)).id::text),
 'history_reads_empty_note_as_string');
reset role;
select pg_temp.bt_assert((select state = 'completed' and completed_at is not null and transferred_by = pg_temp.bt_id('user', 1) and transferred_at is not null
    and transfer_operation_id = pg_temp.bt_id('transfer', 1) and transfer_evidence = 'TEST 이체확인 0001' and transfer_note = '' from pg_temp.bt_head(1))
 and (select state = 'completed' and transfer_evidence = 'TEST 이체확인 0002' and transfer_note = 'TEST 은행 앱 이체 내역으로 확인' from pg_temp.bt_head(2))
 and (select count(*) = 2 and bool_and(purge_after > now()) from private.order_partial_cancellation_refund_accounts
   where partial_cancellation_id in ((pg_temp.bt_head(1)).id, (pg_temp.bt_head(2)).id))
 and (select diff->>'evidence' = 'TEST 이체확인 0001' and diff->>'note' = '' and jsonb_typeof(diff->'note') = 'string' and (diff->>'refundAmount')::bigint = (pg_temp.bt_head(1)).refund_amount
   from public.audit_log where action = 'admin.order.partial_cancellation_transferred' and diff->>'partialCancellationId' = (pg_temp.bt_head(1)).id::text)
 and exists(select 1 from public.notifications where dedupe_key = 'partial-cancel:transferred:'||(pg_temp.bt_head(1)).id)
 and exists(select 1 from public.notifications where dedupe_key = 'partial-cancel:transferred:'||(pg_temp.bt_head(2)).id), 'transfer_completion_recorded_and_notified');
-- CHECK는 글자 수 하한만 풀렸다: 앞뒤 공백·300자 초과는 여전히 거절한다.
select pg_temp.bt_error(format('update private.order_partial_cancellations set transfer_note = %L where id = %L', ' 공백 ', (pg_temp.bt_head(1)).id), '23514');
select pg_temp.bt_error(format('update private.order_partial_cancellations set transfer_note = %L where id = %L', repeat('가', 301), (pg_temp.bt_head(1)).id), '23514');
select pg_temp.bt_error(format('update private.order_partial_cancellations set transfer_note = null where id = %L', (pg_temp.bt_head(1)).id), '23514');

-- 5. 봉인: 네 함수는 로그인한 운영자 세션(authenticated)만 부른다 ----------------------------------------------------------------
select pg_temp.bt_assert(bool_and(has_function_privilege('authenticated', signature, 'execute') and not has_function_privilege('anon', signature, 'execute')
  and not has_function_privilege('service_role', signature, 'execute')), 'sealed_to_authenticated')
from unnest(array['public.admin_confirm_bank_deposit(uuid,uuid,text)', 'public.admin_extend_bank_transfer_deadline(uuid,text)',
 'public.admin_change_order_address(uuid,uuid,integer,jsonb,text,boolean)', 'public.admin_record_order_partial_cancellation_transfer(uuid,text,text,uuid)']) signature;
rollback;
