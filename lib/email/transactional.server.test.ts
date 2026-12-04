import { shipmentFixture } from '@/lib/orders/shipments.fixture';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import {
  sendOrderConfirmationEmail,
  sendOrderShippedEmail,
  sendRestockAlertEmails,
  sendVirtualAccountIssuedEmail,
  sendDepositReversalEmail,
  sendDepositReversalCanceledEmail,
  sendVirtualAccountRefundAccountEmail,
  parseRefundAccountNotice,
} from './transactional.server';

const ORDER_ID = 'b2f8a1c4-3d5e-4f6a-8b7c-9d0e1f2a3b4c';

const mocks = vi.hoisted(() => ({
  shipments: [] as import('@/lib/orders/shipments').ShipmentRecord[],
  serviceConfigured: true,
  providerConfigured: true,
  send: vi.fn(),
  rpc: vi.fn(),
  gift: false,
  giftRecipientEmail: 'recipient@example.com' as string | null,
  receipt: null as import('@/lib/checkout-transaction').CheckoutTransactionReceipt | null,
  deliveryStatus: 'sent' as string | null,
  deliveryStatusError: null as { message: string } | null,
  /** 클레임을 못 받은 발송이 상태를 읽은 dedupe 키. */
  deliveryStatusReads: [] as string[],
  order: null as Record<string, unknown> | null,
  orderError: null as { message: string } | null,
  items: [] as Record<string, unknown>[],
  itemsError: null as { message: string } | null,
  profile: null as Record<string, unknown> | null,
  good: null as Record<string, unknown> | null,
  goodError: null as { message: string } | null,
  restockRows: [] as Record<string, unknown>[],
  restockError: null as { message: string } | null,
  /** 재입고 신청 조회가 받은 notified_at 하한(.gte). 기간 없이 읽으면 null 이다. */
  restockSince: [] as (string | null)[],
  /** 재입고 신청 페이지를 읽기 직전에 불린다(읽는 사이 행이 바뀌는 경합 재현용). 인자는 0부터 센 페이지 번호다. */
  beforeRestockPage: null as ((page: number) => void) | null,
}));

/* PostgREST 의 상한(supabase/config.toml max_rows = 1000). limit 이 없거나 더 크면 여기서 조용히 잘린다. */
const POSTGREST_MAX_ROWS = 1000;

vi.mock('../supabase/service', () => ({
  getServiceRoleConfig: () => ({ isConfigured: mocks.serviceConfigured }),
  createServiceClient: () => ({
    /* 클레임을 못 받은 발송의 상태 조회는 테스트별 rpc 대역과 따로 mocks.deliveryStatus를 돌려준다. */
    rpc: (name: string, args?: Record<string, unknown>) => {
      if (name !== 'service_email_delivery_status') return mocks.rpc(name, args);
      mocks.deliveryStatusReads.push(String(args?.target_dedupe_key));
      return Promise.resolve(mocks.deliveryStatusError
        ? { data: null, error: mocks.deliveryStatusError }
        : { data: mocks.deliveryStatus, error: null });
    },
    from: (table: string) => {
      let after = '', limit = 500, profileId = '';
      let since: string | null = null, orderColumn = 'id', ascending = true, limited = false;
      /* 재입고 신청은 서버처럼 거른다: notified_at 하한·id 커서 → 정렬 → limit(없으면 max_rows) 순이고,
         count 는 자르기 전 남은 행 수다. */
      const restockPage = () => {
        mocks.beforeRestockPage?.(mocks.restockSince.length);
        mocks.restockSince.push(since);
        const matching = mocks.restockRows
          .filter((row) => since === null || String(row.notified_at) >= since)
          .filter((row) => String(row.id) > after)
          .sort((left, right) => {
            const order = String(left[orderColumn]).localeCompare(String(right[orderColumn]));
            return ascending ? order : -order;
          });
        return { data: matching.slice(0, Math.min(limited ? limit : POSTGREST_MAX_ROWS, POSTGREST_MAX_ROWS)), error: null, count: matching.length };
      };
      const query = {
        select: () => query,
        eq: (_column: string, value: string) => { profileId = value; return query; },
        gt: (_column: string, value: string) => { after = value; return query; },
        gte: (_column: string, value: string) => { since = value; return query; },
        limit: (value: number) => { limit = value; limited = true; return query; },
        order: (column: string, options?: { ascending?: boolean }) => { orderColumn = column; ascending = options?.ascending ?? true; return query; },
        then: (resolve: (value: unknown) => unknown) => Promise.resolve(table === 'restock_alerts'
          ? (mocks.restockError ? { data: null, error: mocks.restockError, count: null } : restockPage())
          : { data: mocks.itemsError ? null : mocks.items.filter(r => String(r.id) > after).slice(0, limit), error: mocks.itemsError, count: mocks.items.filter(r => String(r.id) > after).length }).then(resolve),
        maybeSingle: async () => {
          if (table === 'orders') {
            return { data: mocks.orderError ? null : mocks.order, error: mocks.orderError };
          }
          if (table === 'goods') {
            return { data: mocks.goodError ? null : mocks.good, error: mocks.goodError };
          }
          /* 운영과 같다: 이 테이블은 service role에도 revoke되어 있다(20260807130001). */
          if (table === 'email_deliveries') {
            return { data: null, error: { code: '42501', message: 'permission denied for table email_deliveries' } };
          }
          return { data: profileId === 'gift-recipient' ? { email: mocks.giftRecipientEmail } : mocks.profile, error: null };
        },
      };
      return query;
    },
  }),
}));

/* 택배사 레지스트리는 DB(`public.shipping_carriers`)에서 온다(#251). 앱에 상수
   목록이 없으므로 테스트도 고정 레지스트리를 주입한다 — 여기서 확인하려는 것은
   목록 자체가 아니라 운송장이 그 목록을 거쳐 그려지는가다. */
vi.mock('@/lib/orders/shipment.server', () => {
  const carriers = [{
    code: 'hanjin',
    label: '한진택배',
    active: true,
    trackingUrlTemplate: 'https://www.hanjin.com/kor/CMS/DeliveryMgr/WaybillResult.do'
      + '?mCode=MN038&schLang=KR&wblnumText2={trackingNumber}',
  }];
  return {
    getShippingCarrierRegistry: async () => carriers,
    loadShippingCarrierRegistry: async () => carriers,
  };
});

vi.mock('../order-delivery.server', () => ({ loadOrderDeliveryForService: async () => mocks.order ? ({ orderId: mocks.order.id, senderId: mocks.order.user_id, recipientId: mocks.gift ? 'gift-recipient' : mocks.order.user_id, isGift: mocks.gift, address: mocks.order.address }) : null }));
vi.mock('../order-transactions.server', () => ({ loadServiceOrderTransaction: async () => mocks.receipt }));

vi.mock('@/lib/orders/shipments.server', () => ({ loadOrderShipments: async () => mocks.shipments }));

vi.mock('./provider.server', () => ({
  getEmailProviderConfig: () => ({ isConfigured: mocks.providerConfigured }),
  sendTransactionalEmail: mocks.send,
}));

function rpcCalls(name: string) {
  return mocks.rpc.mock.calls.filter((call) => call[0] === name);
}

let errorLog: Mock<Console['error']>;

beforeEach(() => {
  mocks.serviceConfigured = true;
  mocks.gift = false; mocks.giftRecipientEmail = 'recipient@example.com'; mocks.receipt = null; mocks.deliveryStatus = 'sent';
  mocks.deliveryStatusError = null; mocks.deliveryStatusReads = [];
  mocks.providerConfigured = true;
  mocks.send.mockReset();
  mocks.send.mockResolvedValue({ status: 'sent' });
  mocks.rpc.mockReset();
  mocks.rpc.mockImplementation(async (name: string) => (
    name === 'claim_email_delivery' ? { data: true, error: null } : { data: null, error: null }
  ));
  mocks.shipments = [shipmentFixture({orderId:ORDER_ID,trackingUrl:'https://www.hanjin.com/tracking?number=123456789012'})];
  mocks.orderError = null;
  mocks.itemsError = null;
  mocks.order = {
    id: ORDER_ID,
    user_id: 'user-1',
    status: 'paid',
    total: 27_000,
    created_at: '2026-08-07T02:30:00.000Z',
    address: {
      recipientName: '박상우',
      phone: '01012345678',
      postalCode: '04524',
      address1: '서울시 중구 세종대로 110',
    },
  };
  mocks.items = [
    { id:'item-1', good_name_snapshot: '홍실 아크릴 블록', qty: 2, unit_price: 12_000 },
  ];
  mocks.profile = { email: 'buyer@example.com' };
  mocks.goodError = null;
  mocks.good = { name: '홍실 아크릴 블록', published_at: '2026-09-08', archived_at: null, sale_restriction: 'none', ips: { published_at: '2026-09-08', archived_at: null } };
  mocks.restockError = null;
  mocks.restockSince = [];
  mocks.beforeRestockPage = null;
  mocks.restockRows = [
    {
      id: '11111111-1111-4111-8111-111111111111',
      notified_at: '2026-10-22T02:00:00.000Z',
      profiles: { email: 'fan@example.com' },
    },
  ];
  vi.spyOn(console, 'info').mockImplementation(() => {});
  // vi.spyOn은 이미 spy인 메서드에 같은 mock을 돌려준다. 비우지 않으면 이전 테스트의
  // 로그가 남아 "로그를 남기지 않는다"를 검증할 수 없다.
  errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
  errorLog.mockClear();
});

function loggedLines() {
  return errorLog.mock.calls.map((call) => String(call[0]));
}

describe('sendOrderConfirmationEmail', () => {
  it('클레임 → 발송 → 결과 기록 순서로 확인 메일을 보낸다', async () => {
    const result = await sendOrderConfirmationEmail(ORDER_ID);

    expect(result.status).toBe('sent');
    expect(rpcCalls('claim_email_delivery')[0][1]).toMatchObject({
      target_dedupe_key: `order_confirmation:${ORDER_ID}`,
      target_template: 'order_confirmation',
      target_recipient: 'buyer@example.com',
    });
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(mocks.send.mock.calls[0][0].to).toBe('buyer@example.com');
    expect(mocks.send.mock.calls[0][0].text).toContain('홍실 아크릴 블록');
    expect(rpcCalls('complete_email_delivery')[0][1]).toMatchObject({
      target_dedupe_key: `order_confirmation:${ORDER_ID}`,
      target_status: 'sent',
    });
  });

  /* 메일은 service role로 order_items를 읽어 RLS가 걸리지 않는다 — 랜덤 판매 굿즈(D5②)의 배정 옵션은 코드에서 가린다. */
  it('랜덤 판매 상품은 배정 옵션 대신 랜덤 한 줄로 적는다', async () => {
    mocks.order = { ...mocks.order, total: 15_000 };
    mocks.items = [
      { id: 'item-1', good_id: 'rnd', variant_id: '00000000-0000-4000-8000-00000000000b', good_name_snapshot: '랜덤 포토카드',
        variant_name_snapshot: '배정-비밀', option_sale_mode_snapshot: 'random', qty: 2, unit_price: 5000 },
      { id: 'item-2', good_id: 'rnd', variant_id: '00000000-0000-4000-8000-00000000000c', good_name_snapshot: '랜덤 포토카드',
        variant_name_snapshot: '배정-비밀2', option_sale_mode_snapshot: 'random', qty: 1, unit_price: 5000 },
    ];

    await sendOrderConfirmationEmail(ORDER_ID);

    const { text, html } = mocks.send.mock.calls[0][0] as { text: string; html: string };
    expect(`${text}${html}`).not.toMatch(/비밀/);
    expect(text).toContain('랜덤 포토카드 · 랜덤');
    expect(text.match(/랜덤 포토카드/g)).toHaveLength(1);
    expect(text).toContain('상품 합계: ₩15,000');
  });

  it('배송비와 쿠폰 할인은 주문 당시 저장값을 별도로 표시한다', async () => {
    mocks.order = { ...mocks.order, total: 22_000, shipping_fee: 3000, discount_total: 5000 };
    mocks.items = [{ id: 'item-1', good_name_snapshot: '홍실 아크릴 블록', qty: 2, unit_price: 12_000 }];

    await sendOrderConfirmationEmail(ORDER_ID);

    const body = mocks.send.mock.calls[0][0].text as string;
    expect(body).toContain('상품 합계: ₩24,000');
    expect(body).toContain('배송비: ₩3,000');
    expect(body).toContain('쿠폰 할인: −₩5,000');
    expect(body).toContain('총 결제금액: ₩22,000');
  });

  /* 전자상거래 계약내용 서면이다 — 적립금이 빠지면 굿즈 합계+배송비−할인이 총 결제금액과
     맞지 않는다(UX-7). orders.total은 적립금까지 뺀 값이다. */
  it('적립금 사용액을 쿠폰 할인과 따로 적어 금액 합계가 맞게 한다', async () => {
    mocks.order = { ...mocks.order, total: 20_000, shipping_fee: 3000, discount_total: 0, store_credit_total: 3000 };
    mocks.items = [{ id: 'item-1', good_name_snapshot: '홍실 아크릴 블록', qty: 2, unit_price: 10_000 }];

    await sendOrderConfirmationEmail(ORDER_ID);

    const { text, html } = mocks.send.mock.calls[0][0] as { text: string; html: string };
    expect(text).toContain('상품 합계: ₩20,000');
    expect(text).toContain('배송비: ₩3,000');
    expect(text).toContain('적립금 사용: −₩3,000');
    expect(text).toContain('총 결제금액: ₩20,000');
    expect(text).not.toContain('쿠폰 할인');
    expect(html).toContain('적립금 사용');
  });

  it('이미 발송된 주문은 클레임에 실패하고 다시 보내지 않는다', async () => {
    mocks.rpc.mockImplementation(async (name: string) => (
      name === 'claim_email_delivery' ? { data: false, error: null } : { data: null, error: null }
    ));

    const result = await sendOrderConfirmationEmail(ORDER_ID);

    expect(result).toEqual({ status: 'skipped', reason: 'already_delivered' });
    expect(mocks.send).not.toHaveBeenCalled();
    expect(rpcCalls('complete_email_delivery')).toHaveLength(0);
    /* 상태는 테이블 직접 조회(운영에서 permission denied)가 아니라 서비스 전용 RPC로, 클레임과 같은 키로 읽는다. */
    expect(mocks.deliveryStatusReads).toEqual([rpcCalls('claim_email_delivery')[0][1].target_dedupe_key]);
  });

  it('클레임을 못 받았는데 상태를 읽지 못하거나 재시도 상한이면 결과를 모른다고 남긴다', async () => {
    mocks.rpc.mockImplementation(async (name: string) => (
      name === 'claim_email_delivery' ? { data: false, error: null } : { data: null, error: null }
    ));

    mocks.deliveryStatusError = { message: 'boom' };
    expect(await sendOrderConfirmationEmail(ORDER_ID)).toEqual({ status: 'failed', error: 'delivery_outcome_unknown' });

    mocks.deliveryStatusError = null; mocks.deliveryStatus = 'failed';
    expect(await sendOrderConfirmationEmail(ORDER_ID)).toEqual({ status: 'failed', error: 'delivery_outcome_unknown' });

    expect(mocks.send).not.toHaveBeenCalled();
    expect(rpcCalls('complete_email_delivery')).toHaveLength(0);
  });

  // provider 키 없이 첫 주문이 확정되면 이전에는 이력 0행·로그 0줄이었다. 나중에 키를
  // 채운 운영자에게 "다시 보낼 메일이 없습니다"만 남으면 구매자는 서면을 영영 못 받는다.
  it('provider가 설정되지 않아도 실패 이력을 남겨 나중에 다시 보낼 수 있게 한다', async () => {
    mocks.providerConfigured = false;
    mocks.send.mockResolvedValue({ status: 'skipped', reason: 'provider_not_configured' });

    const result = await sendOrderConfirmationEmail(ORDER_ID);

    expect(result).toEqual({ status: 'failed', error: 'provider_not_configured' });
    expect(rpcCalls('claim_email_delivery')).toHaveLength(1);
    expect(rpcCalls('complete_email_delivery')[0][1]).toMatchObject({
      target_dedupe_key: `order_confirmation:${ORDER_ID}`,
      target_status: 'failed',
      target_error: 'provider_not_configured',
    });
    expect(loggedLines().some((line) => line.includes('provider_not_configured'))).toBe(true);
  });

  it('service role이 없으면 건너뛰되 사유를 로그로 남긴다', async () => {
    mocks.serviceConfigured = false;

    const result = await sendOrderConfirmationEmail(ORDER_ID);

    expect(result).toEqual({ status: 'skipped', reason: 'service_role_not_configured' });
    expect(mocks.send).not.toHaveBeenCalled();
    expect(loggedLines().some((line) => (
      line.includes('service_role_not_configured') && line.includes(ORDER_ID)
    ))).toBe(true);
  });

  it('멱등이 흡수한 재전송은 로그를 남기지 않는다', async () => {
    mocks.rpc.mockImplementation(async (name: string) => (
      name === 'claim_email_delivery' ? { data: false, error: null } : { data: null, error: null }
    ));

    await sendOrderConfirmationEmail(ORDER_ID);

    expect(loggedLines()).toHaveLength(0);
  });

  it('발송이 실패해도 예외를 던지지 않고 실패를 이력에 남긴다', async () => {
    mocks.send.mockResolvedValue({ status: 'failed', error: 'provider body contains buyer@example.com' });

    const result = await sendOrderConfirmationEmail(ORDER_ID);

    expect(result).toEqual({ status: 'failed', error: 'provider_failure' });
    expect(rpcCalls('complete_email_delivery')[0][1]).toMatchObject({
      target_status: 'failed',
      target_error: 'provider_failure',
    });
    expect(loggedLines().join('\n')).not.toMatch(/buyer@example\.com|provider body/);
  });

  it('주문을 읽지 못해도 예외를 던지지 않는다', async () => {
    mocks.orderError = { message: 'boom' };

    const result = await sendOrderConfirmationEmail(ORDER_ID);

    expect(result.status).toBe('failed');
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('수신 이메일이 없으면 건너뛰되 사유를 로그로 남긴다', async () => {
    mocks.profile = { email: null };

    const result = await sendOrderConfirmationEmail(ORDER_ID);

    expect(result).toEqual({ status: 'skipped', reason: 'recipient_missing' });
    expect(mocks.send).not.toHaveBeenCalled();
    expect(loggedLines().some((line) => (
      line.includes('recipient_missing') && line.includes(ORDER_ID)
    ))).toBe(true);
  });

  // 재발송은 임의 시점이다. 청약철회로 취소된 주문에 "결제가 확인됐고 배송 준비를
  // 시작합니다"를 보내면 거짓 고지다.
  it('취소된 주문에는 확인 메일을 다시 보내지 않는다', async () => {
    mocks.order = { ...mocks.order, status: 'canceled' };

    const result = await sendOrderConfirmationEmail(ORDER_ID);

    expect(result).toEqual({ status: 'skipped', reason: 'order_status_mismatch:canceled' });
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
    expect(loggedLines().some((line) => line.includes('order_status_mismatch:canceled'))).toBe(true);
  });

  it('결제가 확정되지 않은 주문에는 확인 메일을 보내지 않는다', async () => {
    mocks.order = { ...mocks.order, status: 'pending' };

    const result = await sendOrderConfirmationEmail(ORDER_ID);

    expect(result).toEqual({ status: 'skipped', reason: 'order_status_mismatch:pending' });
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('배송·완료로 넘어간 주문에는 확인 메일을 다시 보낼 수 있다', async () => {
    mocks.order = { ...mocks.order, status: 'done' };

    const result = await sendOrderConfirmationEmail(ORDER_ID);

    expect(result.status).toBe('sent');
  });
});

describe('sendOrderShippedEmail', () => {
  beforeEach(() => {
    mocks.order = { ...mocks.order, status: 'shipping' };
  });

  it('배송 건 ID로 저장된 운송장을 본문에 넣는다', async () => {
    const result = await sendOrderShippedEmail({
      orderId: ORDER_ID,
      shipmentId: mocks.shipments[0].id,
    });

    expect(result.status).toBe('sent');
    expect(rpcCalls('claim_email_delivery')[0][1]).toMatchObject({
      target_dedupe_key: `order_shipped:${ORDER_ID}:${mocks.shipments[0].id}`,
      target_template: 'order_shipped',
    });
    const body = mocks.send.mock.calls[0][0].text as string;
    expect(body).toContain('한진택배');
    expect(body).toContain('123456789012');
  });

  it('운송장 값이 없어도 배송 시작을 알린다', async () => {
    const result = await sendOrderShippedEmail({ orderId: ORDER_ID });

    expect(result.status).toBe('sent');
    expect(mocks.send.mock.calls[0][0].subject).toContain('배송');
  });

  // 인자에만 의존하면 값을 넘기지 않는 호출자 하나가 빈 메일을 보내고 dedupe 행을
  // sent로 닫아버린다. 재발송처럼 폼 입력이 없는 경로도 완전한 메일을 만들어야 한다.
  it('legacy 단일 배송건은 식별자를 생략해도 저장된 운송장을 읽는다', async () => {
    mocks.order = {
      ...mocks.order,
      shipping_carrier: 'hanjin',
      tracking_number: '123456789012',
    };

    const result = await sendOrderShippedEmail({ orderId: ORDER_ID });

    expect(result.status).toBe('sent');
    const body = mocks.send.mock.calls[0][0].text as string;
    expect(body).toContain('한진택배');
    expect(body).toContain('123456789012');
    expect(body).toContain('hanjin.com');
    expect(body).not.toContain('운송장 정보가 등록되면');
  });

  // 배송 후 청약철회로 주문이 취소되면 "배송지로 이동하고 있습니다"는 더 이상 사실이 아니다.
  it('취소된 주문에는 배송 시작 메일을 다시 보내지 않는다', async () => {
    mocks.order = { ...mocks.order, status: 'canceled' };

    const result = await sendOrderShippedEmail({ orderId: ORDER_ID });

    expect(result).toEqual({ status: 'skipped', reason: 'order_status_mismatch:canceled' });
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('아직 배송을 시작하지 않은 주문에는 배송 시작 메일을 보내지 않는다', async () => {
    mocks.order = { ...mocks.order, status: 'paid' };

    const result = await sendOrderShippedEmail({ orderId: ORDER_ID });

    expect(result).toEqual({ status: 'skipped', reason: 'order_status_mismatch:paid' });
    expect(mocks.send).not.toHaveBeenCalled();
  });
});

describe('sendRestockAlertEmails (#326)', () => {
  const ALERT_ID = '11111111-1111-4111-8111-111111111111';
  /* 다시 읽는 기간(최근 7일)을 결정적으로 재려고 시계만 고정한다 — 타이머·Promise 는 그대로다. */
  const NOW = '2026-10-23T03:00:00.000Z';

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(NOW));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('notified 로 넘어간 신청자마다 클레임 → 발송한다', async () => {
    const results = await sendRestockAlertEmails('g13');

    expect(results).toEqual([{ status: 'sent' }]);
    expect(rpcCalls('claim_email_delivery')[0][1]).toMatchObject({
      target_dedupe_key: `restock_alert:${ALERT_ID}:2026-10-22T02:00:00.000Z`,
      target_template: 'restock_alert',
      target_recipient: 'fan@example.com',
      target_subject: '[엑스스퀘어] 재입고 알림 — 홍실 아크릴 블록',
    });
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(mocks.send.mock.calls[0][0].text).toContain('홍실 아크릴 블록');
    expect(mocks.send.mock.calls[0][0].text).toContain('/shop/g13');
  });

  /* 재신청→재품절→재입고 사이클마다 새 메일이어야 한다. 키에 전이 시각이 없으면
     두 번째 재입고 메일이 첫 사이클의 sent 행에 막혀 조용히 사라진다. */
  it('사이클마다 다른 dedupe_key 를 쓴다', async () => {
    await sendRestockAlertEmails('g13');
    mocks.restockRows = [{
      ...mocks.restockRows[0],
      notified_at: '2026-10-23T02:00:00.000Z',
    }];
    await sendRestockAlertEmails('g13');

    const keys = rpcCalls('claim_email_delivery').map((call) => call[1].target_dedupe_key);
    expect(new Set(keys).size).toBe(2);
  });

  /* 재고를 건드릴 때마다 조건 없이 불린다 — 신청자 없는 굿즈가 절대다수다. */
  it('발송 대기 중 상품이 초안으로 내려가면 재입고 메일을 보내지 않는다', async () => {
    mocks.good = { ...mocks.good, published_at: null };
    expect(await sendRestockAlertEmails('g13')).toEqual([{ status: 'skipped', reason: 'good_unavailable' }]);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('보낼 신청이 없으면 조용히 넘어간다', async () => {
    mocks.restockRows = [];

    const results = await sendRestockAlertEmails('g13');

    expect(results).toEqual([{ status: 'skipped', reason: 'no_notified_alerts' }]);
    expect(mocks.send).not.toHaveBeenCalled();
    expect(loggedLines()).toEqual([]);
  });

  it('이미 보낸 사이클은 클레임이 걸러 다시 보내지 않는다', async () => {
    mocks.rpc.mockImplementation(async (name: string) => (
      name === 'claim_email_delivery' ? { data: false, error: null } : { data: null, error: null }
    ));

    const results = await sendRestockAlertEmails('g13');

    expect(results).toEqual([{ status: 'skipped', reason: 'already_delivered' }]);
    expect(mocks.send).not.toHaveBeenCalled();
    expect(loggedLines()).toEqual([]);
  });

  it('한 수신자의 실패가 다른 수신자의 발송을 막지 않는다', async () => {
    mocks.restockRows = [
      { id: ALERT_ID, notified_at: '2026-10-22T02:00:00.000Z', profiles: { email: null } },
      {
        id: '22222222-2222-4222-8222-222222222222',
        notified_at: '2026-10-22T02:00:00.000Z',
        profiles: { email: 'fan2@example.com' },
      },
    ];

    const results = await sendRestockAlertEmails('g13');

    expect(results).toEqual([
      { status: 'skipped', reason: 'recipient_missing' },
      { status: 'sent' },
    ]);
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(mocks.send.mock.calls[0][0].to).toBe('fan2@example.com');
    expect(loggedLines().some((line) => line.includes('recipient_missing'))).toBe(true);
  });

  it('service role 이 없으면 아무것도 읽지 않고 결과 하나로 접는다', async () => {
    mocks.serviceConfigured = false;

    const results = await sendRestockAlertEmails('g13');

    expect(results).toEqual([{ status: 'skipped', reason: 'service_role_not_configured' }]);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('조회가 실패해도 던지지 않고 실패를 기록한다', async () => {
    mocks.restockError = { message: 'boom' };

    const results = await sendRestockAlertEmails('g13');

    expect(results).toEqual([{ status: 'failed', error: 'unexpected_email_failure' }]);
    expect(loggedLines().some((line) => line.includes('restock alert failed'))).toBe(true);
  });

  /* 신청 행은 지우지 않고(이력 보존) 옵션 키로 굿즈당 행 수가 늘었다. 기간·범위 없이 오래된 순으로 읽으면
     PostgREST max_rows(1000)에서 가장 최신 사이클이 조용히 잘려 그 굿즈의 재입고 메일이 영영 끊긴다. */
  it('지난 사이클 신청이 1,000행 넘게 쌓여도 이번 사이클을 빠짐없이 읽어 보낸다', async () => {
    const CURRENT = '99999999-9999-4999-8999-999999999999';
    const past = Array.from({ length: 1_100 }, (_, index) => ({
      id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
      notified_at: `2026-10-${String(17 + (index % 5)).padStart(2, '0')}T01:00:00.000Z`,
      variant_id: null,
      profiles: { email: `past-${index}@example.com` },
    }));
    mocks.restockRows = [...past, { id: CURRENT, notified_at: '2026-10-23T02:59:00.000Z', variant_id: null, profiles: { email: 'now@example.com' } }];
    const currentKey = `restock_alert:${CURRENT}:2026-10-23T02:59:00.000Z`;
    /* 지난 사이클은 이미 보냈다 — 클레임이 거른다. */
    mocks.rpc.mockImplementation(async (name: string, args?: { target_dedupe_key?: string }) => (
      name === 'claim_email_delivery' ? { data: args?.target_dedupe_key === currentKey, error: null } : { data: null, error: null }
    ));

    const results = await sendRestockAlertEmails('g13');

    const claimed = rpcCalls('claim_email_delivery').map((call) => call[1].target_dedupe_key as string);
    expect(claimed).toHaveLength(1_101);
    expect(new Set(claimed).size).toBe(1_101);
    expect(claimed).toContain(currentKey);
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(mocks.send.mock.calls[0][0].to).toBe('now@example.com');
    expect(results.filter((result) => result.status === 'sent')).toHaveLength(1);
    expect(loggedLines()).toEqual([]);
  });

  /* 다시 읽는 기간은 전이 뒤 7일이다. 그보다 오래된 사이클은 알림함이 이미 받았고, 그만큼 늦은 "다시 판매를
     시작했어요"는 사실이 아닐 수 있어 메일로 보내지 않는다. */
  it('전이 뒤 7일이 지난 사이클은 다시 읽지 않는다', async () => {
    mocks.restockRows = [
      { id: ALERT_ID, notified_at: '2026-10-16T02:59:59.999Z', variant_id: null, profiles: { email: 'stale@example.com' } },
      { id: '22222222-2222-4222-8222-222222222222', notified_at: '2026-10-16T03:00:00.000Z', variant_id: null, profiles: { email: 'fresh@example.com' } },
    ];

    const results = await sendRestockAlertEmails('g13');

    expect(mocks.restockSince).toEqual(['2026-10-16T03:00:00.000Z']);
    expect(results).toEqual([{ status: 'sent' }]);
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(mocks.send.mock.calls[0][0].to).toBe('fresh@example.com');
  });

  /* 기간 안의 행은 끝까지 읽는다 — 읽는 사이 행이 바뀌어 스냅샷이 어긋나면 일부만 보내지 않고 이번 배치를 접는다
     (클레임 전이라 다음 재고 접점에서 다시 읽는다). */
  it('읽는 사이 신청 행이 바뀌면 일부만 보내지 않고 배치를 접는다', async () => {
    mocks.restockRows = Array.from({ length: 501 }, (_, index) => ({
      id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
      notified_at: '2026-10-22T02:00:00.000Z',
      variant_id: null,
      profiles: { email: `fan-${index}@example.com` },
    }));
    /* 첫 페이지(500행)를 읽은 뒤 아직 읽지 않은 신청자가 재신청해 notified 행 하나가 빠진다. */
    mocks.beforeRestockPage = (page) => {
      if (page === 1) mocks.restockRows = mocks.restockRows.slice(0, 500);
    };

    const results = await sendRestockAlertEmails('g13');

    expect(results).toEqual([{ status: 'failed', error: 'unexpected_email_failure' }]);
    expect(rpcCalls('claim_email_delivery')).toHaveLength(0);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  /* PD-11 — 옵션 단위 신청. service role 은 goods_variants 를 직접 읽지 못해 봉인된 RPC 로 옵션 이름을 받는다. */
  describe('옵션 단위 신청', () => {
    const VARIANT_ID = '00000000-0000-4000-8000-000000056711';
    const SECOND_ALERT = '22222222-2222-4222-8222-222222222222';

    function withOptionNames(rows: { variant_id: string; option_name: string }[] | null, error: { message: string } | null = null) {
      mocks.rpc.mockImplementation(async (name: string) => {
        if (name === 'claim_email_delivery') return { data: true, error: null };
        if (name === 'service_restock_alert_option_names') return { data: rows, error };
        return { data: null, error: null };
      });
    }

    it('상품 단위 신청만 있으면 옵션 이름을 읽지 않고 예전 키 형식 그대로 보낸다', async () => {
      await sendRestockAlertEmails('g13');

      expect(rpcCalls('service_restock_alert_option_names')).toHaveLength(0);
      expect(rpcCalls('claim_email_delivery')[0][1].target_dedupe_key).toBe(`restock_alert:${ALERT_ID}:2026-10-22T02:00:00.000Z`);
    });

    it('옵션 신청은 옵션 이름·옵션을 고른 링크·옵션 키로 보내고 상품 단위 신청은 그대로 둔다', async () => {
      withOptionNames([{ variant_id: VARIANT_ID, option_name: '빨강' }]);
      mocks.restockRows = [
        { id: ALERT_ID, notified_at: '2026-10-22T02:00:00.000Z', variant_id: null, profiles: { email: 'fan@example.com' } },
        { id: SECOND_ALERT, notified_at: '2026-10-23T01:00:00.000Z', variant_id: VARIANT_ID, profiles: { email: 'fan2@example.com' } },
      ];

      const results = await sendRestockAlertEmails('g13');

      expect(results).toEqual([{ status: 'sent' }, { status: 'sent' }]);
      expect(rpcCalls('service_restock_alert_option_names')).toEqual([['service_restock_alert_option_names', { target_good_id: 'g13' }]]);
      const claims = rpcCalls('claim_email_delivery').map((call) => call[1]);
      expect(claims[0]).toMatchObject({
        target_dedupe_key: `restock_alert:${ALERT_ID}:2026-10-22T02:00:00.000Z`,
        target_subject: '[엑스스퀘어] 재입고 알림 — 홍실 아크릴 블록',
      });
      expect(claims[1]).toMatchObject({
        target_dedupe_key: `restock_alert:${SECOND_ALERT}:${VARIANT_ID}:2026-10-23T01:00:00.000Z`,
        target_recipient: 'fan2@example.com',
        target_subject: '[엑스스퀘어] 재입고 알림 — 홍실 아크릴 블록 · 빨강',
      });
      const optionMail = mocks.send.mock.calls[1][0];
      expect(optionMail.text).toContain('홍실 아크릴 블록 · 빨강 옵션이 다시 판매를 시작했어요.');
      expect(optionMail.text).toContain(`/shop/g13?variant=${VARIANT_ID}`);
      const goodsMail = mocks.send.mock.calls[0][0];
      expect(goodsMail.text).toContain('홍실 아크릴 블록 상품이 다시 판매를 시작했어요.');
      expect(goodsMail.text).not.toContain('variant=');
    });

    /* T7 리뷰 RV-7: 랜덤 전환 전에 옵션 단위로 신청한 알림. 상세는 랜덤 굿즈의 ?variant= 를 무시하고 '랜덤'으로 판다 —
       고객이 고를 수 없는 옵션의 재입고를 알리지 않는다. 신청별 dedupe 키는 그대로다. */
    it('랜덤 판매 상품은 옵션 신청도 상품 단위 문구·링크로 보내고 옵션 이름을 읽지 않는다', async () => {
      withOptionNames([{ variant_id: VARIANT_ID, option_name: '빨강' }]);
      mocks.good = { ...mocks.good, option_sale_mode: 'random' };
      mocks.restockRows = [
        { id: SECOND_ALERT, notified_at: '2026-10-23T01:00:00.000Z', variant_id: VARIANT_ID, profiles: { email: 'fan2@example.com' } },
      ];

      const results = await sendRestockAlertEmails('g13');

      expect(results).toEqual([{ status: 'sent' }]);
      expect(rpcCalls('service_restock_alert_option_names')).toHaveLength(0);
      expect(rpcCalls('claim_email_delivery')[0][1]).toMatchObject({
        target_dedupe_key: `restock_alert:${SECOND_ALERT}:${VARIANT_ID}:2026-10-23T01:00:00.000Z`,
        target_subject: '[엑스스퀘어] 재입고 알림 — 홍실 아크릴 블록',
      });
      const mail = mocks.send.mock.calls[0][0];
      expect(mail.text).toContain('홍실 아크릴 블록 상품이 다시 판매를 시작했어요.');
      expect(mail.text).not.toContain('variant=');
      expect(mail.text).not.toContain('빨강');
    });

    it('옵션 이름을 못 읽으면 이번 배치를 보내지 않고 실패로 남긴다(클레임 전이라 다음 접점에서 다시 보낸다)', async () => {
      withOptionNames(null, { message: 'permission denied' });
      mocks.restockRows = [
        { id: SECOND_ALERT, notified_at: '2026-10-23T01:00:00.000Z', variant_id: VARIANT_ID, profiles: { email: 'fan2@example.com' } },
      ];

      const results = await sendRestockAlertEmails('g13');

      expect(results).toEqual([{ status: 'failed', error: 'unexpected_email_failure' }]);
      expect(rpcCalls('claim_email_delivery')).toHaveLength(0);
      expect(mocks.send).not.toHaveBeenCalled();
    });
  });
});

 it('같은 주문의 두 배송건에 각 품목만 담아 서로 다른 멱등 키로 보낸다', async () => {
  mocks.order = {...mocks.order,status:'shipping'};
  mocks.items = [{id:'item-1',good_name_snapshot:'김포 상품',qty:1,unit_price:1000},{id:'item-2',good_name_snapshot:'남양주 상품',qty:1,unit_price:1000}];
  mocks.shipments = [shipmentFixture({orderId:ORDER_ID}),shipmentFixture({id:'00000000-0000-4000-8000-000000044702',orderId:ORDER_ID,originName:'남양주',orderItemIds:['item-2'],trackingNumber:'9876543210'})];
  await sendOrderShippedEmail({orderId:ORDER_ID,shipmentId:mocks.shipments[0].id});
  await sendOrderShippedEmail({orderId:ORDER_ID,shipmentId:mocks.shipments[1].id});
  const claims = rpcCalls('claim_email_delivery');
  expect(claims[0][1].target_dedupe_key).not.toBe(claims[1][1].target_dedupe_key);
  expect(mocks.send.mock.calls[0][0].text).toContain('김포 상품');
  expect(mocks.send.mock.calls[0][0].text).not.toContain('남양주 상품');
  expect(mocks.send.mock.calls[1][0].text).toContain('남양주 상품');
  expect(mocks.send.mock.calls[1][0].text).not.toContain('김포 상품');
  expect(await sendOrderShippedEmail({orderId:ORDER_ID})).toEqual({status:'skipped',reason:'shipment_reference_required'});
 });
 it('DB가 발급한 16자리 주문번호·배송건번호로 배송 메일을 쓰고 출고지 이름은 싣지 않는다', async () => {
  mocks.order = {...mocks.order,status:'shipping',order_number:'2026102710000009'};
  mocks.items = [{id:'item-1',good_name_snapshot:'상품',qty:1,unit_price:1000}];
  mocks.shipments = [shipmentFixture({orderId:ORDER_ID,shipmentNumber:'2026102730000011',originName:'남양주',orderItemIds:['item-1']})];
  await sendOrderShippedEmail({orderId:ORDER_ID,shipmentId:mocks.shipments[0].id});
  const sent = mocks.send.mock.calls[0][0];
  expect(sent.subject).toBe('[엑스스퀘어] 상품이 배송을 시작했어요 (주문번호 2026102710000009)');
  expect(sent.text).toContain('배송건번호: 2026102730000011');
  expect(`${sent.subject}${sent.text}${sent.html}`).not.toContain('남양주');
 });
 it('다른 배송이 출발했어도 아직 준비 중인 배송건의 메일은 보내지 않는다', async () => {
  mocks.order = {...mocks.order,status:'shipping'};
  mocks.shipments[0].status='ready';
  expect(await sendOrderShippedEmail({orderId:ORDER_ID,shipmentId:mocks.shipments[0].id})).toEqual({status:'skipped',reason:'shipment_status_mismatch'});
  expect(mocks.send).not.toHaveBeenCalled();
 });


describe('gift audience isolation', () => {
  it('separates payer money and recipient private address under different dedupe keys', async () => {
    mocks.gift = true;
    expect(await sendOrderConfirmationEmail(ORDER_ID)).toEqual({ status: 'sent' });
    expect(mocks.send).toHaveBeenCalledTimes(2);
    const payer = mocks.send.mock.calls[0][0], recipient = mocks.send.mock.calls[1][0];
    expect(payer.to).toBe('buyer@example.com'); expect(payer.text).not.toContain('세종대로');
    expect(payer.text).not.toContain('010-1234'); expect(payer.text).toContain('27,000');
    expect(recipient.to).toBe('recipient@example.com'); expect(recipient.text).toContain('세종대로');
    expect(recipient.text).not.toContain('27,000'); expect(recipient.text).not.toContain('12,000');
    expect(recipient.text).not.toContain('buyer@example.com');
    expect(rpcCalls('claim_email_delivery').map(c => c[1].target_dedupe_key)).toEqual([
      `order_confirmation:${ORDER_ID}`, `order_confirmation:${ORDER_ID}:recipient`,
    ]);
  });
  it('hides recipient tracking in payer shipment messages and retries only selected recipient', async () => {
    mocks.gift = true; mocks.order = { ...mocks.order, status: 'shipping' };
    await sendOrderShippedEmail({ orderId: ORDER_ID });
    expect(mocks.send.mock.calls[0][0].text).not.toContain('123456789012');
    expect(mocks.send.mock.calls[1][0].text).toContain('123456789012');
    mocks.send.mockClear();
    await sendOrderShippedEmail({ orderId: ORDER_ID, shipmentId: mocks.shipments[0].id, audience: 'recipient' });
    expect(mocks.send).toHaveBeenCalledTimes(1); expect(mocks.send.mock.calls[0][0].to).toBe('recipient@example.com');
  });
  it('records a payer failure without suppressing the recipient attempt', async () => {
    mocks.gift = true; mocks.send.mockResolvedValueOnce({ status: 'failed', error: 'provider_http_503' });
    expect(await sendOrderConfirmationEmail(ORDER_ID)).toEqual({ status: 'failed', error: 'provider_http_503' });
    expect(mocks.send).toHaveBeenCalledTimes(2);
    expect(rpcCalls('complete_email_delivery').map(c => c[1].target_status)).toEqual(['failed', 'sent']);
  });
  it('does not report missing recipients or pending claims as fully delivered', async () => {
    mocks.gift = true; mocks.giftRecipientEmail = null;
    expect(await sendOrderConfirmationEmail(ORDER_ID)).toEqual({ status: 'skipped', reason: 'recipient_missing' });
    mocks.gift = false; mocks.deliveryStatus = 'pending';
    mocks.rpc.mockResolvedValue({ data: false, error: null });
    expect(await sendOrderConfirmationEmail(ORDER_ID)).toEqual({ status: 'skipped', reason: 'delivery_in_progress' });
  });
  it('reads all 1001 distinct line snapshots before rendering', async () => {
    mocks.items = Array.from({ length: 1001 }, (_, i) => ({ id: String(i).padStart(5,'0'), good_name_snapshot: `상품-${i}`, qty: 1, unit_price: 100 }));
    await sendOrderConfirmationEmail(ORDER_ID);
    expect(mocks.send.mock.calls[0][0].text).toContain('상품-1000');
  });
});

it('uses the v2 contractual totals and refuses inconsistent immutable item identity', async () => {
  const { transactionDisplay, transactionQuoteId } = await import('@/test/fixtures/cart-transaction');
  const row = transactionDisplay.lines[0];
  mocks.receipt = { orderId: ORDER_ID, quoteId: transactionQuoteId, display: transactionDisplay };
  mocks.order = { ...mocks.order, calculation_version: 2, total: 16000, volume_discount_total: 2000,
    discount_total: 1000, store_credit_total: 1000, shipping_fee: 0, shipping_collect_total: 3000 };
  mocks.items = [{ id: row.lineId, variant_id: row.variantId, good_name_snapshot: '거래 상품', qty: row.qty, unit_price: row.unitPrice }];
  expect(await sendOrderConfirmationEmail(ORDER_ID)).toEqual({ status: 'sent' });
  const text = mocks.send.mock.calls[0][0].text;
  expect(text).toContain('복수구매 할인: −₩2,000'); expect(text).toContain('온라인 결제금액: ₩16,000');
  expect(text).toContain('착불 배송비 · 수령 시 별도: ₩3,000'); expect(text).toContain('총 부담금액: ₩19,000');
  mocks.send.mockClear(); mocks.items[0].id = 'wrong-line';
  expect((await sendOrderConfirmationEmail(ORDER_ID)).status).toBe('failed'); expect(mocks.send).not.toHaveBeenCalled();
});

describe('sendVirtualAccountIssuedEmail (ADR-0049)', () => {
  const account = {
    bankCode: '20', accountNumber: '1234567890123', dueAt: '2026-11-24T14:59:00.000Z',
    amount: 27_000, useEscrow: true, state: 'awaiting',
  };

  function mockAccount(value: unknown) {
    mocks.rpc.mockImplementation(async (name: string) => {
      if (name === 'claim_email_delivery') return { data: true, error: null };
      if (name === 'service_order_virtual_account') return { data: value, error: null };
      return { data: null, error: null };
    });
  }

  it('pending 주문의 입금 대기 계좌를 주문당 한 키로 안내한다', async () => {
    mocks.order = { ...mocks.order, status: 'pending' };
    mockAccount(account);

    const result = await sendVirtualAccountIssuedEmail(ORDER_ID);

    expect(result.status).toBe('sent');
    expect(rpcCalls('service_order_virtual_account')[0][1]).toEqual({ p_order_id: ORDER_ID });
    expect(rpcCalls('claim_email_delivery')[0][1]).toMatchObject({
      target_dedupe_key: `order_virtual_account:${ORDER_ID}`,
      target_template: 'order_virtual_account',
      target_recipient: 'buyer@example.com',
    });
    const { subject, text } = mocks.send.mock.calls[0][0] as { subject: string; text: string };
    expect(subject).toContain('입금 계좌를 안내해 드려요');
    expect(text).toContain('1234567890123');
    expect(text).toContain('구매안전서비스');
  });

  it.each(['deposited', 'checking', 'closed'])('계좌 상태가 %s이면 보내지 않는다', async (state) => {
    mocks.order = { ...mocks.order, status: 'pending' };
    mockAccount({ ...account, state });

    const result = await sendVirtualAccountIssuedEmail(ORDER_ID);

    expect(result).toEqual({ status: 'skipped', reason: `virtual_account_state_mismatch:${state}` });
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('pending이 아닌 주문(이미 입금 확인·취소)은 보내지 않는다', async () => {
    mocks.order = { ...mocks.order, status: 'paid' };
    mockAccount(account);

    const result = await sendVirtualAccountIssuedEmail(ORDER_ID);

    expect(result).toEqual({ status: 'skipped', reason: 'order_status_mismatch:paid' });
    expect(rpcCalls('service_order_virtual_account')).toHaveLength(0);
  });

  it('발급된 계좌가 없으면 보내지 않는다', async () => {
    mocks.order = { ...mocks.order, status: 'pending' };
    mockAccount(null);
    expect(await sendVirtualAccountIssuedEmail(ORDER_ID)).toEqual({ status: 'skipped', reason: 'virtual_account_missing' });
  });

  it('이미 보낸 주문은 다시 보내지 않는다(멱등)', async () => {
    mocks.order = { ...mocks.order, status: 'pending' };
    mocks.rpc.mockImplementation(async (name: string) => {
      if (name === 'claim_email_delivery') return { data: false, error: null };
      if (name === 'service_order_virtual_account') return { data: account, error: null };
      return { data: null, error: null };
    });
    expect(await sendVirtualAccountIssuedEmail(ORDER_ID)).toEqual({ status: 'skipped', reason: 'already_delivered' });
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('조회가 실패해도 던지지 않고 로그를 남긴다', async () => {
    mocks.order = { ...mocks.order, status: 'pending' };
    mocks.rpc.mockImplementation(async (name: string) => (
      name === 'service_order_virtual_account' ? { data: null, error: { message: 'boom' } } : { data: null, error: null }
    ));
    const result = await sendVirtualAccountIssuedEmail(ORDER_ID);
    expect(result.status).toBe('failed');
    expect(loggedLines().some((line) => line.includes('virtual account issued failed'))).toBe(true);
  });
});

describe('입금 오류 되돌림 메일(ADR-0049 결정 4)', () => {
  const account = {
    bankCode: '20', accountNumber: 'X6505636518308', dueAt: '2099-11-25T14:59:00.000Z',
    amount: 31_000, useEscrow: false, state: 'reversed', reversal: { sequence: 2, resolution: null },
  };

  function mockAccount(value: unknown) {
    mocks.rpc.mockImplementation(async (name: string) => {
      if (name === 'claim_email_delivery') return { data: true, error: null };
      if (name === 'service_order_virtual_account') return { data: value, error: null };
      return { data: null, error: null };
    });
  }

  it('재입금을 기다리는 계좌면 되돌림 번호로 한 통 보낸다 — 아직 나가지 않은 주문은 자동 취소도 알린다', async () => {
    mocks.order = { ...mocks.order, status: 'paid' };
    mockAccount(account);

    const result = await sendDepositReversalEmail(ORDER_ID);

    expect(result.status).toBe('sent');
    expect(rpcCalls('claim_email_delivery')[0][1]).toMatchObject({
      target_dedupe_key: `order_deposit_reversal:${ORDER_ID}:2`,
      target_template: 'order_deposit_reversal',
      target_recipient: 'buyer@example.com',
    });
    const { subject, text } = mocks.send.mock.calls[0][0] as { subject: string; text: string };
    expect(subject).toContain('다시 입금이 필요해요');
    expect(text).toContain('X6505636518308');
    expect(text).toContain('자동으로 취소');
  });

  it('이미 다시 입금됐거나 되돌림 기록이 없거나 주문이 취소됐으면 보내지 않는다', async () => {
    mocks.order = { ...mocks.order, status: 'paid' };
    mockAccount({ ...account, state: 'deposited' });
    expect(await sendDepositReversalEmail(ORDER_ID)).toEqual({ status: 'skipped', reason: 'virtual_account_state_mismatch:deposited' });
    mockAccount({ ...account, reversal: null });
    expect(await sendDepositReversalEmail(ORDER_ID)).toEqual({ status: 'skipped', reason: 'deposit_reversal_missing' });
    // 기한이 이미 지났으면 다시 입금할 수 없다 — 재입금을 안내하지 않는다.
    mockAccount({ ...account, dueAt: '2020-01-01T00:00:00.000Z' });
    expect(await sendDepositReversalEmail(ORDER_ID)).toEqual({ status: 'skipped', reason: 'deposit_reversal_due_passed' });
    mocks.order = { ...mocks.order, status: 'canceled' };
    expect(await sendDepositReversalEmail(ORDER_ID)).toEqual({ status: 'skipped', reason: 'order_status_mismatch:canceled' });
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('자동 취소 안내는 반납으로 닫혀 취소된 주문에만 주문당 한 통이다', async () => {
    mocks.order = { ...mocks.order, status: 'canceled' };
    mockAccount({ ...account, state: 'closed', reversal: { sequence: 1, resolution: 'released' } });

    const result = await sendDepositReversalCanceledEmail(ORDER_ID);

    expect(result.status).toBe('sent');
    expect(rpcCalls('claim_email_delivery')[0][1]).toMatchObject({ target_dedupe_key: `order_deposit_reversal:${ORDER_ID}:canceled` });
    const { text } = mocks.send.mock.calls[0][0] as { text: string };
    expect(text).toContain('따로 환불할 금액은 없어요');

    mocks.send.mockClear();
    mocks.order = { ...mocks.order, status: 'paid' };
    expect(await sendDepositReversalCanceledEmail(ORDER_ID)).toEqual({ status: 'skipped', reason: 'order_status_mismatch:paid' });
    mocks.order = { ...mocks.order, status: 'canceled' };
    mockAccount({ ...account, state: 'closed', reversal: { sequence: 1, resolution: 'operator_released' } });
    expect(await sendDepositReversalCanceledEmail(ORDER_ID)).toEqual({ status: 'skipped', reason: 'deposit_reversal_not_released' });
    expect(mocks.send).not.toHaveBeenCalled();
  });
});


describe('가상계좌 환불 계좌 요청 메일(ADR-0049 결정 5 보강, 2026-11-25)', () => {
  const CLAIM_ID = 'c1a2b3c4-d5e6-4f70-8a9b-0c1d2e3f4a5b';
  const USER_ID = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
  const notice = { claimId: CLAIM_ID, orderId: ORDER_ID, orderNumber: '2026112500000001', userId: USER_ID, claimType: 'cancel', code: 'required' };

  function mockNotice(value: unknown, error: unknown = null) {
    mocks.rpc.mockImplementation(async (name: string) => {
      if (name === 'claim_email_delivery') return { data: true, error: null };
      if (name === 'service_virtual_account_refund_account_notice') return { data: value, error };
      return { data: null, error: null };
    });
  }

  it('DB가 지금도 계좌가 필요하다고 판정하면 클레임·사유마다 한 통 보낸다 — 계좌 원문은 싣지 않는다', async () => {
    mockNotice(notice);
    const result = await sendVirtualAccountRefundAccountEmail(CLAIM_ID);
    expect(result.status).toBe('sent');
    expect(rpcCalls('service_virtual_account_refund_account_notice')[0][1]).toEqual({ p_request_id: CLAIM_ID });
    expect(rpcCalls('claim_email_delivery')[0][1]).toMatchObject({
      target_dedupe_key: `order_refund_account:${CLAIM_ID}:required`,
      target_template: 'order_refund_account',
      target_recipient: 'buyer@example.com',
    });
    const { subject, text } = mocks.send.mock.calls[0][0] as { subject: string; text: string };
    expect(subject).toContain('환불받을 계좌를 입력해 주세요');
    expect(text).toContain('주문 취소 환불을 보낼 계좌가 없어');
    expect(text).toContain(`/orders/${ORDER_ID}`);
  });

  it('결제사가 계좌를 받지 않은 반품은 다시 확인을 요청한다(다른 dedupe)', async () => {
    mockNotice({ ...notice, claimType: 'return', code: 'invalid' });
    expect((await sendVirtualAccountRefundAccountEmail(CLAIM_ID)).status).toBe('sent');
    expect(rpcCalls('claim_email_delivery')[0][1]).toMatchObject({ target_dedupe_key: `order_refund_account:${CLAIM_ID}:invalid` });
    const { subject, text } = mocks.send.mock.calls[0][0] as { subject: string; text: string };
    expect(subject).toContain('환불 계좌를 다시 확인해 주세요');
    expect(text).toContain('반품 환불을 입력하신 계좌로 보내지 못했어요');
  });

  it('그 사이 계좌가 입력돼 환불이 다시 진행됐거나(대상 아님) 다른 클레임이면 보내지 않는다', async () => {
    mockNotice(null);
    expect(await sendVirtualAccountRefundAccountEmail(CLAIM_ID)).toEqual({ status: 'skipped', reason: 'refund_account_not_needed' });
    mockNotice({ ...notice, claimId: 'd1a2b3c4-d5e6-4f70-8a9b-0c1d2e3f4a5b' });
    expect(await sendVirtualAccountRefundAccountEmail(CLAIM_ID)).toEqual({ status: 'skipped', reason: 'refund_account_not_needed' });
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('판정 조회가 실패해도 던지지 않고 로그를 남긴다', async () => {
    mockNotice(null, { message: 'boom' });
    const result = await sendVirtualAccountRefundAccountEmail(CLAIM_ID);
    expect(result.status).toBe('failed');
    expect(loggedLines().some((line) => line.includes('virtual account refund account failed'))).toBe(true);
  });

  it('판정 응답 모양이 어긋나면 대상이 아닌 것으로 읽는다', () => {
    expect(parseRefundAccountNotice(notice)).toMatchObject({ claimId: CLAIM_ID, code: 'required', claimType: 'cancel' });
    expect(parseRefundAccountNotice({ ...notice, code: 'other' })).toBeNull();
    expect(parseRefundAccountNotice({ ...notice, claimType: 'exchange' })).toBeNull();
    expect(parseRefundAccountNotice({ ...notice, userId: 'not-a-uuid' })).toBeNull();
    expect(parseRefundAccountNotice([])).toBeNull();
  });
});
