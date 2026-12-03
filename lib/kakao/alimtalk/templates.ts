/*
 * 카카오 알림톡 가입·주문 안내 템플릿(정본).
 *
 * 알림톡은 카카오가 심사해 승인한 템플릿 본문만 보낼 수 있고, 앱은 템플릿 코드와 #{변수} 값만 넘긴다. 아래 본문·버튼은
 * NHN Cloud 콘솔에 등록할 초안이며 docs/runbooks/kakao-alimtalk.md가 같은 글을 싣는다(templates.test.ts가 대조한다).
 * 본문을 바꾸면 카카오 재심사가 필요하다 — 승인된 본문과 이 파일이 다르면 발송이 템플릿 불일치로 거절된다.
 *
 * 쓰는 원칙(알림톡 심사: 정보성 메시지만):
 *   · 가입 완료·주문·배송 사실을 안내한다. 쿠폰·이벤트·추천 문구를 넣지 않는다.
 *   · 받는 사람의 이름·주소·연락처를 담지 않는다(닉네임은 실명이 아니고, 주소는 받는 분 정보다).
 *   · 링크는 고정 도메인(운영 주소 xsquare.kr, 2026-11-25 전환)에 주문 id만 바꾼다.
 */

export type OrderAlimtalkTemplateName = 'order_confirmation' | 'order_shipped';
export const ORDER_UPDATE_TEMPLATES = [
  'claim_received',
  'refund_completed',
  'claim_closed_zero',
  'dispatch_delayed',
  'dispatch_rescheduled',
  'out_for_delivery',
  'shipment_delivered',
] as const;
export type OrderUpdateTemplate = typeof ORDER_UPDATE_TEMPLATES[number];
export type AlimtalkTemplateName = OrderAlimtalkTemplateName | 'signup_completed' | OrderUpdateTemplate;

export interface AlimtalkTemplateDraft {
  /** NHN 콘솔에 넣을 템플릿 코드 제안(최대 20자). 실제 코드는 env로 받는다. */
  suggestedCode: string;
  name: string;
  body: string;
  buttons: readonly { type: 'WL' | 'DS'; name: string; linkMo?: string; linkPc?: string }[];
  /** 본문·버튼 링크에 쓰인 #{변수}. 발송 때 정확히 이 키들을 채운다. */
  variables: readonly string[];
}

const ORDER_LINK = 'https://xsquare.kr/orders/#{주문ID}';
const orderDetailButton = { type: 'WL', name: '주문 상세 보기', linkMo: ORDER_LINK, linkPc: ORDER_LINK } as const;

export const ALIMTALK_TEMPLATES: Record<AlimtalkTemplateName, AlimtalkTemplateDraft> = {
  claim_received: {
    suggestedCode: 'XSQ_CLAIM_RECEIVED',
    name: '취소·반품 접수 안내',
    body: [
      '[X SQUARE] 취소·반품 접수 안내',
      '',
      '주문 상품의 #{신청유형} 요청이 접수됐어요.',
      '',
      '■ 주문번호: #{주문번호}',
      '■ 접수 상품: #{상품명}',
      '',
      '처리 상황은 주문 상세에서 확인해 주세요.',
    ].join('\n'),
    buttons: [orderDetailButton],
    variables: ['신청유형', '주문번호', '상품명', '주문ID'],
  },
  refund_completed: {
    suggestedCode: 'XSQ_REFUND_DONE',
    name: '환불 처리 완료 안내',
    body: [
      '[X SQUARE] 환불 처리 완료 안내',
      '',
      '아래 상품의 환불 처리가 완료됐어요.',
      '',
      '■ 주문번호: #{주문번호}',
      '■ 환불 상품: #{상품명}',
      '■ 처리 내역: #{처리내역}',
      '■ 결제 환불 금액: #{환불금액}원',
      '',
      '카드 결제는 카드사에 따라 명세서 반영 시점이 달라질 수 있어요.',
    ].join('\n'),
    buttons: [orderDetailButton],
    variables: ['주문번호', '상품명', '처리내역', '환불금액', '주문ID'],
  },
  claim_closed_zero: {
    suggestedCode: 'XSQ_CANCEL_DONE',
    name: '결제 환불액 없는 취소·반품 완료 안내',
    body: [
      '[X SQUARE] 취소·반품 처리 완료 안내',
      '',
      '아래 상품의 #{신청유형} 처리가 완료됐어요.',
      '',
      '■ 주문번호: #{주문번호}',
      '■ 대상 상품: #{상품명}',
      '■ 결제 환불 금액: 0원',
      '',
      '상세 내역은 주문 상세에서 확인해 주세요.',
    ].join('\n'),
    buttons: [orderDetailButton],
    variables: ['신청유형', '주문번호', '상품명', '주문ID'],
  },
  dispatch_delayed: {
    suggestedCode: 'XSQ_SHIP_DELAY',
    name: '출고 지연 및 다음 안내일 안내',
    body: [
      '[X SQUARE] 출고 지연 안내',
      '',
      '주문하신 상품의 출고가 지연되어 일정을 확인하고 있어요.',
      '',
      '■ 주문번호: #{주문번호}',
      '■ 대상 상품: #{상품명}',
      '■ 기존 출고 예정일: #{기존일정}',
      '■ 다음 안내일: #{다음안내일}',
      '',
      '다음 안내일까지 출고 일정을 다시 알려드리겠습니다.',
    ].join('\n'),
    buttons: [orderDetailButton],
    variables: ['주문번호', '상품명', '기존일정', '다음안내일', '주문ID'],
  },
  dispatch_rescheduled: {
    suggestedCode: 'XSQ_SHIP_RESCHEDULE',
    name: '출고 일정 변경 안내',
    body: [
      '[X SQUARE] 출고 일정 안내',
      '',
      '주문하신 상품의 출고 예정일을 안내드려요.',
      '',
      '■ 주문번호: #{주문번호}',
      '■ 대상 상품: #{상품명}',
      '■ 기존 출고 예정일: #{기존일정}',
      '■ 변경된 출고 예정일: #{변경일정}',
      '',
      '상품이 발송되면 다시 알려드릴게요.',
    ].join('\n'),
    buttons: [orderDetailButton],
    variables: ['주문번호', '상품명', '기존일정', '변경일정', '주문ID'],
  },
  out_for_delivery: {
    suggestedCode: 'XSQ_OUT_FOR_DELIVERY',
    name: '배달 출발 안내',
    body: [
      '[X SQUARE] 배달 출발 안내',
      '',
      '택배사에서 아래 운송장의 배달 출발을 확인했어요.',
      '',
      '■ 주문번호: #{주문번호}',
      '■ 배송 건 상품: #{상품명}',
      '■ 택배사: #{택배사}',
      '■ 송장번호: #{송장번호}',
      '',
      '[배송 조회]에서 배송 상황을 확인해 주세요.',
    ].join('\n'),
    buttons: [{ type: 'DS', name: '배송 조회' }, orderDetailButton],
    variables: ['주문번호', '상품명', '택배사', '송장번호', '주문ID'],
  },
  shipment_delivered: {
    suggestedCode: 'XSQ_ORDER_DELIVERED',
    name: '배송 완료 안내',
    body: [
      '[X SQUARE] 배송 완료 안내',
      '',
      '아래 상품의 배송이 완료됐어요.',
      '',
      '■ 주문번호: #{주문번호}',
      '■ 배송 완료 상품: #{상품명}',
      '',
      '상품을 받지 못하셨다면 주문 상세에서 해당 배송 건을 확인해 주세요.',
    ].join('\n'),
    buttons: [orderDetailButton],
    variables: ['주문번호', '상품명', '주문ID'],
  },
  signup_completed: {
    suggestedCode: 'XSQ_SIGNUP_COMPLETE',
    name: '회원가입 완료 안내',
    body: [
      '[X SQUARE] 회원가입 완료 안내',
      '',
      '엑스스퀘어 회원가입이 완료됐어요. 가입해 주셔서 감사합니다.',
      '',
      '직접 가입하지 않으셨다면 고객센터로 문의해 주세요.',
      'https://xsquare.kr/help',
    ].join('\n'),
    buttons: [],
    variables: [],
  },
  order_confirmation: {
    suggestedCode: 'XSQ_ORDER_PAID',
    name: '주문 접수 안내',
    body: [
      '[X SQUARE] 주문 접수 안내',
      '',
      '주문이 접수됐어요.',
      '결제가 확인되어 배송 준비를 시작합니다.',
      '',
      '■ 주문번호: #{주문번호}',
      '■ 주문 상품: #{상품명}',
      '■ 결제금액: #{결제금액}원',
      '',
      '상품이 발송되면 다시 알려 드릴게요.',
    ].join('\n'),
    buttons: [{ type: 'WL', name: '주문 상세 보기', linkMo: ORDER_LINK, linkPc: ORDER_LINK }],
    variables: ['주문번호', '상품명', '결제금액', '주문ID'],
  },
  order_shipped: {
    suggestedCode: 'XSQ_ORDER_SHIPPED',
    name: '상품 발송 안내',
    body: [
      '[X SQUARE] 상품 발송 안내',
      '',
      '주문하신 상품이 발송됐어요.',
      '',
      '■ 주문번호: #{주문번호}',
      '■ 발송 상품: #{상품명}',
      '■ 택배사: #{택배사}',
      '■ 송장번호: #{송장번호}',
      '',
      '아래 [배송 조회] 버튼으로 배송 현황을 확인할 수 있어요.',
    ].join('\n'),
    buttons: [
      { type: 'DS', name: '배송 조회' },
      { type: 'WL', name: '주문 상세 보기', linkMo: ORDER_LINK, linkPc: ORDER_LINK },
    ],
    variables: ['주문번호', '상품명', '택배사', '송장번호', '주문ID'],
  },
};

/** 상품명 변수 한 칸의 최대 길이. 넘치면 말줄임한다(본문이 휴대폰 한 화면 안에 들게). */
export const ALIMTALK_ITEM_SUMMARY_MAX = 40;

/** '첫 상품 외 N건'. 이름이 길면 말줄임하되 '외 N건'은 남긴다. */
export function alimtalkItemSummary(names: readonly string[]): string {
  const cleaned = names.map((name) => name.replace(/\s+/g, ' ').trim()).filter(Boolean);
  if (!cleaned.length) return '주문 상품';
  const suffix = cleaned.length > 1 ? ` 외 ${cleaned.length - 1}건` : '';
  const room = ALIMTALK_ITEM_SUMMARY_MAX - suffix.length;
  const first = [...cleaned[0]];
  const head = first.length > room ? `${first.slice(0, Math.max(1, room - 1)).join('')}…` : cleaned[0];
  return `${head}${suffix}`;
}

export function alimtalkAmount(value: number): string {
  return Math.max(0, Math.round(value)).toLocaleString('ko-KR');
}

export function orderConfirmationParameters(input: {
  orderId: string;
  orderReference: string;
  itemNames: readonly string[];
  total: number;
}): Record<string, string> {
  return {
    주문번호: input.orderReference,
    상품명: alimtalkItemSummary(input.itemNames),
    결제금액: alimtalkAmount(input.total),
    주문ID: input.orderId,
  };
}

export function orderShippedParameters(input: {
  orderId: string;
  orderReference: string;
  itemNames: readonly string[];
  carrierLabel: string;
  trackingNumber: string;
}): Record<string, string> {
  return {
    주문번호: input.orderReference,
    상품명: alimtalkItemSummary(input.itemNames),
    택배사: input.carrierLabel.trim(),
    송장번호: input.trackingNumber.trim(),
    주문ID: input.orderId,
  };
}
