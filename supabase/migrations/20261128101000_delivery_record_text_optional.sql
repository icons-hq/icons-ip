-- 판매·배송의 근거 글 필수 해제 — 택배 외 방식·주문제작·예약 발송·착불 (PR #760 후속, 묶음 B)
--
-- 방침: 저장 = 적용. 처리자·시각·대상이 자동으로 남고 고객에게 보이지 않으며 판정에 쓰이지 않는 글은 비워도 받는다.
-- 바꾸는 것은 "글이 비어도 받는다"뿐이다. 권한 검사, 잠금 순서, 상태 전이, 배송비·결제 금액, 재전송(같은 처리 번호) 판정,
-- 감사 기록, 수령 확인값 검사는 그대로다. 인자 시그니처도 그대로라 글을 채워 보내는 옛 호출은 전과 똑같이 저장된다.
--
-- 저장 모양은 읽는 쪽에 맞춰 열마다 다르다.
--   - 배송 방식 변경의 customerRequestReference·feeConsentReference: 키는 남기고 값 ''.
--       고객 주문 화면의 "고객 요청으로 배송 방식을 변경…" 문구가 customerRequestReference 키가 있는지로 정해진다.
--   - 인계·수령 기록의 operatorName·handoffReference·receiptReference: 키 생략(이력 화면은 있는 키만 보인다).
--   - 예약 발송 예정일 변경 사유: NULL. 발송관리의 '지연 메모'가 coalesce(가장 늦은 변경 사유, 지연 메모)라 ''면 앞서 적은 메모가 가려진다.
--       이력 조회(admin_list_shipment_promise_changes)는 전과 같이 문자열을 돌려준다(없으면 '').
--   - 주문제작 request.evidence: 키는 남기고 값 ''.
--   - 착불 수납 기록의 note: jsonb null(조회 문서에서 null).
--
-- 남기는 필수: 인계 기록의 배송 업체·기사와 업체 연락처(고객 화면에 보임), 수령인 구분, 시각, 수령 확인값,
--   발송관리에서 고객이 고른 방식과 다르게 바꾸는 이유, 착불의 수납·반환한 곳과 증빙 번호.
-- 본문은 지금 DB의 정의(pg_get_functiondef)에서 시작해 아래 주석이 붙은 줄만 고쳤다.

-- 예약 발송 예정일 변경 사유를 비울 수 있게 한다. 적은 사유의 길이 조건(1~2,000자)은 그대로다. 기존 줄은 모두 사유가 있어 새 식을 만족한다.
alter table private.order_shipment_promise_changes
  alter column reason drop not null,
  drop constraint order_shipment_promise_changes_reason_check,
  add constraint order_shipment_promise_changes_reason_check
    check (reason is null or (length(btrim(reason)) >= 1 and length(btrim(reason)) <= 2000));

-- [O9] 주문 상세의 배송 방식 바꾸기(고객 요청 길). 두 글의 필수 검사와 p_fee_unchanged 검사만 푼다.
-- 요청 지문·기록의 두 글은 비면 ''다(null로 보내도 ''로 맞춰, 같은 요청을 다시 보내면 같은 지문이 된다).
create or replace function public.admin_select_shipment_delivery_method(p_shipment_id uuid, p_method text, p_policy_id uuid, p_customer_request_reference text, p_fee_consent_reference text, p_fee_unchanged boolean, p_expected_updated_at timestamp with time zone, p_operation_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); shipment public.order_shipments; purchase public.orders; policy private.fulfillment_delivery_policies;
  operation private.shipment_delivery_operations; evidence jsonb; fingerprint bytea; snapshot jsonb; instant timestamptz:=clock_timestamp();
begin
  perform private.require_operator_capability('sales.manage',false);

  if actor is null or not public.has_operator_capability('sales.manage',false) then raise insufficient_privilege using message='staff_required'; end if;
  -- '고객이 요청한 내용'·'배송비 유지 동의 내용'은 비워도 된다(2,000자 상한만 본다). p_fee_unchanged는 받기만 한다 — 배송비는 이 함수가 그대로 둔다.
  if p_method is null or p_method not in ('parcel','quick','pickup','direct','freight') or p_operation_id is null
    or length(coalesce(btrim(p_customer_request_reference),''))>2000
    or length(coalesce(btrim(p_fee_consent_reference),''))>2000
    or (p_method='parcel' and p_policy_id is not null) or (p_method<>'parcel' and p_policy_id is null) then
    raise invalid_parameter_value using message='invalid_delivery_selection'; end if;
  select purchase_row.* into purchase from public.orders purchase_row join public.order_shipments shipment_row on shipment_row.order_id=purchase_row.id
    where shipment_row.id=p_shipment_id for update of purchase_row;
  if not found then raise no_data_found using message='shipment_not_found'; end if;
  select * into shipment from public.order_shipments where id=p_shipment_id for update;
  fingerprint:=extensions.digest(jsonb_build_object('actor',actor,'method',p_method,'policyId',p_policy_id,
    'request',coalesce(btrim(p_customer_request_reference),''),'consent',coalesce(btrim(p_fee_consent_reference),''),'expectedAt',p_expected_updated_at)::text,'sha256');
  select * into operation from private.shipment_delivery_operations where id=p_operation_id;
  if found then
    if operation.shipment_id<>shipment.id or operation.kind<>'method_selected' or operation.actor_id is distinct from actor
      or operation.request_digest is distinct from fingerprint then raise sqlstate 'PT409' using message='delivery_operation_conflict'; end if;
    return jsonb_build_object('ok',true,'replayed',true,'shipmentId',shipment.id);
  end if;
  if p_expected_updated_at is null or shipment.updated_at<>p_expected_updated_at then raise sqlstate 'PT409' using message='shipment_delivery_changed'; end if;
  if shipment.status<>'ready' or shipment.exported_at is not null or shipment.carrier is not null or shipment.tracking_number is not null
    or purchase.status not in ('paid','confirmed','shipping') then raise check_violation using message='delivery_method_selection_unavailable'; end if;
  perform private.assert_order_dispatch_allowed(purchase.id,array[p_shipment_id]);
  if p_method<>'parcel' then
    -- All policy writers lock the origin first; only SHARE is needed by selection.
    perform id from public.fulfillment_origins where id=shipment.origin_id and is_active for share;
    if not found then raise check_violation using message='delivery_policy_unavailable'; end if;
    select * into policy from private.fulfillment_delivery_policies where id=p_policy_id and origin_id=shipment.origin_id and method=p_method for share;
    if not found or policy.state<>'active' or not private.valid_delivery_policy_terms(policy.terms,true) then
      raise check_violation using message='delivery_policy_unavailable'; end if;
    snapshot:=(policy.terms-'approvalReference')||jsonb_build_object('version',1,'policyId',policy.id,'revision',policy.revision,
      'feeRule','order_fee_unchanged','confirmationRule','recipient_code');
  end if;
  -- 두 글의 키는 비어도 ''로 남긴다. '고객 요청으로 바꿨다'는 판정(private.shipment_delivery_summary)이 customerRequestReference 키가 있는지로 가른다.
  evidence:=jsonb_build_object('fromMethod',shipment.delivery_method,'toMethod',p_method,'policyId',p_policy_id,
    'policyRevision',policy.revision,'customerRequestReference',coalesce(btrim(p_customer_request_reference),''),'feeConsentReference',coalesce(btrim(p_fee_consent_reference),''),
    'shippingFee',shipment.shipping_fee,'orderTotal',purchase.total,'feeRule','order_fee_unchanged');
  insert into private.shipment_delivery_operations(id,shipment_id,kind,actor_id,request_digest,evidence)
    values(p_operation_id,shipment.id,'method_selected',actor,fingerprint,evidence);
  update public.order_shipments set delivery_method=p_method,delivery_policy_id=p_policy_id,delivery_method_snapshot=snapshot,
    delivery_selection_id=p_operation_id,delivery_event_id=null,updated_at=instant where id=shipment.id;
  insert into public.audit_log(actor_id,action,target,diff) values(actor,'admin.shipment.delivery_method_selected','order:'||purchase.id,
    jsonb_build_object('shipmentId',shipment.id,'operationId',p_operation_id,'from',shipment.delivery_method,'to',p_method,'shippingFee',shipment.shipping_fee));
  return jsonb_build_object('ok',true,'replayed',false,'shipmentId',shipment.id);
end $$;

-- [O10] 인계·수령 기록. 담당자(operatorName)·인계 확인 내용(handoffReference)·수령 확인 내용(receiptReference)만 선택이 된다.
-- 배송 업체·기사, 업체 연락처, 수령인 구분, 시각, 수령 확인값 12자리는 전과 같이 필수다.
create or replace function public.admin_record_shipment_delivery(p_shipment_id uuid, p_kind text, p_evidence jsonb, p_receipt_code text, p_expected_updated_at timestamp with time zone, p_operation_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); shipment public.order_shipments; purchase public.orders; operation private.shipment_delivery_operations;
  confirmation private.shipment_receipt_confirmations; evidence jsonb:='{}'; field text; allowed_fields text[]; occurred timestamptz;
  value text; confirmation_value text:=upper(regexp_replace(coalesce(p_receipt_code,''),'[[:space:]-]','','g'));
  fingerprint bytea; instant timestamptz; next_status text; max_length integer;
begin
  perform private.require_operator_capability('sales.dispatch',false);

  if actor is null or not public.has_operator_capability('sales.dispatch',false) then raise insufficient_privilege using message='staff_required'; end if;
  if p_operation_id is null or p_kind is null or p_kind not in ('quick_handoff','quick_receive','pickup_receive','direct_handoff','direct_receive','freight_handoff','freight_receive','none_receive')
    or jsonb_typeof(p_evidence) is distinct from 'object' then raise invalid_parameter_value using message='invalid_delivery_evidence'; end if;
  allowed_fields:=case when p_kind in('quick_handoff','direct_handoff','freight_handoff') then array['operatorName','providerName','providerPhone','handoffReference','occurredAt']
    else array['operatorName','receiptReference','recipientKind','occurredAt'] end;
  if exists(select 1 from jsonb_object_keys(p_evidence) key where not key=any(allowed_fields)) then
    raise invalid_parameter_value using message='invalid_delivery_evidence'; end if;
  foreach field in array allowed_fields loop
    -- 담당자·확인 내용은 선택이다. 없거나 null·빈 글이면 기록에 싣지 않는다(이력은 있는 키만 보인다). 적었으면 아래 형식·길이 검사를 그대로 받는다.
    if field in ('operatorName','handoffReference','receiptReference') and nullif(btrim(p_evidence->>field),'') is null then continue; end if;
    if jsonb_typeof(p_evidence->field) is distinct from 'string' then raise invalid_parameter_value using message='invalid_delivery_evidence'; end if;
    value:=btrim(p_evidence->>field);
    max_length:=case when field in ('operatorName','providerName') then 100 when field='providerPhone' then 40 else 2000 end;
    if length(value) not between 1 and max_length then raise invalid_parameter_value using message='invalid_delivery_evidence'; end if;
    evidence:=evidence||jsonb_build_object(field,value);
  end loop;
  if evidence->>'occurredAt' !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$' then
    raise invalid_parameter_value using message='invalid_delivery_evidence'; end if;
  begin occurred:=(evidence->>'occurredAt')::timestamptz;
  exception when invalid_datetime_format or datetime_field_overflow then raise invalid_parameter_value using message='invalid_delivery_evidence'; end;
  evidence:=evidence||jsonb_build_object('occurredAt',occurred);
  if p_kind not in('quick_handoff','direct_handoff','freight_handoff') and (evidence->>'recipientKind' not in ('self','delegate') or confirmation_value!~'^[0-9A-F]{12}$') then
    raise invalid_parameter_value using message='invalid_delivery_evidence'; end if;
  if p_kind in('quick_handoff','direct_handoff','freight_handoff') and confirmation_value<>'' then raise invalid_parameter_value using message='invalid_delivery_evidence'; end if;
  select purchase_row.* into purchase from public.orders purchase_row join public.order_shipments shipment_row on shipment_row.order_id=purchase_row.id
    where shipment_row.id=p_shipment_id for update of purchase_row;
  if not found then raise no_data_found using message='shipment_not_found'; end if;
  select * into shipment from public.order_shipments where id=p_shipment_id for update;
  instant:=clock_timestamp();
  fingerprint:=extensions.digest(jsonb_build_object('actor',actor,'kind',p_kind,'evidence',evidence,'expectedAt',p_expected_updated_at,
    'receiptDigest',case when confirmation_value<>'' then encode(extensions.digest(confirmation_value,'sha256'),'hex') end)::text,'sha256');
  select * into operation from private.shipment_delivery_operations where id=p_operation_id;
  if found then
    if operation.shipment_id<>shipment.id or operation.kind<>p_kind or operation.actor_id is distinct from actor
      or operation.request_digest is distinct from fingerprint then raise sqlstate 'PT409' using message='delivery_operation_conflict'; end if;
    return jsonb_build_object('ok',true,'replayed',true,'shipmentId',shipment.id);
  end if;
  if split_part(p_kind,'_',1)<>shipment.delivery_method then raise check_violation using message='delivery_method_evidence_required';end if;
  if p_expected_updated_at is null or shipment.updated_at<>p_expected_updated_at then raise sqlstate 'PT409' using message='shipment_delivery_changed'; end if;
  if purchase.status not in ('confirmed','shipping') or not ((shipment.delivery_method in('quick','direct','freight') and shipment.status='ready' and p_kind in('quick_handoff','direct_handoff','freight_handoff'))
    or (shipment.delivery_method in('quick','direct','freight') and shipment.status='shipping' and p_kind in('quick_receive','direct_receive','freight_receive'))
    or (shipment.delivery_method in('pickup','none') and shipment.status='ready' and p_kind in('pickup_receive','none_receive'))) then
    raise check_violation using message='delivery_method_evidence_required'; end if;
  if p_kind not in('quick_receive','direct_receive','freight_receive') then perform private.assert_order_dispatch_allowed(purchase.id,array[p_shipment_id]);end if;
  perform private.assert_shipment_preorder_ready(shipment.id);
  if occurred>instant or occurred<greatest(shipment.created_at,coalesce(purchase.confirmed_at,shipment.created_at))
    or (p_kind in('quick_receive','direct_receive','freight_receive') and occurred<shipment.shipped_at) then raise check_violation using message='invalid_delivery_evidence'; end if;
  if evidence->>'recipientKind'='delegate' and shipment.delivery_method_snapshot->'allowDelegate' is distinct from 'true'::jsonb then
    raise check_violation using message='delivery_delegate_not_allowed'; end if;
  if p_kind not in('quick_handoff','direct_handoff','freight_handoff') then
    select * into confirmation from private.shipment_receipt_confirmations where shipment_id=shipment.id for update;
    if not found or confirmation.selection_id is distinct from shipment.delivery_selection_id or confirmation.owner_id<>purchase.user_id
      or confirmation.consumed_at is not null or confirmation.expires_at<=instant or confirmation.failed_attempts>=5 then
      return jsonb_build_object('ok',false,'error','delivery_receipt_code_unavailable'); end if;
    if confirmation.confirmation_digest is distinct from extensions.digest(confirmation_value,'sha256') then
      update private.shipment_receipt_confirmations set failed_attempts=failed_attempts+1 where shipment_id=shipment.id;
      -- Return a failure object so the failed-attempt count commits without a status change.
      return jsonb_build_object('ok',false,'error',case when confirmation.failed_attempts+1>=5 then 'delivery_receipt_code_unavailable'
        else 'delivery_receipt_code_invalid' end,'remainingAttempts',greatest(0,4-confirmation.failed_attempts));
    end if;
  end if;
  evidence:=evidence||jsonb_build_object('selectionId',shipment.delivery_selection_id,'policyId',shipment.delivery_policy_id,
    'policyRevision',shipment.delivery_method_snapshot->'revision');
  insert into private.shipment_delivery_operations(id,shipment_id,kind,actor_id,request_digest,evidence)
    values(p_operation_id,shipment.id,p_kind,actor,fingerprint,evidence);
  if p_kind not in('quick_handoff','direct_handoff','freight_handoff') then
    update private.shipment_receipt_confirmations set consumed_at=instant,consumed_operation_id=p_operation_id where shipment_id=shipment.id;
  end if;
  next_status:=case when p_kind in('quick_handoff','direct_handoff','freight_handoff') then 'shipping' else 'delivered' end;
  update public.order_shipments set status=next_status,delivery_event_id=p_operation_id,
    shipped_at=case when p_kind in('quick_handoff','direct_handoff','freight_handoff','pickup_receive','none_receive') then occurred else shipped_at end,
    delivered_at=case when next_status='delivered' then occurred else delivered_at end,updated_at=instant where id=shipment.id;
  insert into public.audit_log(actor_id,action,target,diff) values(actor,'admin.shipment.delivery_evidence_recorded','order:'||purchase.id,
    jsonb_build_object('shipmentId',shipment.id,'operationId',p_operation_id,'method',shipment.delivery_method,'kind',p_kind,'occurredAt',occurred));
  return jsonb_build_object('ok',true,'replayed',false,'shipmentId',shipment.id);
end $$;

-- [O11] 발송관리의 [방식 바꾸기]·[택배 외 발송처리]. 인계 기록의 담당자·인계 확인 내용만 선택이 된다.
-- 고객이 고른 방식과 다르게 바꾸는 이유(dispatch_method_reason_required)는 전과 같이 필수다.
create or replace function public.admin_dispatch_apply_delivery(p_targets jsonb, p_method text, p_reason text, p_handoff jsonb, p_operation_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid;reason_value text:=nullif(btrim(coalesce(p_reason,'')),'');targets jsonb;ids uuid[];handoff jsonb;request jsonb;receipt jsonb;
 target record;field text;value text;max_length integer;occurred timestamptz;shipment public.order_shipments;purchase public.orders;
 policy private.fulfillment_delivery_policies;snapshot jsonb;evidence jsonb;selection_key uuid;event_key uuid;changed boolean;handed boolean;
 error_text text;results jsonb:='[]'::jsonb;changed_count integer:=0;handoff_count integer:=0;failed_count integer:=0;
begin
 actor:=private.require_operator_capability(private.dispatch_console_capability(),false);
 if p_operation_id is null or p_method is null or p_method not in('parcel','quick','pickup','direct','freight')
  or jsonb_typeof(p_targets) is distinct from 'array' or jsonb_array_length(p_targets) not between 1 and 100
  or length(reason_value)>1000
  or (p_handoff is not null and (jsonb_typeof(p_handoff)<>'object' or p_method not in('quick','direct','freight')))
  or exists(select 1 from jsonb_array_elements(p_targets) element where jsonb_typeof(element)<>'object'
   or (select array_agg(key order by key) from jsonb_object_keys(element) key)<>array['shipmentId','updatedAt']
   or jsonb_typeof(element->'shipmentId')<>'string' or jsonb_typeof(element->'updatedAt')<>'string') then
  raise invalid_parameter_value using message='invalid_dispatch_delivery_request';end if;
 begin
  select jsonb_agg(jsonb_build_object('shipmentId',parsed.id,'updatedAt',parsed.at) order by parsed.id),array_agg(parsed.id order by parsed.id)
   into targets,ids from (select (element->>'shipmentId')::uuid id,(element->>'updatedAt')::timestamptz at from jsonb_array_elements(p_targets) element) parsed;
 exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then
  raise invalid_parameter_value using message='invalid_dispatch_delivery_request';end;
 if (select count(distinct id) from unnest(ids) id)<>cardinality(ids) then raise invalid_parameter_value using message='invalid_dispatch_delivery_request';end if;
 if p_handoff is not null then
  -- 주문 상세의 인계 기록(admin_record_shipment_delivery)과 같은 근거 형식이다.
  if exists(select 1 from jsonb_object_keys(p_handoff) key where key not in('operatorName','providerName','providerPhone','handoffReference','occurredAt')) then
   raise invalid_parameter_value using message='invalid_delivery_evidence';end if;
  handoff:='{}'::jsonb;
  foreach field in array array['operatorName','providerName','providerPhone','handoffReference','occurredAt'] loop
   -- 인계한 담당자·인계 확인 내용은 선택이다. 없거나 null·빈 글이면 기록에 싣지 않는다. 적었으면 아래 형식·길이 검사를 그대로 받는다.
   if field in('operatorName','handoffReference') and nullif(btrim(p_handoff->>field),'') is null then continue;end if;
   if jsonb_typeof(p_handoff->field) is distinct from 'string' then raise invalid_parameter_value using message='invalid_delivery_evidence';end if;
   value:=btrim(p_handoff->>field);
   max_length:=case when field in('operatorName','providerName') then 100 when field='providerPhone' then 40 else 2000 end;
   if length(value) not between 1 and max_length then raise invalid_parameter_value using message='invalid_delivery_evidence';end if;
   handoff:=handoff||jsonb_build_object(field,value);
  end loop;
  if handoff->>'occurredAt'!~'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$' then
   raise invalid_parameter_value using message='invalid_delivery_evidence';end if;
  begin occurred:=(handoff->>'occurredAt')::timestamptz;
  exception when invalid_datetime_format or datetime_field_overflow then raise invalid_parameter_value using message='invalid_delivery_evidence';end;
  handoff:=handoff||jsonb_build_object('occurredAt',occurred);
 end if;
 request:=jsonb_build_object('targets',targets,'method',p_method,'reason',reason_value,'handoff',handoff);
 perform pg_advisory_xact_lock(hashtextextended('dispatch-delivery:'||p_operation_id::text,0));
 receipt:=private.operator_lifecycle_replay(actor,p_operation_id,'admin.shipment.dispatch_delivery_applied',request);
 if receipt is not null then return receipt||jsonb_build_object('replayed',true);end if;
 perform o.id from public.orders o where o.id in(select order_id from public.order_shipments where id=any(ids)) order by o.id for update;
 perform s.id from public.order_shipments s where s.id=any(ids) order by s.id for update;
 for target in select (element->>'shipmentId')::uuid id,(element->>'updatedAt')::timestamptz at from jsonb_array_elements(targets) element order by 1 loop
  begin
   changed:=false;handed:=false;policy:=null;snapshot:=null;
   select * into shipment from public.order_shipments where id=target.id;
   if not found then raise no_data_found using message='shipment_not_found';end if;
   select * into purchase from public.orders where id=shipment.order_id;
   if shipment.updated_at<>target.at then raise sqlstate 'PT409' using message='shipment_delivery_changed';end if;
   if shipment.delivery_method<>p_method then
    if shipment.fulfillment_partition in('none','digital') then raise check_violation using message='delivery_method_fixed';end if;
    if shipment.status<>'ready' or shipment.exported_at is not null or shipment.carrier is not null or shipment.tracking_number is not null
     or purchase.status not in('paid','confirmed','shipping') then raise check_violation using message='delivery_method_selection_unavailable';end if;
    perform private.assert_order_dispatch_allowed(purchase.id,array[shipment.id]);
    -- 합포장은 택배 묶음이다. 한 건만 다른 방법으로 빼면 묶음 출고·송장 처리가 막히므로 먼저 해제한다.
    if exists(select 1 from private.shipment_pack_members where shipment_id=shipment.id and released_at is null) then
     raise check_violation using message='shipment_pack_method_locked';end if;
    if p_method<>shipment.fulfillment_partition and reason_value is null then
     raise check_violation using message='dispatch_method_reason_required';end if;
    if p_method<>'parcel' then
     perform id from public.fulfillment_origins where id=shipment.origin_id and is_active for share;
     if not found then raise check_violation using message='delivery_policy_unavailable';end if;
     select * into policy from private.fulfillment_delivery_policies where origin_id=shipment.origin_id and method=p_method and state='active' for share;
     if not found or not private.valid_delivery_policy_terms(policy.terms,true) then raise check_violation using message='delivery_policy_unavailable';end if;
     snapshot:=(policy.terms-'approvalReference')||jsonb_build_object('version',1,'policyId',policy.id,'revision',policy.revision,
      'feeRule','order_fee_unchanged','confirmationRule','recipient_code');
    end if;
    selection_key:=extensions.uuid_generate_v5(p_operation_id,shipment.id::text||':method');
    evidence:=jsonb_build_object('fromMethod',shipment.delivery_method,'toMethod',p_method,'customerMethod',shipment.fulfillment_partition,
     'policyId',policy.id,'policyRevision',policy.revision,'dispatchReason',reason_value,'source','dispatch_console','batchOperationId',p_operation_id,
     'shippingFee',shipment.shipping_fee,'orderTotal',purchase.total,'feeRule','order_fee_unchanged');
    insert into private.shipment_delivery_operations(id,shipment_id,kind,actor_id,request_digest,evidence)
     values(selection_key,shipment.id,'method_selected',actor,extensions.digest(request::text||':'||shipment.id::text||':method','sha256'),evidence);
    update public.order_shipments set delivery_method=p_method,delivery_policy_id=policy.id,delivery_method_snapshot=snapshot,
     delivery_selection_id=selection_key,delivery_event_id=null,updated_at=clock_timestamp() where id=shipment.id;
    insert into public.audit_log(actor_id,action,target,diff) values(actor,'admin.shipment.delivery_method_selected','order:'||purchase.id,
     jsonb_build_object('shipmentId',shipment.id,'operationId',selection_key,'from',shipment.delivery_method,'to',p_method,'shippingFee',shipment.shipping_fee,
      'customerMethod',shipment.fulfillment_partition,'reason',reason_value,'source','dispatch_console','batchOperationId',p_operation_id));
    select * into shipment from public.order_shipments where id=target.id;
    changed:=true;
   end if;
   if handoff is not null then
    if purchase.status not in('confirmed','shipping') or shipment.status<>'ready' or shipment.delivery_method<>p_method then
     raise check_violation using message='delivery_method_evidence_required';end if;
    perform private.assert_order_dispatch_allowed(purchase.id,array[shipment.id]);
    perform private.assert_shipment_preorder_ready(shipment.id);
    if occurred>clock_timestamp() or occurred<greatest(shipment.created_at,coalesce(purchase.confirmed_at,shipment.created_at)) then
     raise check_violation using message='invalid_delivery_evidence';end if;
    event_key:=extensions.uuid_generate_v5(p_operation_id,shipment.id::text||':handoff');
    insert into private.shipment_delivery_operations(id,shipment_id,kind,actor_id,request_digest,evidence)
     values(event_key,shipment.id,p_method||'_handoff',actor,extensions.digest(request::text||':'||shipment.id::text||':handoff','sha256'),
      handoff||jsonb_build_object('selectionId',shipment.delivery_selection_id,'policyId',shipment.delivery_policy_id,
       'policyRevision',shipment.delivery_method_snapshot->'revision','source','dispatch_console','batchOperationId',p_operation_id));
    update public.order_shipments set status='shipping',delivery_event_id=event_key,shipped_at=occurred,updated_at=clock_timestamp() where id=shipment.id;
    insert into public.audit_log(actor_id,action,target,diff) values(actor,'admin.shipment.delivery_evidence_recorded','order:'||purchase.id,
     jsonb_build_object('shipmentId',shipment.id,'operationId',event_key,'method',p_method,'kind',p_method||'_handoff','occurredAt',occurred,
      'source','dispatch_console','batchOperationId',p_operation_id));
    handed:=true;
   end if;
   if not changed and not handed then raise check_violation using message='dispatch_delivery_unchanged';end if;
   results:=results||jsonb_build_array(jsonb_build_object('shipmentId',target.id,'ok',true,'methodChanged',changed,'handedOff',handed));
   changed_count:=changed_count+case when changed then 1 else 0 end;handoff_count:=handoff_count+case when handed then 1 else 0 end;
  exception when others then
   get stacked diagnostics error_text=message_text;
   results:=results||jsonb_build_array(jsonb_build_object('shipmentId',target.id,'ok',false,'error',error_text));
   failed_count:=failed_count+1;
  end;
 end loop;
 receipt:=jsonb_build_object('operationId',p_operation_id,'method',p_method,'results',results,
  'changed',changed_count,'handedOff',handoff_count,'failed',failed_count);
 insert into public.audit_log(id,actor_id,action,target,diff) values(p_operation_id,actor,'admin.shipment.dispatch_delivery_applied',
  'dispatch:'||p_operation_id,jsonb_build_object('request',request,'result',receipt,'source','dispatch_console'));
 return receipt||jsonb_build_object('replayed',false);
end $$;

-- [O12] 예약 발송 예정일 바꾸기. 바꾸는 이유가 비면 NULL로 남긴다.
create or replace function public.admin_change_shipment_preorder_date(p_shipment_id uuid, p_expected_ship_date date, p_reason text, p_expected_updated_at timestamp with time zone) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); shipment public.order_shipments; purchase public.orders; changed_at timestamptz:=clock_timestamp();
begin
  perform private.require_operator_capability('sales.manage',false);

  if actor is null or not coalesce(public.has_operator_capability('sales.manage',false),false) then raise insufficient_privilege using message='staff required'; end if;
  if p_expected_ship_date is null or p_expected_ship_date<(statement_timestamp() at time zone 'Asia/Seoul')::date
    or length(coalesce(btrim(p_reason),''))>2000 or p_expected_updated_at is null then
    raise invalid_parameter_value using message='invalid_preorder_shipment_promise';
  end if;
  select purchase_row.* into purchase from public.orders purchase_row join public.order_shipments shipment_row on shipment_row.order_id=purchase_row.id
    where shipment_row.id=p_shipment_id for update of purchase_row;
  if not found then raise no_data_found using message='shipment_not_found'; end if;
  select * into shipment from public.order_shipments where id=p_shipment_id for update;
  if shipment.status<>'ready' or purchase.status not in ('pending','paid','confirmed','shipping') then
    raise check_violation using message='preorder_shipment_already_dispatched';
  end if;
  if shipment.original_expected_ship_date is null then raise check_violation using message='shipment_not_preorder'; end if;
  if shipment.updated_at is distinct from p_expected_updated_at then raise sqlstate 'PT409' using message='shipment_promise_changed'; end if;
  perform private.assert_order_dispatch_allowed(purchase.id,array[p_shipment_id]);
  if shipment.expected_ship_date=p_expected_ship_date then return jsonb_build_object('changed',false,'updatedAt',shipment.updated_at); end if;
  -- 바꾸는 이유는 선택이다. 비우면 NULL로 남긴다 — ''로 남기면 발송관리의 '지연 메모'(가장 늦은 변경 사유가 없을 때 지연 메모를 보임)에서 앞서 적은 메모가 가려진다.
  insert into private.order_shipment_promise_changes(shipment_id,from_date,to_date,reason,actor_id,created_at)
    values(shipment.id,shipment.expected_ship_date,p_expected_ship_date,nullif(btrim(p_reason),''),actor,changed_at);
  update public.order_shipments set expected_ship_date=p_expected_ship_date,updated_at=changed_at where id=shipment.id;
  insert into public.audit_log(actor_id,action,target,diff) values(actor,'admin.shipment.preorder_promise_changed','order:'||purchase.id,
    jsonb_build_object('shipmentId',shipment.id,'originalDate',shipment.original_expected_ship_date,'fromDate',shipment.expected_ship_date,
      'toDate',p_expected_ship_date,'reason',nullif(btrim(p_reason),'')));
  return jsonb_build_object('changed',true,'updatedAt',changed_at,'orderId',purchase.id);
end $$;

-- [O12] 예정일 변경 이력. 돌려주는 reason의 타입은 전과 같이 문자열이다(없으면 '').
create or replace function public.admin_list_shipment_promise_changes(p_shipment_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if not public.has_operator_capability('sales.manage',false) then raise insufficient_privilege using message='operator_capability_required'; end if;

  if not coalesce(public.has_operator_capability('sales.manage',false),false) then raise insufficient_privilege using message='staff required'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('id',change.id,'fromDate',change.from_date,'toDate',change.to_date,
    'reason',coalesce(change.reason,''),'actorName',profile.nickname,'changedAt',change.created_at,'bulkChangeId',change.bulk_change_id,'noticeOnly',(change.from_date=change.to_date and change.bulk_change_id is not null)) order by change.created_at desc,change.id),'[]'::jsonb)
    from private.order_shipment_promise_changes change left join public.profiles profile on profile.id=change.actor_id where change.shipment_id=p_shipment_id);
end $$;

-- [O13] 주문제작 시작·완료 기록. 제작 확인 내용이 비면 기록(request.evidence)과 감사 기록에 ''로 남긴다(키는 그대로).
create or replace function public.admin_change_order_production(p_job uuid, p_kind text, p_revision bigint, p_operation uuid, p_actor uuid, p_session uuid, p_evidence text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare order_key uuid;job private.order_production_jobs;prior private.order_production_events;request jsonb;result jsonb;document jsonb;row_value jsonb;at_value timestamptz:=clock_timestamp();begin
 select order_id into order_key from private.order_production_jobs where id=p_job;if order_key is null then raise no_data_found;end if;
 perform private.production_identity(p_actor,p_session,order_key,'sales.manage');
 if p_kind is null or p_kind not in('start','complete') or p_revision is null or p_revision<1 or p_operation is null or char_length(coalesce(btrim(p_evidence),''))>1000 or p_evidence~'[[:cntrl:]]' then raise invalid_parameter_value;end if;
 perform id from public.orders where id=order_key for update;
 perform id from public.order_shipments where order_id=order_key order by id for update;
 perform id from public.order_cancellation_requests where order_id=order_key order by id for update;
 select * into job from private.order_production_jobs where id=p_job for update;
 request:=jsonb_build_object('jobId',p_job,'kind',p_kind,'revision',p_revision,'sessionId',p_session,'evidence',coalesce(btrim(p_evidence),''));
 select * into prior from private.order_production_events where id=p_operation;
 if found then if prior.actor_id is distinct from p_actor or prior.request is distinct from request then raise sqlstate 'PT409' using message='production_operation_conflict';end if;return prior.result;end if;
 if job.revision<>p_revision then raise sqlstate 'PT409' using message='production_changed';end if;
 document:=private.order_production_document(order_key,true);select value into row_value from jsonb_array_elements(document->'jobs') where value->>'id'=p_job::text;
 if (row_value->>case when p_kind='start' then 'canStart' else 'canComplete' end)::boolean is distinct from true then raise check_violation using message='production_transition_unavailable';end if;
 at_value:=clock_timestamp();
 update private.order_production_jobs set state=case when p_kind='start' then 'started' else 'completed' end,revision=revision+1,
 started_at=case when p_kind='start' then at_value else started_at end,completed_at=case when p_kind='complete' then at_value else completed_at end,updated_at=at_value where id=p_job;
 if job.claim_id is null then update public.order_shipments set updated_at=clock_timestamp() where id in(select shipment_id from public.order_shipment_items where order_item_id=job.order_item_id);end if;
 result:=jsonb_build_object('jobId',p_job,'orderId',order_key,'revision',p_revision+1,'state',case when p_kind='start' then 'started' else 'completed' end);
 insert into private.order_production_events(id,job_id,actor_id,session_id,kind,request,result) values(p_operation,p_job,p_actor,p_session,p_kind,request,result);
 insert into public.audit_log(id,actor_id,action,target,diff) values(p_operation,p_actor,'order.production.'||p_kind,'order:'||order_key,jsonb_build_object('jobId',p_job,'claimId',job.claim_id,'itemId',job.order_item_id,'revision',p_revision+1,'evidence',coalesce(btrim(p_evidence),'')));return result;
end $$;

-- [O14] 착불 수납 기록. '확인한 내용'(p_note)만 선택이 된다. 수납·반환한 곳(p_party)과 증빙 번호(p_reference)는 전과 같이 필수다.
create or replace function public.admin_record_shipping_collect_event(p_order_id uuid, p_shipment_id uuid, p_expected_revision integer, p_operation_id uuid, p_event text, p_amount bigint, p_occurred_at timestamp with time zone, p_party text, p_reverses_operation_id uuid, p_reference text, p_note text, p_expected_actor_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid();selected_order uuid;purchase public.orders;shipment public.order_shipments;
 obligation private.shipping_collect_obligations;reversed private.shipping_collect_events;request jsonb;receipt jsonb;next_state text;previous_document jsonb;
 -- '확인한 내용'은 선택이다. 비우면(null·'') null로 남긴다 — 조회 문서(private.shipping_collect_document)의 note가 null로 나온다.
 note_value text:=nullif(p_note,'');
begin
 if actor is null or actor is distinct from p_expected_actor_id then raise insufficient_privilege using message='auth_context_changed';end if;
 perform private.require_actor_operator_capability(actor,'sales.manage');
 if p_order_id is null or p_shipment_id is null or p_operation_id is null or p_expected_revision is null or p_expected_revision<1
  or p_event is null or p_event not in('collected','void','refund_review','refunded','mismatch','correction')
  or p_amount is null or p_amount not between 0 and 9007199254740991 or p_occurred_at is null or not isfinite(p_occurred_at)
  or p_party is null or p_party<>btrim(p_party) or char_length(p_party) not between 1 and 200 or p_party~'[[:cntrl:]]'
  or ((p_event='correction') is distinct from (p_reverses_operation_id is not null))
  or p_reference is null or p_reference<>btrim(p_reference) or char_length(p_reference) not between 1 and 1000 or p_reference~'[[:cntrl:]]'
  or note_value<>btrim(note_value) or char_length(note_value) not between 1 and 1000 or note_value~'[[:cntrl:]]' then
  raise invalid_parameter_value using message='invalid_shipping_collect_evidence';end if;
 request:=jsonb_build_object('orderId',p_order_id,'shipmentId',p_shipment_id,'expectedRevision',p_expected_revision,'event',p_event,'amount',p_amount,
  'occurredAt',p_occurred_at,'party',p_party,'reversesOperationId',p_reverses_operation_id,'reference',p_reference,'note',note_value);
 perform pg_advisory_xact_lock(hashtextextended('goods-collect-operation:'||p_operation_id::text,0));
 receipt:=private.operator_lifecycle_replay(actor,p_operation_id,'admin.shipping.collect_recorded',request);
 if receipt is not null then return receipt;end if;
 select order_id into selected_order from public.order_shipments where id=p_shipment_id;
 if not found or selected_order<>p_order_id then raise no_data_found using message='shipping_collect_not_found';end if;
 -- Same order as full cancellation: order, shipment, COD obligation.
 select * into purchase from public.orders where id=selected_order for update;
 select * into shipment from public.order_shipments where id=p_shipment_id and order_id=selected_order for update;
 select * into obligation from private.shipping_collect_obligations where shipment_id=p_shipment_id for update;
 if not found then raise no_data_found using message='shipping_collect_not_found';end if;
 if obligation.revision<>p_expected_revision then raise sqlstate 'PT409' using message='shipping_collect_changed';end if;
 if p_occurred_at<purchase.created_at or p_occurred_at>clock_timestamp() then raise invalid_parameter_value using message='invalid_shipping_collect_time';end if;
 if p_event<>'correction' and obligation.state in('void','refunded') then raise check_violation using message='shipping_collect_terminal';end if;
 if p_event='correction' then
  select * into reversed from private.shipping_collect_events where operation_id=p_reverses_operation_id and shipment_id=p_shipment_id;
  if not found or reversed.previous_revision is null or reversed.previous_state is null or reversed.previous_revision<>obligation.revision-1
   or reversed.event='correction' or p_amount<>reversed.amount then raise check_violation using message='shipping_collect_correction_requires_latest';end if;
  next_state:=case when purchase.status='canceled' and reversed.previous_state not in('void','refunded') then 'refund_review' else reversed.previous_state end;
 elsif p_event='collected' then
  if purchase.status='pending' or p_amount<>obligation.amount then raise check_violation using message='shipping_collect_amount_or_state';end if;
  if obligation.state not in('planned','mismatch','refund_review') then raise check_violation using message='shipping_collect_transition';end if;
  next_state:=case when purchase.status='canceled' or obligation.state='refund_review' then 'refund_review' else 'collected' end;
 elsif p_event='void' then
  if purchase.status<>'canceled' or p_amount<>0 or obligation.state='collected'
   or exists(select 1 from private.shipping_collect_events e where e.shipment_id=p_shipment_id and e.event='collected'
    and not exists(select 1 from private.shipping_collect_events reversal where reversal.shipment_id=e.shipment_id and reversal.event='correction' and reversal.evidence->>'reversesOperationId'=e.operation_id::text)) then
   raise check_violation using message='shipping_collect_void_requires_uncollected_cancel';end if;
  next_state:='void';
 elsif p_event='refund_review' then
  if p_amount<>obligation.amount then raise check_violation using message='shipping_collect_amount_or_state';end if;
  next_state:='refund_review';
 elsif p_event='refunded' then
  if purchase.status<>'canceled' or p_amount<>obligation.amount or obligation.state not in('collected','refund_review','mismatch') then
   raise check_violation using message='shipping_collect_refund_requires_full_cancel';end if;
  next_state:='refunded';
 else
  if p_amount=obligation.amount then raise check_violation using message='shipping_collect_mismatch_requires_difference';end if;
  next_state:='mismatch';
 end if;
 previous_document:=private.shipping_collect_document(p_shipment_id);
 update private.shipping_collect_obligations set state=next_state,revision=revision+1,updated_at=clock_timestamp() where shipment_id=p_shipment_id;
 insert into private.shipping_collect_events(operation_id,shipment_id,event,amount,actor_id,evidence,previous_state,previous_revision)
 values(p_operation_id,p_shipment_id,p_event,p_amount,actor,jsonb_build_object('occurredAt',p_occurred_at,'party',p_party,'reversesOperationId',p_reverses_operation_id,'reference',p_reference,'note',note_value),obligation.state,obligation.revision);
 receipt:=jsonb_build_object('operationId',p_operation_id,'obligation',private.shipping_collect_document(p_shipment_id));
 insert into public.audit_log(id,actor_id,action,target,diff) values(p_operation_id,actor,'admin.shipping.collect_recorded','order:'||selected_order::text,
  jsonb_build_object('request',request,'before',previous_document,'result',receipt));
 return receipt;
end $$;

-- 같은 시그니처를 다시 정의해 실행 권한은 그대로지만, 봉인을 한 번 더 적어 둔다(authenticated만 실행).
revoke all on function
  public.admin_select_shipment_delivery_method(uuid,text,uuid,text,text,boolean,timestamptz,uuid),
  public.admin_record_shipment_delivery(uuid,text,jsonb,text,timestamptz,uuid),
  public.admin_dispatch_apply_delivery(jsonb,text,text,jsonb,uuid),
  public.admin_change_shipment_preorder_date(uuid,date,text,timestamptz),
  public.admin_list_shipment_promise_changes(uuid),
  public.admin_change_order_production(uuid,text,bigint,uuid,uuid,uuid,text),
  public.admin_record_shipping_collect_event(uuid,uuid,integer,uuid,text,bigint,timestamptz,text,uuid,text,text,uuid)
  from public, anon, authenticated, service_role;
grant execute on function
  public.admin_select_shipment_delivery_method(uuid,text,uuid,text,text,boolean,timestamptz,uuid),
  public.admin_record_shipment_delivery(uuid,text,jsonb,text,timestamptz,uuid),
  public.admin_dispatch_apply_delivery(jsonb,text,text,jsonb,uuid),
  public.admin_change_shipment_preorder_date(uuid,date,text,timestamptz),
  public.admin_list_shipment_promise_changes(uuid),
  public.admin_change_order_production(uuid,text,bigint,uuid,uuid,uuid,text),
  public.admin_record_shipping_collect_event(uuid,uuid,integer,uuid,text,bigint,timestamptz,text,uuid,text,text,uuid)
  to authenticated;

-- 다시 정의한 일곱 함수의 본문 지문을 운영자 계약에 재등록한다(권한·구분은 전과 같다).
select private.register_operator_rpc_contract('public.admin_select_shipment_delivery_method(uuid,text,uuid,text,text,boolean,timestamptz,uuid)'::regprocedure,'sales.manage','write',false);
select private.register_operator_rpc_contract('public.admin_record_shipment_delivery(uuid,text,jsonb,text,timestamptz,uuid)'::regprocedure,'sales.dispatch','write',false);
select private.register_operator_rpc_contract('public.admin_dispatch_apply_delivery(jsonb,text,text,jsonb,uuid)'::regprocedure,'sales.dispatch','write',false);
select private.register_operator_rpc_contract('public.admin_change_shipment_preorder_date(uuid,date,text,timestamptz)'::regprocedure,'sales.manage','write',false);
select private.register_operator_rpc_contract('public.admin_list_shipment_promise_changes(uuid)'::regprocedure,'sales.manage','read',false);
select private.register_operator_rpc_contract('public.admin_change_order_production(uuid,text,bigint,uuid,uuid,uuid,text)'::regprocedure,'sales.manage','manual',false);
select private.register_operator_rpc_contract('public.admin_record_shipping_collect_event(uuid,uuid,integer,uuid,text,bigint,timestamptz,text,uuid,text,text,uuid)'::regprocedure,'sales.manage','manual',false);
