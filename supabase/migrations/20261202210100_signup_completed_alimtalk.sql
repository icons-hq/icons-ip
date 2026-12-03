begin;

alter table private.kakao_alimtalk_deliveries
  alter column order_id drop not null,
  drop constraint kakao_alimtalk_deliveries_template_check,
  add constraint kakao_alimtalk_deliveries_template_check
    check (template in ('order_confirmation', 'order_shipped', 'signup_completed')),
  add constraint kakao_alimtalk_deliveries_order_required
    check ((template = 'signup_completed') = (order_id is null));

-- 가입 완료와 발송 권한 한 건을 같은 트랜잭션에 기록한다. 로그인·번호 재인증은 기존 완료 시각만 읽는다.
create function public.service_complete_member_onboarding_with_signup_notice(p_user_id uuid, p_require_phone boolean)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  previous_completion timestamptz;
  phone text;
  delivery_id uuid;
  token uuid := extensions.gen_random_uuid();
begin
  select onboarded_at into previous_completion from public.profiles where id = p_user_id for update;
  perform private.complete_member_onboarding(p_user_id, p_require_phone, true);
  if previous_completion is not null then
    return jsonb_build_object('ok', false, 'reason', 'already_onboarded');
  end if;
  if private.is_account_write_fenced(p_user_id)
    or exists (select 1 from public.profiles where id = p_user_id and suspended_at is not null) then
    return jsonb_build_object('ok', false, 'reason', 'account_unavailable');
  end if;
  select n.phone_e164 into phone from private.member_phone_numbers n where n.user_id = p_user_id;
  if phone is null then
    return jsonb_build_object('ok', false, 'reason', 'no_verified_phone');
  end if;
  if phone !~ '^\+821[016789][0-9]{7,8}$' then
    return jsonb_build_object('ok', false, 'reason', 'unsupported_number');
  end if;
  insert into private.kakao_alimtalk_deliveries
    (dedupe_key, template, recipient_user_id, status, claim_token)
    values ('signup_completed:' || p_user_id::text, 'signup_completed', p_user_id, 'pending', token)
    on conflict (dedupe_key) do nothing returning id into delivery_id;
  if delivery_id is null then
    return jsonb_build_object('ok', false, 'reason', 'already_sent');
  end if;
  return jsonb_build_object('ok', true, 'deliveryId', delivery_id, 'claimToken', token, 'recipientNo', '0' || substr(phone, 4));
end;
$$;
alter function public.service_complete_member_onboarding_with_signup_notice(uuid, boolean) owner to postgres;
revoke all on function public.service_complete_member_onboarding_with_signup_notice(uuid, boolean) from public, anon, authenticated, service_role;
grant execute on function public.service_complete_member_onboarding_with_signup_notice(uuid, boolean) to service_role;

notify pgrst, 'reload schema';
commit;
