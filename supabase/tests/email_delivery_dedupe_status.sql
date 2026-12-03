\set ON_ERROR_STOP on
-- 클레임을 받지 못한 발송의 기록 상태 조회(20261202210050). 테이블은 계속 닫혀 있고 상태 한 칸만
-- service_role RPC로 읽는다. claim_email_delivery가 false를 돌려준 세 경우를 그대로 구분한다.
begin;

create function pg_temp.ok(condition boolean, label text) returns void language plpgsql as $$
begin
  if condition is not true then raise exception 'email_delivery_dedupe_status: %', label; end if;
end $$;

-- 권한: 테이블은 모든 롤에 닫혀 있고, 조회 함수는 service_role만 부른다.
select pg_temp.ok(not has_table_privilege('service_role', 'public.email_deliveries', 'select')
  and not has_table_privilege('authenticated', 'public.email_deliveries', 'select')
  and not has_table_privilege('anon', 'public.email_deliveries', 'select'), 'table stays sealed');
select pg_temp.ok(has_function_privilege('service_role', 'public.service_email_delivery_status(text)', 'execute')
  and not has_function_privilege('authenticated', 'public.service_email_delivery_status(text)', 'execute')
  and not has_function_privilege('anon', 'public.service_email_delivery_status(text)', 'execute'), 'service role only');

set local role service_role;

-- 이미 보낸 메일: 클레임은 false, 상태는 sent.
select pg_temp.ok(public.claim_email_delivery('dedupe-status:sent', 'order_confirmation', 'buyer@example.test', '주문 확인'),
  'first claim wins');
select public.complete_email_delivery('dedupe-status:sent', 'sent');
select pg_temp.ok(not public.claim_email_delivery('dedupe-status:sent', 'order_confirmation', 'buyer@example.test', '주문 확인'),
  'sent claim is refused');
select pg_temp.ok(public.service_email_delivery_status('dedupe-status:sent') = 'sent', 'sent status readable');
-- claim_email_delivery와 같은 키 정규화.
select pg_temp.ok(public.service_email_delivery_status(E'  dedupe-status:sent\n') = 'sent', 'key normalized like claim');

-- 다른 시도가 아직 살아 있음: 클레임은 false, 상태는 pending.
select pg_temp.ok(public.claim_email_delivery('dedupe-status:pending', 'order_confirmation', 'buyer@example.test', '주문 확인'),
  'pending first claim');
select pg_temp.ok(not public.claim_email_delivery('dedupe-status:pending', 'order_confirmation', 'buyer@example.test', '주문 확인'),
  'live claim is refused');
select pg_temp.ok(public.service_email_delivery_status('dedupe-status:pending') = 'pending', 'pending status readable');

-- 실패한 발송은 failed로 읽힌다(재시도 상한에 걸린 클레임 거절을 "결과 모름"으로 남기기 위해).
select pg_temp.ok(public.claim_email_delivery('dedupe-status:failed', 'order_confirmation', 'buyer@example.test', '주문 확인'),
  'failed first claim');
select public.complete_email_delivery('dedupe-status:failed', 'failed', 'provider_http_503');
select pg_temp.ok(public.service_email_delivery_status('dedupe-status:failed') = 'failed', 'failed status readable');

-- 기록이 없거나 빈 키는 null이다.
select pg_temp.ok(public.service_email_delivery_status('dedupe-status:missing') is null, 'missing key is null');
select pg_temp.ok(public.service_email_delivery_status(null) is null, 'null key is null');

-- 조회는 아무것도 바꾸지 않는다.
select pg_temp.ok(public.service_email_delivery_status('dedupe-status:pending') = 'pending', 'read does not mutate');

reset role;

-- 조회 함수가 테이블의 다른 칸(받는 사람·제목)을 내보내지 않는다.
select pg_temp.ok(pg_get_function_result('public.service_email_delivery_status(text)'::regprocedure) = 'text',
  'returns status only');

rollback;
