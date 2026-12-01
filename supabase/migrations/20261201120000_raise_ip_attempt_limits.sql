begin;

-- 오픈 전 점검(2026-12-01, 발견 T8-F11) — 가입·재설정 메일과 휴대폰 인증의 접속 IP당 시도 한도를 오픈 몰림에 맞게 올린다.
--
-- 왜: 모바일 통신사·행사장 와이파이는 공인 IP 하나를 여러 사람이 나눠 쓴다. 한도는 앱 서버가 보는 접속 IP 기준이라
-- 같은 IP 뒤의 정상 고객 8명쯤부터 '요청이 너무 많습니다'를 받는다(가입 한 명이 메일 1~2통).
--   · 가입·확인 메일 재전송·비밀번호 재설정 메일: IP당 시간 15 → 60, 하루 40 → 200
--   · 휴대폰 인증번호 문자:                        IP당 시간 10 → 40, 하루 30 → 120
-- 그대로 두는 것: 메일의 이메일당 시간 5(하루 한도 없음), 휴대폰의 회원·번호당 시간 5·하루 10, 문자 60초 간격.
-- IP 하나가 프로젝트 메일 한도를 혼자 쓰지 못하게 하는 역할은 남는다 — 새 시간 한도 60은 Auth 시간당 메일 한도(10,000)의 0.6%다.
--
-- 방법: 두 함수는 이미 배포돼 있고 휴대폰 쪽은 20261127110000에서 한 번 더 바뀌었다. 정의 전체를 다시 쓰지 않고
-- 지금 배포된 정의(pg_get_functiondef)에서 IP 한도 숫자만 앵커 치환한다. 앵커가 정확히 한 번 나오지 않으면 실패해
-- (다른 정의가 이미 바뀐 경우) 조용히 엉뚱한 곳을 고치지 않는다. 함수 소유자·실행 권한은 치환이 그대로 보존하고, 아래에서 다시 명시한다.
-- 운영자 계약(private.operator_rpc_contracts·operator_internal_contracts)에 등록된 함수가 아니라 지문 재등록은 없다.
-- 이 두 함수를 이후 migration에서 정의 전체로 다시 만들면 이 숫자를 지켜야 한다(docs/runbooks/signup-contact-channels.md §13).

create function pg_temp.replace_ip_limit_anchor(fn regprocedure, before_text text, after_text text)
returns void language plpgsql as $$
declare definition text := pg_get_functiondef(fn);
begin
  if cardinality(string_to_array(definition, before_text)) <> 2 then
    raise exception 'unexpected ip limit function: %', fn;
  end if;
  execute replace(definition, before_text, after_text);
end $$;

select pg_temp.replace_ip_limit_anchor('public.service_consume_auth_mail_attempt(text,text,text)'::regprocedure,
  $old$private.auth_mail_abuse_retry_after('ip', p_ip_digest, 15, 40)$old$,
  $new$private.auth_mail_abuse_retry_after('ip', p_ip_digest, 60, 200)$new$);

select pg_temp.replace_ip_limit_anchor('public.service_issue_member_phone_verification(uuid,uuid,text,text,text,text,integer)'::regprocedure,
  $old$private.member_phone_rate_limited('ip', p_ip_digest, 10, 30)$old$,
  $new$private.member_phone_rate_limited('ip', p_ip_digest, 40, 120)$new$);

alter function public.service_consume_auth_mail_attempt(text, text, text) owner to postgres;
alter function public.service_issue_member_phone_verification(uuid, uuid, text, text, text, text, integer) owner to postgres;

revoke all on function public.service_consume_auth_mail_attempt(text, text, text),
  public.service_issue_member_phone_verification(uuid, uuid, text, text, text, text, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.service_consume_auth_mail_attempt(text, text, text),
  public.service_issue_member_phone_verification(uuid, uuid, text, text, text, text, integer)
  to service_role;

commit;
