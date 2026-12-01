# ERP 데이터 읽기 (AX 연동)

사내 ERP(AX 서버, ERPNext 연동)가 몰 DB를 읽는 통로다. 결정 배경은 [ADR-0054](../adr/0054-erp-read-allowlist.md).

## 구조

- 경로: `GET·POST /api/internal/erp/data` → DB `public.service_erp_read` (`service_role` 전용).
- 문: `Authorization: Bearer <ERP_SYNC_SECRET>` 하나(상수 시간 비교). 값이 없거나 형식(영문·숫자·`_`·`-` 16~128자)이 아니면 401로 닫힌다. 같은 값이 Vercel(운영 env)과 AX 서버 두 곳에 있다.
- AX는 10분마다 표 목록의 표를 하나씩 이어 읽고, 하루 한 번 표 목록을 다시 받는다(읽기 전용).
- 내주는 범위는 DB 함수 두 개가 정한다.
  - `private.erp_read_tables()` — 내주는 표. **허용 목록**이다. 이름을 적은 표만 나가고, 적지 않은 표와 새로 만든 표는 어느 스키마든 나가지 않는다.
  - `private.erp_read_columns(regclass)` — 그 표에서 내주는 칸. 비밀 칸·개인정보 칸 이름 규칙과 표별 숨김 칸을 뺀다.
- 접근 기록: 줄이 나간 읽기는 `private.erp_read_access_log`(표·칸·거른 칸 이름·줄 수, 값은 없음)에 읽기와 같은 트랜잭션으로 남는다. 줄 없는 이어 읽기와 인증 실패는 `private.erp_read_access_rollup`에 건수만. 2년 보관.

## 내주는 표 (122개)

기준: **판매·재고·출고·정산 업무에 쓰이는가.**

| 영역 | 표 |
|---|---|
| 상품·카탈로그 | `public.ips` `verticals` `goods` `goods_variants` `goods_additional_categories` `goods_attribute_values` `catalog_categories` `catalog_category_attribute_schemas` `campaigns` · `private.goods_groups` `goods_group_members` `goods_aggregation_roots` `goods_aggregation_members` `goods_additional_links` `goods_additional_sets` `goods_transaction_configs` `goods_subscription_policies` |
| ERP 품목 연결 | `public.erp_items` `erp_category_mappings` `catalog_category_erp_mappings` `category_activation_control` · `private.goods_variant_external_identity` `goods_group_external_identity_moves` `order_item_external_identity_snapshots` |
| 가격·할인·예약판매 | `private.goods_variant_price_periods` `goods_variant_purchase_costs` `goods_variant_purchase_cost_changes` `goods_volume_discount_versions` `discount_promotions` `discount_promotion_goods` `goods_preorder_policies` `goods_preorder_reservations` `goods_preorder_schedule_changes` `coupon_combination_policy` `customer_reward_policy` · `public.coupons` `coupon_redemptions` `loyalty_settings` |
| 재고 | `private.stock_reconcile_snapshots` `stock_reconcile_snapshot_items` `goods_stock_successors` `group_stock_restorations` `canceled_shipment_dispatch_stock` `claim_defective_stock` |
| 주문·결제 | `public.orders` `order_items` `payments` `payment_attempts` `refunds` `bank_transfer_confirmations` · `private.order_item_random_allocations` `order_paid_marks` `order_price_allocations` `order_v1_price_allocation_heads` `order_v1_price_allocations` `order_v1_shipment_allocations` `order_production_jobs` `payment_provider_evidence` |
| 출고·배송 | `public.order_shipments` `order_shipment_items` `order_shipment_extra_trackings` `order_dispatch_delays` `fulfillment_origins` `shipping_carriers` `shipping_settings_templates` `return_addresses` · `private.order_fulfillment_holds` `order_shipment_promise_changes` `order_shipment_tracking_changes` `shipment_packs` `shipment_pack_members` `shipment_status_reverts` `canceled_shipment_dispatches` `warehouse_stop_replies` `fulfillment_delivery_policies` `goods_delivery_versions` `goods_fulfillment_settings` `goods_production_settings` `shipping_charge_components` `shipping_charge_groups` `shipping_charge_group_versions` `shipping_charge_group_assignments` `shipping_collect_contracts` `shipping_collect_contract_versions` `shipping_collect_obligations` `shipping_region_policies` |
| 취소·반품·교환 | `public.order_cancellation_requests` `order_claim_items` `order_claim_collections` `order_claim_collection_bundles` `order_claim_collection_waivers` `order_claim_reshipments` `order_claim_reshipment_items` · `private.order_partial_cancellations` `order_partial_cancellation_items` `order_partial_cancellation_shipments` `order_partial_return_shipments` `claim_collection_plans` `claim_return_pickups` `claim_fee_invoices` `claim_fee_policy` `claim_refund_deductions` `return_fee_deduction_settings` `bank_transfer_claim_refunds` `group_claim_reshipment_allocations` |
| 정산·구매확정·적립금 | `private.pg_settlement_accounts` `pg_settlement_imports` `pg_settlement_records` `order_purchase_confirmations` `purchase_confirmation_policy` `store_credit_lots` `store_credit_allocations` `store_credit_policy` · `public.store_credit_ledger` |
| 티켓 | `public.events` `ticket_types` `ticket_orders` `ticket_order_reservations` `tickets` `ticket_cancellation_requests` `check_ins` |
| 회원(등급·국가만) | `public.profiles` — `id` `loyalty_grade` `residence_country_code` `onboarded_at` `created_at` `updated_at` 여섯 칸 |

AX의 주문 반영(`icons-ax` `src/erp/mallData.ts` `ORDER_TABLES`)이 꼭 읽는 표는 `public.orders` `order_items` `order_shipments` `order_shipment_items` `payments` `private.order_item_external_identity_snapshots` 여섯 개다. 이 표나 그 칸이 빠지면 AX 동기화 한 회가 통째로 멈춘다. `supabase/tests/erp_read.sql`이 이 표·칸을 고정한다.

## 내주지 않는 것

**표** — 아래 종류는 허용 목록에 넣지 않는다. 이름을 알고 직접 요청해도 400이다.

| 종류 | 예 |
|---|---|
| 인증·계정 | `auth` 스키마 전부(`auth.users` 포함), `private.member_email_change_challenges` |
| 본인확인 | `private.adult_verifications` `adult_verification_sessions` `overseas_adult_requests`(신분증 키 조각) `overseas_adult_reviewers` |
| 연락처 인증 이력 | `private.member_phone_numbers` `member_phone_verification_challenges` `member_phone_verification_events` |
| 환불 계좌·가상계좌 | `private.claim_refund_accounts` `order_partial_cancellation_refund_accounts` `payment_attempt_virtual_accounts` `bank_transfer_refund_account_views` `bank_transfer_refund_operations` `order_claim_refund_account_operations` · `public.bank_deposits`(입금자명) |
| 탈퇴·분리 보관 | `private.account_deletion_requests` `account_deletion_legal_snapshots` `account_action_fences` `member_withdrawal_processings` `withdrawn_signin_digest_keys` `kakao_unlink_events` |
| 동의·행동·분석 | `private.customer_marketing_consents` `customer_marketing_consent_events` `customer_demographic_consents` `member_activity_*` `store_analytics_*` `order_purchase_acknowledgements` · `public.wishlists` `cart_items` `ip_follows` `restock_alerts` |
| 주소 사본 | `public.address_book_entries` · `private.order_address_changes` `order_delivery_private_snapshots` `order_claim_reshipment_destinations` `gift_recipient_addresses` `gift_intents` `order_claim_contact_*` `goods_subscription_terms` `goods_transaction_quotes` `seowon_export_labels` |
| 고객이 쓴 글·내부 메모 | `public.inquiries` `inquiry_messages` `inquiry_internal_notes` `customer_notes` `product_questions` `reviews` `posts` `comments` `reports` · `private.inquiry_chat_*` |
| 첨부 파일 기록 | `private.inquiry_chat_files` `claim_evidence_files` `goods_digital_assets` |
| 알림·발송 기록·수신 주소 | `public.notifications` `email_deliveries` · `private.email_intents` `kakao_alimtalk_deliveries` `ops_alert_digest_*` `stock_safety_digest_*` `order_delay_notice_*` |
| 감사·권한·보안 | `public.audit_log` `operator_assignments` · `private.operator_*` `operator_pii_access_log` `erp_read_access_log` `erp_read_access_rollup` `auth_mail_abuse_attempts` `goods_payment_manual_recovery_audits` |
| 운영자 작업 영수증·임시 초안·내부 처리 상태 | `private.*_operations` `*_events` `*_receipts` `checkout_drafts` `cart_order_holds` `system_job_*` 등, `public.admin_goods_drafts` `admin_goods_imports` |
| 전시·마케팅·폐기된 기능 | 홈·카테고리 전시 설정, 쇼핑 스토리, 마케팅 캠페인·세그먼트, 카드·코인·게임 유물 |

**칸** — 허용한 표 안에서도 나가지 않는다. `columns`로 골라도 그 칸만 빠지고, `where`로 거르면 400이다.

- 비밀 칸(기존): 이름에 `token` `secret` `password` `nonce` `salt` `hmac` `signature` `credential` `digest` `hash` `envelope` `encrypted` `otp`가 든 칸, `payment_key` `customer_key` `billing_key` `api_key` `private_key`로 끝나는 칸, `raw`.
- 개인정보·메모 칸(이름이 아래로 끝나는 칸): `phone` `phone_e164` `phone_snapshot` `email` `birth_date` `account_number` `account_holder` `holder_name` `depositor_name` `key_share` `raw_user_meta_data` `review_session` `note` `memo` `evidence`.
- 표별 숨김 칸:
  - `public.profiles`: `nickname` `avatar_path` `role` `consents` `suspended_at` `suspension_reason` (이메일·생년월일은 위 규칙)
  - `public.order_cancellation_requests` `public.refunds` `public.ticket_cancellation_requests`: `reason`(고객이 쓴 사유. 사유 종류 `reason_type`은 나간다)
  - `private.pg_settlement_records`: `record`(원본 PG 정산 응답 — `paymentKey`가 들어 있다)
  - `private.payment_provider_evidence`: `masked_payment_method`(가린 카드번호)
  - `private.order_item_random_allocations`: `pool_before` `draws` `rng`

## ERP가 계속 받는 개인정보

출고·정산에 쓸 수 있어 남겨 둔 것이다. 뺄지는 사용자가 정한다.

- `public.orders.address` — 수취인 이름·전화번호·주소. AX 주문 반영 코드는 이 칸을 읽지 않고, AX 계획서도 구매자 개인정보를 ERPNext로 넘기지 않는다고 적었다(창고 출고는 몰 관리자 화면의 엑셀로 한다).
- `public.order_items.custom_inputs_snapshot` — 주문 제작 상품에 고객이 넣은 문구.
- 회원 번호(UUID): 주문·결제·쿠폰 사용·적립금 원장·티켓 주문·클레임의 `user_id` `requested_by` `payer_id` 등과 `public.profiles`의 여섯 칸. 이름·연락처와 이어 줄 표는 나가지 않는다.
- 운송장 번호(배송 건·교환 재출고·회수), 운영자 번호(처리자 UUID), 운영자가 적은 업무 사유(`reason` — 출고 지연·보류·상태 되돌림 등).
- 사업장 정보: 출고지·반품지의 이름과 주소(`fulfillment_origins` `return_addresses`와 그 스냅숏).

## 표·칸을 더 내주거나 막을 때

1. 위 기준(판매·재고·출고·정산)에 맞는지, 개인정보·비밀 값이 든 칸이 있는지 본다. 애매하면 내주지 않는다.
2. 새 migration에서 배포된 함수 정의를 고친다(통째로 다시 쓰지 않는다 — `20261201210000_erp_read_sensitive_tables.sql`와 같은 방식). 표를 더할 때는 목록 마지막 이름 뒤에 덧붙인다.

   ```sql
   do $patch$
   declare
     definition text := pg_catalog.pg_get_functiondef('private.erp_read_tables()'::regprocedure);
     anchor constant text := $a$'public.verticals'$a$;
   begin
     if (length(definition) - length(replace(definition, anchor, ''))) / length(anchor) <> 1 then
       raise exception 'erp_read_tables allowlist anchor must appear once';
     end if;
     execute replace(definition, anchor, $r$'public.verticals', 'public.new_table'$r$);
   end $patch$;
   select private.register_operator_internal_contract('private.erp_read_tables()'::regprocedure);
   ```

   칸을 숨길 때는 `private.erp_read_columns(regclass)`의 표별 목록에 같은 방식으로 더하고 `register_operator_internal_contract`를 다시 부른다.
3. `supabase/tests/erp_read.sql`의 `er_allowed()` 목록(허용 목록 전체)과 칸 단언을 같이 고친다. 고치지 않으면 스모크가 멈춘다.
4. 이 문서의 표를 고치고 AX 담당자에게 알린다(AX는 하루 한 번 표 목록을 다시 받는다).

표를 **만들기만** 하는 작업은 아무것도 하지 않아도 된다 — 기본이 닫힘이다.

## 2026-12-01 변경으로 ERP 쪽에서 보이는 변화

- 표 목록(`GET /api/internal/erp/data`)이 423개에서 122개로 준다. 시각 칸으로 이어 읽는 표는 287개에서 85개가 된다.
- 목록에서 빠진 표를 요청하면 400 `{"error":"invalid_request"}`이고 접근 기록에 `rejected`와 표 이름이 남는다. AX는 하루 한 번 표 목록을 다시 받을 때까지(최대 24시간) 빠진 표를 계속 요청하므로 그동안 `rejected` 줄이 쌓인다 — 장애가 아니다. AX에서 표 목록을 바로 다시 받으면 멈춘다.
- 남은 표에서 숨긴 칸은 응답에서 빠질 뿐 오류가 나지 않는다. AX 사본의 그 칸은 AX의 하루 전수 대사 때 덮어써진다.
- 주문 반영 표 여섯 개와 그 칸은 그대로다.
- AX가 이미 가져간 사본(목록에서 빠진 표의 줄)은 몰에서 지울 수 없다. AX 쪽에서 지운다.

## 운영 확인 (읽기 전용 SQL)

값이 아니라 표 이름과 건수만 본다.

```sql
-- 통로 사용 현황(최근 7일): 표별 읽기 건수와 나간 줄 수
select table_name, outcome, count(*) as calls, sum(row_count) as rows, max(read_at) as last_at
from private.erp_read_access_log
where read_at > now() - interval '7 days'
group by 1, 2 order by calls desc;

-- 거절·실패가 계속 쌓이는 표(AX가 표 목록을 다시 받았는지 확인)
select table_name, count(*) as calls, max(read_at) as last_at
from private.erp_read_access_log
where outcome in ('rejected', 'failed') and read_at > now() - interval '1 day'
group by 1 order by calls desc;

-- 지금 내주는 표 수(122)와 auth 표가 없는지
select count(*) as tables, count(*) filter (where name like 'auth.%') as auth_tables from private.erp_read_tables();
```

## 시험

- DB: `supabase/tests/erp_read.sql`(허용 목록 전체 고정, 내주지 않는 표 80개의 목록·읽기 거절, 숨긴 칸, 새 표 기본 닫힘, AX 주문 반영 칸, 접근 기록), `erp_read_concurrency.py`(이어 읽기 안전 경계), `operator_pii_access_log.sql`(접속기록 제외), `operator_capability_coverage.sql`(함수 계약 지문).
- 앱: `app/api/internal/erp/data/route.test.ts`(인증, 400·502, 거절된 표 뒤에도 다른 표 읽기 200).
