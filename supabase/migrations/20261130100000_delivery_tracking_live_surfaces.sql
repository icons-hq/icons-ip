-- 택배 추적 실시간 표시(ADR-0033 후속, 2026-11-30 사용자 요청 "다른 택배사든, 우체국이든 실시간으로 동기화되어서 보이고, 최종적으로 배달완료까지 보여야").
--
-- 추적 이벤트 기록·자동 배송완료(20261112230100)는 이미 있고 DB 스위치(private.delivery_tracking_settings)로 닫혀 있다. 이 migration은
-- 그 위에 화면과 알림만 더한다. 스위치가 꺼져 있으면(기본) 아래 읽기는 모두 비어 있고 알림도 생기지 않는다(이벤트가 기록되지 않으므로).
--
--   1. 고객·운영자 배송 진행 읽기 — order_shipments 계산 칸 `shipment_tracking_timeline`. 주문 본인(선물 비공개 주문의 보내는 분 제외 —
--      지점 이름이 받는 분의 동네를 드러낸다)과 운영자만 읽는다. 운송장마다 기준 시각(자동 배송완료 판정과 같은 하한) 이후 이벤트만 싣는다.
--      원본(payload)은 싣지 않는다.
--   2. 배송 출발 알림 — 기준 시각 이후 '배송 출발' 이벤트가 새로 기록되면 주문한 분에게 앱 알림 "오늘 도착 예정이에요"를 한 번 보낸다
--      (배송 건당 한 번). 같은 기록 묶음에 배달완료가 함께 오면 보내지 않도록 커밋 때 판단한다(지연 제약 트리거).
--   3. 운영자 '배송 확인 필요' — 배송현황 추적 요약에 확인할 일(반송·배송 이상·발송 후 2일째 택배사 기록 없음·4일째 이동 없음)과 최근
--      이벤트 지점·설명·마지막 조회 시각을 더하고, 운영 알림 요약 메일(시스템 범주)에 건수를 올린다.
--   4. 즉시 조회 — 운영자가 배송 건 하나의 운송장을 지금 다시 조회하도록 대상만 돌려주는 RPC(출고 권한). 실제 조회·기록·판정은 서버가
--      service_role 경로(service_record_delivery_tracking·service_complete_tracked_deliveries)로 한다. 1분 안에 조회한 운송장은 빼서
--      반복 누름이 외부 조회 한도를 쓰지 않게 한다. 추적 서비스의 변경 알림(웹훅)도 같은 1분 규칙을 쓰는 service 확인 RPC를 거친다.
begin;

-- ---------------------------------------------------------------------------
-- 1. 배송 진행 읽기
-- ---------------------------------------------------------------------------
create function private.shipment_tracking_timeline(p_shipment uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when not coalesce((select auto_delivery_enabled from private.delivery_tracking_settings where singleton), false) then null
    else (select jsonb_build_object(
      'checkedAt', (select max(p.last_polled_at) from private.shipment_current_trackings(s.id) t
        join private.shipment_tracking_polls p on p.carrier = t.carrier and p.tracking_number = t.tracking_number),
      'trackings', coalesce((select jsonb_agg(jsonb_build_object(
          'carrier', t.carrier, 'trackingNumber', t.tracking_number,
          'events', coalesce((select jsonb_agg(jsonb_build_object('status', e.status, 'occurredAt', e.occurred_at,
              'description', e.description, 'location', e.location) order by e.occurred_at desc, e.received_at desc, e.id desc)
            -- 같은 시각·상태·지점의 기록은 하나만 보인다(조회 경로를 바꾸면 — 예: 우체국을 Delivery Tracker에서 공식 API로 — 같은 사건이 다른 열쇠로 다시 온다).
            from (select * from (select distinct on (e.occurred_at, e.status, coalesce(e.location, '')) e.* from private.shipment_tracking_events e
                where e.carrier = t.carrier and e.tracking_number = t.tracking_number and e.occurred_at >= t.since
                order by e.occurred_at, e.status, coalesce(e.location, ''), e.received_at desc, e.id desc) distinct_events
              order by occurred_at desc, received_at desc, id desc limit 50) e), '[]'::jsonb))
        -- 대표 운송장을 먼저, 추가 운송장은 등록 순서대로 둔다.
        order by (t.carrier = s.carrier and t.tracking_number = s.tracking_number) desc,
          (select min(x.created_at) from public.order_shipment_extra_trackings x where x.shipment_id = s.id
            and x.carrier = t.carrier and x.tracking_number = t.tracking_number) nulls first, t.carrier, t.tracking_number)
        from private.shipment_current_trackings(s.id) t), '[]'::jsonb))
      from public.order_shipments s
      where s.id = p_shipment and s.delivery_method = 'parcel' and s.status in ('shipping', 'delivered') and s.shipped_at is not null)
  end;
$$;
revoke all on function private.shipment_tracking_timeline(uuid) from public, anon, authenticated, service_role;

-- PostgREST 계산 칸(`tracking:shipment_tracking_timeline`). 행을 직접 만들어 부르는 호출도 id로 다시 읽어 권한을 본다
-- (shipment_delivery_summary와 같은 모양 — 운영자는 주문 조회 권한 sales.read). 선물 비공개 주문은 order_shipments 직접 읽기와 같은 규칙(gift_direct_order_read_allowed)으로 막는다.
create function public.shipment_tracking_timeline(shipment public.order_shipments) returns jsonb
language sql stable security definer set search_path = '' as $$
  select private.shipment_tracking_timeline(current_shipment.id) from public.order_shipments current_shipment
  join public.orders purchase on purchase.id = current_shipment.order_id
  where current_shipment.id = shipment.id
    and ((purchase.user_id = auth.uid() and public.gift_direct_order_read_allowed(purchase.id))
      or public.has_operator_capability('sales.read', false) or auth.role() = 'service_role');
$$;
revoke all on function public.shipment_tracking_timeline(public.order_shipments) from public, anon, authenticated, service_role;
grant execute on function public.shipment_tracking_timeline(public.order_shipments) to authenticated, service_role, postgres;

-- ---------------------------------------------------------------------------
-- 2. 배송 출발 알림
-- ---------------------------------------------------------------------------
-- 알림 종류 목록은 다른 migration도 늘린다. 지금 제약의 목록을 읽어 한 값만 더한다(목록을 다시 적다가 다른 종류를 빠뜨리지 않게).
do $$
declare definition text; types text[];
begin
  select pg_get_constraintdef(c.oid) into definition from pg_constraint c
    where c.conrelid = 'public.notifications'::regclass and c.conname = 'notifications_type_check';
  select array_agg(m[1] order by m[1]) into types from regexp_matches(definition, '''([a-z0-9_]+)''::text', 'g') m;
  if types is null or cardinality(types) < 10 then raise exception 'notifications_type_check_unreadable: %', definition; end if;
  if not 'order_out_for_delivery' = any(types) then types := types || 'order_out_for_delivery'::text; end if;
  alter table public.notifications drop constraint notifications_type_check;
  -- 다른 migration과 같은 모양(array['a', 'b', ...])으로 다시 만든다 — 다음 migration도 같은 방법으로 목록을 읽을 수 있게.
  execute format('alter table public.notifications add constraint notifications_type_check check (type = any (array[%s]))',
    (select string_agg(quote_literal(t), ', ' order by ordinality) from unnest(types) with ordinality t));
end $$;

-- 커밋 때(지연 제약 트리거) 판단한다: 한 번의 기록에 배송 출발과 배달완료·배송 이상이 함께 오면(조회 간격 사이에 끝난 경우) 이미 늦은 안내라
-- 보내지 않는다. 반송 기록이 있는 운송장(보낸 곳으로 돌아가는 상자)과 18시간보다 오래된 배송 출발(스위치를 켠 첫 조회가 옛 이력을
-- 가져온 경우)도 보내지 않는다.
create function private.notify_tracking_out_for_delivery() returns trigger
language plpgsql security definer set search_path = '' as $$
declare target record;
begin
  if new.status <> 'out_for_delivery' or new.occurred_at < now() - interval '18 hours' then return null; end if;
  for target in
    select distinct s.id as shipment_id, o.id as order_id, o.user_id
    from (select s0.id from public.order_shipments s0 where s0.carrier = new.carrier and s0.tracking_number = new.tracking_number
          union select x.shipment_id from public.order_shipment_extra_trackings x where x.carrier = new.carrier and x.tracking_number = new.tracking_number) hit
    join public.order_shipments s on s.id = hit.id
    join public.orders o on o.id = s.order_id
    cross join lateral private.shipment_current_trackings(s.id) t
    where t.carrier = new.carrier and t.tracking_number = new.tracking_number and new.occurred_at >= t.since
      and s.status = 'shipping' and s.delivery_method = 'parcel' and o.status <> 'canceled' and o.user_id is not null
      and private.gift_direct_order_read_allowed(o.id, o.user_id)
      -- 반송 구간의 배송 출발(보낸 곳으로 돌아가는 상자)과, 같은 기록에 이미 배달완료·배송 이상이 뒤따른 늦은 안내는 보내지 않는다.
      and not exists(select 1 from private.shipment_tracking_events later where later.carrier = new.carrier and later.tracking_number = new.tracking_number
        and later.occurred_at >= t.since
        and (later.status = 'returned' or (later.status in ('delivered', 'exception') and later.occurred_at >= new.occurred_at)))
  loop
    insert into public.notifications(user_id, type, title, body, link_path, source_type, source_id, dedupe_key)
    values (target.user_id, 'order_out_for_delivery', '오늘 도착 예정이에요', '주문한 상품이 배송 출발했어요. 오늘 중에 도착할 예정이에요.',
      '/orders/' || target.order_id::text, 'order', target.order_id::text, 'order:out_for_delivery:' || target.shipment_id::text)
    on conflict (user_id, dedupe_key) do nothing;
  end loop;
  return null;
-- 알림은 보조다. 알림을 만들다 실패해도 커밋(=추적 기록·판정)을 깨지 않는다.
exception when others then
  raise warning 'tracking_out_for_delivery_notify_failed: %', sqlerrm;
  return null;
end $$;
revoke all on function private.notify_tracking_out_for_delivery() from public, anon, authenticated, service_role;
create constraint trigger shipment_tracking_out_for_delivery_notify after insert on private.shipment_tracking_events
  deferrable initially deferred for each row when (new.status = 'out_for_delivery')
  execute function private.notify_tracking_out_for_delivery();

-- ---------------------------------------------------------------------------
-- 3. 운영자 '배송 확인 필요'
-- ---------------------------------------------------------------------------
-- 배송 중 택배 배송 건 하나의 확인할 일. 운송장마다 기준 시각 이후 최근 이벤트로 본다(자동 배송완료 판정과 같은 하한).
--   returned       택배사가 반송으로 기록(기준 시각 이후 한 번이라도 — 반송된 상자는 보낸 곳에 '배달완료'로 끝나므로 최근 기록만 보지 않는다)
--   exception      배송 이상(주소 불명·수취 거절·사고 등)
--   no_record      발송 등록 2일이 지나도록 기준 시각 이후 택배사 기록이 없음(한 번 이상 조회한 뒤, 추적 서비스에 연결되지 않은 택배사 제외)
--                  — 운송장 오기·미집화 의심
--   stalled        마지막 이동 기록이 4일 넘게 멈춤
-- 여러 운송장이면 가장 급한 것 하나(위 순서)를 돌려준다. 스위치가 꺼져 있으면 null이다.
create function private.shipment_tracking_attention(p_shipment uuid) returns text
language sql stable security definer set search_path = '' as $$
  select case when not coalesce((select auto_delivery_enabled from private.delivery_tracking_settings where singleton), false) then null
    else (select case
      when bool_or(exists(select 1 from private.shipment_tracking_events r where r.carrier = t.carrier and r.tracking_number = t.tracking_number
        and r.occurred_at >= t.since and r.status = 'returned')) then 'returned'
      when bool_or(latest.status = 'exception') then 'exception'
      when bool_or(latest.id is null and poll.last_polled_at is not null and poll.last_error_code is distinct from 'carrier_unsupported'
        and s.shipped_at < now() - interval '2 days') then 'no_record'
      when bool_or(latest.id is not null and latest.status <> 'delivered' and latest.occurred_at < now() - interval '4 days') then 'stalled'
      end
      from public.order_shipments s
      cross join lateral private.shipment_current_trackings(s.id) t
      left join lateral (select * from private.tracking_latest_event(t.carrier, t.tracking_number, t.since)) latest on true
      left join private.shipment_tracking_polls poll on poll.carrier = t.carrier and poll.tracking_number = t.tracking_number
      where s.id = p_shipment and s.status = 'shipping' and s.delivery_method = 'parcel')
  end;
$$;
revoke all on function private.shipment_tracking_attention(uuid) from public, anon, authenticated, service_role;

-- 확인할 일이 생긴 시각(운영 알림 요약이 새 건을 가르는 기준). 반송·배송 이상은 그 기록을 받은 시각, 기록 없음은 발송 2일 뒤,
-- 멈춤은 마지막 이동 4일 뒤다. 발송 시각으로 가르면 먼저 발송한 건에 뒤늦게 생긴 문제(대개 반송·이상이 그렇다)를 놓친다.
create function private.shipment_tracking_attention_onset(p_shipment uuid) returns timestamptz
language sql stable security definer set search_path = '' as $$
  select case private.shipment_tracking_attention(p_shipment)
    when 'returned' then (select max(e.received_at) from private.shipment_current_trackings(p_shipment) t
      join private.shipment_tracking_events e on e.carrier = t.carrier and e.tracking_number = t.tracking_number and e.occurred_at >= t.since
      where e.status = 'returned')
    when 'exception' then (select max(latest.received_at) from private.shipment_current_trackings(p_shipment) t
      cross join lateral private.tracking_latest_event(t.carrier, t.tracking_number, t.since) latest where latest.status = 'exception')
    when 'no_record' then (select s.shipped_at + interval '2 days' from public.order_shipments s where s.id = p_shipment)
    when 'stalled' then (select max(latest.occurred_at) + interval '4 days' from private.shipment_current_trackings(p_shipment) t
      cross join lateral private.tracking_latest_event(t.carrier, t.tracking_number, t.since) latest where latest.status <> 'delivered')
  end;
$$;
revoke all on function private.shipment_tracking_attention_onset(uuid) from public, anon, authenticated, service_role;

-- 자동 배송완료 판정(20261112230100)에 반송을 더한다: 기준 시각 이후 반송 기록이 하나라도 있는 운송장은 최근 기록이 '배달완료'여도
-- 근거로 보지 않는다 — 반송된 상자는 보낸 곳(창고)에 '배달완료'로 끝나므로, 그대로 두면 고객이 받지 못했는데 청약철회·자동 구매확정
-- 기산이 시작된다. 그런 배송 건은 배송현황 '배송 확인 필요(반송 기록)'로 남고 운영자가 처리한다.
create or replace function private.shipment_trackings_delivered(p_shipment uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select 1 from private.shipment_current_trackings(p_shipment))
    and not exists(select 1 from private.shipment_current_trackings(p_shipment) t
      where (private.tracking_latest_event(t.carrier, t.tracking_number, t.since)).status is distinct from 'delivered'
        or exists(select 1 from private.shipment_tracking_events r where r.carrier = t.carrier and r.tracking_number = t.tracking_number
          and r.occurred_at >= t.since and r.status = 'returned'));
$$;
revoke all on function private.shipment_trackings_delivered(uuid) from public, anon, authenticated, service_role;

-- 배송현황 추적 요약(20261112230100)에 확인할 일·최근 기록(시각·지점·설명 — 아직 도착하지 않은 상자 먼저)·마지막 조회 시각을 더한다.
-- 나머지 칸과 권한·스위치 규칙은 그대로다.
create or replace function public.admin_shipment_tracking_summaries(p_ids uuid[]) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare enabled boolean;
begin
  if (select auth.uid()) is null or not public.has_operator_capability('sales.dispatch', false) then
    raise insufficient_privilege using message = 'operator_capability_required'; end if;
  if p_ids is null or cardinality(p_ids) > 1000 or array_position(p_ids, null) is not null then
    raise invalid_parameter_value using message = 'invalid_shipment_selection'; end if;
  enabled := coalesce((select auto_delivery_enabled from private.delivery_tracking_settings where singleton), false);
  return jsonb_build_object('autoDelivery', enabled, 'shipments', coalesce((select jsonb_object_agg(s.id, jsonb_build_object(
    'extraTrackings', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'carrier', x.carrier, 'trackingNumber', x.tracking_number,
        'source', x.source, 'createdAt', x.created_at) order by x.created_at, x.id)
      from public.order_shipment_extra_trackings x where x.shipment_id = s.id), '[]'::jsonb),
    'deliveredBy', case when not enabled or s.status <> 'delivered' or s.delivery_method <> 'parcel' then null
      when exists(select 1 from private.shipment_auto_deliveries a where a.shipment_id = s.id and a.state = 'completed'
        and a.delivered_at = s.delivered_at) then 'tracking' else 'manual' end,
    'tracking', case when not enabled or s.status <> 'shipping' or s.delivery_method <> 'parcel' or s.tracking_number is null then null
      else (select jsonb_build_object('total', count(*), 'delivered', count(*) filter (where latest.status = 'delivered'),
          'latestStatus', (array_agg(latest.status order by latest.occurred_at desc nulls last))[1],
          'latestAt', max(latest.occurred_at),
          -- 최근 기록 한 줄: 아직 도착하지 않은 상자의 기록을 먼저 보인다(무엇이 배송완료를 붙잡고 있는지가 운영자에게 필요한 정보다).
          'latestEventAt', (array_agg(latest.occurred_at order by latest.status = 'delivered', latest.occurred_at desc nulls last))[1],
          'latestLocation', (array_agg(latest.location order by latest.status = 'delivered', latest.occurred_at desc nulls last))[1],
          'latestDescription', (array_agg(latest.description order by latest.status = 'delivered', latest.occurred_at desc nulls last))[1],
          'checkedAt', max(poll.last_polled_at),
          'attention', private.shipment_tracking_attention(s.id),
          'held', exists(select 1 from private.shipment_auto_deliveries a where a.shipment_id = s.id and a.state = 'held'))
        from private.shipment_current_trackings(s.id) t
        left join lateral (select * from private.tracking_latest_event(t.carrier, t.tracking_number, t.since)) latest on true
        left join private.shipment_tracking_polls poll on poll.carrier = t.carrier and poll.tracking_number = t.tracking_number) end))
    from public.order_shipments s where s.id = any(p_ids)), '{}'::jsonb));
end $$;
revoke all on function public.admin_shipment_tracking_summaries(uuid[]) from public, anon, authenticated, service_role;
grant execute on function public.admin_shipment_tracking_summaries(uuid[]) to authenticated;

-- 운영 알림 요약 메일(시스템 범주)에 '배송 확인 필요' 건수를 올린다. 같은 건을 반복 알리지 않는 규칙은 출고 보류·발송 지연과 같다 —
-- event_key에 '확인할 일이 가장 늦게 생긴 시각'(shipment_tracking_attention_onset)을 넣고, 지금까지 알린 값보다 늦은 건이 있을 때만
-- 새 알림 행이 올라온다(먼저 발송한 건에 새로 생긴 반송·배송 이상도 알린다).
create function private.raise_tracking_attention_alerts(p_now timestamptz) returns integer
language plpgsql volatile security definer set search_path = '' as $$
declare total integer; last_onset timestamptz; seen_us bigint; now_us bigint; made integer := 0;
begin
  if not coalesce((select auto_delivery_enabled from private.delivery_tracking_settings where singleton), false) then return 0; end if;
  select count(*), max(private.shipment_tracking_attention_onset(s.id)) into total, last_onset
    from public.order_shipments s join public.orders o on o.id = s.order_id
    where s.status = 'shipping' and s.delivery_method = 'parcel' and o.status <> 'canceled'
      and s.shipped_at >= p_now - interval '30 days' and private.shipment_tracking_attention(s.id) is not null;
  if total = 0 or last_onset is null then return 0; end if;
  select max(substring(a.event_key from ':([0-9]+)$')::bigint) into seen_us
    from private.admin_operation_alerts a where a.event_key like 'system_tracking_attention:%';
  now_us := (extract(epoch from last_onset) * 1000000)::bigint;
  if seen_us is null or now_us > seen_us then
    insert into private.admin_operation_alerts(event_key, category, title, href)
      values ('system_tracking_attention:' || now_us, 'system',
        left('배송 확인 필요 ' || total || '건 · 반송·배송 이상이거나 택배사 기록이 없거나 멈춘 배송 건', 120), '/admin/sales/shipping')
      on conflict (event_key) do nothing;
    get diagnostics made = row_count;
  end if;
  return made;
end $$;
revoke all on function private.raise_tracking_attention_alerts(timestamptz) from public, anon, authenticated, service_role;

create function private.dtl_patch(p_function regprocedure, p_anchor text, p_replacement text) returns void
language plpgsql volatile set search_path = '' as $$
declare body text := pg_get_functiondef(p_function); found_count integer;
begin
  found_count := (length(body) - length(replace(body, p_anchor, ''))) / length(p_anchor);
  if found_count <> 1 then raise exception 'dtl_anchor_changed: % (found %)', p_function, found_count; end if;
  execute replace(body, p_anchor, p_replacement);
end $$;
revoke all on function private.dtl_patch(regprocedure, text, text) from public, anon, authenticated, service_role;
select private.dtl_patch('private.prepare_ops_alert_digest(timestamptz)'::regprocedure,
  'perform private.raise_fulfillment_digest_alerts(p_now);',
  'perform private.raise_fulfillment_digest_alerts(p_now);perform private.raise_tracking_attention_alerts(p_now);');
drop function private.dtl_patch(regprocedure, text, text);
revoke all on function private.prepare_ops_alert_digest(timestamptz) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. 즉시 조회 대상
-- ---------------------------------------------------------------------------
-- 운영자가 고른 배송 건의 지금 조회할 운송장(대표 + 추가). 스위치가 꺼져 있거나 배송 중 택배가 아니면 빈 목록이고, 1분 안에 조회한 운송장은 뺀다.
create function public.admin_shipment_tracking_refresh_targets(p_shipment_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare settings private.delivery_tracking_settings;
begin
  if (select auth.uid()) is null or not public.has_operator_capability('sales.dispatch', false) then
    raise insufficient_privilege using message = 'operator_capability_required'; end if;
  if p_shipment_id is null then raise invalid_parameter_value using message = 'invalid_shipment_selection'; end if;
  select * into settings from private.delivery_tracking_settings where singleton;
  if not found or not settings.auto_delivery_enabled then return jsonb_build_object('enabled', false, 'targets', '[]'::jsonb); end if;
  return jsonb_build_object('enabled', true, 'provider', settings.provider, 'targets', coalesce((
    select jsonb_agg(jsonb_build_object('carrier', t.carrier, 'trackingNumber', t.tracking_number) order by t.carrier, t.tracking_number)
    from public.order_shipments s cross join lateral private.shipment_current_trackings(s.id) t
    left join private.shipment_tracking_polls poll on poll.carrier = t.carrier and poll.tracking_number = t.tracking_number
    where s.id = p_shipment_id and s.status = 'shipping' and s.delivery_method = 'parcel'
      and (poll.last_polled_at is null or poll.last_polled_at < now() - interval '1 minute')), '[]'::jsonb));
end $$;
revoke all on function public.admin_shipment_tracking_refresh_targets(uuid) from public, anon, authenticated, service_role;
grant execute on function public.admin_shipment_tracking_refresh_targets(uuid) to authenticated;

-- 추적 서비스의 변경 알림(웹훅)이 가리킨 운송장이 지금 조회할 대상인지(배송 중 택배의 대표·추가 운송장, 최근 30일 발송, 1분 안에 조회하지 않음).
-- 알림 본문은 믿지 않는다 — 대상이면 서버가 추적 서비스에 다시 조회해 기록한다.
create function public.service_delivery_tracking_due(p_carrier text, p_tracking_number text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare settings private.delivery_tracking_settings; normalized text := private.normalize_tracking_number(p_tracking_number);
begin
  select * into settings from private.delivery_tracking_settings where singleton;
  if not found or not settings.auto_delivery_enabled then return jsonb_build_object('enabled', false, 'due', false); end if;
  return jsonb_build_object('enabled', true, 'provider', settings.provider, 'due', normalized is not null and exists(
    select 1 from public.order_shipments s join public.orders o on o.id = s.order_id
    cross join lateral private.shipment_current_trackings(s.id) t
    where s.status = 'shipping' and s.delivery_method = 'parcel' and o.status <> 'canceled' and s.shipped_at >= now() - interval '30 days'
      and t.carrier = p_carrier and t.tracking_number = normalized
      and (s.carrier = p_carrier and s.tracking_number = normalized
        or exists(select 1 from public.order_shipment_extra_trackings x where x.shipment_id = s.id and x.carrier = p_carrier and x.tracking_number = normalized))
      and not exists(select 1 from private.shipment_tracking_polls poll where poll.carrier = p_carrier and poll.tracking_number = normalized
        and poll.last_polled_at >= now() - interval '1 minute')));
end $$;
revoke all on function public.service_delivery_tracking_due(text, text) from public, anon, authenticated, service_role;
grant execute on function public.service_delivery_tracking_due(text, text) to service_role;

-- 운영자 계약: 재정의한 요약(같은 분류)과 새 즉시 조회 대상 RPC.
select private.register_operator_rpc_contract('public.admin_shipment_tracking_summaries(uuid[])'::regprocedure, 'sales.dispatch', 'read', false);
select private.register_operator_rpc_contract('public.admin_shipment_tracking_refresh_targets(uuid)'::regprocedure, 'sales.dispatch', 'read', false);
-- 계산 칸은 다른 배송 건 계산 칸(shipment_delivery_summary·shipment_preorder_ready)과 같이 주문 읽기 분류다(주문 본인 + 운영자).
select private.register_operator_rpc_contract('public.shipment_tracking_timeline(public.order_shipments)'::regprocedure, 'sales.read', 'mixed', false);
do $$declare fn regprocedure := 'private.prepare_ops_alert_digest(timestamptz)'::regprocedure; contract record; begin
  select * into contract from private.operator_rpc_contracts r where r.signature::regprocedure = fn;
  if found then perform private.register_operator_rpc_contract(fn, contract.capability, contract.guard_kind, contract.legacy_admin_only); end if;
  if exists(select 1 from private.operator_internal_contracts r where r.signature::regprocedure = fn) then
    perform private.register_operator_internal_contract(fn);
  end if;
end $$;

notify pgrst, 'reload schema';
commit;
