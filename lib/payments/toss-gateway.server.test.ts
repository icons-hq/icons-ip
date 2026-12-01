import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PaymentAttempt } from './gateway';
import { createTossPaymentGateway } from './toss-gateway.server';

const CLIENT_KEY = 'test_gck_iconsdocs00000000000001';
const SECRET_KEY = 'test_gsk_iconsdocs00000000000001';
const SITE_URL = 'https://iconsip.com';
const NOW = new Date('2026-09-01T00:00:00Z');

const ATTEMPT: PaymentAttempt = {
  id: '11111111-2222-4333-8444-555555555555',
  provider: 'toss',
  purpose: 'order',
  refId: '99999999-8888-4777-a666-555555555555',
  amount: 42_000,
  currency: 'KRW',
  idempotencyKey: 'attempt-idem-1',
  providerOrderId: 'O0123456789abcdef0123456789abcdef',
  providerProductCode: 'P0123456789abcdef0123456789abcdef',
  expiresAt: '2026-09-01T00:10:00.000Z',
};

const TICKET_ATTEMPT: PaymentAttempt = {
  ...ATTEMPT,
  purpose: 'ticket',
  providerOrderId: 'T0123456789abcdef0123456789abcdef',
};

const PAYMENT_KEY = 'tviva20260901000000abcDEF123456789';

// 우리 상점아이디(MID) — 결제 UI 바인딩이 켜지면 어댑터는 키 모드에 맞는 허용 MID
// (toss-config.mjs)의 결제만 판정 근거로 쓴다. 이 파일의 기본 게이트웨이는 바인딩(ICONS)이 켜진
// 테스트 키라 Payment.mId는 테스트 모드 MID(`t` + 라이브 MID)다 — 2026-10-12 결제 어드민
// 실측(테스트 모드 MID에 `t` 접두사). 바인딩이 꺼진 지금 동작은 '결제 UI 바인딩 꺼짐' 절이 고정한다.
const MERCHANT_ID = 'ticonsi0xvd';
const LIVE_MERCHANT_ID = 'iconsi0xvd';
// 해외카드(원화 인증) MID — 허용 목록에만 있고 이 MID로 들어가는 결제 진입은 없다.
const OVERSEAS_MERCHANT_ID = 'ticonsi8sr4';
const LIVE_OVERSEAS_MERCHANT_ID = 'iconsi8sr4';
const LIVE_CLIENT_KEY = 'live_gck_iconsdocs00000000000001';
const LIVE_SECRET_KEY = 'live_gsk_iconsdocs00000000000001';
const ICONS_BINDING = { variantKey: 'ICONS' } as const;

function donePayment(overrides: Record<string, unknown> = {}) {
  return {
    mId: MERCHANT_ID,
    paymentKey: PAYMENT_KEY,
    orderId: ATTEMPT.providerOrderId,
    orderName: '엑스스퀘어 상품 주문',
    status: 'DONE',
    currency: 'KRW',
    totalAmount: ATTEMPT.amount,
    balanceAmount: ATTEMPT.amount,
    lastTransactionKey: 'B7103F204998813B889C77C043D09502',
    method: '카드',
    card: { number: '48902300****406*', approveNo: '00000000' },
    easyPay: null,
    approvedAt: '2026-09-01T09:00:21+09:00',
    ...overrides,
  };
}

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function gateway(overrides: {
  fetch?: typeof fetch;
  now?: () => Date;
  clientKey?: string;
  secretKey?: string;
  confirmTimeoutMs?: number;
  requestTimeoutMs?: number;
  retryDelayMs?: number;
  wait?: (ms: number) => Promise<void>;
  /** 기본은 ICONS 결제 UI 바인딩. null이면 바인딩 꺼짐(지금 동작). */
  merchantBinding?: { variantKey: string; additionalMerchantIds?: string[] } | null;
  /** 가상계좌 새 발급 운영 스위치(ADR-0049). 기본 꺼짐. */
  virtualAccountEnabled?: boolean;
} = {}) {
  const fetchImpl = overrides.fetch ?? (vi.fn() as unknown as typeof fetch);
  return {
    gateway: createTossPaymentGateway({
      clientKey: overrides.clientKey ?? CLIENT_KEY,
      secretKey: overrides.secretKey ?? SECRET_KEY,
      siteUrl: SITE_URL,
      fetch: fetchImpl,
      merchantBinding: overrides.merchantBinding === undefined ? ICONS_BINDING : overrides.merchantBinding,
      virtualAccountEnabled: overrides.virtualAccountEnabled ?? false,
      now: overrides.now ?? (() => NOW),
      ...(overrides.confirmTimeoutMs !== undefined
        ? { confirmTimeoutMs: overrides.confirmTimeoutMs }
        : {}),
      ...(overrides.requestTimeoutMs !== undefined
        ? { requestTimeoutMs: overrides.requestTimeoutMs }
        : {}),
      ...(overrides.retryDelayMs !== undefined ? { retryDelayMs: overrides.retryDelayMs } : {}),
      ...(overrides.wait ? { wait: overrides.wait } : {}),
    }),
    fetchImpl: fetchImpl as ReturnType<typeof vi.fn>,
  };
}

/** 대기를 실제로 하지 않고 요청된 ms만 기록하는 wait — 409 재요청 테스트 주입용. */
function recordingWait() {
  const waits: number[] = [];
  return { waits, wait: async (ms: number) => { waits.push(ms); } };
}

/**
 * 응답을 주지 않고 매달려 있다가 abort 신호에만 reject하는 fetch. `respond`가
 * Response를 돌려주는 호출 순번은 즉시 그 응답으로 끝난다 — 시한 판정을 fake
 * timers로 결정적으로 검증하기 위한 도구다.
 */
function hangingFetch(respond: (call: number) => Response | undefined = () => undefined) {
  const signals: AbortSignal[] = [];
  const fetchImpl = vi.fn((_url: string, init?: RequestInit) => {
    const signal = init?.signal as AbortSignal;
    signals.push(signal);
    const response = respond(signals.length);
    if (response) return Promise.resolve(response);
    return new Promise<Response>((_resolve, reject) => {
      signal.addEventListener(
        'abort',
        () => reject(new DOMException('aborted', 'AbortError')),
        { once: true },
      );
    });
  });
  return { fetchImpl: fetchImpl as unknown as typeof fetch, signals };
}

async function confirmInput(
  payloadOverrides: Record<string, unknown> = {},
  attempt = ATTEMPT,
  // callback nonce는 시크릿 키 HMAC 파생이라 확인할 게이트웨이와 같은 키로 만든다.
  keys: {
    clientKey?: string;
    secretKey?: string;
    merchantBinding?: { variantKey: string; additionalMerchantIds?: string[] } | null;
  } = {},
) {
  const { gateway: prepareGateway } = gateway(keys);
  const prepared = await prepareGateway.prepare(attempt);
  return {
    attempt,
    idempotencyKey: `confirm:${attempt.id}`,
    providerOrderId: attempt.providerOrderId,
    callbackNonce: prepared.callbackNonce,
    providerPayload: {
      paymentKey: PAYMENT_KEY,
      orderId: attempt.providerOrderId,
      amount: String(attempt.amount),
      paymentType: 'NORMAL',
      ...payloadOverrides,
    },
  };
}

describe('TossPayments v2 gateway', () => {
  it('클라이언트·시크릿 키 형식이나 모드가 어긋나면 게이트웨이를 만들지 않는다', () => {
    expect(() => gateway({ clientKey: 'test_ck_wrongfamily000000000001' }))
      .toThrow('invalid_toss_configuration');
    expect(() => gateway({ secretKey: 'live_gsk_iconsdocs00000000000001' }))
      .toThrow('invalid_toss_configuration');
    expect(() => gateway({ secretKey: 'test_sk_legacyapikey000000000001' }))
      .toThrow('invalid_toss_configuration');
  });

  describe('prepare', () => {
    it('주문서형 위젯 payload를 만들고 nonce를 successUrl 경로에 싣는다', async () => {
      const { gateway: tossGateway, fetchImpl } = gateway();
      const prepared = await tossGateway.prepare(ATTEMPT);

      expect(fetchImpl).not.toHaveBeenCalled();
      expect(prepared.provider).toBe('toss');
      expect(prepared.attemptId).toBe(ATTEMPT.id);
      expect(prepared.expiresAt).toBe(ATTEMPT.expiresAt);
      expect(prepared.callbackNonce).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(prepared.action.kind).toBe('client_sdk');
      if (prepared.action.kind !== 'client_sdk') throw new Error('unreachable');
      expect(prepared.action.payload).toEqual({
        provider: 'toss',
        clientKey: CLIENT_KEY,
        customerKey: 'ANONYMOUS',
        // 결제의 MID를 정하는 ICONS 전용 결제 UI — 다른 서비스와 공유하는 DEFAULT로
        // 떨어지지 않게 명시한다(toss-config.mjs TOSS_WIDGET_VARIANT_KEY).
        variantKey: 'ICONS',
        orderId: ATTEMPT.providerOrderId,
        orderName: '엑스스퀘어 상품 주문',
        amount: ATTEMPT.amount,
        currency: 'KRW',
        successUrl: `${SITE_URL}/api/payments/goods/confirm/toss/${prepared.callbackNonce}`,
        // 실패 복귀는 실패한 그 주문 화면이다 — 평평한 '/checkout'은 pending
        // 주문이 둘 이상일 때 다른 주문으로 재시도를 유도한다.
        failUrl: `${SITE_URL}/checkout/${ATTEMPT.refId}`,
      });
    });

    it('티켓 attempt는 티켓 confirm 경로와 티켓 주문명을 쓴다', async () => {
      const { gateway: tossGateway } = gateway();
      const prepared = await tossGateway.prepare(TICKET_ATTEMPT);
      if (prepared.action.kind !== 'client_sdk') throw new Error('unreachable');
      expect(prepared.action.payload.orderName).toBe('엑스스퀘어 티켓 주문');
      expect(prepared.action.payload.successUrl).toBe(
        `${SITE_URL}/api/payments/tickets/confirm/toss/${prepared.callbackNonce}`,
      );
      expect(prepared.action.payload.failUrl).toBe(`${SITE_URL}/tickets`);
    });

    it('재-prepare는 바이트 안정적이다', async () => {
      const { gateway: tossGateway } = gateway();
      const first = await tossGateway.prepare(ATTEMPT);
      const second = await tossGateway.prepare(ATTEMPT);
      expect(second).toEqual(first);
    });

    it('시크릿 키와 내부 주문 식별자를 payload에 싣지 않는다', async () => {
      const { gateway: tossGateway } = gateway();
      const prepared = await tossGateway.prepare(ATTEMPT);
      expect(JSON.stringify(prepared)).not.toContain(SECRET_KEY);
      if (prepared.action.kind !== 'client_sdk') throw new Error('unreachable');
      // provider로 나가는 payload에는 내부 식별자가 없어야 한다 — attemptId는
      // PreparedCheckout 최상위 계약 필드라 검사 대상이 아니다.
      const { failUrl, ...providerFields } = prepared.action.payload;
      expect(JSON.stringify(providerFields)).not.toContain(ATTEMPT.refId);
      expect(JSON.stringify(providerFields)).not.toContain(ATTEMPT.id);
      // 굿즈 주문 refId만 예외다 — 실패를 그 주문 화면으로 돌려보내려면 복귀
      // 경로에 실을 수밖에 없다. 그 대신 다른 필드로는 새지 않는다.
      expect(failUrl).toBe(`${SITE_URL}/checkout/${ATTEMPT.refId}`);
      expect(failUrl).not.toContain(ATTEMPT.id);
    });

    it.each([
      ['korpay provider', { ...ATTEMPT, provider: 'korpay' as const }],
      ['100원 미만 금액', { ...ATTEMPT, amount: 99 }],
      ['원시 주문번호', { ...ATTEMPT, providerOrderId: ATTEMPT.refId }],
      ['purpose와 접두사 불일치', { ...ATTEMPT, providerOrderId: TICKET_ATTEMPT.providerOrderId }],
      /* refId는 failUrl 경로 세그먼트로 나간다 — 형식 밖 값이 URL에 실리면 안 된다. */
      ['UUID 밖 상품 refId', { ...ATTEMPT, refId: '../../evil' }],
      ['깨진 만료 시각', { ...ATTEMPT, expiresAt: 'not-a-date' }],
    ])('범위 밖 attempt를 거부한다: %s', async (_label, attempt) => {
      const { gateway: tossGateway } = gateway();
      await expect(tossGateway.prepare(attempt as PaymentAttempt))
        .rejects.toThrow('invalid_payment_attempt');
    });

    it('이미 만료된 attempt는 prepare를 거부한다', async () => {
      const { gateway: tossGateway } = gateway({
        now: () => new Date('2026-09-01T00:20:00Z'),
      });
      await expect(tossGateway.prepare(ATTEMPT)).rejects.toThrow('invalid_payment_attempt');
    });
  });

  describe('confirm', () => {
    it('승인 API를 서버 저장 금액·멱등키·Basic 인증으로 호출하고 approved를 돌려준다', async () => {
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(200, donePayment()));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });
      const input = await confirmInput();

      const outcome = await tossGateway.confirm(input);

      expect(fetchImpl).toHaveBeenCalledTimes(1);
      const [url, init] = fetchImpl.mock.calls[0]!;
      expect(url).toBe('https://api.tosspayments.com/v1/payments/confirm');
      expect(init.method).toBe('POST');
      expect(init.headers.authorization).toBe(
        `Basic ${Buffer.from(`${SECRET_KEY}:`, 'utf8').toString('base64')}`,
      );
      expect(init.headers['idempotency-key']).toBe(`confirm:${ATTEMPT.id}`);
      expect(init.headers['content-type']).toBe('application/json');
      expect(JSON.parse(init.body)).toEqual({
        paymentKey: PAYMENT_KEY,
        orderId: ATTEMPT.providerOrderId,
        amount: ATTEMPT.amount,
      });

      expect(outcome.outcome).toBe('approved');
      expect(outcome.reasonCode).toBe('provider_approved');
      expect(outcome.evidence).toEqual({
        providerPaymentKey: PAYMENT_KEY,
        providerTransactionId: 'B7103F204998813B889C77C043D09502',
        providerApprovalReference: '00000000',
        resultCode: 'DONE',
        paymentMethod: '카드',
        maskedPaymentMethod: '48902300****406*',
        approvedAt: new Date('2026-09-01T09:00:21+09:00').toISOString(),
      });
    });

    it('간편결제 승인은 간편결제사 표시를 증거로 남긴다', async () => {
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(200, donePayment({
        method: '간편결제',
        card: null,
        easyPay: { provider: '토스페이', amount: ATTEMPT.amount, discountAmount: 0 },
      })));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.confirm(await confirmInput());

      expect(outcome.outcome).toBe('approved');
      expect(outcome.evidence?.paymentMethod).toBe('간편결제');
      expect(outcome.evidence?.maskedPaymentMethod).toBe('토스페이');
    });

    // T3-F02: 승인 API를 부르기 전 검증 실패는 돈이 움직이지 않았으므로 확인 필요가 아니라 결제 없음으로 닫는다.
    it('successUrl 금액이 서버 저장 금액과 다르면 승인 API를 호출하지 않고 결제 없음(declined)으로 닫는다', async () => {
      const fetchImpl = vi.fn();
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });
      const input = await confirmInput({ amount: String(ATTEMPT.amount - 1) });

      const outcome = await tossGateway.confirm(input);

      expect(fetchImpl).not.toHaveBeenCalled();
      expect(outcome.outcome).toBe('declined');
      expect(outcome.reasonCode).toBe('provider_amount_mismatch');
      // 결제사를 부르지 않았으니 결제사 증거도 없다.
      expect(outcome.evidence).toBeUndefined();
    });

    it('콜백 본문이 객체가 아니면 승인 API를 호출하지 않고 결제 없음(declined)으로 닫는다', async () => {
      const fetchImpl = vi.fn();
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });
      const input = { ...(await confirmInput()), providerPayload: 'paymentKey=x' as unknown as Record<string, unknown> };

      const outcome = await tossGateway.confirm(input);

      expect(fetchImpl).not.toHaveBeenCalled();
      expect(outcome.outcome).toBe('declined');
      expect(outcome.reasonCode).toBe('provider_invalid_callback');
    });

    it.each([
      ['nonce 불일치', { callbackNonce: 'A'.repeat(43) }],
      ['providerOrderId 불일치', { providerOrderId: TICKET_ATTEMPT.providerOrderId }],
    ])('콜백 identity가 어긋나면 네트워크에 닿지 않는다: %s', async (_label, override) => {
      const fetchImpl = vi.fn();
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });
      const input = { ...(await confirmInput()), ...override };

      const outcome = await tossGateway.confirm(input);

      expect(fetchImpl).not.toHaveBeenCalled();
      expect(outcome.outcome).toBe('declined');
      expect(outcome.reasonCode).toBe('provider_identity_mismatch');
    });

    it('payload orderId가 attempt와 다르면 네트워크에 닿지 않는다', async () => {
      const fetchImpl = vi.fn();
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });
      const input = await confirmInput({ orderId: TICKET_ATTEMPT.providerOrderId });

      const outcome = await tossGateway.confirm(input);

      expect(fetchImpl).not.toHaveBeenCalled();
      expect(outcome.outcome).toBe('declined');
      expect(outcome.reasonCode).toBe('provider_identity_mismatch');
    });

    it('paymentKey가 계약 형식을 벗어나면 네트워크에 닿지 않는다', async () => {
      const fetchImpl = vi.fn();
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });
      const input = await confirmInput({ paymentKey: 'p'.repeat(201) });

      const outcome = await tossGateway.confirm(input);

      expect(fetchImpl).not.toHaveBeenCalled();
      expect(outcome.outcome).toBe('declined');
      expect(outcome.reasonCode).toBe('provider_invalid_callback');
    });

    it('승인 응답의 결제 identity가 다르면 needs_review로 격리한다 — 승인 API를 부른 뒤의 불일치는 닫지 않는다', async () => {
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(200, donePayment({
        totalAmount: ATTEMPT.amount + 1,
      })));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.confirm(await confirmInput());

      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(outcome.outcome).toBe('needs_review');
      expect(outcome.reasonCode).toBe('provider_identity_mismatch');
    });

    it('결제 UI 바인딩이 없으면 승인 200이 DONE이어도 결제수단이 가상계좌면 approved가 아니라 needs_review다 — 입금 뒤라 취소 API도 호출하지 않는다', async () => {
      // 가상계좌 입금 대기는 결제 UI 바인딩(ICONS) 위에서만 다룬다(ADR-0049). 바인딩 없는 배포에서는
      // identity가 맞아도 가상계좌 판매를 approved로 성립시키지 않고, 입금 뒤 취소는 환불 계좌가 필요하므로
      // 취소도 발행하지 않는다.
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(200, donePayment({
        method: '가상계좌',
        card: null,
        virtualAccount: { accountNumber: 'X1234567890', bankCode: '20', dueDate: '2026-09-02T00:00:00+09:00' },
      })));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch, merchantBinding: null });

      const outcome = await tossGateway.confirm(await confirmInput({}, ATTEMPT, { merchantBinding: null }));

      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(outcome.outcome).toBe('needs_review');
      expect(outcome.reasonCode).toBe('provider_method_not_allowed');
      expect(outcome.evidence).toEqual({
        providerPaymentKey: PAYMENT_KEY,
        resultCode: 'DONE_virtual_account',
        paymentMethod: '가상계좌',
      });
    });

    it('카드사 거절은 조회 없이 declined로 종결한다', async () => {
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(403, {
        code: 'REJECT_CARD_COMPANY',
        message: '결제 승인이 거절되었습니다.',
      }));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.confirm(await confirmInput());

      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(outcome.outcome).toBe('declined');
      expect(outcome.reasonCode).toBe('provider_declined');
      expect(outcome.evidence?.resultCode).toBe('REJECT_CARD_COMPANY');
    });

    it('한도초과·잔액부족(REJECT_CARD_PAYMENT)은 조회 없이 declined로 종결한다', async () => {
      // 문서 11의 승인 API 에러 재현 예시 코드 — 문서 59 표에는 빠져 있다.
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(400, {
        code: 'REJECT_CARD_PAYMENT',
        message: '한도초과 혹은 잔액부족으로 결제에 실패했습니다.',
      }));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.confirm(await confirmInput());

      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(outcome.outcome).toBe('declined');
      expect(outcome.reasonCode).toBe('provider_declined');
      expect(outcome.evidence).toEqual({
        providerPaymentKey: PAYMENT_KEY,
        resultCode: 'REJECT_CARD_PAYMENT',
      });
    });

    describe('미지 4xx 코드', () => {
      const unknownFailure = () => jsonResponse(400, {
        code: 'SOME_NEW_CODE',
        message: '표에 없는 새 실패 코드',
      });
      const notFound = () => jsonResponse(404, {
        code: 'NOT_FOUND_PAYMENT',
        message: '존재하지 않는 결제 입니다.',
      });

      it('조회 404는 승인 불성립 확정이다 — 원 코드를 resultCode로 보존한 declined', async () => {
        const fetchImpl = vi.fn()
          .mockResolvedValueOnce(unknownFailure())
          .mockResolvedValueOnce(notFound());
        const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

        const outcome = await tossGateway.confirm(await confirmInput());

        expect(fetchImpl).toHaveBeenCalledTimes(2);
        expect(fetchImpl.mock.calls[1]![1].method).toBe('GET');
        expect(outcome.outcome).toBe('declined');
        expect(outcome.reasonCode).toBe('provider_declined');
        expect(outcome.evidence).toEqual({
          providerPaymentKey: PAYMENT_KEY,
          resultCode: 'SOME_NEW_CODE',
        });
      });

      it('조회가 DONE이면 승인으로 읽는다 — 4xx 본문을 믿지 않는다', async () => {
        const fetchImpl = vi.fn()
          .mockResolvedValueOnce(unknownFailure())
          .mockResolvedValueOnce(jsonResponse(200, donePayment()));
        const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

        const outcome = await tossGateway.confirm(await confirmInput());

        expect(outcome.outcome).toBe('approved');
        expect(outcome.reasonCode).toBe('provider_approved_after_recheck');
      });

      it('5xx 뒤 조회 404는 여전히 unknown이다(회귀) — 승인이 뒤늦게 성립할 수 있다', async () => {
        const fetchImpl = vi.fn()
          .mockResolvedValueOnce(jsonResponse(500, {
            code: 'FAILED_INTERNAL_SYSTEM_PROCESSING',
            message: '내부 시스템 처리 작업이 실패했습니다.',
          }))
          .mockResolvedValueOnce(notFound());
        const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

        const outcome = await tossGateway.confirm(await confirmInput());

        expect(outcome.outcome).toBe('unknown');
        expect(outcome.reasonCode).toBe('provider_inquiry_not_found');
      });

      it('4xx인데 본문에 code가 없으면 조회 404를 unknown으로 남긴다(회귀)', async () => {
        const fetchImpl = vi.fn()
          .mockResolvedValueOnce(jsonResponse(400, { message: 'code 없는 본문' }))
          .mockResolvedValueOnce(notFound());
        const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

        const outcome = await tossGateway.confirm(await confirmInput());

        expect(outcome.outcome).toBe('unknown');
        expect(outcome.reasonCode).toBe('provider_inquiry_not_found');
      });

      it('4xx 본문이 JSON이 아니면 조회 404를 unknown으로 남긴다(회귀)', async () => {
        const fetchImpl = vi.fn()
          .mockResolvedValueOnce(new Response('<html>bad gateway</html>', { status: 400 }))
          .mockResolvedValueOnce(notFound());
        const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

        const outcome = await tossGateway.confirm(await confirmInput());

        expect(outcome.outcome).toBe('unknown');
        expect(outcome.reasonCode).toBe('provider_inquiry_not_found');
      });
    });

    describe('가상계좌(WAITING_FOR_DEPOSIT) 가드', () => {
      const waitingForDeposit = (overrides: Record<string, unknown> = {}) => donePayment({
        status: 'WAITING_FOR_DEPOSIT',
        method: '가상계좌',
        card: null,
        approvedAt: null,
        virtualAccount: { accountNumber: 'X1234567890', bankCode: '20', dueDate: '2026-09-02T00:00:00+09:00' },
        ...overrides,
      });
      const canceledBeforeDeposit = () => donePayment({
        status: 'CANCELED',
        method: '가상계좌',
        card: null,
        approvedAt: null,
        balanceAmount: 0,
      });
      const CANCEL_URL = `https://api.tosspayments.com/v1/payments/${PAYMENT_KEY}/cancel`;

      it('승인 200이 WAITING_FOR_DEPOSIT이면 즉시 전액 취소하고 declined로 닫는다', async () => {
        const fetchImpl = vi.fn()
          .mockResolvedValueOnce(jsonResponse(200, waitingForDeposit()))
          .mockResolvedValueOnce(jsonResponse(200, canceledBeforeDeposit()));
        const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

        const outcome = await tossGateway.confirm(await confirmInput());

        expect(fetchImpl).toHaveBeenCalledTimes(2);
        const [cancelUrl, cancelInit] = fetchImpl.mock.calls[1]!;
        expect(cancelUrl).toBe(CANCEL_URL);
        expect(cancelInit.method).toBe('POST');
        expect(cancelInit.headers['idempotency-key']).toBe(`cancel-unsupported:${ATTEMPT.id}`);
        const cancelBody = JSON.parse(cancelInit.body);
        // cancelReason만 싣는다 — cancelAmount 없음 = 전액, refundReceiveAccount 없음 =
        // 입금 전이라 환불할 금액이 없다(문서 127).
        expect(cancelBody).toEqual({ cancelReason: '지원하지 않는 결제수단(가상계좌)' });
        expect(cancelBody).not.toHaveProperty('cancelAmount');
        expect(cancelBody).not.toHaveProperty('refundReceiveAccount');
        expect(outcome.outcome).toBe('declined');
        expect(outcome.reasonCode).toBe('provider_method_not_allowed');
        expect(outcome.evidence).toEqual({
          providerPaymentKey: PAYMENT_KEY,
          resultCode: 'WAITING_FOR_DEPOSIT',
          paymentMethod: '가상계좌',
        });
      });

      it.each([
        ['취소 5xx', () => jsonResponse(500, { code: 'FAILED_INTERNAL_SYSTEM_PROCESSING', message: '내부 시스템 처리 작업이 실패했습니다.' })],
        ['취소 200인데 본문이 CANCELED가 아님', () => jsonResponse(200, waitingForDeposit())],
        ['취소 본문이 JSON이 아님', () => new Response('<html/>', { status: 502 })],
      ])('취소가 성립하지 않으면 needs_review로 격리한다 — 돈은 아직 움직이지 않았다: %s', async (_label, cancelResponse) => {
        const fetchImpl = vi.fn()
          .mockResolvedValueOnce(jsonResponse(200, waitingForDeposit()))
          .mockResolvedValueOnce(cancelResponse());
        const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

        const outcome = await tossGateway.confirm(await confirmInput());

        expect(fetchImpl).toHaveBeenCalledTimes(2);
        expect(outcome.outcome).toBe('needs_review');
        expect(outcome.reasonCode).toBe('provider_method_not_allowed');
        expect(outcome.evidence).toEqual({
          providerPaymentKey: PAYMENT_KEY,
          resultCode: 'WAITING_FOR_DEPOSIT',
          paymentMethod: '가상계좌',
        });
      });

      it('취소 네트워크 실패도 needs_review로 격리한다', async () => {
        const fetchImpl = vi.fn()
          .mockResolvedValueOnce(jsonResponse(200, waitingForDeposit()))
          .mockRejectedValueOnce(new Error('network down'));
        const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

        const outcome = await tossGateway.confirm(await confirmInput());

        expect(fetchImpl).toHaveBeenCalledTimes(2);
        expect(outcome.outcome).toBe('needs_review');
        expect(outcome.reasonCode).toBe('provider_method_not_allowed');
      });

      it('WAITING_FOR_DEPOSIT인데 결제 identity가 어긋나면 취소하지 않고 격리한다', async () => {
        const fetchImpl = vi.fn()
          .mockResolvedValueOnce(jsonResponse(200, waitingForDeposit({ totalAmount: ATTEMPT.amount + 1 })));
        const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

        const outcome = await tossGateway.confirm(await confirmInput());

        expect(fetchImpl).toHaveBeenCalledTimes(1);
        expect(outcome.outcome).toBe('needs_review');
        expect(outcome.reasonCode).toBe('provider_identity_mismatch');
      });

      it('confirm 재확인 조회가 WAITING_FOR_DEPOSIT을 돌려줘도 같은 가드가 적용된다', async () => {
        const fetchImpl = vi.fn()
          .mockResolvedValueOnce(jsonResponse(500, { code: 'COMMON_ERROR', message: '일시적인 오류' }))
          .mockResolvedValueOnce(jsonResponse(200, waitingForDeposit()))
          .mockResolvedValueOnce(jsonResponse(200, canceledBeforeDeposit()));
        const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

        const outcome = await tossGateway.confirm(await confirmInput());

        expect(fetchImpl).toHaveBeenCalledTimes(3);
        const [cancelUrl, cancelInit] = fetchImpl.mock.calls[2]!;
        expect(cancelUrl).toBe(CANCEL_URL);
        expect(cancelInit.headers['idempotency-key']).toBe(`cancel-unsupported:${ATTEMPT.id}`);
        expect(outcome.outcome).toBe('declined');
        expect(outcome.reasonCode).toBe('provider_method_not_allowed');
        expect(outcome.evidence?.resultCode).toBe('WAITING_FOR_DEPOSIT');
      });

      it('결제 UI 바인딩이 없으면 confirm 재확인 조회가 입금 뒤 DONE(가상계좌)을 돌려줘도 approved가 아니라 needs_review다', async () => {
        const fetchImpl = vi.fn()
          .mockResolvedValueOnce(jsonResponse(500, { code: 'COMMON_ERROR', message: '일시적인 오류' }))
          .mockResolvedValueOnce(jsonResponse(200, waitingForDeposit({
            status: 'DONE',
            approvedAt: '2026-09-01T09:00:21+09:00',
          })));
        const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch, merchantBinding: null });

        const outcome = await tossGateway.confirm(await confirmInput({}, ATTEMPT, { merchantBinding: null }));

        // 조회 1회뿐 — 입금 뒤 취소는 발행하지 않는다.
        expect(fetchImpl).toHaveBeenCalledTimes(2);
        expect(outcome.outcome).toBe('needs_review');
        expect(outcome.reasonCode).toBe('provider_method_not_allowed');
        expect(outcome.evidence).toEqual({
          providerPaymentKey: PAYMENT_KEY,
          resultCode: 'DONE_virtual_account',
          paymentMethod: '가상계좌',
        });
      });
    });

    it('구매자 결제창 이탈 코드는 canceled로 종결한다', async () => {
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(400, {
        code: 'PAY_PROCESS_CANCELED',
        message: '결제가 사용자에 의해 취소되었습니다.',
      }));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.confirm(await confirmInput());

      expect(outcome.outcome).toBe('canceled');
      expect(outcome.reasonCode).toBe('provider_user_canceled');
    });

    it('키 설정 오류는 needs_review로 격리한다', async () => {
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(401, {
        code: 'UNAUTHORIZED_KEY',
        message: '인증되지 않은 시크릿 키 혹은 클라이언트 키 입니다.',
      }));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.confirm(await confirmInput());

      expect(outcome.outcome).toBe('needs_review');
      expect(outcome.reasonCode).toBe('provider_configuration_error');
    });

    it('승인 시한 초과는 조회로 확인하고, 결제가 없으면 실패로 확정한다', async () => {
      const fetchImpl = vi.fn()
        .mockResolvedValueOnce(jsonResponse(404, {
          code: 'NOT_FOUND_PAYMENT_SESSION',
          message: '결제 시간이 만료되어 결제 진행 데이터가 존재하지 않습니다.',
        }))
        .mockResolvedValueOnce(jsonResponse(404, {
          code: 'NOT_FOUND_PAYMENT',
          message: '존재하지 않는 결제 입니다.',
        }));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.confirm(await confirmInput());

      expect(fetchImpl).toHaveBeenCalledTimes(2);
      const [inquiryUrl, inquiryInit] = fetchImpl.mock.calls[1]!;
      // 재확인은 콜백 paymentKey로 조회한다 — 주문서형 시크릿 키(gsk)에 명시된 조회다
      // (공식문서 122). orderId 조회에 기대지 않는다.
      expect(inquiryUrl).toBe(`https://api.tosspayments.com/v1/payments/${PAYMENT_KEY}`);
      expect(inquiryInit.method).toBe('GET');
      expect(outcome.outcome).toBe('declined');
      expect(outcome.reasonCode).toBe('provider_session_expired');
    });

    /*
     * 결정적 실패(승인 시한 초과 NOT_FOUND_PAYMENT_SESSION·표 밖 4xx) 뒤 paymentKey 조회가 그
     * 결제를 찾았더라도 승인되지 않은 상태(READY·IN_PROGRESS·ABORTED·EXPIRED)면 404와 같은
     * 실패 확정이다. orderId 재확인 시절에는 승인된 결제만 조회돼 이 경우가 404 → declined였다 —
     * unknown으로 남기면 승인이 성립할 수 없는 attempt가 만료 + 45분까지 재고·쿠폰을 잡는다.
     * 바인딩 꺼짐(지금 동작)과 켜짐에서 같다.
     */
    describe('결정적 실패 뒤 조회가 승인되지 않은 결제를 돌려줄 때', () => {
      const sessionExpired = () => jsonResponse(404, {
        code: 'NOT_FOUND_PAYMENT_SESSION',
        message: '결제 시간이 만료되어 결제 진행 데이터가 존재하지 않습니다.',
      });
      const unlistedFailure = () => jsonResponse(400, {
        code: 'SOME_NEW_CODE',
        message: '표에 없는 새 실패 코드',
      });

      describe.each([
        ['바인딩 꺼짐', null, 'tgsangwbzqu'],
        ['바인딩 켜짐', ICONS_BINDING, MERCHANT_ID],
      ] as const)('%s', (_label, merchantBinding, mId) => {
        const keys = { merchantBinding };

        it.each(['READY', 'IN_PROGRESS', 'ABORTED', 'EXPIRED'])(
          '승인 시한 초과 뒤 조회가 %s면 declined(provider_session_expired)다',
          async (status) => {
            const fetchImpl = vi.fn()
              .mockResolvedValueOnce(sessionExpired())
              .mockResolvedValueOnce(jsonResponse(200, donePayment({ mId, status })));
            const { gateway: tossGateway } = gateway({ ...keys, fetch: fetchImpl as unknown as typeof fetch });

            const outcome = await tossGateway.confirm(await confirmInput({}, ATTEMPT, keys));

            expect(fetchImpl).toHaveBeenCalledTimes(2);
            expect(outcome.outcome).toBe('declined');
            expect(outcome.reasonCode).toBe('provider_session_expired');
            expect(outcome.evidence).toBeUndefined();
          },
        );

        it.each(['READY', 'IN_PROGRESS', 'ABORTED', 'EXPIRED'])(
          '표 밖 4xx 뒤 조회가 %s면 원 코드·결제 키를 보존한 declined(provider_declined)다',
          async (status) => {
            const fetchImpl = vi.fn()
              .mockResolvedValueOnce(unlistedFailure())
              .mockResolvedValueOnce(jsonResponse(200, donePayment({ mId, status })));
            const { gateway: tossGateway } = gateway({ ...keys, fetch: fetchImpl as unknown as typeof fetch });

            const outcome = await tossGateway.confirm(await confirmInput({}, ATTEMPT, keys));

            expect(fetchImpl).toHaveBeenCalledTimes(2);
            expect(outcome.outcome).toBe('declined');
            expect(outcome.reasonCode).toBe('provider_declined');
            expect(outcome.evidence).toEqual({ providerPaymentKey: PAYMENT_KEY, resultCode: 'SOME_NEW_CODE' });
          },
        );

        it('결정적 실패 뒤라도 조회가 DONE이면 승인이다(회귀)', async () => {
          const fetchImpl = vi.fn()
            .mockResolvedValueOnce(unlistedFailure())
            .mockResolvedValueOnce(jsonResponse(200, donePayment({ mId })));
          const { gateway: tossGateway } = gateway({ ...keys, fetch: fetchImpl as unknown as typeof fetch });

          const outcome = await tossGateway.confirm(await confirmInput({}, ATTEMPT, keys));

          expect(outcome.outcome).toBe('approved');
          expect(outcome.reasonCode).toBe('provider_approved_after_recheck');
        });

        it('조회 결제가 다른 주문이면 실패로 닫지 않고 needs_review다', async () => {
          const fetchImpl = vi.fn()
            .mockResolvedValueOnce(sessionExpired())
            .mockResolvedValueOnce(jsonResponse(200, donePayment({
              mId,
              status: 'IN_PROGRESS',
              orderId: 'O99999999999999999999999999999999',
            })));
          const { gateway: tossGateway } = gateway({ ...keys, fetch: fetchImpl as unknown as typeof fetch });

          const outcome = await tossGateway.confirm(await confirmInput({}, ATTEMPT, keys));

          expect(outcome.outcome).toBe('needs_review');
          expect(outcome.reasonCode).toBe('provider_identity_mismatch');
        });

        it('5xx(승인이 뒤늦게 성립할 수 있는 경로) 뒤 IN_PROGRESS는 여전히 unknown이다', async () => {
          const fetchImpl = vi.fn()
            .mockResolvedValueOnce(jsonResponse(500, {
              code: 'FAILED_INTERNAL_SYSTEM_PROCESSING',
              message: '내부 시스템 처리 작업이 실패했습니다.',
            }))
            .mockResolvedValueOnce(jsonResponse(200, donePayment({ mId, status: 'IN_PROGRESS' })));
          const { gateway: tossGateway } = gateway({ ...keys, fetch: fetchImpl as unknown as typeof fetch });

          const outcome = await tossGateway.confirm(await confirmInput({}, ATTEMPT, keys));

          expect(outcome.outcome).toBe('unknown');
          expect(outcome.reasonCode).toBe('provider_payment_in_progress');
        });
      });

      it('바인딩이 켜졌는데 조회 결제가 다른 상점이면 실패로 닫지 않고 상점 불일치로 격리한다', async () => {
        const fetchImpl = vi.fn()
          .mockResolvedValueOnce(sessionExpired())
          .mockResolvedValueOnce(jsonResponse(200, donePayment({ mId: 'tgsangwbzqu', status: 'IN_PROGRESS' })));
        const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

        const outcome = await tossGateway.confirm(await confirmInput());

        expect(outcome.outcome).toBe('needs_review');
        expect(outcome.reasonCode).toBe('provider_merchant_mismatch');
      });
    });

    it('이미 처리됨(ALREADY_PROCESSED_PAYMENT) 신호는 재요청 없이 조회로 실상태에 수렴한다', async () => {
      const fetchImpl = vi.fn()
        .mockResolvedValueOnce(jsonResponse(400, {
          code: 'ALREADY_PROCESSED_PAYMENT',
          message: '이미 처리된 결제 입니다.',
        }))
        .mockResolvedValueOnce(jsonResponse(200, donePayment()));
      const { waits, wait } = recordingWait();
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch, wait });

      const outcome = await tossGateway.confirm(await confirmInput());

      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(fetchImpl.mock.calls[1]![1].method).toBe('GET');
      expect(waits).toEqual([]);
      expect(outcome.outcome).toBe('approved');
      expect(outcome.reasonCode).toBe('provider_approved_after_recheck');
      expect(outcome.evidence?.providerPaymentKey).toBe(PAYMENT_KEY);
    });

    describe('409 멱등 처리 중', () => {
      const processing = () => jsonResponse(409, {
        code: 'IDEMPOTENT_REQUEST_PROCESSING',
        message: '이전 멱등 요청이 처리중입니다.',
      });

      it('같은 멱등키로 정확히 1회 재요청하고 그 응답(200 DONE)을 approved로 읽는다', async () => {
        const fetchImpl = vi.fn()
          .mockResolvedValueOnce(processing())
          .mockResolvedValueOnce(jsonResponse(200, donePayment()));
        const { waits, wait } = recordingWait();
        const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch, wait });

        const outcome = await tossGateway.confirm(await confirmInput());

        expect(fetchImpl).toHaveBeenCalledTimes(2);
        const [firstUrl, firstInit] = fetchImpl.mock.calls[0]!;
        const [secondUrl, secondInit] = fetchImpl.mock.calls[1]!;
        expect(secondUrl).toBe(firstUrl);
        expect(secondInit.method).toBe('POST');
        expect(secondInit.headers['idempotency-key']).toBe(`confirm:${ATTEMPT.id}`);
        expect(secondInit.headers['idempotency-key']).toBe(firstInit.headers['idempotency-key']);
        expect(secondInit.body).toBe(firstInit.body);
        // 기본 대기 1초 뒤 재요청한다.
        expect(waits).toEqual([1_000]);
        expect(outcome.outcome).toBe('approved');
        expect(outcome.reasonCode).toBe('provider_approved');
        expect(outcome.evidence?.providerPaymentKey).toBe(PAYMENT_KEY);
      });

      it('재요청 응답도 첫 응답과 같은 분기로 읽는다 — 거절 코드면 조회 없이 declined', async () => {
        const fetchImpl = vi.fn()
          .mockResolvedValueOnce(processing())
          .mockResolvedValueOnce(jsonResponse(403, {
            code: 'REJECT_CARD_COMPANY',
            message: '결제 승인이 거절되었습니다.',
          }));
        const { wait } = recordingWait();
        const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch, wait });

        const outcome = await tossGateway.confirm(await confirmInput());

        expect(fetchImpl).toHaveBeenCalledTimes(2);
        expect(outcome.outcome).toBe('declined');
        expect(outcome.evidence?.resultCode).toBe('REJECT_CARD_COMPANY');
      });

      it('재요청도 409면 조회로 수렴한다(재요청은 1회뿐)', async () => {
        const fetchImpl = vi.fn()
          .mockResolvedValueOnce(processing())
          .mockResolvedValueOnce(processing())
          .mockResolvedValueOnce(jsonResponse(200, donePayment()));
        const { waits, wait } = recordingWait();
        const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch, wait });

        const outcome = await tossGateway.confirm(await confirmInput());

        expect(fetchImpl).toHaveBeenCalledTimes(3);
        const [inquiryUrl, inquiryInit] = fetchImpl.mock.calls[2]!;
        expect(inquiryUrl).toBe(`https://api.tosspayments.com/v1/payments/${PAYMENT_KEY}`);
        expect(inquiryInit.method).toBe('GET');
        expect(waits).toEqual([1_000]);
        expect(outcome.outcome).toBe('approved');
        expect(outcome.reasonCode).toBe('provider_approved_after_recheck');
      });

      it('재요청 중 네트워크 실패는 조회로 수렴한다', async () => {
        const fetchImpl = vi.fn()
          .mockResolvedValueOnce(processing())
          .mockRejectedValueOnce(new Error('network down'))
          .mockResolvedValueOnce(jsonResponse(404, {
            code: 'NOT_FOUND_PAYMENT',
            message: '존재하지 않는 결제 입니다.',
          }));
        const { wait } = recordingWait();
        const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch, wait });

        const outcome = await tossGateway.confirm(await confirmInput());

        expect(fetchImpl).toHaveBeenCalledTimes(3);
        expect(fetchImpl.mock.calls[2]![1].method).toBe('GET');
        expect(outcome.outcome).toBe('unknown');
        expect(outcome.reasonCode).toBe('provider_inquiry_not_found');
      });

      it('wait를 주입하지 않으면 실제로 retryDelayMs만큼 기다린 뒤 재요청한다', async () => {
        vi.useFakeTimers();
        try {
          const fetchImpl = vi.fn()
            .mockResolvedValueOnce(processing())
            .mockResolvedValueOnce(jsonResponse(200, donePayment()));
          const { gateway: tossGateway } = gateway({
            fetch: fetchImpl as unknown as typeof fetch,
            retryDelayMs: 500,
          });
          const input = await confirmInput();

          const pending = tossGateway.confirm(input);
          await vi.advanceTimersByTimeAsync(499);
          expect(fetchImpl).toHaveBeenCalledTimes(1);
          await vi.advanceTimersByTimeAsync(1);
          expect(fetchImpl).toHaveBeenCalledTimes(2);

          const outcome = await pending;
          expect(outcome.outcome).toBe('approved');
        } finally {
          vi.useRealTimers();
        }
      });

      it('retryDelayMs는 0~10초 밖이면 게이트웨이를 만들지 않는다', () => {
        expect(() => gateway({ retryDelayMs: -1 })).toThrow('invalid_toss_configuration');
        expect(() => gateway({ retryDelayMs: 10_001 })).toThrow('invalid_toss_configuration');
        expect(() => gateway({ retryDelayMs: 0 })).not.toThrow();
      });
    });

    it('서버 오류 후 조회가 진행 중 상태를 돌려주면 unknown으로 보존한다', async () => {
      const fetchImpl = vi.fn()
        .mockResolvedValueOnce(jsonResponse(500, {
          code: 'FAILED_INTERNAL_SYSTEM_PROCESSING',
          message: '내부 시스템 처리 작업이 실패했습니다.',
        }))
        .mockResolvedValueOnce(jsonResponse(200, donePayment({ status: 'IN_PROGRESS' })));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.confirm(await confirmInput());

      expect(outcome.outcome).toBe('unknown');
      expect(outcome.reasonCode).toBe('provider_payment_in_progress');
    });

    it('조회가 만료를 돌려주면 declined로 종결한다 — reconcile과 같은 라벨', async () => {
      // canceled는 전액 취소 검증(paymentFullyCanceled)을 통과했을 때만 쓴다. 환불
      // 재정합이 canceled를 "원거래 전액 취소 확인"으로 읽으므로, 미승인 만료를
      // canceled로 라벨링하면 원장이 취소 성공과 승인 불성립을 구분하지 못한다.
      const fetchImpl = vi.fn()
        .mockResolvedValueOnce(jsonResponse(500, { code: 'COMMON_ERROR', message: '일시적인 오류' }))
        .mockResolvedValueOnce(jsonResponse(200, donePayment({ status: 'EXPIRED' })));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.confirm(await confirmInput());

      expect(outcome.outcome).toBe('declined');
      expect(outcome.reasonCode).toBe('provider_payment_expired');
      expect(outcome.evidence).toEqual({ resultCode: 'EXPIRED' });
    });

    it('조회가 전액 취소면 canceled로 종결하고 조회 응답의 취소 증거를 싣는다 — reconcile과 같은 증거', async () => {
      // 증거의 providerPaymentKey는 provider가 "이 건을 취소했다"고 말한 결제의 식별자라
      // 호출자가 원장 payment_key와 대조할 값이다. 경로(재확인 조회 vs reconcile)에 따라
      // 같은 provider 상태의 증거가 달라지면 안 된다.
      const fetchImpl = vi.fn()
        .mockResolvedValueOnce(jsonResponse(500, { code: 'COMMON_ERROR', message: '일시적인 오류' }))
        .mockResolvedValueOnce(jsonResponse(200, donePayment({
          status: 'CANCELED',
          balanceAmount: 0,
          cancels: [{
            cancelAmount: ATTEMPT.amount,
            canceledAt: '2026-09-01T10:00:00+09:00',
            transactionKey: 'CANCELTX',
            cancelStatus: 'DONE',
          }],
        })));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.confirm(await confirmInput());

      expect(outcome.outcome).toBe('canceled');
      expect(outcome.reasonCode).toBe('provider_payment_canceled');
      expect(outcome.evidence).toEqual({
        providerPaymentKey: PAYMENT_KEY,
        providerTransactionId: 'CANCELTX',
        resultCode: 'CANCELED',
        approvedAt: new Date('2026-09-01T10:00:00+09:00').toISOString(),
      });
    });

    it('네트워크 실패 후 조회까지 실패하면 unknown으로 보존한다', async () => {
      const fetchImpl = vi.fn().mockRejectedValue(new Error('network down'));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.confirm(await confirmInput());

      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(outcome.outcome).toBe('unknown');
      expect(outcome.reasonCode).toBe('provider_unavailable');
    });

    it('서버 오류 후 조회가 403(FORBIDDEN_REQUEST)이면 설정 오류로 격리한다 — 일시 장애로 위장하지 않는다', async () => {
      const fetchImpl = vi.fn()
        .mockResolvedValueOnce(jsonResponse(500, {
          code: 'FAILED_INTERNAL_SYSTEM_PROCESSING',
          message: '내부 시스템 처리 작업이 실패했습니다.',
        }))
        .mockResolvedValueOnce(jsonResponse(403, {
          code: 'FORBIDDEN_REQUEST',
          message: '허용되지 않은 요청입니다.',
        }));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.confirm(await confirmInput());

      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(outcome.outcome).toBe('needs_review');
      expect(outcome.reasonCode).toBe('provider_configuration_error');
      expect(outcome.evidence).toEqual({ resultCode: 'FORBIDDEN_REQUEST' });
      expect(JSON.stringify(outcome)).not.toContain(SECRET_KEY);
    });

    it('서버 오류 후 조회가 403 FORBIDDEN_CONSECUTIVE_REQUEST면 unknown으로 보존한다 — 일시 403은 설정 오류가 아니다', async () => {
      // 문서 59: 403 FORBIDDEN_CONSECUTIVE_REQUEST "반복적인 요청은 허용되지 않습니다. 잠시 후
      // 다시 시도해주세요." — 키·상점 설정 축이 아니라 재시도로 풀리는 축이다.
      const fetchImpl = vi.fn()
        .mockResolvedValueOnce(jsonResponse(500, {
          code: 'FAILED_INTERNAL_SYSTEM_PROCESSING',
          message: '내부 시스템 처리 작업이 실패했습니다.',
        }))
        .mockResolvedValueOnce(jsonResponse(403, {
          code: 'FORBIDDEN_CONSECUTIVE_REQUEST',
          message: '반복적인 요청은 허용되지 않습니다. 잠시 후 다시 시도해주세요.',
        }));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.confirm(await confirmInput());

      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(outcome.outcome).toBe('unknown');
      expect(outcome.reasonCode).toBe('provider_unavailable');
      expect(outcome.evidence).toBeUndefined();
    });

    it('결과 어디에도 시크릿 키가 새지 않는다', async () => {
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(200, donePayment()));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.confirm(await confirmInput());

      expect(JSON.stringify(outcome)).not.toContain(SECRET_KEY);
    });
  });

  describe('시한', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('승인 POST는 8초를 넘겨도 abort되지 않고 25초에 abort된 뒤 조회로 수렴한다', async () => {
      vi.useFakeTimers();
      // 승인은 매달리고, 이어지는 조회(2번째 호출)는 즉시 404를 돌려준다.
      const { fetchImpl, signals } = hangingFetch((call) => (call === 2
        ? jsonResponse(404, { code: 'NOT_FOUND_PAYMENT', message: '존재하지 않는 결제 입니다.' })
        : undefined));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl });
      const input = await confirmInput();

      const pending = tossGateway.confirm(input);
      await vi.advanceTimersByTimeAsync(24_999);
      expect(signals).toHaveLength(1);
      expect(signals[0]!.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(signals[0]!.aborted).toBe(true);

      const outcome = await pending;
      expect(signals).toHaveLength(2);
      expect(outcome.outcome).toBe('unknown');
      expect(outcome.reasonCode).toBe('provider_inquiry_not_found');
    });

    it('조회 GET은 8초에 abort된다', async () => {
      vi.useFakeTimers();
      const { fetchImpl, signals } = hangingFetch();
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl });

      const pending = tossGateway.reconcile(ATTEMPT);
      await vi.advanceTimersByTimeAsync(7_999);
      expect(signals[0]!.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(signals[0]!.aborted).toBe(true);

      const outcome = await pending;
      expect(outcome.outcome).toBe('unknown');
      expect(outcome.reasonCode).toBe('provider_unavailable');
    });

    it('취소 POST도 8초에 abort되고 fresh 조회가 판정한다', async () => {
      vi.useFakeTimers();
      // 사전 조회(1)·사후 조회(3)는 DONE, 취소(2)는 매달린다.
      const { fetchImpl, signals } = hangingFetch((call) => (call === 2
        ? undefined
        : jsonResponse(200, donePayment())));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl });

      const pending = tossGateway.refund({
        attempt: ATTEMPT,
        idempotencyKey: `refund:${ATTEMPT.id}`,
        amount: ATTEMPT.amount,
        reason: '엑스스퀘어 주문 취소',
      });
      await vi.advanceTimersByTimeAsync(7_999);
      expect(signals).toHaveLength(2);
      expect(signals[1]!.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(signals[1]!.aborted).toBe(true);

      const outcome = await pending;
      expect(signals).toHaveLength(3);
      expect(outcome.outcome).toBe('unknown');
      expect(outcome.reasonCode).toBe('provider_cancel_ambiguous');
    });

    it('시한 옵션은 100ms~60초 밖이면 게이트웨이를 만들지 않는다', () => {
      expect(() => gateway({ confirmTimeoutMs: 60_001 })).toThrow('invalid_toss_configuration');
      expect(() => gateway({ confirmTimeoutMs: 99 })).toThrow('invalid_toss_configuration');
      expect(() => gateway({ requestTimeoutMs: 60_001 })).toThrow('invalid_toss_configuration');
      expect(() => gateway({ requestTimeoutMs: 99 })).toThrow('invalid_toss_configuration');
      expect(() => gateway({ confirmTimeoutMs: 25_000, requestTimeoutMs: 8_000 })).not.toThrow();
    });
  });

  describe('reconcile', () => {
    it('조회가 DONE이고 identity가 일치하면 approved로 종결한다', async () => {
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(200, donePayment()));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.reconcile(ATTEMPT);

      expect(fetchImpl).toHaveBeenCalledTimes(1);
      const [url, init] = fetchImpl.mock.calls[0]!;
      expect(url).toBe(
        `https://api.tosspayments.com/v1/payments/orders/${ATTEMPT.providerOrderId}`,
      );
      expect(init.method).toBe('GET');
      expect(outcome.outcome).toBe('approved');
      expect(outcome.reasonCode).toBe('provider_reconciled_approved');
      expect(outcome.evidence?.providerPaymentKey).toBe(PAYMENT_KEY);
    });

    it('조회가 DONE이어도 identity가 어긋나면 needs_review로 격리한다', async () => {
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(200, donePayment({
        orderId: TICKET_ATTEMPT.providerOrderId,
      })));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.reconcile(ATTEMPT);

      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(outcome.outcome).toBe('needs_review');
      expect(outcome.reasonCode).toBe('provider_identity_mismatch');
      expect(outcome.evidence).toBeUndefined();
    });

    it('결제 UI 바인딩이 없으면 조회가 DONE인데 결제수단이 가상계좌면 approved가 아니라 needs_review로 격리한다 — 입금 뒤라 취소 API를 호출하지 않는다', async () => {
      // 취소 실패로 needs_review에 남은 가상계좌 건은 재정합 대상이다(웹훅·내부 라우트).
      // 구매자가 입금해 DONE 웹훅이 오면 이 분기가 approved를 막아야 에스크로 미계약
      // 가상계좌 판매가 성립하지 않는다(문서 125 "WAITING_FOR_DEPOSIT →입금 완료→ DONE").
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(200, donePayment({
        method: '가상계좌',
        card: null,
        virtualAccount: { accountNumber: 'X1234567890', bankCode: '20', dueDate: '2026-09-02T00:00:00+09:00' },
      })));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch, merchantBinding: null });

      const outcome = await tossGateway.reconcile(ATTEMPT);

      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(fetchImpl.mock.calls[0]![1].method).toBe('GET');
      expect(outcome.outcome).toBe('needs_review');
      expect(outcome.reasonCode).toBe('provider_method_not_allowed');
      expect(outcome.evidence).toEqual({
        providerPaymentKey: PAYMENT_KEY,
        resultCode: 'DONE_virtual_account',
        paymentMethod: '가상계좌',
      });
    });

    it('method 없이 virtualAccount 객체만 있어도 가상계좌 DONE으로 본다', async () => {
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(200, donePayment({
        method: null,
        card: null,
        virtualAccount: { accountNumber: 'X1234567890', bankCode: '20' },
      })));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch, merchantBinding: null });

      const outcome = await tossGateway.reconcile(ATTEMPT);

      expect(outcome.outcome).toBe('needs_review');
      expect(outcome.reasonCode).toBe('provider_method_not_allowed');
      expect(outcome.evidence).toEqual({
        providerPaymentKey: PAYMENT_KEY,
        resultCode: 'DONE_virtual_account',
      });
    });

    it('전액 취소가 검증된 결제만 canceled를 돌려준다(환불 재정합 계약)', async () => {
      const fullyCanceled = donePayment({
        status: 'CANCELED',
        balanceAmount: 0,
        cancels: [{
          cancelAmount: ATTEMPT.amount,
          canceledAt: '2026-09-01T10:00:00+09:00',
          transactionKey: 'CANCELTX',
          cancelStatus: 'DONE',
        }],
      });
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(200, fullyCanceled));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.reconcile(ATTEMPT);

      expect(outcome.outcome).toBe('canceled');
      expect(outcome.reasonCode).toBe('provider_payment_canceled');
      expect(outcome.evidence?.resultCode).toBe('CANCELED');
    });

    it('부분취소·잔액 있는 취소 상태는 canceled로 종결하지 않는다', async () => {
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(200, donePayment({
        status: 'PARTIAL_CANCELED',
        balanceAmount: 1_000,
      })));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.reconcile(ATTEMPT);

      expect(outcome.outcome).toBe('needs_review');
      expect(outcome.reasonCode).toBe('provider_cancellation_mismatch');
    });

    it.each([
      ['ABORTED', 'provider_declined'],
      ['EXPIRED', 'provider_payment_expired'],
    ])('%s는 declined로 확정한다(환불 재정합이 취소 성공으로 오인하지 않도록)', async (status, reason) => {
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(200, donePayment({ status })));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.reconcile(ATTEMPT);

      expect(outcome.outcome).toBe('declined');
      expect(outcome.reasonCode).toBe(reason);
    });

    it('진행 중 상태는 unknown으로 보존한다', async () => {
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(200, donePayment({ status: 'IN_PROGRESS' })));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.reconcile(ATTEMPT);

      expect(outcome.outcome).toBe('unknown');
      expect(outcome.reasonCode).toBe('provider_payment_in_progress');
    });

    it('결제 UI 바인딩이 없으면 조회가 WAITING_FOR_DEPOSIT(가상계좌)일 때 즉시 전액 취소하고 declined로 닫는다 — 입금 뒤 DONE 웹훅이 approved를 만들지 못하게', async () => {
      const waiting = donePayment({
        status: 'WAITING_FOR_DEPOSIT',
        method: '가상계좌',
        card: null,
        approvedAt: null,
      });
      const fetchImpl = vi.fn()
        .mockResolvedValueOnce(jsonResponse(200, waiting))
        .mockResolvedValueOnce(jsonResponse(200, donePayment({
          status: 'CANCELED',
          method: '가상계좌',
          card: null,
          balanceAmount: 0,
        })));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch, merchantBinding: null });

      const outcome = await tossGateway.reconcile(ATTEMPT);

      expect(fetchImpl).toHaveBeenCalledTimes(2);
      const [cancelUrl, cancelInit] = fetchImpl.mock.calls[1]!;
      expect(cancelUrl).toBe(`https://api.tosspayments.com/v1/payments/${PAYMENT_KEY}/cancel`);
      expect(cancelInit.method).toBe('POST');
      expect(cancelInit.headers['idempotency-key']).toBe(`cancel-unsupported:${ATTEMPT.id}`);
      const cancelBody = JSON.parse(cancelInit.body);
      expect(cancelBody).toEqual({ cancelReason: '지원하지 않는 결제수단(가상계좌)' });
      expect(cancelBody).not.toHaveProperty('refundReceiveAccount');
      expect(outcome.outcome).toBe('declined');
      expect(outcome.reasonCode).toBe('provider_method_not_allowed');
      expect(outcome.evidence).toEqual({
        providerPaymentKey: PAYMENT_KEY,
        resultCode: 'WAITING_FOR_DEPOSIT',
        paymentMethod: '가상계좌',
      });
    });

    it('결제 UI 바인딩이 없을 때 WAITING_FOR_DEPOSIT 취소가 200이 아니면 needs_review로 격리한다', async () => {
      const fetchImpl = vi.fn()
        .mockResolvedValueOnce(jsonResponse(200, donePayment({ status: 'WAITING_FOR_DEPOSIT', method: '가상계좌' })))
        .mockResolvedValueOnce(jsonResponse(403, { code: 'NOT_CANCELABLE_PAYMENT', message: '취소 할 수 없는 결제 입니다.' }));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch, merchantBinding: null });

      const outcome = await tossGateway.reconcile(ATTEMPT);

      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(outcome.outcome).toBe('needs_review');
      expect(outcome.reasonCode).toBe('provider_method_not_allowed');
      expect(outcome.evidence?.resultCode).toBe('WAITING_FOR_DEPOSIT');
    });

    it('WAITING_FOR_DEPOSIT인데 identity가 어긋나면 취소하지 않고 격리한다', async () => {
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(200, donePayment({
        status: 'WAITING_FOR_DEPOSIT',
        orderId: TICKET_ATTEMPT.providerOrderId,
      })));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.reconcile(ATTEMPT);

      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(outcome.outcome).toBe('needs_review');
      expect(outcome.reasonCode).toBe('provider_identity_mismatch');
    });

    it('승인 가능 시한이 지난 404는 승인 불성립 확정으로 닫는다(콜백 유실 자동 종결)', async () => {
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(404, {
        code: 'NOT_FOUND_PAYMENT',
        message: '존재하지 않는 결제 정보 입니다.',
      }));
      const { gateway: tossGateway } = gateway({
        fetch: fetchImpl as unknown as typeof fetch,
        // expiresAt(00:10) + 45분 이후.
        now: () => new Date('2026-09-01T01:00:00Z'),
      });

      const outcome = await tossGateway.reconcile(ATTEMPT);

      expect(outcome.outcome).toBe('declined');
      expect(outcome.reasonCode).toBe('provider_payment_absent');
    });

    it('승인 가능 시한 전의 404는 unknown으로 남겨 다음 재정합에 맡긴다', async () => {
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(404, {
        code: 'NOT_FOUND_PAYMENT',
        message: '존재하지 않는 결제 정보 입니다.',
      }));
      const { gateway: tossGateway } = gateway({
        fetch: fetchImpl as unknown as typeof fetch,
        now: () => new Date('2026-09-01T00:20:00Z'),
      });

      const outcome = await tossGateway.reconcile(ATTEMPT);

      expect(outcome.outcome).toBe('unknown');
      expect(outcome.reasonCode).toBe('provider_inquiry_not_found');
    });

    it('조회 실패는 unknown으로 보존한다', async () => {
      const fetchImpl = vi.fn().mockRejectedValue(new Error('network down'));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.reconcile(ATTEMPT);

      expect(outcome.outcome).toBe('unknown');
      expect(outcome.reasonCode).toBe('provider_unavailable');
    });

    it.each([
      [401, 'UNAUTHORIZED_KEY', '인증되지 않은 시크릿 키 혹은 클라이언트 키 입니다.'],
      [403, 'API_KEY_ACCESS_DENIED', 'API 키 접근 정책에 의해 허용되지 않은 IP입니다.'],
      // 상태는 400이지만 본문 코드가 키 설정 축이다(문서 59·121).
      [400, 'INVALID_API_KEY', '잘못된 시크릿키 연동 정보 입니다.'],
    ])('조회 %s %s는 needs_review로 격리한다 — 키·설정 오류를 일시 장애로 위장하지 않는다', async (status, code, message) => {
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(status, { code, message }));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.reconcile(ATTEMPT);

      expect(outcome.outcome).toBe('needs_review');
      expect(outcome.reasonCode).toBe('provider_configuration_error');
      expect(outcome.evidence).toEqual({ resultCode: code });
      expect(JSON.stringify(outcome)).not.toContain(SECRET_KEY);
    });

    it('조회 403에 본문이 없어도 상태 코드만으로 설정 오류로 격리한다', async () => {
      const fetchImpl = vi.fn().mockResolvedValue(new Response(null, { status: 403 }));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.reconcile(ATTEMPT);

      expect(outcome.outcome).toBe('needs_review');
      expect(outcome.reasonCode).toBe('provider_configuration_error');
      expect(outcome.evidence).toEqual({ resultCode: 'HTTP_403' });
    });

    it.each([
      ['FORBIDDEN_CONSECUTIVE_REQUEST', '반복적인 요청은 허용되지 않습니다. 잠시 후 다시 시도해주세요.'],
      ['NOT_AVAILABLE_BANK', '은행 서비스 시간이 아닙니다.'],
    ])('조회 403 %s는 일시 코드라 unknown으로 남긴다 — 문서 59의 일시 403은 키·설정 축이 아니다', async (code, message) => {
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(403, { code, message }));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.reconcile(ATTEMPT);

      expect(outcome.outcome).toBe('unknown');
      expect(outcome.reasonCode).toBe('provider_unavailable');
      expect(outcome.evidence).toBeUndefined();
    });

    it.each([
      [500, 'FAILED_INTERNAL_SYSTEM_PROCESSING'],
      [400, 'UNKNOWN_PAYMENT_ERROR'],
    ])('조회 %s %s(설정 축 밖)는 여전히 unknown으로 보존한다(회귀)', async (status, code) => {
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(status, { code, message: '일시적인 오류' }));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.reconcile(ATTEMPT);

      expect(outcome.outcome).toBe('unknown');
      expect(outcome.reasonCode).toBe('provider_http_error');
    });
  });

  describe('refund', () => {
    const CANCEL_TX = 'ND38Q0IGWUG7UC02G6G1GL1XJRG2BO5N';

    function canceledPayment(overrides: Record<string, unknown> = {}) {
      return donePayment({
        status: 'CANCELED',
        balanceAmount: 0,
        cancels: [{
          cancelAmount: ATTEMPT.amount,
          cancelReason: '엑스스퀘어 주문 취소',
          canceledAt: '2026-09-01T10:00:00+09:00',
          transactionKey: CANCEL_TX,
          cancelStatus: 'DONE',
        }],
        ...overrides,
      });
    }

    function refundRequest() {
      return {
        attempt: ATTEMPT,
        idempotencyKey: `refund:${ATTEMPT.id}`,
        amount: ATTEMPT.amount,
        reason: '엑스스퀘어 주문 취소',
      };
    }

    it('전액 취소를 발행하고 fresh 조회로 검증한 뒤에만 approved를 돌려준다', async () => {
      const fetchImpl = vi.fn()
        .mockResolvedValueOnce(jsonResponse(200, donePayment()))
        .mockResolvedValueOnce(jsonResponse(200, canceledPayment()))
        .mockResolvedValueOnce(jsonResponse(200, canceledPayment()));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.refund(refundRequest());

      expect(fetchImpl).toHaveBeenCalledTimes(3);
      const [cancelUrl, cancelInit] = fetchImpl.mock.calls[1]!;
      expect(cancelUrl).toBe(
        `https://api.tosspayments.com/v1/payments/${PAYMENT_KEY}/cancel`,
      );
      expect(cancelInit.method).toBe('POST');
      expect(cancelInit.headers.authorization).toBe(
        `Basic ${Buffer.from(`${SECRET_KEY}:`, 'utf8').toString('base64')}`,
      );
      expect(cancelInit.headers['idempotency-key']).toBe(`refund:${ATTEMPT.id}`);
      const cancelBody = JSON.parse(cancelInit.body);
      expect(cancelBody).toEqual({ cancelReason: '엑스스퀘어 주문 취소' });
      // 부분취소 미발행 계약 — cancelAmount가 body에 없어야 전액 취소다.
      expect(cancelBody).not.toHaveProperty('cancelAmount');

      expect(outcome.outcome).toBe('approved');
      expect(outcome.reasonCode).toBe('provider_cancel_confirmed');
      expect(outcome.refundedAmount).toBe(ATTEMPT.amount);
      expect(outcome.evidence).toMatchObject({
        providerPaymentKey: PAYMENT_KEY,
        providerTransactionId: CANCEL_TX,
        resultCode: 'CANCELED',
      });
    });

    it('이미 전액 취소된 건은 취소 API 없이 성공으로 수렴한다', async () => {
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(200, canceledPayment()));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.refund(refundRequest());

      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(outcome.outcome).toBe('approved');
      expect(outcome.reasonCode).toBe('provider_already_fully_canceled');
      expect(outcome.refundedAmount).toBe(ATTEMPT.amount);
      expect(outcome.evidence?.providerPaymentKey).toBe(PAYMENT_KEY);
    });

    it('취소를 검증한 조회의 paymentKey를 증거로 싣는다 — 호출자가 로컬 원장과 대조할 값이다', async () => {
      // paymentFullyCanceled는 orderId·금액·잔액만 본다. provider가 같은 orderId에
      // 다른 paymentKey를 돌려줘도 approved가 나오므로, 증거에는 우리가 보낸 키가
      // 아니라 조회 응답이 말한 키가 그대로 실려야 오케스트레이터가 대조할 수 있다.
      const OTHER_KEY = 'tviva20260901000000zzzZZZ987654321';
      const fetchImpl = vi.fn()
        .mockResolvedValue(jsonResponse(200, canceledPayment({ paymentKey: OTHER_KEY })));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.refund(refundRequest());

      expect(outcome.outcome).toBe('approved');
      expect(outcome.evidence?.providerPaymentKey).toBe(OTHER_KEY);
    });

    it('조회 응답에 paymentKey가 없거나 계약 밖 형식이면 증거에 싣지 않는다', async () => {
      for (const paymentKey of [undefined, '', 'has space', 'x'.repeat(201)]) {
        const fetchImpl = vi.fn()
          .mockResolvedValue(jsonResponse(200, canceledPayment({ paymentKey })));
        const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

        const outcome = await tossGateway.refund(refundRequest());

        expect(outcome.outcome).toBe('approved');
        expect(outcome.evidence?.providerPaymentKey).toBeUndefined();
      }
    });

    it('전액이 아닌 환불 요청은 네트워크에 닿지 않고 격리된다', async () => {
      const { gateway: tossGateway, fetchImpl } = gateway();

      const outcome = await tossGateway.refund({
        ...refundRequest(),
        amount: ATTEMPT.amount - 1_000,
      });

      expect(fetchImpl).not.toHaveBeenCalled();
      expect(outcome.outcome).toBe('needs_review');
      expect(outcome.reasonCode).toBe('provider_refund_amount_mismatch');
    });

    it('이미 취소됨 에러(멱등 재시도)는 fresh 조회로 성공에 수렴한다', async () => {
      const fetchImpl = vi.fn()
        .mockResolvedValueOnce(jsonResponse(200, donePayment()))
        .mockResolvedValueOnce(jsonResponse(400, {
          code: 'ALREADY_CANCELED_PAYMENT',
          message: '이미 취소된 결제 입니다.',
        }))
        .mockResolvedValueOnce(jsonResponse(200, canceledPayment()));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.refund(refundRequest());

      expect(outcome.outcome).toBe('approved');
      expect(outcome.reasonCode).toBe('provider_cancel_confirmed');
    });

    it('취소 불가 판정 코드는 재조회 없이 needs_review로 격리한다', async () => {
      const fetchImpl = vi.fn()
        .mockResolvedValueOnce(jsonResponse(200, donePayment()))
        .mockResolvedValueOnce(jsonResponse(403, {
          code: 'NOT_CANCELABLE_PAYMENT',
          message: '취소 할 수 없는 결제 입니다.',
        }));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.refund(refundRequest());

      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(outcome.outcome).toBe('needs_review');
      expect(outcome.reasonCode).toBe('provider_cancel_rejected');
      expect(outcome.evidence?.resultCode).toBe('NOT_CANCELABLE_PAYMENT');
    });

    it('취소 200 후 조회가 여전히 DONE이면 자동 종결하지 않는다', async () => {
      const fetchImpl = vi.fn()
        .mockResolvedValueOnce(jsonResponse(200, donePayment()))
        .mockResolvedValueOnce(jsonResponse(200, canceledPayment()))
        .mockResolvedValueOnce(jsonResponse(200, donePayment()));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.refund(refundRequest());

      expect(outcome.outcome).toBe('needs_review');
      expect(outcome.reasonCode).toBe('provider_cancellation_incomplete');
    });

    it('취소 5xx 후 조회가 DONE이면 unknown으로 보존한다', async () => {
      const fetchImpl = vi.fn()
        .mockResolvedValueOnce(jsonResponse(200, donePayment()))
        .mockResolvedValueOnce(jsonResponse(500, { code: 'FAILED_REFUND_PROCESS', message: '환불요청 실패' }))
        .mockResolvedValueOnce(jsonResponse(200, donePayment()));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.refund(refundRequest());

      expect(outcome.outcome).toBe('unknown');
      expect(outcome.reasonCode).toBe('provider_cancel_ambiguous');
    });

    it('결제가 provider에 없으면 취소를 발행하지 않고 격리한다', async () => {
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(404, {
        code: 'NOT_FOUND_PAYMENT',
        message: '존재하지 않는 결제 정보 입니다.',
      }));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.refund(refundRequest());

      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(outcome.outcome).toBe('needs_review');
      expect(outcome.reasonCode).toBe('provider_payment_not_found');
    });

    it('부분취소가 이미 있는 결제는 자동 취소 대상이 아니다', async () => {
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(200, donePayment({
        status: 'PARTIAL_CANCELED',
        balanceAmount: 1_000,
      })));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.refund(refundRequest());

      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(outcome.outcome).toBe('needs_review');
      expect(outcome.reasonCode).toBe('provider_payment_not_refundable');
    });

    it('사전 조회가 가상계좌 DONE인데 환불 계좌가 없으면 취소 API를 호출하지 않고 needs_review로 격리한다 — 입금 뒤 취소는 refundReceiveAccount가 필요하다', async () => {
      // refundReceiveAccount는 "가상계좌 결제에만 필수"(결제 취소 가이드 Case 1). 계좌 없이 한 번 부른 취소의 거절 응답은
      // 같은 멱등키에 15일간 재생되므로 호출 자체를 하지 않고 운영 판단(환불 계좌 받기)에 태운다(ADR-0049).
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(200, donePayment({
        method: '가상계좌',
        card: null,
        virtualAccount: { accountNumber: 'X1234567890', bankCode: '20', dueDate: '2026-09-02T00:00:00+09:00' },
      })));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.refund(refundRequest());

      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(fetchImpl.mock.calls[0]![1].method).toBe('GET');
      expect(outcome.outcome).toBe('needs_review');
      expect(outcome.reasonCode).toBe('provider_refund_account_required');
      expect(outcome.evidence).toEqual({
        providerPaymentKey: PAYMENT_KEY,
        resultCode: 'DONE_refund_account_required',
        paymentMethod: '가상계좌',
      });
      expect(outcome.refundedAmount).toBeUndefined();
    });

    it('네트워크가 전부 실패하면 unknown으로 보존한다', async () => {
      const fetchImpl = vi.fn().mockRejectedValue(new Error('network down'));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.refund(refundRequest());

      expect(outcome.outcome).toBe('unknown');
      expect(outcome.reasonCode).toBe('provider_unavailable');
    });

    it('사전 조회가 403이면 취소 API를 호출하지 않고 설정 오류로 격리한다', async () => {
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(403, {
        code: 'API_KEY_ACCESS_DENIED',
        message: 'API 키 접근 정책에 의해 허용되지 않은 IP입니다.',
      }));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.refund(refundRequest());

      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(outcome.outcome).toBe('needs_review');
      expect(outcome.reasonCode).toBe('provider_configuration_error');
      expect(outcome.evidence).toEqual({ resultCode: 'API_KEY_ACCESS_DENIED' });
      expect(outcome.refundedAmount).toBeUndefined();
      expect(JSON.stringify(outcome)).not.toContain(SECRET_KEY);
    });

    it('취소 200 뒤 사후 조회가 403이면 자동 종결하지 않는다 — 조회만 진실원이다', async () => {
      const fetchImpl = vi.fn()
        .mockResolvedValueOnce(jsonResponse(200, donePayment()))
        .mockResolvedValueOnce(jsonResponse(200, canceledPayment()))
        .mockResolvedValueOnce(jsonResponse(403, {
          code: 'FORBIDDEN_REQUEST',
          message: '허용되지 않은 요청입니다.',
        }));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.refund(refundRequest());

      expect(fetchImpl).toHaveBeenCalledTimes(3);
      expect(outcome.outcome).toBe('needs_review');
      expect(outcome.reasonCode).toBe('provider_configuration_error');
      expect(outcome.evidence).toEqual({
        providerPaymentKey: PAYMENT_KEY,
        resultCode: 'FORBIDDEN_REQUEST',
      });
      expect(outcome.refundedAmount).toBeUndefined();
    });

    it('취소 200 뒤 사후 조회가 403 FORBIDDEN_CONSECUTIVE_REQUEST면 설정 오류가 아니라 unknown이다', async () => {
      // 취소 직후의 연속 조회가 반복 요청 제한(문서 59)에 걸릴 수 있다 — 취소는 성립했을
      // 수 있으므로 needs_review로 종결하지 않고 같은 멱등키 재실행에 맡긴다.
      const fetchImpl = vi.fn()
        .mockResolvedValueOnce(jsonResponse(200, donePayment()))
        .mockResolvedValueOnce(jsonResponse(200, canceledPayment()))
        .mockResolvedValueOnce(jsonResponse(403, {
          code: 'FORBIDDEN_CONSECUTIVE_REQUEST',
          message: '반복적인 요청은 허용되지 않습니다. 잠시 후 다시 시도해주세요.',
        }));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.refund(refundRequest());

      expect(fetchImpl).toHaveBeenCalledTimes(3);
      expect(outcome.outcome).toBe('unknown');
      expect(outcome.reasonCode).toBe('provider_unavailable');
      expect(outcome.evidence).toEqual({ providerPaymentKey: PAYMENT_KEY });
      expect(outcome.refundedAmount).toBeUndefined();
    });

    it('환불 결과 어디에도 시크릿 키가 새지 않는다', async () => {
      const fetchImpl = vi.fn()
        .mockResolvedValueOnce(jsonResponse(200, donePayment()))
        .mockResolvedValueOnce(jsonResponse(200, canceledPayment()))
        .mockResolvedValueOnce(jsonResponse(200, canceledPayment()));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.refund(refundRequest());

      expect(JSON.stringify(outcome)).not.toContain(SECRET_KEY);
    });
  });

  describe('상점아이디(MID) 바인딩', () => {
    // 문서 공개 키(`test_gsk_docs_…`)나 다른 상점 키로 승인된 결제는 우리 상점 결제내역에
    // 남지 않는다(공식문서 122). 그 Payment의 mId는 우리 MID가 아니다.
    const FOREIGN_MID = 'tosspayments';
    const KEY_URL = `https://api.tosspayments.com/v1/payments/${PAYMENT_KEY}`;
    const ORDER_URL = `https://api.tosspayments.com/v1/payments/orders/${ATTEMPT.providerOrderId}`;

    /*
     * 허용 MID는 키 모드별이다 — 테스트 키 결제의 mId는 `ticonsi0xvd`, 라이브 키 결제는
     * `iconsi0xvd`다(2026-10-12 결제 어드민 실측: 테스트 모드 MID에 `t` 접두사, 공식문서 248
     * 테스트 응답 예시 MID `tvivarepublica2`). 모드를 가리지 않고 `iconsi0xvd` 하나로 대조하면
     * 심사 창(테스트 키)의 모든 결제가 needs_review로 격리된다.
     */
    describe.each([
      ['테스트 키', CLIENT_KEY, SECRET_KEY, MERCHANT_ID, LIVE_MERCHANT_ID],
      ['라이브 키', LIVE_CLIENT_KEY, LIVE_SECRET_KEY, LIVE_MERCHANT_ID, MERCHANT_ID],
    ])('%s 게이트웨이', (_label, clientKey, secretKey, ownMid, otherModeMid) => {
      it(`승인 200 DONE의 mId가 ${ownMid}면 approved다`, async () => {
        const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(200, donePayment({ mId: ownMid })));
        const { gateway: tossGateway } = gateway({
          fetch: fetchImpl as unknown as typeof fetch,
          clientKey,
          secretKey,
        });

        const outcome = await tossGateway.confirm(
          await confirmInput({}, ATTEMPT, { clientKey, secretKey }),
        );

        expect(fetchImpl).toHaveBeenCalledTimes(1);
        expect(outcome.outcome).toBe('approved');
        expect(outcome.reasonCode).toBe('provider_approved');
      });

      it(`승인 200 DONE의 mId가 다른 모드의 ${otherModeMid}면 needs_review이고 취소하지 않는다`, async () => {
        const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(200, donePayment({ mId: otherModeMid })));
        const { gateway: tossGateway } = gateway({
          fetch: fetchImpl as unknown as typeof fetch,
          clientKey,
          secretKey,
        });

        const outcome = await tossGateway.confirm(
          await confirmInput({}, ATTEMPT, { clientKey, secretKey }),
        );

        expect(fetchImpl).toHaveBeenCalledTimes(1);
        expect(outcome.outcome).toBe('needs_review');
        expect(outcome.reasonCode).toBe('provider_merchant_mismatch');
        expect(outcome.evidence).toEqual({
          providerPaymentKey: PAYMENT_KEY,
          resultCode: 'DONE_merchant_mismatch',
        });
      });

      it(`reconcile 조회도 ${ownMid}만 판정에 쓴다`, async () => {
        const own = vi.fn().mockResolvedValue(jsonResponse(200, donePayment({ mId: ownMid })));
        const other = vi.fn().mockResolvedValue(jsonResponse(200, donePayment({ mId: otherModeMid })));

        const approved = await gateway({ fetch: own as unknown as typeof fetch, clientKey, secretKey })
          .gateway.reconcile(ATTEMPT);
        const isolated = await gateway({ fetch: other as unknown as typeof fetch, clientKey, secretKey })
          .gateway.reconcile(ATTEMPT);

        expect(approved.outcome).toBe('approved');
        expect(isolated.outcome).toBe('needs_review');
        expect(isolated.reasonCode).toBe('provider_merchant_mismatch');
      });
    });

    it.each([
      ['다른 상점 MID', { mId: FOREIGN_MID }],
      ['mId 누락', { mId: undefined }],
      ['대소문자만 다른 MID', { mId: 'ICONSI0XVD' }],
    ])('승인 200 DONE이어도 %s면 approved가 아니라 needs_review다', async (_label, override) => {
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(200, donePayment(override)));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.confirm(await confirmInput());

      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(outcome.outcome).toBe('needs_review');
      expect(outcome.reasonCode).toBe('provider_merchant_mismatch');
      expect(outcome.evidence).toEqual({
        providerPaymentKey: PAYMENT_KEY,
        resultCode: 'DONE_merchant_mismatch',
      });
    });

    it('승인 200 WAITING_FOR_DEPOSIT이 다른 상점 결제면 취소하지 않고 격리한다 — 다른 상점의 결제를 취소하지 않는다', async () => {
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(200, donePayment({
        mId: FOREIGN_MID,
        status: 'WAITING_FOR_DEPOSIT',
        method: '가상계좌',
      })));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.confirm(await confirmInput());

      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(outcome.outcome).toBe('needs_review');
      expect(outcome.reasonCode).toBe('provider_merchant_mismatch');
      expect(outcome.evidence?.resultCode).toBe('WAITING_FOR_DEPOSIT_merchant_mismatch');
    });

    it.each([
      ['ABORTED'],
      ['EXPIRED'],
      ['DONE'],
    ])('재확인 조회가 다른 상점의 %s면 declined·approved로 닫지 않는다', async (status) => {
      const fetchImpl = vi.fn()
        .mockResolvedValueOnce(jsonResponse(500, { code: 'COMMON_ERROR', message: '일시적인 오류' }))
        .mockResolvedValueOnce(jsonResponse(200, donePayment({ status, mId: FOREIGN_MID })));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.confirm(await confirmInput());

      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(outcome.outcome).toBe('needs_review');
      expect(outcome.reasonCode).toBe('provider_merchant_mismatch');
      expect(outcome.evidence).toEqual({
        providerPaymentKey: PAYMENT_KEY,
        resultCode: `${status}_merchant_mismatch`,
      });
    });

    it.each([
      ['DONE', {}],
      ['EXPIRED', { status: 'EXPIRED' }],
      ['전액 취소', { status: 'CANCELED', balanceAmount: 0 }],
    ])('reconcile 조회가 다른 상점의 %s면 needs_review로 격리한다', async (_label, override) => {
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(200, donePayment({
        ...override,
        mId: FOREIGN_MID,
      })));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.reconcile(ATTEMPT);

      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(outcome.outcome).toBe('needs_review');
      expect(outcome.reasonCode).toBe('provider_merchant_mismatch');
    });

    it('가상계좌 취소 응답이 다른 상점 결제면 declined로 닫지 않는다', async () => {
      const fetchImpl = vi.fn()
        .mockResolvedValueOnce(jsonResponse(200, donePayment({
          status: 'WAITING_FOR_DEPOSIT',
          method: '가상계좌',
        })))
        .mockResolvedValueOnce(jsonResponse(200, donePayment({
          status: 'CANCELED',
          method: '가상계좌',
          balanceAmount: 0,
          mId: FOREIGN_MID,
        })));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.confirm(await confirmInput());

      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(outcome.outcome).toBe('needs_review');
      expect(outcome.reasonCode).toBe('provider_method_not_allowed');
    });

    it('환불 사전 조회가 다른 상점 결제면 취소 API를 호출하지 않는다', async () => {
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(200, donePayment({ mId: FOREIGN_MID })));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.refund({
        attempt: ATTEMPT,
        idempotencyKey: `refund:${ATTEMPT.id}`,
        amount: ATTEMPT.amount,
        reason: '엑스스퀘어 주문 취소',
        providerPaymentKey: PAYMENT_KEY,
      });

      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(fetchImpl.mock.calls[0]![0]).toBe(KEY_URL);
      expect(fetchImpl.mock.calls[0]![1].method).toBe('GET');
      expect(outcome.outcome).toBe('needs_review');
      expect(outcome.reasonCode).toBe('provider_merchant_mismatch');
      expect(outcome.refundedAmount).toBeUndefined();
    });

    /*
     * MID 바인딩 이전 결제(2026-10-06 심사 창 주문 — 결제 UI DEFAULT·MID `tgsangwbzqu`)의 원장
     * 수렴. 앱은 그 결제를 취소하지 않으므로(위 테스트) 운영자가 결제 어드민에서 취소한 뒤 다시
     * 확인한다. 그때 원장 paymentKey로 조회한 응답이 같은 결제(키·주문)의 전액 취소면 MID와
     * 무관하게 환불 완료로 수렴해야 한다 — 그러지 않으면 그 주문은 결제확인필요에서 영영 나오지
     * 못한다(통합 리뷰 INT-1).
     */
    describe('MID 불일치 결제의 전액 취소 수렴(원장 paymentKey 조회)', () => {
      const PRE_BINDING_MID = 'tgsangwbzqu';

      function ledgerRefund() {
        return {
          attempt: ATTEMPT,
          idempotencyKey: `refund:${ATTEMPT.id}`,
          amount: ATTEMPT.amount,
          reason: '엑스스퀘어 주문 취소',
          providerPaymentKey: PAYMENT_KEY,
        };
      }

      function fullyCanceled(overrides: Record<string, unknown> = {}) {
        return donePayment({
          mId: PRE_BINDING_MID,
          status: 'CANCELED',
          balanceAmount: 0,
          cancels: [{
            cancelAmount: ATTEMPT.amount,
            cancelReason: '테스트 결제 정리',
            canceledAt: '2026-10-12T10:00:00+09:00',
            transactionKey: 'ND38Q0IGWUG7UC02G6G1GL1XJRG2BO5N',
            cancelStatus: 'DONE',
          }],
          ...overrides,
        });
      }

      it('결제 어드민에서 취소한 뒤 다시 확인하면 환불 완료로 수렴한다 — 취소 API는 어느 쪽도 부르지 않는다', async () => {
        const fetchImpl = vi.fn()
          .mockResolvedValueOnce(jsonResponse(200, donePayment({ mId: PRE_BINDING_MID })))
          .mockResolvedValueOnce(jsonResponse(200, fullyCanceled()));
        const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

        const first = await tossGateway.refund(ledgerRefund());
        expect(first.outcome).toBe('needs_review');
        expect(first.reasonCode).toBe('provider_merchant_mismatch');
        expect(first.evidence?.resultCode).toBe('DONE_merchant_mismatch');

        const second = await tossGateway.refund(ledgerRefund());
        expect(second.outcome).toBe('approved');
        expect(second.reasonCode).toBe('provider_already_fully_canceled');
        expect(second.refundedAmount).toBe(ATTEMPT.amount);
        expect(second.evidence).toEqual({
          providerPaymentKey: PAYMENT_KEY,
          providerTransactionId: 'ND38Q0IGWUG7UC02G6G1GL1XJRG2BO5N',
          resultCode: 'CANCELED',
          approvedAt: '2026-10-12T01:00:00.000Z',
        });

        expect(fetchImpl).toHaveBeenCalledTimes(2);
        for (const call of fetchImpl.mock.calls) {
          expect(call[0]).toBe(KEY_URL);
          expect(call[1].method).toBe('GET');
        }
      });

      it.each([
        ['응답 paymentKey가 원장 키와 다름', { paymentKey: 'tviva20260901000000zzzOTHER0000000' }],
        ['응답 orderId가 attempt와 다름', { orderId: 'O0000000000000000000000000000000f' }],
        ['부분취소(잔액 남음)', { status: 'PARTIAL_CANCELED', balanceAmount: 1_000 }],
        ['CANCELED인데 잔액 남음', { balanceAmount: 1_000 }],
        ['금액이 attempt와 다름', { totalAmount: ATTEMPT.amount + 1 }],
        ['mId 누락', { mId: undefined }],
      ])('%s이면 수렴하지 않고 격리한다', async (_label, override) => {
        const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(200, fullyCanceled(override)));
        const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

        const outcome = await tossGateway.refund(ledgerRefund());

        expect(fetchImpl).toHaveBeenCalledTimes(1);
        expect(fetchImpl.mock.calls[0]![1].method).toBe('GET');
        expect(outcome.outcome).toBe('needs_review');
        expect(outcome.refundedAmount).toBeUndefined();
      });

      it('원장 paymentKey 없이 orderId로 조회한 전액 취소는 MID가 다르면 수렴 근거가 아니다', async () => {
        const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(200, fullyCanceled()));
        const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });
        const outcome = await tossGateway.refund({ ...ledgerRefund(), providerPaymentKey: undefined });

        expect(fetchImpl).toHaveBeenCalledTimes(1);
        expect(fetchImpl.mock.calls[0]![0]).toBe(ORDER_URL);
        expect(outcome.outcome).toBe('needs_review');
        expect(outcome.reasonCode).toBe('provider_merchant_mismatch');
        expect(outcome.refundedAmount).toBeUndefined();
      });

      it('결제 재정합(reconcile)은 이 예외를 쓰지 않는다 — 다른 상점 결제로 attempt를 닫지 않는다', async () => {
        // 힌트 조회와 orderId 조회가 각각 본문을 읽으므로 호출마다 새 응답을 준다.
        const fetchImpl = vi.fn(async () => jsonResponse(200, fullyCanceled()));
        const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

        const outcome = await tossGateway.reconcile(ATTEMPT, { providerPaymentKey: PAYMENT_KEY });

        expect(fetchImpl).toHaveBeenCalledTimes(2);
        expect(outcome.outcome).toBe('needs_review');
        expect(outcome.reasonCode).toBe('provider_merchant_mismatch');
      });
    });

    it('환불 사후 조회가 다른 상점의 전액 취소면 환불 확정 근거로 쓰지 않는다', async () => {
      const fetchImpl = vi.fn()
        .mockResolvedValueOnce(jsonResponse(200, donePayment()))
        .mockResolvedValueOnce(jsonResponse(200, donePayment({ status: 'CANCELED', balanceAmount: 0 })))
        .mockResolvedValueOnce(jsonResponse(200, donePayment({
          status: 'CANCELED',
          balanceAmount: 0,
          mId: FOREIGN_MID,
        })));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.refund({
        attempt: ATTEMPT,
        idempotencyKey: `refund:${ATTEMPT.id}`,
        amount: ATTEMPT.amount,
        reason: '엑스스퀘어 주문 취소',
      });

      expect(fetchImpl).toHaveBeenCalledTimes(3);
      expect(fetchImpl.mock.calls[0]![0]).toBe(ORDER_URL);
      expect(outcome.outcome).toBe('needs_review');
      expect(outcome.reasonCode).toBe('provider_merchant_mismatch');
      expect(outcome.refundedAmount).toBeUndefined();
    });
  });

  describe('paymentKey 조회', () => {
    const KEY_URL = `https://api.tosspayments.com/v1/payments/${PAYMENT_KEY}`;
    const ORDER_URL = `https://api.tosspayments.com/v1/payments/orders/${ATTEMPT.providerOrderId}`;
    const OTHER_KEY = 'tviva20260901000000zzzZZZ987654321';

    it('재확인 조회가 승인 실패(ABORTED)를 돌려주면 declined다 — 승인을 시도한 그 결제의 상태다', async () => {
      const fetchImpl = vi.fn()
        .mockResolvedValueOnce(jsonResponse(500, { code: 'COMMON_ERROR', message: '일시적인 오류' }))
        .mockResolvedValueOnce(jsonResponse(200, donePayment({ status: 'ABORTED' })));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.confirm(await confirmInput());

      expect(fetchImpl.mock.calls[1]![0]).toBe(KEY_URL);
      expect(outcome.outcome).toBe('declined');
      expect(outcome.reasonCode).toBe('provider_declined');
      expect(outcome.evidence).toEqual({ resultCode: 'ABORTED' });
    });

    it.each([
      ['다른 주문의 결제', { orderId: TICKET_ATTEMPT.providerOrderId }],
      ['다른 결제 키', { paymentKey: OTHER_KEY }],
    ])('재확인 조회 응답이 %s면 approved가 아니라 identity mismatch다', async (_label, override) => {
      const fetchImpl = vi.fn()
        .mockResolvedValueOnce(jsonResponse(500, { code: 'COMMON_ERROR', message: '일시적인 오류' }))
        .mockResolvedValueOnce(jsonResponse(200, donePayment(override)));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.confirm(await confirmInput());

      expect(outcome.outcome).toBe('needs_review');
      expect(outcome.reasonCode).toBe('provider_identity_mismatch');
      expect(outcome.evidence).toEqual({
        providerPaymentKey: PAYMENT_KEY,
        resultCode: 'DONE_identity_mismatch',
      });
    });

    it('원장 결제 키가 있으면 환불 사전·사후 조회를 paymentKey로 한다 — orderId 조회를 쓰지 않는다', async () => {
      const canceled = donePayment({ status: 'CANCELED', balanceAmount: 0 });
      const fetchImpl = vi.fn()
        .mockResolvedValueOnce(jsonResponse(200, donePayment()))
        .mockResolvedValueOnce(jsonResponse(200, canceled))
        .mockResolvedValueOnce(jsonResponse(200, canceled));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.refund({
        attempt: ATTEMPT,
        idempotencyKey: `refund:${ATTEMPT.id}`,
        amount: ATTEMPT.amount,
        reason: '엑스스퀘어 주문 취소',
        providerPaymentKey: PAYMENT_KEY,
      });

      expect(fetchImpl).toHaveBeenCalledTimes(3);
      expect(fetchImpl.mock.calls[0]![0]).toBe(KEY_URL);
      expect(fetchImpl.mock.calls[1]![0]).toBe(`${KEY_URL}/cancel`);
      expect(fetchImpl.mock.calls[2]![0]).toBe(KEY_URL);
      expect(fetchImpl.mock.calls.map((call) => call[0])).not.toContain(ORDER_URL);
      expect(outcome.outcome).toBe('approved');
      expect(outcome.reasonCode).toBe('provider_cancel_confirmed');
      expect(outcome.evidence?.providerPaymentKey).toBe(PAYMENT_KEY);
    });

    it('orderId 조회가 막힌(403) 상점에서도 원장 결제 키로 환불이 닫힌다', async () => {
      // orderId 조회는 gsk 허용 목록에 없다(공식문서 122). 그 경로가 403이어도 paymentKey
      // 경로만 쓰는 환불은 영향을 받지 않는다.
      const canceled = donePayment({ status: 'CANCELED', balanceAmount: 0 });
      const fetchImpl = vi.fn((url: string) => Promise.resolve(url === ORDER_URL
        ? jsonResponse(403, { code: 'FORBIDDEN_REQUEST', message: '허용되지 않은 요청입니다.' })
        : url.endsWith('/cancel')
          ? jsonResponse(200, canceled)
          : jsonResponse(200, fetchImpl.mock.calls.length > 1 ? canceled : donePayment())));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.refund({
        attempt: ATTEMPT,
        idempotencyKey: `refund:${ATTEMPT.id}`,
        amount: ATTEMPT.amount,
        reason: '엑스스퀘어 주문 취소',
        providerPaymentKey: PAYMENT_KEY,
      });

      expect(outcome.outcome).toBe('approved');
    });

    it('원장 결제 키로 찾은 결제가 이 attempt의 주문이 아니면 취소하지 않는다', async () => {
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(200, donePayment({
        orderId: TICKET_ATTEMPT.providerOrderId,
      })));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.refund({
        attempt: ATTEMPT,
        idempotencyKey: `refund:${ATTEMPT.id}`,
        amount: ATTEMPT.amount,
        reason: '엑스스퀘어 주문 취소',
        providerPaymentKey: PAYMENT_KEY,
      });

      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(outcome.outcome).toBe('needs_review');
      expect(outcome.reasonCode).toBe('provider_identity_mismatch');
      expect(outcome.evidence).toEqual({
        providerPaymentKey: PAYMENT_KEY,
        resultCode: 'DONE_identity_mismatch',
      });
    });

    it('원장 결제 키가 계약 형식 밖이면 네트워크에 닿지 않는다', async () => {
      const { gateway: tossGateway, fetchImpl } = gateway();

      const outcome = await tossGateway.refund({
        attempt: ATTEMPT,
        idempotencyKey: `refund:${ATTEMPT.id}`,
        amount: ATTEMPT.amount,
        reason: '엑스스퀘어 주문 취소',
        providerPaymentKey: 'has space',
      });

      expect(fetchImpl).not.toHaveBeenCalled();
      expect(outcome.outcome).toBe('needs_review');
      expect(outcome.reasonCode).toBe('provider_refund_request_invalid');
    });

    describe('reconcile 웹훅 힌트', () => {
      it('힌트로 찾은 결제가 이 attempt의 승인 결제면 orderId 조회 없이 종결한다', async () => {
        const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(200, donePayment()));
        const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

        const outcome = await tossGateway.reconcile(ATTEMPT, { providerPaymentKey: PAYMENT_KEY });

        expect(fetchImpl).toHaveBeenCalledTimes(1);
        expect(fetchImpl.mock.calls[0]![0]).toBe(KEY_URL);
        expect(outcome.outcome).toBe('approved');
        expect(outcome.reasonCode).toBe('provider_reconciled_approved');
      });

      it.each([
        ['404', () => jsonResponse(404, { code: 'NOT_FOUND_PAYMENT', message: '존재하지 않는 결제 정보 입니다.' })],
        ['403(다른 상점 키를 위조한 힌트)', () => jsonResponse(403, { code: 'FORBIDDEN_REQUEST', message: '허용되지 않은 요청입니다.' })],
        ['다른 주문의 결제', () => jsonResponse(200, donePayment({ orderId: TICKET_ATTEMPT.providerOrderId }))],
        ['다른 상점의 결제', () => jsonResponse(200, donePayment({ mId: 'tosspayments' }))],
        ['응답 키가 힌트와 다름', () => jsonResponse(200, donePayment({ paymentKey: OTHER_KEY }))],
        ['전송 실패', () => new Response('<html/>', { status: 502 })],
      ])('힌트 조회가 %s면 힌트를 버리고 orderId 조회로 판정한다', async (_label, hinted) => {
        const fetchImpl = vi.fn()
          .mockResolvedValueOnce(hinted())
          .mockResolvedValueOnce(jsonResponse(200, donePayment()));
        const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

        const outcome = await tossGateway.reconcile(ATTEMPT, { providerPaymentKey: PAYMENT_KEY });

        expect(fetchImpl).toHaveBeenCalledTimes(2);
        expect(fetchImpl.mock.calls[0]![0]).toBe(KEY_URL);
        expect(fetchImpl.mock.calls[1]![0]).toBe(ORDER_URL);
        expect(outcome.outcome).toBe('approved');
      });

      it.each([['EXPIRED'], ['ABORTED'], ['READY'], ['IN_PROGRESS']])(
        '힌트 결제가 %s면 버려진 다른 결제창일 수 있어 주문의 결론으로 쓰지 않는다',
        async (status) => {
          // 같은 주문번호로 결제창을 다시 띄우면 결제(paymentKey)가 새로 생기고, 버려진
          // 결제창은 30분 뒤 EXPIRED 웹훅을 보낸다(공식문서 127). 그 웹훅이 승인된 주문을
          // declined로 닫으면 돈은 받았는데 주문이 실패로 끝난다.
          const fetchImpl = vi.fn()
            .mockResolvedValueOnce(jsonResponse(200, donePayment({ status, paymentKey: OTHER_KEY })))
            .mockResolvedValueOnce(jsonResponse(200, donePayment()));
          const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

          const outcome = await tossGateway.reconcile(ATTEMPT, { providerPaymentKey: OTHER_KEY });

          expect(fetchImpl).toHaveBeenCalledTimes(2);
          expect(fetchImpl.mock.calls[1]![0]).toBe(ORDER_URL);
          expect(outcome.outcome).toBe('approved');
        },
      );

      it('형식 밖 힌트는 조회하지 않는다', async () => {
        const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(200, donePayment()));
        const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

        const outcome = await tossGateway.reconcile(ATTEMPT, { providerPaymentKey: 'bad key' });

        expect(fetchImpl).toHaveBeenCalledTimes(1);
        expect(fetchImpl.mock.calls[0]![0]).toBe(ORDER_URL);
        expect(outcome.outcome).toBe('approved');
      });

      it('힌트 결제가 이 주문의 전액 취소면 canceled로 종결한다', async () => {
        const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(200, donePayment({
          status: 'CANCELED',
          balanceAmount: 0,
        })));
        const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

        const outcome = await tossGateway.reconcile(ATTEMPT, { providerPaymentKey: PAYMENT_KEY });

        expect(fetchImpl).toHaveBeenCalledTimes(1);
        expect(outcome.outcome).toBe('canceled');
        expect(outcome.evidence?.providerPaymentKey).toBe(PAYMENT_KEY);
      });
    });
  });

  describe('결제수단 허용 목록', () => {
    const KEY_URL = `https://api.tosspayments.com/v1/payments/${PAYMENT_KEY}`;
    const canceledAs = (method: string) => donePayment({
      method,
      card: null,
      status: 'CANCELED',
      balanceAmount: 0,
    });

    it.each([['계좌이체'], ['휴대폰'], ['문화상품권'], ['도서문화상품권'], ['게임문화상품권']])(
      '승인 200 DONE이 %s면 즉시 전액 취소하고 fresh 조회로 확인한 뒤 declined로 닫는다',
      async (method) => {
        const fetchImpl = vi.fn()
          .mockResolvedValueOnce(jsonResponse(200, donePayment({ method, card: null })))
          .mockResolvedValueOnce(jsonResponse(200, canceledAs(method)))
          .mockResolvedValueOnce(jsonResponse(200, canceledAs(method)));
        const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

        const outcome = await tossGateway.confirm(await confirmInput());

        expect(fetchImpl).toHaveBeenCalledTimes(3);
        const [cancelUrl, cancelInit] = fetchImpl.mock.calls[1]!;
        expect(cancelUrl).toBe(`${KEY_URL}/cancel`);
        expect(cancelInit.method).toBe('POST');
        expect(cancelInit.headers['idempotency-key']).toBe(`cancel-method:${ATTEMPT.id}`);
        const cancelBody = JSON.parse(cancelInit.body);
        expect(cancelBody).toEqual({ cancelReason: '지원하지 않는 결제수단' });
        expect(cancelBody).not.toHaveProperty('cancelAmount');
        expect(cancelBody).not.toHaveProperty('refundReceiveAccount');
        const [verifyUrl, verifyInit] = fetchImpl.mock.calls[2]!;
        expect(verifyUrl).toBe(KEY_URL);
        expect(verifyInit.method).toBe('GET');
        expect(outcome.outcome).toBe('declined');
        expect(outcome.reasonCode).toBe('provider_method_not_allowed');
        expect(outcome.evidence).toEqual({
          providerPaymentKey: PAYMENT_KEY,
          resultCode: 'CANCELED_method_not_allowed',
          paymentMethod: method,
        });
      },
    );

    it('취소가 거절되고 조회가 여전히 DONE이면 approved가 아니라 needs_review다', async () => {
      // 휴대폰은 결제일 당월 말일까지만 취소된다(공식문서 17) — 월말 경계에서 거절될 수 있다.
      const fetchImpl = vi.fn()
        .mockResolvedValueOnce(jsonResponse(200, donePayment({ method: '휴대폰', card: null })))
        .mockResolvedValueOnce(jsonResponse(403, {
          code: 'NOT_CANCELABLE_PAYMENT',
          message: '취소 할 수 없는 결제 입니다.',
        }))
        .mockResolvedValueOnce(jsonResponse(200, donePayment({ method: '휴대폰', card: null })));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.confirm(await confirmInput());

      expect(fetchImpl).toHaveBeenCalledTimes(3);
      expect(outcome.outcome).toBe('needs_review');
      expect(outcome.reasonCode).toBe('provider_method_not_allowed');
      expect(outcome.evidence).toEqual({
        providerPaymentKey: PAYMENT_KEY,
        resultCode: 'DONE_method_not_allowed',
        paymentMethod: '휴대폰',
      });
    });

    it('취소 응답이 유실돼도 fresh 조회가 전액 취소면 declined로 닫는다', async () => {
      const fetchImpl = vi.fn()
        .mockResolvedValueOnce(jsonResponse(200, donePayment({ method: '계좌이체', card: null })))
        .mockRejectedValueOnce(new Error('network down'))
        .mockResolvedValueOnce(jsonResponse(200, canceledAs('계좌이체')));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.confirm(await confirmInput());

      expect(outcome.outcome).toBe('declined');
      expect(outcome.evidence?.resultCode).toBe('CANCELED_method_not_allowed');
    });

    it('확인 조회가 다른 상점 결제면 취소 성공으로 읽지 않는다', async () => {
      const fetchImpl = vi.fn()
        .mockResolvedValueOnce(jsonResponse(200, donePayment({ method: '계좌이체', card: null })))
        .mockResolvedValueOnce(jsonResponse(200, canceledAs('계좌이체')))
        .mockResolvedValueOnce(jsonResponse(200, { ...canceledAs('계좌이체'), mId: 'tosspayments' }));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.confirm(await confirmInput());

      expect(outcome.outcome).toBe('needs_review');
      expect(outcome.reasonCode).toBe('provider_method_not_allowed');
    });

    it.each([
      ['문서에 없는 수단', { method: '해외간편결제', card: null }],
      ['method 누락', { method: null, card: null }],
    ])('%s의 DONE은 취소 조건을 문서로 확인할 수 없어 취소하지 않고 needs_review다', async (_label, override) => {
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(200, donePayment(override)));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.confirm(await confirmInput());

      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(outcome.outcome).toBe('needs_review');
      expect(outcome.reasonCode).toBe('provider_method_not_allowed');
      expect(outcome.evidence?.resultCode).toBe('DONE_method_not_allowed');
    });

    it('reconcile 조회의 허용 밖 수단 DONE도 같은 가드로 취소한다 — 웹훅 경로에서 approved가 되지 않는다', async () => {
      const fetchImpl = vi.fn()
        .mockResolvedValueOnce(jsonResponse(200, donePayment({ method: '계좌이체', card: null })))
        .mockResolvedValueOnce(jsonResponse(200, canceledAs('계좌이체')))
        .mockResolvedValueOnce(jsonResponse(200, canceledAs('계좌이체')));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.reconcile(ATTEMPT);

      expect(fetchImpl).toHaveBeenCalledTimes(3);
      expect(fetchImpl.mock.calls[1]![1].headers['idempotency-key']).toBe(`cancel-method:${ATTEMPT.id}`);
      expect(outcome.outcome).toBe('declined');
      expect(outcome.reasonCode).toBe('provider_method_not_allowed');
    });

    it('카드·간편결제는 취소 없이 approved다(회귀)', async () => {
      for (const method of ['카드', '간편결제']) {
        const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(200, donePayment({ method })));
        const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

        const outcome = await tossGateway.confirm(await confirmInput());

        expect(fetchImpl).toHaveBeenCalledTimes(1);
        expect(outcome.outcome).toBe('approved');
      }
    });
  });

  /*
   * 해외카드(원화 인증) MID iconsi8sr4 — 사용자 결정(2026-11-12)으로 허용 목록·MID 대조에만
   * 넣는다. 결제 어드민에서 이 MID가 결제 UI에 붙어 결제가 들어오면 우리 상점 결제로 판정한다.
   * 알리페이처럼 나중에 계약하는 MID는 바인딩의 additionalMerchantIds(env)로 더한다.
   */
  describe('허용 MID — 해외카드·env로 더한 MID', () => {
    it.each([
      ['테스트 키', CLIENT_KEY, SECRET_KEY, OVERSEAS_MERCHANT_ID],
      ['라이브 키', LIVE_CLIENT_KEY, LIVE_SECRET_KEY, LIVE_OVERSEAS_MERCHANT_ID],
    ])('%s 게이트웨이는 해외카드 MID(%s)의 DONE을 approved로 판정한다', async (_label, clientKey, secretKey, mid) => {
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(200, donePayment({ mId: mid })));
      const { gateway: tossGateway } = gateway({
        fetch: fetchImpl as unknown as typeof fetch,
        clientKey,
        secretKey,
      });

      const outcome = await tossGateway.confirm(await confirmInput({}, ATTEMPT, { clientKey, secretKey }));

      expect(outcome.outcome).toBe('approved');
      expect(outcome.reasonCode).toBe('provider_approved');
    });

    it('테스트 키 게이트웨이는 라이브 해외카드 MID(t 접두 없음)를 격리한다', async () => {
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(200, donePayment({ mId: LIVE_OVERSEAS_MERCHANT_ID })));
      const { gateway: tossGateway } = gateway({ fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.confirm(await confirmInput());

      expect(outcome.outcome).toBe('needs_review');
      expect(outcome.reasonCode).toBe('provider_merchant_mismatch');
    });

    it('바인딩에 더한 MID만 허용하고, 더하지 않은 MID는 그대로 격리한다', async () => {
      const binding = { variantKey: 'ICONS', additionalMerchantIds: ['iconsalipy1'] };
      const added = vi.fn().mockResolvedValue(jsonResponse(200, donePayment({ mId: 'ticonsalipy1' })));
      const approved = await gateway({ fetch: added as unknown as typeof fetch, merchantBinding: binding })
        .gateway.confirm(await confirmInput({}, ATTEMPT, { merchantBinding: binding }));
      expect(approved.outcome).toBe('approved');

      const notAdded = vi.fn().mockResolvedValue(jsonResponse(200, donePayment({ mId: 'ticonsalipy1' })));
      const isolated = await gateway({ fetch: notAdded as unknown as typeof fetch })
        .gateway.confirm(await confirmInput());
      expect(isolated.outcome).toBe('needs_review');
      expect(isolated.reasonCode).toBe('provider_merchant_mismatch');
    });
  });

  /*
   * 결제 UI 바인딩 꺼짐(TOSS_WIDGET_VARIANT_KEY 없음) = 지금 동작. 위젯은 SDK 기본 DEFAULT 결제
   * UI(다른 서비스와 함께 쓰는 구 MID gsangwbzqu, 테스트 tgsangwbzqu)를 그리므로 상점(MID)·결제
   * 수단을 대조하지 않는다 — 대조를 켜면 지금 들어오는 모든 결제가 격리된다(계약 #15: 스위치
   * OFF면 동작이 바뀌지 않는다). paymentKey 우선 조회는 바인딩과 무관한 #559 수정이라 그대로다.
   */
  describe('결제 UI 바인딩 꺼짐(지금 동작)', () => {
    const DEFAULT_UI_MID = 'tgsangwbzqu';
    const unbound = { merchantBinding: null } as const;

    it('prepare payload에 variantKey를 싣지 않는다 — 지금 payload 그대로다', async () => {
      const { gateway: tossGateway } = gateway(unbound);
      const prepared = await tossGateway.prepare(ATTEMPT);
      if (prepared.action.kind !== 'client_sdk') throw new Error('unreachable');

      expect(prepared.action.payload).not.toHaveProperty('variantKey');
      expect(Object.keys(prepared.action.payload)).toEqual([
        'provider',
        'clientKey',
        'customerKey',
        'orderId',
        'orderName',
        'amount',
        'currency',
        'successUrl',
        'failUrl',
      ]);
    });

    it('DEFAULT 결제 UI MID의 승인 200 DONE은 approved다', async () => {
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(200, donePayment({ mId: DEFAULT_UI_MID })));
      const { gateway: tossGateway } = gateway({ ...unbound, fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.confirm(await confirmInput({}, ATTEMPT, unbound));

      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(outcome.outcome).toBe('approved');
      expect(outcome.reasonCode).toBe('provider_approved');
    });

    it('카드·간편결제 밖 수단(계좌이체)의 DONE도 취소하지 않고 approved다', async () => {
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(200, donePayment({
        mId: DEFAULT_UI_MID,
        method: '계좌이체',
        card: null,
      })));
      const { gateway: tossGateway } = gateway({ ...unbound, fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.confirm(await confirmInput({}, ATTEMPT, unbound));

      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(outcome.outcome).toBe('approved');
    });

    it('가상계좌 가드는 바인딩과 무관하게 그대로다(입금 전 즉시 취소 → declined)', async () => {
      const waiting = donePayment({
        mId: DEFAULT_UI_MID,
        status: 'WAITING_FOR_DEPOSIT',
        method: '가상계좌',
        card: null,
        virtualAccount: { accountNumber: 'X', dueDate: '2026-09-02T00:00:00+09:00' },
      });
      const fetchImpl = vi.fn()
        .mockResolvedValueOnce(jsonResponse(200, waiting))
        .mockResolvedValueOnce(jsonResponse(200, { ...waiting, status: 'CANCELED' }));
      const { gateway: tossGateway } = gateway({ ...unbound, fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.confirm(await confirmInput({}, ATTEMPT, unbound));

      expect(outcome.outcome).toBe('declined');
      expect(outcome.reasonCode).toBe('provider_method_not_allowed');
    });

    it('reconcile·confirm 재확인 조회도 DEFAULT 결제 UI MID를 판정에 쓴다', async () => {
      const reconcileFetch = vi.fn().mockResolvedValue(jsonResponse(200, donePayment({ mId: DEFAULT_UI_MID })));
      const reconciled = await gateway({ ...unbound, fetch: reconcileFetch as unknown as typeof fetch })
        .gateway.reconcile(ATTEMPT);
      expect(reconciled.outcome).toBe('approved');

      // 5xx 뒤 재확인은 콜백 paymentKey 조회다 — 이 경로는 바인딩과 무관하다.
      const recheckFetch = vi.fn()
        .mockResolvedValueOnce(jsonResponse(500, { code: 'FAILED_INTERNAL_SYSTEM_PROCESSING', message: 'x' }))
        .mockResolvedValueOnce(jsonResponse(200, donePayment({ mId: DEFAULT_UI_MID })));
      const rechecked = await gateway({ ...unbound, fetch: recheckFetch as unknown as typeof fetch })
        .gateway.confirm(await confirmInput({}, ATTEMPT, unbound));
      expect(recheckFetch.mock.calls[1]![0]).toBe(`https://api.tosspayments.com/v1/payments/${PAYMENT_KEY}`);
      expect(rechecked.outcome).toBe('approved');
      expect(rechecked.reasonCode).toBe('provider_approved_after_recheck');
    });

    it('환불은 DEFAULT 결제 UI MID 결제도 취소를 발행하고 fresh 조회로 확인한다', async () => {
      const canceled = donePayment({
        mId: DEFAULT_UI_MID,
        status: 'CANCELED',
        balanceAmount: 0,
        cancels: [{ cancelAmount: ATTEMPT.amount, cancelStatus: 'DONE', transactionKey: 'TX1' }],
      });
      const fetchImpl = vi.fn()
        .mockResolvedValueOnce(jsonResponse(200, donePayment({ mId: DEFAULT_UI_MID })))
        .mockResolvedValueOnce(jsonResponse(200, canceled))
        .mockResolvedValueOnce(jsonResponse(200, canceled));
      const { gateway: tossGateway } = gateway({ ...unbound, fetch: fetchImpl as unknown as typeof fetch });

      const outcome = await tossGateway.refund({
        attempt: ATTEMPT,
        idempotencyKey: `refund:${ATTEMPT.id}`,
        amount: ATTEMPT.amount,
        reason: '엑스스퀘어 주문 취소',
        providerPaymentKey: PAYMENT_KEY,
      });

      expect(fetchImpl).toHaveBeenCalledTimes(3);
      expect(fetchImpl.mock.calls[1]![0]).toBe(`https://api.tosspayments.com/v1/payments/${PAYMENT_KEY}/cancel`);
      expect(outcome.outcome).toBe('approved');
      expect(outcome.reasonCode).toBe('provider_cancel_confirmed');
    });

    /*
     * 라이브 키를 바인딩 없이 쓰면 실결제가 DEFAULT 결제 UI의 구 MID(다른 서비스와 공유)에 잡힌다.
     * 빌드 가드가 먼저 막고, 게이트웨이도 같은 규칙으로 만들어지지 않는다.
     */
    it('라이브 키는 바인딩 없이 게이트웨이를 만들지 않는다', () => {
      expect(() => gateway({ ...unbound, clientKey: LIVE_CLIENT_KEY, secretKey: LIVE_SECRET_KEY }))
        .toThrow('invalid_toss_configuration');
      expect(() => gateway({ clientKey: LIVE_CLIENT_KEY, secretKey: LIVE_SECRET_KEY })).not.toThrow();
    });
  });

  describe('결제 UI 바인딩 설정', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    function gatewayFromEnvironment() {
      return createTossPaymentGateway({
        clientKey: CLIENT_KEY,
        secretKey: SECRET_KEY,
        siteUrl: SITE_URL,
        fetch: vi.fn() as unknown as typeof fetch,
        now: () => NOW,
      });
    }

    it('옵션을 생략하면 서버 env TOSS_WIDGET_VARIANT_KEY를 읽어 payload에 싣는다', async () => {
      vi.stubEnv('TOSS_WIDGET_VARIANT_KEY', 'ICONS');
      const prepared = await gatewayFromEnvironment().prepare(ATTEMPT);
      if (prepared.action.kind !== 'client_sdk') throw new Error('unreachable');
      expect(prepared.action.payload.variantKey).toBe('ICONS');
    });

    it('env가 없거나 비었으면 바인딩 꺼짐 — payload에 variantKey가 없다', async () => {
      for (const value of [undefined, '', '  ']) {
        vi.stubEnv('TOSS_WIDGET_VARIANT_KEY', value);
        const prepared = await gatewayFromEnvironment().prepare(ATTEMPT);
        if (prepared.action.kind !== 'client_sdk') throw new Error('unreachable');
        expect(prepared.action.payload).not.toHaveProperty('variantKey');
      }
    });

    it('구 연동 env NEXT_PUBLIC_TOSS_PAYMENT_METHOD_VARIANT_KEY는 읽지 않는다', async () => {
      vi.stubEnv('TOSS_WIDGET_VARIANT_KEY', undefined);
      vi.stubEnv('NEXT_PUBLIC_TOSS_PAYMENT_METHOD_VARIANT_KEY', 'ICONS_REVIEW');
      const prepared = await gatewayFromEnvironment().prepare(ATTEMPT);
      if (prepared.action.kind !== 'client_sdk') throw new Error('unreachable');
      expect(prepared.action.payload).not.toHaveProperty('variantKey');
    });

    it.each([
      ['DEFAULT', { TOSS_WIDGET_VARIANT_KEY: 'DEFAULT' }],
      ['형식 밖 variantKey', { TOSS_WIDGET_VARIANT_KEY: 'ICONS UI' }],
      ['형식 밖 추가 MID', { TOSS_WIDGET_VARIANT_KEY: 'ICONS', TOSS_ADDITIONAL_MERCHANT_IDS: 'bad id' }],
    ])('env가 %s면 DEFAULT로 조용히 떨어지지 않고 게이트웨이를 만들지 않는다', (_label, environment) => {
      for (const [name, value] of Object.entries(environment)) vi.stubEnv(name, value);
      expect(() => gatewayFromEnvironment()).toThrow('invalid_toss_configuration');
    });

    it.each([
      ['DEFAULT', { variantKey: 'DEFAULT' }],
      ['공백 낀 variantKey', { variantKey: ' ICONS' }],
      ['형식 밖 추가 MID', { variantKey: 'ICONS', additionalMerchantIds: ['bad id'] }],
    ])('옵션이 %s면 게이트웨이를 만들지 않는다', (_label, merchantBinding) => {
      expect(() => gateway({ merchantBinding })).toThrow('invalid_toss_configuration');
    });
  });
});
