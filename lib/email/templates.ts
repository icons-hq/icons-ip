import type { CheckoutAddress } from '../checkout';
import { krw } from '../format';
import { commerceReferenceLabel } from '../commerce-number';
import { formatOrderDateTime, LEGAL_WITHDRAWAL_NOTICE, orderReferenceLabel } from '../orders';
import type { GoodsTransactionDisplay } from '../goods-transaction';
import { tossBankLabel } from '../payments/toss-bank-codes';
import { MINOR_ORDER_CANCELLATION_NOTICE } from '../legal/minor-order-notice';

/* 트랜잭션 이메일 본문(#180). 순수 함수다 — 네트워크·DB·env를 모르고 입력만 받는다.
 *
 * 메일 클라이언트는 브라우저가 아니다. Gmail은 <style>·<head>를 떼어내고 Outlook은
 * flex·grid·position을 무시한다. 그래서 앱의 "Holographic Midnight"을 그대로 옮기지 않고
 * table 레이아웃 + 인라인 스타일 + 밝은 배경이라는 메일 관용구를 쓴다. 강제 라이트 모드로
 * 렌더되는 클라이언트에서 어두운 서피스가 검게 뭉개지는 문제를 애초에 만들지 않는다. */

export interface OrderEmailItem {
  variantName?: string | null;
  name: string;
  qty: number;
  unitPrice: number;
}

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

export interface OrderConfirmationEmailInput {
  transaction?: GoodsTransactionDisplay;
  giftDelivery?: boolean;
  orderId: string;
  /** 16자리 주문번호. 번호가 없는 옛 기록만 UUID 뒤 8자리로 표기한다. */
  orderNumber?: string | null;
  orderedAt: string;
  items: OrderEmailItem[];
  itemsSubtotal: number;
  shippingFee: number;
  discountTotal?: number;
  /** 주문에 사용한 적립금. 쿠폰 할인과 따로 적어야 굿즈 합계+배송비−할인이 총 결제금액과 맞는다. */
  storeCreditTotal?: number;
  total: number;
  address: CheckoutAddress | null;
  orderUrl: string;
}

/* 고객 메일에는 출고지(창고) 이름을 싣지 않는다(10/14 회의 S7). 배송 건은 배송건번호로만 가리킨다. */
export interface OrderShippedEmailInput {
  giftDelivery?: boolean;
  orderId: string;
  orderNumber?: string | null;
  shipmentId: string;
  shipmentNumber?: string | null;
  items: OrderEmailItem[];
  address: CheckoutAddress | null;
  carrierName?: string | null;
  trackingNumber?: string | null;
  trackingUrl?: string | null;
  orderUrl: string;
}

const ACCENT = '#8B5CFF';
const INK = '#1B1633';
const MUTED = '#6B6685';
const LINE = '#E4E1F0';
const ADDRESS_FALLBACK = '배송지 정보를 확인할 수 없습니다. 주문 상세에서 확인해주세요.';
const TRACKING_FALLBACK = '운송장 정보가 등록되면 주문 상세에서 배송 조회를 할 수 있습니다.';
const GIFT_DELIVERY_PRIVATE = '선물 받는 분이 입력한 주소로 배송됩니다. 받는 분의 주소·연락처·운송장 정보는 구매자에게 공개되지 않습니다.';

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** 메일 본문 링크는 http(s)만 허용한다. javascript: 같은 스킴을 링크로 만들지 않는다. */
export function safeLinkUrl(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  if (!normalized) return null;
  return /^https?:\/\//i.test(normalized) ? normalized : null;
}

function shippingFeeLabel(shippingFee: number) {
  return shippingFee > 0 ? krw(shippingFee) : '무료';
}

function formatPhone(phone: string) {
  const digits = phone.replace(/\D/g, '');
  if (digits.length === 11) return `${digits.slice(0, 3)}-${digits.slice(3, 7)}-${digits.slice(7)}`;
  if (digits.length === 10) return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`;
  return digits;
}

function addressLines(address: CheckoutAddress | null): string[] {
  if (!address) return [ADDRESS_FALLBACK];
  const street = [address.address1, address.address2].filter(Boolean).join(' ');
  return [
    `${address.recipientName} · ${formatPhone(address.phone)}`,
    `(${address.postalCode}) ${street}`,
    ...(address.deliveryNote ? [`배송 메모: ${address.deliveryNote}`] : []),
  ];
}

function itemName(item: OrderEmailItem) {
  return item.variantName ? `${item.name} · ${item.variantName}` : item.name;
}

function itemLine(item: OrderEmailItem) {
  return `${itemName(item)} × ${item.qty}  ${krw(item.unitPrice * item.qty)}`;
}

function textBlock(lines: string[]) {
  return lines.filter((line) => line !== null && line !== undefined).join('\n');
}

function htmlHeading(text: string) {
  return `<tr><td style="padding:24px 24px 8px 24px;font-size:18px;font-weight:700;color:${INK};">${escapeHtml(text)}</td></tr>`;
}

function htmlParagraph(text: string, color = MUTED) {
  return `<tr><td style="padding:0 24px 12px 24px;font-size:13px;line-height:1.7;color:${color};">${escapeHtml(text)}</td></tr>`;
}

function htmlSectionTitle(text: string) {
  return `<tr><td style="padding:16px 24px 6px 24px;font-size:12px;font-weight:700;letter-spacing:.04em;color:${ACCENT};">${escapeHtml(text)}</td></tr>`;
}

function htmlDefinitionRows(rows: [string, string][]) {
  const cells = rows.map(([label, value]) => (
    `<tr>`
    + `<td style="padding:6px 0;font-size:13px;color:${MUTED};white-space:nowrap;">${escapeHtml(label)}</td>`
    + `<td align="right" style="padding:6px 0;font-size:13px;color:${INK};font-weight:600;">${escapeHtml(value)}</td>`
    + `</tr>`
  )).join('');
  return `<tr><td style="padding:0 24px;"><table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">${cells}</table></td></tr>`;
}

function htmlItemRows(items: OrderEmailItem[]) {
  const cells = items.map((item) => (
    `<tr>`
    + `<td style="padding:8px 0;border-bottom:1px solid ${LINE};font-size:13px;color:${INK};">${escapeHtml(itemName(item))}<span style="color:${MUTED};"> × ${item.qty}</span></td>`
    + `<td align="right" style="padding:8px 0;border-bottom:1px solid ${LINE};font-size:13px;color:${INK};font-weight:600;white-space:nowrap;">${escapeHtml(krw(item.unitPrice * item.qty))}</td>`
    + `</tr>`
  )).join('');
  return `<tr><td style="padding:0 24px;"><table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">${cells}</table></td></tr>`;
}

function htmlAddress(address: CheckoutAddress | null) {
  const lines = addressLines(address)
    .map((line) => `<div style="font-size:13px;line-height:1.7;color:${INK};">${escapeHtml(line)}</div>`)
    .join('');
  return `<tr><td style="padding:0 24px 4px 24px;">${lines}</td></tr>`;
}

function htmlButton(url: string, label: string) {
  return `<tr><td style="padding:20px 24px 4px 24px;">`
    + `<a href="${escapeHtml(url)}" style="display:inline-block;padding:12px 20px;border-radius:10px;background:${ACCENT};color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;">${escapeHtml(label)}</a>`
    + `</td></tr>`;
}

/* 푸터의 식별자 라벨은 메일마다 다르다. 주문 메일은 주문번호, 문의 답변 메일은
   문의번호다 — 라벨을 고정하면 문의 메일 푸터가 "주문번호 #12"라고 거짓말을 한다. */
function htmlDocument(reference: string, body: string, referenceLabel = '주문번호') {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="background:#F5F4FA;padding:24px 0;">`
    + `<tr><td align="center">`
    + `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="600" style="max-width:600px;width:100%;background:#FFFFFF;border:1px solid ${LINE};border-radius:14px;font-family:'Apple SD Gothic Neo',-apple-system,'Segoe UI',Roboto,sans-serif;">`
    + `<tr><td style="padding:24px 24px 0 24px;font-size:14px;font-weight:800;letter-spacing:.08em;color:${ACCENT};">X SQUARE</td></tr>`
    + body
    + `<tr><td style="padding:20px 24px 24px 24px;border-top:1px solid ${LINE};font-size:11px;line-height:1.7;color:${MUTED};">`
    + `${escapeHtml(referenceLabel)} ${escapeHtml(reference)} · 이 메일은 발신 전용입니다. 문의는 엑스스퀘어 1:1 문의로 보내주세요.`
    + `</td></tr>`
    + `</table></td></tr></table>`;
}

export function renderOrderConfirmationEmail(input: OrderConfirmationEmailInput): RenderedEmail {
  const reference = orderReferenceLabel(input.orderId, input.orderNumber);
  const orderedAt = formatOrderDateTime(input.orderedAt);
  const subject = `[엑스스퀘어] 주문이 접수됐어요 (주문번호 ${reference})`;
  const totals = input.transaction?.totals;
  const amountRows: [string, string][] = totals ? [
    ['상품 합계', krw(totals.subtotal)], ['복수구매 할인', `−${krw(totals.volumeDiscountTotal)}`],
    ['쿠폰 할인', `−${krw(totals.couponDiscountTotal)}`], ['적립금 사용', `−${krw(totals.storeCreditTotal)}`],
    ['선불 배송비', krw(totals.prepaidShippingTotal)], ['온라인 결제금액', krw(totals.onlineTotal)],
    ...(totals.collectShippingTotal > 0 ? [['착불 배송비 · 수령 시 별도', krw(totals.collectShippingTotal)], ['총 부담금액', krw(totals.customerTotal)]] as [string, string][] : []),
  ] : [
    ['상품 합계', krw(input.itemsSubtotal)], ['배송비', shippingFeeLabel(input.shippingFee)],
    ...(input.discountTotal ? [['쿠폰 할인', `−${krw(input.discountTotal)}`] as [string, string]] : []),
    ...(input.storeCreditTotal ? [['적립금 사용', `−${krw(input.storeCreditTotal)}`] as [string, string]] : []),
    ['총 결제금액', krw(input.total)],
  ];
  const collectLines = input.transaction?.shipping.flatMap(group => group.collector ? [
    `착불 수납 주체: ${group.collector.name} · ${group.collector.method}`, group.collector.instructions,
    `착불 배송비 환급 문의: ${group.collector.refundContact}`,
  ] : []) ?? [];

  const text = textBlock([
    '엑스스퀘어 주문이 접수됐어요.',
    '',
    `주문번호: ${reference}`,
    ...(orderedAt ? [`주문일시: ${orderedAt}`] : []),
    '',
    '[주문 상품]',
    ...input.items.map(itemLine),
    '',
    ...amountRows.map(([label, value]) => `${label}: ${value}`),
    ...collectLines,
    '',
    '[배송지]',
    ...(input.giftDelivery ? [GIFT_DELIVERY_PRIVATE] : addressLines(input.address)),
    '',
    '[청약철회 안내]',
    LEGAL_WITHDRAWAL_NOTICE,
    '',
    '[미성년자 주문 취소 안내]',
    MINOR_ORDER_CANCELLATION_NOTICE,
    '',
    `주문 상세: ${input.orderUrl}`,
  ]);

  const html = htmlDocument(reference, [
    htmlHeading('주문이 접수됐어요'),
    htmlParagraph('결제가 확인됐고 배송 준비를 시작합니다. 아래는 계약내용에 관한 서면입니다.'),
    htmlSectionTitle('주문 정보'),
    htmlDefinitionRows([
      ['주문번호', reference],
      ...(orderedAt ? [['주문일시', orderedAt] as [string, string]] : []),
    ]),
    htmlSectionTitle('주문 상품'),
    htmlItemRows(input.items),
    htmlDefinitionRows(amountRows),
    ...collectLines.map(line => htmlParagraph(line)),
    htmlSectionTitle('배송지'),
    input.giftDelivery ? htmlParagraph(GIFT_DELIVERY_PRIVATE) : htmlAddress(input.address),
    htmlSectionTitle('청약철회 안내'),
    htmlParagraph(LEGAL_WITHDRAWAL_NOTICE, INK),
    htmlSectionTitle('미성년자 주문 취소 안내'),
    htmlParagraph(MINOR_ORDER_CANCELLATION_NOTICE, INK),
    htmlButton(input.orderUrl, '주문 상세 보기'),
  ].join(''));

  return { subject, text, html };
}

export function renderOrderShippedEmail(input: OrderShippedEmailInput): RenderedEmail {
  const reference = orderReferenceLabel(input.orderId, input.orderNumber);
  const shipmentReference = commerceReferenceLabel(input.shipmentId, input.shipmentNumber);
  const subject = `[엑스스퀘어] 상품이 배송을 시작했어요 (주문번호 ${reference})`;
  const carrierName = input.giftDelivery ? null : input.carrierName?.trim() || null;
  const trackingNumber = input.giftDelivery ? null : input.trackingNumber?.trim() || null;
  const trackingUrl = input.giftDelivery ? null : safeLinkUrl(input.trackingUrl);
  const hasTracking = Boolean(carrierName || trackingNumber);

  const trackingRows: [string, string][] = [
    ['주문번호', reference],
    ['배송건번호', shipmentReference],
    ...(carrierName ? [['택배사', carrierName] as [string, string]] : []),
    ...(trackingNumber ? [['운송장번호', trackingNumber] as [string, string]] : []),
  ];

  const text = textBlock([
    '엑스스퀘어 상품이 배송을 시작했어요.',
    '',
    `주문번호: ${reference}`,
    `배송건번호: ${shipmentReference}`,
    ...(carrierName ? [`택배사: ${carrierName}`] : []),
    ...(trackingNumber ? [`운송장번호: ${trackingNumber}`] : []),
    ...(trackingUrl ? [`배송 조회: ${trackingUrl}`] : []),
    ...(hasTracking || input.giftDelivery ? [] : [TRACKING_FALLBACK]),
    '',
    '[이번 배송 상품]',
    ...input.items.map(itemLine),
    '',
    '[배송지]',
    ...(input.giftDelivery ? [GIFT_DELIVERY_PRIVATE] : addressLines(input.address)),
    '',
    `주문 상세: ${input.orderUrl}`,
  ]);

  const html = htmlDocument(reference, [
    htmlHeading('상품이 배송을 시작했어요'),
    htmlParagraph('아래 상품이 배송지로 이동하고 있습니다. 다른 배송 건은 주문 상세에서 확인해주세요.'),
    htmlSectionTitle('배송 정보'),
    htmlDefinitionRows(trackingRows),
    ...(hasTracking || input.giftDelivery ? [] : [htmlParagraph(TRACKING_FALLBACK)]),
    ...(trackingUrl ? [htmlButton(trackingUrl, '배송 조회하기')] : []),
    htmlSectionTitle('이번 배송 상품'),
    htmlItemRows(input.items),
    htmlSectionTitle('배송지'),
    input.giftDelivery ? htmlParagraph(GIFT_DELIVERY_PRIVATE) : htmlAddress(input.address),
    htmlButton(input.orderUrl, '주문 상세 보기'),
  ].join(''));

  return { subject, text, html };
}

export interface GiftRecipientEmailInput {
  orderId: string;
  orderNumber?: string | null;
  stage: 'confirmation' | 'shipped';
  items: { name: string; variantName?: string | null; qty: number }[];
  address: CheckoutAddress;
  giftUrl: string;
  carrierName?: string | null;
  trackingNumber?: string | null;
  trackingUrl?: string | null;
}
/** Recipient messages accept no money, payment, coupon or sender fields. */
export function renderGiftRecipientEmail(input: GiftRecipientEmailInput): RenderedEmail {
  const reference = orderReferenceLabel(input.orderId, input.orderNumber), shipped = input.stage === 'shipped';
  const title = shipped ? '받을 선물의 배송이 시작됐어요' : '받을 선물이 주문됐어요';
  const itemLines = input.items.map(item => `${item.name}${item.variantName ? ` · ${item.variantName}` : ''} × ${item.qty}`);
  const trackingUrl = shipped ? safeLinkUrl(input.trackingUrl) : null;
  const tracking = shipped ? [input.carrierName ? `택배사: ${input.carrierName}` : '', input.trackingNumber ? `운송장번호: ${input.trackingNumber}` : ''].filter(Boolean) : [];
  const text = textBlock([title, '', '[받을 선물]', ...itemLines, '', '[배송지]', ...addressLines(input.address), ...tracking,
    ...(trackingUrl ? [`배송 조회: ${trackingUrl}`] : []), '', `선물함: ${input.giftUrl}`]);
  const html = htmlDocument(reference, [htmlHeading(title), htmlSectionTitle('받을 선물'), ...itemLines.map(line => htmlParagraph(line, INK)),
    htmlSectionTitle('배송지'), htmlAddress(input.address), ...tracking.map(line => htmlParagraph(line)),
    ...(trackingUrl ? [htmlButton(trackingUrl, '배송 조회하기')] : []), htmlButton(input.giftUrl, '선물함 보기')].join(''), '선물 주문번호');
  return { subject: `[엑스스퀘어] ${title}`, text, html };
}

export interface InquiryAnsweredEmailInput {
  /** 문의번호. 운영자와 이용자가 서로 부르는 값이라 uuid가 아니라 순번이다. */
  reference: number;
  categoryLabel: string;
  title: string;
  /** 운영자가 등록한 답변 본문. 줄바꿈은 그대로 살린다. */
  answerBody: string;
  inquiryUrl: string;
  /**
   * 운영자가 먼저 연 문의인지(반품·교환 요청 상세의 [고객에게 문의 보내기], 2026-12-02). 고객이 묻지 않았으니 '답변'이 아니라
   * '안내'로 말하고, 답장은 같은 문의에 남기라고 한다.
   */
  startedByStaff?: boolean;
}

export interface RestockAlertEmailInput {
  goodName: string;
  /** 옵션 단위 신청이면 그 옵션 이름(PD-11). 굿즈 단위(모든 옵션) 신청은 비운다. */
  optionName?: string | null;
  /**
   * 굿즈 상세로 가는 **절대** URL. 메일에는 우리 사이트의 상대 경로를 이어 붙일
   * 기준 문서가 없어 http(s) 여야 하고, `safeLinkUrl` 이 그 조건을 강제한다.
   */
  goodPath: string;
}

/** 재입고 알림 첫 문장. 알림함 본문(DB 트리거)과 같은 문장이다. */
export function restockAlertSentence(goodName: string, optionName?: string | null): string {
  const option = optionName?.trim();
  return option ? `${goodName} · ${option} 옵션이 다시 판매를 시작했어요.` : `${goodName} 상품이 다시 판매를 시작했어요.`;
}

/**
 * 재입고 알림 메일 (#326).
 *
 * 인앱 알림은 goods 트리거가 같은 트랜잭션에서 남긴다. 메일만 밖에서 보낸다 —
 * HTTP 는 트랜잭션에 넣을 수 없고, 메일 실패가 재고 전이를 되돌리면 안 된다.
 *
 * 사실성 게이트가 없다. "다시 판매를 시작했다"는 그 뒤에 또 품절이 나도 그 시점에는
 * 참이었고, 재품절은 재신청이라는 자기 경로를 갖는다.
 */
export function renderRestockAlertEmail(input: RestockAlertEmailInput): RenderedEmail {
  /* 굿즈명·옵션명은 길이 무제한 text 다. claim_email_delivery 가 제목 200자를 넘기면 거부하는데,
     트리거는 이미 notified 로 넘긴 뒤라 그 메일은 영영 못 나간다 — 제목만 자르고
     전체 이름은 본문이 말한다. 옵션 단위 신청은 어느 옵션인지 제목에서도 보인다. */
  const option = input.optionName?.trim();
  const subjectLabel = option ? `${input.goodName} · ${option}` : input.goodName;
  const subjectName = subjectLabel.length > 60
    ? `${subjectLabel.slice(0, 59)}…`
    : subjectLabel;
  const subject = `[엑스스퀘어] 재입고 알림 — ${subjectName}`;
  const goodUrl = safeLinkUrl(input.goodPath);
  const sentence = restockAlertSentence(input.goodName, option);

  const text = textBlock([
    sentence,
    '',
    '수량이 한정적이라 다시 품절될 수 있어요.',
    ...(goodUrl ? ['', `상품 보러 가기: ${goodUrl}`] : []),
  ]);

  const html = htmlDocument(input.goodName, [
    htmlHeading('재입고 알림'),
    htmlParagraph(sentence, INK),
    htmlParagraph('수량이 한정적이라 다시 품절될 수 있어요.'),
    ...(goodUrl ? [htmlButton(goodUrl, '상품 보러 가기')] : []),
  ].join(''), '상품');

  return { subject, text, html };
}

/* 답변 본문의 줄바꿈만 살린다. 문단 태그로 감싸지 않는 이유는 운영자가 목록·인사말을
   자유롭게 쓰기 때문이다 — 빈 줄을 문단으로 해석하면 의도한 간격이 사라진다.
   white-space:pre-wrap으로 들여쓰기·연속 공백도 접지 않는다(R5, MD-0022). 줄바꿈은 <br />로도
   남겨 pre-wrap을 무시하는 메일 클라이언트에서도 줄이 유지된다. 브라우저 폼이 보낸 본문은 CRLF라
   먼저 LF로 맞춘다 — CR이 <br /> 앞에 남으면 HTML 파서가 LF로 바꾸고 pre-wrap이 한 번 더 줄을 바꾼다. */
function htmlAnswerBody(body: string) {
  const lines = body
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => escapeHtml(line))
    .join('<br />');
  return `<tr><td style="padding:0 24px 12px 24px;font-size:14px;line-height:1.8;color:${INK};white-space:pre-wrap;word-break:break-word;">${lines}</td></tr>`;
}

/**
 * 1:1 문의 답변 알림 메일(#253).
 *
 * 답변 본문을 그대로 싣는다. "답변이 등록됐습니다"만 보내고 링크를 누르게 하면
 * 메일함에서 답을 확인할 수 없어 이용자가 같은 질문을 다시 접수한다.
 *
 * 이 메일은 주문 상태에 매이지 않는다 — "답변이 등록됐다"는 사실은 그 뒤에 문의가
 * 종결돼도 계속 참이라 주문 메일 같은 사실성 게이트가 없다.
 */
export function renderInquiryAnsweredEmail(input: InquiryAnsweredEmailInput): RenderedEmail {
  const reference = `#${input.reference}`;
  if (input.startedByStaff) return renderStaffStartedInquiryEmail(input, reference);
  const subject = `[엑스스퀘어] 문의에 답변이 등록됐어요 (문의번호 ${reference})`;

  const text = textBlock([
    '엑스스퀘어 1:1 문의에 답변이 등록됐어요.',
    '',
    `문의번호: ${reference}`,
    `문의 유형: ${input.categoryLabel}`,
    `제목: ${input.title}`,
    '',
    '[답변]',
    input.answerBody,
    '',
    '추가로 궁금한 점이 있으면 같은 문의에 이어서 질문할 수 있습니다.',
    '',
    `문의 상세: ${input.inquiryUrl}`,
  ]);

  const html = htmlDocument(reference, [
    htmlHeading('문의에 답변이 등록됐어요'),
    htmlParagraph('보내주신 1:1 문의에 운영자가 답변했습니다.'),
    htmlSectionTitle('문의 정보'),
    htmlDefinitionRows([
      ['문의번호', reference],
      ['문의 유형', input.categoryLabel],
      ['제목', input.title],
    ]),
    htmlSectionTitle('답변'),
    htmlAnswerBody(input.answerBody),
    htmlParagraph('추가로 궁금한 점이 있으면 같은 문의에 이어서 질문할 수 있습니다.'),
    htmlButton(input.inquiryUrl, '문의 상세 보기'),
  ].join(''), '문의번호');

  return { subject, text, html };
}

function renderStaffStartedInquiryEmail(input: InquiryAnsweredEmailInput, reference: string): RenderedEmail {
  const subject = `[엑스스퀘어] ${input.title}가 도착했어요 (문의번호 ${reference})`;
  const text = textBlock([
    '엑스스퀘어 운영자가 1:1 문의로 안내를 보냈어요.',
    '',
    `문의번호: ${reference}`,
    `문의 유형: ${input.categoryLabel}`,
    `제목: ${input.title}`,
    '',
    '[안내]',
    input.answerBody,
    '',
    '답장이나 사진은 같은 문의에 남겨주세요.',
    '',
    `문의 상세: ${input.inquiryUrl}`,
  ]);
  const html = htmlDocument(reference, [
    htmlHeading(`${input.title}가 도착했어요`),
    htmlParagraph('엑스스퀘어 운영자가 1:1 문의로 안내를 보냈어요.'),
    htmlSectionTitle('문의 정보'),
    htmlDefinitionRows([
      ['문의번호', reference],
      ['문의 유형', input.categoryLabel],
      ['제목', input.title],
    ]),
    htmlSectionTitle('안내'),
    htmlAnswerBody(input.answerBody),
    htmlParagraph('답장이나 사진은 같은 문의에 남겨주세요.'),
    htmlButton(input.inquiryUrl, '문의 열어 답장하기'),
  ].join(''), '문의번호');
  return { subject, text, html };
}

export interface VirtualAccountIssuedEmailInput {
  orderId: string;
  orderNumber?: string | null;
  /** 토스 은행 코드(2·3자리). 이름으로 바꾸지 못하는 코드는 코드를 그대로 보인다. */
  bankCode: string;
  accountNumber: string;
  amount: number;
  /** 입금 기한(ISO). 한국 시간으로 적는다. */
  dueAt: string;
  /** 에스크로(구매안전서비스)를 고른 결제인지. */
  useEscrow: boolean;
  orderUrl: string;
}

/**
 * 토스 가상계좌 입금 안내 메일(ADR-0049). 결제 확정 메일(order_confirmation)과 다르다 —
 * 입금이 확인되기 전이라 "결제가 확인됐다"고 말하지 않고, 입금 계좌와 기한을 알린다.
 * 예금주는 적지 않는다(결제사가 상점 명의로 발급한 수납 계좌라 구매자에게 의미가 없다).
 */
export function renderVirtualAccountIssuedEmail(input: VirtualAccountIssuedEmailInput): RenderedEmail {
  const reference = orderReferenceLabel(input.orderId, input.orderNumber);
  const subject = `[엑스스퀘어] 입금 계좌를 안내해 드려요 (주문번호 ${reference})`;
  const bank = tossBankLabel(input.bankCode);
  const due = formatOrderDateTime(input.dueAt);
  const notices = [
    '입금자명은 주문자와 달라도 괜찮아요. 다만 입금 금액은 아래 금액과 정확히 같아야 해요.',
    '입금 기한이 지나면 주문이 자동으로 취소되고, 이후에는 입금할 수 없어요.',
    '입금은 자동으로 확인돼요. 보통 몇 분 안에 확인되고, 확인되면 주문 확인 메일을 다시 보내드려요.',
    ...(input.useEscrow ? [
      '구매안전서비스(에스크로)가 적용된 결제라, 배송이 완료되면 토스페이먼츠에서 구매확정 메일이 가요.',
    ] : []),
  ];
  const rows: [string, string][] = [
    ['입금 은행', bank],
    ['계좌번호', input.accountNumber],
    ['입금 금액', krw(input.amount)],
    ...(due ? [['입금 기한', due] as [string, string]] : []),
  ];

  const text = textBlock([
    '엑스스퀘어 주문이 접수됐어요. 아래 계좌로 입금해 주세요.',
    '',
    `주문번호: ${reference}`,
    '',
    '[입금 계좌]',
    ...rows.map(([label, value]) => `${label}: ${value}`),
    '',
    '[안내]',
    ...notices.map((line) => `- ${line}`),
    '',
    `주문 상세: ${input.orderUrl}`,
  ]);

  const html = htmlDocument(reference, [
    htmlHeading('입금 계좌를 안내해 드려요'),
    htmlParagraph('주문이 접수됐어요. 입금이 확인되면 결제가 완료되고 배송 준비를 시작해요.'),
    htmlSectionTitle('입금 계좌'),
    htmlDefinitionRows(rows),
    htmlSectionTitle('안내'),
    ...notices.map((line) => htmlParagraph(line)),
    htmlButton(input.orderUrl, '주문 상세 보기'),
  ].join(''));

  return { subject, text, html };
}

export interface DepositReversalEmailInput {
  orderId: string;
  orderNumber?: string | null;
  /** 토스 은행 코드(2·3자리). */
  bankCode: string;
  accountNumber: string;
  amount: number;
  /** 지금 입금 기한(ISO, 결제 조회값). 한국 시간으로 적는다. */
  dueAt: string;
  orderUrl: string;
  /** 기한까지 입금이 없으면 시스템이 주문을 자동 취소하는지 — 아직 나가지 않은 주문만이다(발송된 주문은 취소하지 않는다). */
  autoCancel: boolean;
}

/**
 * 토스 가상계좌 입금 오류 되돌림 — 재입금 안내(ADR-0049 결정 4). 은행이 입금을 취소해 결제가 입금 전으로 돌아갔다. 토스 웹훅 이벤트 문서가
 * "구매자에게 다시 입금하도록 안내"하라고 한다. 고객은 이미 결제 확인 메일을 받았을 수 있으므로 그 메일과 다르다는 것을 먼저 말한다.
 */
export function renderDepositReversalEmail(input: DepositReversalEmailInput): RenderedEmail {
  const reference = orderReferenceLabel(input.orderId, input.orderNumber);
  const subject = `[엑스스퀘어] 입금이 확인되지 않아 다시 입금이 필요해요 (주문번호 ${reference})`;
  const due = formatOrderDateTime(input.dueAt);
  const notices = [
    '은행에서 입금이 취소돼 결제가 완료되지 않았어요. 앞서 받으신 결제 확인 안내와 달리, 아직 입금이 필요해요.',
    '이체 한도 초과나 은행 통신 오류 같은 이유로 은행이 입금을 취소하면 이렇게 돼요. 통장에 출금 내역이 남아 있다면 거래 은행에 확인해 주세요.',
    '같은 계좌로 아래 금액을 입금 기한까지 다시 입금해 주세요. 입금이 확인되면 주문이 그대로 진행돼요.',
    ...(input.autoCancel ? ['입금 기한까지 입금되지 않으면 주문이 자동으로 취소되고, 입금된 돈이 없어 따로 환불할 금액은 없어요.'] : []),
  ];
  const rows: [string, string][] = [
    ['입금 은행', tossBankLabel(input.bankCode)],
    ['계좌번호', input.accountNumber],
    ['입금 금액', krw(input.amount)],
    ...(due ? [['입금 기한', due] as [string, string]] : []),
  ];

  const text = textBlock([
    '엑스스퀘어 주문의 입금이 은행에서 취소돼 확인되지 않았어요. 아래 계좌로 다시 입금해 주세요.',
    '',
    `주문번호: ${reference}`,
    '',
    '[입금 계좌]',
    ...rows.map(([label, value]) => `${label}: ${value}`),
    '',
    '[안내]',
    ...notices.map((line) => `- ${line}`),
    '',
    `주문 상세: ${input.orderUrl}`,
  ]);

  const html = htmlDocument(reference, [
    htmlHeading('입금이 확인되지 않았어요'),
    htmlParagraph('은행에서 입금이 취소돼 아직 결제가 완료되지 않았어요. 입금 기한까지 같은 계좌로 다시 입금해 주세요.'),
    htmlSectionTitle('입금 계좌'),
    htmlDefinitionRows(rows),
    htmlSectionTitle('안내'),
    ...notices.map((line) => htmlParagraph(line)),
    htmlButton(input.orderUrl, '주문 상세 보기'),
  ].join(''));

  return { subject, text, html };
}

export interface DepositReversalCanceledEmailInput {
  orderId: string;
  orderNumber?: string | null;
  amount: number;
  orderUrl: string;
}

/** 입금 오류 되돌림 뒤 입금 기한까지 재입금이 없어 주문을 자동으로 취소했다는 안내(ADR-0049 결정 4). 돈이 들어오지 않았으므로 환불이 없다. */
export function renderDepositReversalCanceledEmail(input: DepositReversalCanceledEmailInput): RenderedEmail {
  const reference = orderReferenceLabel(input.orderId, input.orderNumber);
  const subject = `[엑스스퀘어] 입금이 확인되지 않아 주문이 취소됐어요 (주문번호 ${reference})`;
  const notices = [
    `입금 기한까지 ${krw(input.amount)} 입금이 확인되지 않아 주문을 취소했어요.`,
    '입금된 돈이 없어 따로 환불할 금액은 없어요. 주문에 사용한 쿠폰·적립금은 주문 취소 기준에 따라 돌려드려요.',
    '통장에 출금 내역이 남아 있다면 거래 은행이나 엑스스퀘어 고객센터로 문의해 주세요.',
  ];
  const text = textBlock([
    '엑스스퀘어 주문이 입금 확인 없이 취소됐어요.',
    '',
    `주문번호: ${reference}`,
    '',
    '[안내]',
    ...notices.map((line) => `- ${line}`),
    '',
    `주문 상세: ${input.orderUrl}`,
  ]);
  const html = htmlDocument(reference, [
    htmlHeading('입금이 확인되지 않아 주문이 취소됐어요'),
    htmlSectionTitle('안내'),
    ...notices.map((line) => htmlParagraph(line)),
    htmlButton(input.orderUrl, '주문 상세 보기'),
  ].join(''));
  return { subject, text, html };
}

export interface ClosedAttemptRefundEmailInput {
  orderId: string;
  orderNumber?: string | null;
  amount: number;
  orderUrl: string;
}

/**
 * 이미 닫힌 주문(재주문으로 닫힘·결제 가능 시간 만료 등)에 결제가 승인돼 시스템이 전액 취소했다는 안내(20261202155000). 주문은 다시
 * 열지 않는다 — 상품이 필요하면 새로 주문한다. 결제수단 정보는 싣지 않는다(메일은 다른 사람이 볼 수 있다).
 */
export function renderClosedAttemptRefundEmail(input: ClosedAttemptRefundEmailInput): RenderedEmail {
  const reference = orderReferenceLabel(input.orderId, input.orderNumber);
  const subject = `[엑스스퀘어] 이미 닫힌 주문의 결제를 자동으로 취소했어요 (주문번호 ${reference})`;
  const notices = [
    `이 주문은 결제 전에 이미 닫혀 있었는데 ${krw(input.amount)} 결제가 승인돼, 결제를 전액 취소했어요.`,
    '카드·페이 결제는 결제사에서 바로 취소되고, 결제수단에 따라 돌려받기까지 며칠 걸릴 수 있어요.',
    '주문은 다시 열리지 않아요. 상품이 필요하면 새로 주문해 주세요.',
  ];
  const text = textBlock([
    '엑스스퀘어에서 이미 닫힌 주문의 결제를 자동으로 취소했어요.',
    '',
    `주문번호: ${reference}`,
    '',
    '[안내]',
    ...notices.map((line) => `- ${line}`),
    '',
    `주문 상세: ${input.orderUrl}`,
  ]);
  const html = htmlDocument(reference, [
    htmlHeading('이미 닫힌 주문의 결제를 자동으로 취소했어요'),
    htmlSectionTitle('안내'),
    ...notices.map((line) => htmlParagraph(line)),
    htmlButton(input.orderUrl, '주문 상세 보기'),
  ].join(''));
  return { subject, text, html };
}

export interface RefundAccountRequestEmailInput {
  orderId: string;
  orderNumber?: string | null;
  /** required = 환불할 계좌가 없다 / invalid = 결제대행사가 입력된 계좌를 받지 않았다. */
  code: 'required' | 'invalid';
  claimType: 'cancel' | 'return';
  orderUrl: string;
}

/**
 * 가상계좌 환불 계좌 요청(ADR-0049 결정 5 보강, 2026-11-25). 입금된 가상계좌 주문의 취소·반품 환불은 결제대행사가 구매자 계좌로 송금하는데,
 * 쓸 계좌가 없거나 결제대행사가 계좌를 받지 않아 환불이 멈췄다. 주문 상세에서 계좌를 입력하면 그 계좌로 다시 환불한다.
 * 계좌 원문·일부도 싣지 않는다(메일은 다른 사람이 볼 수 있다).
 */
export function renderRefundAccountRequestEmail(input: RefundAccountRequestEmailInput): RenderedEmail {
  const reference = orderReferenceLabel(input.orderId, input.orderNumber);
  const claimLabel = input.claimType === 'return' ? '반품' : '주문 취소';
  const invalid = input.code === 'invalid';
  const subject = invalid
    ? `[엑스스퀘어] 환불 계좌를 다시 확인해 주세요 (주문번호 ${reference})`
    : `[엑스스퀘어] 환불받을 계좌를 입력해 주세요 (주문번호 ${reference})`;
  const lead = invalid
    ? `${claimLabel} 환불을 입력하신 계좌로 보내지 못했어요. 은행·계좌번호·예금주가 맞는지 확인해 다시 입력해 주세요.`
    : `${claimLabel} 환불을 보낼 계좌가 없어 환불이 멈춰 있어요. 환불받을 계좌를 입력해 주세요.`;
  const notices = [
    '가상계좌로 결제하신 주문은 결제대행사가 입력하신 계좌로 환불해요. 결제한 분 명의의 계좌를 입력해 주세요.',
    '주문 상세의 환불계좌 확인 칸에서 은행을 고르고 계좌번호(숫자만)와 예금주를 입력하면 그 계좌로 환불을 다시 진행해요.',
    '은행 처리에 영업일 기준 2일 정도 걸려요. 궁금한 점은 1:1 문의로 알려 주세요.',
  ];
  const text = textBlock([
    lead,
    '',
    `주문번호: ${reference}`,
    '',
    '[안내]',
    ...notices.map((line) => `- ${line}`),
    '',
    `주문 상세: ${input.orderUrl}`,
  ]);
  const html = htmlDocument(reference, [
    htmlHeading(invalid ? '환불 계좌를 다시 확인해 주세요' : '환불받을 계좌를 입력해 주세요'),
    htmlParagraph(lead),
    htmlSectionTitle('안내'),
    ...notices.map((line) => htmlParagraph(line)),
    htmlButton(input.orderUrl, '주문 상세에서 계좌 입력하기'),
  ].join(''));
  return { subject, text, html };
}

export interface MemberWithdrawalRequestedEmailInput {
  /** 탈퇴가 처리될 날(KST, 예: '2027년 1월 1일'). */
  scheduledDate: string;
  /** 철회하는 화면(설정 > 회원 탈퇴). */
  settingsUrl: string;
}

/** 고객이 직접 신청한 탈퇴의 접수 안내. 본인이 신청하지 않았다면 예정일 전에 철회할 수 있게 한다. */
export function renderMemberWithdrawalRequestedEmail(input: MemberWithdrawalRequestedEmailInput): RenderedEmail {
  const subject = '[엑스스퀘어] 회원 탈퇴 신청이 접수됐어요';
  const lines = [
    `${input.scheduledDate}에 탈퇴가 처리돼요. 그 전까지는 로그인해 주문·배송 조회와 취소·반품·교환, 1:1 문의를 이용할 수 있어요.`,
    '탈퇴 신청 중에는 새로 주문할 수 없고, 광고성 정보 수신 동의는 신청할 때 철회됐어요.',
    '마음이 바뀌면 처리일 전에 설정의 회원 탈퇴에서 [탈퇴 철회]를 눌러 주세요.',
    '직접 신청하지 않았다면 바로 로그인해 탈퇴를 철회하고 비밀번호를 바꿔 주세요.',
  ];
  const text = textBlock([
    '엑스스퀘어 회원 탈퇴 신청이 접수됐어요.',
    '',
    ...lines.map((line) => `- ${line}`),
    '',
    `회원 탈퇴 화면: ${input.settingsUrl}`,
  ]);
  const html = htmlDocument(input.scheduledDate, [
    htmlHeading('회원 탈퇴 신청이 접수됐어요'),
    ...lines.map((line) => htmlParagraph(line)),
    htmlButton(input.settingsUrl, '탈퇴 신청 확인·철회하기'),
  ].join(''), '탈퇴 처리 예정일');
  return { subject, text, html };
}

export interface MemberWithdrawalCompletedEmailInput {
  /** 탈퇴를 처리한 날(KST, 예: '2027년 1월 1일'). */
  processedDate: string;
}

/** 직접 신청한 탈퇴의 처리 완료 안내. 처리 뒤에는 로그인할 수 없으므로 링크 없이 남는 기록과 재가입 제한만 알린다. */
export function renderMemberWithdrawalCompletedEmail(input: MemberWithdrawalCompletedEmailInput): RenderedEmail {
  const subject = '[엑스스퀘어] 회원 탈퇴가 처리됐어요';
  const lines = [
    '그동안 엑스스퀘어를 이용해 주셔서 감사합니다. 이 계정으로는 더 이상 로그인할 수 없어요.',
    '법령에 따라 보관해야 하는 주문·결제 기록과 1:1 문의 기록만 정해진 기간 동안 따로 보관한 뒤 파기하고, 나머지 개인정보는 파기했어요.',
    '부정 이용을 막기 위해 오늘부터 1년 동안은 같은 이메일 주소나 같은 소셜 로그인 계정으로 다시 가입할 수 없어요.',
  ];
  const text = textBlock(['엑스스퀘어 회원 탈퇴가 처리됐어요.', '', ...lines.map((line) => `- ${line}`)]);
  const html = htmlDocument(input.processedDate, [
    htmlHeading('회원 탈퇴가 처리됐어요'),
    ...lines.map((line) => htmlParagraph(line)),
  ].join(''), '탈퇴 처리일');
  return { subject, text, html };
}
