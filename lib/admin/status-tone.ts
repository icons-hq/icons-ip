/**
 * 상태 → 색 tone의 단일 진실원(ADR-0029).
 *
 * 같은 상태는 모든 화면에서 같은 색이다. 화면은 tone을 직접 고르지 않고 이 표를 거쳐 AdminStatusBadge에 넘긴다.
 * 색만으로 뜻을 전하지 않도록 배지는 항상 상태 이름을 글자로 함께 보인다.
 *
 * - neutral: 끝났거나 조용한 상태(초안·종결·보관·거래확정)
 * - info: 진행 중(배송중·검토중·예약)
 * - success: 정상 완료(배송완료·답변 완료·공개)
 * - warning: 우리가 곧 처리해야 함(신규주문·미답변·임박). 고객을 기다리는 상태(입금 대기·선물 수락 대기)는 neutral이다
 * - danger: 문제·중단(취소·거부·품절·실패)
 */
export type AdminTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

const STATUS_TONES = {
  /** 주문 상태 — lib/admin/orders ADMIN_ORDER_STATUS_LABELS */
  order: { pending: 'neutral', paid: 'warning', confirmed: 'info', shipping: 'info', delivered: 'success', done: 'neutral', canceled: 'danger' },
  /** 티켓 예매 상태 */
  ticketOrder: { pending: 'warning', paid: 'success', canceled: 'danger' },
  /** 결제 상태 */
  payment: { pending: 'warning', paid: 'success', canceled: 'danger', failed: 'danger', refunded: 'neutral' },
  /** 클레임 단계 — lib/orders/claims ORDER_CLAIM_STAGE_LABELS */
  claim: { requested: 'warning', in_review: 'info', collecting: 'info', collected: 'warning', on_hold: 'neutral', processing: 'info', needs_review: 'danger', completed: 'success', rejected: 'neutral', withdrawn: 'neutral' },
  /** 고객문의 */
  inquiry: { open: 'warning', answered: 'success', closed: 'neutral' },
  /** 상품문의 */
  question: { awaiting: 'warning', answered: 'success', hidden: 'neutral' },
  /** 리뷰 */
  review: { visible: 'success', hidden: 'neutral' },
  /** 신고 */
  report: { open: 'warning', reviewing: 'info', resolved: 'success', dismissed: 'neutral' },
  /** 게시 상태(상품·IP 등) */
  publication: { draft: 'neutral', published: 'success', archived: 'neutral', unknown: 'warning' },
  /** 판매 상태(운영) */
  operation: { active: 'success', stopped: 'danger', unknown: 'warning' },
  /** 재고 */
  stock: { ok: 'success', low: 'warning', soldout: 'danger' },
  /** 전시·노출 */
  display: { active: 'success', scheduled: 'info', ended: 'neutral', inactive: 'neutral' },
  /** 쇼핑스토리 */
  story: { scheduled: 'info', active: 'success', ended: 'neutral' },
  /** 캠페인 */
  campaign: { draft: 'neutral', published: 'success', ended: 'neutral' },
  /** 쿠폰 */
  coupon: { active: 'success', archived: 'neutral', scheduled: 'info', ended: 'neutral' },
  /** 마케팅 메시지 */
  marketing: { draft: 'neutral', queued: 'info', processing: 'info', completed: 'success', blocked: 'warning', canceled: 'neutral', expired: 'warning' },
  /** 선물 */
  gift: { awaiting_acceptance: 'neutral', accepted: 'info', ordered: 'success', declined: 'neutral', expired: 'neutral', canceled: 'danger' },
  /** 티켓 */
  ticket: { valid: 'success', used: 'neutral', refunded: 'neutral' },
  /** 판매 준비 */
  readiness: { ready: 'success', blocked: 'warning', review_required: 'warning', unknown: 'warning' },
  /* 화면군별 상태. 새 상태는 자기 화면군 줄 아래에만 더한다(병렬 작업 합칠 때 겹치지 않게). */
  // [sales]
  /** 배송 건 — lib/orders/shipments ShipmentStatus */
  shipment: { ready: 'info', shipping: 'info', delivered: 'success', canceled: 'danger' },
  /** 환불 원장 — lib/orders refundStatusLabel */
  refund: { requested: 'warning', awaiting_transfer: 'warning', done: 'success', failed: 'danger' },
  /** 무통장 환불 송금 단계 — lib/admin/bank-transfer-refund phase */
  refundTransfer: { not_confirmed: 'warning', awaiting_transfer: 'warning', completed: 'success' },
  /** 미결제 무통장의 결제 시도. 입금 대기는 이 목록의 평상 상태라 조용히 둔다(전 행이 주의색이면 기한 임박 신호가 죽는다). missing은 원장이 없는 주문.
   *  awaiting_deposit(토스 가상계좌 입금 대기)도 고객을 기다리는 상태라 조용히 둔다 */
  unpaid: { prepared: 'neutral', confirming: 'info', needs_review: 'danger', unknown: 'danger', missing: 'danger', awaiting_deposit: 'neutral' },
  /** 굿즈 결제 시도 상태 — lib/admin/orders GOODS_PAYMENT_ATTEMPT_STATE_LABELS. 입금 대기(가상계좌)는 고객을 기다리는 상태라 조용히 둔다 */
  paymentAttempt: { prepared: 'neutral', confirming: 'info', approved: 'success', declined: 'danger', canceled: 'danger', unknown: 'warning', needs_review: 'danger', awaiting_deposit: 'neutral' },
  /** 토스 가상계좌 입금 상태 — lib/admin/orders ADMIN_VIRTUAL_ACCOUNT_STATE_LABELS(ADR-0049). 입금 대기는 고객을 기다리는 상태라 조용히,
   *  기한이 지났는데 닫히지 않은 확인 중은 우리가 지켜볼 일이다. 입금 없이 닫힌 계좌는 끝난 일이다 */
  virtualAccount: { awaiting: 'neutral', deposited: 'success', reversed: 'danger', checking: 'warning', closed: 'neutral' },
  /** 에스크로 배송 정보 등록 — lib/admin/orders ADMIN_ESCROW_DELIVERY_STATE_LABELS. 자동 등록이 안 된 건(직접 등록 필요)만 위험색이다 */
  escrowDelivery: { waiting: 'neutral', ready: 'info', registered: 'success', skipped: 'neutral', manual_required: 'danger' },
  /** 결제사 에스크로 거래 상태 — lib/admin/orders ADMIN_ESCROW_STATUS_LABELS. 구매자 취소 신청은 우리가 처리할 일이다 */
  escrowStatus: { IN_PROGRESS: 'info', CANCEL_REQUESTED: 'warning', CONFIRMED: 'success', CANCELED: 'neutral' },
  /** 가상계좌 환불 은행 송금 — lib/admin/orders ADMIN_VIRTUAL_ACCOUNT_REFUND_STATE_LABELS(ADR-0049 결정 5 보강) */
  virtualAccountRefund: { pending: 'info', completed: 'success', failed: 'danger', resolved: 'neutral' },
  /** 반품·교환 배송비 청구 — lib/orders/claim-fees */
  claimFee: { unpaid: 'warning', reported: 'warning', paid: 'success', waived: 'neutral', voided: 'neutral', refund_due: 'danger', refunded: 'success' },
  /** 정기구매 신청 — lib/subscriptions/model. 해지는 이미 끝난 건이라 조용히 두고 처리할 '변경 내용 확인 필요'만 띄운다 */
  subscription: { draft: 'neutral', awaiting_first_payment: 'info', active: 'success', paused: 'neutral', needs_confirmation: 'warning', canceled: 'neutral' },
  /** 정기구매 회차 결제 */
  subscriptionCycle: { draft: 'neutral', ready: 'info', prepared: 'info', dispatching: 'info', unknown: 'warning', needs_review: 'danger', approved: 'success', declined: 'danger', canceled: 'danger', skipped: 'neutral' },
  /** 배송 건별 지연 안내 결과 — lib/admin/shipment-delay-notice */
  delayNotice: { sent: 'success', partial_failed: 'warning', pending: 'info', unknown: 'warning', not_sent: 'neutral' },
  /** 지연 안내 채널별 결과 — lib/admin/order-delay-notices */
  delayNoticeChannel: { prepared: 'neutral', queued: 'info', processing: 'info', sent: 'success', failed: 'danger', unknown: 'warning', suppressed: 'neutral' },
  /** 예약 일정 변경 안내의 SMS 결과 — lib/admin/preorder-schedule-change. 수신 동의 없음 같은 제외는 조용히 둔다 */
  delayNoticeSms: { queued: 'info', processing: 'info', sent: 'success', failed: 'danger', unknown: 'warning', skipped: 'neutral' },
  /** 배송 안내 메일 작업 */
  shipmentEmail: { pending: 'info', processing: 'info', completed: 'success', review: 'danger' },
  /** 배송완료 근거 — lib/admin/shipment-tracking(QNA-028). 택배 추적 스위치가 켜진 때만 보인다. 수동 처리는 평상 상태라 조용히 둔다 */
  shipmentDeliveredBy: { tracking: 'success', manual: 'neutral' },
  /** 택배 추적 최근 상태 — lib/fulfillment/tracking TRACKING_EVENT_STATUSES. 반송·배송 이상만 확인을 부른다 */
  trackingEvent: { accepted: 'info', in_transit: 'info', out_for_delivery: 'info', delivered: 'success', exception: 'danger', returned: 'danger', unknown: 'neutral' },
  /** 배송 확인 필요 — lib/admin/shipment-tracking ShipmentTrackingAttention. 반송·이상은 문제, 기록 없음·멈춤은 우리가 확인할 일 */
  trackingAttention: { returned: 'danger', exception: 'danger', no_record: 'warning', stalled: 'warning' },
  /** 착불 배송비 수납 — lib/admin/shipping-collect-events */
  shippingCollect: { planned: 'info', collected: 'success', void: 'neutral', refund_review: 'warning', refunded: 'neutral', mismatch: 'danger' },
  /** 주문제작 — lib/order-production */
  production: { pending: 'warning', started: 'info', completed: 'success', canceled: 'danger' },
  /** PG 정산 거래 구분 — lib/settlements/report. 승인은 평상 상태라 조용히 두고 취소 줄만 구분한다 */
  pgSettlementKind: { approval: 'neutral', cancel: 'danger' },
  /** PG 정산 수집 시점 대조 — lib/settlements/report */
  pgSettlementMatch: { matched: 'success', unlinked: 'warning', mismatch: 'danger' },
  /** 교환 재출고 배송 건(출고지)별 — lib/admin/claim-reshipments. 회수 생략은 회수품 재고 복원이 없어 확인할 일로 띄우고,
   *  주문제작 교환품 제작 대기는 재출고 전에 끝낼 일이라 같은 경고 색이다 */
  claimReshipment: { pending: 'neutral', production: 'warning', reshipped: 'info', delivered: 'success', waived: 'warning' },
  /** 반품 자동 회수 접수(QNA-032) — lib/admin/claim-return-pickup. 자동 수거 실패·취소 실패만 확인을 부른다 */
  claimReturnPickup: { pending: 'info', failed: 'danger', requested: 'info', collected: 'success', cancel_pending: 'info', cancel_failed: 'danger', canceled: 'neutral' },
  /** 재고 부족 부분 취소 — lib/orders/partial-cancellation(ADR-0032). 결제확인필요는 출고를 막고 있어 위험색, 송금 대기는 우리가 보낼 돈이다 */
  partialCancellation: { processing: 'info', needs_review: 'danger', rejected: 'neutral', completed: 'success', awaiting_transfer: 'warning' },
  /** 주문 출고 보류 사유 — lib/admin/fulfillment-holds. 테스트 결제·결제사 취소·입금 오류 되돌림은 돈이 들어오지 않았거나 돌려준 주문이라
   *  출고를 막는 위험색이다. 에스크로 취소 요청은 구매자의 취소 신청을 우리가 처리할 일이라 클레임 접수(requested)와 같은 경고색이다.
   *  blocked는 사유를 모르는 화면(발송·배송현황의 배송 건)에서 아직 나가지 않은 배송 건의 보류, shipped는 이미 발송된
   *  주문의 보류(출고를 막지 않는 경고)다 */
  fulfillmentHold: { admin_payment_test: 'danger', test_payment: 'danger', provider_canceled: 'danger', deposit_reversed: 'danger', escrow_cancel_requested: 'warning', blocked: 'danger', shipped: 'warning' },
  /** 출고지시 뒤 취소 전 창고 회신 판정 — lib/admin/warehouse-stop(ADR-0046). 회신이 없거나 이미 쓴 회신은 우리가 처리할 일,
   *  이미 출고 회신은 취소를 막는 위험색이다 */
  warehouseStop: { required: 'warning', stopped: 'success', already_shipped: 'danger', used: 'warning', not_applicable: 'neutral' },
  /** 취소 뒤 출고 발견 — lib/admin/warehouse-stop. 처리 대기는 환불한 주문의 물건이 나간 상태라 위험색, 손실 처리는 끝난 일이다 */
  canceledDispatch: { open: 'danger', returned: 'success', lost: 'neutral' },
  // [cs]
  /** 상담하기 대화 상태 — lib/admin/inquiry-chat CHAT_STATUS_OPTIONS. 답변 뒤 대화가 이어지는 '진행중'은 진행 색이고, 고객문의의 '답변 완료'와 뜻이 달라 별도 줄이다 */
  inquiryChat: { open: 'warning', answered: 'info', closed: 'neutral' },
  /** 고객문의 답변 만족도 — lib/inquiry-satisfaction */
  inquirySatisfaction: { satisfied: 'success', dissatisfied: 'danger', unrated: 'neutral' },
  /** 상품문의 노출 */
  questionVisibility: { visible: 'success', hidden: 'neutral' },
  /** BEST 리뷰 선정 — lib/review-best */
  reviewBest: { selected: 'success', not_selected: 'neutral', needs_review: 'warning' },
  /** BEST 리뷰 적립금 보상 — lib/admin/customer-rewards */
  reviewBestReward: { none: 'neutral', disabled: 'neutral', pending: 'info', paid: 'success', revoked: 'neutral', capped: 'warning', skipped: 'neutral' },
  /** 리뷰이벤트 — lib/review-events */
  reviewEvent: { scheduled: 'info', active: 'success', closed: 'warning', ready: 'warning', announced: 'neutral', archived: 'neutral' },
  /** 회원 계정 */
  member: { active: 'success', suspended: 'danger', withdrawal_scheduled: 'warning', withdrawn: 'neutral' },
  memberVerificationLimit: { available: 'neutral', limited: 'warning' },
  /** 카카오 연결 해제 탈퇴 검토 대기의 처리 방법 — lib/admin/kakao-unlink-withdrawal. 카카오계정 탈퇴는 알림으로 우리가 처리할 일,
   *  연결만 끊은 회원은 회원의 1:1 문의를 기다리는 일이다 */
  kakaoUnlinkWithdrawal: { account_closed: 'warning', member_request: 'neutral' },
  /** 회원 권한(profiles.role). 관리자만 눈에 띄게 한다 */
  memberRole: { admin: 'info', staff: 'neutral', user: 'neutral' },
  /** 매니저 역할 — lib/admin/access MANAGER_ROLES. 통합 매니저만 눈에 띄게 한다 */
  managerRole: { owner: 'info', primary: 'neutral', deputy: 'neutral', influencer: 'neutral', agency: 'neutral', logistics: 'neutral' },
  /** 메일 발송 — lib/email/dedupe */
  emailDelivery: { pending: 'info', sent: 'success', failed: 'danger' },
  /** 매니저 초대 — lib/admin/operator-invitations */
  operatorInvitation: { pending: 'warning', accepted: 'success', cancelled: 'neutral', replaced: 'neutral', expired: 'neutral' },
  /** 매니저 초대 메일 — invitationEmailLabel이 돌려주는 상태 이름 */
  operatorInvitationEmail: { '전달 완료': 'success', '발송 접수': 'info', '발송 처리 중': 'info', '발송 대기': 'neutral', '전달 지연': 'warning', '재초대 필요': 'warning', '결과 확인 필요': 'warning', '발송 설정 확인 필요': 'warning', '발송 실패': 'danger' },
  // [catalog]
  /** 이벤트 — 화면 이름 그대로 저장된 값이다. 아직 안 연 것(예정)은 파랑, 지금 팔거나 열려 있는 것(예매중·진행중)은 초록이다 */
  event: { 예정: 'info', 예매중: 'success', 진행중: 'success', 종료: 'neutral' },
  /** 티켓 회차 정원 */
  ticketAllocation: { open: 'success', full: 'danger', empty: 'neutral' },
  /** 상품공지사항 전시 */
  goodsAnnouncement: { waiting: 'info', shown: 'success', stopped: 'neutral' },
  /** 연관상품 편성 전시 */
  goodsRelation: { scheduled: 'info', active: 'success', stopped: 'neutral', ended: 'neutral' },
  /** 그룹상품 연결 */
  goodsGroup: { active: 'success', archived: 'neutral' },
  /** 상품 엑셀 검증 분류 */
  goodsImport: { new: 'success', update: 'info', unchanged: 'neutral', error: 'danger' },
  /** 사방넷 열 인식 */
  sabangnetColumn: { confirmed: 'success', guessed: 'warning', remembered: 'neutral', known: 'neutral', unknown: 'warning', duplicate: 'warning', manual: 'neutral' },
  /** 카테고리 일괄 등록 줄별 결과 */
  categoryBulk: { created: 'success', skipped: 'neutral', failed: 'danger' },
  /** 재고 파일 대조 행 — lib/admin/stock-reconcile stockReconcileRowState. 부족(창고가 다 보낼 수 없음)만 위험색이다.
   *  adjusted는 기준 시각 뒤 재고를 직접 바꾼 기록이 있어 반영 전에 확인해야 하는 행 표시다 */
  stockReconcile: { same: 'neutral', increase: 'info', decrease: 'warning', shortage: 'danger', adjusted: 'warning' },
  /** 안전재고 요약 메일 발송 — lib/admin/stock-safety-digest */
  stockDigest: { queued: 'info', processing: 'info', sent: 'success', failed: 'danger', unknown: 'warning', suppressed: 'neutral' },
  /** 할인 프로모션 — lib/admin/discount-promotions DiscountPromotionPhase. 중지는 끝난 것과 같은 조용한 색이다 */
  discountPromotion: { scheduled: 'info', running: 'success', ended: 'neutral', stopped: 'neutral' },
  /** 전시 상품 여러 줄·엑셀 추가의 줄별 결과 — components/admin/GoodBulkAddPanel. 못 찾은 줄·한도를 넘어 담지 못한 줄은 확인을 부른다.
   *  notVisible은 담았거나 담을 상품이 고객 화면에 보이지 않음(비공개·보관됨·찾을 수 없음)이다 — 운영자가 숨긴 리뷰·문의(hidden)와 달리
   *  담기는 막지 않지만 그 전시에서 빠지므로 전시 목록·결과 줄에서 확인을 부른다(components/admin/DisplayGoodVisibility) */
  goodReference: { ready: 'success', blocked: 'neutral', missing: 'warning', overLimit: 'warning', notVisible: 'warning' },
  /** ERP 연결 상품 반영 미리보기 행 — components/admin/ErpLinkedGoodsPanel. 이미 있던 바코드가 바뀌는 행은 출고 대조 확인을 부른다 */
  erpLinkedGoods: { apply: 'info', barcode_changed: 'warning', skip: 'neutral', failed: 'danger' },
  /** 상품 목록 옵션별 재고 창의 옵션별 저장 결과 — components/admin/GoodsOptionStockDialog. 저장하지 못했거나 결과를 모르는 옵션은 다시 확인을 부른다 */
  optionStockEdit: { saved: 'success', recheck: 'warning', uncertain: 'warning' },
  /** 상품 목록의 판매기간·예약판매 상태 — 고객 화면 문구 그대로(lib/goods-sale-period goodsSaleUnavailableLabel,
   *  lib/goods-preorders preorderUnavailableLabel)이고, 접수 전 예약판매만 목록 이름 '예약 접수 전'이다(lib/admin/goods-list
   *  GOODS_LIST_PREORDER_NOT_OPEN_LABEL — '판매 예정' 건수 칸은 판매기간 시작 전만 센다). 시작·접수 전은 아직 열지 않은 것(파랑),
   *  물량 마감은 품절과 같은 위험색, 판매기간·접수가 끝나거나 멈춘 것은 조용한 색이다 */
  goodsSaleState: { '판매 예정': 'info', '예약 접수 전': 'info', '판매 종료': 'neutral', '예약 물량 마감': 'danger', '예약 접수 종료': 'neutral', '예약 접수 중지': 'neutral' },
  // [ops]
  /** 쿠폰 혜택상태(lib/admin/coupons couponPhase) — 중지는 coupon.archived(보관)와 같은 색이다. */
  couponPhase: { scheduled: 'info', live: 'success', ended: 'neutral', stopped: 'neutral' },
  /** 쿠폰 지정 발급 작업 */
  couponIssue: { prepared: 'info', invalid: 'warning', completed: 'success', failed: 'danger' },
  /** 설정 항목(출고지·배송비 묶음그룹·템플릿 등)의 사용 상태 */
  setting: { active: 'success', inactive: 'neutral', archived: 'neutral' },
  /** 지역 추가 배송비 정책 버전. 중단은 신규 주문 차단과 이어져 확인이 필요하다(초안과 다른 색이다). */
  regionPolicy: { draft: 'neutral', scheduled: 'info', active: 'success', retired: 'warning' },
  /** 적립금 일괄 지급 작업 */
  creditBatch: { prepared: 'warning', invalid: 'warning', completed: 'success', failed: 'danger' },
  /** 자동 작업 상태 — lib/admin/system-health systemJobState. 실패 중·멈춤은 문제, 기록 없음·꺼짐은 판단할 수 없어 조용히 둔다 */
  systemJob: { ok: 'success', failing: 'danger', stalled: 'danger', unrecorded: 'neutral', inactive: 'neutral' },
  /** 미종결 결제 시도 사유 — lib/admin/system-health. 결제사와 원장이 어긋난 건은 사람이 봐야 해 위험, 나머지는 다시 확인할 일이다 */
  unresolvedPayment: { unknown: 'warning', confirming_stalled: 'warning', needs_review: 'danger', awaiting_deposit: 'warning' },
  /** 개인정보 접속기록의 이상 징후 — lib/admin/pii-access-log PII_ACCESS_FLAG_LABELS. 점검자가 먼저 볼 것(근무시간 외)과 경위를 물을 것(대량·몰아보기). */
  piiAccessFlag: { off_hours: 'warning', bulk: 'danger', burst: 'danger' },
} as const satisfies Record<string, Record<string, AdminTone>>;

export type AdminStatusDomain = keyof typeof STATUS_TONES;

/** 도메인·상태값의 tone. 표에 없는 값은 눈에 띄지 않게 neutral로 둔다(모르는 상태를 초록·빨강으로 보이지 않는다). */
export function statusTone(domain: AdminStatusDomain, status: string | null | undefined): AdminTone {
  if (!status) return 'neutral';
  const tones: Record<string, AdminTone> = STATUS_TONES[domain];
  return tones[status] ?? 'neutral';
}
