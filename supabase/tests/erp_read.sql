\set ON_ERROR_STOP on
-- ERP 데이터 읽기: service_role 만 · 허용 목록의 표만 · 비밀·개인정보 표와 칸 차단 · 칸 고르기 · 값 거르기 · 키셋 이어 읽기.
-- 모든 픽스처는 되돌린다.
begin;
create function pg_temp.er_id(kind text,n integer) returns uuid language sql immutable as $$
 with source as(select md5('erp-read:'||kind||':'||n) value)
 select (substr(value,1,8)||'-'||substr(value,9,4)||'-4'||substr(value,14,3)||'-8'||substr(value,18,3)||'-'||substr(value,21,12))::uuid from source;
$$;
create function pg_temp.er_assert(condition boolean,label text) returns void language plpgsql as $$begin
 if condition is distinct from true then raise exception 'ERP read assertion: %',label;end if;
end $$;
create function pg_temp.er_raises(statement text,label text) returns void language plpgsql as $$begin
 execute statement;
 raise exception 'ERP read assertion: % (no error)',label;
exception when invalid_parameter_value then null;
end $$;

-- 허용 목록 전체(migration 20261201210000). 표를 더 내주거나 빼면 이 목록도 같이 고친다 — 고치지 않으면 아래 단언에서 멈춘다.
-- 여기에 없는 표는 새로 만들어도 나가지 않으므로, 표를 추가하는 다른 작업은 이 파일을 고칠 필요가 없다.
create function pg_temp.er_allowed() returns text[] language sql immutable as $$ select array[
  'private.bank_transfer_claim_refunds','private.canceled_shipment_dispatch_stock','private.canceled_shipment_dispatches',
  'private.claim_collection_plans','private.claim_defective_stock','private.claim_fee_invoices','private.claim_fee_policy',
  'private.claim_refund_deductions','private.claim_return_pickups','private.coupon_combination_policy','private.customer_reward_policy',
  'private.discount_promotion_goods','private.discount_promotions','private.fulfillment_delivery_policies','private.goods_additional_links',
  'private.goods_additional_sets','private.goods_aggregation_members','private.goods_aggregation_roots','private.goods_delivery_versions',
  'private.goods_fulfillment_settings','private.goods_group_external_identity_moves','private.goods_group_members','private.goods_groups',
  'private.goods_preorder_policies','private.goods_preorder_reservations','private.goods_preorder_schedule_changes','private.goods_production_settings',
  'private.goods_stock_successors','private.goods_subscription_policies','private.goods_transaction_configs','private.goods_variant_external_identity',
  'private.goods_variant_price_periods','private.goods_variant_purchase_cost_changes','private.goods_variant_purchase_costs',
  'private.goods_volume_discount_versions','private.group_claim_reshipment_allocations','private.group_stock_restorations',
  'private.order_fulfillment_holds','private.order_item_external_identity_snapshots','private.order_item_random_allocations','private.order_paid_marks',
  'private.order_partial_cancellation_items','private.order_partial_cancellation_shipments','private.order_partial_cancellations',
  'private.order_partial_return_shipments','private.order_price_allocations','private.order_production_jobs','private.order_purchase_confirmations',
  'private.order_shipment_promise_changes','private.order_shipment_tracking_changes','private.order_v1_price_allocation_heads',
  'private.order_v1_price_allocations','private.order_v1_shipment_allocations','private.payment_provider_evidence','private.pg_settlement_accounts',
  'private.pg_settlement_imports','private.pg_settlement_records','private.purchase_confirmation_policy','private.return_fee_deduction_settings',
  'private.shipment_pack_members','private.shipment_packs','private.shipment_status_reverts','private.shipping_charge_components',
  'private.shipping_charge_group_assignments','private.shipping_charge_group_versions','private.shipping_charge_groups',
  'private.shipping_collect_contract_versions','private.shipping_collect_contracts','private.shipping_collect_obligations',
  'private.shipping_region_policies','private.stock_reconcile_snapshot_items','private.stock_reconcile_snapshots','private.store_credit_allocations',
  'private.store_credit_lots','private.store_credit_policy','private.warehouse_stop_replies','public.bank_transfer_confirmations','public.campaigns',
  'public.catalog_categories','public.catalog_category_attribute_schemas','public.catalog_category_erp_mappings','public.category_activation_control',
  'public.check_ins','public.coupon_redemptions','public.coupons','public.erp_category_mappings','public.erp_items','public.events',
  'public.fulfillment_origins','public.goods','public.goods_additional_categories','public.goods_attribute_values','public.goods_variants','public.ips',
  'public.loyalty_settings','public.order_cancellation_requests','public.order_claim_collection_bundles','public.order_claim_collection_waivers',
  'public.order_claim_collections','public.order_claim_items','public.order_claim_reshipment_items','public.order_claim_reshipments',
  'public.order_dispatch_delays','public.order_items','public.order_shipment_extra_trackings','public.order_shipment_items','public.order_shipments',
  'public.orders','public.payment_attempts','public.payments','public.profiles','public.refunds','public.return_addresses','public.shipping_carriers',
  'public.shipping_settings_templates','public.store_credit_ledger','public.ticket_cancellation_requests','public.ticket_order_reservations',
  'public.ticket_orders','public.ticket_types','public.tickets','public.verticals'
 ] $$;
-- 어떤 이유로도 내주지 않는 표: 인증·본인확인, 연락처 인증 이력, 환불 계좌, 탈퇴·분리 보관, 동의·행동 기록, 주소 사본,
-- 고객이 쓴 글과 내부 메모, 첨부 파일 기록, 알림 수신 주소·발송 기록, 감사·운영자 권한·보안 기록.
create function pg_temp.er_never() returns text[] language sql immutable as $$ select array[
  'auth.users','private.account_action_fences','private.account_deletion_legal_snapshots','private.account_deletion_requests',
  'private.adult_verification_sessions','private.adult_verifications','private.auth_mail_abuse_attempts','private.bank_transfer_refund_account_views',
  'private.bank_transfer_refund_operations','private.claim_evidence_files','private.claim_refund_accounts','private.coupon_issue_batches',
  'private.customer_demographic_consents','private.customer_marketing_consent_events','private.customer_marketing_consents','private.customer_segments',
  'private.email_intents','private.gift_intents','private.gift_recipient_addresses','private.goods_digital_assets',
  'private.goods_payment_manual_recovery_audits','private.goods_subscription_terms','private.goods_transaction_quotes','private.inquiry_chat_files',
  'private.kakao_alimtalk_deliveries','private.kakao_unlink_events','private.marketing_recipients','private.member_activity_consents',
  'private.member_activity_events','private.member_email_change_challenges','private.member_phone_numbers',
  'private.member_phone_verification_challenges','private.member_phone_verification_events','private.member_withdrawal_processings',
  'private.operator_access_state','private.operator_memberships','private.operator_mfa_policy','private.operator_pii_access_log',
  'private.ops_alert_digest_deliveries','private.ops_alert_digest_settings','private.order_address_changes','private.order_claim_contact_operations',
  'private.order_claim_contact_plans','private.order_claim_refund_account_operations','private.order_claim_reshipment_destinations',
  'private.order_delay_notice_targets','private.order_delivery_private_snapshots','private.order_partial_cancellation_refund_accounts',
  'private.order_purchase_acknowledgements','private.overseas_adult_requests','private.overseas_adult_reviewers',
  'private.payment_attempt_virtual_accounts','private.seowon_export_labels','private.stock_safety_digest_deliveries',
  'private.stock_safety_digest_origin_recipients','private.stock_safety_digest_settings','private.store_analytics_events',
  'private.store_analytics_order_bindings','private.store_analytics_sessions','private.withdrawn_signin_digest_keys','public.address_book_entries',
  'public.audit_log','public.bank_deposits','public.cart_items','public.comments','public.customer_notes','public.email_deliveries',
  'public.goods_purchase_restrictions','public.inquiries','public.inquiry_internal_notes','public.inquiry_messages','public.loyalty_grade_events',
  'public.notifications','public.operator_assignments','public.posts','public.product_questions','public.public_profiles','public.reports',
  'public.reviews','public.wishlists'
 ] $$;

insert into auth.users(id,aud,role,email,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,encrypted_password)
 values(pg_temp.er_id('buyer',1),'authenticated','authenticated','erp-read@example.test',now(),'{}','{}','erp-read-password-hash');
-- 숨기는 칸에 값이 실제로 있어야 "안 나간다"는 단언이 뜻을 가진다.
update public.profiles set nickname='erp-read-nickname',birth_date='1990-01-01' where id=pg_temp.er_id('buyer',1);
insert into public.fulfillment_origins(id,code,name,base_fee,return_address)
 values(pg_temp.er_id('origin',1),'erp-read-origin','읽기 합성 출고지',0,'합성 반송 주소');
insert into public.ips(id,title,vertical_key) values('erp-read-ip','읽기 합성 IP','character');
insert into public.goods(id,ip_id,name,price,stock,stock_qty,origin_id)
 values('erp-read-good','erp-read-ip','읽기 합성 굿즈',1000,'ok',100,pg_temp.er_id('origin',1));
insert into private.goods_variant_external_identity(variant_id,erp_code,erp_name,barcode)
 select v.id,'ERP-READ-0001','읽기 합성 품목','8800000000028' from public.goods_variants v where v.good_id='erp-read-good' and v.is_default;
insert into public.orders(id,user_id,status,total,address,created_at,updated_at,payment_method)
 select pg_temp.er_id('order',n),pg_temp.er_id('buyer',1),'paid',2000+n,
  jsonb_build_object('recipientName','읽기 합성 수취인','phone','01000000000'),
  '2026-11-01T00:00:00Z','2026-11-01T00:00:00Z'::timestamptz+n*interval '1 minute','card'
 from generate_series(1,3)n;
insert into public.order_items(id,order_id,good_id,variant_id,qty,unit_price,good_name_snapshot,good_ip_id_snapshot)
 select pg_temp.er_id('item',n),pg_temp.er_id('order',n),g.id,v.id,n,1000,g.name,g.ip_id
 from generate_series(1,3)n join public.goods g on g.id='erp-read-good' join public.goods_variants v on v.good_id=g.id and v.is_default;
insert into public.payments(id,user_id,purpose,ref_id,amount,status,payment_key,idempotency_key,provider)
 values(pg_temp.er_id('payment',1),pg_temp.er_id('buyer',1),'order',pg_temp.er_id('order',1),2001,'paid','erp-read-payment-key','erp-read-idempotency','toss');
insert into public.refunds(id,payment_id,amount,reason,status,settlement_note)
 values(pg_temp.er_id('refund',1),pg_temp.er_id('payment',1),100,'erp-read-refund-reason','done','erp-read-settlement-note');
-- 새로 만드는 표는 어느 스키마든 기본으로 닫혀 있다(허용 목록에 이름을 적어야 열린다).
create table public.erp_read_probe(id uuid primary key,updated_at timestamptz not null default now());
create table private.erp_read_probe(id uuid primary key,updated_at timestamptz not null default now());

select pg_temp.er_assert(not has_function_privilege('anon','public.service_erp_read(text,text[],jsonb,jsonb,integer,boolean)','execute'),'anon cannot read');
select pg_temp.er_assert(not has_function_privilege('authenticated','public.service_erp_read(text,text[],jsonb,jsonb,integer,boolean)','execute'),'signed-in users cannot read');
select pg_temp.er_assert(has_function_privilege('service_role','public.service_erp_read(text,text[],jsonb,jsonb,integer,boolean)','execute'),'service role reads');
select pg_temp.er_assert(not has_function_privilege('service_role','private.erp_read_where(regclass,text[],text,jsonb,jsonb,timestamptz)','execute'),'helpers stay private');
select pg_temp.er_assert(not has_function_privilege('service_role','private.erp_read_settled_before()','execute'),'horizon helper stays private');
select pg_temp.er_assert(not has_function_privilege('service_role','private.erp_read_tables()','execute')
 and not has_function_privilege('service_role','private.erp_read_columns(regclass)','execute'),'table and column lists stay private');
select pg_temp.er_assert((select count(*)=2 and bool_and(p.prosecdef and p.provolatile='s' and p.proconfig=array['search_path=""'] and p.proowner='postgres'::regrole)
 from pg_proc p where p.oid in('private.erp_read_tables()'::regprocedure,'private.erp_read_columns(regclass)'::regprocedure)),'list helpers keep definer rights, an empty search_path and their owner');
select pg_temp.er_assert((select bool_and(to_regclass(n) is not null) from unnest(pg_temp.er_never()) n),'every never-exported name is a real table');
select pg_temp.er_assert(not has_function_privilege('anon','public.service_erp_note_access(text,text,text[],text[],integer)','execute')
 and not has_function_privilege('authenticated','public.service_erp_note_access(text,text,text[],text[],integer)','execute')
 and has_function_privilege('service_role','public.service_erp_note_access(text,text,text[],text[],integer)','execute'),'only the service role notes access');
select pg_temp.er_assert(not has_table_privilege('service_role','private.erp_read_access_log','select')
 and not has_table_privilege('service_role','private.erp_read_access_rollup','insert'),'access log is sealed even from the service role');
select pg_temp.er_assert((select provolatile from pg_proc where oid='public.service_erp_read(text,text[],jsonb,jsonb,integer,boolean)'::regprocedure)='v','read is volatile so the horizon precedes its snapshot');

-- 접근 기록의 단언을 위해 이 파일의 픽스처 앞뒤를 구분할 수 있게 비워 둔다(되돌리는 트랜잭션 안이라 다른 시험에 새지 않는다).
delete from private.erp_read_access_log;
delete from private.erp_read_access_rollup;
insert into public.payments(id,user_id,purpose,ref_id,amount,status,payment_key,idempotency_key,provider,raw)
 values(pg_temp.er_id('payment',2),pg_temp.er_id('buyer',1),'order',pg_temp.er_id('order',2),2002,'paid','erp-read-payment-key-2','erp-read-idempotency-2','toss',
  '{"paymentKey":"erp-read-raw-payment-key","secret":"erp-read-raw-secret"}');

set local role service_role;
do $$ declare catalog jsonb; names text[]; secret_columns text; personal_columns text; missing text;
begin
 catalog:=public.service_erp_read();
 select array_agg(t->>'name') into names from jsonb_array_elements(catalog->'tables') t;
 perform pg_temp.er_assert(names @> array['public.orders','public.order_items','public.payments','public.order_shipments',
  'public.order_shipment_items','private.order_item_external_identity_snapshots'],'business tables are listed');
 perform pg_temp.er_assert(names <@ pg_temp.er_allowed() and names @> pg_temp.er_allowed(),'only the allowlisted tables are listed; extra: '
  ||coalesce((select string_agg(n,', ') from unnest(names) n where n<>all(pg_temp.er_allowed())),'-')
  ||' / missing: '||coalesce((select string_agg(n,', ') from unnest(pg_temp.er_allowed()) n where n<>all(names)),'-'));
 perform pg_temp.er_assert(not names && array['private.billing_credentials','private.gift_link_tokens','private.operator_invitations',
  'private.gift_claim_sessions','auth.sessions','auth.refresh_tokens','private.erp_read_access_log','private.erp_read_access_rollup'],'secret tables are not listed');
 perform pg_temp.er_assert(not names && pg_temp.er_never(),'identity, refund account, withdrawal, memo and audit tables are not listed: '
  ||coalesce((select string_agg(n,', ') from unnest(names) n where n=any(pg_temp.er_never())),''));
 perform pg_temp.er_assert(not exists(select 1 from unnest(names) n where n like 'auth.%' or n like '%.erp_read_probe'),'auth tables and newly created tables are closed by default');
 perform pg_temp.er_assert(not exists(select 1 from jsonb_array_elements(catalog->'tables') t cross join jsonb_array_elements(t->'columns') c
  where t->>'name'='public.payments' and c->>'name'='raw'),'raw provider payloads are not listed');
 select string_agg((t->>'name')||'.'||(c->>'name'),', ') into secret_columns
 from jsonb_array_elements(catalog->'tables') t cross join jsonb_array_elements(t->'columns') c
 where c->>'name' ~ '(^|_)(token|password|hash|digest|nonce|signature|credential)(_|$)|payment_key$' and c->>'name' !~ '^is_';
 perform pg_temp.er_assert(secret_columns is null,'no secret columns are listed: '||coalesce(secret_columns,''));
 -- 허용한 표 안에서도 연락처·생년월일·계좌·신분증 키 조각·메모·근거 글은 칸 이름으로 막힌다.
 select string_agg((t->>'name')||'.'||(c->>'name'),', ') into personal_columns
 from jsonb_array_elements(catalog->'tables') t cross join jsonb_array_elements(t->'columns') c
 where c->>'name' ~ '(phone|email|birth|nickname|account_number|account_holder|holder_name|depositor|key_share|raw_user_meta_data|review_session)'
  or c->>'name' ~ '(^|_)(note|memo|evidence)$';
 perform pg_temp.er_assert(personal_columns is null,'no contact, account, memo or evidence columns are listed: '||coalesce(personal_columns,''));
 perform pg_temp.er_assert((select array_agg(c->>'name' order by c->>'name') from jsonb_array_elements(catalog->'tables') t cross join jsonb_array_elements(t->'columns') c
  where t->>'name'='public.profiles')=array['created_at','id','loyalty_grade','onboarded_at','residence_country_code','updated_at'],'members carry grade and country only');
 perform pg_temp.er_assert(not exists(select 1 from jsonb_array_elements(catalog->'tables') t cross join jsonb_array_elements(t->'columns') c
  where (t->>'name',c->>'name') in (('public.order_cancellation_requests','reason'),('public.refunds','reason'),('public.ticket_cancellation_requests','reason'),
   ('private.pg_settlement_records','record'),('private.payment_provider_evidence','masked_payment_method'),('private.order_item_random_allocations','rng'))),
  'customer-written reasons, raw settlement records, masked card numbers and draw internals are not listed');
 -- AX 주문 반영이 읽는 표·칸(icons-ax src/erp/mallData.ts ORDER_TABLES). 하나라도 빠지면 AX 의 동기화 한 회가 통째로 멈춘다.
 select string_agg(need.tbl||'.'||col,', ') into missing
 from (values
  ('public.orders',array['id','order_number','status','payment_method','created_at','updated_at','total','discount_total','shipping_coupon_discount_total','store_credit_total','volume_discount_total']),
  ('public.order_items',array['id','order_id','product_order_number','good_name_snapshot','variant_name_snapshot','variant_code_snapshot','qty','unit_price']),
  ('public.order_shipments',array['id','order_id','shipment_number','status','carrier','tracking_number','shipped_at','delivered_at','shipping_fee','created_at','updated_at']),
  ('public.order_shipment_items',array['order_id','shipment_id','order_item_id']),
  ('private.order_item_external_identity_snapshots',array['order_item_id','erp_code','erp_name','barcode']),
  ('public.payments',array['id','purpose','ref_id','status','updated_at'])
 ) need(tbl,cols) cross join lateral unnest(need.cols) col
 where not exists(select 1 from jsonb_array_elements(catalog->'tables') t cross join jsonb_array_elements(t->'columns') c where t->>'name'=need.tbl and c->>'name'=col);
 perform pg_temp.er_assert(missing is null,'columns the ERP order sync reads stay listed: '||coalesce(missing,''));
 perform pg_temp.er_assert((select t->>'cursor' from jsonb_array_elements(catalog->'tables') t where t->>'name'='public.orders')='updated_at','orders page by updated_at');
end $$;

do $$ declare page jsonb; second jsonb; mine jsonb;
begin
 mine:=jsonb_build_object('id',(select jsonb_agg(pg_temp.er_id('order',n)) from generate_series(1,3)n));
 page:=public.service_erp_read('public.orders',null,null,mine,2);
 perform pg_temp.er_assert(jsonb_array_length(page->'rows')=2 and page->'next'->'key'->>'id'=pg_temp.er_id('order',2)::text,'first page of two with a cursor');
 perform pg_temp.er_assert(page->'rows'->0->'address'->>'recipientName'='읽기 합성 수취인','the shipping address still leaves with the order');
 second:=public.service_erp_read('public.orders',null,page->'next',mine,2);
 perform pg_temp.er_assert(jsonb_array_length(second->'rows')=1 and second->'rows'->0->>'id'=pg_temp.er_id('order',3)::text
  and jsonb_typeof(second->'next')='null','second page continues after the cursor and ends');
 page:=public.service_erp_read('public.orders',array['total'],null,mine,10);
 perform pg_temp.er_assert((select array_agg(k order by k) from jsonb_object_keys(page->'rows'->0) k)=array['id','total','updated_at'],'picked columns plus key and cursor');
 page:=public.service_erp_read('public.order_items',null,null,jsonb_build_object('order_id',jsonb_build_array(pg_temp.er_id('order',2))),10);
 perform pg_temp.er_assert(jsonb_array_length(page->'rows')=1 and (page->'rows'->0->>'qty')::int=2,'value filter picks one order''s items');
 page:=public.service_erp_read('public.payments',null,null,jsonb_build_object('ref_id',jsonb_build_array(pg_temp.er_id('order',1))),10);
 perform pg_temp.er_assert(jsonb_array_length(page->'rows')=1 and not page->'rows'->0 ? 'payment_key'
  and page::text not like '%erp-read-payment-key%','payment keys never leave');
 page:=public.service_erp_read('public.payments',null,null,jsonb_build_object('ref_id',jsonb_build_array(pg_temp.er_id('order',2))),10);
 perform pg_temp.er_assert(jsonb_array_length(page->'rows')=1 and not page->'rows'->0 ? 'raw'
  and page::text not like '%erp-read-raw%','raw provider payloads never leave');
 -- 숨긴 칸은 이름으로 달라고 해도 나가지 않는다(요청은 실패하지 않고 그 칸만 빠진다).
 page:=public.service_erp_read('public.profiles',array['email','nickname','birth_date','role','loyalty_grade'],null,jsonb_build_object('id',jsonb_build_array(pg_temp.er_id('buyer',1))),10);
 perform pg_temp.er_assert(jsonb_array_length(page->'rows')=1 and page->'rows'->0 ? 'loyalty_grade' and not page->'rows'->0 ?| array['email','nickname','birth_date','role']
  and page::text not like '%erp-read@example.test%' and page::text not like '%erp-read-nickname%' and page::text not like '%1990-01-01%','member rows leave without email, nickname, birth date or role');
 page:=public.service_erp_read('public.refunds',null,null,jsonb_build_object('id',jsonb_build_array(pg_temp.er_id('refund',1))),10);
 perform pg_temp.er_assert(jsonb_array_length(page->'rows')=1 and (page->'rows'->0->>'amount')::int=100
  and page::text not like '%erp-read-refund-reason%' and page::text not like '%erp-read-settlement-note%','refund amounts leave, customer reasons and staff notes do not');
 page:=public.service_erp_read('private.goods_variant_external_identity',null,null,null,1000,false);
 perform pg_temp.er_assert(page::text like '%ERP-READ-0001%','ERP codes are readable');
end $$;

select pg_temp.er_raises($q$select public.service_erp_read('private.billing_credentials')$q$,'secret table is refused');
-- 목록에서 뺀 표는 이름을 알고 직접 달라고 해도, 칸을 골라도, 값으로 걸러도 거절된다(라우트는 400 으로 답하고 다른 표 읽기는 그대로 된다).
do $$ declare name text;
begin
 foreach name in array pg_temp.er_never() loop
  perform pg_temp.er_raises(format('select public.service_erp_read(%L)',name),name||' is refused');
  perform pg_temp.er_raises(format('select public.service_erp_read(%L,array[''id''],null,''{"id":["x"]}'',1,false)',name),name||' is refused with columns and filters');
 end loop;
end $$;
select pg_temp.er_raises($q$select public.service_erp_read('public.erp_read_probe')$q$,'a newly created public table is refused');
select pg_temp.er_raises($q$select public.service_erp_read('private.erp_read_probe')$q$,'a newly created private table is refused');
select pg_temp.er_raises($q$select public.service_erp_read('public.profiles',null,null,'{"email":["erp-read@example.test"]}')$q$,'filtering on a hidden personal column is refused');
select pg_temp.er_raises($q$select public.service_erp_read('public.refunds',null,null,'{"reason":["erp-read-refund-reason"]}')$q$,'filtering on a hidden reason column is refused');
select pg_temp.er_raises($q$select public.service_erp_read('public.nope')$q$,'unknown table is refused');
select pg_temp.er_raises($q$select public.service_erp_read('public.payments',null,null,'{"payment_key":["x"]}')$q$,'filtering on a secret column is refused');
select pg_temp.er_raises($q$select public.service_erp_read('public.orders',null,null,'{"id":"x"}')$q$,'filter values must be a list');
select pg_temp.er_raises($q$select public.service_erp_read('public.orders',null,null,'{"id":["not-a-uuid"]}')$q$,'an uncastable filter value is an invalid request');
-- 잘못된 커서가 0줄·next:null(끝)처럼 보이지 않는다.
select pg_temp.er_raises($q$select public.service_erp_read('public.orders',null,'{"wrong":1}')$q$,'cursor without at/key is refused');
select pg_temp.er_raises($q$select public.service_erp_read('public.orders',null,'{"at":null,"key":{"id":"00000000-0000-0000-0000-000000000000"}}')$q$,'cursor with null at is refused');
select pg_temp.er_raises($q$select public.service_erp_read('public.orders',null,'{"at":"2026-11-01T00:00:00Z","key":{"other":"x"}}')$q$,'cursor without the key column is refused');
select pg_temp.er_raises($q$select public.service_erp_read('public.orders',null,'{"at":"nope","key":{"id":"00000000-0000-0000-0000-000000000000"}}')$q$,'cursor with a bad time is refused');
reset role;

-- 접근 기록: 읽을 때마다 표·칸·거른 칸 이름·돌려준 줄 수가 남고, 값은 남지 않는다.
do $$ declare mine jsonb; before_count bigint; row record;
begin
 mine:=jsonb_build_object('id',(select jsonb_agg(pg_temp.er_id('order',n)) from generate_series(1,3)n));
 select count(*) into before_count from private.erp_read_access_log;
 perform pg_temp.er_assert(before_count>0,'earlier reads were logged');
 perform pg_temp.er_assert(not exists(select 1 from private.erp_read_access_log l where l.actor<>'ax-erp-sync'),'actor is fixed by the database');
 select * into row from private.erp_read_access_log l where l.table_name='public.order_items' and 'order_id'=any(l.filter_columns) order by id desc limit 1;
 perform pg_temp.er_assert(row.outcome='ok' and row.row_count=1 and row.filter_columns=array['order_id'],'filtered read is logged with column names and count');
 perform pg_temp.er_assert(row.column_names is null,'null means all permitted columns');
 perform pg_temp.er_assert(not exists(select 1 from private.erp_read_access_log l where l::text like '%erp-read-buyer%' or l::text like '%'||pg_temp.er_id('order',1)::text||'%'),'filter values are never stored');
 perform public.service_erp_read('public.orders',array['total'],null,mine,10);
 select * into row from private.erp_read_access_log l where l.table_name='public.orders' order by id desc limit 1;
 perform pg_temp.er_assert(row.column_names=array['total'],'chosen columns are recorded');
 -- 이어 읽기가 0줄이면(줄이 나가지 않았으므로) 건건이 쌓지 않고 집계만 오른다.
 before_count:=(select count(*) from private.erp_read_access_log);
 perform public.service_erp_read('public.ips',null,jsonb_build_object('at','2099-01-01T00:00:00Z','key',jsonb_build_object('id','zz')),null,10);
 perform pg_temp.er_assert((select count(*) from private.erp_read_access_log)=before_count,'idle poll adds no detail row');
 perform pg_temp.er_assert((select calls from private.erp_read_access_rollup r where r.table_name='public.ips' and r.outcome='idle')=1,'idle poll is rolled up');
 perform public.service_erp_note_access('rejected','public.orders',array['id'],array['id']);
 perform public.service_erp_note_access('denied',null,null,null,3);
 perform pg_temp.er_assert((select calls from private.erp_read_access_rollup r where r.outcome='denied')=3,'denied attempts are rolled up');
 perform pg_temp.er_assert(exists(select 1 from private.erp_read_access_log l where l.outcome='rejected' and l.table_name='public.orders'),'rejected read is recorded');
 -- 거절된 민감 표: 읽기 함수는 아무 줄도 남기지 않고(줄이 나가지 않았다), 라우트가 표 이름과 함께 rejected 로 남긴다.
 perform pg_temp.er_assert(not exists(select 1 from private.erp_read_access_log l where l.outcome='ok' and (l.table_name=any(pg_temp.er_never()) or l.table_name like '%.erp_read_probe')),'no successful read of a refused table is on record');
 perform public.service_erp_note_access('rejected','private.claim_refund_accounts',array['account_number'],null);
 perform public.service_erp_note_access('rejected','auth.users',null,array['email']);
 perform pg_temp.er_assert((select count(*) from private.erp_read_access_log l where l.outcome='rejected' and l.table_name in('private.claim_refund_accounts','auth.users'))=2,'a refused sensitive table is recorded by name as rejected');
 perform public.service_erp_note_access('rejected','public.orders; drop table x',array['a;b','id'],array['who@example.test']);
 select * into row from private.erp_read_access_log l where l.outcome='rejected' order by id desc limit 1;
 perform pg_temp.er_assert(row.table_name is null and row.column_names=array['id'] and row.filter_columns is null,'only identifier-shaped names reach the log');
end $$;

-- 큰 줄: 한 응답 2 MB 안에서 끊고 next 를 돌려 쪽을 나눈다. 한 줄이 한도를 넘어도 표 전체가 막히지 않는다.
do $$ declare bulk jsonb; page jsonb; total integer:=0; after jsonb; rounds integer:=0;
begin
 update public.orders set address=jsonb_build_object('blob',repeat('가',400000)) where id=pg_temp.er_id('order',1);
 update public.orders set address=jsonb_build_object('blob',repeat('나',400000)) where id=pg_temp.er_id('order',2);
 update public.orders set address=jsonb_build_object('blob',repeat('다',400000)) where id=pg_temp.er_id('order',3);
 bulk:=jsonb_build_object('id',(select jsonb_agg(pg_temp.er_id('order',n)) from generate_series(1,3)n));
 set local role service_role;
 page:=public.service_erp_read('public.orders',null,null,bulk,1000);
 perform pg_temp.er_assert(jsonb_array_length(page->'rows') between 1 and 2 and octet_length(page::text)<4500000 and jsonb_typeof(page->'next')='object','page stops under the response limit and says there is more');
 loop
  rounds:=rounds+1; total:=total+jsonb_array_length(page->'rows');
  exit when jsonb_typeof(page->'next') is distinct from 'object' or rounds>5;
  page:=public.service_erp_read('public.orders',null,page->'next',bulk,1000);
 end loop;
 perform pg_temp.er_assert(total=3,'following next reaches every row');
 reset role;
 update public.orders set address=jsonb_build_object('blob',repeat('라',900000)) where id=pg_temp.er_id('order',1);
 set local role service_role;
 page:=public.service_erp_read('public.orders',null,null,jsonb_build_object('id',jsonb_build_array(pg_temp.er_id('order',1))),1000);
 perform pg_temp.er_assert(page->'rows'->0->>'_erp_read_omitted'='oversize_row' and page->'rows'->0->>'id'=pg_temp.er_id('order',1)::text and page->'rows'->0 ? 'updated_at'
  and jsonb_typeof(page->'next')='null','oversize row keeps its cursor columns');
 reset role;
end $$;
rollback;
