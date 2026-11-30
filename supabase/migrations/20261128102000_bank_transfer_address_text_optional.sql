-- 무통장 입금·배송지 변경·부분 취소 송금: 근거 옆의 메모·사유를 적지 않아도 처리한다(2026-11-27 결정 — 저장 = 적용, PR #760 후속).
--
-- 네 함수의 "글이 비면 거절"만 푼다. 인자 시그니처, 권한 검사, 잠금 순서, 금액·상태 전이, 알림은 그대로다.
-- 감사 기록도 그대로다(배송지 변경의 customerAgreed 한 값만 넘어온 값 그대로 적는다 — 아래 3).
-- 글을 채워 보내는 옛 호출은 전과 같은 결과를 낸다(검사가 넓어지기만 한다).
--   1) admin_confirm_bank_deposit(입금 내역을 주문에 연결해 확정) — 입금액이 주문 금액과 같으면 메모가 비었거나 5자보다
--      짧아도 받고, 입금 내역 줄(입금자명·금액·입금 시각)로 확인 메모를 만들어 직접 확인 함수에 넘긴다. 금액이 같은 입금 내역
--      줄은 그대로 증빙이고 감사 기록에도 실린다. 입금액이 주문 금액과 다르면(부분 입금·남의 입금일 수 있다) 그 줄만으로는
--      근거가 되지 않으므로 전처럼 이유를 5자 이상 받는다(같은 오류: check_violation 'invalid deposit memo').
--      '금액이 다르다'의 기준은 입금 제안(private.suggest_bank_deposit_order)이 '금액 다름'을 가리는 기준과 같다:
--      bank_deposits.amount <> orders.total. 금액 대조는 메모를 요구할지만 정한다 — 이유를 적었으면 금액이 달라도 전처럼
--      확정하고, 승인·거절(finalizer)은 그대로다.
--      직접 확인(admin_confirm_bank_transfer_deposit)의 '입금 근거' 필수(5~200자)와 bank_transfer_confirmations의 CHECK는 그대로다.
--      bank_deposits.decision_note에는 운영자가 적은 글만 남는다(없으면 빈 글). 200자를 넘는 메모는 전처럼 거절한다.
--   2) admin_extend_bank_transfer_deadline(입금 기한 연장) — 사유 5자 하한을 없앤다(200자 상한은 그대로).
--      사유는 감사 기록에만 남던 글이다. 주문당 한 번·전후 기한 기록은 그대로다.
--   3) admin_change_order_address(배송지 변경) — 사유가 비어도 받고(빈 글 ''로 저장. 500자·제어 문자 검사는 그대로),
--      p_customer_agreed는 받기만 하고 검사하지 않는다. 감사 기록의 customerAgreed에는 넘어온 값을 그대로 적는다
--      (true·false·값 없음 — 전에는 true만 통과해 늘 true였다. 화면은 늘 true를 보낸다. 이 값을 읽는 함수·화면은 없다).
--      배송비가 그대로여야 한다는 강제, 같은 작업 번호 재전송 비교(빈 글끼리도 같다), 감사 기록의 agreementParty는 그대로다.
--      private.order_address_changes.reason은 NOT NULL이고 CHECK가 없어 테이블은 바꾸지 않는다.
--   4) admin_record_order_partial_cancellation_transfer(무통장 부분 취소·부분 반품의 송금 완료 기록) — '확인 메모'가 비어도
--      받는다(빈 글 ''로 저장, 300자 상한은 그대로). '송금 근거'(2~300자)는 전처럼 필수다 — 사람이 확정하는 돈 이동의 증빙이다.
--      그래서 transfer_note의 CHECK는 글자 수 하한만 2 → 0으로 고친다(완료 줄의 not null 조건은 ''가 채운다).

-- 식은 지금 것(pg_get_constraintdef) 그대로이고 글자 수 하한만 다르다. 이미 있는 줄은 모두 새 식을 만족한다.
alter table private.order_partial_cancellations
  drop constraint order_partial_cancellations_transfer_note_check,
  add constraint order_partial_cancellations_transfer_note_check
    check (transfer_note is null or (transfer_note = btrim(transfer_note) and char_length(transfer_note) between 0 and 300));

CREATE OR REPLACE FUNCTION public.admin_confirm_bank_deposit(p_deposit_id uuid, p_order_id uuid, p_memo text)
 RETURNS public.payment_attempt_state
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_actor uuid := (select auth.uid());
  v_deposit public.bank_deposits%rowtype;
  v_outcome public.payment_attempt_state;
  v_order_total bigint;
  v_note text := btrim(coalesce(p_memo, ''));
  v_memo text;
begin
  perform private.require_operator_capability('sales.manage',false);

  if v_actor is null or not public.has_operator_capability('sales.manage',false) then
    raise insufficient_privilege using message = 'staff required';
  end if;

  -- 잠금 순서: orders → bank_deposits → payment_attempts → payments.
  -- 주문을 먼저 잡아 #256의 확정·연장·취소와 같은 순서를 유지한다. 입금 행을
  -- 먼저 잡으면 같은 주문을 두 운영자가 서로 다른 순서로 잠가 교착이 난다.
  select orders.total into v_order_total
  from public.orders
  where orders.id = p_order_id
  for update;

  select deposit.* into v_deposit
  from public.bank_deposits as deposit
  where deposit.id = p_deposit_id
  for update;

  if not found then
    raise no_data_found using message = 'deposit_not_found';
  end if;

  if v_deposit.status <> 'unmatched' then
    raise object_not_in_prerequisite_state using message = 'deposit_already_decided';
  end if;

  -- 입금액이 주문 금액과 다르면(부분 입금·남의 입금일 수 있다) 입금 내역 줄만으로는 근거가 되지 않는다 — 금액이 다른
  -- 이유를 5자 이상 받는다. 기준은 입금 제안(private.suggest_bank_deposit_order)의 '금액 다름'과 같다(입금액 <> orders.total).
  -- 주문이 없으면 여기서 판정하지 않고 아래 직접 확인 함수가 전처럼 order_not_found로 거절한다.
  if v_order_total is not null and v_order_total <> v_deposit.amount and char_length(v_note) < 5 then
    raise check_violation using message = 'invalid deposit memo';
  end if;

  -- 금액이 같으면 입금 내역 줄(입금자명·금액·입금 시각)이 이미 증빙이다. 메모를 적지 않았거나 5자보다 짧게 적었으면 그 줄로
  -- 확인 메모를 만들어 넘긴다. 직접 확인(admin_confirm_bank_transfer_deposit)의 메모 필수(5~200자)는 그대로다.
  v_memo := case
    when char_length(v_note) >= 5 then p_memo
    else left(concat_ws(' · ', '입금 내역 연결', left(v_deposit.depositor_name, 60),
      to_char(v_deposit.amount, 'FM999,999,999,999,999,990') || '원',
      to_char(v_deposit.deposited_at at time zone 'Asia/Seoul', 'YYYY-MM-DD HH24:MI') || ' KST',
      nullif(v_note, '')), 200)
  end;

  v_outcome := public.admin_confirm_bank_transfer_deposit(p_order_id, v_memo);

  -- finalizer가 approved가 아닌 값(needs_review 등)을 돌려주면 주문은 결제완료가
  -- 아니다. 그때 입금을 matched로 닫으면 "돈은 들어왔고 주문은 안 된" 건이
  -- 큐에서 사라진다 — 정합화가 끝날 때까지 큐에 남겨 둔다. attempt는 이미
  -- 종결 상태라 재확정은 막히고, 사람이 원장을 보고 처리해야 한다.
  if v_outcome = 'approved' then
    update public.bank_deposits
    set
      status = 'matched',
      matched_order_id = p_order_id,
      matched_at = now(),
      decided_by = v_actor,
      decision_note = btrim(coalesce(p_memo, ''))
    where id = v_deposit.id;
  else
    update public.bank_deposits
    set
      decided_by = v_actor,
      decision_note = concat_ws(' / ', nullif(v_note, ''), '확정 실패: ' || v_outcome::text)
    where id = v_deposit.id;
  end if;

  insert into public.audit_log (actor_id, action, target, diff)
  values (
    v_actor,
    case when v_outcome = 'approved'
      then 'admin.bank_deposit.matched'
      else 'admin.bank_deposit.match_failed'
    end,
    'order:' || p_order_id::text,
    jsonb_build_object(
      'depositId', v_deposit.id,
      'source', v_deposit.source,
      'externalId', v_deposit.external_id,
      'amount', v_deposit.amount,
      'depositorName', v_deposit.depositor_name,
      'outcome', v_outcome
    )
  );

  return v_outcome;
end;
$function$;

CREATE OR REPLACE FUNCTION public.admin_extend_bank_transfer_deadline(p_order_id uuid, p_reason text)
 RETURNS timestamp with time zone
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_actor uuid := (select auth.uid());
  v_reason text := btrim(coalesce(p_reason, ''));
  v_order public.orders%rowtype;
  v_new_expiry timestamptz;
begin
  perform private.require_operator_capability('sales.manage',false);

  if v_actor is null or not public.has_operator_capability('sales.manage',false) then
    raise insufficient_privilege using message = 'staff required';
  end if;

  -- 사유는 적지 않아도 된다(전후 기한·처리자·시각이 감사 기록에 남는다). 적었으면 200자까지.
  if char_length(v_reason) > 200 then
    raise check_violation using message = 'invalid extension reason';
  end if;

  select orders.* into v_order
  from public.orders
  where orders.id = p_order_id
  for update;

  if not found then
    raise no_data_found using message = 'order_not_found';
  end if;

  if v_order.payment_method is distinct from 'bank_transfer' then
    raise check_violation using message = 'order_not_bank_transfer';
  end if;

  if v_order.status is distinct from 'pending' then
    raise object_not_in_prerequisite_state using message = 'order_not_unpaid';
  end if;

  if v_order.bank_transfer_extended_at is not null then
    raise object_not_in_prerequisite_state using message = 'bank_transfer_already_extended';
  end if;

  v_new_expiry := now() + interval '24 hours';

  update public.orders
  set expires_at = v_new_expiry,
      bank_transfer_extended_at = now()
  where id = v_order.id;

  -- attempt TTL이 곧 입금 기한이다. 주문만 늘리고 attempt를 두면 확인 시점에
  -- 만료된 attempt가 남는다.
  update public.payment_attempts
  set expires_at = v_new_expiry
  where purpose = 'order'
    and ref_id = v_order.id
    and provider = 'bank_transfer'
    and state = 'prepared';

  insert into public.audit_log (actor_id, action, target, diff)
  values (
    v_actor,
    'admin.order.bank_transfer_extended',
    'order:' || v_order.id::text,
    jsonb_build_object(
      'from', v_order.expires_at,
      'to', v_new_expiry,
      'reason', v_reason
    )
  );

  return v_new_expiry;
end;
$function$;

CREATE OR REPLACE FUNCTION public.admin_change_order_address(p_operation_id uuid, p_order_id uuid, p_expected_revision integer, p_address jsonb, p_reason text, p_customer_agreed boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor uuid:=auth.uid();purchase public.orders; previous private.order_address_changes; address_value jsonb;
 reason text:=coalesce(btrim(p_reason),'');blocked text;shipment public.order_shipments;base_groups jsonb:='[]';lines jsonb;
 quote jsonb;origin_key uuid;group_value jsonb;changed_fields jsonb;delivery jsonb;is_gift boolean;v2_lines jsonb;choices jsonb;
begin
 perform private.require_actor_operator_capability(actor,'sales.manage',false);
 if p_operation_id is null or p_order_id is null or p_expected_revision is null or p_expected_revision<0
  or char_length(reason)>500 or reason~'[[:cntrl:]]' then
  raise invalid_parameter_value using message='invalid_order_address_change';end if;
 address_value:=private.normalize_order_address_change(p_address);
 perform pg_advisory_xact_lock(hashtextextended('order_address_change:'||p_operation_id::text,0));
 select * into previous from private.order_address_changes where id=p_operation_id;
 if found then
  if previous.actor_id<>actor or previous.order_id<>p_order_id or previous.expected_order_revision<>p_expected_revision
   or previous.after_address<>address_value or previous.reason<>reason then raise unique_violation using message='order_address_request_conflict';end if;
  return private.order_address_change_receipt(p_operation_id,actor);
 end if;
 select * into purchase from public.orders where id=p_order_id for update;
 if not found then raise no_data_found using message='order_not_found';end if;
 perform id from public.order_shipments where order_id=p_order_id order by id for update;
 perform private.lock_order_private_delivery(p_order_id);
 delivery:=private.order_delivery_snapshot(p_order_id);
 is_gift:=exists(select 1 from private.gift_intents where order_id=p_order_id);
 if (delivery->>'addressRevision')::integer<>p_expected_revision then raise sqlstate 'PT409' using message='order_address_changed';end if;
 blocked:=private.order_address_change_blocker(purchase);
 if blocked is not null then raise check_violation using message=blocked;end if;
 select jsonb_agg(k order by k) into changed_fields from jsonb_object_keys(address_value)k where coalesce((delivery->'address')->>k,'')<>address_value->>k;
 if changed_fields is null then raise invalid_parameter_value using message='order_address_unchanged';end if;
 -- Contact/detail-note corrections preserve the destination quote. A changed
 -- postal/base address must remain deliverable at every frozen shipment amount.
 if (delivery->'address')->>'postalCode' is distinct from address_value->>'postalCode'
  or private.shipping_region_text((delivery->'address')->>'address1') is distinct from private.shipping_region_text(address_value->>'address1') then
  if purchase.calculation_version=2 then
   -- Match quote/place's catalog lock order before any origin policy lock.
   perform id from public.goods where id in(select good_id from public.order_items where order_id=p_order_id) order by id for share;
   perform private.lock_order_transaction_configurations(p_order_id);
  end if;
  for origin_key in select distinct origin_id from public.order_shipments where order_id=p_order_id order by origin_id loop
   perform id from public.fulfillment_origins where id=origin_key for share;
  end loop;
  if purchase.calculation_version=2 then
   select jsonb_agg(jsonb_build_object('good_id',good_id,'origin_id',origin_id_snapshot,'qty',qty,'unit_price',unit_price,'fee_type',shipping_fee_type_snapshot,'individual_fee',individual_fee_snapshot)) into v2_lines
    from public.order_items where order_id=p_order_id;
   select jsonb_object_agg(good_id,payment_mode) into choices from private.shipping_charge_components where order_id=p_order_id;
   quote:=private.calculate_goods_transaction_shipping(v2_lines,jsonb_build_object('postalCode',address_value->>'postalCode','address1',address_value->>'address1'),choices,clock_timestamp());
   if quote->>'state'='blocked' then raise check_violation using message='order_address_region_unavailable';end if;
   if (quote->>'prepaidFee')::bigint<>purchase.shipping_fee or (quote->>'collectFee')::bigint<>purchase.shipping_collect_total
    or exists(select 1 from jsonb_array_elements(quote->'rawGroups')g full join (select * from public.order_shipments where order_id=p_order_id)s on s.origin_id=(g->>'originId')::uuid
     where (s.id is null or g is null or (g->>'prepaidFee')::bigint<>s.shipping_fee or (g->>'collectFee')::bigint<>s.shipping_collect_fee)) then
    raise check_violation using message='order_address_shipping_fee_changed';end if;
  else
  for shipment in select * from public.order_shipments where order_id=p_order_id order by id loop
   group_value:=shipment.shipping_fee_snapshot;
   if shipment.delivery_method<>'parcel' or group_value->>'originId' is distinct from shipment.origin_id::text
    or not(group_value ?& array['policySubtotal','baseFee','freeThreshold','policyFee','individualFee','totalFee'])
    or jsonb_typeof(group_value->'totalFee') is distinct from 'number'
    or (group_value->>'totalFee')::bigint<>shipment.shipping_fee then
    raise check_violation using message='order_address_quote_unavailable';end if;
   base_groups:=base_groups||jsonb_build_array(group_value||jsonb_build_object('totalFee',shipment.shipping_fee-coalesce((group_value->>'regionalFee')::bigint,0)));
  end loop;
  select coalesce(jsonb_agg(jsonb_build_object('origin_id',origin_id_snapshot,'good_id',good_id,'fee_type',shipping_fee_type_snapshot)),'[]') into lines
   from public.order_items where order_id=p_order_id;
  quote:=private.apply_shipping_region_quote(jsonb_build_object('groups',base_groups),lines,
   jsonb_build_object('postalCode',address_value->>'postalCode','address1',address_value->>'address1'),clock_timestamp());
  if not coalesce((quote->>'checkoutAllowed')::boolean,false) then raise check_violation using message='order_address_region_unavailable';end if;
  if (quote->>'finalTotalFee')::bigint<>purchase.shipping_fee or exists(
   select 1 from jsonb_array_elements(quote->'groups')g join public.order_shipments s on s.order_id=p_order_id and s.origin_id=(g->>'originId')::uuid
   where (g->>'finalFee')::bigint<>s.shipping_fee) then raise check_violation using message='order_address_shipping_fee_changed';end if;
  end if;
 end if;
 insert into private.order_address_changes(id,order_id,actor_id,expected_order_revision,before_address,after_address,reason,destination_quote)
 values(p_operation_id,p_order_id,actor,p_expected_revision,delivery->'address',address_value,reason,quote);
 if is_gift then
  perform private.update_order_private_delivery(p_order_id,address_value);
 else update public.orders set address=address_value,updated_at=clock_timestamp() where id=p_order_id;end if;
 -- Invalidate any export prepared before the change but not yet marked sent.
 update public.order_shipments set updated_at=clock_timestamp() where order_id=p_order_id;
 insert into public.audit_log(id,actor_id,action,target,diff) values(p_operation_id,actor,'admin.order.address_changed','order:'||p_order_id,
  jsonb_build_object('changedFields',changed_fields,'customerAgreed',p_customer_agreed,'agreementParty',case when is_gift then 'recipient' else 'buyer' end,'shipmentCount',(select count(*) from public.order_shipments where order_id=p_order_id),'shippingFeeUnchanged',true));
 return private.order_address_change_receipt(p_operation_id,actor);
end $function$;

CREATE OR REPLACE FUNCTION public.admin_record_order_partial_cancellation_transfer(p_id uuid, p_evidence text, p_note text, p_operation_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_actor uuid := (select auth.uid()); v_session uuid; head private.order_partial_cancellations;
  evidence text := nullif(btrim(coalesce(p_evidence, '')), ''); v_note text := btrim(coalesce(p_note, ''));
begin
  begin v_session := (auth.jwt()->>'session_id')::uuid;
  exception when invalid_text_representation then raise insufficient_privilege using message = 'bank_refund_permission_required'; end;
  perform private.require_bank_transfer_refund_identity(v_actor, v_session);
  if p_operation_id is null or evidence is null or char_length(evidence) not between 2 and 300 or char_length(v_note) > 300 then
    raise check_violation using message = 'partial_cancel_transfer_evidence_required';
  end if;
  select * into head from private.order_partial_cancellations where id = p_id;
  if not found then raise no_data_found using message = 'partial_cancellation_not_found'; end if;
  perform 1 from public.orders where id = head.order_id for update;
  select * into head from private.order_partial_cancellations where id = p_id for update;
  if head.provider <> 'bank_transfer' then raise check_violation using message = 'partial_cancel_not_bank_transfer'; end if;
  if head.state = 'completed' then
    if head.transfer_operation_id = p_operation_id then
      return jsonb_build_object('id', head.id, 'state', head.state, 'replayed', true);
    end if;
    raise check_violation using message = 'partial_cancel_transfer_already_recorded';
  end if;
  if head.state <> 'awaiting_transfer' then raise check_violation using message = 'partial_cancel_not_awaiting_transfer'; end if;
  update private.order_partial_cancellations set state = 'completed', completed_at = clock_timestamp(), transfer_operation_id = p_operation_id,
    transferred_by = v_actor, transferred_at = clock_timestamp(), transfer_evidence = evidence, transfer_note = v_note
  where id = p_id;
  update private.order_partial_cancellation_refund_accounts set purge_after = coalesce(purge_after, now() + interval '30 days')
  where partial_cancellation_id = p_id and purged_at is null;
  insert into public.audit_log(actor_id, action, target, diff)
  values (v_actor, 'admin.order.partial_cancellation_transferred', 'order:' || head.order_id::text,
    jsonb_build_object('partialCancellationId', p_id, 'refundAmount', head.refund_amount, 'evidence', evidence, 'note', v_note));
  perform private.notify_order_partial_cancellation(p_id, 'transferred');
  return jsonb_build_object('id', p_id, 'state', 'completed', 'replayed', false);
end $function$;

-- 같은 시그니처를 다시 정의해 실행 권한은 그대로지만, 봉인을 한 번 더 적어 둔다(넷 다 authenticated만 실행).
revoke all on function
  public.admin_confirm_bank_deposit(uuid,uuid,text),
  public.admin_extend_bank_transfer_deadline(uuid,text),
  public.admin_change_order_address(uuid,uuid,integer,jsonb,text,boolean),
  public.admin_record_order_partial_cancellation_transfer(uuid,text,text,uuid)
  from public, anon, authenticated, service_role;
grant execute on function
  public.admin_confirm_bank_deposit(uuid,uuid,text),
  public.admin_extend_bank_transfer_deadline(uuid,text),
  public.admin_change_order_address(uuid,uuid,integer,jsonb,text,boolean),
  public.admin_record_order_partial_cancellation_transfer(uuid,text,text,uuid)
  to authenticated;

-- 다시 정의한 네 함수의 본문 지문을 운영자 계약에 재등록한다(권한·구분·관리자 전용 여부는 전과 같다).
select private.register_operator_rpc_contract('public.admin_confirm_bank_deposit(uuid,uuid,text)'::regprocedure,'sales.manage','write',false);
select private.register_operator_rpc_contract('public.admin_extend_bank_transfer_deadline(uuid,text)'::regprocedure,'sales.manage','write',false);
select private.register_operator_rpc_contract('public.admin_change_order_address(uuid,uuid,integer,jsonb,text,boolean)'::regprocedure,'sales.manage','write',false);
select private.register_operator_rpc_contract('public.admin_record_order_partial_cancellation_transfer(uuid,text,text,uuid)'::regprocedure,'sales.manage','write',true);
