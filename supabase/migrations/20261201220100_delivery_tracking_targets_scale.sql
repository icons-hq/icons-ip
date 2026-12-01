-- 택배 추적: 배송 중 건수가 늘어도 한 회차가 문장 시한(8초) 안에 끝나게 한다(2026-11-30 총점검 T2-F06 · T8-F02 · T5-F05).
--
-- 추적 cron 한 회차는 DB 함수 세 개를 부른다: 대상 고르기(service_delivery_tracking_targets) → 기록 → 배송완료 판정
-- (service_complete_tracked_deliveries). 대상 고르기와 판정의 후보 고르기는 배송 중인 모든 배송 건마다 SQL 함수
-- (shipment_current_trackings · tracking_latest_event · shipment_trackings_delivered)를 부른 뒤에야 상한만큼 골랐다.
-- 점검에서는 배송 중 약 9천 건에서 대상 고르기가 8.6~9.0초로 회차 전체가 실패했고(evidence/T2/measure/b5-tracking-targets-time.txt),
-- 2026-12-01 재측정(로컬)에서는 대상 고르기가 배송 중 9,525건에서 0.2~0.4초 · 32,078건에서 0.7~1.3초였고(점검의 8.6초는 다시
-- 나오지 않았다), 판정의 후보 고르기가 9,525건에서 4.3~4.8초 · 32,078건에서 12초였다 — 배송 건마다 판정 함수가 안쪽 함수의 계획을
-- 다시 세워 건당 약 0.4~0.5ms가 들고, 배송 중 건수에 그대로 비례한다. 둘 다 배송 중인 모든 건에 함수를 부르는 같은 모양이라 함께 고친다.
--
-- 1. 대상 고르기(service_delivery_tracking_targets)
--    - 배송 중 택배 건의 운송장(대표 + 추가)을 함수 호출 없이 한 번에 읽고 조회 기록(마지막 조회 시각)과 맞춰 후보를 차례로 세운 뒤,
--      앞에서부터 그 후보만 "기준 시각 이후 최근 기록이 배달완료인가"를 판정해 상한이 차면 멈춘다.
--    - 고르는 대상과 순서는 전과 같다: 최근 30일 발송한 배송 중 택배(취소 주문 제외)의 운송장 가운데 조회 간격이 지났고 기준 시각 이후
--      최근 기록이 배달완료가 아닌 것을, 한 번도 조회하지 않은 것 → 오래 조회하지 않은 것 → 먼저 발송한 것 → 택배사 · 번호 순으로.
--      판정은 지금과 같은 함수(private.tracking_latest_event)와 같은 기준 시각(출고지시 전달 → 발주확인 → 발송 등록)을 쓴다.
--    - 바뀌는 것 하나: 추적 서비스가 조회하지 못하는 택배사(`carrier_unsupported` — 운영은 우체국 키만 있어 한진 등이 해당)가 매시간
--      차례를 차지하지 않는다. 어떤 택배사의 운송장이 최근 하루 안에 "조회 못 함"으로 답했으면 그 택배사의 운송장은 (조회한 적이
--      있든 없든) 고르지 않는다. 마지막 "조회 못 함" 답에서 하루가 지나면 다시 한 회차만큼만 물어본다 — 조회할 수 없는 택배사 하나가
--      쓰는 차례는 하루에 한 회차 상한 이하다. 키를 넣으면 늦어도 하루 안에 스스로 조회가 시작된다(바로 시작하려면
--      docs/runbooks/delivery-tracking.md의 문장으로 그 조회 기록을 지운다). 판단은 택배사 단위다 — 어댑터는 택배사와 설정만으로
--      이 답을 정한다(lib/fulfillment/tracking/adapter.server.ts).
--    - 시그니처 · STABLE · security definer · search_path · 실행 권한(service_role만)과 돌려주는 모양은 그대로다.
--
-- 2. 판정의 후보 고르기(service_complete_tracked_deliveries)
--    - 판정 함수(private.shipment_trackings_delivered — 모든 운송장의 최근 기록이 배달완료이고 반송 기록이 없음)는 그대로 두고 손대지 않는다.
--    - 그 판정이 참이려면 반드시 있어야 하는 조건 하나를 먼저 본다: 대표 운송장에 기준 시각 이후 '배달완료' 기록이 있는가(색인 조회).
--      배달완료 기록이 하나도 없는 배송 건은 판정할 것이 없으므로 판정 함수를 부르지 않는다. 고르는 후보 집합과 순서(발송 순, 상한)는 전과 같다.
--    - 잠금 순서(주문 → 배송 건, 기다리지 않음), 잠근 뒤 재판정, 보류 · 되돌림 제외, 전이와 기록은 그대로다.
--
-- 색인: 배송 중 택배 건만 담는 부분 색인(전체 배송 건이 쌓여도 배송 중 건수만큼만 읽는다)과, "조회 못 함"으로 답한 조회 기록만 담는 부분 색인.
-- 두 함수는 운영자 계약(private.operator_rpc_contracts · operator_internal_contracts)에 등록돼 있지 않다(service_role 전용 cron 경로).
begin;

create index if not exists order_shipments_shipping_parcel_idx on public.order_shipments (shipped_at, id)
  where status = 'shipping' and delivery_method = 'parcel';
create index if not exists shipment_tracking_polls_unsupported_idx on private.shipment_tracking_polls (last_polled_at)
  where last_error_code = 'carrier_unsupported';

-- 지금 정의에서 출발했는지 확인한다. 배포된 본문이 이 migration이 읽은 것과 다르면 덮어쓰지 않고 멈춘다.
do $guard$
begin
  if (select md5(p.prosrc) from pg_proc p where p.oid = 'public.service_delivery_tracking_targets(integer)'::regprocedure)
    is distinct from '565a064b4c0b25e304b9ad1942a78c8b' then
    raise exception 'service_delivery_tracking_targets_definition_changed';
  end if;
end $guard$;

create or replace function public.service_delivery_tracking_targets(p_limit integer) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare settings private.delivery_tracking_settings; due_before timestamptz; unsupported_before timestamptz; quiet_carriers text[];
  candidate record; target_key text; picked text[] := '{}'::text[]; targets jsonb := '[]'::jsonb;
begin
  if p_limit is null or p_limit not between 1 and 200 then raise invalid_parameter_value using message = 'invalid_delivery_tracking_limit'; end if;
  select * into settings from private.delivery_tracking_settings where singleton;
  if not found or not settings.auto_delivery_enabled then return jsonb_build_object('enabled', false); end if;
  due_before := now() - make_interval(mins => settings.poll_interval_minutes);
  -- 최근 하루 안에 추적 서비스가 조회하지 못한다고 답한(carrier_unsupported) 택배사의 운송장은 고르지 않는다 — 조회할 수 없는 택배사가
  -- 매시간 차례를 차지하지 않게 한다. 마지막 답에서 하루가 지나면 다시 한 회차만큼 물어본다(키를 넣었으면 그때부터 조회된다).
  unsupported_before := least(due_before, now() - interval '1 day');
  quiet_carriers := array(select distinct poll.carrier from private.shipment_tracking_polls poll
    where poll.last_error_code = 'carrier_unsupported' and poll.last_polled_at >= unsupported_before);
  -- 후보: 배송 중 택배 건의 지금 운송장(대표 + 추가)과 기준 시각. private.shipment_current_trackings와 같은 규칙을 배송 건마다 함수를
  -- 부르지 않고 한 번에 읽는다. 조회 간격이 지난 것만, 한 번도 조회하지 않은 것 → 오래 조회하지 않은 것 → 먼저 발송한 것 순으로 세운다.
  for candidate in
    select tracking.carrier, tracking.tracking_number, tracking.since
    from (
      select s.carrier, s.tracking_number, s.shipped_at, coalesce(s.exported_at, o.confirmed_at, s.shipped_at) as since
      from public.order_shipments s join public.orders o on o.id = s.order_id
      where s.status = 'shipping' and s.delivery_method = 'parcel' and o.status <> 'canceled' and s.shipped_at >= now() - interval '30 days'
        and s.carrier is not null and s.tracking_number is not null
      union all
      select x.carrier, x.tracking_number, s.shipped_at, coalesce(s.exported_at, o.confirmed_at, s.shipped_at)
      from public.order_shipments s join public.orders o on o.id = s.order_id
      join public.order_shipment_extra_trackings x on x.shipment_id = s.id
      where s.status = 'shipping' and s.delivery_method = 'parcel' and o.status <> 'canceled' and s.shipped_at >= now() - interval '30 days'
    ) tracking
    left join private.shipment_tracking_polls poll on poll.carrier = tracking.carrier and poll.tracking_number = tracking.tracking_number
    where (poll.last_polled_at is null or poll.last_polled_at < due_before)
      and not (tracking.carrier = any(quiet_carriers))
    order by poll.last_polled_at nulls first, tracking.shipped_at, tracking.carrier, tracking.tracking_number
  loop
    target_key := candidate.carrier || ':' || candidate.tracking_number;
    -- 같은 번호를 쓰는 배송 건(합포장 · 같은 받는 분 합배송)이 여럿이면 번호는 한 번만 고른다.
    continue when target_key = any(picked);
    -- 이 후보만 판정한다: 기준 시각 이후 최근 기록이 배달완료인 운송장은 조회하지 않는다(배송완료 판정을 기다리는 중이다).
    continue when (private.tracking_latest_event(candidate.carrier, candidate.tracking_number, candidate.since)).status is not distinct from 'delivered';
    picked := picked || target_key;
    targets := targets || jsonb_build_array(jsonb_build_object('carrier', candidate.carrier, 'trackingNumber', candidate.tracking_number));
    exit when cardinality(picked) >= p_limit;
  end loop;
  return jsonb_build_object('enabled', true, 'provider', settings.provider, 'targets', targets);
end $$;
revoke all on function public.service_delivery_tracking_targets(integer) from public, anon, authenticated, service_role;
grant execute on function public.service_delivery_tracking_targets(integer) to service_role;

-- 판정의 후보 고르기: 지금 정의에서 바꿀 줄만 앵커 치환한다(앵커가 정확히 한 번 나오지 않으면 멈춘다).
create function pg_temp.delivery_tracking_scale_patch(p_function regprocedure, p_pairs text[]) returns void
language plpgsql set search_path = '' as $$
declare definition text := pg_get_functiondef(p_function); i integer;
begin
  if array_length(p_pairs, 1) is null or array_length(p_pairs, 1) % 2 <> 0 then raise exception 'delivery_tracking_scale patch pairs'; end if;
  for i in 1 .. array_length(p_pairs, 1) / 2 loop
    if (length(definition) - length(replace(definition, p_pairs[2 * i - 1], ''))) / length(p_pairs[2 * i - 1]) <> 1 then
      raise exception '% anchor % must appear once', p_function, i;
    end if;
    definition := replace(definition, p_pairs[2 * i - 1], p_pairs[2 * i]);
  end loop;
  execute definition;
end $$;

select pg_temp.delivery_tracking_scale_patch('public.service_complete_tracked_deliveries(integer)'::regprocedure, array[
$a$  select coalesce(array_agg(c.id order by c.shipped_at, c.id), '{}'::uuid[]) into candidates from (
    select s.id, s.shipped_at from public.order_shipments s join public.orders o on o.id = s.order_id$a$,
$a$  -- 판정 함수(shipment_trackings_delivered)는 배송 건마다 부르기에 무겁다. 판정이 참이려면 반드시 있어야 하는 조건 — 대표 운송장에
  -- 기준 시각 이후 '배달완료' 기록이 있다 — 을 색인으로 먼저 보고, 그런 배송 건만 발송 순으로 판정해 상한이 차면 멈춘다(2026-12-01).
  -- 고르는 후보와 순서는 전과 같다. offset 0은 판정 함수가 안쪽 훑기로 내려가 모든 배송 중 건에 불리는 것을 막는다.
  select coalesce(array_agg(c.id order by c.shipped_at, c.id), '{}'::uuid[]) into candidates from (
    select ready.id, ready.shipped_at from (
    select s.id, s.shipped_at from public.order_shipments s join public.orders o on o.id = s.order_id$a$,
$a$      and private.shipment_trackings_delivered(s.id)
    order by s.shipped_at, s.id limit p_limit) c;$a$,
$a$      and exists(select 1 from private.shipment_tracking_events e where e.carrier = s.carrier and e.tracking_number = s.tracking_number
        and e.status = 'delivered' and e.occurred_at >= coalesce(s.exported_at, o.confirmed_at, s.shipped_at))
    order by s.shipped_at, s.id offset 0) ready
    where private.shipment_trackings_delivered(ready.id)
    order by ready.shipped_at, ready.id limit p_limit) c;$a$
]);

drop function pg_temp.delivery_tracking_scale_patch(regprocedure, text[]);

-- 같은 시그니처를 다시 정의해 실행 권한은 그대로지만, 봉인을 한 번 더 적어 둔다(service_role만 실행).
revoke all on function public.service_complete_tracked_deliveries(integer) from public, anon, authenticated, service_role;
grant execute on function public.service_complete_tracked_deliveries(integer) to service_role;

notify pgrst, 'reload schema';
commit;
