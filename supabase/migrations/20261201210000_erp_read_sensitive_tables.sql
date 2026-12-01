-- ERP 데이터 읽기(20261109120000)가 내주는 범위를 줄인다 — 오픈 전 점검 T4-F02 · V2-N02 · T6-F11(ERP 반출).
--
-- 지금까지: public·private 의 모든 표 + auth.users 에서 이름으로 고른 표 16개와 비밀 칸만 빼는 "차단 목록"이었다.
-- 그래서 회원 이메일, 전화번호 인증, 환불 계좌 원문, 성인 인증·해외 신분증 신청, 탈퇴 회원 분리 보관 사본, 문의 본문과
-- 내부 메모, 감사 기록, 운영 알림 수신 주소까지 423개 표가 나갔고, 새로 만드는 표는 기본으로 열렸다.
--
-- 이제: "허용 목록". 아래에 이름을 적은 표만 내준다(판매·재고·출고·정산에 쓰는 표와 그 정책 설정). 적지 않은 표와
-- 앞으로 새로 만드는 표는 public·private·auth 어디에 있든 나가지 않는다. 기존 차단 목록과 비밀 칸 규칙은 그대로 겹쳐 둔다.
-- 허용한 표 안에서도 전화번호·이메일·생년월일·계좌·예금주·신분증 키 조각·운영자 메모·근거 글 칸은 이름으로 막고,
-- 표마다 따로 막을 칸(회원 닉네임·권한, 고객이 쓴 취소 사유, 원본 정산 응답 등)은 아래 목록으로 막는다.
-- 주문의 배송지(orders.address)와 주문 제작 입력 문구(order_items.custom_inputs_snapshot)는 그대로 나간다.
--
-- 함수는 배포된 정의에서 한 군데만 바꾼다(앵커가 정확히 한 번 나오지 않으면 실패). 소유자·SECURITY DEFINER·
-- search_path·실행 권한은 create or replace 가 그대로 둔다. 접근 기록(erp_read_access_log·rollup)은 건드리지 않는다.
-- 처리 시간: 허용 목록을 pg_class 의 oid 조건으로 걸어, 기본 키 검사(표마다 erp_read_columns 호출)가 허용한 표에만 돈다.

-- 1) 표: 스키마 조건(public·private 전부 + auth.users)을 허용 목록으로 바꾼다.
--    표를 더 내줄 때는 새 migration 에서 같은 방식으로 목록 마지막 이름('public.verticals') 뒤에 덧붙인다.
do $patch$
declare
  definition text := pg_catalog.pg_get_functiondef('private.erp_read_tables()'::regprocedure);
  anchor constant text := $a$and (n.nspname in ('public', 'private') or (n.nspname = 'auth' and c.relname = 'users'))$a$;
  replacement constant text := $r$and c.oid = any (array(
      select pg_catalog.to_regclass(e.name)::oid
      from unnest(array[
        'private.bank_transfer_claim_refunds', 'private.canceled_shipment_dispatch_stock',
        'private.canceled_shipment_dispatches', 'private.claim_collection_plans',
        'private.claim_defective_stock', 'private.claim_fee_invoices', 'private.claim_fee_policy',
        'private.claim_refund_deductions', 'private.claim_return_pickups',
        'private.coupon_combination_policy', 'private.customer_reward_policy',
        'private.discount_promotion_goods', 'private.discount_promotions',
        'private.fulfillment_delivery_policies', 'private.goods_additional_links',
        'private.goods_additional_sets', 'private.goods_aggregation_members',
        'private.goods_aggregation_roots', 'private.goods_delivery_versions',
        'private.goods_fulfillment_settings', 'private.goods_group_external_identity_moves',
        'private.goods_group_members', 'private.goods_groups', 'private.goods_preorder_policies',
        'private.goods_preorder_reservations', 'private.goods_preorder_schedule_changes',
        'private.goods_production_settings', 'private.goods_stock_successors',
        'private.goods_subscription_policies', 'private.goods_transaction_configs',
        'private.goods_variant_external_identity', 'private.goods_variant_price_periods',
        'private.goods_variant_purchase_cost_changes', 'private.goods_variant_purchase_costs',
        'private.goods_volume_discount_versions', 'private.group_claim_reshipment_allocations',
        'private.group_stock_restorations', 'private.order_fulfillment_holds',
        'private.order_item_external_identity_snapshots', 'private.order_item_random_allocations',
        'private.order_paid_marks', 'private.order_partial_cancellation_items',
        'private.order_partial_cancellation_shipments', 'private.order_partial_cancellations',
        'private.order_partial_return_shipments', 'private.order_price_allocations',
        'private.order_production_jobs', 'private.order_purchase_confirmations',
        'private.order_shipment_promise_changes', 'private.order_shipment_tracking_changes',
        'private.order_v1_price_allocation_heads', 'private.order_v1_price_allocations',
        'private.order_v1_shipment_allocations', 'private.payment_provider_evidence',
        'private.pg_settlement_accounts', 'private.pg_settlement_imports', 'private.pg_settlement_records',
        'private.purchase_confirmation_policy', 'private.return_fee_deduction_settings',
        'private.shipment_pack_members', 'private.shipment_packs', 'private.shipment_status_reverts',
        'private.shipping_charge_components', 'private.shipping_charge_group_assignments',
        'private.shipping_charge_group_versions', 'private.shipping_charge_groups',
        'private.shipping_collect_contract_versions', 'private.shipping_collect_contracts',
        'private.shipping_collect_obligations', 'private.shipping_region_policies',
        'private.stock_reconcile_snapshot_items', 'private.stock_reconcile_snapshots',
        'private.store_credit_allocations', 'private.store_credit_lots', 'private.store_credit_policy',
        'private.warehouse_stop_replies',
        'public.bank_transfer_confirmations', 'public.campaigns', 'public.catalog_categories',
        'public.catalog_category_attribute_schemas', 'public.catalog_category_erp_mappings',
        'public.category_activation_control', 'public.check_ins', 'public.coupon_redemptions',
        'public.coupons', 'public.erp_category_mappings', 'public.erp_items', 'public.events',
        'public.fulfillment_origins', 'public.goods', 'public.goods_additional_categories',
        'public.goods_attribute_values', 'public.goods_variants', 'public.ips', 'public.loyalty_settings',
        'public.order_cancellation_requests', 'public.order_claim_collection_bundles',
        'public.order_claim_collection_waivers', 'public.order_claim_collections',
        'public.order_claim_items', 'public.order_claim_reshipment_items',
        'public.order_claim_reshipments', 'public.order_dispatch_delays', 'public.order_items',
        'public.order_shipment_extra_trackings', 'public.order_shipment_items', 'public.order_shipments',
        'public.orders', 'public.payment_attempts', 'public.payments', 'public.profiles', 'public.refunds',
        'public.return_addresses', 'public.shipping_carriers', 'public.shipping_settings_templates',
        'public.store_credit_ledger', 'public.ticket_cancellation_requests',
        'public.ticket_order_reservations', 'public.ticket_orders', 'public.ticket_types',
        'public.tickets', 'public.verticals'
      ]) as e(name)))$r$;
begin
  if (length(definition) - length(replace(definition, anchor, ''))) / length(anchor) <> 1 then
    raise exception 'erp_read_tables schema anchor must appear once';
  end if;
  execute replace(definition, anchor, replacement);
end $patch$;

-- 2) 칸: 비밀 칸 규칙 뒤에 개인정보·메모 칸 이름 규칙과 표별 숨김 칸을 덧붙인다.
do $patch$
declare
  definition text := pg_catalog.pg_get_functiondef('private.erp_read_columns(regclass)'::regprocedure);
  anchor constant text := $a$|| 'billing_key|api_key|private_key)$|^raw$'))$a$;
  replacement constant text := $r$|| 'billing_key|api_key|private_key)$|^raw$'))
    and a.attname !~ ('(^|_)(phone|phone_e164|phone_snapshot|email|birth_date|account_number|account_holder|'
      || 'holder_name|depositor_name|key_share|raw_user_meta_data|review_session|note|memo|evidence)$')
    and a.attname::text <> all (coalesce((
      select h.hidden
      from (values
        ('public.profiles', array['nickname', 'avatar_path', 'role', 'consents', 'suspended_at', 'suspension_reason']),
        ('public.order_cancellation_requests', array['reason']),
        ('public.refunds', array['reason']),
        ('public.ticket_cancellation_requests', array['reason']),
        ('private.order_item_random_allocations', array['pool_before', 'draws', 'rng']),
        ('private.payment_provider_evidence', array['masked_payment_method']),
        ('private.pg_settlement_records', array['record'])
      ) as h(tbl, hidden)
      where pg_catalog.to_regclass(h.tbl) = p_rel), array[]::text[]))$r$;
begin
  if (length(definition) - length(replace(definition, anchor, ''))) / length(anchor) <> 1 then
    raise exception 'erp_read_columns secret-pattern anchor must appear once';
  end if;
  execute replace(definition, anchor, replacement);
end $patch$;

-- 3) 허용 목록의 이름이 모두 실제 표이고 그대로 목록에 나오는지 확인한다(오타·기본 키 칸 숨김으로 조용히 빠지는 일 방지).
--    이름을 적었는데 목록에 안 나오면 배포를 멈춘다. 운영 DB 에 없는 표가 있으면 여기서 실패하고 아무것도 바뀌지 않는다.
do $check$
declare
  definition text := pg_catalog.pg_get_functiondef('private.erp_read_tables()'::regprocedure);
  listed integer;
  allowed integer;
begin
  select count(*) into listed from private.erp_read_tables();
  select count(*) into allowed
  from regexp_matches(definition, $p$'(?:public|private|auth)\.[a-z_][a-z0-9_]*'$p$, 'g');
  if allowed = 0 or listed <> allowed then
    raise exception 'erp_read allowlist mismatch: % names, % listed tables', allowed, listed;
  end if;
  if exists (select 1 from private.erp_read_tables() as t where t.name like 'auth.%') then
    raise exception 'erp_read must not list auth tables';
  end if;
end $check$;

select private.register_operator_internal_contract('private.erp_read_tables()'::regprocedure);
select private.register_operator_internal_contract('private.erp_read_columns(regclass)'::regprocedure);
