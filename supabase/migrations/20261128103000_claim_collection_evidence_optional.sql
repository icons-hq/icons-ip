-- 취소·반품·교환: 회수 확인 근거, 교환품 배송완료 확인 근거, 운영 확인액의 메모·확인 근거를 선택으로 낮춘다(2026-11-27 결정 — 저장 = 적용).
-- 함께: 사유 정정 문맥에 '반품배송비를 빼지 않는 이유'를 싣고, 품목별 재고 처리 목록의 부분 반품 수량을 요청 수량으로 맞춘다.
--
-- 원칙
--   - 인자 시그니처는 그대로다. 근거를 보내는 옛 호출은 전과 같이 저장된다. 빈 값(null 또는 '')도 받는다는 것만 달라진다.
--   - 글자 수 상한(500·1,000자)·앞뒤 공백·제어 문자 검사, 권한, 잠금 순서, 감사 기록, 상태 전이, 알림, 재전송 판정은 그대로다.
--   - 함수 본문은 지금 DB의 원문(pg_get_functiondef)에서 시작해 표시한 줄만 고쳤다.
--
-- 저장 모양(열마다 정해져 있다)
--   - 회수 확인 근거(order_claim_collection_bundles.evidence, order_claim_collections.evidence)와 교환품 배송완료 확인 근거
--     (order_claim_reshipments.delivery_evidence, order_cancellation_requests.reship_delivery_evidence)는 비우면 NULL이 아니라
--     빈 글('')이다. 이 열이 NULL인지가 '확인됨' 판정에 쓰인다: private.contact_order_obligations(연락처 파기 가능 여부),
--     private.sync_single_collection_bundle_receipt(배송 건 회수 → 묶음 반영), private.contact_blocker(회수 시작 여부),
--     private.claim_reshipment_delivery_pending(교환품 배송완료 대기 → 주문 배송완료 전환). 그 함수들은 고치지 않는다.
--   - 운영 확인액의 메모·확인 근거(order_cancellation_requests.operational_fee_note·operational_fee_evidence)도 금액이 있으면 ''이다
--     (order_claim_operational_fee_complete_check가 금액이 있으면 두 열이 NULL이 아니기를 요구한다 — 그 제약은 그대로 둔다).
--     금액을 지우는 저장(모두 비움)은 전처럼 두 열을 NULL로 되돌린다. 적어 둔 메모를 비워 다시 저장하면 빈 글로 바뀐다.
--     금액만 있고 비용 유형이 없는 저장은 전처럼 invalid_claim_operational_fee로 거절한다. 메모 필수 검사가 그 경우를 함께 걸러 왔으므로,
--     검사를 빼면서 같은 줄에 '비용 유형 없음'을 적었다(없으면 그 입력이 표 제약 오류로 바뀐다). 받는 입력의 범위는 메모·근거 말고는 같다.
--   - 그래서 글자 수 하한만 1 → 0으로 바꾼다(CHECK 6개). 나머지 조건은 식 그대로다. 기존 줄은 모두 새 식을 만족한다.
--     제약 이름은 모두 migration 이력의 생성 문에서 온 것이다. 이름을 적어 만든 것 4개:
--     order_claim_reshipment_delivery_evidence(20260909004810), order_claim_operational_fee_note_check·order_claim_operational_fee_evidence_check
--     (20260910083942), order_claim_reshipments_delivery_check(20261112210100). 이름 없이 열에 붙여 만든 것 2개는 Postgres의 자동 이름
--     (<표>_<열>_check)이다: order_claim_collections_evidence_check(20260909001505의 create table),
--     order_claim_collection_bundles_evidence_check(20261113000100의 create table). 뒤 migration이 이름을 바꾸거나 다시 만든 적은 없다.
--     이름이 다르면 drop constraint가 실패해 migration 전체가 멈춘다 — if exists를 쓰지 않는 것은 옛 제약이 남은 채 새 제약만 더해지지 않게 하려는 것이다.
--   - CHECK를 바꾸는 순서는 부모 먼저(요청 → 배송 건 회수 행 → 회수 묶음 → 재출고 기록)다. 클레임 처리 함수들이 줄을 잠그는 방향과 같아야
--     배포 순간의 처리와 교착하지 않는다(이유는 아래 CHECK 구간의 주석).
--   - 같은 요청의 재전송 판정(저장된 근거 = 보낸 근거)은 ''끼리도 그대로 맞는다: 같은 빈 근거는 멱등, 다른 근거는 충돌.
--
-- 읽기 조회
--   - admin_order_claim_reason_context: returnFee.skipReason(단순 변심인 주문 전체 반품이 반품배송비를 빼지 않는 이유)을 더한다.
--     값: requested_before_enabled(차감 설정을 켜기 전 접수) · carrier_loss(배송 분실) · 차감 계획의 reason
--     (payment_unavailable · gift_order · partial_cancel_unsupported · claim_fee_invoiced · fee_exceeds_payment) · null(뺀다 / 해당 없음).
--     더해진 키는 옛 화면이 읽지 않는다. 차감액 계산(private.return_fee_deduction_plan, private.claim_reason_return_fee_deduction)은 건드리지 않는다.
--   - admin_claim_defective_items: 품목 수량을 저장 함수(admin_plan_claim_defective_stock)와 같은 식(요청 수량, 없으면 남은 주문 수량)으로
--     주고, 부분 반품 요청에 담기지 않은 품목은 싣지 않는다(저장 함수가 defective_stock_item_not_in_claim으로 거절하던 품목이다).

-- 1. 회수 확인의 공통 본체. 공개 함수 3개(admin_record_order_claim_origin_collection 2개, admin_record_order_claim_collection_bundle)는
--    근거를 그대로 넘기므로 다시 정의하지 않는다.
CREATE OR REPLACE FUNCTION private.record_order_claim_collection_bundle(p_claim_id uuid, p_shipment_id uuid, p_bundle_id uuid, p_evidence text, p_received_on date)
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare actor uuid:=(select auth.uid());claim public.order_cancellation_requests;collection public.order_claim_collections;
 bundle public.order_claim_collection_bundles;order_key uuid;shipment_key uuid:=p_shipment_id;address_value text;bundle_count integer;
 order_day date;today date:=(clock_timestamp() at time zone 'Asia/Seoul')::date;received date;shipment_collected boolean:=false;
 stop_reply private.warehouse_stop_replies;
begin
 -- 회수 확인 근거는 선택이다(2026-11-27). 비우면 NULL이 아니라 빈 글('')로 남긴다 — 회수 완료 판정(private.contact_order_obligations,
 -- private.sync_single_collection_bundle_receipt, private.contact_blocker)이 근거 열이 NULL인지로 '확인됨'을 가른다.
 p_evidence:=coalesce(p_evidence,'');
 if p_evidence<>btrim(p_evidence) or char_length(p_evidence)>500 or translate(p_evidence,E'\n\r\t','') ~ '[[:cntrl:]]' then
   raise check_violation using message='invalid_collection_evidence'; end if;
 select order_id into order_key from public.order_cancellation_requests where id=p_claim_id;
 if not found then raise no_data_found using message='claim_not_found'; end if;
 select (created_at at time zone 'Asia/Seoul')::date into order_day from public.orders where id=order_key for update;
 perform id from public.order_shipments where order_id=order_key order by id for update;
 select * into claim from public.order_cancellation_requests where id=p_claim_id for update;
 if claim.collection_policy<>'origin' or not claim.collection_required then raise check_violation using message='claim_type_has_no_collection'; end if;
 if p_bundle_id is not null then
   select b.shipment_id into shipment_key from public.order_claim_collection_bundles b where b.id=p_bundle_id and b.claim_id=p_claim_id;
   if not found or (p_shipment_id is not null and shipment_key<>p_shipment_id) then raise no_data_found using message='claim_collection_not_found'; end if;
 end if;
 -- 잠금 순서: 주문 → 배송 건 → 클레임 → 배송 건 회수 행 → 묶음(다른 클레임 함수의 배송 건 회수 행 잠금과 같은 순서).
 select * into collection from public.order_claim_collections where claim_id=p_claim_id and shipment_id=shipment_key for update;
 if not found then raise no_data_found using message='claim_collection_not_found'; end if;
 if p_bundle_id is null then
   select count(*) into bundle_count from public.order_claim_collection_bundles where claim_id=p_claim_id and shipment_id=shipment_key;
   if bundle_count=0 then
     -- 묶음 없이 남은 배송 건 행(배포 경합으로 옛 본문 승인이 만든 행)은 잠근 배송 건 행으로 기본 묶음 하나를 만든다(백필과 같은 값).
     insert into public.order_claim_collection_bundles(claim_id,shipment_id,return_address_id,return_name_snapshot,return_address_snapshot,
      return_phone_snapshot,items_snapshot) values(p_claim_id,shipment_key,null,'',collection.return_address_snapshot,'',collection.items_snapshot)
     on conflict on constraint order_claim_collection_bundles_destination_key do nothing;
     bundle_count:=1;
   end if;
   if bundle_count>1 then raise check_violation using message='claim_collection_bundle_required'; end if;
   select * into bundle from public.order_claim_collection_bundles where claim_id=p_claim_id and shipment_id=shipment_key for update;
 else
   select * into bundle from public.order_claim_collection_bundles where id=p_bundle_id for update;
 end if;
 if bundle.id is null then raise no_data_found using message='claim_collection_not_found'; end if;
 if bundle.collected_at is not null then
   -- 같은 근거·같은 입고일의 재전송은 멱등하다. 입고일 없이 부르는 옛 경로는 근거만 맞춰 본다.
   if bundle.evidence=p_evidence and (p_received_on is null or bundle.received_on is not distinct from p_received_on) then
     return case when private.claim_collections_complete(p_claim_id) then 'collected' else 'collecting' end; end if;
   raise unique_violation using message='claim_collection_conflict';
 end if;
 if exists(select 1 from public.order_shipments s where s.id=shipment_key and s.status='ready' and s.exported_at is not null and s.shipped_at is null) then
   stop_reply:=private.warehouse_stop_current_reply(shipment_key);
   if stop_reply.id is null then raise check_violation using message='claim_collection_warehouse_reply_required';end if;
   if stop_reply.outcome='already_shipped' then raise check_violation using message='claim_collection_warehouse_already_shipped';end if;
   if stop_reply.used_at is null then
     perform private.consume_warehouse_stop_replies(array[stop_reply.id],'claim_collection',p_claim_id,actor);
   elsif stop_reply.used_kind<>'claim_collection' or stop_reply.used_ref<>p_claim_id then
     raise check_violation using message='claim_collection_warehouse_reply_required';
   end if;
 end if;
 received:=coalesce(p_received_on,today);
 if received>today or received<order_day then raise check_violation using message='invalid_collection_received_on'; end if;
 if claim.stage not in ('collecting','collected','processing','needs_review') then raise exception using message='claim_not_collectable'; end if;
 address_value:=bundle.return_address_snapshot;
 if btrim(address_value)='' then
   -- 승인 때 출고지 반품 주소가 비어 있던 출고지 기본 묶음(이 기능 전 클레임 포함)만 지금 출고지 주소로 채운다.
   -- 상품 반품지 묶음은 주소록이 주소를 요구하므로 비지 않는다.
   select return_address into address_value from public.fulfillment_origins where id=collection.origin_id for share;
   if coalesce(btrim(address_value),'')='' then raise check_violation using message='claim_return_address_required'; end if;
 end if;
 update public.order_claim_collection_bundles set return_address_snapshot=address_value,collected_at=clock_timestamp(),collected_by=actor,
  evidence=p_evidence,received_on=received where id=bundle.id;
 if not exists(select 1 from public.order_claim_collection_bundles where claim_id=p_claim_id and shipment_id=shipment_key and collected_at is null) then
   shipment_collected:=true;
   update public.order_claim_collections set
     return_address_snapshot=case when btrim(return_address_snapshot)<>'' then return_address_snapshot
       else (select string_agg(distinct b.return_address_snapshot,' / ') from public.order_claim_collection_bundles b where b.claim_id=p_claim_id and b.shipment_id=shipment_key) end,
     collected_at=clock_timestamp(),collected_by=actor,evidence=p_evidence,
     received_on=(select max(coalesce(b.received_on,(b.collected_at at time zone 'Asia/Seoul')::date)) from public.order_claim_collection_bundles b
       where b.claim_id=p_claim_id and b.shipment_id=shipment_key)
   where claim_id=p_claim_id and shipment_id=shipment_key and collected_at is null;
 end if;
 insert into public.audit_log(actor_id,action,target,diff) values(actor,'admin.order.claim_origin_collected','order:'||order_key::text,
  jsonb_build_object('claimId',p_claim_id,'shipmentId',shipment_key,'bundleId',bundle.id,'returnAddressId',bundle.return_address_id,
   'originId',collection.origin_id,'items',bundle.items_snapshot,'returnAddress',address_value,'evidence',p_evidence,
   'receivedOn',received,'shipmentCollected',shipment_collected,'collectionWaived',private.claim_collection_waived(p_claim_id,shipment_key)));
 -- 회수 완료는 회수가 끝날 때 한 번 적고 알린다(private.complete_order_claim_collection, ADR-0041 회수 생략 규칙 포함).
 perform private.complete_order_claim_collection(p_claim_id);
 return case when private.claim_collections_complete(p_claim_id) then 'collected' else 'collecting' end;
end $function$;

-- 2. 교환품 배송완료 확인(배송 건별).
CREATE OR REPLACE FUNCTION public.admin_record_order_claim_shipment_reshipment_delivery(p_claim_id uuid, p_shipment_id uuid, p_evidence text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor uuid:=(select auth.uid());order_key uuid;claim public.order_cancellation_requests;recorded public.order_claim_reshipments;observed_at timestamptz;
begin
 perform private.require_operator_capability('sales.manage',false);
 if actor is null or not public.has_operator_capability('sales.manage',false) then raise insufficient_privilege using message='staff required';end if;
 -- 배송완료 확인 근거는 선택이다(2026-11-27). 비우면 NULL이 아니라 빈 글('')로 남긴다 — 옛 단일 열(reship_delivery_evidence)이 NULL이면
 -- private.claim_reshipment_delivery_pending이 '배송완료 대기'로 봐 주문이 배송완료로 넘어가지 않는다.
 p_evidence:=coalesce(p_evidence,'');
 if p_evidence<>btrim(p_evidence) or char_length(p_evidence)>500
  or translate(p_evidence,E'\n\r\t','') ~ '[[:cntrl:]]' then raise check_violation using message='invalid_reshipment_delivery_evidence';end if;
 select order_id into order_key from public.order_cancellation_requests where id=p_claim_id;
 if not found then raise no_data_found using message='claim_not_found';end if;
 -- Same parent-first ordering as intake and reshipment.
 perform id from public.orders where id=order_key for update;
 select * into claim from public.order_cancellation_requests where id=p_claim_id for update;
 select * into recorded from public.order_claim_reshipments where claim_id=p_claim_id and shipment_id is not distinct from p_shipment_id for update;
 observed_at:=clock_timestamp();
 if recorded.id is null or claim.claim_type<>'exchange' or recorded.reshipped_at>observed_at then
  raise check_violation using message='claim_reshipment_not_dispatched';end if;
 if recorded.delivered_at is not null then
  if recorded.delivered_by=actor and recorded.delivery_evidence=p_evidence then return 'delivered';end if;
  raise unique_violation using message='reshipment_delivery_conflict';
 end if;
 update public.order_claim_reshipments set delivered_at=observed_at,delivered_by=actor,delivery_evidence=p_evidence where id=recorded.id;
 -- 대상 배송 건이 하나인 교환은 옛 단일 열에도 같은 확인을 적는다(지난 판정·화면 호환).
 if claim.stage='completed' and claim.reship_tracking_number is not null and claim.reship_delivered_at is null
  and (select count(*) from public.order_claim_reshipments where claim_id=p_claim_id)=1 then
  update public.order_cancellation_requests set reship_delivered_at=observed_at,reship_delivered_by=actor,reship_delivery_evidence=p_evidence where id=p_claim_id;
 end if;
 insert into public.audit_log(actor_id,action,target,diff) values(actor,'admin.order.claim_reshipment_delivered','order:'||order_key::text,
  jsonb_build_object('claimId',p_claim_id,'reshipmentId',recorded.id,'shipmentId',recorded.shipment_id,'originName',recorded.origin_name_snapshot,
   'reshippedAt',recorded.reshipped_at,'reshipDeliveredAt',observed_at,'evidence',p_evidence));
 select * into claim from public.order_cancellation_requests where id=p_claim_id;
 if claim.stage='completed' and exists(select 1 from public.orders where id=order_key and status='shipping' and delivered_at is null)
  and private.claim_collections_complete(p_claim_id)
  and not exists(select 1 from public.order_cancellation_requests c where c.order_id=order_key and private.claim_reshipment_delivery_pending(c)) then
  update public.orders set status='delivered',delivered_at=observed_at where id=order_key and status='shipping' and delivered_at is null;
 end if;
 return 'delivered';
end $function$;

-- 3. 교환품 배송완료 확인(요청 단위 — 배송 건 기록이 없는 옛 교환, 기록이 하나면 2번으로 넘긴다).
CREATE OR REPLACE FUNCTION public.admin_record_order_claim_reshipment_delivery(p_claim_id uuid, p_evidence text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  actor uuid:=(select auth.uid());
  order_key uuid;
  claim public.order_cancellation_requests;
  observed_at timestamptz;
  recorded integer;
  single_shipment uuid;
begin
  perform private.require_operator_capability('sales.manage',false);

  if actor is null or not public.has_operator_capability('sales.manage',false) then
    raise insufficient_privilege using message='staff required';
  end if;
  -- 배송완료 확인 근거는 선택이다(2026-11-27). 비우면 NULL이 아니라 빈 글('')로 남긴다 — reship_delivery_evidence가 NULL이면
  -- private.claim_reshipment_delivery_pending이 '배송완료 대기'로 봐 주문이 배송완료로 넘어가지 않는다.
  p_evidence:=coalesce(p_evidence,'');
  if p_evidence<>btrim(p_evidence)
    or char_length(p_evidence)>500
    or translate(p_evidence,E'\n\r\t','') ~ '[[:cntrl:]]' then
    raise check_violation using message='invalid_reshipment_delivery_evidence';
  end if;
  select order_id into order_key from public.order_cancellation_requests where id=p_claim_id;
  if not found then raise no_data_found using message='claim_not_found'; end if;
  -- Same parent-first ordering as intake and reshipment: concurrent confirmation
  -- cannot reopen intake against a different replacement transaction.
  perform id from public.orders where id=order_key for update;
  select * into claim from public.order_cancellation_requests where id=p_claim_id for update;
  if not found then raise no_data_found using message='claim_not_found'; end if;
  select count(*) into recorded from public.order_claim_reshipments where claim_id=p_claim_id;
  if recorded>0 then
    if recorded>1 or (select count(*) from private.claim_reshipment_targets(p_claim_id))<>1 then
      raise check_violation using message='reshipment_shipment_required';
    end if;
    select shipment_id into single_shipment from public.order_claim_reshipments where claim_id=p_claim_id;
    return public.admin_record_order_claim_shipment_reshipment_delivery(p_claim_id,single_shipment,p_evidence);
  end if;
  observed_at:=clock_timestamp();
  if claim.claim_type<>'exchange' or claim.stage<>'completed' or claim.reshipped_at is null
    or claim.reship_carrier is null or btrim(claim.reship_carrier)=''
    or claim.reship_tracking_number is null or btrim(claim.reship_tracking_number)=''
    or claim.reshipped_at>observed_at then
    raise check_violation using message='claim_reshipment_not_dispatched';
  end if;
  if claim.reship_delivered_at is not null then
    if claim.reship_delivered_by=actor and claim.reship_delivery_evidence=p_evidence then return 'delivered'; end if;
    raise unique_violation using message='reshipment_delivery_conflict';
  end if;
  update public.order_cancellation_requests
    set reship_delivered_at=observed_at,reship_delivered_by=actor,reship_delivery_evidence=p_evidence
    where id=p_claim_id;
  insert into public.audit_log(actor_id,action,target,diff)
    values(actor,'admin.order.claim_reshipment_delivered','order:'||order_key::text,
      jsonb_build_object('claimId',p_claim_id,'reshippedAt',claim.reshipped_at,
        'reshipDeliveredAt',observed_at,'evidence',p_evidence));
  if exists(select 1 from public.orders where id=order_key and status='shipping' and delivered_at is null)
    and private.claim_collections_complete(p_claim_id) and not exists(select 1 from public.order_cancellation_requests c where c.order_id=order_key
      and private.claim_reshipment_delivery_pending(c)) then
    update public.orders set status='delivered',delivered_at=observed_at where id=order_key and status='shipping' and delivered_at is null;
  end if;
  return 'delivered';
end $function$;

-- 4. 운영 확인액.
CREATE OR REPLACE FUNCTION public.admin_record_order_claim_operational_fee(p_claim_id uuid, p_fee_kind text, p_amount bigint, p_note text, p_evidence text, p_expected_updated_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  actor uuid := (select auth.uid());
  previous public.order_cancellation_requests;
  saved public.order_cancellation_requests;
  normalized_note text := nullif(btrim(coalesce(p_note, '')), '');
  normalized_evidence text := nullif(btrim(coalesce(p_evidence, '')), '');
  normalized_kind text := nullif(btrim(coalesce(p_fee_kind, '')), '');
begin
  perform private.require_operator_capability('sales.manage',false);

  if actor is null or not public.has_operator_capability('sales.manage',false) then raise insufficient_privilege using message = 'staff_required'; end if;
  if p_amount is not null and (p_amount < 0 or p_amount > 1000000) then
    raise invalid_parameter_value using message = 'invalid_claim_operational_fee';
  end if;
  if p_amount is null then
    if normalized_kind is not null or normalized_note is not null or normalized_evidence is not null then
      raise invalid_parameter_value using message = 'invalid_claim_operational_fee';
    end if;
  -- 비용 메모·확인 근거는 선택이다(2026-11-27). 금액을 적으면 비용 유형만 있으면 된다.
  elsif normalized_kind is null or normalized_kind not in ('return_shipping','exchange_shipping','other')
    or char_length(normalized_note) > 500
    or char_length(normalized_evidence) > 1000
    or private.has_disallowed_shipping_notice_control(normalized_note)
    or private.has_disallowed_shipping_notice_control(normalized_evidence) then
    raise invalid_parameter_value using message = 'invalid_claim_operational_fee';
  end if;
  select * into previous from public.order_cancellation_requests where id = p_claim_id for update;
  if not found then raise no_data_found using message = 'claim_not_found'; end if;
  if p_expected_updated_at is null or previous.updated_at is distinct from p_expected_updated_at then
    raise exception using errcode = 'PT409', message = 'claim_operational_fee_conflict';
  end if;
  update public.order_cancellation_requests set
    operational_fee_kind = normalized_kind,
    operational_fee_amount = p_amount,
    -- 금액이 있으면 비운 메모·근거는 빈 글('')로 남긴다(금액이 있으면 두 열이 NULL일 수 없다 — order_claim_operational_fee_complete_check).
    operational_fee_note = case when p_amount is null then null else coalesce(normalized_note, '') end,
    operational_fee_evidence = case when p_amount is null then null else coalesce(normalized_evidence, '') end,
    operational_fee_confirmed_by = case when p_amount is null then null else actor end,
    operational_fee_confirmed_at = case when p_amount is null then null else clock_timestamp() end
    where id = p_claim_id returning * into saved;
  insert into public.audit_log(actor_id, action, target, diff)
    values (actor, 'admin.order.claim_operational_fee_recorded', 'order:' || saved.order_id::text,
      jsonb_build_object('claimId', saved.id, 'before', jsonb_build_object(
        'kind', previous.operational_fee_kind, 'amount', previous.operational_fee_amount,
        'note', previous.operational_fee_note, 'evidence', previous.operational_fee_evidence
      ), 'after', jsonb_build_object(
        'kind', saved.operational_fee_kind, 'amount', saved.operational_fee_amount,
        'note', saved.operational_fee_note, 'evidence', saved.operational_fee_evidence
      )));
  return jsonb_build_object('claimId', saved.id, 'kind', saved.operational_fee_kind,
    'amount', saved.operational_fee_amount, 'note', saved.operational_fee_note,
    'evidence', saved.operational_fee_evidence, 'confirmedBy', saved.operational_fee_confirmed_by,
    'confirmedAt', saved.operational_fee_confirmed_at, 'updatedAt', saved.updated_at);
end;
$function$;

-- 5. 사유 정정 문맥(읽기) — returnFee.skipReason을 더한다.
CREATE OR REPLACE FUNCTION public.admin_order_claim_reason_context(p_claim_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor uuid:=auth.uid();claim public.order_cancellation_requests;purchase public.orders;blocker text;original private.order_claim_reason_operations;
 settings private.return_fee_deduction_settings;
begin
 if actor is null or not private.has_operator_capability(actor,'sales.manage',false) then raise insufficient_privilege using message='operator_capability_required';end if;
 select * into claim from public.order_cancellation_requests where id=p_claim_id;
 if not found then raise no_data_found using message='claim_not_found';end if;
 select * into purchase from public.orders where id=claim.order_id;
 select * into original from private.order_claim_reason_operations where claim_id=claim.id and changed order by created_at,id limit 1;
 select * into settings from private.return_fee_deduction_settings where singleton;
 blocker:=private.order_claim_reason_blocker(claim);
 return jsonb_build_object('actorId',actor,'claimId',claim.id,'orderId',claim.order_id,'claimType',claim.claim_type,
  'stage',claim.stage,'revision',claim.claim_revision,'reasonType',claim.reason_type,'reason',claim.reason,
  'originalReasonType',coalesce(original.from_reason_type,claim.reason_type),'originalReason',coalesce(original.from_reason,claim.reason),
  'requestedAt',claim.requested_at,'deliveredAt',purchase.delivered_at,'allowed',blocker is null,'blocker',blocker,
  'canUseChangeOfMind',not public.order_withdrawal_deadline_passed(purchase.delivered_at,'change_of_mind',claim.requested_at),
  'canUseDefect',not public.order_withdrawal_deadline_passed(purchase.delivered_at,'defect',claim.requested_at),
  'fee',case when claim.operational_fee_amount is null then null else jsonb_build_object('kind',claim.operational_fee_kind,
    'amount',claim.operational_fee_amount,'note',claim.operational_fee_note,'confirmedAt',claim.operational_fee_confirmed_at) end,
  'returnFee',case when claim.claim_type='return' then jsonb_build_object(
    'enabled',coalesce(settings.enabled,false),'oneWayAmount',settings.one_way_amount,
    'partialReturn',private.claim_is_partial_return(claim.id),
    'deductionAmount',case when blocker is null then private.claim_reason_return_fee_deduction(claim.id) end,
    -- 단순 변심인데 반품배송비를 빼지 않는 이유(주문 전체 반품만). 차감 계획(private.return_fee_deduction_plan)이 계획을 세우지 않는
    -- 두 경우(차감 설정을 켜기 전 접수, 배송 분실)는 같은 순서로 여기서 가르고, 나머지는 계획의 reason을 그대로 싣는다.
    'skipReason',case when blocker is null and claim.reason_type='change_of_mind' and coalesce(settings.enabled,false)
      and not private.claim_is_partial_return(claim.id) then
      case when settings.enabled_at is null or claim.requested_at<settings.enabled_at then 'requested_before_enabled'
        when private.claim_has_effective_carrier_loss(claim.id) then 'carrier_loss'
        else private.return_fee_deduction_plan(claim.id)->>'reason' end end,
    'feeInvoiceOpen',exists(select 1 from private.claim_fee_invoices i where i.claim_id=claim.id and i.state in('unpaid','reported','paid'))) end,
  'history',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'claimId',claim_id,'actorId',actor_id,
   'fromReasonType',from_reason_type,'fromReason',from_reason,'toReasonType',to_reason_type,'toReason',to_reason,
   'requestedAt',requested_at,'createdAt',created_at,'agreement',agreement) order by created_at,id),'[]'::jsonb)
   from private.order_claim_reason_operations where claim_id=claim.id and changed));
end $function$;

-- 6. 품목별 재고 처리 목록(읽기) — 부분 반품의 수량과 품목.
CREATE OR REPLACE FUNCTION public.admin_claim_defective_items(p_claim_ids uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if not public.has_operator_capability('sales.read', false) then raise insufficient_privilege using message = 'operator_capability_required'; end if;
  if p_claim_ids is null or cardinality(p_claim_ids) > 200 then raise invalid_parameter_value using message = 'invalid_defective_stock_claims'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'claimId', c.id,
      'frozen', (exists(select 1 from public.orders o where o.id = c.order_id and o.status = 'canceled')
        or exists(select 1 from private.bank_transfer_claim_refunds b where b.claim_id = c.id or b.order_id = c.order_id)),
      'pending', (select count(*) from private.claim_defective_stock d where d.claim_id = c.id and d.state = 'planned'),
      'items', (select coalesce(jsonb_agg(jsonb_build_object(
          'orderItemId', oi.id, 'name', oi.good_name_snapshot, 'variantName', oi.variant_name_snapshot,
          -- 수량은 저장(admin_plan_claim_defective_stock)과 같은 식이다: 부분 반품은 요청한 수량, 주문 전체 반품은 남은 주문 수량.
          'qty', coalesce((select ci.qty from public.order_claim_items ci where ci.claim_id = c.id and ci.order_item_id = oi.id), private.order_item_active_qty(oi.id)),
          'defective', d.id is not null, 'state', d.state) order by oi.good_id, oi.id), '[]'::jsonb)
        from public.order_items oi left join private.claim_defective_stock d on d.order_item_id = oi.id and d.claim_id = c.id
        -- 부분 취소로 남은 수량이 없는 품목과 부분 반품 요청에 담기지 않은 품목은 고를 수 없어 싣지 않는다(이미 선택된 품목은 늘 싣는다).
        where oi.order_id = c.order_id and (d.id is not null
          or (private.defective_stock_item_eligible(oi.id) and coalesce(private.order_item_active_qty(oi.id), 0) > 0
            and private.claim_line_selected(c.id, oi.id))))
    ) order by c.id)
    from public.order_cancellation_requests c where c.id = any(p_claim_ids) and c.claim_type = 'return'), '[]'::jsonb);
end $function$;

-- CHECK 6개: 글자 수 하한만 0으로(나머지 식은 지금 제약 그대로). 표마다 한 문장으로 바꿔 한 번만 검사한다.
-- 순서는 부모 먼저다: 요청(order_cancellation_requests) → 배송 건 회수 행(order_claim_collections) → 회수 묶음(order_claim_collection_bundles)
-- → 재출고 기록(order_claim_reshipments). 클레임을 처리하는 함수들이 줄을 잠그는 순서(주문 → 배송 건 → 요청 → 회수 행 → 묶음,
-- 주문 → 요청 → 재출고 기록)와 같은 방향이다. 요청 표를 먼저 잡으므로, 요청부터 읽는 처리(대부분)는 이 migration을 기다리거나
-- 이 migration이 그 처리를 기다릴 뿐 서로 물고 멈추지 않는다. 묶음부터 바꾸는 순서는 요청을 읽고 회수 행을 읽으려는 처리를
-- 교착으로 실패시킬 수 있다(2026-11-30 리뷰에서 두 세션으로 재현). 재출고 기록이나 묶음을 요청보다 먼저 읽는 몇몇 조회는
-- 요청부터 읽는 처리와 방향이 반대라 순서만으로는 겹침을 없앨 수 없다 — 그쪽은 표 검사가 도는 몇 ms의 창만 남는다.
alter table public.order_cancellation_requests
  drop constraint order_claim_reshipment_delivery_evidence,
  add constraint order_claim_reshipment_delivery_evidence check (
    (reship_delivered_at is null and reship_delivered_by is null and reship_delivery_evidence is null)
    or (reship_delivered_at is not null and reship_delivered_by is not null and reship_delivery_evidence is not null
      and reship_delivery_evidence = btrim(reship_delivery_evidence)
      and char_length(reship_delivery_evidence) between 0 and 500
      and translate(reship_delivery_evidence, E'\n\r\t', '') !~ '[[:cntrl:]]'
      and claim_type = 'exchange' and stage = 'completed' and reshipped_at is not null
      and reship_carrier is not null and reship_tracking_number is not null and reship_delivered_at >= reshipped_at)),
  drop constraint order_claim_operational_fee_note_check,
  add constraint order_claim_operational_fee_note_check check (
    operational_fee_note is null or (char_length(operational_fee_note) between 0 and 500
      and not private.has_disallowed_shipping_notice_control(operational_fee_note))),
  drop constraint order_claim_operational_fee_evidence_check,
  add constraint order_claim_operational_fee_evidence_check check (
    operational_fee_evidence is null or (char_length(operational_fee_evidence) between 0 and 1000
      and not private.has_disallowed_shipping_notice_control(operational_fee_evidence)));

alter table public.order_claim_collections
  drop constraint order_claim_collections_evidence_check,
  add constraint order_claim_collections_evidence_check check (
    evidence is null or (evidence = btrim(evidence) and char_length(evidence) between 0 and 500
      and translate(evidence, E'\n\r\t', '') !~ '[[:cntrl:]]'));

alter table public.order_claim_collection_bundles
  drop constraint order_claim_collection_bundles_evidence_check,
  add constraint order_claim_collection_bundles_evidence_check check (
    evidence is null or (evidence = btrim(evidence) and char_length(evidence) between 0 and 500
      and translate(evidence, E'\n\r\t', '') !~ '[[:cntrl:]]'));

alter table public.order_claim_reshipments
  drop constraint order_claim_reshipments_delivery_check,
  add constraint order_claim_reshipments_delivery_check check (
    (delivered_at is null and delivered_by is null and delivery_evidence is null)
    or (delivered_at is not null and delivered_by is not null and delivered_at >= reshipped_at
      and delivery_evidence = btrim(delivery_evidence) and char_length(delivery_evidence) between 0 and 500
      and translate(delivery_evidence, E'\n\r\t', '') !~ '[[:cntrl:]]'));

-- 같은 시그니처를 다시 정의해 실행 권한은 그대로지만, 봉인을 한 번 더 적어 둔다.
-- 회수 확인 본체는 공개 함수만 부른다(실행 권한 없음). 나머지 5개는 authenticated만 실행한다.
revoke all on function private.record_order_claim_collection_bundle(uuid,uuid,uuid,text,date) from public, anon, authenticated, service_role;
revoke all on function public.admin_record_order_claim_shipment_reshipment_delivery(uuid,uuid,text) from public, anon, authenticated, service_role;
revoke all on function public.admin_record_order_claim_reshipment_delivery(uuid,text) from public, anon, authenticated, service_role;
revoke all on function public.admin_record_order_claim_operational_fee(uuid,text,bigint,text,text,timestamptz) from public, anon, authenticated, service_role;
revoke all on function public.admin_order_claim_reason_context(uuid) from public, anon, authenticated, service_role;
revoke all on function public.admin_claim_defective_items(uuid[]) from public, anon, authenticated, service_role;
grant execute on function public.admin_record_order_claim_shipment_reshipment_delivery(uuid,uuid,text) to authenticated;
grant execute on function public.admin_record_order_claim_reshipment_delivery(uuid,text) to authenticated;
grant execute on function public.admin_record_order_claim_operational_fee(uuid,text,bigint,text,text,timestamptz) to authenticated;
grant execute on function public.admin_order_claim_reason_context(uuid) to authenticated;
grant execute on function public.admin_claim_defective_items(uuid[]) to authenticated;

-- 다시 정의한 함수의 본문 지문을 운영자 계약에 재등록한다(권한·구분은 전과 같다).
-- private.record_order_claim_collection_bundle은 운영자 계약에 없다(공개 함수 admin_record_order_claim_collection_bundle만 등록돼 있고 그 본문은 그대로다).
select private.register_operator_rpc_contract('public.admin_record_order_claim_shipment_reshipment_delivery(uuid,uuid,text)'::regprocedure,'sales.manage','write',false);
select private.register_operator_rpc_contract('public.admin_record_order_claim_reshipment_delivery(uuid,text)'::regprocedure,'sales.manage','write',false);
select private.register_operator_rpc_contract('public.admin_record_order_claim_operational_fee(uuid,text,bigint,text,text,timestamptz)'::regprocedure,'sales.manage','write',false);
select private.register_operator_rpc_contract('public.admin_order_claim_reason_context(uuid)'::regprocedure,'sales.manage','read',false);
select private.register_operator_rpc_contract('public.admin_claim_defective_items(uuid[])'::regprocedure,'sales.read','read',false);
