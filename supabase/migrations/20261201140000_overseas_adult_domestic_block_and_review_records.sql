begin;

-- 오픈 전 점검(T5-F01·T4-F04) 후속, 2026-12-01 사용자 결정.
--
-- 1. 국내 회원은 해외 신분증 경로를 쓰지 않고 휴대폰 본인확인(KCP)으로 성인 인증한다. 해외 회원은 계속 받는다.
--    국내 회원 = 가입 때 고른 거주 국가가 KR이거나, SMS로 인증한 휴대폰 번호가 +82인 회원.
--    거주 국가가 비어 있고(2026-11-27 이전 가입) 인증한 번호도 없는 회원은 해외 회원일 수 있어 막지 않는다.
--    이미 승인된 해외 인증은 그대로 두고, 새 접수·심사 대기 목록·사진 열람만 막는다.
-- 2. 담당자가 신분증 사진을 열거나 결정을 내리면 같은 트랜잭션에서 감사 기록과 개인정보 접속기록을 남긴다.
--    생년월일·사진·이름은 어느 기록에도 싣지 않는다. 신청 행은 30일(승인은 1년) 뒤 지워지지만 이 기록은 남는다.

create function private.overseas_domestic_member(p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_user is not null and (
    exists (select 1 from public.profiles p where p.id = p_user and p.residence_country_code = 'KR')
    or exists (select 1 from private.member_phone_numbers n where n.user_id = p_user and left(n.phone_e164, 3) = '+82')
  );
$$;

-- 열람·결정 기록. 호출한 함수와 같은 트랜잭션이라 기록이 실패하면 열람·결정도 되돌아간다.
-- 감사 기록에는 접수번호와 결정만, 개인정보 접속기록에는 신분증을 본 대상 회원(ID)과 접수번호·결정만 남긴다.
-- 접속지(IP)는 DB가 알 수 없어 비워 둔다(서버 경유 기록과 같은 이유). 열람은 원문 확인(reveal)으로 센다.
create function private.record_overseas_review_access(p_actor uuid, p_user uuid, p_request_no bigint, p_step text, p_decision text)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  detail jsonb := jsonb_build_object('step', p_step, 'requestNo', p_request_no);
begin
  if p_step is null or p_step not in ('opened', 'decided') then
    raise invalid_parameter_value using message = 'overseas_review_step_invalid';
  end if;
  if p_decision is not null then detail := detail || jsonb_build_object('decision', p_decision); end if;
  insert into public.audit_log(actor_id, action, target, diff)
  values (p_actor, 'admin.overseas_adult.review_' || p_step, 'overseas_adult_request:' || p_request_no,
    detail - 'step');
  perform public.service_record_operator_pii_access(
    p_actor, 'reveal', 'overseas_adult', '/api/admin/overseas-adult', null::inet,
    case when p_user is null then 'none' else 'member' end,
    case when p_user is null then '{}'::uuid[] else array[p_user] end,
    case when p_user is null then 0 else 1 end,
    detail);
end $$;

-- 이미 배포된 함수의 나머지 본문(한도·행 잠금·파기·연령 판정)은 그대로 두고 필요한 줄만 끼워 넣는다.
create function pg_temp.patch_overseas_function(p_function regprocedure, p_anchor text, p_replacement text)
returns void language plpgsql as $$
declare definition text := pg_get_functiondef(p_function);
begin
  if cardinality(string_to_array(definition, p_anchor)) <> 2 then
    raise exception 'overseas patch anchor must appear exactly once in %', p_function;
  end if;
  execute replace(definition, p_anchor, p_replacement);
end $$;

-- 새 접수는 사진 예약(reserve_overseas_adult_photo)이 부르는 이 함수 한 곳에서 막는다.
select pg_temp.patch_overseas_function('public.begin_overseas_adult_request()'::regprocedure,
  $old$if actor is null or private.is_account_write_fenced(actor) or not private.overseas_member_active(actor)$old$,
  $new$if private.overseas_domestic_member(actor) then
    raise insufficient_privilege using message='overseas_domestic_member';
  end if;
  if actor is null or private.is_account_write_fenced(actor) or not private.overseas_member_active(actor)$new$);

-- 화면과 업로드 경로가 같은 판정을 읽는다.
select pg_temp.patch_overseas_function('public.my_overseas_adult_request()'::regprocedure,
  $old$'domesticVerified', private.adult_verification_valid((select auth.uid())),$old$,
  $new$'domesticVerified', private.adult_verification_valid((select auth.uid())),
    'domesticMember', private.overseas_domestic_member((select auth.uid())),$new$);

-- 이미 접수된 국내 회원의 신청은 심사 대상에서 빼 둔다. 담당자가 열 수 없으니 기한(24시간)이 지나면 사진이 파기된다.
select pg_temp.patch_overseas_function('public.overseas_review_queue()'::regprocedure,
  $old$and user_id<>actor and private.overseas_member_active(user_id) order by submitted_at limit 100$old$,
  $new$and user_id<>actor and private.overseas_member_active(user_id) and not private.overseas_domestic_member(user_id)
      order by submitted_at limit 100$new$);

select pg_temp.patch_overseas_function('public.open_overseas_adult_review(uuid,text)'::regprocedure,
  $old$and private.overseas_member_active(user_id) and state='pending' and expires_at>clock_timestamp()$old$,
  $new$and private.overseas_member_active(user_id) and not private.overseas_domestic_member(user_id)
      and state='pending' and expires_at>clock_timestamp()$new$);
select pg_temp.patch_overseas_function('public.open_overseas_adult_review(uuid,text)'::regprocedure,
  $old$return jsonb_build_object('share',r.key_share,$old$,
  $new$perform private.record_overseas_review_access(actor, r.user_id, r.request_no, 'opened', null);
  return jsonb_build_object('share',r.key_share,$new$);

select pg_temp.patch_overseas_function('public.decide_overseas_adult_review(uuid,text,date,boolean)'::regprocedure,
  $old$perform private.overseas_queue_destruction(p_id,decision);$old$,
  $new$perform private.record_overseas_review_access((select auth.uid()), r.user_id, r.request_no, 'decided', decision);
  perform private.overseas_queue_destruction(p_id,decision);$new$);

revoke all on function private.overseas_domestic_member(uuid), private.record_overseas_review_access(uuid, uuid, bigint, text, text)
  from public, anon, authenticated, service_role;
revoke all on function public.begin_overseas_adult_request(), public.my_overseas_adult_request(),
  public.reserve_overseas_adult_photo(uuid,text,boolean), public.overseas_review_queue(),
  public.open_overseas_adult_review(uuid,text), public.decide_overseas_adult_review(uuid,text,date,boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.my_overseas_adult_request(), public.reserve_overseas_adult_photo(uuid,text,boolean),
  public.overseas_review_queue(), public.open_overseas_adult_review(uuid,text),
  public.decide_overseas_adult_review(uuid,text,date,boolean) to authenticated;

-- 본문이 바뀐 운영자 RPC의 계약 지문을 ACL 재설정 뒤에 같은 분류로 다시 등록한다.
select private.register_operator_rpc_contract('public.overseas_review_queue()'::regprocedure,'platform.manage','manual',true);
select private.register_operator_rpc_contract('public.open_overseas_adult_review(uuid,text)'::regprocedure,'platform.manage','manual',true);
select private.register_operator_rpc_contract('public.decide_overseas_adult_review(uuid,text,date,boolean)'::regprocedure,'platform.manage','manual',true);

commit;
