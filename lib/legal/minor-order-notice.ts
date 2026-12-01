/* 만 19세 미만 회원의 주문 취소 고지(2026-12-01 오픈 점검, T6-F03).
 *
 * 가입은 만 14세부터라(ADR-0009) 만 14~18세 회원도 상품을 살 수 있다. 법정대리인의 동의 없이 주문했다면 본인 또는
 * 법정대리인이 그 주문을 취소할 수 있다는 한 문장을 세 곳이 똑같이 쓴다 — 주문서 결제 동의 영역(components/checkout/
 * PurchaseAcknowledgement), 이용약관 제10조(lib/legal/documents.ts), 주문 확인 메일(lib/email/templates.ts).
 * 문장을 바꾸면 주문서 동의 고지 버전(CHECKOUT_ACKNOWLEDGEMENT_VERSION)도 함께 올린다. */
export const MINOR_ORDER_CANCELLATION_NOTICE =
  '만 19세 미만 회원이 법정대리인의 동의 없이 주문한 경우, 본인 또는 법정대리인이 주문을 취소할 수 있습니다.';
