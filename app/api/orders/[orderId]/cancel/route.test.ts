import { beforeEach, describe, expect, it, vi } from 'vitest';
import { maxDuration, POST } from './route';

const ORDER_UUID = 'b2f8a1c4-3d5e-4f6a-8b7c-9d0e1f2a3b4c';
const USER_ID = 'user-1';

const mocks = vi.hoisted(() => ({
  giftOrder: vi.fn(),
  supabaseConfigured: true,
  serviceConfigured: true,
  user: { id: 'user-1' } as { id: string } | null,
  order: {
    id: 'b2f8a1c4-3d5e-4f6a-8b7c-9d0e1f2a3b4c',
    user_id: 'user-1',
    status: 'paid',
  } as Record<string, unknown> | null,
  orderError: null as { message: string } | null,
  orderEq: vi.fn(),
  rpc: vi.fn(),
  scheduleApprovedOrderCancellation: vi.fn(),
}));

vi.mock('@/lib/orders/cancellation-auto.server', () => ({
  scheduleApprovedOrderCancellation: mocks.scheduleApprovedOrderCancellation,
}));

vi.mock('@/lib/gifts-order.server', () => ({ loadGiftCheckoutOrder: mocks.giftOrder }));
vi.mock('@/lib/supabase/config', () => ({
  getSupabaseConfig: () => ({ isConfigured: mocks.supabaseConfigured }),
}));
vi.mock('@/lib/supabase/service', () => ({
  getServiceRoleConfig: () => ({ isConfigured: mocks.serviceConfigured }),
  createServiceClient: () => ({ rpc: mocks.rpc }),
}));
vi.mock('@/lib/supabase/server', () => ({
  createClient: () => {
    const query = {
      select: vi.fn(() => query),
      eq: mocks.orderEq,
      maybeSingle: vi.fn(async () => ({ data: mocks.order, error: mocks.orderError })),
    };
    mocks.orderEq.mockReturnValue(query);
    return {
      auth: { getUser: async () => ({ data: { user: mocks.user } }) },
      from: (table: string) => {
        if (table !== 'orders') throw new Error(`Unexpected user table ${table}`);
        return query;
      },
    };
  },
}));

function request(origin = 'https://icons.local', body?: unknown) {
  return new Request(`https://icons.local/api/orders/${ORDER_UUID}/cancel`, {
    method: 'POST',
    headers: { host: 'icons.local', Origin: origin, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function context(orderId = ORDER_UUID) {
  return { params: Promise.resolve({ orderId }) };
}

describe('POST /api/orders/[orderId]/cancel', () => {
  beforeEach(() => {
    mocks.giftOrder.mockReset().mockResolvedValue({ kind: 'ordinary' });
    mocks.supabaseConfigured = true;
    mocks.serviceConfigured = true;
    mocks.user = { id: USER_ID };
    mocks.order = { id: ORDER_UUID, user_id: USER_ID, status: 'paid' };
    mocks.orderError = null;
    mocks.orderEq.mockReset();
    mocks.rpc.mockReset();
    mocks.rpc.mockResolvedValue({ data: 'requested', error: null });
    mocks.scheduleApprovedOrderCancellation.mockReset();
  });

  it('maxDuration은 응답 뒤 결제사 취소 대기·발행 예산(90초)을 선언한다', () => {
    expect(maxDuration).toBe(90);
  });

  // request_order_cancellation은 자동 승인을 requested로 접어 돌려준다. 접수 뒤
  // 결제사 전액 취소를 이어서 실행하는 경로가 예약되지 않으면 고객은 "결제 취소
  // 처리를 시작합니다"만 받고 카드 승인이 그대로 남는다(2026-10-12 점검 REF-2).
  it('접수(requested)되면 응답 뒤 결제사 취소 경로를 예약한다', async () => {
    const response = await POST(request(), context());

    expect(response.status).toBe(202);
    expect(mocks.scheduleApprovedOrderCancellation).toHaveBeenCalledTimes(1);
    expect(mocks.scheduleApprovedOrderCancellation).toHaveBeenCalledWith(ORDER_UUID);
  });

  it.each(['already_requested', 'completed', 'already_canceled', 'not_cancelable', 'deadline_expired'])(
    '%s 결과는 결제사 취소 경로를 다시 예약하지 않는다',
    async (result) => {
      mocks.rpc.mockResolvedValue({ data: result, error: null });

      await POST(request(), context());

      expect(mocks.scheduleApprovedOrderCancellation).not.toHaveBeenCalled();
    },
  );

  it('RouteContext params를 await하고 canonical UUID와 본인 user_id로 조회한다', async () => {
    const response = await POST(request(), context(ORDER_UUID.toUpperCase()));

    expect(response.status).toBe(202);
    expect(mocks.orderEq).toHaveBeenCalledWith('id', ORDER_UUID);
    expect(mocks.orderEq).toHaveBeenCalledWith('user_id', USER_ID);
  });

  it('same-origin이 아닌 요청은 인증과 쓰기 전에 차단한다', async () => {
    const response = await POST(request('https://attacker.example'), context());

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({ error: { code: 'forbidden' } });
    expect(mocks.orderEq).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('Next의 내부 localhost URL은 브라우저 Host로 검증하고 누락·위조 Host는 DB 전에 거절한다', async () => {
    const local = new Request(`http://localhost:4334/api/orders/${ORDER_UUID}/cancel`, {
      method: 'POST', headers: { host: '127.0.0.1:4334', origin: 'http://127.0.0.1:4334' },
    });
    expect((await POST(local, context())).status).toBe(202);
    mocks.rpc.mockClear(); mocks.orderEq.mockClear();
    for (const host of [null, 'evil.test', '127.0.0.1:4335']) {
      const unsafe = new Request(local); unsafe.headers.set('x-forwarded-host', '127.0.0.1:4334');
      if (host === null) unsafe.headers.delete('host'); else unsafe.headers.set('host', host);
      expect((await POST(unsafe, context())).status).toBe(403);
    }
    expect(mocks.rpc).not.toHaveBeenCalled(); expect(mocks.orderEq).not.toHaveBeenCalled();
  });

  it('잘못된 UUID는 DB를 조회하지 않고 404로 숨긴다', async () => {
    const response = await POST(request(), context('not-a-uuid'));

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({ error: { code: 'not_found' } });
    expect(mocks.orderEq).not.toHaveBeenCalled();
  });

  it('Supabase 또는 service role 환경이 없으면 fail closed한다', async () => {
    mocks.serviceConfigured = false;

    const response = await POST(request(), context());

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({ error: { code: 'not_configured' } });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('비로그인 요청은 401이고 요청 RPC를 호출하지 않는다', async () => {
    mocks.user = null;

    const response = await POST(request(), context());

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: { code: 'auth_required' } });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('RLS와 user_id 조회에서 보이지 않는 주문은 404로 숨긴다', async () => {
    mocks.order = null;

    const response = await POST(request(), context());

    expect(response.status).toBe(404);
    expect(mocks.orderEq).toHaveBeenCalledWith('user_id', USER_ID);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('주문 조회 실패 원문을 숨기고 fail closed한다', async () => {
    mocks.orderError = { message: 'private database failure' };

    const response = await POST(request(), context());
    const body = await response.json();

    expect(response.status).toBe(502);
    expect(body).toEqual({ error: { code: 'cancel_failed' } });
    expect(JSON.stringify(body)).not.toContain('private');
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('유료 주문은 provider 식별자 없이 취소 요청만 생성한다', async () => {
    const response = await POST(request(), context());

    expect(response.status).toBe(202);
    await expect(response.json()).resolves.toEqual({ status: 'requested' });
    expect(mocks.rpc).toHaveBeenCalledWith('request_order_cancellation', {
      p_order_id: ORDER_UUID,
      p_reason: '사용자 주문 취소',
      p_reason_type: 'change_of_mind',
      p_user_id: USER_ID,
    });
    expect(JSON.stringify(mocks.rpc.mock.calls)).not.toContain('paymentKey');
  });

  /* R7(10/27 회의): 하자·오배송은 받은 뒤의 일이라 취소가 아니라 반품·교환으로 받는다. 고객 화면은
     원래 단순 변심만 보냈고, 열려 있던 API 입력을 닫는다. */
  it('재고 잠금 경합으로 되돌려진 취소 요청은 짧게 다시 불러 접수한다', async () => {
    vi.useFakeTimers();
    try {
      mocks.rpc
        .mockResolvedValueOnce({ data: null, error: { code: 'PT409', message: 'goods_group_retry' } })
        .mockResolvedValueOnce({ data: 'requested', error: null });
      const pending = POST(request(), context());
      await vi.runAllTimersAsync();
      const response = await pending;

      expect(response.status).toBe(202);
      expect(mocks.rpc).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('잠금 경합이 아닌 확정 거절은 다시 부르지 않는다', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: 'PT409', message: 'checkout_payment_in_progress' } });
    const response = await POST(request(), context());

    expect(response.status).toBe(502);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });

  it('취소에는 하자·오배송 사유를 받지 않고 RPC 전에 400으로 막는다', async () => {
    const response = await POST(
      request('https://icons.local', { reasonType: 'defect' }),
      context(),
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: { code: 'invalid_reason_type' } });
    expect(mocks.orderEq).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('단순 변심 사유를 RPC에 그대로 전달한다', async () => {
    const response = await POST(
      request('https://icons.local', { reasonType: 'change_of_mind' }),
      context(),
    );

    expect(response.status).toBe(202);
    expect(mocks.rpc).toHaveBeenCalledWith('request_order_cancellation', {
      p_order_id: ORDER_UUID,
      p_reason: '사용자 주문 취소',
      p_reason_type: 'change_of_mind',
      p_user_id: USER_ID,
    });
  });

  it('사유를 명시하지 않으면 기한이 가장 짧은 단순 변심으로 처리한다', async () => {
    const response = await POST(request(), context());

    expect(response.status).toBe(202);
    expect(mocks.rpc).toHaveBeenCalledWith(
      'request_order_cancellation',
      expect.objectContaining({ p_reason_type: 'change_of_mind' }),
    );
  });

  it('허용되지 않은 사유는 RPC를 호출하지 않고 400으로 막는다', async () => {
    const response = await POST(
      request('https://icons.local', { reasonType: 'free_refund' }),
      context(),
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: { code: 'invalid_reason_type' } });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  // 허용 목록을 own key로 대조하지 않으면 Object.prototype의 키가 사유로 승격되고,
  // RPC 인자가 문자열 대신 함수가 되어 400이어야 할 요청이 502로 새어 나간다.
  it.each(['toString', 'constructor', 'valueOf'])(
    '프로토타입 키 %s는 사유로 통과하지 못한다',
    async (reasonType) => {
      const response = await POST(
        request('https://icons.local', { reasonType }),
        context(),
      );

      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toEqual({ error: { code: 'invalid_reason_type' } });
      expect(mocks.rpc).not.toHaveBeenCalled();
    },
  );

  it('본문 없는 레거시 요청은 유지하지만 잘못된 JSON은 전액 취소로 해석하지 않는다', async () => {
    const invalid = new Request(`https://icons.local/api/orders/${ORDER_UUID}/cancel`, {
      method: 'POST', headers: { host: 'icons.local', Origin: 'https://icons.local', 'content-type': 'application/json' }, body: '{"amount":100',
    });
    expect((await POST(invalid, context())).status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect((await POST(request(), context())).status).toBe(202);
  });

  it.each(['items', 'orderItemId', 'quantity', 'refundAmount', 'amount', 'partial'])(
    '부분 처리 입력 %s를 무시한 전액 취소가 발생하지 않도록 거부한다',
    async (key) => {
      const response = await POST(request('https://icons.local', { reasonType: 'defect', [key]: 1 }), context());
      expect(response.status).toBe(400);
      expect(mocks.orderEq).not.toHaveBeenCalled();
      expect(mocks.rpc).not.toHaveBeenCalled();
    },
  );

  it('기한이 지난 요청을 409로 구분해 응답한다', async () => {
    mocks.rpc.mockResolvedValue({ data: 'deadline_expired', error: null });

    const response = await POST(request(), context());

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({ error: { code: 'deadline_expired' } });
  });

  it('결제 없는 pending 주문의 자동 완료를 canceled로 응답한다', async () => {
    mocks.order = { id: ORDER_UUID, user_id: USER_ID, status: 'pending' };
    mocks.rpc.mockResolvedValue({ data: 'completed', error: null });

    const response = await POST(request(), context());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ status: 'canceled' });
  });

  it.each([
    ['already_requested', 200, 'requested'],
    ['already_canceled', 200, 'already_canceled'],
  ])('멱등 결과 %s를 안전한 상태로 응답한다', async (rpcResult, status, responseStatus) => {
    mocks.rpc.mockResolvedValue({ data: rpcResult, error: null });

    const response = await POST(request(), context());

    expect(response.status).toBe(status);
    await expect(response.json()).resolves.toEqual({ status: responseStatus });
  });

  it.each([
    ['not_found', 404, 'not_found'],
    ['not_cancelable', 409, 'not_cancelable'],
  ])('RPC 결과 %s를 노출 없는 HTTP 오류로 매핑한다', async (rpcResult, status, code) => {
    mocks.rpc.mockResolvedValue({ data: rpcResult, error: null });

    const response = await POST(request(), context());

    expect(response.status).toBe(status);
    await expect(response.json()).resolves.toEqual({ error: { code } });
  });

  it('RPC 오류와 예상하지 못한 결과는 내부 원문 없이 일반화한다', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'private rpc failure' } });
    const failed = await POST(request(), context());
    const failedBody = await failed.json();

    expect(failed.status).toBe(502);
    expect(failedBody).toEqual({ error: { code: 'cancel_failed' } });
    expect(JSON.stringify(failedBody)).not.toContain('private');

    mocks.rpc.mockResolvedValue({ data: 'provider_private_state', error: null });
    const unexpected = await POST(request(), context());
    const unexpectedBody = await unexpected.json();

    expect(unexpected.status).toBe(502);
    expect(unexpectedBody).toEqual({ error: { code: 'cancel_failed' } });
    expect(JSON.stringify(unexpectedBody)).not.toContain('provider_private_state');
  });
});

describe('gift payer cancellation boundary', () => {
  beforeEach(() => { mocks.user = { id: USER_ID }; mocks.supabaseConfigured = true; mocks.serviceConfigured = true; mocks.orderEq.mockClear(); mocks.rpc.mockReset().mockResolvedValue({ data: 'requested', error: null }); });
  it('accepts the verified payer projection without exposing or querying raw delivery data', async () => { mocks.giftOrder.mockResolvedValue({ kind: 'gift', order: { id: ORDER_UUID } }); expect((await POST(request(), context())).status).toBe(202); expect(mocks.orderEq).not.toHaveBeenCalled(); expect(mocks.rpc).toHaveBeenCalledWith('request_order_cancellation', expect.objectContaining({ p_user_id: USER_ID })); });
  it('hides unavailable gifts and never falls back after a projection failure', async () => { mocks.giftOrder.mockResolvedValue({ kind: 'unavailable' }); expect((await POST(request(), context())).status).toBe(404); mocks.giftOrder.mockRejectedValue(new Error('private')); expect((await POST(request(), context())).status).toBe(502); expect(mocks.orderEq).not.toHaveBeenCalled(); expect(mocks.rpc).not.toHaveBeenCalled(); });
});
