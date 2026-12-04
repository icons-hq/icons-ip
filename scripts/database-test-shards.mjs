import { spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// CI DB 검증 매니페스트다. `validate-db` matrix의 샤드마다 새 러너가 `supabase db reset` 직후의
// 빈 DB를 받아 아래 순서대로 실행하므로 샤드 사이에는 상태가 없다. 각 샤드는 예전 단일
// validate의 실행 순서를 보존한 부분열이다. 테스트를 옮기거나 추가할 때도 같은 샤드에서
// 원래 앞서던 테스트 뒤에 두고, 실행 시간은 step summary의 초 단위 표를 보고 맞춘다.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const databaseContainer = 'supabase_db_icons-ip';
const kcFixture = 'supabase/tests/helpers/goods_kc_fixture.sql';

function sql(name, { admin = false, kc = false } = {}) {
  const file = `supabase/tests/${name}.sql`;
  const psql = `docker exec -i ${databaseContainer} psql -X -U ${admin ? 'supabase_admin' : 'postgres'} -d postgres -v ON_ERROR_STOP=1`;
  return { label: `${name}.sql`, command: kc ? `cat ${kcFixture} ${file} | ${psql}` : `${psql} < ${file}` };
}

// 동시성·격리 스크립트는 스코프 변수와 컨테이너가 CI 정체성과 맞을 때만 일회용 DB를 만든다.
function script(file, scopeVariable, scope = 'ci') {
  return {
    label: file,
    command: `${scopeVariable}=${scope} SUPABASE_DB_CONTAINER=${databaseContainer} bash supabase/tests/${file}`,
  };
}

function run(label, command, options = {}) {
  return { label, command, ...options };
}

const operators = [
  sql('operator_capability_coverage'),
  sql('operator_capability_guards'),
  sql('operator_manager_lifecycle'),
  // 운영자 2단계 인증 스위치·DB 강제·초기화·회수 세션 끊기.
  sql('operator_mfa_requirement'),
  // 1014-084 물류출고관리의 출고 전용 권한과 다른 역할의 권한 불변.
  sql('operator_logistics_dispatch'),
  sql('operator_email_invitations'),
  sql('operator_member_loyalty_projection'),
  // 카드 바인더·굿즈 마켓·카드 트레이드 공개 스위치(기본 꺼짐)와 platform.manage 감사 저장.
  sql('collectible_feature_control'),
  // 운영 스위치(지연 안내 메일·반품배송비 차감·재고 부족 부분 취소) 어드민 읽기·저장·감사. platform.manage + sales.manage.
  sql('operations_switches'),
  // 매월 등급 혜택 쿠폰(S36-062). 실행 월을 2031년으로 고정해 실제 매분 틱과 겹치지 않는다.
  sql('loyalty_monthly_grade_coupons'),
  sql('operator_manual_recovery_guards'),
  sql('admin_operator_directory'),
  sql('readable_order_numbers'),
  sql('order_number_time'),
  // 닫힌 주문 시도의 결제 마무리(닫힌 결제창 결제·닫힌 뒤 승인 자동 환불, 20261202155000).
  sql('closed_attempt_payments'),
  // 클레임을 받지 못한 메일의 기록 상태 조회(20261203160000): 테이블은 닫힌 채 service_role RPC로 상태만 읽는다.
  sql('email_delivery_dedupe_status'),
  // 결제 전 주문 내용 확인·구매 조건 동의 기록(PAY-015): service_role 멱등 기록·제한 굿즈 스냅샷·운영자 읽기.
  sql('order_purchase_acknowledgement'),
  // 자동 거래확정을 켜기 전 미리 읽기(migration 20261127100000): 조회는 아무것도 쓰지 않고, 말한 건수·적립금이 실제 자동 확정 결과와 같다. 정책 저장은 근거·확인 체크 없이 된다.
  sql('purchase_confirmation_preview'),
  // 관리자 홈 판매 집계(migration 20261201230000): 앱이 줄을 읽어 더하던 옛 방식과 1·7·30일 기간에서 같은 숫자, 홈 운영자 권한, 집계만 반환.
  sql('admin_home_insights'),
  // 주문통합검색 조회 모양 변경(migration 20261201230100): 조회기준일·기간·정렬·상태·결제수단·검색 항목 448가지에서 옮기기 전 정의와 같은 목록·건수, 엑셀 크기 세기.
  sql('admin_order_search_scale'),
  sql('erp_read'),
  // MD(catalog.manage) ERP 품목 반입 권한과 연결 상품 판매가·바코드 반영(1027T-016·1027T-X04).
  sql('erp_linked_goods_apply', { kc: true }),
  run(
    'erp_read_concurrency.py',
    `ERP_READ_TEST_SCOPE=ci SUPABASE_DB_CONTAINER=${databaseContainer} PGDATABASE=postgres python3 supabase/tests/erp_read_concurrency.py`,
  ),
  run(
    'readable_order_numbers_concurrency.py',
    `READABLE_ORDER_TEST_SCOPE=ci SUPABASE_DB_CONTAINER=${databaseContainer} PGDATABASE=postgres python3 supabase/tests/readable_order_numbers_concurrency.py`,
  ),
  sql('smartstore_shipment_workbook'),
  sql('warehouse_reply_order_numbers'),
  // QNA-019 배송 건 추가 운송장(서원 회신 대표+추가, 운영자 추가·삭제)과 QNA-028 택배 추적 자동 배송완료.
  sql('order_shipment_extra_trackings'),
  // 운송장 무결성: 다른 주문 번호 재사용·택배사 형식·뒤바뀐 회신·맞바꾸기.
  sql('tracking_number_integrity'),
  // 운송장·합포장 사유 선택(migration 20261128100000): 맞바꾸기·중복 등록·추가 운송장·합포장 묶기와 풀기가 사유 없이 끝까지 간다. 사유를 보내는 옛 호출·500자 한도·권한은 그대로.
  sql('shipment_tracking_pack_reason_optional'),
  // 택배 외 방식·인계·수령·예약 발송 예정일·주문제작·착불의 글 선택(migration 20261128101000): 글 없이 처리되고 저장 모양(키 유무·빈 글·null)은 읽는 쪽에 맞는다. 남긴 필수는 그대로 거절.
  sql('delivery_record_text_optional'),
  // 출고지시 뒤 취소: 창고 회신 판정·취소 뒤 출고 발견(네 반입 경로)·실물 기준 재고·처리와 그 경합(ADR-0046).
  sql('warehouse_stop_replies'),
  // 재고 부족 부분 취소가 닫은 배송 건의 취소 뒤 출고 발견(품목 줄이 지워진 배송 건의 재고·서원 대조 줄).
  sql('warehouse_stop_partial_closed'),
  script('warehouse_stop_replies_concurrency.sh', 'WAREHOUSE_STOP_TEST_SCOPE'),
  sql('delivery_tracking_auto_complete'),
  // 택배 추적 실시간 표시(20261130100000): 고객·운영자 배송 진행 읽기 권한, 배송 출발 알림, 배송 확인 필요, 즉시 조회·변경 알림 대상.
  sql('delivery_tracking_live_surfaces'),
  // 출고·배송 대량 처리 규모 회귀(20261201220000~220200): 배송 건 8,000개에서 운송장 1,000줄 반입, 배송 중 5,400건의 추적 대상·판정, 자동 거래확정 순서.
  sql('fulfillment_scale'),
  script('delivery_tracking_concurrency.sh', 'DELIVERY_TRACKING_TEST_SCOPE'),
  script('tracking_number_integrity_concurrency.sh', 'TRACKING_INTEGRITY_TEST_SCOPE'),
  // 배송완료·발송 되돌리기와 택배사 도착 일시(ADR-0045), 되돌리기 대 자동 구매확정·반품 접수 경합.
  sql('shipment_status_revert'),
  script('shipment_status_revert_concurrency.sh', 'SHIPMENT_REVERT_TEST_SCOPE'),
  sql('admin_seller_cancel_intake'),
  sql('purchase_restriction_bulk_release'),
  sql('admin_order_item_console', { kc: true }),
  sql('admin_order_address_changes', { admin: true }),
  // 무통장 입금 확인·기한 연장·배송지 변경·부분 취소 송금 완료의 메모·사유 선택(migration 20261128102000). 직접 입금 확인의 '입금 근거'와 송금 근거는 그대로 필수. KC 도우미로 합성 상품을 공개한다.
  sql('bank_transfer_address_text_optional', { kc: true }),
  script('operator_capability_concurrency.sh', 'OPERATOR_CAPABILITY_TEST_SCOPE', '1'),
  script('operator_email_invitation_concurrency.sh', 'OPERATOR_INVITATION_TEST_SCOPE'),
  script('seller_cancel_intake_concurrency.sh', 'SELLER_CANCEL_TEST_SCOPE'),
  script('purchase_restriction_release_concurrency.sh', 'RESTRICTION_RELEASE_TEST_SCOPE'),
  sql('order_claim_withdrawal', { admin: true }),
  script('order_claim_withdrawal_concurrency.sh', 'CLAIM_WITHDRAWAL_TEST_SCOPE'),
  sql('order_claim_type_conversion', { admin: true }),
  script('order_claim_type_conversion_concurrency.sh', 'CLAIM_CONVERSION_TEST_SCOPE'),
  sql('order_claim_hold_operations', { admin: true }),
  script('order_claim_hold_operations_concurrency.sh', 'CLAIM_HOLD_TEST_SCOPE'),
  sql('order_claim_reason_changes', { admin: true }),
  script('order_claim_reason_changes_concurrency.sh', 'CLAIM_REASON_TEST_SCOPE'),
  // 반품·교환 요청에서 고객에게 1:1 문의 보내기(migration 20261202110000): 요청 고객의 문의를 열고 알림·감사·영수증, 재전송 멱등, 고객 답장, 권한·입력 거절.
  sql('admin_claim_customer_inquiry', { admin: true }),
  sql('order_claim_reshipments_per_origin', { admin: true }),
  sql('order_claim_collection_received_on', { admin: true }),
  // 회수 확인 근거·교환품 배송완료 근거·운영 확인액 메모와 근거 선택(migration 20261128103000): 빈 글은 NULL이 아니라 ''로 저장돼 회수 완료·배송완료 판정이 끝까지 간다. 부분 반품 품목 수량·반품배송비를 빼지 않는 이유도 함께 본다.
  sql('claim_collection_evidence_optional', { admin: true }),
  // 재고 파일 대조 흐름을 배송 건(출고지)별 회수·회수 생략 재출고로 센다(T07 × T11a·T11b 통합).
  sql('stock_reconcile_claim_shipments', { admin: true }),
  // 반품배송비 차감(QNA-033·ADR-0031): 스위치 OFF 불변, 접수 때 결정, 카드 부분 취소 확인 뒤 확정 환불액, 무통장 송금액.
  sql('claim_refund_deduction'),
  // 배송비 청구 설정 저장(migration 20261127101000): 근거·확인 체크 없이 저장, 저장돼 있던 근거 보존, 옛 호출 호환, 금액·계좌 검증과 권한·감사는 그대로.
  sql('claim_fee_policy_no_evidence'),
  // 무통장 환불 3단계 메모·취소 확정·접수 근거와 배송비 청구 면제·취소 사유 선택(migration 20261128104000): 송금 증빙·합의 내용·입금 확인·반환 근거는 그대로 필수, 같은 요청 재전송 지문과 고객 입금 알림 검사도 그대로.
  sql('bank_refund_claim_fee_text_optional'),
  // 상품별 반품/교환지·회수 묶음(배송 건 × 반품지)·고객 회수 주소(S36-040·S36-044·QNA-031).
  sql('goods_return_addresses', { admin: true, kc: true }),
  script('goods_return_address_concurrency.sh', 'RETURN_ADDRESS_TEST_SCOPE'),
  // 반품 불량 재고 분리(QNA-035): 불량 품목은 복원 제외·원장 기록·재고 대조 흐름 제외, 같은 클레임 동시 기록 멱등.
  sql('claim_defective_stock'),
  // 교환 회수품 불량 재고 분리와 하자 교환 재출고 전 재고 처리 결정.
  sql('exchange_defective_stock'),
  script('claim_defective_stock_concurrency.sh', 'CLAIM_DEFECTIVE_TEST_SCOPE'),
  // 반품 자동 회수 접수(QNA-032)·반품입고 파일 반영(QNA-034·ADR-0034): 스위치 OFF 불변, 회수 묶음별 접수 큐·재시도·취소, 파일 매칭·확정.
  sql('claim_return_pickup', { admin: true }),
  sql('claim_return_intake_import', { admin: true }),
  // 배송 분실(택배사 확인) 회수 없는 반품 환불(원장 #15): 반품·판매자 귀책·발송 건만, 회수 완료·환급 기산일, 분실 품목 재고 미복원, 사유 정정 되돌림.
  sql('claim_carrier_loss'),
  // 재고 부족 품목·수량 부분 취소(QNA-020·ADR-0032): 스위치 OFF 불변, 결제사 확인 뒤 적용, 다회 잔액 누적, 무통장 송금 대기, 출고 경합.
  sql('order_partial_cancellation'),
  // 버전 1 주문의 부분 취소(ADR-0032 보완): 첫 부분 취소 때 얼리는 파생 배분 원장, 합계 보존·결정성·막힘·기존 경로 불변. 경합은 아래 스크립트가 함께 본다.
  sql('order_partial_cancellation_v1'),
  // 혼합 출고지 일부 발송 뒤 발송 전 배송 건 몫의 부분 취소(원장 #15): 토스·무통장·버전 1·수량 일부·해소, 주문 상태 재계산·구매확정 포착.
  sql('order_partial_cancellation_mixed_dispatch'),
  // 부분 반품(원장 #17·ADR-0047): 스위치 OFF 불변, 고른 품목만 회수, 결제사 확인 뒤 적용·클레임 완료, 배송 건 비움 배송비, 반품배송비
  // 편도·왕복 한 번, 남은 수량 전부 = 주문 전체 반품, 무통장 송금 대기, 결제사 거절 확인 필요, 불량 재고, 대리 접수. 경합은 아래 스크립트.
  sql('order_partial_return'),
  sql('order_claim_reason_return_fee'),
  script('order_partial_return_concurrency.sh', 'PARTIAL_RETURN_TEST_SCOPE'),
  script('order_partial_cancellation_concurrency.sh', 'PARTIAL_CANCEL_TEST_SCOPE'),
  script('order_address_concurrency.sh', 'ORDER_ADDRESS_TEST_SCOPE'),
  sql('goods_media', { admin: true, kc: true }),
  script('goods_media_concurrency.sh', 'GOODS_MEDIA_TEST_SCOPE'),
  sql('pg_settlement_ledger', { admin: true }),
  script('pg_settlement_ledger_concurrency.sh', 'PG_SETTLEMENT_TEST_SCOPE'),
  sql('goods_sale_period', { kc: true }),
  // 결제 일시정지 스위치: 꺼짐 불변, 켬 → 결제 준비 거절·결제창 복귀 시도 종결(승인 전), 입금 확인·무통장 입금은 그대로, 권한·감사.
  sql('payment_pause_switch', { kc: true }),
  sql('goods_clone_attributes'),
  script('goods_sale_period_concurrency.sh', 'GOODS_SALE_PERIOD_TEST_SCOPE'),
  // 예전 story/marketing 단계 후반부의 매장 분석이다.
  sql('store_analytics', { admin: true, kc: true }),
  script('store_analytics_concurrency.sh', 'STORE_ANALYTICS_TEST_SCOPE'),
  sql('store_analytics_notice_events'),
];

const catalog = [
  sql('goods_draft_optional_revision', { admin: true }),
  sql('review_best', { admin: true, kc: true }),
  sql('home_review_best_priority', { admin: true, kc: true }),
  sql('home_review_helpful_priority', { admin: true, kc: true }),
  sql('category_display_compositions', { admin: true, kc: true }),
  sql('category_display_tree', { admin: true, kc: true }),
  sql('category_display_menu', { admin: true, kc: true }),
  // 목록 정렬 3종(인기도·판매량·리뷰 많은순)과 BEST 기간 판매 랭킹(스펙 C §4.1): 홈 판매 BEST와 같은 집계 규칙, id 배열만 공개.
  sql('goods_listing_orders', { kc: true }),
  // 카테고리 전시 목록 정렬 10종(인기도·판매량·리뷰 많은순 추가, 스펙 C §4.2): 원수치 순서·구성 순서 동률·거절 이름.
  sql('category_display_listing_sorts', { kc: true }),
  // 세 정렬의 VIEW MORE 조회 토큰은 순위가 아니라 구성(굿즈 id 집합)을 해시한다: 위시·판매·리뷰가 순위를 바꿔도 둘째 페이지가 이어진다(PR2 리뷰 C M1, migration 20261117130400).
  sql('category_display_metric_sort_token', { kc: true }),
  // 카테고리 전시 굿즈 투영의 카드 칩 필드(배송비 유형·옵션 판매 방식, migration 20261117130300).
  sql('category_display_card_chips'),
  script('category_display_concurrency.sh', 'CATEGORY_DISPLAY_TEST_SCOPE'),
  // 상품 유형 층 걷어내기(ADR-0044): 공개 조건은 대표 카테고리, 유형은 파생·판정하지 않는다. 합성 대표 이미지를 시스템 입력으로 넣어 postgres로 돈다.
  sql('goods_type_layer_retire', { kc: true }),
  // 상품 기본 칸 버전: 옛 편집 화면 저장이 다른 작업의 변경(19금·결제 수단·옵션 순서 포함)을 되돌리지 않는다.
  sql('goods_base_revision'),
  // 긴 상세 이미지 여러 장(첫 장 거울·옛 한 장 저장·claim·복제·임시저장)과 업로드 확인 거절 사유 기록.
  sql('goods_detail_image_paths'),
  // 상품 표시문구 여러 개(첫 값 거울·옛 한 값 저장·기본 칸 버전·복제·전시·검색 투영, migration 20261125140000).
  sql('goods_multi_badges'),
  // 공개 Data API의 상품·옵션 읽기 경계(초안·보관·19금 비노출, 고객 화면 좁은 읽기 RPC).
  sql('goods_public_read_visibility', { kc: true }),
  sql('admin_body_templates', { admin: true }),
  script('admin_body_templates_concurrency.sh', 'BODY_TEMPLATE_TEST_SCOPE'),
  script('review_best_concurrency.sh', 'REVIEW_BEST_TEST_SCOPE'),
  sql('shipment_delay_notice_filter', { admin: true }),
  // 상품 단위 예약 일정 일괄 변경·안내(QNA-040) — 같은 지연 안내 원장·지연 탭 안내 결과 요약 뒤.
  sql('goods_preorder_schedule_bulk'),
  // 접수 중 예약 조건 교체와 주문 접수의 잠금 순서(일회용 복제 DB 두 세션).
  script('goods_preorder_schedule_concurrency.sh', 'PREORDER_SCHEDULE_TEST_SCOPE'),
  // 예약판매 한 번에 저장(옵션 선택 판매 상품, migration 20261126110000): 권한·한 트랜잭션·이미 적용 중인 옵션 건너뛰기·판매기간과의 배타·랜덤 판매 조건.
  sql('goods_preorder_bulk_save'),
  // 예약판매 중인 옵션의 재고수량을 고치면 따라가던 예약 물량도 함께(migration 20261202210000): 재고 조정·상품 편집 두 경로, 받은 예약 아래로는 안 줄임, 0, 재요청, 재고 0·직접 물량 예약과 중지·일반 재고는 그대로, 불변 트리거.
  sql('preorder_capacity_follows_stock', { kc: true }),
  sql('admin_review_sorting', { admin: true }),
  run(
    'review_helpful_regression.py',
    `python3 -B supabase/tests/review_helpful_regression.py --container ${databaseContainer} --scope ci --output-dir output/review-helpful-regression`,
  ),
  sql('admin_review_export', { admin: true, kc: true }),
  sql('review_rating_history', { admin: true, kc: true }),
  sql('goods_benefit_content', { admin: true, kc: true }),
  script('goods_benefit_content_concurrency.sh', 'GOODS_BENEFITS_TEST_SCOPE'),
  sql('catalog_category_templates', { admin: true }),
  script('catalog_category_templates_concurrency.sh', 'CATEGORY_TEMPLATES_TEST_SCOPE'),
  sql('goods_after_sales_content', { admin: true, kc: true }),
  script('goods_after_sales_content_concurrency.sh', 'GOODS_AFTER_SALES_TEST_SCOPE'),
  sql('goods_size_charts', { admin: true, kc: true }),
  script('goods_size_charts_concurrency.sh', 'GOODS_SIZE_CHART_TEST_SCOPE'),
  // 기타 인증(SHEET-014·ADR-0036). KC 고지 회귀(goods_kc_*)는 legacy 샤드의 smoke 묶음에서 돈다.
  sql('goods_other_certifications', { kc: true }),
  // 예전 story/marketing 단계 후반부의 관리자 리포트다.
  sql('admin_customer_purchase_report', { admin: true }),
  sql('admin_sales_goods_page'),
  sql('admin_sales_hourly_report'),
  sql('admin_benefit_issuances'),
  sql('admin_encrypted_export_audit', { admin: true }),
  sql('refund_transfer_list_export'),
  sql('goods_custom_input_workbook', { admin: true }),
  // 할인 프로모션 묶음(기간할인 원장 출처·중지 범위)과 전시 상품 여러 줄 조회(1014-109·112).
  sql('discount_promotions', { admin: true }),
  // IP 내부 ID 자동 발급·미사용 초안 삭제(ADR-0039)다. 경합 검사는 쿠폰 대상 IP 저장과의 직렬화를 고정한다.
  sql('ip_draft_delete'),
  script('ip_draft_delete_coupon_concurrency.sh', 'IP_DRAFT_DELETE_TEST_SCOPE'),
  // 시스템 순번 상품번호(불변·재사용 없음)와 상품 조회/수정의 번호 검색·정렬·판매대기/판매중지/판매종료 건수(S36-009·SHEET-036).
  sql('goods_product_numbers', { admin: true }),
  // 상품 목록 바로 수정이 차례로 부르는 기존 RPC: 할인 중지 → 판매가 변경·프로모션 원장 관계·옵션별 재고 기대값(1014-106·107·1027T-025).
  sql('goods_list_inline_discount_stop_price', { admin: true }),
  // 즉시할인 기간(TKT-033·ADR-0040): 기간 즉시할인을 기간 할인 원장에 쓰고 기간 경계·고객 가격·체크아웃 견적·주문이 같고,
  // 할인 프로모션·일괄 즉시할인·목록 할인 중지(기간 없는 즉시할인 포함)와 서로 덮지 않는다.
  sql('goods_instant_discount_period', { kc: true }),
  // 다른 상품 옵션 불러오기 선택창 조회(migration 20261126111000): 선택형 옵션이 있는 상품만 나오고 총 개수·페이지가 맞는지, 권한·실행 권한 봉인.
  sql('admin_goods_option_source_search'),
  // 추가구성상품 선택창 조회(migration 20261126112000): 지금 연결할 수 있는 상품만 나오고 총 개수·페이지가 맞는지, 편집 중인 상품 제외, 권한·실행 권한 봉인.
  sql('admin_goods_additional_candidate_search', { kc: true }),
  // 상품 일괄 변경(migration 20261126150000): 막힌 상품만 건너뛰고 나머지를 적용, 미리보기의 시험 적용은 아무것도 남기지 않음, [판매중으로]는 판매중지 상품만.
  sql('goods_bulk_skip_blocked', { kc: true }),
  // 카테고리 관리(migration 20261126151000): 근거 없이 저장·저장돼 있던 근거 보존·순서 바꾸기(admin_reorder_categories)·권한·감사·재시도.
  sql('category_evidence_optional'),
  // 상품정보제공고시 [다른 상품에서 복사] 선택창 조회(migration 20261126155000): 고시를 적어 둔 상품만, 총 개수·페이지, 편집 중인 상품 제외, 권한·실행 권한 봉인.
  sql('admin_goods_notice_source_search'),
  // 수령 방식·주문 후 제작 저장(migration 20261126156000): 설정 근거·확인 체크 없이 저장, 옛 호출 호환, 저장돼 있던 근거 보존.
  sql('goods_fulfillment_production_no_evidence'),
  // 출고지의 택배 외 수령 방식·착불 조건(migration 20261127102000): 근거 칸 없이 '사용'으로 저장, 옛 호출 호환, 저장돼 있던 근거 보존, 고객에게 보이는 값의 필수 검사는 그대로.
  sql('delivery_policy_collect_no_evidence'),
  // 배송 안내 템플릿 한 번에 저장·적용(migration 20261127106000): 코드 자동·버전 자동, 고치면 그 템플릿을 쓰는 상품의 안내도 함께 바뀜(보관 상품 제외), 목록 조회, 근거 없이 사용.
  sql('shipping_notice_template_single_save'),
];

const storefront = [
  sql('goods_import_guidance', { admin: true }),
  run(
    'goods_import_guidance_concurrency.py',
    `python3 supabase/tests/goods_import_guidance_concurrency.py --container ${databaseContainer} --output-dir output/goods-import-guidance-concurrency`,
  ),
  sql('store_profile_image', { admin: true }),
  sql('goods_announcement_period_popup', { admin: true, kc: true }),
  script('goods_announcement_period_popup_concurrency.sh', 'GOODS_ANNOUNCEMENT_POPUP_TEST_SCOPE'),
  sql('goods_detail_bottom_notice_region_fees', { admin: true, kc: true }),
  sql('cs_single_reply_cas', { admin: true }),
  sql('cs_reply_read_transaction_mode', { admin: true }),
  script('cs_single_reply_concurrency.sh', 'CS_SINGLE_REPLY_TEST_SCOPE'),
  sql('product_question_secret'),
  sql('faq_widget_topics'),
  run(
    'inquiry_satisfaction_regression.py',
    `python3 -B supabase/tests/inquiry_satisfaction_regression.py --container ${databaseContainer} --scope ci --output-dir output/inquiry-satisfaction-regression`,
  ),
  // 1014-103 상담 중 고객 구매이력(그 문의 고객 범위·열람 감사)과 1014-105 처리 이력·운영자별 처리 이력(매니저 관리 권한·열람 감사).
  // 상담하기 목록·읽음·태그와 그 대화 고객의 구매이력 권한은 legacy helper 없이 명시적 매니저 역할로 확인한다.
  sql('inquiry_chat_console'),
  sql('inquiry_purchase_history_scope'),
  sql('operator_inquiry_history'),
  // 운영자 개인정보 접속기록 원장·기록·점검·보관 정리.
  sql('operator_pii_access_log'),
  sql('admin_sales_read_contract_gaps', { admin: true }),
  script('admin_sales_read_contract_gaps_concurrency.sh', 'SALES_READ_GAP_TEST_SCOPE'),
  sql('admin_claim_detail_search', { admin: true }),
  // 요청번호 정확 검색(C+숫자)과 선물 내역·정기구매 회차의 주문번호(migration 20261128105000): 읽기 조회만 바뀌고 고객 정기구매 목록 파서는 더해진 키를 무시한다.
  sql('claim_search_gift_subscription_order_number'),
  sql('home_promotion_banner_settings', { admin: true }),
  script('home_promotion_banner_concurrency.sh', 'HOME_PROMOTION_BANNER_TEST_SCOPE'),
  sql('home_banner_style_archive', { admin: true }),
  script('home_banner_style_archive_concurrency.sh', 'HOME_BANNER_ARCHIVE_TEST_SCOPE'),
  sql('home_free_product_collections', { admin: true, kc: true }),
  script('home_free_product_collections_concurrency.sh', 'HOME_FREE_PRODUCTS_TEST_SCOPE'),
  // X SQUARE 홈(ADR-0043): 새 고정 블록 2개·그리드형(5열) 상품 모음·기존 저장 레이아웃 이행. 상품 모음 계약 검사 뒤에 둔다.
  sql('home_xsquare_blocks', { admin: true, kc: true }),
  sql('customer_marketing_consents'),
  sql('member_phone_verification'),
  // 가입·확인 메일 재전송·재설정 요청의 IP·이메일 시도 한도(CUS-003).
  sql('auth_mail_abuse_limits'),
  // 온보딩 완료는 서버(service_role)만 기록하고 휴대폰 인증을 쓰기 시점에 다시 확인한다.
  sql('onboarding_completion_server_only'),
  // 문의로 받은 탈퇴의 어드민 처리(정지·개인정보 삭제·세션 종료·감사)와 정지 회원 계정 문의.
  sql('member_withdrawal_processing'),
  // 고객 직접 탈퇴(30일 유예·철회, ADR-0054): 신청 조건·유예 중 주문 차단·철회·예정일 처리(basis self)·후속(cron)·운영자 즉시 처리.
  sql('member_self_withdrawal'),
  // 2026-11-17: 로그인 이메일이 쓸 수 없는 주소(Apple 릴레이·빈 값)인 회원의 이메일 변경 코드·프로필 이메일 동기화.
  sql('member_email_change'),
  sql('member_verification_limits'),
  sql('customer_marketing_consent_kakao'),
  sql('kakao_channel_friend_coupon'),
  // 카카오 알림톡 주문 안내: 인증 번호 받는 사람 판정과 한 번만 보내기 클레임.
  sql('kakao_alimtalk_deliveries'),
  sql('signup_completed_alimtalk'),
  sql('transactional_order_update_alimtalk'),
  // 코드 입력 등급 확인(PAY-028)과 지정 발급 쿠폰 개별 회수(PAY-034). 회수 대 결제 경합은 별도 스크립트.
  sql('coupon_grade_check_and_revoke'),
  script('coupon_revoke_concurrency.sh', 'COUPON_REVOKE_TEST_SCOPE'),
  // 카카오 계정 상태 변경 웹훅(user-unlinked): 다른 수단 회원의 카카오 연결 끊기·카카오만 회원의 탈퇴 검토 대기.
  sql('kakao_account_unlink'),
  // 카카오 연결 해제 탈퇴 검토 대기의 어드민 처리: 카카오계정 탈퇴 사유만 해제 알림으로 처리, 연결만 끊은 회원은 1:1 문의 경로.
  sql('kakao_unlink_withdrawal_processing'),
  sql('auto_order_confirmation'),
  // 자동 발주확인이 가상계좌 주문을 마지막 입금 확인 1시간 뒤부터 확정한다(입금 직후 은행 취소 통보 대비).
  sql('auto_order_confirmation_virtual_account'),
  // 출고 보류(테스트 키 결제·결제사 직접 취소)와 발송 경로 차단·해제.
  sql('order_fulfillment_holds'),
  // 시스템 상태: cron 실행 기록·멈춤 판정·미종결 결제 재확인·운영 알림 시스템 분류.
  sql('system_health_alerts'),
  // 토스 가상계좌 입금 대기(ADR-0049): 진입·거부, 정리 함수가 입금 대기 주문을 건드리지 않음, 입금·반납·만료, 되돌림 보류.
  sql('toss_virtual_account_awaiting_deposit'),
  // 토스 에스크로 키 분리 뒤처리(대기 작업 수)·계좌이체 에스크로 부분 취소 차단·입금 직전 취소 경합의 DB 전제.
  sql('toss_escrow_key_transfer_partial_cancel'),
  // 가상계좌 환불 후속: 환급 계좌 입력·변경과 취소 재시도, 은행 환불 감시(실패·지연·처리 완료), 계좌이체 에스크로 운영자 조회.
  sql('virtual_account_refund_followups'),
  sql('virtual_account_refund_account_notice'),
  sql('virtual_account_partial_cancel'),
  // 결제사 밖 환불로 취소 완료(ADR-0055): 한국 계좌가 없는 가상계좌 취소를 알리페이 등으로 돌려준 뒤 기록 — 대상·신원·토스 조회값 대조·재생.
  sql('claim_outside_provider_refund'),
  // 가상계좌 입금 오류 되돌림 자동 처리: 감지·재입금 해제·자동 재확인·기한 뒤 반납 취소(환불 없음)·발송 주문 확인 필요·취소 요청 경로.
  sql('toss_virtual_account_deposit_reversal'),
  // 운영 알림 요약 메일: 새 문의·답변 지연·시스템 장애를 한 통으로(커서·지연 1회·범주·전용 dispatcher gate).
  sql('ops_alert_digest'),
  script('auto_order_confirmation_concurrency.sh', 'AUTO_ORDER_CONFIRM_TEST_SCOPE'),
  sql('stock_reconcile_safety_digest'),
  // QA1 S-T07-01: 재고 대조 반영과 같은 옵션 주문의 재고 차감이 겹칠 때(주문 먼저 → 거절, 반영 먼저 → 주문이 반영 값에서 뺌).
  script('stock_reconcile_apply_concurrency.sh', 'STOCK_RECONCILE_RACE_TEST_SCOPE'),
  sql('staging_test_delivery'),
  sql('dispatch_console_delivery'),
  sql('forced_order_delivery'),
  sql('commerce_number_labels'),
  sql('bank_transfer_order_number_code'),
  sql('order_item_allocation_inputs'),
  // 고객 주문 상세 결제수단 표시(MD-0037): private 결제 근거에서 method·마스킹 표기만 꺼내는 본인 전용 RPC.
  sql('my_order_payment_display'),
  // 고객 주문내역 품목 줄 표시값(MD-0036 수정 라운드): 정가·복수구매 단가 할인·부분 취소 뒤 남은 수량을 한 번에 읽는 본인 전용 RPC.
  sql('my_order_item_display'),
  sql('cart_retained_until_payment', { admin: true, kc: true }),
  // 바로구매·장바구니 선택 주문·선택 삭제(ADR-0030)는 장바구니 보류 계약(ADR-0026) 바로 뒤다.
  sql('checkout_selection_direct', { admin: true, kc: true }),
  sql('admin_payment_test_good', { admin: true }),
  // 결제 대기 주문이 잡은 쿠폰을 새 주문이 그 주문을 닫고 쓴다(QA1 S-D2-08, ADR-0030 확장).
  sql('checkout_unpaid_coupon_handoff', { admin: true, kc: true }),
  // 주문 생성 잠금 순서(migration 20261201200000): 재주문과 새 주문이 겹쳐도 교착하지 않고, 상품 행(이전 미결제 주문의 상품 포함)을 id 순으로 한 번에 잠근 뒤 주문 번호를 채번한다.
  script('order_creation_lock_order_concurrency.sh', 'ORDER_LOCK_ORDER_TEST_SCOPE'),
  sql('home_collection_banners', { admin: true }),
  sql('ip_hall_banners', { admin: true }),
  // 캠페인 노출 설정(스펙 C §4.3): EVENT·POP-UP 구분·장소·카드 바로가기. 쓰기는 RPC 하나, draft 캠페인의 행은 비공개, id 변경·삭제는 행이 따라간다.
  sql('campaign_presentations'),
  // 예전 story/marketing 단계의 쇼핑 스토리·마케팅·상품 상세 연출·리뷰 이벤트다.
  sql('shopping_stories', { kc: true }),
  sql('shopping_story_goods_picker', { kc: true }),
  // QA1 MD 후속: 전시 구성 상품의 고객 화면 미노출 이유(초안·IP 초안·판매 제한·보관)와 다시 열기용 가벼운 읽기.
  sql('goods_display_visibility', { kc: true }),
  sql('goods_relation_visual_compositions', { kc: true }),
  sql('goods_other_compositions', { admin: true, kc: true }),
  // 연관상품 관리 화면의 '공개' 되읽기(migration 20261126154000): 선택창과 저장 뒤 화면이 같은 판정, 판매 제한 상품은 restricted, 운영자 본인의 성인 인증과 무관.
  sql('goods_relations_admin_visibility', { kc: true }),
  sql('story_navigation_and_home_layout'),
  // X SQUARE GNB(ADR-0043): 공개 메뉴 설정이 9개(popups 추가)가 되고 저장된 설정이 옮겨진다.
  sql('store_navigation_popups'),
  sql('marketing_links', { kc: true }),
  script('shopping_stories_concurrency.sh', 'SHOPPING_STORIES_TEST_SCOPE'),
  script('marketing_links_concurrency.sh', 'MARKETING_LINKS_TEST_SCOPE'),
  sql('marketing_in_app_campaigns', { kc: true }),
  script('marketing_in_app_campaigns_concurrency.sh', 'MARKETING_MESSAGES_TEST_SCOPE'),
  sql('customer_target_segments'),
  script('customer_target_segments_concurrency.sh', 'CUSTOMER_SEGMENTS_TEST_SCOPE'),
  sql('store_presentation_settings', { kc: true }),
  script('store_presentation_concurrency.sh', 'STORE_PRESENTATION_TEST_SCOPE'),
  sql('product_detail_presentation', { admin: true, kc: true }),
  sql('product_detail_experiences', { admin: true, kc: true }),
  script('product_detail_experiences_concurrency.sh', 'PRODUCT_DETAIL_EXPERIENCES_TEST_SCOPE'),
  script('product_detail_presentation_concurrency.sh', 'PRODUCT_DETAIL_PRESENTATION_TEST_SCOPE'),
  sql('review_events', { admin: true, kc: true }),
  sql('review_event_exports', { admin: true, kc: true }),
  sql('review_event_templates', { admin: true }),
  script('review_events_concurrency.sh', 'REVIEW_EVENTS_TEST_SCOPE'),
  script('goods_relation_visual_concurrency.sh', 'GOODS_RELATION_VISUAL_TEST_SCOPE'),
  // 지역별 추가배송비 한 번에 저장·적용(migration 20261127104000): 근거 없이 적용, 겹치는 설정은 확인한 목록대로만 정리, 주문 견적이 끊기지 않음, 권한·감사.
  sql('shipping_region_policy_single_save'),
  // 배송비 묶음그룹의 지역표를 근거 없이 저장(위 migration이 공용 검사를 풀었다 — 그 뒤에 둔다): 저장돼 있던 근거 보존, 지역 변경 확인 값·최고 관리자 권한은 그대로.
  sql('shipping_charge_group_region_no_evidence'),
];

const commerce = [
  // full-admin 러너는 운영자 권한이 아직 설정되지 않은(configured=false) DB에서만 돈다.
  run(
    'run-full-admin-sql-tests.py',
    `python3 scripts/run-full-admin-sql-tests.py --scope ci --container ${databaseContainer} --output-dir output/full-admin-sql`,
  ),
  script('goods_transaction_isolated.sh', 'GOODS_TRANSACTION_TEST_SCOPE'),
];

const legacy = [
  // 굿즈 거래 격리 검사(약 5.5분)가 commerce 샤드의 하한이라 선물·정기결제는 이쪽에서 먼저 돈다.
  script('gift_orders_isolated.sh', 'GIFT_ORDER_TEST_SCOPE'),
  script('goods_subscriptions_isolated.sh', 'SUBSCRIPTION_TEST_SCOPE'),
  run(
    'run-database-smoke-tests.sh',
    `OPERATOR_LEGACY_FIXTURE_TEST_SCOPE=1 node scripts/with-legacy-operator-fixtures.mjs --project icons-ip --container ${databaseContainer} -- bash scripts/run-database-smoke-tests.sh`,
  ),
  // legacy fixture가 제거된 뒤의 운영자 경계는 앞 검사가 실패해도 확인한다.
  { ...sql('release_main_admin_contracts'), always: true },
  { ...sql('operator_capability_coverage'), always: true },
  { ...sql('operator_capability_guards'), always: true },
];

export const databaseTestShards = [
  { id: 'operators', title: '운영자 권한·주문 클레임·정산·매장 분석', entries: operators },
  { id: 'catalog', title: '카탈로그·리뷰·관리자 리포트', entries: catalog },
  { id: 'storefront', title: '고객 응대·홈 전시·쇼핑 스토리·리뷰 이벤트', entries: storefront },
  { id: 'commerce', title: '관리자 계약·굿즈 거래', entries: commerce },
  { id: 'legacy', title: '선물·정기결제·legacy 운영자 fixture 회귀', entries: legacy },
];

export function findShard(id) {
  return databaseTestShards.find((shard) => shard.id === id);
}

let activeChild;

// GitHub Actions의 기본 bash step과 같은 `-eo pipefail`로 실행한다.
function runCommand(command) {
  return new Promise((resolve, reject) => {
    activeChild = spawn('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', command], {
      cwd: root,
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    activeChild.on('error', reject);
    activeChild.on('exit', (code, signal) => {
      activeChild = undefined;
      resolve(code ?? (signal ? 128 : 1));
    });
  });
}

const statusLabels = { passed: '통과', failed: '실패', skipped: '건너뜀' };

export function formatSummary(shard, results) {
  const total = results.reduce((sum, result) => sum + result.seconds, 0);
  const counts = Object.fromEntries(
    Object.keys(statusLabels).map((status) => [status, results.filter((result) => result.status === status).length]),
  );
  return [
    `### DB 샤드 \`${shard.id}\` — ${shard.title}`,
    '',
    '| # | 검사 | 결과 | 초 |',
    '|---:|---|---|---:|',
    ...results.map((result, index) => (
      `| ${index + 1} | \`${result.label}\` | ${statusLabels[result.status]} | ${result.seconds.toFixed(1)} |`
    )),
    '',
    `합계 ${total.toFixed(1)}초 · 통과 ${counts.passed} · 실패 ${counts.failed} · 건너뜀 ${counts.skipped}`,
    '',
  ].join('\n');
}

// 첫 실패 뒤의 검사는 건너뛰고(`always` 제외) 샤드를 실패로 끝낸다.
export async function runShard(shard, { execute = runCommand, log = console.log } = {}) {
  const results = [];
  let failed = false;
  for (const [index, entry] of shard.entries.entries()) {
    if (failed && !entry.always) {
      results.push({ label: entry.label, status: 'skipped', seconds: 0 });
      continue;
    }
    log(`::group::[${shard.id} ${index + 1}/${shard.entries.length}] ${entry.label}`);
    log(`$ ${entry.command}`);
    const started = performance.now();
    const code = await execute(entry.command);
    const seconds = (performance.now() - started) / 1000;
    log('::endgroup::');
    if (code === 0) {
      log(`[database-tests] passed ${seconds.toFixed(1)}s ${entry.label}`);
      results.push({ label: entry.label, status: 'passed', seconds });
    } else {
      failed = true;
      log(`::error title=Database test failed::${entry.label} exited with ${code} after ${seconds.toFixed(1)}s`);
      results.push({ label: entry.label, status: 'failed', seconds });
    }
  }
  return { ok: !failed, results };
}

async function main(args) {
  const [option, id] = args;
  if (option === '--list' && id === undefined) {
    for (const shard of databaseTestShards) console.log(shard.id);
    return 0;
  }
  const shard = findShard(id);
  if (!['--print', '--shard'].includes(option) || !shard || args.length !== 2) {
    console.error(`Usage: --list | --print <shard> | --shard <shard> (shards: ${databaseTestShards.map((item) => item.id).join(', ')})`);
    return 2;
  }
  if (option === '--print') {
    for (const entry of shard.entries) console.log(entry.command);
    return 0;
  }
  // 명령은 CI 러너의 일회용 Supabase 컨테이너를 고정 이름으로 가리킨다. 로컬 개발 DB를 건드리지 않도록 막는다.
  if (process.env.CI !== 'true' || process.env.GITHUB_ACTIONS !== 'true') {
    console.error('Refusing to run CI database shards outside GitHub Actions; use --print to inspect the commands.');
    return 2;
  }

  const forward = (signal) => activeChild?.kill(signal);
  process.on('SIGINT', forward);
  process.on('SIGTERM', forward);
  const { ok, results } = await runShard(shard);
  const summary = formatSummary(shard, results);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  console.log(summary);
  return ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
