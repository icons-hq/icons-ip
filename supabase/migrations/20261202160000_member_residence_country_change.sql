begin;
-- 2026-12-02 사용자 결정: 회원이 설정에서 거주 국가·지역을 바꿀 수 있다.
-- 해외에 사는 회원이 가입 때 거주 국가를 대한민국으로 잘못 고르면 해외 신분증 성인 인증이 막히는데, 고칠 길이 없었다.
-- 본인 행 RLS와 열 권한(update residence_country_code, 2026-11-27)은 이미 있어 쓰기 권한은 넓히지 않는다.
--
-- 1. 가입을 마친 회원의 거주 국가가 바뀌면 같은 트랜잭션에서 감사 기록을 남긴다(누가·이전 값·새 값).
--    audit_log.actor_id는 profiles에 NO ACTION FK라 회원 행위를 실으면 계정 행 정리를 막는다 — 회원은 diff의 actorId에 싣는다
--    (inquiry.satisfaction.changed와 같은 방식). 담당자가 SQL로 바꾸면 actorId가 비어 있다.
--    해외 신분증 경로의 국내 회원 판정(private.overseas_domestic_member)이 이 값을 읽기 때문이다.
--    가입 중 처음 고르는 값과 탈퇴 익명화가 값을 비우는 쓰기는 남기지 않는다.
-- 2. 국내 회원 판정 중 인증 번호(+82) 몫을 따로 둔다. my_overseas_adult_request가 이를 domesticByPhone으로 돌려주어,
--    거주 국가만으로 국내 회원인 경우에만 화면이 거주 국가 변경으로 안내한다. +82 번호를 인증한 회원은 거주 국가를
--    바꿔도 국내 회원이다.

create function private.record_member_residence_country_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.audit_log(actor_id, action, target, diff)
  values (null, 'member.residence_country_changed', 'profile:' || new.id::text,
    jsonb_build_object('actorId', (select auth.uid()), 'from', old.residence_country_code, 'to', new.residence_country_code));
  return null;
end $$;
revoke all on function private.record_member_residence_country_change() from public, anon, authenticated, service_role;
create trigger profiles_record_member_residence_country_change after update of residence_country_code on public.profiles
  for each row when (old.onboarded_at is not null and new.residence_country_code is not null
    and old.residence_country_code is distinct from new.residence_country_code)
  execute function private.record_member_residence_country_change();

-- SMS로 인증한 번호가 +82인 회원. 거주 국가와 달리 회원이 고를 수 없는 값이다. 해제된 번호(phone_e164 없음)는 세지 않는다.
create function private.overseas_domestic_phone(p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_user is not null
    and exists (select 1 from private.member_phone_numbers n where n.user_id = p_user and left(n.phone_e164, 3) = '+82');
$$;
revoke all on function private.overseas_domestic_phone(uuid) from public, anon, authenticated, service_role;

-- 판정은 그대로(거주 국가 KR 또는 +82 번호), 번호 몫만 위 함수로 옮긴다. create or replace라 권한은 유지된다.
create or replace function private.overseas_domestic_member(p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_user is not null and (
    exists (select 1 from public.profiles p where p.id = p_user and p.residence_country_code = 'KR')
    or private.overseas_domestic_phone(p_user)
  );
$$;

-- 이미 배포된 함수의 나머지 본문은 그대로 두고 한 줄만 끼워 넣는다(앵커가 정확히 한 번 나오지 않으면 실패).
-- CLI는 migration들을 한 연결로 적용해 앞 migration의 pg_temp 함수가 남아 있으므로 이름을 따로 쓰고 끝에 지운다.
create function pg_temp.patch_residence_function(p_function regprocedure, p_anchor text, p_replacement text)
returns void language plpgsql as $$
declare definition text := pg_get_functiondef(p_function);
begin
  if cardinality(string_to_array(definition, p_anchor)) <> 2 then
    raise exception 'overseas patch anchor must appear exactly once in %', p_function;
  end if;
  execute replace(definition, p_anchor, p_replacement);
end $$;
select pg_temp.patch_residence_function('public.my_overseas_adult_request()'::regprocedure,
  $old$'domesticMember', private.overseas_domestic_member((select auth.uid())),$old$,
  $new$'domesticMember', private.overseas_domestic_member((select auth.uid())),
    'domesticByPhone', private.overseas_domestic_phone((select auth.uid())),$new$);
drop function pg_temp.patch_residence_function(regprocedure, text, text);

commit;
