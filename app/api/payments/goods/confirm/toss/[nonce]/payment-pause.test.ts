import { describe, expect, it, vi } from 'vitest';
import type { PaymentGateway } from '@/lib/payments/gateway';
import { createGoodsPaymentCheckout } from '@/lib/payments/goods-checkout';
import { createGoodsPaymentAttemptRepository } from '@/lib/payments/goods-checkout.server';
/* route 모듈이 끌고 오는 운영 조립(환경 변수·결제사 키)은 이 시험과 무관하다 — 핸들러 공장만 쓴다. */
vi.mock('@/lib/payments/goods-checkout-availability', () => ({ goodsPaymentConfirmationAvailable: () => true }));
vi.mock('@/lib/payments/goods-checkout.runtime.server', () => ({ createRuntimeGoodsPaymentCheckout: () => { throw new Error('not used'); } }));
import { createTossGoodsPaymentConfirmHandler } from './route';

/*
 * 결제 일시정지 중에 결제창에서 돌아온 고객(migration 20261201130000).
 *
 * 승인 라우트 → 결제 조립(createGoodsPaymentCheckout) → 저장소(claim RPC)를 실제 코드로 잇고, DB와 결제사만 대역으로 둔다.
 * DB 대역은 정지 중 claim_goods_payment_attempt가 실제로 돌려주는 응답(같은 트랜잭션에서 시도를 canceled로 닫은 종결 응답 —
 * supabase/tests/payment_pause_switch.sql이 고정)을 그대로 돌려준다.
 */

const NONCE = 'opaque-toss-callback-nonce-000000000712';
const PROVIDER_ORDER_ID = 'O30000000000040008000000000000712';
const ATTEMPT_ID = '30000000-0000-4000-8000-000000000712';
const ORDER_ID = '20000000-0000-4000-8000-000000000712';

const attemptRow = {
  id: ATTEMPT_ID, provider: 'toss', purpose: 'order', ref_id: ORDER_ID, amount: 31000, currency: 'KRW',
  idempotency_key: `goods:${ORDER_ID}`, provider_order_id: PROVIDER_ORDER_ID, provider_product_code: 'P30000000000040008000000000000712',
  expires_at: '2099-12-02T02:30:00.000Z',
};

function harness(claimResponse: unknown) {
  const rpc = vi.fn(async (name: string) => {
    if (name === 'claim_goods_payment_attempt') return { data: claimResponse, error: null };
    if (name === 'finalize_goods_payment_attempt') return { data: 'approved', error: null };
    return { data: null, error: { message: `unexpected rpc ${name}` } };
  });
  const gateway = {
    prepare: vi.fn(),
    confirm: vi.fn(async () => ({
      attemptId: ATTEMPT_ID, provider: 'toss' as const, outcome: 'approved' as const,
      evidence: { providerPaymentKey: 'tviva20261202000000abcDEF123456712' },
    })),
    reconcile: vi.fn(),
    refund: vi.fn(),
  };
  const onApproved = vi.fn();
  const handler = createTossGoodsPaymentConfirmHandler({
    confirmationAvailable: () => true,
    createCheckout: () => createGoodsPaymentCheckout({
      provider: 'toss',
      gateway: gateway as unknown as PaymentGateway,
      repository: createGoodsPaymentAttemptRepository({ rpc }),
      onApproved,
    }),
  });
  const params = new URLSearchParams({ paymentType: 'NORMAL', orderId: PROVIDER_ORDER_ID, paymentKey: 'tviva20261202000000abcDEF123456712', amount: '31000' });
  const call = () => handler(
    new Request(`https://icons.example/api/payments/goods/confirm/toss/${NONCE}?${params}`, { method: 'GET' }),
    { params: Promise.resolve({ nonce: NONCE }) },
  );
  return { call, rpc, gateway, onApproved };
}

describe('결제 일시정지 중의 토스 승인 콜백', () => {
  it('DB가 시도를 결제 없음으로 닫으면 결제사 승인 API를 한 번도 부르지 않고 실패 안내로 보낸다', async () => {
    const { call, rpc, gateway, onApproved } = harness({ claim_status: 'terminal', attempt: attemptRow, outcome: 'canceled' });

    const response = await call();

    expect(gateway.confirm).not.toHaveBeenCalled();
    expect(gateway.reconcile).not.toHaveBeenCalled();
    /* 시도는 DB가 claim 안에서 이미 닫았다 — 서버가 따로 확정(finalize)을 부르지 않는다. */
    expect(rpc.mock.calls.map(([name]) => name)).toEqual(['claim_goods_payment_attempt']);
    expect(onApproved).not.toHaveBeenCalled();
    expect(response.status).toBe(303);
    /* 승인하지 않은 결제는 결제사가 만료시켜 자동 취소된다 — 실패가 아니라 그 사실을 안내한다(20261202130000). */
    expect(response.headers.get('location')).toBe('/orders?payment=closed');
  });

  it('같은 콜백이 다시 와도 결제사를 부르지 않는다', async () => {
    const { call, gateway } = harness({ claim_status: 'terminal', attempt: attemptRow, outcome: 'canceled' });
    await call();
    const again = await call();
    expect(gateway.confirm).not.toHaveBeenCalled();
    expect(again.headers.get('location')).toBe('/orders?payment=closed');
  });

  /* 대조군: 정지가 아니면 같은 조립이 결제사 승인을 부르고 DB 확정까지 간다 — 위 0회가 조립 문제로 생긴 것이 아님을 보인다. */
  it('정지가 아닐 때는 같은 경로가 결제사 승인을 한 번 부른다', async () => {
    const { call, rpc, gateway } = harness({ claim_status: 'claimed', attempt: attemptRow });

    const response = await call();

    expect(gateway.confirm).toHaveBeenCalledTimes(1);
    expect(rpc.mock.calls.map(([name]) => name)).toEqual(['claim_goods_payment_attempt', 'finalize_goods_payment_attempt']);
    expect(response.headers.get('location')).toBe(`/orders/${ORDER_ID}/complete`);
  });
});
