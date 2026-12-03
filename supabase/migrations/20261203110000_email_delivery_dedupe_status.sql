-- 발송 클레임을 받지 못한 호출자가 그 메일의 기록 상태를 읽는 서비스 전용 조회.
--
-- claim_email_delivery가 false를 돌려주는 경우는 셋이다: 이미 보냄(sent), 다른 시도가 아직
-- 살아 있음(pending), 재시도 상한(failed). 앱은 앞의 둘을 "이미 보냄"·"보내는 중"으로 갈라
-- 주문 출고 메일 작업·탈퇴 완료 안내가 끝났는지 판정한다. 그런데 이 상태를 email_deliveries
-- 테이블 직접 조회로 읽고 있었고, 테이블은 처음부터 모든 롤에서 revoke되어 있어(20260807130001)
-- 운영에서 매번 permission denied → "결과 모름"으로 떨어졌다. 테이블 직접 접근 경로를 열지 않고
-- 상태 한 칸만 돌려주는 RPC를 둔다. 키 정규화는 claim_email_delivery와 같다.

create function public.service_email_delivery_status(target_dedupe_key text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select delivery.status
  from public.email_deliveries as delivery
  where delivery.dedupe_key = pg_catalog.btrim(coalesce(target_dedupe_key, ''), E' \t\n\r\f\v');
$$;

alter function public.service_email_delivery_status(text) owner to postgres;

-- ⚠️ Supabase default privileges는 신규 함수에 anon/authenticated/service_role execute를
--    자동 부여한다. public만 revoke해서는 봉인되지 않는다.
revoke all on function public.service_email_delivery_status(text)
  from public, anon, authenticated, service_role;
grant execute on function public.service_email_delivery_status(text)
  to service_role;
