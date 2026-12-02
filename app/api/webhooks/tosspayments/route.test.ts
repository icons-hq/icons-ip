import { describe, expect, it, vi } from 'vitest';
import { GoodsPaymentReconciliationInProgressError } from '@/lib/payments/goods-checkout';
import { TicketPaymentReconciliationInProgressError } from '@/lib/payments/ticket-checkout';
import { createTossWebhookHandler, maxDuration } from './route';

// 라우트 모듈의 POST 조립이 실제 예약 함수를 끌어오지 않게 한다 — 핸들러 테스트는 주입한 mock만 본다.
vi.mock('@/lib/orders/cancellation-auto.server', () => ({
  scheduleApprovedOrderCancellation: vi.fn(),
}));

const PROVIDER_ORDER_ID = 'O30000000000040008000000000000390';
const TICKET_PROVIDER_ORDER_ID = 'T30000000000040008000000000000390';
const ATTEMPT_ID = '30000000-0000-4000-8000-000000000390';
const ORDER_ID = '40000000-0000-4000-8000-000000000390';
const RESERVATION_ID = '50000000-0000-4000-8000-000000000390';
const TRANSMISSION_ID = 'whtrans_a01j70335nkqqeg0zwzz2r4py9z';
const PAYMENT_KEY = 'webhook-payment-key-should-not-leak';

function webhookRequest(
  body: unknown,
  headers: HeadersInit = {},
  rawBody?: string,
) {
  return new Request('https://icons.example/api/webhooks/tosspayments', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: rawBody ?? JSON.stringify(body),
  });
}

function statusChangedBody(overrides: Record<string, unknown> = {}) {
  return {
    eventType: 'PAYMENT_STATUS_CHANGED',
    createdAt: '2026-09-01T00:00:00.000000',
    data: {
      paymentKey: PAYMENT_KEY,
      orderId: PROVIDER_ORDER_ID,
      status: 'DONE',
      ...overrides,
    },
  };
}

function depositCallbackBody(status: string) {
  // 가상계좌 입금 통보(DEPOSIT_CALLBACK) — eventType·paymentKey 없이 온다(웹훅 이벤트 문서 132).
  return {
    createdAt: '2026-12-02T12:11:46.000000',
    secret: 'ps_deposit_callback_secret_not_used',
    status,
    transactionKey: '9FF15E1A29D0E77C218F57262BFA4986',
    orderId: PROVIDER_ORDER_ID,
  };
}

/** 시험 시계 — sleep이 시간을 실제로 기다리지 않고 앞으로 감는다. */
function fakeClock() {
  let elapsed = 0;
  return {
    now: () => elapsed,
    sleep: vi.fn(async (ms: number) => {
      elapsed += ms;
    }),
    elapsed: () => elapsed,
  };
}

/** 부를 때마다 다음 상태의 시도를 돌려주고, 끝나면 마지막 상태를 계속 돌려준다. */
function attemptStates(...states: string[]) {
  let index = 0;
  return vi.fn(async () => {
    const state = states[Math.min(index, states.length - 1)]!;
    index += 1;
    return { id: ATTEMPT_ID, purpose: 'order' as const, refId: ORDER_ID, state };
  });
}

function handler(overrides: Partial<Parameters<typeof createTossWebhookHandler>[0]> = {}) {
  const clock = fakeClock();
  const deps = {
    available: () => true,
    loadAttempt: vi.fn(async () => ({
      id: ATTEMPT_ID,
      purpose: 'order' as const,
      refId: ORDER_ID,
      state: 'unknown',
    })),
    reconcileGoods: vi.fn(async () => ({ outcome: 'approved' as const })),
    reconcileTicket: vi.fn(async () => ({ outcome: 'approved' as const })),
    scheduleOrderCancellation: vi.fn(),
    checkProviderCancellation: vi.fn(async () => 'consistent' as const),
    createCaseRefFallback: () => '11111111-2222-4333-8444-555555555555',
    now: clock.now,
    sleep: clock.sleep,
    ...overrides,
  };
  return { deps, clock, post: createTossWebhookHandler(deps) };
}

describe('POST /api/webhooks/tosspayments', () => {
  it('본문을 신뢰하지 않는다 — orderId로 attempt를 찾아 재정합 seam에 태울 뿐이다', async () => {
    const { deps, post } = handler();

    const result = await post(webhookRequest(
      // 본문의 status가 무엇이든 반영 근거가 아니다.
      statusChangedBody({ status: 'CANCELED', totalAmount: 999_999 }),
      { 'tosspayments-webhook-transmission-id': TRANSMISSION_ID },
    ));

    expect(result.status).toBe(200);
    expect(deps.loadAttempt).toHaveBeenCalledWith(PROVIDER_ORDER_ID);
    // paymentKey는 판정이 아니라 조회 힌트로만 seam에 넘어간다 — 게이트웨이가 조회
    // 응답이 attempt와 일치할 때만 쓴다.
    expect(deps.reconcileGoods).toHaveBeenCalledWith({
      attemptId: ATTEMPT_ID,
      caseRef: TRANSMISSION_ID,
      providerPaymentKeyHint: PAYMENT_KEY,
    });
    expect(deps.reconcileTicket).not.toHaveBeenCalled();
    expect(await result.text()).not.toContain(PAYMENT_KEY);
  });

  it('티켓 attempt는 티켓 재정합 seam으로 보낸다', async () => {
    const { deps, post } = handler({
      loadAttempt: vi.fn(async () => ({
        id: ATTEMPT_ID,
        purpose: 'ticket' as const,
        refId: RESERVATION_ID,
        state: 'confirming',
      })),
    });

    const result = await post(webhookRequest(
      statusChangedBody({ orderId: TICKET_PROVIDER_ORDER_ID }),
      { 'tosspayments-webhook-transmission-id': TRANSMISSION_ID },
    ));

    expect(result.status).toBe(200);
    expect(deps.reconcileTicket).toHaveBeenCalledWith({
      attemptId: ATTEMPT_ID,
      caseRef: TRANSMISSION_ID,
      providerPaymentKeyHint: PAYMENT_KEY,
    });
    expect(deps.reconcileGoods).not.toHaveBeenCalled();
  });

  it('종결된 attempt에 대한 웹훅(중복 수신·상태 역전 신호)은 no-op 200이다', async () => {
    for (const state of ['approved', 'declined', 'canceled']) {
      const { deps, post } = handler({
        loadAttempt: vi.fn(async () => ({
          id: ATTEMPT_ID,
          purpose: 'order' as const,
          refId: ORDER_ID,
          state,
        })),
      });
      const result = await post(webhookRequest(statusChangedBody()));
      expect(result.status).toBe(200);
      expect(deps.reconcileGoods).not.toHaveBeenCalled();
    }
  });

  describe('승인된 상품 결제의 결제사 직접 취소 감지', () => {
    const approvedOrder = () => vi.fn(async () => ({ id: ATTEMPT_ID, purpose: 'order' as const, refId: ORDER_ID, state: 'approved' }));

    it('정상 승인 알림(DONE)은 조회하지 않고 200이다', async () => {
      const { deps, post } = handler({ loadAttempt: approvedOrder() });
      const result = await post(webhookRequest(statusChangedBody()));
      expect(result.status).toBe(200);
      expect(deps.checkProviderCancellation).not.toHaveBeenCalled();
      expect(deps.reconcileGoods).not.toHaveBeenCalled();
    });

    it.each(['CANCELED', 'PARTIAL_CANCELED', undefined])('본문 status %s는 원장 결제 키 조회로 확인한다 — 재정합은 태우지 않는다', async (status) => {
      const { deps, post } = handler({ loadAttempt: approvedOrder(), checkProviderCancellation: vi.fn(async () => 'held' as const) });
      const result = await post(webhookRequest(statusChangedBody({ status }), { 'tosspayments-webhook-transmission-id': TRANSMISSION_ID }));
      expect(result.status).toBe(200);
      // 본문의 paymentKey·금액은 넘기지 않는다 — 조회는 원장 결제 키로 한다.
      expect(deps.checkProviderCancellation).toHaveBeenCalledWith({ attemptId: ATTEMPT_ID, caseRef: TRANSMISSION_ID });
      expect(deps.reconcileGoods).not.toHaveBeenCalled();
      expect(deps.scheduleOrderCancellation).not.toHaveBeenCalled();
      expect(await result.text()).not.toContain(PAYMENT_KEY);
    });

    it.each(['already_recorded', 'consistent', 'not_applicable', 'mismatch'] as const)('판정 %s는 재전송해도 같아 200으로 닫는다', async (verdict) => {
      const { post } = handler({ loadAttempt: approvedOrder(), checkProviderCancellation: vi.fn(async () => verdict) });
      expect((await post(webhookRequest(statusChangedBody({ status: 'CANCELED' })))).status).toBe(200);
    });

    it('같은 결제를 막 조회했으면(cooldown) 조회 없이 503으로 남겨 진짜 웹훅의 재전송을 받는다', async () => {
      const { post } = handler({ loadAttempt: approvedOrder(), checkProviderCancellation: vi.fn(async () => 'cooldown' as const) });
      const result = await post(webhookRequest(statusChangedBody({ status: 'CANCELED' })));
      expect(result.status).toBe(503);
      expect(await result.json()).toEqual({ error: 'provider_cancellation_cooldown' });
    });

    it('우리 취소가 진행 중(in_flight)이면 503으로 미뤄 재전송이 다시 보게 한다', async () => {
      const { post } = handler({ loadAttempt: approvedOrder(), checkProviderCancellation: vi.fn(async () => 'in_flight' as const) });
      const result = await post(webhookRequest(statusChangedBody({ status: 'CANCELED' })));
      expect(result.status).toBe(503);
      expect(await result.json()).toEqual({ error: 'cancellation_in_progress' });
    });

    it('조회·기록 실패는 500으로 남겨 재전송을 받는다', async () => {
      const { post } = handler({
        loadAttempt: approvedOrder(),
        checkProviderCancellation: vi.fn(async () => { throw new Error('provider_unavailable'); }),
      });
      const result = await post(webhookRequest(statusChangedBody({ status: 'CANCELED' })));
      expect(result.status).toBe(500);
      expect(await result.json()).toEqual({ error: 'provider_cancellation_check_failed' });
    });

    it('티켓·거절·취소 종결 시도는 감지 대상이 아니다', async () => {
      for (const attempt of [
        { id: ATTEMPT_ID, purpose: 'ticket' as const, refId: RESERVATION_ID, state: 'approved' },
        { id: ATTEMPT_ID, purpose: 'order' as const, refId: ORDER_ID, state: 'declined' },
        { id: ATTEMPT_ID, purpose: 'order' as const, refId: ORDER_ID, state: 'canceled' },
      ]) {
        const { deps, post } = handler({ loadAttempt: vi.fn(async () => attempt) });
        expect((await post(webhookRequest(statusChangedBody({ status: 'CANCELED' })))).status).toBe(200);
        expect(deps.checkProviderCancellation).not.toHaveBeenCalled();
      }
    });
  });

  describe('결제 없이 닫힌 상품 시도의 결제 마무리(20261202155000)', () => {
    const closedOrder = (state: 'declined' | 'canceled') => vi.fn(async () => ({ id: ATTEMPT_ID, purpose: 'order' as const, refId: ORDER_ID, state }));
    const closedDeps = () => ({
      note: vi.fn(async () => 'detected'),
      resolveAfterResponse: vi.fn(),
    });

    it.each(['declined', 'canceled'] as const)('%s 시도에 DONE이 오면 관측을 남기고 응답 뒤 마무리(조회·자동 전액 취소)를 예약한다 — 재정합은 태우지 않는다', async (state) => {
      const closedAttemptPayments = closedDeps();
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { deps, post } = handler({ loadAttempt: closedOrder(state), closedAttemptPayments });
      const result = await post(webhookRequest(statusChangedBody()));
      expect(result.status).toBe(200);
      expect(closedAttemptPayments.note).toHaveBeenCalledWith({ attemptId: ATTEMPT_ID, paymentKey: PAYMENT_KEY, detectedVia: 'webhook' });
      expect(closedAttemptPayments.resolveAfterResponse).toHaveBeenCalledWith(ATTEMPT_ID);
      expect(deps.reconcileGoods).not.toHaveBeenCalled();
      expect(deps.checkProviderCancellation).not.toHaveBeenCalled();
      expect(await result.text()).not.toContain(PAYMENT_KEY);
      warn.mockRestore();
    });

    it.each(['EXPIRED', 'ABORTED', 'CANCELED'])('본문 status %s는 관측을 새로 남기지 않고, 남은 관측이 있을 때만 마무리하도록 예약한다', async (status) => {
      const closedAttemptPayments = closedDeps();
      const { post } = handler({ loadAttempt: closedOrder('canceled'), closedAttemptPayments });
      const result = await post(webhookRequest(statusChangedBody({ status })));
      expect(result.status).toBe(200);
      expect(closedAttemptPayments.note).not.toHaveBeenCalled();
      expect(closedAttemptPayments.resolveAfterResponse).toHaveBeenCalledWith(ATTEMPT_ID);
    });

    it('DONE 관측 기록이 실패하면 500으로 남겨 재전송을 받는다(마무리 예약 없음)', async () => {
      const closedAttemptPayments = { note: vi.fn(async () => { throw new Error('db'); }), resolveAfterResponse: vi.fn() };
      const { post } = handler({ loadAttempt: closedOrder('declined'), closedAttemptPayments });
      const result = await post(webhookRequest(statusChangedBody()));
      expect(result.status).toBe(500);
      expect(await result.json()).toEqual({ error: 'closed_attempt_payment_note_failed' });
      expect(closedAttemptPayments.resolveAfterResponse).not.toHaveBeenCalled();
    });

    it('마무리 예약이 실패해도 200이다 — 관측이 남아 10분 주기 재확인이 처리한다', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const closedAttemptPayments = { note: vi.fn(async () => 'detected'), resolveAfterResponse: vi.fn(() => { throw new Error('after'); }) };
      const { post } = handler({ loadAttempt: closedOrder('canceled'), closedAttemptPayments });
      expect((await post(webhookRequest(statusChangedBody()))).status).toBe(200);
      error.mockRestore();
      warn.mockRestore();
    });

    it('승인·티켓 시도는 이 경로를 타지 않는다', async () => {
      for (const attempt of [
        { id: ATTEMPT_ID, purpose: 'order' as const, refId: ORDER_ID, state: 'approved' },
        { id: ATTEMPT_ID, purpose: 'ticket' as const, refId: RESERVATION_ID, state: 'canceled' },
      ]) {
        const closedAttemptPayments = closedDeps();
        const { post } = handler({ loadAttempt: vi.fn(async () => attempt), closedAttemptPayments });
        expect((await post(webhookRequest(statusChangedBody()))).status).toBe(200);
        expect(closedAttemptPayments.note).not.toHaveBeenCalled();
        expect(closedAttemptPayments.resolveAfterResponse).not.toHaveBeenCalled();
      }
    });
  });

  it('prepared attempt는 TTL 스윕 소관이라 재정합을 태우지 않는다', async () => {
    const { deps, post } = handler({
      loadAttempt: vi.fn(async () => ({
        id: ATTEMPT_ID,
        purpose: 'order' as const,
        refId: ORDER_ID,
        state: 'prepared',
      })),
    });

    const result = await post(webhookRequest(statusChangedBody()));

    expect(result.status).toBe(200);
    expect(deps.reconcileGoods).not.toHaveBeenCalled();
  });

  it('미지 paymentKey/orderId는 200 ack로 닫는다 — 재전송해도 처리할 것이 없다', async () => {
    const { deps, post } = handler({ loadAttempt: vi.fn(async () => null) });

    const result = await post(webhookRequest(statusChangedBody()));

    expect(result.status).toBe(200);
    expect(deps.reconcileGoods).not.toHaveBeenCalled();
    expect(deps.reconcileTicket).not.toHaveBeenCalled();
  });

  it('attempt 조회 실패는 미지 orderId와 다르다 — 500으로 재전송을 유지한다', async () => {
    const { deps, post } = handler({
      loadAttempt: vi.fn(async () => {
        throw new Error(`db unavailable ${PAYMENT_KEY}`);
      }),
    });

    const result = await post(webhookRequest(statusChangedBody()));

    expect(result.status).toBe(500);
    expect(await result.text()).not.toContain(PAYMENT_KEY);
    expect(deps.reconcileGoods).not.toHaveBeenCalled();
    expect(deps.reconcileTicket).not.toHaveBeenCalled();
  });

  it('형식이 유효해도 우리 주문번호 체계 밖의 orderId는 200 ack다', async () => {
    const { deps, post } = handler();

    const result = await post(webhookRequest(statusChangedBody({ orderId: 'a4CWyWY5m89PNh7xJwhk1' })));

    expect(result.status).toBe(200);
    expect(deps.loadAttempt).not.toHaveBeenCalled();
  });

  it.each([
    ['METHOD_UPDATED', { eventType: 'METHOD_UPDATED', createdAt: '2026-09-01T00:00:00.000000', data: {} }],
    // 부가 API 이벤트는 소문자·점 이름이다 — 형식이 맞으면 400이 아니라 처리하지 않는 이벤트로 200이다.
    ['escrow.changed', { eventType: 'escrow.changed', eventId: 'whevt_1', entityType: 'escrow', entityBody: { id: 'escrow_1' } }],
  ])('비지원 이벤트 타입(%s)은 조회 없이 200 ack다', async (_name, body) => {
    const { deps, post } = handler();

    const result = await post(webhookRequest(body));

    expect(result.status).toBe(200);
    expect(deps.loadAttempt).not.toHaveBeenCalled();
  });

  describe('가상계좌(ADR-0049)', () => {
    it('입금 통보(DEPOSIT_CALLBACK)는 eventType·paymentKey 없는 본문이어도 저장된 결제 키를 힌트로 입금 대기 시도를 재정합한다', async () => {
      const loadPaymentKeyHint = vi.fn(async () => 'stored-va-payment-key');
      const { deps, post } = handler({
        loadAttempt: vi.fn(async () => ({ id: ATTEMPT_ID, purpose: 'order' as const, refId: ORDER_ID, state: 'awaiting_deposit' })),
        loadPaymentKeyHint,
      });

      const result = await post(webhookRequest(
        {
          createdAt: '2026-11-23T10:00:00.000000',
          secret: 'virtual-account-secret-not-trusted',
          status: 'DONE',
          transactionKey: 'TX1',
          orderId: PROVIDER_ORDER_ID,
        },
        { 'tosspayments-webhook-transmission-id': TRANSMISSION_ID },
      ));

      expect(result.status).toBe(200);
      expect(deps.loadAttempt).toHaveBeenCalledWith(PROVIDER_ORDER_ID);
      expect(loadPaymentKeyHint).toHaveBeenCalledWith(ATTEMPT_ID);
      expect(deps.reconcileGoods).toHaveBeenCalledWith({
        attemptId: ATTEMPT_ID,
        caseRef: TRANSMISSION_ID,
        providerPaymentKeyHint: 'stored-va-payment-key',
      });
      expect(await result.text()).not.toContain('virtual-account-secret');
    });

    it('감싼 DEPOSIT_CALLBACK({ eventType, data })도 같은 재정합으로 간다', async () => {
      const { deps, post } = handler({
        loadAttempt: vi.fn(async () => ({ id: ATTEMPT_ID, purpose: 'order' as const, refId: ORDER_ID, state: 'awaiting_deposit' })),
        loadPaymentKeyHint: vi.fn(async () => undefined),
      });

      const result = await post(webhookRequest({
        eventType: 'DEPOSIT_CALLBACK',
        createdAt: '2026-09-01T00:00:00.000000',
        data: { secret: 'virtual-account-secret', status: 'DONE', orderId: PROVIDER_ORDER_ID },
      }));

      expect(result.status).toBe(200);
      expect(deps.reconcileGoods).toHaveBeenCalledWith(expect.objectContaining({ attemptId: ATTEMPT_ID }));
    });

    it('본문에 결제 키가 있으면 저장된 키를 읽지 않는다', async () => {
      const loadPaymentKeyHint = vi.fn(async () => 'stored');
      const { deps, post } = handler({
        loadAttempt: vi.fn(async () => ({ id: ATTEMPT_ID, purpose: 'order' as const, refId: ORDER_ID, state: 'awaiting_deposit' })),
        loadPaymentKeyHint,
      });
      await post(webhookRequest(statusChangedBody({ status: 'DONE' })));
      expect(loadPaymentKeyHint).not.toHaveBeenCalled();
      expect(deps.reconcileGoods).toHaveBeenCalledWith(expect.objectContaining({ providerPaymentKeyHint: PAYMENT_KEY }));
    });

    const OPEN_REVERSAL = {
      attemptId: ATTEMPT_ID, orderId: ORDER_ID, paymentKey: 'ledger-key', state: 'awaiting_redeposit' as const, sequence: 1,
      reviewCode: null, dueAt: '2026-11-25T15:00:00.000Z', released: false,
    };
    function reversalDeps(overrides: Partial<{
      check: () => Promise<'held' | 'already_recorded' | 'not_applicable'>;
      loadOpen: () => Promise<typeof OPEN_REVERSAL | null>;
      settle: () => Promise<'redeposited' | 'waiting' | 'closed' | 'cancellation_pending' | 'review' | 'unavailable' | 'not_applicable'>;
    }> = {}) {
      return {
        check: vi.fn(overrides.check ?? (async () => 'held' as const)),
        loadOpen: vi.fn(overrides.loadOpen ?? (async () => null)),
        settle: vi.fn(overrides.settle ?? (async () => 'redeposited' as const)),
      };
    }
    const approvedAttempt = () => vi.fn(async () => ({ id: ATTEMPT_ID, purpose: 'order' as const, refId: ORDER_ID, state: 'approved' }));

    it('승인된 결제에 WAITING_FOR_DEPOSIT이 오면 직접 취소 감지보다 먼저 입금 오류 되돌림을 본다 — 되돌림이면 보류·기록만 남기고 200', async () => {
      const depositReversal = reversalDeps();
      const { deps, post } = handler({ loadAttempt: approvedAttempt(), depositReversal });

      const result = await post(webhookRequest(
        statusChangedBody({ status: 'WAITING_FOR_DEPOSIT' }),
        { 'tosspayments-webhook-transmission-id': TRANSMISSION_ID },
      ));

      expect(result.status).toBe(200);
      expect(depositReversal.check).toHaveBeenCalledWith({ attemptId: ATTEMPT_ID, caseRef: TRANSMISSION_ID });
      expect(depositReversal.loadOpen).not.toHaveBeenCalled();
      expect(deps.checkProviderCancellation).not.toHaveBeenCalled();
      expect(deps.reconcileGoods).not.toHaveBeenCalled();
    });

    it('되돌림이 아니면 결제사 직접 취소 감지로 넘어가고, 되돌림 조회 실패는 500으로 재전송을 받는다', async () => {
      const passThrough = handler({ loadAttempt: approvedAttempt(), depositReversal: reversalDeps({ check: async () => 'not_applicable' }) });
      const passed = await passThrough.post(webhookRequest(statusChangedBody({ status: 'WAITING_FOR_DEPOSIT' })));
      expect(passed.status).toBe(200);
      expect(passThrough.deps.checkProviderCancellation).toHaveBeenCalled();

      const failing = handler({
        loadAttempt: approvedAttempt(),
        depositReversal: reversalDeps({ check: async () => { throw new Error('inspect unavailable'); } }),
      });
      const failed = await failing.post(webhookRequest(statusChangedBody({ status: 'WAITING_FOR_DEPOSIT' })));
      expect(failed.status).toBe(500);
      expect(failing.deps.checkProviderCancellation).not.toHaveBeenCalled();
    });

    it('열린 되돌림이 있는 결제의 재입금(DONE)은 되돌림 처리로 보내 조회로 재입금을 확인한다', async () => {
      const depositReversal = reversalDeps({ loadOpen: async () => OPEN_REVERSAL, settle: async () => 'redeposited' });
      const { deps, post } = handler({ loadAttempt: approvedAttempt(), depositReversal });

      const result = await post(webhookRequest(
        { createdAt: '2026-11-24T00:00:00.000000', secret: 's', status: 'DONE', transactionKey: 'tx', orderId: PROVIDER_ORDER_ID },
        { 'tosspayments-webhook-transmission-id': TRANSMISSION_ID },
      ));

      expect(result.status).toBe(200);
      expect(depositReversal.loadOpen).toHaveBeenCalledWith(ATTEMPT_ID);
      expect(depositReversal.settle).toHaveBeenCalledWith({ attemptId: ATTEMPT_ID, caseRef: TRANSMISSION_ID, reversal: OPEN_REVERSAL });
      expect(depositReversal.check).not.toHaveBeenCalled();
      expect(deps.checkProviderCancellation).not.toHaveBeenCalled();
      expect(deps.reconcileGoods).not.toHaveBeenCalled();
    });

    it('열린 되돌림 결제의 반납(CANCELED) 웹훅은 결제사 직접 취소로 오탐하지 않는다 — 조회 불가·처리 실패는 500', async () => {
      const closed = handler({ loadAttempt: approvedAttempt(), depositReversal: reversalDeps({ loadOpen: async () => OPEN_REVERSAL, settle: async () => 'closed' }) });
      expect((await closed.post(webhookRequest(statusChangedBody({ status: 'CANCELED' })))).status).toBe(200);
      expect(closed.deps.checkProviderCancellation).not.toHaveBeenCalled();

      const unsettled = handler({ loadAttempt: approvedAttempt(), depositReversal: reversalDeps({ loadOpen: async () => OPEN_REVERSAL, settle: async () => 'unavailable' }) });
      expect((await unsettled.post(webhookRequest(statusChangedBody({ status: 'CANCELED' })))).status).toBe(500);

      const lookupFailed = handler({ loadAttempt: approvedAttempt(), depositReversal: reversalDeps({ loadOpen: async () => { throw new Error('db'); } }) });
      expect((await lookupFailed.post(webhookRequest(statusChangedBody({ status: 'DONE' })))).status).toBe(500);
      expect(lookupFailed.deps.checkProviderCancellation).not.toHaveBeenCalled();
    });

    it('열린 되돌림이 없으면 DONE은 그대로 200(조회 없음), 취소 상태 힌트는 직접 취소 감지만 한다', async () => {
      const done = handler({ loadAttempt: approvedAttempt(), depositReversal: reversalDeps() });
      expect((await done.post(webhookRequest(statusChangedBody({ status: 'DONE' })))).status).toBe(200);
      expect(done.deps.depositReversal?.settle).not.toHaveBeenCalled();
      expect(done.deps.checkProviderCancellation).not.toHaveBeenCalled();

      const depositReversal = reversalDeps();
      const { deps, post } = handler({ loadAttempt: approvedAttempt(), depositReversal });
      await post(webhookRequest(statusChangedBody({ status: 'CANCELED' })));
      expect(depositReversal.check).not.toHaveBeenCalled();
      expect(depositReversal.settle).not.toHaveBeenCalled();
      expect(deps.checkProviderCancellation).toHaveBeenCalled();
    });
  });

  it.each([
    ['JSON 아님', () => webhookRequest(null, {}, 'not-json{{')],
    ['eventType 없음', () => webhookRequest({ createdAt: 'x', data: {} })],
    ['content-type 위반', () => new Request('https://icons.example/api/webhooks/tosspayments', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: JSON.stringify(statusChangedBody()),
    })],
    ['과대 본문 선언', () => webhookRequest(statusChangedBody(), { 'content-length': '65537' })],
  ])('형식 위반은 400으로 관측 가능하게 남긴다: %s', async (_label, makeRequest) => {
    const { deps, post } = handler();
    const result = await post(makeRequest());
    expect(result.status).toBe(400);
    expect(deps.loadAttempt).not.toHaveBeenCalled();
  });

  it('runtime이 닫혀 있으면 503으로 재전송을 유도한다', async () => {
    const { deps, post } = handler({ available: () => false });
    const result = await post(webhookRequest(statusChangedBody()));
    expect(result.status).toBe(503);
    expect(deps.loadAttempt).not.toHaveBeenCalled();
  });

  it('기다려도 다른 재정합이 리스를 쥐고 있으면 503으로 남겨 리스 만료 뒤 재전송이 회수하게 한다', async () => {
    const { deps, clock, post } = handler({
      loadAttempt: attemptStates('unknown', 'confirming'),
      reconcileGoods: vi.fn(async () => {
        throw new GoodsPaymentReconciliationInProgressError();
      }),
    });
    const result = await post(webhookRequest(
      statusChangedBody(),
      { 'tosspayments-webhook-transmission-id': TRANSMISSION_ID },
    ));
    // 200이면 토스는 재전송하지 않는다 — 원 처리자가 승인 뒤 finalize 전에 죽으면
    // confirming이 영구 남는다. 503은 리스(10분) 만료 뒤 재전송이 회수하게 한다.
    expect(result.status).toBe(503);
    const body = await result.text();
    expect(JSON.parse(body)).toEqual({ error: 'reconciliation_in_progress' });
    expect(body).not.toContain(PAYMENT_KEY);
    // 리스가 그대로면 재정합을 다시 부르지 않는다(claim 감사 기록을 쌓지 않는다). 대기는 2초 예산 안이다.
    expect(deps.reconcileGoods).toHaveBeenCalledTimes(1);
    expect(clock.elapsed()).toBeGreaterThan(0);
    expect(clock.elapsed()).toBeLessThanOrEqual(2_000);
  });

  /*
   * 2026-12-02 운영 실측: 가상계좌 입금 때 PAYMENT_STATUS_CHANGED와 DEPOSIT_CALLBACK이 몇 ms 차이로 함께 와서 늦은 쪽이 503을
   * 받았고, 토스가 '입금완료 통보 실패' 메일을 보냈다(결제는 앞 처리가 0.4초 안에 승인). 늦은 쪽은 앞 처리가 끝나기를 기다렸다가
   * 새 시도 상태로 다시 판정한다.
   */
  describe('같은 결제의 웹훅이 겹칠 때', () => {
    it('입금 DONE이 앞 처리의 리스에 걸리면 승인을 기다렸다가 200으로 닫는다', async () => {
      const loadOpen = vi.fn(async () => null);
      const { deps, post } = handler({
        loadAttempt: attemptStates('awaiting_deposit', 'confirming', 'approved'),
        reconcileGoods: vi.fn(async () => {
          throw new GoodsPaymentReconciliationInProgressError();
        }),
        depositReversal: {
          check: vi.fn(async () => 'not_applicable' as const),
          loadOpen,
          settle: vi.fn(async () => 'closed' as const),
        },
      });

      const result = await post(webhookRequest(
        depositCallbackBody('DONE'),
        { 'tosspayments-webhook-transmission-id': TRANSMISSION_ID },
      ));

      expect(result.status).toBe(200);
      expect(deps.reconcileGoods).toHaveBeenCalledTimes(1);
      expect(deps.loadAttempt).toHaveBeenCalledTimes(3);
      // 승인된 시도로 다시 판정한다 — 열린 입금 되돌림만 보고, 정상 승인 알림(DONE)이라 결제사 취소 조회는 하지 않는다.
      expect(loadOpen).toHaveBeenCalledWith(ATTEMPT_ID);
      expect(deps.checkProviderCancellation).not.toHaveBeenCalled();
      expect(deps.scheduleOrderCancellation).not.toHaveBeenCalled();
    });

    it('리스가 풀렸는데 아직 재정합 대상이면 같은 웹훅으로 다시 재정합한다', async () => {
      const reconcileGoods = vi.fn()
        .mockRejectedValueOnce(new GoodsPaymentReconciliationInProgressError())
        .mockResolvedValueOnce({ outcome: 'approved' as const });
      const { deps, post } = handler({
        loadAttempt: attemptStates('unknown', 'confirming', 'unknown'),
        reconcileGoods,
      });

      const result = await post(webhookRequest(
        statusChangedBody(),
        { 'tosspayments-webhook-transmission-id': TRANSMISSION_ID },
      ));

      expect(result.status).toBe(200);
      expect(reconcileGoods).toHaveBeenCalledTimes(2);
      expect(reconcileGoods).toHaveBeenNthCalledWith(2, {
        attemptId: ATTEMPT_ID,
        caseRef: TRANSMISSION_ID,
        providerPaymentKeyHint: PAYMENT_KEY,
      });
      expect(deps.scheduleOrderCancellation).toHaveBeenCalledWith(ORDER_ID);
    });

    it('거절·반납된 가상계좌의 CANCELED는 닫힌 시도로 다시 판정해 200이다', async () => {
      const note = vi.fn(async () => 'noted');
      const resolveAfterResponse = vi.fn();
      const { deps, post } = handler({
        loadAttempt: attemptStates('needs_review', 'canceled'),
        reconcileGoods: vi.fn(async () => {
          throw new GoodsPaymentReconciliationInProgressError();
        }),
        closedAttemptPayments: { note, resolveAfterResponse },
      });

      const result = await post(webhookRequest(depositCallbackBody('CANCELED')));

      expect(result.status).toBe(200);
      expect(deps.reconcileGoods).toHaveBeenCalledTimes(1);
      expect(note).not.toHaveBeenCalled();
      expect(resolveAfterResponse).toHaveBeenCalledWith(ATTEMPT_ID);
    });

    it('승인으로 끝난 뒤의 취소 상태 웹훅은 결제사 직접 취소 감지까지 그대로 탄다', async () => {
      const { deps, post } = handler({
        loadAttempt: attemptStates('unknown', 'approved'),
        reconcileGoods: vi.fn(async () => {
          throw new GoodsPaymentReconciliationInProgressError();
        }),
      });

      const result = await post(webhookRequest(
        statusChangedBody({ status: 'CANCELED' }),
        { 'tosspayments-webhook-transmission-id': TRANSMISSION_ID },
      ));

      expect(result.status).toBe(200);
      expect(deps.checkProviderCancellation).toHaveBeenCalledWith({ attemptId: ATTEMPT_ID, caseRef: TRANSMISSION_ID });
    });

    it('기다리는 중 시도를 다시 읽지 못하면 500이 아니라 같은 503이다', async () => {
      const loadAttempt = vi.fn()
        .mockResolvedValueOnce({ id: ATTEMPT_ID, purpose: 'order' as const, refId: ORDER_ID, state: 'unknown' })
        .mockRejectedValueOnce(new Error('db down'));
      const { post } = handler({
        loadAttempt,
        reconcileGoods: vi.fn(async () => {
          throw new GoodsPaymentReconciliationInProgressError();
        }),
      });

      const result = await post(webhookRequest(statusChangedBody()));

      expect(result.status).toBe(503);
      expect(await result.json()).toEqual({ error: 'reconciliation_in_progress' });
    });

    it('티켓도 앞 처리가 끝나면 200으로 닫는다', async () => {
      let calls = 0;
      const { deps, post } = handler({
        loadAttempt: vi.fn(async () => ({
          id: ATTEMPT_ID,
          purpose: 'ticket' as const,
          refId: RESERVATION_ID,
          state: (calls += 1) === 1 ? 'confirming' : 'approved',
        })),
        reconcileTicket: vi.fn(async () => {
          throw new TicketPaymentReconciliationInProgressError();
        }),
      });

      const result = await post(webhookRequest(statusChangedBody({ orderId: TICKET_PROVIDER_ORDER_ID })));

      expect(result.status).toBe(200);
      expect(deps.reconcileTicket).toHaveBeenCalledTimes(1);
      expect(deps.reconcileGoods).not.toHaveBeenCalled();
    });
  });

  it('티켓 재정합 진행 중도 같은 503 계약이다', async () => {
    const { deps, post } = handler({
      loadAttempt: vi.fn(async () => ({
        id: ATTEMPT_ID,
        purpose: 'ticket' as const,
        refId: RESERVATION_ID,
        state: 'confirming',
      })),
      reconcileTicket: vi.fn(async () => {
        throw new TicketPaymentReconciliationInProgressError();
      }),
    });
    const result = await post(webhookRequest(
      statusChangedBody({ orderId: TICKET_PROVIDER_ORDER_ID }),
      { 'tosspayments-webhook-transmission-id': TRANSMISSION_ID },
    ));
    expect(result.status).toBe(503);
    const body = await result.text();
    expect(JSON.parse(body)).toEqual({ error: 'reconciliation_in_progress' });
    expect(body).not.toContain(PAYMENT_KEY);
    expect(deps.reconcileGoods).not.toHaveBeenCalled();
  });

  it('재정합 실패는 500으로 남겨 재전송이 다시 시도하게 한다', async () => {
    const { post } = handler({
      reconcileGoods: vi.fn(async () => {
        throw new Error(`private detail ${PAYMENT_KEY}`);
      }),
    });
    const result = await post(webhookRequest(statusChangedBody()));
    expect(result.status).toBe(500);
    expect(await result.text()).not.toContain(PAYMENT_KEY);
  });

  it('unknown으로 끝난 재정합은 500으로 남긴다 — 재전송이 유일한 재시도 경로다', async () => {
    const { deps, post } = handler({
      reconcileGoods: vi.fn(async () => ({ outcome: 'unknown' as const })),
    });

    const result = await post(webhookRequest(statusChangedBody()));

    expect(result.status).toBe(500);
    expect(deps.reconcileGoods).toHaveBeenCalledTimes(1);
  });

  it('needs_review는 재시도해도 같은 결과라 200 ack다', async () => {
    const { post } = handler({
      reconcileTicket: vi.fn(async () => ({ outcome: 'needs_review' as const })),
      loadAttempt: vi.fn(async () => ({
        id: ATTEMPT_ID,
        purpose: 'ticket' as const,
        refId: RESERVATION_ID,
        state: 'needs_review',
      })),
    });

    const result = await post(webhookRequest(statusChangedBody({ orderId: TICKET_PROVIDER_ORDER_ID })));

    expect(result.status).toBe(200);
  });

  it.each(['approved', 'declined', 'canceled'] as const)(
    '터미널 판정(%s)은 200 ack로 닫는다',
    async (outcome) => {
      const { post } = handler({ reconcileGoods: vi.fn(async () => ({ outcome })) });

      const result = await post(webhookRequest(statusChangedBody()));

      expect(result.status).toBe(200);
    },
  );

  it('전송 id 헤더가 없으면 무작위 case ref로 감사를 남긴다', async () => {
    const { deps, post } = handler();

    await post(webhookRequest(statusChangedBody()));

    expect(deps.reconcileGoods).toHaveBeenCalledWith({
      attemptId: ATTEMPT_ID,
      caseRef: 'webhook-11111111-2222-4333-8444-555555555555',
      providerPaymentKeyHint: PAYMENT_KEY,
    });
  });

  it.each([
    ['paymentKey 누락', { paymentKey: undefined }],
    ['형식 밖 paymentKey(공백)', { paymentKey: 'has space' }],
    ['형식 밖 paymentKey(200자 초과)', { paymentKey: 'k'.repeat(201) }],
    ['문자열이 아닌 paymentKey', { paymentKey: 12345 }],
  ])('%s면 힌트 없이 재정합한다 — 힌트는 선택이고 형식 밖 값은 조회에 쓰지 않는다', async (_label, override) => {
    const { deps, post } = handler();

    const result = await post(webhookRequest(
      statusChangedBody(override),
      { 'tosspayments-webhook-transmission-id': TRANSMISSION_ID },
    ));

    expect(result.status).toBe(200);
    expect(deps.reconcileGoods).toHaveBeenCalledWith({
      attemptId: ATTEMPT_ID,
      caseRef: TRANSMISSION_ID,
    });
  });

  it('힌트를 실어도 응답 본문에 paymentKey를 싣지 않는다', async () => {
    const { post } = handler({ reconcileGoods: vi.fn(async () => ({ outcome: 'unknown' as const })) });

    const result = await post(webhookRequest(statusChangedBody()));

    expect(result.status).toBe(500);
    expect(await result.text()).not.toContain(PAYMENT_KEY);
  });
  /*
   * 승인 결과가 늦게 확정된 결제(confirm 시한 초과 → unknown → 웹훅 재정합) 사이에 접수된 취소는
   * finalizer가 자동 승인(processing)한다. 결제사 취소를 발행하는 예약이 여기서 걸리지 않으면
   * 카드 승인이 살아 있는 채 처리중으로 남는다(통합 리뷰 INT-3).
   */
  describe('승인 뒤 주문 취소 예약', () => {
    it('maxDuration은 재정합 + 응답 뒤 결제사 취소 예산(90초)을 선언한다', () => {
      expect(maxDuration).toBe(90);
    });

    it('상품 재정합이 approved면 그 주문의 취소 예약을 건다', async () => {
      const { deps, post } = handler();

      const result = await post(webhookRequest(statusChangedBody()));

      expect(result.status).toBe(200);
      expect(deps.scheduleOrderCancellation).toHaveBeenCalledTimes(1);
      expect(deps.scheduleOrderCancellation).toHaveBeenCalledWith(ORDER_ID);
      const reconcileOrder = vi.mocked(deps.reconcileGoods).mock.invocationCallOrder[0]!;
      const scheduleOrder = vi.mocked(deps.scheduleOrderCancellation).mock.invocationCallOrder[0]!;
      expect(reconcileOrder).toBeLessThan(scheduleOrder);
    });

    it.each(['declined', 'canceled', 'needs_review', 'unknown'] as const)(
      '상품 재정합이 %s면 예약하지 않는다',
      async (outcome) => {
        const { deps, post } = handler({ reconcileGoods: vi.fn(async () => ({ outcome })) });

        await post(webhookRequest(statusChangedBody()));

        expect(deps.scheduleOrderCancellation).not.toHaveBeenCalled();
      },
    );

    it('티켓 재정합은 approved여도 주문 취소 예약을 걸지 않는다', async () => {
      const { deps, post } = handler({
        loadAttempt: vi.fn(async () => ({
          id: ATTEMPT_ID,
          purpose: 'ticket' as const,
          refId: RESERVATION_ID,
          state: 'unknown',
        })),
      });

      const result = await post(webhookRequest(statusChangedBody({ orderId: TICKET_PROVIDER_ORDER_ID })));

      expect(result.status).toBe(200);
      expect(deps.reconcileTicket).toHaveBeenCalledTimes(1);
      expect(deps.scheduleOrderCancellation).not.toHaveBeenCalled();
    });

    it('attempt에 주문 id가 없으면 예약하지 않고 ack한다', async () => {
      const { deps, post } = handler({
        loadAttempt: vi.fn(async () => ({
          id: ATTEMPT_ID,
          purpose: 'order' as const,
          refId: null,
          state: 'unknown',
        })),
      });

      const result = await post(webhookRequest(statusChangedBody()));

      expect(result.status).toBe(200);
      expect(deps.scheduleOrderCancellation).not.toHaveBeenCalled();
    });

    it('예약이 실패해도 ack는 바뀌지 않는다 — 승인은 이미 원장에 확정됐다', async () => {
      const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
      const { post } = handler({
        scheduleOrderCancellation: vi.fn(() => { throw new Error('after unavailable'); }),
      });

      const result = await post(webhookRequest(statusChangedBody()));

      expect(result.status).toBe(200);
      expect(errorLog).toHaveBeenCalledTimes(1);
      expect(String(errorLog.mock.calls[0]![0])).not.toContain(PAYMENT_KEY);
      errorLog.mockRestore();
    });
  });
});
