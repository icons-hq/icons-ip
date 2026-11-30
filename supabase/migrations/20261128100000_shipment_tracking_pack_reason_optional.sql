-- 운송장·합포장의 사유 칸을 선택으로 낮춘다(2026-11-27 결정 — 저장 = 적용, 필요 없는 브레이크를 두지 않는다).
--
-- 합포장 묶기·풀기, 운송장 맞바꾸기, 같은 운송장 중복 등록, 추가 운송장 더하기·지우기는 사유를 1~500자(합포장은 2~500자)로 요구했다.
-- 그 글은 감사 기록과 처리 이력 표에만 남고 어느 화면에서도 다시 보이지 않아, 화면에서 칸을 걷어 내면서 DB의 필수 검사도 푼다.
-- 누가·언제·어느 배송 건에 무엇을 했는지는 처리자·시각·번호로 그대로 남는다(감사 기록 diff의 나머지 키는 그대로다).
--
--   - 인자 시그니처는 그대로다. 사유를 보내는 옛 호출은 전과 같이 저장되고, 사유를 비우거나 null로 보내는 새 호출도 받는다.
--   - 남기는 검사: 앞뒤 공백을 뺀 사유 500자 이하(합포장은 제어 문자 금지도 그대로). 500자를 넘기면 전과 같은 오류 이름으로 거절한다
--     (tracking_swap_reason_required·tracking_duplicate_reason_required·extra_tracking_reason_required — 이름은 그대로 두고 안내 문구만 고친다).
--   - 저장 모양(열마다 다르다):
--       운송장 사유 4종(맞바꾸기 감사 diff·중복 등록 승인 표 reason·추가 운송장 이력 표 reason + 감사 diff) = 빈 글 ''.
--         승인 표 reason은 NOT NULL이고, 이력 표는 운영자 줄에서 reason·operation_id가 not null이어야 하므로 null이 아니라 ''를 둔다.
--       합포장 해제 이유(private.shipment_packs.release_reason, 이미 nullable) = 빈 글이면 null. 이벤트 request·감사 diff의 reason은 ''(같은 요청 재전송 비교가 빈 글끼리 맞는다).
--   - CHECK는 글자 수 하한만 1 → 0으로 낮춘다(tracking_duplicate_approvals_reason_check, order_shipment_tracking_changes_reason_check). 기존 줄은 모두 새 식을 만족한다.
--   - 나머지는 그대로다: 권한(합포장 sales.manage / 그 밖 sales.dispatch), 잠금 순서, 운송장 등록 판정·형식·중복 승인, 합포장 검사와 상태,
--     같은 operation ID 재전송(unchanged)과 충돌 판정, 감사 기록의 키.
--   - 배포 순서: DB가 먼저다. 옛 앱은 사유를 늘 채워 보내므로 새 DB에서도 같게 저장된다. 새 앱은 사유를 비워 보내므로 옛 DB에서는 거절된다.

-- 사유 글자 수 하한만 1 → 0으로 낮춘다. 식의 나머지는 지금과 같다(pg_get_constraintdef로 읽은 그대로).
alter table private.tracking_duplicate_approvals
  drop constraint tracking_duplicate_approvals_reason_check,
  add constraint tracking_duplicate_approvals_reason_check check (char_length(reason) >= 0 and char_length(reason) <= 500);
alter table private.order_shipment_tracking_changes
  drop constraint order_shipment_tracking_changes_reason_check,
  add constraint order_shipment_tracking_changes_reason_check check (reason is null or (char_length(reason) >= 0 and char_length(reason) <= 500));

CREATE OR REPLACE FUNCTION public.admin_change_shipment_pack(p_ids uuid[], p_kind text, p_version text, p_reason text, p_operation uuid, p_actor uuid, p_session uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare ids uuid[];parties uuid[];e private.shipment_pack_events;request jsonb;document jsonb;pack_key uuid;result jsonb;reason_value text:=btrim(coalesce(p_reason,''));begin
 perform private.purchase_confirmation_identity(p_actor,p_session,true);
 if cardinality(p_ids) is null or cardinality(p_ids) not between 1 and 100 or array_position(p_ids,null) is not null
  or(select count(distinct id) from unnest(p_ids)id)<>cardinality(p_ids) or p_kind is null or p_kind not in('create','release')
  or p_version is null or p_version!~'^[a-f0-9]{64}$' or p_operation is null or char_length(reason_value)>500 or coalesce(p_reason,'')~'[[:cntrl:]]' then raise invalid_parameter_value;end if;
 select array_agg(id order by id) into p_ids from unnest(p_ids)id;
 select array_agg(distinct subject) into parties from public.order_shipments s cross join lateral unnest(private.contact_parties(s.order_id))subject where s.id=any(private.shipment_pack_scope(p_ids));
 perform private.gift_lock_subjects(array_append(parties,p_actor));perform private.lock_operator_subjects(array_append(parties,p_actor));
 if exists(select 1 from private.account_action_fences where subject_user_id=p_actor) then raise insufficient_privilege;end if;
 perform private.require_operator_capability('sales.manage',false);
 perform pg_advisory_xact_lock(hashtextextended('shipment-pack:'||p_operation,0));
 request:=jsonb_build_object('ids',to_jsonb(p_ids),'kind',p_kind,'version',p_version,'reason',reason_value);
 select * into e from private.shipment_pack_events where id=p_operation;
 if found then
  if e.actor_id<>p_actor or e.session_id<>p_session or e.request<>request then raise sqlstate 'PT409' using message='shipment_pack_conflict';end if;return e.result;end if;
 ids:=private.lock_shipment_pack_scope(p_ids);document:=private.shipment_pack_document(p_ids);
 if document->>'version'<>p_version then raise sqlstate 'PT409' using message='shipment_pack_changed';end if;
 if p_kind='create' then
  if document->>'canCreate'<>'true' then raise check_violation using message='shipment_pack_ineligible';end if;
  pack_key:=p_operation;insert into private.shipment_packs(id,created_by) values(pack_key,p_actor);
  insert into private.shipment_pack_members(pack_id,shipment_id,identity_digest) select pack_key,id,encode(extensions.digest(private.shipment_pack_identity(id)::text,'sha256'),'hex') from unnest(ids)id;
 else
  select private.shipment_pack_id(p_ids[1]) into pack_key;
  if pack_key is null or exists(select 1 from unnest(ids)id where private.shipment_pack_id(id) is distinct from pack_key)
   or not coalesce((private.shipment_pack_summary(p_ids[1])->>'canRelease')::boolean,false) then raise check_violation using message='shipment_pack_release_blocked';end if;
  update private.shipment_packs set released_at=clock_timestamp(),release_reason=nullif(reason_value,''),revision=revision+1 where id=pack_key;
  update private.shipment_pack_members set released_at=clock_timestamp() where pack_id=pack_key and released_at is null;
 end if;
 -- Membership changes invalidate a file prepared just before this transaction.
 update public.order_shipments set updated_at=clock_timestamp() where id=any(ids);
 result:=jsonb_build_object('packId',pack_key,'kind',p_kind,'shipmentIds',to_jsonb(ids));
 insert into private.shipment_pack_events(id,pack_id,actor_id,session_id,kind,request,result) values(p_operation,pack_key,p_actor,p_session,p_kind,request,result);
 insert into public.audit_log(actor_id,action,target,diff) values(p_actor,'admin.shipment.pack_'||p_kind,pack_key::text,jsonb_build_object('operationId',p_operation,'shipmentIds',to_jsonb(ids),'reason',reason_value));
 return result;
end $function$;

CREATE OR REPLACE FUNCTION public.admin_swap_shipment_trackings(p_shipment_id uuid, p_expected_tracking text, p_other_reference text, p_expected_other_tracking text, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor uuid; other_id uuid; reason_value text := btrim(coalesce(p_reason, ''));
  first_scope uuid[]; second_scope uuid[]; first public.order_shipments; second public.order_shipments; member public.order_shipments;
begin
  actor := private.require_operator_capability('sales.dispatch', false);
  if p_shipment_id is null or p_other_reference is null then raise invalid_parameter_value using message = 'invalid_tracking_swap'; end if;
  if char_length(reason_value) > 500 then raise check_violation using message = 'tracking_swap_reason_required'; end if;
  other_id := private.resolve_shipment_reference(p_other_reference);
  if other_id = p_shipment_id then raise invalid_parameter_value using message = 'invalid_tracking_swap'; end if;
  -- 주문 → 배송 건 순서로 두 묶음을 한 번에 잠근다(다른 등록 경로와 같은 순서).
  perform private.lock_shipment_pack_scope(array[p_shipment_id, other_id]);
  first_scope := private.shipment_pack_scope(array[p_shipment_id]);
  second_scope := private.shipment_pack_scope(array[other_id]);
  if first_scope && second_scope then raise check_violation using message = 'tracking_swap_same_pack'; end if;
  select * into first from public.order_shipments where id = p_shipment_id;
  select * into second from public.order_shipments where id = other_id;
  if exists(select 1 from public.order_shipments s join public.orders o on o.id = s.order_id
    where s.id = any(first_scope || second_scope)
      and (s.delivery_method <> 'parcel' or s.status not in ('shipping', 'delivered') or o.status = 'canceled' or s.tracking_number is null)) then
    raise check_violation using message = 'order_not_shipped'; end if;
  if first.tracking_number is distinct from private.normalize_tracking_number(p_expected_tracking)
    or second.tracking_number is distinct from private.normalize_tracking_number(p_expected_other_tracking)
    or exists(select 1 from public.order_shipments where id = any(first_scope) and (carrier, tracking_number) is distinct from (first.carrier, first.tracking_number))
    or exists(select 1 from public.order_shipments where id = any(second_scope) and (carrier, tracking_number) is distinct from (second.carrier, second.tracking_number)) then
    raise check_violation using message = 'shipment_tracking_changed'; end if;
  if (first.carrier, first.tracking_number) = (second.carrier, second.tracking_number) then
    raise check_violation using message = 'invalid_tracking_swap'; end if;
  perform pg_advisory_xact_lock(key) from (select unnest(array[private.tracking_number_lock_key(first.carrier, first.tracking_number),
    private.tracking_number_lock_key(second.carrier, second.tracking_number)]) key order by 1) keys;
  update public.order_shipments set carrier = second.carrier, tracking_number = second.tracking_number, updated_at = clock_timestamp() where id = any(first_scope);
  update public.order_shipments set carrier = first.carrier, tracking_number = first.tracking_number, updated_at = clock_timestamp() where id = any(second_scope);
  -- 맞바꾼 뒤에도 각 번호를 다른 주문(추가 운송장·재출고 포함)이 쓰고 있으면 바꾸지 않는다.
  if private.tracking_number_conflict(second.carrier, second.tracking_number, first_scope, null) is not null
    or private.tracking_number_conflict(first.carrier, first.tracking_number, second_scope, null) is not null then
    raise check_violation using message = 'tracking_number_in_use'; end if;
  for member in select * from public.order_shipments where id = any(first_scope || second_scope) order by id loop
    insert into public.audit_log(actor_id, action, target, diff) values (actor, 'admin.shipment.tracking_updated', 'order:' || member.order_id,
      jsonb_build_object('shipmentId', member.id, 'originName', member.origin_name_snapshot,
        'fromCarrier', case when member.id = any(first_scope) then first.carrier else second.carrier end,
        'fromTrackingNumber', case when member.id = any(first_scope) then first.tracking_number else second.tracking_number end,
        'toCarrier', member.carrier, 'toTrackingNumber', member.tracking_number,
        'swappedWithShipmentId', case when member.id = any(first_scope) then second.id else first.id end, 'reason', reason_value));
  end loop;
  return jsonb_build_object('status', 'swapped', 'shipmentId', first.id, 'orderId', first.order_id, 'otherShipmentId', second.id, 'otherOrderId', second.order_id,
    'trackingNumber', second.tracking_number, 'otherTrackingNumber', first.tracking_number);
end $function$;

CREATE OR REPLACE FUNCTION public.admin_register_shipment_tracking_duplicate(p_shipment_id uuid, p_carrier text, p_tracking_number text, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor uuid; carrier_value text := nullif(btrim(coalesce(p_carrier, '')), ''); tracking_value text := private.normalize_tracking_number(p_tracking_number);
  reason_value text := btrim(coalesce(p_reason, '')); scope uuid[]; shipment public.order_shipments; conflict jsonb; outcome text;
begin
  actor := private.require_operator_capability('sales.dispatch', false);
  if p_shipment_id is null then raise invalid_parameter_value using message = 'invalid_tracking_duplicate'; end if;
  if char_length(reason_value) > 500 then raise check_violation using message = 'tracking_duplicate_reason_required'; end if;
  if carrier_value is null or tracking_value is null or tracking_value !~ '^[A-Z0-9]{8,30}$' then
    raise check_violation using message = 'invalid_tracking_input'; end if;
  if not exists(select 1 from public.shipping_carriers where code = carrier_value and is_active) then
    raise check_violation using message = 'inactive_shipping_carrier'; end if;
  if not private.tracking_number_format_ok(carrier_value, tracking_value) then
    raise check_violation using message = 'tracking_number_format_mismatch'; end if;
  scope := private.lock_shipment_pack_scope(array[p_shipment_id]);
  select * into shipment from public.order_shipments where id = p_shipment_id;
  if shipment.delivery_method <> 'parcel' then raise check_violation using message = 'delivery_method_evidence_required'; end if;
  if shipment.status not in ('ready', 'shipping', 'delivered') then raise check_violation using message = 'invalid_shipment_transition'; end if;
  perform pg_advisory_xact_lock(private.tracking_number_lock_key(carrier_value, tracking_value));
  conflict := private.tracking_number_conflict(carrier_value, tracking_value, scope, null);
  if conflict is null then raise check_violation using message = 'tracking_duplicate_not_needed'; end if;
  insert into private.tracking_duplicate_approvals(shipment_id, carrier, tracking_number, reason, conflict, actor_id)
  values (shipment.id, carrier_value, tracking_value, reason_value, conflict, actor)
  on conflict (shipment_id, carrier, tracking_number) do update
    set reason = excluded.reason, conflict = excluded.conflict, actor_id = excluded.actor_id, created_at = excluded.created_at;
  if shipment.status = 'ready' then
    perform public.admin_update_shipment_status(shipment.id, 'shipping', carrier_value, tracking_value); outcome := 'dispatched';
  else
    perform public.admin_update_shipment_tracking(shipment.id, carrier_value, tracking_value); outcome := 'corrected';
  end if;
  insert into public.audit_log(actor_id, action, target, diff) values (actor, 'admin.shipment.tracking_duplicate_registered', 'order:' || shipment.order_id,
    jsonb_build_object('shipmentId', shipment.id, 'originName', shipment.origin_name_snapshot, 'carrier', carrier_value, 'trackingNumber', tracking_value,
      'reason', reason_value, 'outcome', outcome, 'fromTrackingNumber', shipment.tracking_number,
      'otherSource', conflict->>'source', 'otherOrderId', conflict->>'orderId', 'otherShipmentId', conflict->>'shipmentId'));
  return jsonb_build_object('status', outcome, 'shipmentId', shipment.id, 'orderId', shipment.order_id,
    'packedShipments', (select jsonb_agg(jsonb_build_object('shipmentId', s.id, 'orderId', s.order_id) order by s.id) from public.order_shipments s where s.id = any(scope)));
end $function$;

CREATE OR REPLACE FUNCTION public.admin_add_shipment_extra_tracking(p_shipment_id uuid, p_carrier text, p_tracking_number text, p_reason text, p_operation_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor uuid; shipment public.order_shipments; carrier_value text := nullif(btrim(coalesce(p_carrier, '')), '');
  tracking_value text := private.normalize_tracking_number(p_tracking_number); reason_value text := btrim(coalesce(p_reason, ''));
  previous private.order_shipment_tracking_changes; added public.order_shipment_extra_trackings;
begin
  actor := private.require_operator_capability('sales.dispatch', false);
  if p_shipment_id is null or p_operation_id is null then raise invalid_parameter_value using message = 'invalid_extra_tracking'; end if;
  if char_length(reason_value) > 500 then raise check_violation using message = 'extra_tracking_reason_required'; end if;
  if carrier_value is null or tracking_value is null or tracking_value !~ '^[A-Z0-9]{8,30}$' then
    raise check_violation using message = 'invalid_tracking_input'; end if;
  select * into previous from private.order_shipment_tracking_changes where operation_id = p_operation_id;
  if found then
    if previous.action <> 'added' or previous.shipment_id <> p_shipment_id or previous.carrier <> carrier_value
      or previous.tracking_number <> tracking_value or previous.actor_id is distinct from actor then
      raise check_violation using message = 'extra_tracking_operation_conflict'; end if;
    return jsonb_build_object('status', 'unchanged', 'shipmentId', previous.shipment_id, 'orderId', previous.order_id);
  end if;
  perform private.lock_parcel_shipment(p_shipment_id);
  select * into shipment from public.order_shipments where id = p_shipment_id;
  if shipment.status not in ('shipping', 'delivered') or exists(select 1 from public.orders where id = shipment.order_id and status = 'canceled') then
    raise check_violation using message = 'order_not_shipped'; end if;
  if shipment.tracking_number is null then raise check_violation using message = 'tracking_required'; end if;
  if not exists(select 1 from public.shipping_carriers where code = carrier_value and is_active) then
    raise check_violation using message = 'inactive_shipping_carrier'; end if;
  if carrier_value = shipment.carrier and tracking_value = shipment.tracking_number then
    raise check_violation using message = 'extra_tracking_is_representative'; end if;
  if exists(select 1 from public.order_shipment_extra_trackings where shipment_id = shipment.id and carrier = carrier_value and tracking_number = tracking_value) then
    raise check_violation using message = 'extra_tracking_duplicate'; end if;
  if (select count(*) from public.order_shipment_extra_trackings where shipment_id = shipment.id) >= 19 then
    raise check_violation using message = 'extra_tracking_limit'; end if;
  perform private.assert_tracking_registrable(carrier_value, tracking_value, array[shipment.id], null);
  insert into public.order_shipment_extra_trackings(order_id, shipment_id, carrier, tracking_number, source, created_by)
  values (shipment.order_id, shipment.id, carrier_value, tracking_value, 'operator', actor) returning * into added;
  insert into private.order_shipment_tracking_changes(order_id, shipment_id, action, carrier, tracking_number, source, reason, actor_id, operation_id)
  values (shipment.order_id, shipment.id, 'added', carrier_value, tracking_value, 'operator', reason_value, actor, p_operation_id);
  insert into public.audit_log(actor_id, action, target, diff) values (actor, 'admin.shipment.extra_tracking_added', 'order:' || shipment.order_id,
    jsonb_build_object('shipmentId', shipment.id, 'originName', shipment.origin_name_snapshot, 'carrier', carrier_value,
      'trackingNumber', tracking_value, 'source', 'operator', 'reason', reason_value, 'operationId', p_operation_id));
  return jsonb_build_object('status', 'added', 'id', added.id, 'shipmentId', shipment.id, 'orderId', shipment.order_id);
end $function$;

CREATE OR REPLACE FUNCTION public.admin_remove_shipment_extra_tracking(p_extra_tracking_id uuid, p_reason text, p_operation_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor uuid; extra public.order_shipment_extra_trackings; shipment public.order_shipments;
  reason_value text := btrim(coalesce(p_reason, '')); previous private.order_shipment_tracking_changes;
begin
  actor := private.require_operator_capability('sales.dispatch', false);
  if p_extra_tracking_id is null or p_operation_id is null then raise invalid_parameter_value using message = 'invalid_extra_tracking'; end if;
  if char_length(reason_value) > 500 then raise check_violation using message = 'extra_tracking_reason_required'; end if;
  select * into previous from private.order_shipment_tracking_changes where operation_id = p_operation_id;
  if found then
    if previous.action <> 'removed' or previous.actor_id is distinct from actor then
      raise check_violation using message = 'extra_tracking_operation_conflict'; end if;
    return jsonb_build_object('status', 'unchanged', 'shipmentId', previous.shipment_id, 'orderId', previous.order_id);
  end if;
  select * into extra from public.order_shipment_extra_trackings where id = p_extra_tracking_id;
  if not found then raise no_data_found using message = 'extra_tracking_not_found'; end if;
  perform private.lock_parcel_shipment(extra.shipment_id);
  select * into extra from public.order_shipment_extra_trackings where id = p_extra_tracking_id for update;
  if not found then raise no_data_found using message = 'extra_tracking_not_found'; end if;
  select * into shipment from public.order_shipments where id = extra.shipment_id;
  delete from public.order_shipment_extra_trackings where id = extra.id;
  insert into private.order_shipment_tracking_changes(order_id, shipment_id, action, carrier, tracking_number, source, reason, actor_id, operation_id)
  values (extra.order_id, extra.shipment_id, 'removed', extra.carrier, extra.tracking_number, 'operator', reason_value, actor, p_operation_id);
  insert into public.audit_log(actor_id, action, target, diff) values (actor, 'admin.shipment.extra_tracking_removed', 'order:' || extra.order_id,
    jsonb_build_object('shipmentId', extra.shipment_id, 'originName', shipment.origin_name_snapshot, 'carrier', extra.carrier,
      'trackingNumber', extra.tracking_number, 'reason', reason_value, 'operationId', p_operation_id));
  return jsonb_build_object('status', 'removed', 'shipmentId', extra.shipment_id, 'orderId', extra.order_id);
end $function$;

-- 같은 시그니처를 다시 정의해 실행 권한은 그대로지만, 봉인을 한 번 더 적어 둔다(authenticated만 실행).
revoke all on function public.admin_change_shipment_pack(uuid[],text,text,text,uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.admin_change_shipment_pack(uuid[],text,text,text,uuid,uuid,uuid) to authenticated;
revoke all on function public.admin_swap_shipment_trackings(uuid,text,text,text,text) from public,anon,authenticated,service_role;
grant execute on function public.admin_swap_shipment_trackings(uuid,text,text,text,text) to authenticated;
revoke all on function public.admin_register_shipment_tracking_duplicate(uuid,text,text,text) from public,anon,authenticated,service_role;
grant execute on function public.admin_register_shipment_tracking_duplicate(uuid,text,text,text) to authenticated;
revoke all on function public.admin_add_shipment_extra_tracking(uuid,text,text,text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.admin_add_shipment_extra_tracking(uuid,text,text,text,uuid) to authenticated;
revoke all on function public.admin_remove_shipment_extra_tracking(uuid,text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.admin_remove_shipment_extra_tracking(uuid,text,uuid) to authenticated;

-- 다시 정의한 함수의 본문 지문을 운영자 계약에 재등록한다(권한·구분은 전과 같다).
select private.register_operator_rpc_contract('public.admin_change_shipment_pack(uuid[],text,text,text,uuid,uuid,uuid)'::regprocedure,'sales.manage','write',false);
select private.register_operator_rpc_contract('public.admin_swap_shipment_trackings(uuid,text,text,text,text)'::regprocedure,'sales.dispatch','write',false);
select private.register_operator_rpc_contract('public.admin_register_shipment_tracking_duplicate(uuid,text,text,text)'::regprocedure,'sales.dispatch','write',false);
select private.register_operator_rpc_contract('public.admin_add_shipment_extra_tracking(uuid,text,text,text,uuid)'::regprocedure,'sales.dispatch','write',false);
select private.register_operator_rpc_contract('public.admin_remove_shipment_extra_tracking(uuid,text,uuid)'::regprocedure,'sales.dispatch','write',false);
