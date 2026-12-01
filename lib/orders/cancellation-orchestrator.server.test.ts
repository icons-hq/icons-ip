import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RefundOutcome } from '../payments/gateway';
import {
  reconcileOrderCancellation,
  type CancellationReconciliationContext,
  type CancellationReconciliationDependencies,
} from './cancellation-orchestrator.server';

const defaultMocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  gatewayRefund: vi.fn(),
  request: null as Record<string, unknown> | null,
  payments: [] as Array<Record<string, unknown>>,
  refunds: [] as Array<Record<string, unknown>>,
  attempt: null as Record<string, unknown> | null,
  filters: [] as Array<{ table: string; column: string; value: unknown }>,
}));

vi.mock('../payments/runtime-gateway', () => ({
  getPaymentGateway: () => ({ refund: defaultMocks.gatewayRefund }),
}));

vi.mock('../supabase/service', () => ({
  createServiceClient: () => ({
    rpc: defaultMocks.rpc,
    from: (table: string) => {
      const query = {
        select: vi.fn(() => query),
        eq: vi.fn((column: string, value: unknown) => {
          defaultMocks.filters.push({ table, column, value });
          return query;
        }),
        in: vi.fn((column: string, value: unknown) => {
          defaultMocks.filters.push({ table, column, value });
          return query;
        }),
        maybeSingle: vi.fn(async () => ({
          data: table === 'payment_attempts' ? defaultMocks.attempt : defaultMocks.request,
          error: null,
        })),
        order: vi.fn(async () => ({
          data: table === 'refunds' ? defaultMocks.refunds : defaultMocks.payments,
          error: null,
        })),
      };
      return query;
    },
  }),
}));

const REQUEST_ID = '11111111-1111-4111-8111-111111111111';
const ORDER_ID = '22222222-2222-4222-8222-222222222222';
const ACTOR_ID = '33333333-3333-4333-8333-333333333333';
const PAYMENT_KEY = 'payment-secret-key';

function approvedRefund(overrides: Partial<RefundOutcome> = {}): RefundOutcome {
  return {
    attemptId: '44444444-4444-4444-8444-444444444444',
    provider: 'toss',
    outcome: 'approved',
    reasonCode: 'provider_cancel_confirmed',
    refundedAmount: 42000,
    // 게이트웨이는 취소를 검증한 fresh 조회의 paymentKey를 증거로 싣는다 —
    // 오케스트레이터가 로컬 원장 키와 대조하는 값이다.
    evidence: { providerPaymentKey: PAYMENT_KEY },
    ...overrides,
  };
}

function context(
  override: Partial<CancellationReconciliationContext> = {},
): CancellationReconciliationContext {
  return {
    requestId: REQUEST_ID,
    orderId: ORDER_ID,
    status: 'processing',
    payments: [{
      id: 'payment-1',
      provider: 'toss',
      status: 'paid',
      amount: 42000,
      paymentKey: PAYMENT_KEY,
      bankTransferRefundFiled: false,
    }],
    ...override,
  };
}

function dependencies(
  override: Partial<CancellationReconciliationDependencies> = {},
): CancellationReconciliationDependencies {
  return {
    loadContext: vi.fn(async () => context()),
    preflightReconciliation: vi.fn(async () => 'allowed' as const),
    reconcileExpiredPreparedGoods: vi.fn(async () => 'not_applicable' as const),
    refundProviderPayment: vi.fn(async () => approvedRefund()),
    completeRequest: vi.fn(async () => undefined),
    markNeedsReview: vi.fn(async () => undefined),
    ...override,
  };
}

describe('reconcileOrderCancellation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    defaultMocks.filters = [];
    defaultMocks.request = {
      id: REQUEST_ID,
      order_id: ORDER_ID,
      status: 'processing',
    };
    defaultMocks.payments = [{
      id: 'payment-1',
      provider: 'toss',
      status: 'paid',
      amount: 42000,
      payment_key: PAYMENT_KEY,
    }];
    defaultMocks.refunds = [];
    defaultMocks.attempt = null;
    defaultMocks.gatewayRefund.mockResolvedValue(approvedRefund());
    defaultMocks.rpc.mockImplementation(async (name: string) => ({
      data: name === 'reconcile_expired_prepared_goods_cancellation'
        ? 'not_applicable'
        : name === 'assert_order_cancellation_reconciliation_allowed' ? 'allowed' : null,
      error: null,
    }));
  });

  it('default 조회는 카드 provider 원장을 읽고, 게이트웨이가 닫혀 있으면 수동 검토로 승격한다', async () => {
    // TOSS env가 없는 테스트 환경 — default refundProviderPayment는 attempt 부재로
    // throw하고, 오케스트레이터는 추측 종결 없이 수동 검토로 넘긴다.
    await expect(reconcileOrderCancellation({
      requestId: REQUEST_ID,
      actorId: ACTOR_ID,
    })).resolves.toEqual({ ok: false, code: 'provider_unavailable' });

    expect(defaultMocks.filters).toContainEqual({
      table: 'payments',
      column: 'provider',
      value: ['toss', 'korpay', 'nicepay'],
    });
    expect(defaultMocks.rpc).toHaveBeenCalledWith(
      'mark_order_cancellation_needs_review',
      expect.objectContaining({ p_error_code: 'provider_unavailable' }),
    );
  });

  // 이 오케스트레이터는 카드 provider(toss·korpay) 행만 읽는다. 카드 행이 없으면 빈 증거로
  // 완료 RPC를 부를 뿐, 완료 여부는 DB가 정한다 — 무통장 결제(paid)가 있는 주문은
  // complete_order_cancellation_request가 "provider cancellation required"로 거절해
  // 결제확인필요로 남는다(2026-10-12 점검 REF-4, #280). mock 통과를 무통장 종결로 읽지 말 것.
  it('카드 provider 원장 행이 없으면 빈 증거로 완료 RPC를 요청한다(무통장 결제는 DB가 거절)', async () => {
    defaultMocks.payments = [];

    await expect(reconcileOrderCancellation({
      requestId: REQUEST_ID,
      actorId: ACTOR_ID,
    })).resolves.toEqual({ ok: true, status: 'completed' });

    expect(defaultMocks.rpc).toHaveBeenCalledWith(
      'complete_order_cancellation_request',
      expect.objectContaining({ p_provider_payment_keys: [] }),
    );
  });

  // T3-F01: 환불 확인 뒤 완료 RPC가 재고 잠금 경합으로 실패하면 짧게 다시 부른다(기본 의존성).
  describe('완료 RPC 재시도', () => {
    const completion = () => (defaultMocks.rpc.mock.calls as Array<[string]>).filter(([name]) => name === 'complete_order_cancellation_request');
    function failCompletion(times: number, error: { code: string; message: string }) {
      let left = times;
      defaultMocks.rpc.mockImplementation(async (name: string) => {
        if (name === 'complete_order_cancellation_request' && left > 0) {
          left -= 1;
          return { data: null, error };
        }
        return {
          data: name === 'reconcile_expired_prepared_goods_cancellation'
            ? 'not_applicable'
            : name === 'assert_order_cancellation_reconciliation_allowed' ? 'allowed' : null,
          error: null,
        };
      });
    }
    async function run() {
      vi.useFakeTimers();
      try {
        const result = reconcileOrderCancellation({ requestId: REQUEST_ID, actorId: ACTOR_ID });
        await vi.runAllTimersAsync();
        return await result;
      } finally {
        vi.useRealTimers();
      }
    }

    it('잠금 경합(goods_group_retry)이 풀리면 다시 불러 완료한다 — 확인 필요로 넘기지 않는다', async () => {
      defaultMocks.payments = [];
      failCompletion(2, { code: 'PT409', message: 'goods_group_retry' });

      await expect(run()).resolves.toEqual({ ok: true, status: 'completed' });

      expect(completion()).toHaveLength(3);
      expect(defaultMocks.rpc).not.toHaveBeenCalledWith('mark_order_cancellation_needs_review', expect.anything());
    });

    it('세 번을 다 써도 잠겨 있으면 지금처럼 확인 필요(local_finalize_failed)로 남긴다', async () => {
      defaultMocks.payments = [];
      failCompletion(99, { code: '55P03', message: 'could not obtain lock on row' });

      await expect(run()).resolves.toEqual({ ok: false, code: 'local_finalize_failed' });

      expect(completion()).toHaveLength(4);
      expect(defaultMocks.rpc).toHaveBeenCalledWith(
        'mark_order_cancellation_needs_review',
        expect.objectContaining({ p_error_code: 'local_finalize_failed' }),
      );
    });

    it('잠금 경합이 아닌 거절은 다시 부르지 않고 확인 필요로 남긴다', async () => {
      defaultMocks.payments = [];
      failCompletion(99, { code: 'P0001', message: 'provider cancellation required' });

      await expect(run()).resolves.toEqual({ ok: false, code: 'local_finalize_failed' });

      expect(completion()).toHaveLength(1);
    });
  });

  it('이미 완료된 요청은 DB 완료 처리를 다시 호출하지 않는다', async () => {
    const deps = dependencies({
      loadContext: vi.fn(async () => context({ status: 'completed' })),
    });

    await expect(reconcileOrderCancellation(
      { requestId: REQUEST_ID, actorId: ACTOR_ID },
      deps,
    )).resolves.toEqual({ ok: true, status: 'already_completed' });

    expect(deps.completeRequest).not.toHaveBeenCalled();
    expect(deps.markNeedsReview).not.toHaveBeenCalled();
    expect(deps.preflightReconciliation).not.toHaveBeenCalled();
  });

  it('processing 이외 상태는 상태 전이 없이 거절한다', async () => {
    const deps = dependencies({
      loadContext: vi.fn(async () => context({ status: 'requested' })),
    });

    await expect(reconcileOrderCancellation(
      { requestId: REQUEST_ID, actorId: ACTOR_ID },
      deps,
    )).resolves.toEqual({ ok: false, code: 'request_not_ready' });

    expect(deps.completeRequest).not.toHaveBeenCalled();
    expect(deps.markNeedsReview).not.toHaveBeenCalled();
  });

  it('발주확인 또는 미회수로 DB가 거절하면 PG와 로컬 완료를 시작하지 않는다', async () => {
    const deps = dependencies({
      preflightReconciliation: vi.fn(async () => 'not_allowed' as const),
    });

    await expect(reconcileOrderCancellation(
      { requestId: REQUEST_ID, actorId: ACTOR_ID },
      deps,
    )).resolves.toEqual({ ok: false, code: 'request_not_ready' });

    expect(deps.refundProviderPayment).not.toHaveBeenCalled();
    expect(deps.completeRequest).not.toHaveBeenCalled();
    expect(deps.reconcileExpiredPreparedGoods).not.toHaveBeenCalled();
    expect(deps.markNeedsReview).not.toHaveBeenCalled();
  });

  it('사전 검사 통신 오류에서는 기존 원장을 바꾸거나 환불을 추측 실행하지 않는다', async () => {
    const deps = dependencies({
      preflightReconciliation: vi.fn(async () => {
        throw new Error(`database detail ${PAYMENT_KEY}`);
      }),
    });

    const result = await reconcileOrderCancellation({ requestId: REQUEST_ID, actorId: ACTOR_ID }, deps);

    expect(result).toEqual({ ok: false, code: 'local_state_unavailable' });
    expect(JSON.stringify(result)).not.toContain(PAYMENT_KEY);
    expect(deps.refundProviderPayment).not.toHaveBeenCalled();
    expect(deps.completeRequest).not.toHaveBeenCalled();
    expect(deps.reconcileExpiredPreparedGoods).not.toHaveBeenCalled();
    expect(deps.markNeedsReview).not.toHaveBeenCalled();
  });

  it('조회 뒤 다른 실행이 완료한 요청은 사전 검사 결과로 멱등 종료한다', async () => {
    const deps = dependencies({
      preflightReconciliation: vi.fn(async () => 'completed' as const),
    });

    await expect(reconcileOrderCancellation(
      { requestId: REQUEST_ID, actorId: ACTOR_ID }, deps,
    )).resolves.toEqual({ ok: true, status: 'already_completed' });

    expect(deps.refundProviderPayment).not.toHaveBeenCalled();
    expect(deps.completeRequest).not.toHaveBeenCalled();
    expect(deps.reconcileExpiredPreparedGoods).not.toHaveBeenCalled();
    expect(deps.markNeedsReview).not.toHaveBeenCalled();
  });

  it.each([
    'claim_collections_incomplete',
    'cancellation_request_not_processing',
    'claim_on_hold',
    'order_not_cancelable',
    'staff required',
    'cancellation_request_not_found',
  ])('service 사전 검사 거절(%s)은 PG와 완료 RPC에 도달하지 않는다', async (message) => {
    defaultMocks.rpc.mockResolvedValue({ data: null, error: { message } });

    await expect(reconcileOrderCancellation({
      requestId: REQUEST_ID, actorId: ACTOR_ID,
    })).resolves.toEqual({ ok: false, code: 'request_not_ready' });

    expect(defaultMocks.rpc.mock.calls).toEqual([[
      'assert_order_cancellation_reconciliation_allowed',
      { p_request_id: REQUEST_ID, p_actor_id: ACTOR_ID },
    ]]);
    expect(defaultMocks.gatewayRefund).not.toHaveBeenCalled();
    expect(defaultMocks.filters.some((filter) => filter.table === 'payment_attempts')).toBe(false);
  });

  it.each([
    { data: null, error: { message: `connection detail ${PAYMENT_KEY}` } },
    { data: null, error: null },
    { data: true, error: null },
    { data: 'allowed ', error: null },
  ])('service 사전 검사 오류·계약 불일치는 안전하게 중단한다 (%j)', async (response) => {
    defaultMocks.rpc.mockResolvedValue(response);

    const result = await reconcileOrderCancellation({ requestId: REQUEST_ID, actorId: ACTOR_ID });

    expect(result).toEqual({ ok: false, code: 'local_state_unavailable' });
    expect(JSON.stringify(result)).not.toContain(PAYMENT_KEY);
    expect(defaultMocks.rpc.mock.calls.map(([name]) => name)).toEqual([
      'assert_order_cancellation_reconciliation_allowed',
    ]);
    expect(defaultMocks.gatewayRefund).not.toHaveBeenCalled();
  });

  it('service 사전 검사를 통과한 승인 건은 기존 PG 전액 환불·완료 계약을 유지한다', async () => {
    defaultMocks.attempt = {
      id: '44444444-4444-4444-8444-444444444444',
      provider: 'toss', purpose: 'order', ref_id: ORDER_ID, amount: 42000, currency: 'KRW',
      idempotency_key: 'approved-order-attempt', provider_order_id: 'approved-order',
      provider_product_code: 'goods', expires_at: '2026-09-01T00:00:00.000Z',
    };

    await expect(reconcileOrderCancellation({
      requestId: REQUEST_ID, actorId: ACTOR_ID,
    })).resolves.toEqual({ ok: true, status: 'completed' });

    // 원장 결제 키를 게이트웨이에 싣는다 — 게이트웨이는 orderId 조회 대신 이 키로
    // 조회·취소한다(주문서형 시크릿 키 허용 API).
    expect(defaultMocks.gatewayRefund).toHaveBeenCalledWith(expect.objectContaining({
      amount: 42000,
      providerPaymentKey: PAYMENT_KEY,
    }));
    expect(defaultMocks.rpc).toHaveBeenCalledWith('complete_order_cancellation_request', {
      p_request_id: REQUEST_ID, p_actor_id: ACTOR_ID, p_provider_payment_keys: [PAYMENT_KEY],
    });
  });

  // 고객 자동 승인은 누른 staff가 없다. 서버가 시스템 actor(null)로 같은 경로를 돌리고,
  // DB가 그 null을 취소 유형에만 허용해 system.order.* 감사로 남긴다(20261013110000).
  it('시스템 actor(null)는 모든 DB 단계에 그대로 null로 전달된다', async () => {
    defaultMocks.attempt = {
      id: '44444444-4444-4444-8444-444444444444',
      provider: 'toss', purpose: 'order', ref_id: ORDER_ID, amount: 42000, currency: 'KRW',
      idempotency_key: 'approved-order-attempt', provider_order_id: 'approved-order',
      provider_product_code: 'goods', expires_at: '2026-09-01T00:00:00.000Z',
    };

    await expect(reconcileOrderCancellation({
      requestId: REQUEST_ID, actorId: null,
    })).resolves.toEqual({ ok: true, status: 'completed' });

    const rpcCalls = defaultMocks.rpc.mock.calls as Array<[string, Record<string, unknown>]>;
    expect(rpcCalls.map(([name]) => name)).toEqual([
      'assert_order_cancellation_reconciliation_allowed',
      'reconcile_expired_prepared_goods_cancellation',
      // 반품배송비 차감 결정 읽기(ADR-0031). 결정이 없으면 null이고 아래 결제사 호출은 그대로 전액 취소다.
      'service_order_claim_refund_deduction',
      // 재고 부족 부분 취소 누계 읽기(ADR-0032). 부분 취소가 없으면 빈 배열이고 아래 결제사 호출은 그대로 전액 취소다.
      'service_order_payment_partial_refunds',
      // 입금 오류 되돌림(ADR-0049 결정 4)이 열린 결제인지 — 없으면(null) 아래는 그대로 환불이다.
      'service_goods_deposit_reversal',
      'service_goods_virtual_account_refund_accounts',
      'service_get_payment_gateway_binding',
      'complete_order_cancellation_request',
    ]);
    for (const [name, args] of rpcCalls) {
      if (name === 'service_get_payment_gateway_binding') {
        expect(args).not.toHaveProperty('p_actor_id');
      } else if (name === 'service_order_claim_refund_deduction') {
        expect(args).toEqual({ p_request_id: REQUEST_ID });
      } else if (name === 'service_order_payment_partial_refunds') {
        expect(args).toEqual({ p_order_id: ORDER_ID });
      } else if (name === 'service_goods_deposit_reversal') {
        expect(args).toEqual({ p_attempt_id: expect.any(String) });
      } else if (name === 'service_goods_virtual_account_refund_accounts') {
        // 결제 시도·원장 결제 키·이 요청으로만 읽는다 — 행위자 인자가 없는 서버 전용 조회다(ADR-0049 결정 5 보강).
        expect(args).toEqual({ p_attempt_id: expect.any(String), p_payment_key: expect.any(String), p_request_id: REQUEST_ID });
      } else expect(args.p_actor_id).toBeNull();
    }
  });

  // 계좌 후보 조회가 실패한 것은 계좌가 없는 것과 다르다 — 결제사를 부르지 않고 '결제사 응답 없음'(다시 확인 대상)으로 남긴다.
  // 계좌 없음(provider_refund_account_required)으로 적으면 구매자에게 계좌를 다시 입력하라는 잘못된 안내가 나간다.
  it('가상계좌 환불 계좌 후보 조회가 실패하면 결제사를 부르지 않고 다시 확인 대상으로 남긴다', async () => {
    defaultMocks.attempt = {
      id: '44444444-4444-4444-8444-444444444444',
      provider: 'toss', purpose: 'order', ref_id: ORDER_ID, amount: 42000, currency: 'KRW',
      idempotency_key: 'approved-order-attempt', provider_order_id: 'approved-order',
      provider_product_code: 'goods', expires_at: '2026-09-01T00:00:00.000Z',
    };
    defaultMocks.rpc.mockImplementation(async (name: string) => (name === 'service_goods_virtual_account_refund_accounts'
      ? { data: null, error: { message: 'connection reset' } }
      : {
        data: name === 'reconcile_expired_prepared_goods_cancellation'
          ? 'not_applicable'
          : name === 'assert_order_cancellation_reconciliation_allowed' ? 'allowed' : null,
        error: null,
      }));

    await expect(reconcileOrderCancellation({
      requestId: REQUEST_ID, actorId: null,
    })).resolves.toEqual({ ok: false, code: 'provider_unavailable' });

    expect(defaultMocks.gatewayRefund).not.toHaveBeenCalled();
    expect(defaultMocks.rpc).toHaveBeenCalledWith('mark_order_cancellation_needs_review', expect.objectContaining({
      p_request_id: REQUEST_ID, p_error_code: 'provider_unavailable',
    }));
    expect(defaultMocks.rpc).not.toHaveBeenCalledWith('mark_order_cancellation_needs_review', expect.objectContaining({
      p_error_code: 'provider_refund_account_required',
    }));
  });

  // 2026-11-25(VAC-041·VAC-042): 환불이 환급 계좌 때문에 멈추면 구매자에게 계좌 입력 요청 메일을 보낸다(앱 알림은 DB 트리거).
  it('환불이 계좌 때문에 결제확인필요로 멈추면 그 전이 뒤에 계좌 요청을 보내고, 다른 사유·전이 실패에는 보내지 않는다', async () => {
    for (const code of ['provider_refund_account_required', 'provider_refund_account_invalid'] as const) {
      const notify = vi.fn(async () => undefined);
      const deps = dependencies({
        refundProviderPayment: vi.fn(async () => ({ ...approvedRefund(), outcome: 'needs_review', reasonCode: code, refundedAmount: undefined } as unknown as RefundOutcome)),
        notifyRefundAccountNeeded: notify,
      });
      await expect(reconcileOrderCancellation({ requestId: REQUEST_ID, actorId: null }, deps)).resolves.toEqual({ ok: false, code });
      expect(deps.markNeedsReview).toHaveBeenCalledWith({ requestId: REQUEST_ID, actorId: null, code });
      expect(notify).toHaveBeenCalledWith(REQUEST_ID);
    }

    const other = vi.fn(async () => undefined);
    await reconcileOrderCancellation({ requestId: REQUEST_ID, actorId: null }, dependencies({
      refundProviderPayment: vi.fn(async () => ({ ...approvedRefund(), outcome: 'unknown', reasonCode: 'provider_unavailable' } as unknown as RefundOutcome)),
      notifyRefundAccountNeeded: other,
    }));
    expect(other).not.toHaveBeenCalled();

    // 결제확인필요 전이가 실패하면(DB가 받지 않음) 알리지 않는다 — 알림의 근거가 되는 상태가 없다.
    const failed = vi.fn(async () => undefined);
    await expect(reconcileOrderCancellation({ requestId: REQUEST_ID, actorId: null }, dependencies({
      refundProviderPayment: vi.fn(async () => ({ ...approvedRefund(), outcome: 'needs_review', reasonCode: 'provider_refund_account_required' } as unknown as RefundOutcome)),
      markNeedsReview: vi.fn(async () => { throw new Error('db'); }),
      notifyRefundAccountNeeded: failed,
    }))).resolves.toEqual({ ok: false, code: 'local_finalize_failed' });
    expect(failed).not.toHaveBeenCalled();

    // 메일이 실패해도 정합화 결과는 그대로다.
    await expect(reconcileOrderCancellation({ requestId: REQUEST_ID, actorId: null }, dependencies({
      refundProviderPayment: vi.fn(async () => ({ ...approvedRefund(), outcome: 'needs_review', reasonCode: 'provider_refund_account_invalid' } as unknown as RefundOutcome)),
      notifyRefundAccountNeeded: vi.fn(async () => { throw new Error('mail'); }),
    }))).resolves.toEqual({ ok: false, code: 'provider_refund_account_invalid' });
  });

  it('fresh prepared 세션은 in_progress로 유지하고 완료나 needs_review를 호출하지 않는다', async () => {
    const deps = dependencies({
      reconcileExpiredPreparedGoods: vi.fn(async () => 'in_progress' as const),
    });

    await expect(reconcileOrderCancellation(
      { requestId: REQUEST_ID, actorId: ACTOR_ID },
      deps,
    )).resolves.toEqual({ ok: true, status: 'in_progress' });

    expect(deps.refundProviderPayment).not.toHaveBeenCalled();
    expect(deps.completeRequest).not.toHaveBeenCalled();
    expect(deps.markNeedsReview).not.toHaveBeenCalled();
  });

  it('expired prepared 세션을 원자 완료하면 잔여 결제 검사를 건너뛴다', async () => {
    const deps = dependencies({
      reconcileExpiredPreparedGoods: vi.fn(async () => 'completed' as const),
    });

    await expect(reconcileOrderCancellation(
      { requestId: REQUEST_ID, actorId: ACTOR_ID },
      deps,
    )).resolves.toEqual({ ok: true, status: 'completed' });

    expect(deps.refundProviderPayment).not.toHaveBeenCalled();
    expect(deps.completeRequest).not.toHaveBeenCalled();
  });

  it('needs_review 요청이 prepared 대상이 아니면 processing 복원 없이는 진행하지 않는다', async () => {
    const deps = dependencies({
      loadContext: vi.fn(async () => context({ status: 'needs_review' })),
      reconcileExpiredPreparedGoods: vi.fn(async () => 'not_applicable' as const),
    });

    await expect(reconcileOrderCancellation(
      { requestId: REQUEST_ID, actorId: ACTOR_ID },
      deps,
    )).resolves.toEqual({ ok: false, code: 'request_not_ready' });

    expect(deps.refundProviderPayment).not.toHaveBeenCalled();
    expect(deps.completeRequest).not.toHaveBeenCalled();
  });

  it('toss 유상 캡처는 자동 취소가 검증되면 검증 키로 완료한다', async () => {
    const deps = dependencies();

    await expect(reconcileOrderCancellation(
      { requestId: REQUEST_ID, actorId: ACTOR_ID },
      deps,
    )).resolves.toEqual({ ok: true, status: 'completed' });

    expect(deps.refundProviderPayment).toHaveBeenCalledWith({
      paymentId: 'payment-1',
      provider: 'toss',
      amount: 42000,
      reason: '엑스스퀘어 주문 취소',
      paymentKey: PAYMENT_KEY,
      requestId: REQUEST_ID,
    });
    expect(deps.completeRequest).toHaveBeenCalledWith({
      requestId: REQUEST_ID,
      actorId: ACTOR_ID,
      verifiedPaymentKeys: [PAYMENT_KEY],
    });
    expect(deps.markNeedsReview).not.toHaveBeenCalled();
  });

  it('로컬 terminal(refunded) 결제도 fresh 조회 수렴(이미 전액 취소)으로 완료한다', async () => {
    const deps = dependencies({
      loadContext: vi.fn(async () => context({
        payments: [{
          id: 'payment-1',
          provider: 'toss',
          status: 'refunded',
          amount: 42000,
          paymentKey: PAYMENT_KEY,
          bankTransferRefundFiled: false,
        }],
      })),
      refundProviderPayment: vi.fn(async () => approvedRefund({
        reasonCode: 'provider_already_fully_canceled',
      })),
    });

    await expect(reconcileOrderCancellation(
      { requestId: REQUEST_ID, actorId: ACTOR_ID },
      deps,
    )).resolves.toEqual({ ok: true, status: 'completed' });
  });

  it('nicepay 유상 캡처도 원장 TID로 자동 취소하고 검증 키로 완료한다', async () => {
    const deps = dependencies({
      loadContext: vi.fn(async () => context({
        payments: [{
          id: 'payment-1',
          provider: 'nicepay',
          status: 'paid',
          amount: 42000,
          paymentKey: PAYMENT_KEY,
          bankTransferRefundFiled: false,
        }],
      })),
      refundProviderPayment: vi.fn(async () => approvedRefund({ provider: 'nicepay' })),
    });

    await expect(reconcileOrderCancellation(
      { requestId: REQUEST_ID, actorId: ACTOR_ID },
      deps,
    )).resolves.toEqual({ ok: true, status: 'completed' });

    expect(deps.refundProviderPayment).toHaveBeenCalledWith({
      paymentId: 'payment-1',
      provider: 'nicepay',
      amount: 42000,
      reason: '엑스스퀘어 주문 취소',
      paymentKey: PAYMENT_KEY,
      requestId: REQUEST_ID,
    });
    expect(deps.completeRequest).toHaveBeenCalledWith({
      requestId: REQUEST_ID,
      actorId: ACTOR_ID,
      verifiedPaymentKeys: [PAYMENT_KEY],
    });
  });

  it('default nicepay 환불은 정기결제 binding 조회 없이 원장 키를 게이트웨이에 넘긴다', async () => {
    defaultMocks.payments = [{
      id: 'payment-1',
      provider: 'nicepay',
      status: 'paid',
      amount: 42000,
      payment_key: PAYMENT_KEY,
    }];
    defaultMocks.attempt = {
      id: '44444444-4444-4444-8444-444444444444',
      provider: 'nicepay', purpose: 'order', ref_id: ORDER_ID, amount: 42000, currency: 'KRW',
      idempotency_key: 'approved-order-attempt', provider_order_id: 'approved-order',
      provider_product_code: 'goods', expires_at: '2026-09-01T00:00:00.000Z',
    };
    defaultMocks.gatewayRefund.mockResolvedValue(approvedRefund({ provider: 'nicepay' }));

    await expect(reconcileOrderCancellation({
      requestId: REQUEST_ID, actorId: ACTOR_ID,
    })).resolves.toEqual({ ok: true, status: 'completed' });

    expect(defaultMocks.gatewayRefund).toHaveBeenCalledWith(expect.objectContaining({
      attempt: expect.objectContaining({ provider: 'nicepay' }),
      amount: 42000,
      providerPaymentKey: PAYMENT_KEY,
    }));
    expect((defaultMocks.rpc.mock.calls as Array<[string]>).map(([name]) => name)).not.toContain(
      'service_get_payment_gateway_binding',
    );
  });

  it('korpay 유상 캡처는 자동 취소 없이 수동 검토(수동 복구 seam 경로)로 승격한다', async () => {
    const deps = dependencies({
      loadContext: vi.fn(async () => context({
        payments: [{
          id: 'payment-1',
          provider: 'korpay',
          status: 'paid',
          amount: 42000,
          paymentKey: PAYMENT_KEY,
          bankTransferRefundFiled: false,
        }],
      })),
    });

    await expect(reconcileOrderCancellation(
      { requestId: REQUEST_ID, actorId: ACTOR_ID },
      deps,
    )).resolves.toEqual({ ok: false, code: 'provider_unavailable' });

    expect(deps.refundProviderPayment).not.toHaveBeenCalled();
    expect(deps.completeRequest).not.toHaveBeenCalled();
  });

  it('취소 거절·모호 결과는 게이트웨이 사유 코드를 그대로 needs_review 사유로 남긴다', async () => {
    const rejected = dependencies({
      refundProviderPayment: vi.fn(async () => approvedRefund({
        outcome: 'needs_review',
        reasonCode: 'provider_cancel_rejected',
        refundedAmount: undefined,
      })),
    });
    await expect(reconcileOrderCancellation(
      { requestId: REQUEST_ID, actorId: ACTOR_ID },
      rejected,
    )).resolves.toEqual({ ok: false, code: 'provider_cancel_rejected' });
    expect(rejected.completeRequest).not.toHaveBeenCalled();
    expect(rejected.markNeedsReview).toHaveBeenCalledWith({
      requestId: REQUEST_ID,
      actorId: ACTOR_ID,
      code: 'provider_cancel_rejected',
    });

    const ambiguous = dependencies({
      refundProviderPayment: vi.fn(async () => approvedRefund({
        outcome: 'unknown',
        reasonCode: 'provider_cancel_ambiguous',
        refundedAmount: undefined,
      })),
    });
    await expect(reconcileOrderCancellation(
      { requestId: REQUEST_ID, actorId: ACTOR_ID },
      ambiguous,
    )).resolves.toEqual({ ok: false, code: 'provider_cancel_ambiguous' });
    expect(ambiguous.completeRequest).not.toHaveBeenCalled();
  });

  it('상점 불일치·결제 대조 실패처럼 조치가 다른 사유를 하나로 뭉개지 않는다', async () => {
    // 2026-10-12 통합 리뷰 INT-4 — 운영자는 이 코드로 런북의 조치를 고른다.
    for (const reasonCode of [
      'provider_merchant_mismatch',
      'provider_identity_mismatch',
      'provider_refund_request_invalid',
      'provider_refund_amount_mismatch',
      'provider_payment_not_found',
      'provider_payment_not_refundable',
      'provider_configuration_error',
      'provider_cancellation_incomplete',
    ]) {
      const deps = dependencies({
        refundProviderPayment: vi.fn(async () => approvedRefund({
          outcome: 'needs_review',
          reasonCode,
          refundedAmount: undefined,
          evidence: { providerPaymentKey: PAYMENT_KEY, resultCode: 'DONE_merchant_mismatch' },
        })),
      });

      await expect(reconcileOrderCancellation(
        { requestId: REQUEST_ID, actorId: null },
        deps,
      ), reasonCode).resolves.toEqual({ ok: false, code: reasonCode });
      expect(deps.markNeedsReview, reasonCode).toHaveBeenCalledWith({
        requestId: REQUEST_ID,
        actorId: null,
        code: reasonCode,
      });
      expect(deps.completeRequest, reasonCode).not.toHaveBeenCalled();
    }
  });

  it('사유 코드가 없거나 형식 밖이면 provider 원문을 옮기지 않고 대체 코드로 남긴다', async () => {
    for (const [outcome, reasonCode, expected] of [
      ['needs_review', undefined, 'provider_cancel_failed'],
      ['needs_review', 'EXCEED_MAX_REFUND_AMOUNT', 'provider_cancel_failed'],
      ['needs_review', 'cancel_rejected', 'provider_cancel_failed'],
      ['needs_review', 'provider_', 'provider_cancel_failed'],
      ['needs_review', `provider_${'x'.repeat(56)}`, 'provider_cancel_failed'],
      ['declined', 'provider_Cancel Rejected', 'provider_cancel_failed'],
      ['unknown', undefined, 'provider_unavailable'],
      ['unknown', 'NETWORK_ERROR', 'provider_unavailable'],
    ] as const) {
      const deps = dependencies({
        refundProviderPayment: vi.fn(async () => approvedRefund({
          outcome,
          reasonCode,
          refundedAmount: undefined,
        })),
      });

      const label = `${outcome}:${String(reasonCode)}`;
      await expect(reconcileOrderCancellation(
        { requestId: REQUEST_ID, actorId: ACTOR_ID },
        deps,
      ), label).resolves.toEqual({ ok: false, code: expected });
      expect(deps.markNeedsReview, label).toHaveBeenCalledWith({
        requestId: REQUEST_ID,
        actorId: ACTOR_ID,
        code: expected,
      });
    }
  });

  it('default 경로는 보존한 사유 코드를 needs_review RPC에 그대로 싣는다', async () => {
    defaultMocks.attempt = {
      id: '44444444-4444-4444-8444-444444444444',
      provider: 'toss',
      purpose: 'order',
      ref_id: ORDER_ID,
      amount: 42000,
      currency: 'KRW',
      idempotency_key: 'attempt-idempotency-key',
      provider_order_id: 'provider-order-id',
      provider_product_code: 'provider-product-code',
      expires_at: '2026-10-12T00:10:00.000Z',
    };
    defaultMocks.gatewayRefund.mockResolvedValue(approvedRefund({
      outcome: 'needs_review',
      reasonCode: 'provider_merchant_mismatch',
      refundedAmount: undefined,
      evidence: { providerPaymentKey: PAYMENT_KEY, resultCode: 'DONE_merchant_mismatch' },
    }));

    await expect(reconcileOrderCancellation({
      requestId: REQUEST_ID,
      actorId: ACTOR_ID,
    })).resolves.toEqual({ ok: false, code: 'provider_merchant_mismatch' });

    expect(defaultMocks.gatewayRefund).toHaveBeenCalledTimes(1);
    expect(defaultMocks.rpc).toHaveBeenCalledWith('mark_order_cancellation_needs_review', {
      p_request_id: REQUEST_ID,
      p_actor_id: ACTOR_ID,
      p_error_code: 'provider_merchant_mismatch',
    });
    expect(defaultMocks.rpc).not.toHaveBeenCalledWith(
      'complete_order_cancellation_request',
      expect.anything(),
    );
  });

  it('approved여도 provider 증거 키가 로컬 원장 키와 다르면 완료 RPC를 부르지 않는다', async () => {
    const deps = dependencies({
      refundProviderPayment: vi.fn(async () => approvedRefund({
        evidence: { providerPaymentKey: 'other-provider-payment-key' },
      })),
    });

    await expect(reconcileOrderCancellation(
      { requestId: REQUEST_ID, actorId: ACTOR_ID },
      deps,
    )).resolves.toEqual({ ok: false, code: 'provider_mismatch' });

    expect(deps.completeRequest).not.toHaveBeenCalled();
    expect(deps.markNeedsReview).toHaveBeenCalledWith({
      requestId: REQUEST_ID,
      actorId: ACTOR_ID,
      code: 'provider_mismatch',
    });
  });

  it('approved에 provider 증거 키가 아예 없으면 일치의 근거가 없으므로 격리한다', async () => {
    for (const evidence of [undefined, { resultCode: 'CANCELED' }]) {
      const deps = dependencies({
        refundProviderPayment: vi.fn(async () => approvedRefund({ evidence })),
      });

      await expect(reconcileOrderCancellation(
        { requestId: REQUEST_ID, actorId: ACTOR_ID },
        deps,
      )).resolves.toEqual({ ok: false, code: 'provider_mismatch' });

      expect(deps.completeRequest).not.toHaveBeenCalled();
    }
  });

  it('계좌 송금으로 접수된 toss 결제는 취소 API를 발행하지 않고 격리한다', async () => {
    const deps = dependencies({
      loadContext: vi.fn(async () => context({
        payments: [{
          id: 'payment-1',
          provider: 'toss',
          status: 'paid',
          amount: 42000,
          paymentKey: PAYMENT_KEY,
          bankTransferRefundFiled: true,
        }],
      })),
    });

    await expect(reconcileOrderCancellation(
      { requestId: REQUEST_ID, actorId: ACTOR_ID },
      deps,
    )).resolves.toEqual({ ok: false, code: 'bank_transfer_refund_filed' });

    expect(deps.refundProviderPayment).not.toHaveBeenCalled();
    expect(deps.completeRequest).not.toHaveBeenCalled();
    expect(deps.markNeedsReview).toHaveBeenCalledWith({
      requestId: REQUEST_ID,
      actorId: ACTOR_ID,
      code: 'bank_transfer_refund_filed',
    });
  });

  it('default 조회는 환불 원장 수단을 함께 읽어 계좌 송금 접수를 컨텍스트에 싣는다', async () => {
    defaultMocks.refunds = [{ payment_id: 'payment-1', method: 'bank_transfer' }];

    await expect(reconcileOrderCancellation({
      requestId: REQUEST_ID,
      actorId: ACTOR_ID,
    })).resolves.toEqual({ ok: false, code: 'bank_transfer_refund_filed' });

    expect(defaultMocks.filters).toContainEqual({
      table: 'refunds',
      column: 'payment_id',
      value: ['payment-1'],
    });
    expect(defaultMocks.rpc).toHaveBeenCalledWith(
      'mark_order_cancellation_needs_review',
      expect.objectContaining({ p_error_code: 'bank_transfer_refund_filed' }),
    );
    expect(defaultMocks.rpc).not.toHaveBeenCalledWith(
      'complete_order_cancellation_request',
      expect.anything(),
    );
  });

  it('환불 원장이 pg_cancel이거나 수단 미기록이면 자동 취소 경로를 막지 않는다', async () => {
    for (const refunds of [
      [],
      [{ payment_id: 'payment-1', method: null }],
      [{ payment_id: 'payment-1', method: 'pg_cancel' }],
      // 다른 결제의 계좌 송금 기록은 이 결제를 막지 않는다.
      [{ payment_id: 'payment-2', method: 'bank_transfer' }],
    ]) {
      vi.clearAllMocks();
      defaultMocks.rpc.mockImplementation(async (name: string) => ({
        data: name === 'reconcile_expired_prepared_goods_cancellation'
          ? 'not_applicable'
          : name === 'assert_order_cancellation_reconciliation_allowed' ? 'allowed' : null,
        error: null,
      }));
      defaultMocks.refunds = refunds;

      // TOSS env가 없어 default refundProviderPayment는 throw한다 — 게이트를 통과해
      // 취소 발행까지 갔다는 뜻이다(bank_transfer_refund_filed가 아니다).
      await expect(reconcileOrderCancellation({
        requestId: REQUEST_ID,
        actorId: ACTOR_ID,
      })).resolves.toEqual({ ok: false, code: 'provider_unavailable' });
    }
  });

  it('approved여도 환불 금액이 캡처 금액과 다르면 완료하지 않는다', async () => {
    const deps = dependencies({
      refundProviderPayment: vi.fn(async () => approvedRefund({ refundedAmount: 41000 })),
    });

    await expect(reconcileOrderCancellation(
      { requestId: REQUEST_ID, actorId: ACTOR_ID },
      deps,
    )).resolves.toEqual({ ok: false, code: 'provider_cancel_failed' });

    expect(deps.completeRequest).not.toHaveBeenCalled();
  });

  it('refund 경로 자체가 throw하면(attempt 부재 등) 수동 검토로 승격하고 상세를 노출하지 않는다', async () => {
    const deps = dependencies({
      refundProviderPayment: vi.fn(async () => {
        throw new Error(`private detail ${PAYMENT_KEY}`);
      }),
    });

    const result = await reconcileOrderCancellation(
      { requestId: REQUEST_ID, actorId: ACTOR_ID },
      deps,
    );

    expect(result).toEqual({ ok: false, code: 'provider_unavailable' });
    expect(JSON.stringify(result)).not.toContain(PAYMENT_KEY);
  });

  it('로컬 terminal 결제에 payment key가 없으면 증거 불량으로 전환한다', async () => {
    const deps = dependencies({
      loadContext: vi.fn(async () => context({
        payments: [{
          id: 'payment-1',
          provider: 'toss',
          status: 'canceled',
          amount: 42000,
          paymentKey: null,
          bankTransferRefundFiled: false,
        }],
      })),
    });

    await expect(reconcileOrderCancellation(
      { requestId: REQUEST_ID, actorId: ACTOR_ID },
      deps,
    )).resolves.toEqual({ ok: false, code: 'payment_evidence_invalid' });

    expect(deps.refundProviderPayment).not.toHaveBeenCalled();
    expect(deps.completeRequest).not.toHaveBeenCalled();
  });

  it('failed 결제만 남은 주문은 no-capture terminal로 로컬 완료한다', async () => {
    const deps = dependencies({
      loadContext: vi.fn(async () => context({
        payments: [
          { id: 'payment-1', provider: 'toss', status: 'failed', amount: 39000, paymentKey: null, bankTransferRefundFiled: false },
        ],
      })),
    });

    await expect(reconcileOrderCancellation(
      { requestId: REQUEST_ID, actorId: ACTOR_ID },
      deps,
    )).resolves.toEqual({ ok: true, status: 'completed' });

    expect(deps.refundProviderPayment).not.toHaveBeenCalled();
    expect(deps.completeRequest).toHaveBeenCalledWith({
      requestId: REQUEST_ID,
      actorId: ACTOR_ID,
      verifiedPaymentKeys: [],
    });
  });

  it('failed 결제와 toss 캡처가 섞이면 캡처만 자동 취소하고 완료한다', async () => {
    const deps = dependencies({
      loadContext: vi.fn(async () => context({
        payments: [
          { id: 'payment-1', provider: 'toss', status: 'failed', amount: 39000, paymentKey: null, bankTransferRefundFiled: false },
          { id: 'payment-2', provider: 'toss', status: 'paid', amount: 42000, paymentKey: PAYMENT_KEY, bankTransferRefundFiled: false },
        ],
      })),
    });

    await expect(reconcileOrderCancellation(
      { requestId: REQUEST_ID, actorId: ACTOR_ID },
      deps,
    )).resolves.toEqual({ ok: true, status: 'completed' });

    expect(deps.refundProviderPayment).toHaveBeenCalledTimes(1);
    expect(deps.refundProviderPayment).toHaveBeenCalledWith({
      paymentId: 'payment-2',
      provider: 'toss',
      paymentKey: PAYMENT_KEY,
      amount: 42000,
      reason: '엑스스퀘어 주문 취소',
      requestId: REQUEST_ID,
    });
    expect(deps.completeRequest).toHaveBeenCalledWith(
      expect.objectContaining({ verifiedPaymentKeys: [PAYMENT_KEY] }),
    );
  });

  it('로컬 완료 RPC 실패는 needs_review로 남기고 안전한 코드만 반환한다', async () => {
    const deps = dependencies({
      loadContext: vi.fn(async () => context({ payments: [] })),
      completeRequest: vi.fn(async () => {
        throw new Error(`failed for ${PAYMENT_KEY}`);
      }),
    });

    const result = await reconcileOrderCancellation(
      { requestId: REQUEST_ID, actorId: ACTOR_ID },
      deps,
    );

    expect(result).toEqual({ ok: false, code: 'local_finalize_failed' });
    expect(JSON.stringify(result)).not.toContain(PAYMENT_KEY);
    expect(deps.markNeedsReview).toHaveBeenCalledWith({
      requestId: REQUEST_ID,
      actorId: ACTOR_ID,
      code: 'local_finalize_failed',
    });
  });
});
