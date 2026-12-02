import { describe, expect, it } from 'vitest';
import {
  EMAIL_TEMPLATE_NAMES,
  inquiryEmailDedupeKey,
  isEmailTemplateName,
  isOrderEmailTemplateName,
  orderEmailDedupeKey,
  parseOrderEmailDedupeKey,
  restockAlertEmailDedupeKey,
  virtualAccountEmailDedupeKey,
  depositReversalEmailDedupeKey,
  closedAttemptRefundEmailDedupeKey,
  refundAccountEmailDedupeKey,
} from './dedupe';

const ORDER_ID = 'b2f8a1c4-3d5e-4f6a-8b7c-9d0e1f2a3b4c';

describe('orderEmailDedupeKey', () => {
  it('만든 키를 그대로 되읽는다', () => {
    for (const template of ['order_confirmation', 'order_shipped'] as const) {
      const key = orderEmailDedupeKey(template, ORDER_ID);
      expect(parseOrderEmailDedupeKey(key)).toEqual({ template, orderId: ORDER_ID });
    }
  });

  it('키 형식은 DB에 이미 쌓인 값과 같다', () => {
    expect(orderEmailDedupeKey('order_confirmation', ORDER_ID)).toBe(
      `order_confirmation:${ORDER_ID}`,
    );
  });
});

describe('parseOrderEmailDedupeKey', () => {
  // 재발송은 이 파싱 결과로 주문을 고른다. 모르는 키를 통과시키면 엉뚱한 주문에 메일이 간다.
  it('주문 메일이 아닌 키는 통과시키지 않는다', () => {
    const rejected = [
      '',
      'order_confirmation',
      `unknown_template:${ORDER_ID}`,
      'order_confirmation:not-a-uuid',
      `order_confirmation:${ORDER_ID.slice(0, -1)}`,
      `ticket_confirmation:${ORDER_ID}`,
    ];

    for (const key of rejected) {
      expect(parseOrderEmailDedupeKey(key)).toBeNull();
    }
  });

  it('대문자 uuid는 정규화해서 돌려준다', () => {
    expect(parseOrderEmailDedupeKey(`order_shipped:${ORDER_ID.toUpperCase()}`)).toEqual({
      template: 'order_shipped',
      orderId: ORDER_ID,
    });
  });
});

describe('문의 답변 메일 키 (#253)', () => {
  const MESSAGE_ID = 'b2f8a1c4-3d5e-4f6a-8b7c-9d0e1f2a3b4c';

  it('템플릿 이름 목록에 inquiry_answered가 있다 — DB CHECK와 같은 집합이다', () => {
    expect(EMAIL_TEMPLATE_NAMES).toContain('inquiry_answered');
    expect(isEmailTemplateName('inquiry_answered')).toBe(true);
  });

  /* 키에 담기는 값이 답변 메시지 id다. 문의 id로 만들면 두 번째 답변이 첫 답변의
     sent 행에 막혀 조용히 사라진다. */
  it('dedupe_key는 답변 메시지 id를 담는다', () => {
    expect(inquiryEmailDedupeKey(MESSAGE_ID)).toBe(`inquiry_answered:${MESSAGE_ID}`);
  });

  /* 형식만 uuid로 같아서, 구분하지 않으면 메시지 id를 주문 id로 읽고 엉뚱한 주문을
     조회한다. 재발송 게이트(admin_request_email_resend)도 같은 구분을 한다. */
  it('주문 메일 파서가 문의 키를 주문으로 오인하지 않는다', () => {
    expect(isOrderEmailTemplateName('inquiry_answered')).toBe(false);
    expect(parseOrderEmailDedupeKey(`inquiry_answered:${MESSAGE_ID}`)).toBeNull();
    expect(parseOrderEmailDedupeKey(`order_confirmation:${MESSAGE_ID}`)).toEqual({
      template: 'order_confirmation',
      orderId: MESSAGE_ID,
    });
  });
});

describe('재입고 알림 메일 키 (#326)', () => {
  const ALERT_ID = '11111111-1111-4111-8111-111111111111';
  const NOTIFIED_AT = '2026-08-28T02:00:00.000Z';
  const VARIANT_ID = '22222222-2222-4222-8222-222222222222';

  it('템플릿 이름 목록에 restock_alert가 있다 — DB CHECK와 같은 집합이다', () => {
    expect(EMAIL_TEMPLATE_NAMES).toContain('restock_alert');
    expect(isEmailTemplateName('restock_alert')).toBe(true);
  });

  /* 같은 신청 행이 재신청→재품절→재입고 사이클마다 되살아난다. 전이 시각이 키에
     없으면 두 번째 재입고 메일이 첫 사이클의 sent 행에 막혀 조용히 사라진다. */
  it('사이클마다 다른 키를 만든다', () => {
    expect(restockAlertEmailDedupeKey(ALERT_ID, NOTIFIED_AT))
      .toBe(`restock_alert:${ALERT_ID}:${NOTIFIED_AT}`);
    expect(restockAlertEmailDedupeKey(ALERT_ID, NOTIFIED_AT))
      .not.toBe(restockAlertEmailDedupeKey(ALERT_ID, '2026-09-01T02:00:00.000Z'));
  });

  /* claim_email_delivery 는 200자를 넘는 키를 거부한다. */
  it('키 길이가 DB 한도 안에 있다', () => {
    expect(restockAlertEmailDedupeKey(ALERT_ID, NOTIFIED_AT).length).toBeLessThanOrEqual(200);
  });

  it('주문 메일 파서가 재입고 키를 주문으로 오인하지 않는다', () => {
    expect(isOrderEmailTemplateName('restock_alert')).toBe(false);
    expect(parseOrderEmailDedupeKey(restockAlertEmailDedupeKey(ALERT_ID, NOTIFIED_AT))).toBeNull();
    expect(parseOrderEmailDedupeKey(restockAlertEmailDedupeKey(ALERT_ID, NOTIFIED_AT, VARIANT_ID))).toBeNull();
  });

  /* PD-11 — 옵션 단위 신청은 옵션을 키에 담는다. */
  it('옵션 단위 신청의 키는 옵션 id 를 담고 상품 단위 키와 겹치지 않는다', () => {
    expect(restockAlertEmailDedupeKey(ALERT_ID, NOTIFIED_AT, VARIANT_ID))
      .toBe(`restock_alert:${ALERT_ID}:${VARIANT_ID}:${NOTIFIED_AT}`);
    expect(restockAlertEmailDedupeKey(ALERT_ID, NOTIFIED_AT, VARIANT_ID))
      .not.toBe(restockAlertEmailDedupeKey(ALERT_ID, NOTIFIED_AT));
    expect(restockAlertEmailDedupeKey(ALERT_ID, NOTIFIED_AT, VARIANT_ID))
      .not.toBe(restockAlertEmailDedupeKey(ALERT_ID, '2026-09-01T02:00:00.000Z', VARIANT_ID));
  });

  /* 발송 경로는 notified 행을 기간 없이 다시 읽고 이미 보낸 사이클을 키로만 거른다. 굿즈 단위 키 형식이
     바뀌면 지난 사이클 메일이 다음 어드민 저장 때 다시 나간다 — 옵션 키가 없으면 예전 형식 그대로다. */
  it('상품 단위(모든 옵션) 신청의 키는 예전 형식과 같다', () => {
    expect(restockAlertEmailDedupeKey(ALERT_ID, NOTIFIED_AT, null)).toBe(`restock_alert:${ALERT_ID}:${NOTIFIED_AT}`);
    expect(restockAlertEmailDedupeKey(ALERT_ID, NOTIFIED_AT, undefined)).toBe(`restock_alert:${ALERT_ID}:${NOTIFIED_AT}`);
  });

  it('옵션 키도 PostgREST 의 마이크로초·시간대 표기 그대로 DB 한도 안에 있다', () => {
    expect(restockAlertEmailDedupeKey(ALERT_ID, '2026-10-23T01:23:45.123456+00:00', VARIANT_ID).length).toBeLessThanOrEqual(200);
  });
});

it('같은 주문의 배송 건마다 별도 멱등 키를 쓰고 재발송 대상을 복원한다', async () => {
 const { shipmentEmailDedupeKey } = await import('./dedupe');
 const first = '00000000-0000-4000-8000-000000044701';
 const second = '00000000-0000-4000-8000-000000044702';
 expect(shipmentEmailDedupeKey(ORDER_ID,first)).not.toBe(shipmentEmailDedupeKey(ORDER_ID,second));
 expect(parseOrderEmailDedupeKey(shipmentEmailDedupeKey(ORDER_ID,first))).toEqual({template:'order_shipped',orderId:ORDER_ID,shipmentId:first});
 expect(parseOrderEmailDedupeKey(`order_confirmation:${ORDER_ID}:${first}`)).toBeNull();
 expect(parseOrderEmailDedupeKey(`ORDER_SHIPPED:${ORDER_ID}:${first}`)).toBeNull();
});


it('recipient keys preserve the audience without accepting ambiguous shipment references', async () => {
  const { shipmentEmailDedupeKey } = await import('./dedupe');
  expect(parseOrderEmailDedupeKey(orderEmailDedupeKey('order_confirmation', ORDER_ID, 'recipient')))
    .toEqual({ template: 'order_confirmation', orderId: ORDER_ID, audience: 'recipient' });
  expect(parseOrderEmailDedupeKey(shipmentEmailDedupeKey(ORDER_ID, ORDER_ID, 'recipient')))
    .toEqual({ template: 'order_shipped', orderId: ORDER_ID, shipmentId: ORDER_ID, audience: 'recipient' });
  expect(parseOrderEmailDedupeKey(`order_shipped:${ORDER_ID}:recipient`)).toBeNull();
  expect(parseOrderEmailDedupeKey(`order_confirmation:${ORDER_ID}:recipient:recipient`)).toBeNull();
});

describe('virtualAccountEmailDedupeKey', () => {
  it('템플릿 이름 목록에 order_virtual_account가 있다 — DB CHECK와 같은 집합이다', () => {
    expect(EMAIL_TEMPLATE_NAMES).toContain('order_virtual_account');
    expect(isEmailTemplateName('order_virtual_account')).toBe(true);
  });

  it('dedupe_key는 주문당 하나다', () => {
    expect(virtualAccountEmailDedupeKey(ORDER_ID)).toBe(`order_virtual_account:${ORDER_ID}`);
  });

  it('주문 메일 재발송 파서의 대상이 아니다', () => {
    expect(parseOrderEmailDedupeKey(virtualAccountEmailDedupeKey(ORDER_ID))).toBeNull();
    expect(isOrderEmailTemplateName('order_virtual_account')).toBe(false);
  });
});

describe('closedAttemptRefundEmailDedupeKey', () => {
  it('결제 시도마다 한 통이고 운영자 재발송 대상이 아니다', () => {
    expect(EMAIL_TEMPLATE_NAMES).toContain('order_closed_payment_refund');
    expect(closedAttemptRefundEmailDedupeKey(ORDER_ID)).toBe(`order_closed_payment_refund:${ORDER_ID}`);
    expect(parseOrderEmailDedupeKey(closedAttemptRefundEmailDedupeKey(ORDER_ID))).toBeNull();
  });
});

describe('depositReversalEmailDedupeKey', () => {
  it('재입금 안내는 되돌림마다, 자동 취소 안내는 주문당 하나다', () => {
    expect(depositReversalEmailDedupeKey(ORDER_ID, { sequence: 1 })).toBe(`order_deposit_reversal:${ORDER_ID}:1`);
    expect(depositReversalEmailDedupeKey(ORDER_ID, { sequence: 2 })).toBe(`order_deposit_reversal:${ORDER_ID}:2`);
    expect(depositReversalEmailDedupeKey(ORDER_ID, 'canceled')).toBe(`order_deposit_reversal:${ORDER_ID}:canceled`);
    // 가상계좌 환불 계좌 요청(2026-11-25): 클레임·사유마다 한 통.
    expect(EMAIL_TEMPLATE_NAMES).toContain('order_refund_account');
    expect(refundAccountEmailDedupeKey(ORDER_ID, 'required')).toBe(`order_refund_account:${ORDER_ID}:required`);
    expect(refundAccountEmailDedupeKey(ORDER_ID, 'invalid')).toBe(`order_refund_account:${ORDER_ID}:invalid`);
    expect(parseOrderEmailDedupeKey(refundAccountEmailDedupeKey(ORDER_ID, 'required'))).toBeNull();
  });
});

