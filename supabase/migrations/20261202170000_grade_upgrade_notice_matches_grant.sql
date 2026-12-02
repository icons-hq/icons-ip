-- 승급 알림이 실제로 지급한 등급 혜택 쿠폰만큼만 말하게 한다 (2026-12-02).
--
-- 운영에 등급 혜택 쿠폰 정의가 하나도 없는 채로 12/2 판매가 열리자, 등급이 오른 회원
-- 100여 명에게 "등급 혜택 쿠폰은 쿠폰함에서 확인할 수 있어요" 알림이 쿠폰함 링크와 함께 나갔고
-- 쿠폰함은 비어 있었다(고객 문의 발생). 알림 문구가 지급 결과와 상관없이 고정돼 있었기 때문이다.
--
-- 1. private.grant_grade_benefit_coupons 가 이번 호출로 새로 넣은 장수를 돌려준다(void → integer).
--    거름·잠금·발급 순서는 그대로다.
-- 2. 자동 재산정(private.recalculate_loyalty_grade)과 운영자 수동 보정(public.admin_adjust_loyalty_grade)은
--    새로 넣은 쿠폰이 한 장 이상일 때만 쿠폰함으로 안내하고, 없으면 회원 등급 혜택 화면으로 안내한다.
--    강등 뒤 재승급처럼 같은 알림을 다시 띄울 때도 그때의 지급 결과로 문구·링크를 바꾼다.
-- 3. 이미 나간 승급 알림 중 등급 혜택 쿠폰을 하나도 받지 않은 회원의 것은 같은 문구로 고친다
--    (읽음 여부·시각은 그대로 둔다).

-- ── 1. 지급 장수를 돌려주는 승급 지급 ─────────────────────────────────────────

drop function private.grant_grade_benefit_coupons(uuid, public.loyalty_grade, public.loyalty_grade);

create function private.grant_grade_benefit_coupons(
  p_user_id uuid,
  p_from_grade public.loyalty_grade,
  p_to_grade public.loyalty_grade
)
returns integer
language plpgsql
set search_path = ''
as $function$
declare
  r record;
  v_granted integer := 0;
begin
  for r in
    select coupon.*, private.coupon_issue_expiry(coupon,statement_timestamp()) as held_expiry
    from public.coupons as coupon
    where coupon.status = 'active'
      and private.coupon_recipient_reason(coupon.recipient_segment,p_user_id) is null
      -- 이미 끝난 정의는 발급하지 않는다 — 쓸 수 없는 쿠폰을 혜택이라 말하며
      -- 유한 발급 한도만 소모하게 된다.
      and (coupon.ends_at is null or coupon.ends_at > now())
      and (coupon.issue_starts_at is null or coupon.issue_starts_at<=statement_timestamp())
      and (coupon.issue_starts_at is null or coupon.issue_ends_at is null or coupon.issue_ends_at>statement_timestamp())
      and coupon.grade_benefit is not null
      and coupon.grade_benefit_cadence = 'upgrade'
      and coupon.grade_benefit > p_from_grade
      and coupon.grade_benefit <= p_to_grade
    order by coupon.code
    for update
  loop
    if r.issue_limit is not null and r.issued_count >= r.issue_limit then
      continue;
    end if;

    if exists (
      select 1 from public.user_coupons as held
      where held.coupon_code = r.code and held.user_id = p_user_id
    ) then
      continue;
    end if;

    update public.coupons
    set issued_count = issued_count + 1
    where code = r.code;

    insert into public.user_coupons (coupon_code, user_id, issued_source, expires_at)
    values (r.code, p_user_id, 'grade_benefit', r.held_expiry);

    v_granted := v_granted + 1;
  end loop;

  return v_granted;
end;
$function$;

revoke all on function private.grant_grade_benefit_coupons(uuid, public.loyalty_grade, public.loyalty_grade)
  from public, anon, authenticated, service_role;

-- ── 2-1. 자동 재산정 ─────────────────────────────────────────────────────────

create or replace function private.recalculate_loyalty_grade(p_user_id uuid)
returns public.loyalty_grade
language plpgsql
set search_path = ''
as $function$
declare
  c_window constant interval := interval '90 days';
  v_current public.loyalty_grade;
  v_spend bigint;
  v_item_count bigint;
  v_policy public.loyalty_settings;
  v_manual_floor public.loyalty_grade;
  v_next public.loyalty_grade;
  v_granted integer;
begin
  -- 같은 유저의 동시 재산정(두 주문이 동시에 paid)을 직렬화한다.
  select profile.loyalty_grade
  into v_current
  from public.profiles as profile
  where profile.id = p_user_id
  for update;

  if not found then
    return null;
  end if;

  select * into strict v_policy from public.loyalty_settings where singleton for share;
  select activity.spend, activity.item_count into v_spend, v_item_count
    from private.loyalty_activity(p_user_id) activity;

  -- 창 안의 수동 보정은 재산정의 바닥이다 — 오프라인 실적 보정이 다음 온라인
  -- 주문 한 건에 지워지면 안 된다(감사 이벤트가 그 근거다). 창을 벗어난 보정은
  -- 온라인 실적과 같은 규칙으로 소멸한다.
  select event.next_grade
  into v_manual_floor
  from public.loyalty_grade_events as event
  where event.user_id = p_user_id
    and event.reason = 'manual_adjustment'
    and event.created_at >= now() - c_window
  order by event.created_at desc
  limit 1;

  v_next := greatest(
    private.loyalty_grade_for_activity(v_spend, v_item_count, v_policy.tiers),
    coalesce(v_manual_floor, 'welcome'::public.loyalty_grade)
  );

  if v_next = v_current then
    return v_current;
  end if;

  update public.profiles
  set loyalty_grade = v_next
  where id = p_user_id;

  insert into public.loyalty_grade_events (user_id, previous_grade, next_grade, reason, basis)
  values (
    p_user_id, v_current, v_next, 'recalculation',
    jsonb_build_object('spend', v_spend, 'itemCount', v_item_count, 'windowDays', 90, 'policyRevision', v_policy.revision, 'criteria', v_policy.tiers)
  );

  if v_next > v_current then
    v_granted := private.grant_grade_benefit_coupons(p_user_id, v_current, v_next);

    -- 쿠폰을 실제로 넣었을 때만 쿠폰함을 말한다 — 지급 중인 정의가 없거나 한도·기간·보유로
    -- 건너뛰었으면 등급 기준 화면으로 안내한다.
    -- 강등 후 재승급도 알림 가치가 있다 — 같은 dedupe 키는 그때의 지급 결과로 다시 띄운다.
    insert into public.notifications (
      user_id, type, title, body, link_path, source_type, source_id, dedupe_key
    )
    values (
      p_user_id,
      'loyalty_grade_upgraded',
      '회원 등급이 올랐어요',
      case
        when v_granted > 0 then format('%s 등급이 되었어요. 등급 혜택 쿠폰은 쿠폰함에서 확인할 수 있어요.', upper(v_next::text))
        else format('%s 등급이 되었어요. 등급 기준은 회원 등급 혜택에서 확인할 수 있어요.', upper(v_next::text))
      end,
      case when v_granted > 0 then '/my/coupons' else '/my/grade-benefits' end,
      'profile',
      p_user_id::text,
      'loyalty:upgrade:' || p_user_id::text || ':' || v_next::text
    )
    on conflict (user_id, dedupe_key) do update set
      body = excluded.body,
      link_path = excluded.link_path,
      read_at = null,
      created_at = now();
  end if;

  return v_next;
end;
$function$;

revoke all on function private.recalculate_loyalty_grade(uuid)
  from public, anon, authenticated, service_role;

-- ── 2-2. 운영자 수동 보정 ────────────────────────────────────────────────────

create or replace function public.admin_adjust_loyalty_grade(p_user_id uuid, p_grade public.loyalty_grade, p_note text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  actor_id uuid := (select auth.uid());
  v_current public.loyalty_grade;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_granted integer;
begin
  perform private.lock_operator_subjects(array[(select auth.uid()),p_user_id]);
  perform private.require_operator_capability('marketing.manage',false);

  if actor_id is null then
    raise exception 'auth_required' using errcode = '28000';
  end if;

  if not public.has_operator_capability('marketing.manage',false) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if v_note is null then
    raise check_violation using message = 'note_required';
  end if;

  select profile.loyalty_grade
  into v_current
  from public.profiles as profile
  where profile.id = p_user_id
  for update;

  if not found then
    raise exception 'member_missing' using errcode = 'P0002';
  end if;

  if v_current is distinct from p_grade then
    update public.profiles
    set loyalty_grade = p_grade
    where id = p_user_id;

    insert into public.loyalty_grade_events (
      user_id, previous_grade, next_grade, reason, actor_id, note
    )
    values (p_user_id, v_current, p_grade, 'manual_adjustment', actor_id, v_note);

    -- 수동 승급도 자동 산정과 같은 대우다(US7) — 혜택 쿠폰과 승급 알림을 함께 준다.
    -- 알림은 실제로 넣은 쿠폰이 있을 때만 쿠폰함을 말한다(자동 재산정과 같은 문구).
    if p_grade > v_current then
      v_granted := private.grant_grade_benefit_coupons(p_user_id, v_current, p_grade);

      insert into public.notifications (
        user_id, type, title, body, link_path, source_type, source_id, dedupe_key
      )
      values (
        p_user_id,
        'loyalty_grade_upgraded',
        '회원 등급이 올랐어요',
        case
          when v_granted > 0 then format('%s 등급이 되었어요. 등급 혜택 쿠폰은 쿠폰함에서 확인할 수 있어요.', upper(p_grade::text))
          else format('%s 등급이 되었어요. 등급 기준은 회원 등급 혜택에서 확인할 수 있어요.', upper(p_grade::text))
        end,
        case when v_granted > 0 then '/my/coupons' else '/my/grade-benefits' end,
        'profile',
        p_user_id::text,
        'loyalty:upgrade:' || p_user_id::text || ':' || p_grade::text
      )
      on conflict (user_id, dedupe_key) do update set
        body = excluded.body,
        link_path = excluded.link_path,
        read_at = null,
        created_at = now();
    end if;
  end if;

  insert into public.audit_log (actor_id, action, target, diff)
  values (
    actor_id,
    'loyalty.grade.adjust',
    'profiles:' || p_user_id::text,
    jsonb_build_object('from', v_current, 'to', p_grade, 'note', v_note)
  );
end;
$function$;

revoke all on function public.admin_adjust_loyalty_grade(uuid, public.loyalty_grade, text)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_adjust_loyalty_grade(uuid, public.loyalty_grade, text)
  to authenticated;

-- ── 3. 이미 나간 승급 알림 바로잡기 ──────────────────────────────────────────
-- 등급 혜택 쿠폰을 한 장도 받지 않은 회원에게 "쿠폰함에서 확인"으로 나간 알림만 고친다.
-- 등급 이름은 dedupe 키 끝(loyalty:upgrade:<회원>:<등급>)에서 읽는다.

update public.notifications as notice
set
  body = format(
    '%s 등급이 되었어요. 등급 기준은 회원 등급 혜택에서 확인할 수 있어요.',
    upper(split_part(notice.dedupe_key, ':', 4))
  ),
  link_path = '/my/grade-benefits'
where notice.type = 'loyalty_grade_upgraded'
  and notice.link_path = '/my/coupons'
  and notice.dedupe_key like 'loyalty:upgrade:%'
  and split_part(notice.dedupe_key, ':', 4) in ('silver', 'gold', 'platinum')
  and not exists (
    select 1
    from public.user_coupons as held
    where held.user_id = notice.user_id
      and held.issued_source = 'grade_benefit'
  );

-- 재정의한 운영자 함수의 지문을 다시 적는다(operator_capability_coverage).
select private.register_operator_rpc_contract('public.admin_adjust_loyalty_grade(uuid,public.loyalty_grade,text)'::regprocedure,'marketing.manage','write',false);
select private.register_operator_internal_contract('public.admin_adjust_loyalty_grade(uuid,public.loyalty_grade,text)'::regprocedure);
