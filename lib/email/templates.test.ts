import { describe, expect, it } from 'vitest';
import { LEGAL_WITHDRAWAL_NOTICE } from '../orders';
import { MINOR_ORDER_CANCELLATION_NOTICE } from '../legal/minor-order-notice';
import {
  renderInquiryAnsweredEmail,
  renderOrderConfirmationEmail,
  renderOrderShippedEmail,
  renderRestockAlertEmail,
  renderVirtualAccountIssuedEmail,
  renderDepositReversalEmail,
  renderDepositReversalCanceledEmail,
  renderClosedAttemptRefundEmail,
  renderMemberWithdrawalCompletedEmail,
  renderMemberWithdrawalRequestedEmail,
  restockAlertSentence,
} from './templates';

const ORDER_ID = 'b2f8a1c4-3d5e-4f6a-8b7c-9d0e1f2a3b4c';

const address = {
  recipientName: '박상우',
  phone: '01012345678',
  postalCode: '04524',
  address1: '서울시 중구 세종대로 110',
  address2: '3층',
};

function confirmationInput(overrides: Partial<Parameters<typeof renderOrderConfirmationEmail>[0]> = {}) {
  return {
    orderId: ORDER_ID,
    orderedAt: '2026-08-07T02:30:00.000Z',
    items: [
      { name: '홍실 아크릴 블록', qty: 2, unitPrice: 12_000 },
      { name: '오로라 아크릴 키링', qty: 1, unitPrice: 9_000 },
    ],
    itemsSubtotal: 33_000,
    shippingFee: 3_000,
    total: 36_000,
    address,
    orderUrl: `https://iconsip.com/orders/${ORDER_ID}`,
    ...overrides,
  };
}

function shippedInput(overrides: Partial<Parameters<typeof renderOrderShippedEmail>[0]> = {}) {
  return {
    orderId: ORDER_ID,
    shipmentId: '00000000-0000-4000-8000-000000044701',
    items: [{ name: '홍실 아크릴 블록', qty: 1, unitPrice: 12_000 }],
    address,
    carrierName: null,
    trackingNumber: null,
    trackingUrl: null,
    orderUrl: `https://iconsip.com/orders/${ORDER_ID}`,
    ...overrides,
  };
}

describe('renderOrderConfirmationEmail', () => {
  it('적립금을 쓰지 않은 주문에는 적립금 줄을 넣지 않는다', () => {
    const email = renderOrderConfirmationEmail(confirmationInput());
    expect(email.text).not.toContain('적립금 사용');
  });

  it('적립금 사용액을 텍스트·HTML 양쪽에 차감으로 적는다', () => {
    const email = renderOrderConfirmationEmail(confirmationInput({ storeCreditTotal: 1500 }));
    expect(email.text).toContain('적립금 사용: −₩1,500');
    expect(email.html).toContain('적립금 사용');
    expect(email.html).toContain('−₩1,500');
  });

  it('제목·본문·푸터에 16자리 주문번호를 넣는다', () => {
    const email = renderOrderConfirmationEmail(confirmationInput({ orderNumber: '2026102710000123' }));

    expect(email.subject).toBe('[엑스스퀘어] 주문이 접수됐어요 (주문번호 2026102710000123)');
    expect(email.text).toContain('주문번호: 2026102710000123');
    expect(email.html).toContain('주문번호 2026102710000123 · 이 메일은 발신 전용입니다.');
    for (const surface of [email.subject, email.text, email.html]) expect(surface).not.toContain('1F2A3B4C');
  });

  it('번호가 없는 옛 주문만 UUID 뒤 8자리로 적는다', () => {
    const email = renderOrderConfirmationEmail(confirmationInput());

    expect(email.subject).toContain('1F2A3B4C');
    expect(email.subject).not.toContain(ORDER_ID);
    expect(email.text).toContain('1F2A3B4C');
    expect(email.html).toContain('1F2A3B4C');
  });

  it('상품 내역과 배송비 포함 결제 금액을 모두 적는다', () => {
    const email = renderOrderConfirmationEmail(confirmationInput());

    for (const surface of [email.text, email.html]) {
      expect(surface).toContain('홍실 아크릴 블록');
      expect(surface).toContain('오로라 아크릴 키링');
      expect(surface).toContain('₩33,000');
      expect(surface).toContain('₩3,000');
      expect(surface).toContain('₩36,000');
    }
  });

  it('배송비가 0이면 무료로 표기한다', () => {
    const email = renderOrderConfirmationEmail(confirmationInput({
      itemsSubtotal: 33_000,
      shippingFee: 0,
      total: 33_000,
    }));

    expect(email.text).toContain('무료');
    expect(email.html).toContain('무료');
  });

  it('배송지를 적고 주소가 없으면 대체 문구를 넣는다', () => {
    const withAddress = renderOrderConfirmationEmail(confirmationInput());
    expect(withAddress.text).toContain('서울시 중구 세종대로 110');
    expect(withAddress.text).toContain('04524');
    expect(withAddress.text).toContain('박상우');

    const withoutAddress = renderOrderConfirmationEmail(confirmationInput({ address: null }));
    expect(withoutAddress.text).toContain('배송지 정보를 확인할 수 없습니다');
    expect(withoutAddress.html).toContain('배송지 정보를 확인할 수 없습니다');
  });

  it('전자상거래법 청약철회 고지를 인앱과 같은 문구로 넣는다', () => {
    const email = renderOrderConfirmationEmail(confirmationInput());

    expect(email.text).toContain(LEGAL_WITHDRAWAL_NOTICE);
    expect(email.html).toContain(LEGAL_WITHDRAWAL_NOTICE);
  });

  /* 2026-12-01 오픈 점검(T6-F03): 주문서·이용약관 제10조와 같은 문장을 청약철회 안내 바로 뒤에 싣는다. 선물 주문 메일에도 같다. */
  it('만 19세 미만 회원의 주문 취소 고지를 청약철회 안내 뒤, 주문 상세 링크 앞에 넣는다', () => {
    const notice = '만 19세 미만 회원이 법정대리인의 동의 없이 주문한 경우, 본인 또는 법정대리인이 주문을 취소할 수 있습니다.';
    expect(MINOR_ORDER_CANCELLATION_NOTICE).toBe(notice);
    for (const email of [renderOrderConfirmationEmail(confirmationInput()), renderOrderConfirmationEmail(confirmationInput({ giftDelivery: true }))]) {
      expect(email.text).toContain(`[미성년자 주문 취소 안내]\n${notice}`);
      expect(email.html).toContain('미성년자 주문 취소 안내');
      expect(email.html).toContain(notice);
      for (const body of [email.text, email.html]) {
        expect(body.indexOf(LEGAL_WITHDRAWAL_NOTICE)).toBeLessThan(body.indexOf(notice));
      }
      expect(email.text.indexOf(notice)).toBeLessThan(email.text.indexOf('주문 상세: '));
      expect(email.html.indexOf(notice)).toBeLessThan(email.html.indexOf('주문 상세 보기'));
    }
  });

  it('상품 이름의 HTML 특수문자를 이스케이프한다', () => {
    const email = renderOrderConfirmationEmail(confirmationInput({
      items: [{ name: '<script>alert(1)</script>', qty: 1, unitPrice: 1_000 }],
    }));

    expect(email.html).not.toContain('<script>');
    expect(email.html).toContain('&lt;script&gt;');
  });

  it('메일 클라이언트 호환을 위해 table 레이아웃과 인라인 스타일만 쓴다', () => {
    const email = renderOrderConfirmationEmail(confirmationInput());

    expect(email.html).toContain('<table');
    expect(email.html).not.toContain('<style');
    expect(email.html).not.toContain('class=');
    expect(email.html).not.toContain('position:');
    expect(email.html).not.toContain('<script');
  });

  it('본문 링크는 전달받은 주문 상세 URL만 쓴다', () => {
    const email = renderOrderConfirmationEmail(confirmationInput());

    expect(email.html).toContain(`href="https://iconsip.com/orders/${ORDER_ID}"`);
    expect(email.text).toContain(`https://iconsip.com/orders/${ORDER_ID}`);
  });
});

describe('renderOrderShippedEmail', () => {
  it('택배사·운송장번호·조회 링크를 넣는다', () => {
    const email = renderOrderShippedEmail(shippedInput({
      carrierName: '한진택배',
      trackingNumber: '123456789012',
      trackingUrl: 'https://www.hanjin.com/tracking?number=123456789012',
    }));

    expect(email.subject).toContain('1F2A3B4C');
    for (const surface of [email.text, email.html]) {
      expect(surface).toContain('한진택배');
      expect(surface).toContain('123456789012');
      expect(surface).toContain('https://www.hanjin.com/tracking?number=123456789012');
    }
  });

  // CONTEXT.md는 canonical을 "운송장"으로 못박고 "송장"을 Avoid로 둔다.
  // 한 통의 메일 안에서 용어가 갈리지 않게 라벨을 고정한다.
  it('운송장 용어를 본문 전체에서 하나로 쓴다', () => {
    const email = renderOrderShippedEmail(shippedInput({
      carrierName: '한진택배',
      trackingNumber: '123456789012',
    }));

    for (const surface of [email.text, email.html]) {
      expect(surface).toContain('운송장번호');
      expect(surface).not.toContain('송장번호를');
      expect(surface.replaceAll('운송장', '')).not.toContain('송장');
    }
  });

  it('운송장 정보가 아직 없으면 배송 시작만 알리고 조회 안내를 대체한다', () => {
    const email = renderOrderShippedEmail(shippedInput());

    expect(email.text).toContain('운송장 정보가 등록되면');
    expect(email.html).toContain('운송장 정보가 등록되면');
    expect(email.html).not.toContain('undefined');
    expect(email.html).not.toContain('null');
  });

  it('추적 링크가 http(s)가 아니면 링크로 만들지 않는다', () => {
    const email = renderOrderShippedEmail(shippedInput({
      carrierName: '한진택배',
      trackingNumber: '123456789012',
      trackingUrl: 'javascript:alert(1)',
    }));

    expect(email.html).not.toContain('javascript:');
    expect(email.text).not.toContain('javascript:');
  });
});

describe('renderInquiryAnsweredEmail (#253)', () => {
  const input = {
    reference: 12,
    categoryLabel: '주문/배송',
    title: '배송이 아직 안 왔어요',
    answerBody: '안녕하세요.\n오늘 발송 예정입니다.',
    inquiryUrl: 'https://iconsip.com/my/inquiries/aaaa',
  };

  /* "답변이 등록됐습니다"만 보내고 링크를 누르게 하면 메일함에서 답을 확인할 수 없어
     이용자가 같은 질문을 다시 접수한다. */
  it('답변 본문을 메일에 그대로 싣는다', () => {
    const email = renderInquiryAnsweredEmail(input);

    expect(email.subject).toContain('문의번호 #12');
    expect(email.text).toContain('오늘 발송 예정입니다.');
    expect(email.html).toContain('오늘 발송 예정입니다.');
    expect(email.text).toContain(input.inquiryUrl);
  });

  it('줄바꿈을 살린다', () => {
    expect(renderInquiryAnsweredEmail(input).html).toContain('안녕하세요.<br />오늘 발송 예정입니다.');
  });

  /* 2026-12-02: 반품·교환 요청 상세에서 운영자가 먼저 연 문의는 고객이 묻지 않았으니 '답변'이 아니라 '안내'로 말하고 답장 길을 알린다. */
  it('운영자가 먼저 연 문의는 안내 메일로 보낸다', () => {
    const email = renderInquiryAnsweredEmail({ ...input, title: '반품 요청 C00020 안내', startedByStaff: true });
    expect(email.subject).toBe('[엑스스퀘어] 반품 요청 C00020 안내가 도착했어요 (문의번호 #12)');
    expect(email.subject).not.toContain('답변');
    expect(email.text).toContain('운영자가 1:1 문의로 안내를 보냈어요');
    expect(email.text).toContain('오늘 발송 예정입니다.');
    expect(email.text).toContain('답장이나 사진은 같은 문의에 남겨주세요.');
    expect(email.html).toContain(input.inquiryUrl);
  });

  /* R5(MD-0022): 운영자가 넣은 빈 줄·들여쓰기·연속 공백이 HTML 메일에서 접히지 않는다. */
  it('빈 줄과 연속 공백을 접지 않도록 답변 칸에 pre-wrap을 둔다', () => {
    const html = renderInquiryAnsweredEmail({ ...input, answerBody: '안내\n\n  1) 교환  접수' }).html;
    expect(html).toMatch(/<td style="[^"]*white-space:pre-wrap;[^"]*">안내<br \/><br \/>  1\) 교환  접수<\/td>/);
  });

  /* 브라우저 폼은 줄바꿈을 CRLF로 보낸다. CR이 남으면 HTML 파서가 LF로 바꾸고 pre-wrap이 그 LF를
     <br />과 함께 한 번 더 줄바꿈해, 줄마다 빈 줄이 하나씩 생긴다. */
  it('CRLF·CR 줄바꿈도 줄마다 한 번만 바꾼다', () => {
    const html = renderInquiryAnsweredEmail({ ...input, answerBody: '안녕하세요.\r\n오늘 발송 예정입니다.\r\r\n\r\n감사합니다.\r끝' }).html;
    expect(html).toMatch(/white-space:pre-wrap;[^"]*">안녕하세요\.<br \/>오늘 발송 예정입니다\.<br \/><br \/><br \/>감사합니다\.<br \/>끝<\/td>/);
    expect(html).not.toContain('\r');
  });

  /* 푸터 라벨을 고정하면 문의 메일이 "주문번호 #12"라고 거짓말을 한다. */
  it('푸터가 주문번호가 아니라 문의번호를 가리킨다', () => {
    const html = renderInquiryAnsweredEmail(input).html;

    expect(html).toContain('문의번호 #12 ·');
    expect(html).not.toContain('주문번호 #12');
  });

  it('본문을 이스케이프해 메일에 마크업을 주입하지 못하게 한다', () => {
    const email = renderInquiryAnsweredEmail({ ...input, answerBody: '<script>x</script>' });

    expect(email.html).not.toContain('<script>');
    expect(email.html).toContain('&lt;script&gt;');
  });
});

describe('renderRestockAlertEmail (#326)', () => {
  const input = {
    goodName: '홍실 아크릴 블록',
    goodPath: 'https://iconsip.com/shop/g13',
  };

  it('제목과 본문이 어떤 상품인지 말한다', () => {
    const email = renderRestockAlertEmail(input);

    expect(email.subject).toBe('[엑스스퀘어] 재입고 알림 — 홍실 아크릴 블록');
    expect(email.text).toContain('홍실 아크릴 블록');
    expect(email.text).toContain('https://iconsip.com/shop/g13');
    expect(email.html).toContain('href="https://iconsip.com/shop/g13"');
  });

  /* 메일 본문 링크는 http(s)만 허용한다 — 스킴을 검사하지 않으면 저장된 값 하나로
     javascript: 링크가 수신자 메일함까지 간다. */
  it('http(s)가 아닌 링크는 버튼으로 만들지 않는다', () => {
    const email = renderRestockAlertEmail({ ...input, goodPath: 'javascript:alert(1)' });

    expect(email.html).not.toContain('javascript:');
    expect(email.text).not.toContain('javascript:');
    expect(email.text).toContain('홍실 아크릴 블록');
  });

  it('상품명의 HTML을 이스케이프한다', () => {
    const email = renderRestockAlertEmail({ ...input, goodName: '<script>x</script>' });

    expect(email.html).not.toContain('<script>');
    expect(email.html).toContain('&lt;script&gt;');
  });

  /* PD-11 — 옵션 단위 신청은 어느 옵션이 돌아왔는지 제목·본문이 말하고, 링크는 그 옵션을 고른 상세다. */
  it('옵션 단위 신청이면 제목과 본문이 옵션을 말한다', () => {
    const email = renderRestockAlertEmail({ ...input, optionName: '빨강', goodPath: 'https://iconsip.com/shop/g13?variant=00000000-0000-4000-8000-000000056711' });

    expect(email.subject).toBe('[엑스스퀘어] 재입고 알림 — 홍실 아크릴 블록 · 빨강');
    expect(email.text.split('\n')[0]).toBe('홍실 아크릴 블록 · 빨강 옵션이 다시 판매를 시작했어요.');
    expect(email.html).toContain('홍실 아크릴 블록 · 빨강 옵션이 다시 판매를 시작했어요.');
    expect(email.html).toContain('href="https://iconsip.com/shop/g13?variant=00000000-0000-4000-8000-000000056711"');
  });

  it('옵션 이름이 없거나 비면 상품 단위 문장 그대로다', () => {
    for (const optionName of [undefined, null, '   ']) {
      const email = renderRestockAlertEmail({ ...input, optionName });
      expect(email.subject).toBe('[엑스스퀘어] 재입고 알림 — 홍실 아크릴 블록');
      expect(email.text.split('\n')[0]).toBe('홍실 아크릴 블록 상품이 다시 판매를 시작했어요.');
    }
  });

  /* claim_email_delivery 는 제목 200자를 넘기면 거부한다 — 옵션 이름까지 더한 표시를 60자에서 자른다. */
  it('긴 옵션 이름도 제목을 60자 표시 안에 둔다', () => {
    const email = renderRestockAlertEmail({ ...input, optionName: '아주 긴 옵션 이름 '.repeat(20) });
    expect(email.subject.length).toBeLessThanOrEqual('[엑스스퀘어] 재입고 알림 — '.length + 60);
    expect(email.subject.endsWith('…')).toBe(true);
  });

  it('옵션 이름의 HTML을 이스케이프한다', () => {
    const email = renderRestockAlertEmail({ ...input, optionName: '<b>빨강</b>' });
    expect(email.html).not.toContain('<b>빨강</b>');
    expect(email.html).toContain('&lt;b&gt;빨강&lt;/b&gt;');
  });

  /* 알림함 본문은 DB 트리거가 같은 문장으로 쓴다(20261023010000 private.wake_restock_alerts). */
  it('알림함과 같은 문장을 쓴다', () => {
    expect(restockAlertSentence('옵션 재입고 상품', '옵션 B')).toBe('옵션 재입고 상품 · 옵션 B 옵션이 다시 판매를 시작했어요.');
    expect(restockAlertSentence('전부 품절 키링')).toBe('전부 품절 키링 상품이 다시 판매를 시작했어요.');
  });
});

 it('preserves the selected option in confirmation text and escaped HTML', () => {
  const result = renderOrderConfirmationEmail(confirmationInput({ items: [{name:'키링',variantName:'파랑 <한정>',qty:1,unitPrice:12000}] }));
  expect(result.text).toContain('키링 · 파랑 <한정>');
  expect(result.html).toContain('키링 · 파랑 &lt;한정&gt;');
});

 it('주문번호·배송건번호와 이번 배송 품목으로 메일 스냅샷을 고정하고 출고지 이름은 싣지 않는다', () => {
  const email = renderOrderShippedEmail(shippedInput({orderNumber:'2026102710000123',shipmentNumber:'2026102730000045',carrierName:'한진택배',trackingNumber:'123456789012',trackingUrl:'https://carrier.example.test/123456789012'}));
  expect({subject:email.subject,text:email.text}).toMatchInlineSnapshot(`
    {
      "subject": "[엑스스퀘어] 상품이 배송을 시작했어요 (주문번호 2026102710000123)",
      "text": "엑스스퀘어 상품이 배송을 시작했어요.

    주문번호: 2026102710000123
    배송건번호: 2026102730000045
    택배사: 한진택배
    운송장번호: 123456789012
    배송 조회: https://carrier.example.test/123456789012

    [이번 배송 상품]
    홍실 아크릴 블록 × 1  ₩12,000

    [배송지]
    박상우 · 010-1234-5678
    (04524) 서울시 중구 세종대로 110 3층

    주문 상세: https://iconsip.com/orders/b2f8a1c4-3d5e-4f6a-8b7c-9d0e1f2a3b4c",
    }
  `);
  expect(email.html).toContain('2026102730000045');
  for (const surface of [email.subject, email.text, email.html]) { expect(surface).not.toContain('출고지'); expect(surface).not.toContain('김포'); }
 });

 it('번호가 없는 옛 배송 건은 UUID 뒤 8자리로 적는다', () => {
  const email = renderOrderShippedEmail(shippedInput());
  expect(email.text).toContain('주문번호: 1F2A3B4C');
  expect(email.text).toContain('배송건번호: 00044701');
 });

it('defensively suppresses recipient PII and tracking even when a gift payer caller passes them', () => {
  const confirmation = renderOrderConfirmationEmail(confirmationInput({ giftDelivery: true }));
  expect(confirmation.text).not.toContain('010-'); expect(confirmation.html).not.toContain('010-');
  const shipping = renderOrderShippedEmail(shippedInput({ giftDelivery: true, trackingNumber: '987654321000', trackingUrl: 'https://private-tracking.test/track' }));
  expect(shipping.text).not.toContain('987654321000'); expect(shipping.html).not.toContain('private-tracking.test');
  expect(shipping.text).toContain('구매자에게 공개되지 않습니다');
});

describe('renderVirtualAccountIssuedEmail (ADR-0049)', () => {
  const input = {
    orderId: ORDER_ID,
    bankCode: '20',
    accountNumber: '1234567890123',
    amount: 31_000,
    dueAt: '2026-11-24T14:59:00.000Z',
    useEscrow: false,
    orderUrl: `https://iconsip.com/orders/${ORDER_ID}/complete`,
  };

  it('제목에 주문번호를, 본문에 은행·계좌·금액·한국 시간 기한을 싣는다', () => {
    const { subject, text, html } = renderVirtualAccountIssuedEmail(input);
    expect(subject).toBe('[엑스스퀘어] 입금 계좌를 안내해 드려요 (주문번호 1F2A3B4C)');
    for (const body of [text, html]) {
      expect(body).toContain('우리은행');
      expect(body).toContain('1234567890123');
      expect(body).toContain('₩31,000');
      expect(body).toContain('11. 24. 23:59');
    }
    expect(text).toContain('입금자명은 주문자와 달라도');
    expect(text).toContain('자동으로 취소');
    expect(text).not.toContain('예금주');
    expect(text).not.toContain('결제가 확인됐');
  });

  it('에스크로를 고른 결제만 구매안전서비스 안내를 싣는다', () => {
    expect(renderVirtualAccountIssuedEmail(input).text).not.toContain('구매안전서비스');
    const escrow = renderVirtualAccountIssuedEmail({ ...input, useEscrow: true });
    expect(escrow.text).toContain('구매안전서비스(에스크로)');
    expect(escrow.text).toContain('구매확정 메일');
  });
});

describe('입금 오류 되돌림 메일(ADR-0049 결정 4)', () => {
  it('재입금 안내는 결제 확인과 다르다는 것을 먼저 말하고 같은 계좌·금액·기한을 보인다', () => {
    const rendered = renderDepositReversalEmail({
      orderId: ORDER_ID, bankCode: '20', accountNumber: 'X6505636518308', amount: 31_000,
      dueAt: '2026-11-25T14:59:00.000Z', orderUrl: `https://iconsip.com/orders/${ORDER_ID}`, autoCancel: true,
    });
    expect(rendered.subject).toContain('다시 입금이 필요해요');
    for (const body of [rendered.text, rendered.html]) {
      expect(body).toContain('X6505636518308');
      expect(body).toContain('₩31,000');
      expect(body).toContain('입금 기한');
      expect(body).toContain('자동으로 취소');
    }
    expect(rendered.text).toContain('앞서 받으신 결제 확인 안내와 달리');
    // 이미 발송된 주문은 시스템이 취소하지 않으므로 자동 취소를 약속하지 않는다.
    const shipped = renderDepositReversalEmail({
      orderId: ORDER_ID, bankCode: '20', accountNumber: 'X6505636518308', amount: 31_000,
      dueAt: '2026-11-25T14:59:00.000Z', orderUrl: `https://iconsip.com/orders/${ORDER_ID}`, autoCancel: false,
    });
    expect(shipped.text).not.toContain('자동으로 취소');
  });

  it('닫힌 주문 결제 자동 환불 안내는 전액 취소와 새 주문을 말하고 결제수단은 싣지 않는다', () => {
    const rendered = renderClosedAttemptRefundEmail({
      orderId: ORDER_ID, orderNumber: '20261202110310000095', amount: 104_000, orderUrl: `https://xsquare.kr/orders/${ORDER_ID}`,
    });
    expect(rendered.subject).toContain('자동으로 취소했어요');
    expect(rendered.subject).toContain('20261202110310000095');
    expect(rendered.text).toContain('₩104,000');
    expect(rendered.text).toContain('전액 취소');
    expect(rendered.text).toContain('새로 주문해 주세요');
    expect(rendered.html).toContain('주문 상세 보기');
  });

  it('자동 취소 안내는 환불할 금액이 없다고 말한다', () => {
    const rendered = renderDepositReversalCanceledEmail({
      orderId: ORDER_ID, amount: 31_000, orderUrl: `https://iconsip.com/orders/${ORDER_ID}`,
    });
    expect(rendered.subject).toContain('주문이 취소됐어요');
    expect(rendered.text).toContain('따로 환불할 금액은 없어요');
    expect(rendered.html).toContain('따로 환불할 금액은 없어요');
  });
});

describe('회원 탈퇴 안내 메일(ADR-0054)', () => {
  const SETTINGS_URL = 'https://xsquare.kr/settings/delete-account';

  it('접수 안내는 처리 예정일과 처리일 전 철회 방법을 말하고 탈퇴 화면으로 잇는다', () => {
    const rendered = renderMemberWithdrawalRequestedEmail({ scheduledDate: '2027년 1월 1일', settingsUrl: SETTINGS_URL });

    expect(rendered.subject).toBe('[엑스스퀘어] 회원 탈퇴 신청이 접수됐어요');
    for (const body of [rendered.text, rendered.html]) {
      expect(body).toContain('2027년 1월 1일에 탈퇴가 처리돼요');
      expect(body).toContain('[탈퇴 철회]');
      expect(body).toContain('직접 신청하지 않았다면');
      expect(body).toContain('새로 주문할 수 없고');
      expect(body).toContain('광고성 정보 수신 동의는 신청할 때 철회됐어요');
    }
    expect(rendered.text).toContain(`회원 탈퇴 화면: ${SETTINGS_URL}`);
    expect(rendered.html).toContain(`href="${SETTINGS_URL}"`);
    expect(rendered.html).toContain('탈퇴 신청 확인·철회하기');
    /* 푸터 식별 라벨은 주문번호가 아니라 처리 예정일이다. */
    expect(rendered.html).toContain('탈퇴 처리 예정일 2027년 1월 1일');
    expect(rendered.html).not.toContain('주문번호');
  });

  it('접수 안내의 날짜·링크는 HTML에서 이스케이프한다', () => {
    const rendered = renderMemberWithdrawalRequestedEmail({
      scheduledDate: '<script>alert(1)</script> 2027',
      settingsUrl: 'https://xsquare.kr/settings/delete-account?a=1&b="2"',
    });

    expect(rendered.html).not.toContain('<script>');
    expect(rendered.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; 2027');
    expect(rendered.html).toContain('href="https://xsquare.kr/settings/delete-account?a=1&amp;b=&quot;2&quot;"');
    /* 텍스트 본문은 원문 그대로다. */
    expect(rendered.text).toContain('<script>alert(1)</script> 2027에 탈퇴가 처리돼요');
  });

  it('완료 안내는 처리일과 남는 기록·재가입 제한을 말하고 링크는 싣지 않는다', () => {
    const rendered = renderMemberWithdrawalCompletedEmail({ processedDate: '2027년 1월 1일' });

    expect(rendered.subject).toBe('[엑스스퀘어] 회원 탈퇴가 처리됐어요');
    for (const body of [rendered.text, rendered.html]) {
      expect(body).toContain('더 이상 로그인할 수 없어요');
      expect(body).toContain('주문·결제 기록과 1:1 문의 기록');
      expect(body).toContain('1년 동안은 같은 이메일 주소나 같은 소셜 로그인 계정으로 다시 가입할 수 없어요');
    }
    /* 처리 뒤에는 로그인할 수 없으므로 눌러 갈 곳이 없다. */
    expect(rendered.html).not.toContain('<a ');
    expect(rendered.text).not.toContain('http');
    expect(rendered.html).toContain('탈퇴 처리일 2027년 1월 1일');
  });

  it('완료 안내의 처리일도 HTML에서 이스케이프한다', () => {
    const rendered = renderMemberWithdrawalCompletedEmail({ processedDate: '"><img src=x onerror=alert(1)>' });

    expect(rendered.html).not.toContain('<img');
    expect(rendered.html).toContain('&quot;&gt;&lt;img src=x onerror=alert(1)&gt;');
  });
});
