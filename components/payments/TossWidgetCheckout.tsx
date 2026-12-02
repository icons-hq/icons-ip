'use client';

import {
  ANONYMOUS,
  loadTossPayments,
  type TossPaymentsSDK,
} from '@tosspayments/tosspayments-sdk';
import { useEffect, useMemo, useRef, useState } from 'react';
// 키·주문번호 형식은 toss-config.mjs 하나만 본다 — 사본이 갈라지면 유효한 발급
// 키나 주문번호가 브라우저에서 조용히 거절된다. gsk(시크릿) 키는 gck 판정에
// 걸려 자동으로 거절된다 — 브라우저에 시크릿 키가 실리는 경로를 막는다.
import {
  isTossClientKey,
  isTossProviderOrderId,
  isTossWidgetVariantKey,
} from '@/lib/payments/toss-config.mjs';

export const TOSS_PAYMENT_METHODS_ID = 'toss-payment-methods';
export const TOSS_AGREEMENT_ID = 'toss-agreement';
export const TOSS_PAYMENT_METHODS_SELECTOR = `#${TOSS_PAYMENT_METHODS_ID}`;
export const TOSS_AGREEMENT_SELECTOR = `#${TOSS_AGREEMENT_ID}`;

/** 서버 어댑터(toss-gateway.server.ts prepare)가 만드는 평면 레코드의 키 집합. */
const TOSS_PAYLOAD_KEYS = new Set([
  'provider',
  'clientKey',
  'customerKey',
  'variantKey',
  'overseasVariantKey',
  'orderId',
  'orderName',
  'amount',
  'currency',
  'successUrl',
  'failUrl',
]);

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

export interface TossCheckoutPayload {
  readonly provider: 'toss';
  readonly clientKey: string;
  readonly customerKey: 'ANONYMOUS';
  /**
   * 결제 UI variantKey — 결제의 MID를 정한다. 서버 env TOSS_WIDGET_VARIANT_KEY(결제 UI 바인딩)가
   * 켜졌을 때만 prepare payload에 실린다. 없으면 SDK 기본 DEFAULT 결제 UI를 그린다(지금 동작).
   */
  readonly variantKey?: string;
  /**
   * 해외 발급 카드 전용 결제 UI(해외카드 MID만 연결)의 variantKey. 서버 env TOSS_OVERSEAS_CARD_VARIANT_KEY가 있을 때만
   * 실린다. 있으면 주문서가 '해외 발급 카드로 결제' 선택지를 보이고, 고르면 이 결제 UI로 다시 그린다.
   */
  readonly overseasVariantKey?: string;
  readonly orderId: string;
  readonly orderName: string;
  readonly amount: number;
  readonly currency: 'KRW';
  readonly successUrl: string;
  readonly failUrl: string;
}

export interface TossWidgetController {
  /** Redirect 방식 결제 요청. 성공하면 successUrl로 이탈한다. */
  requestPayment(): Promise<void>;
  /** 쿠폰 등으로 금액이 바뀌면 setAmount를 다시 불러 위젯 금액을 맞춘다. */
  updateAmount(value: number): Promise<void>;
  /** 결제 UI·약관 UI를 모두 제거한다. 한 페이지에 결제 UI 2개는 불가. */
  destroy(): Promise<void>;
  /** 필수 약관 동의 상태 구독. 등록 즉시 현재 상태로 한 번 호출한다. */
  onAgreementChange(callback: (agreedRequiredTerms: boolean) => void): void;
}

export interface TossWidgetDeps {
  readonly loadTossPayments?: (clientKey: string) => Promise<TossPaymentsSDK>;
}

/*
 * requestPayment() reject 사유별 안내. 코드와 메시지는 토스 SDK 에러 코드 문서(문서 44
 * "주문서형, 결제창형 에러")와 SDK 2.8.1 타입의 requestPayment @throws 목록을 따른다.
 * reject 객체의 `code`로 구분한다(문서 57 예시 `error.code === 'USER_CANCEL'`).
 * 위젯이 자체 안내를 띄우는지는 문서에 명시되지 않았으므로 우리 문구를 함께 둔다.
 * 구매자가 결제창을 닫은 USER_CANCEL은 오류가 아니라서 안내하지 않는다. 표 밖 코드는
 * 공통 문구로 덮어 SDK 원문이 화면에 새지 않게 한다.
 */
const TOSS_REQUEST_ERROR_COPY = new Map<string, string>([
  ['NOT_SELECTED_PAYMENT_METHOD', '결제수단을 선택해주세요.'],
  ['NEED_CARD_PAYMENT_DETAIL', '카드사와 할부 기간을 선택해주세요.'],
  ['NEED_AGREEMENT_WITH_REQUIRED_TERMS', '필수 약관에 동의해주세요.'],
  ['PROVIDER_STATUS_UNHEALTHY', '카드사·은행 등 결제 기관에 일시적인 문제가 있어요. 다른 결제수단을 선택해주세요.'],
  ['UNSUPPORTED_TEST_PHASE_PAYMENT_METHOD', '지금은 이 결제수단을 쓸 수 없어요. 다른 결제수단을 선택해주세요.'],
  ['INVALID_METHOD_TRANSACTION', '이미 결제 요청을 처리하고 있어요. 잠시 후 다시 시도해주세요.'],
  ['NETWORK_ERROR', '네트워크 연결을 확인한 뒤 다시 시도해주세요.'],
]);
const TOSS_REQUEST_ERROR_FALLBACK = '결제창을 열지 못했습니다. 잠시 후 다시 시도해주세요.';

/** reject 값을 안내 문구로. 구매자 취소면 null(안내 없음). */
export function tossRequestPaymentErrorCopy(error: unknown): string | null {
  const code = typeof error === 'object' && error !== null && 'code' in error
    ? (error as { code?: unknown }).code
    : undefined;
  if (code === 'USER_CANCEL') return null;
  return (typeof code === 'string' ? TOSS_REQUEST_ERROR_COPY.get(code) : undefined)
    ?? TOSS_REQUEST_ERROR_FALLBACK;
}

function isSafeRedirectUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || (
      url.protocol === 'http:'
      && (url.hostname === 'localhost' || url.hostname === '127.0.0.1')
    );
  } catch {
    return false;
  }
}

/**
 * 신뢰할 수 없는 직렬화 값을 서버 어댑터가 만드는 정확한 평면 payload로 좁힌다.
 * 허용 키 밖의 값이 하나라도 있으면 통째로 버린다 — provider 원문이 클라이언트
 * SDK로 새는 경로를 만들지 않는다.
 */
export function parseTossCheckoutPayload(payload: unknown): TossCheckoutPayload | null {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return null;

  try {
    const candidate = payload as Record<string, unknown>;
    if (Object.keys(candidate).some((key) => !TOSS_PAYLOAD_KEYS.has(key))) return null;

    const {
      provider,
      clientKey,
      customerKey,
      variantKey,
      overseasVariantKey,
      orderId,
      orderName,
      amount,
      currency,
      successUrl,
      failUrl,
    } = candidate;

    if (provider !== 'toss') return null;
    if (typeof clientKey !== 'string' || !isTossClientKey(clientKey)) return null;
    if (customerKey !== 'ANONYMOUS') return null;
    // variantKey는 서버의 결제 UI 바인딩이 켜졌을 때만 실린다(없으면 SDK 기본 DEFAULT — 지금
    // 동작). 실렸다면 서버가 보낼 수 있는 값(형식 안, DEFAULT 아님)이어야 한다 — 형식 밖 값을
    // 조용히 넘기지 않고 payload째 버린다. 키만 있고 값이 undefined인 것도 거절한다.
    if ('variantKey' in candidate && !isTossWidgetVariantKey(variantKey)) return null;
    // 해외 카드 결제 UI는 국내 결제 UI 바인딩이 있을 때만, 그와 다른 값으로만 온다.
    if ('overseasVariantKey' in candidate && (
      typeof variantKey !== 'string' || !isTossWidgetVariantKey(overseasVariantKey) || overseasVariantKey === variantKey
    )) return null;
    if (typeof orderId !== 'string' || !isTossProviderOrderId(orderId)) return null;
    if (
      typeof orderName !== 'string'
      || orderName.length < 1
      || orderName.length > 100
      || CONTROL_CHARACTERS.test(orderName)
    ) return null;
    if (!Number.isSafeInteger(amount)) return null;
    if ((amount as number) < 100 || (amount as number) > 999_999_999_999) return null;
    if (currency !== 'KRW') return null;
    if (typeof successUrl !== 'string' || !isSafeRedirectUrl(successUrl)) return null;
    if (typeof failUrl !== 'string' || !isSafeRedirectUrl(failUrl)) return null;

    return {
      provider,
      clientKey,
      customerKey,
      ...(typeof variantKey === 'string' ? { variantKey } : {}),
      ...(typeof overseasVariantKey === 'string' ? { overseasVariantKey } : {}),
      orderId,
      orderName,
      amount: amount as number,
      currency,
      successUrl,
      failUrl,
    };
  } catch {
    return null;
  }
}

/**
 * 주문서형 위젯을 문서가 정한 순서대로 띄운다. setAmount는 renderPaymentMethods
 * 전에 반드시 끝나야 하고(NotSetupAmountError), 결제 요청은 모바일에서 Promise
 * 방식을 못 쓰므로 successUrl/failUrl을 실은 Redirect 방식으로만 보낸다.
 */
export async function mountTossPaymentWidgets(
  payload: TossCheckoutPayload,
  deps: TossWidgetDeps = {},
): Promise<TossWidgetController> {
  const load = deps.loadTossPayments ?? loadTossPayments;
  const tossPayments = await load(payload.clientKey);
  // 내부 사용자 식별자를 provider에 보내지 않는다 — 비회원 결제 계약.
  const widgets = tossPayments.widgets({ customerKey: ANONYMOUS });

  await widgets.setAmount({ currency: payload.currency, value: payload.amount });

  // 결제 UI 바인딩이 켜졌으면 MID를 정하는 결제 UI(variant)를 명시한다. 결제 어드민에 그
  // variant가 없으면 SDK가 InvalidVariantKeyError로 거부하고(SDK 2.8.1 타입 @throws), DEFAULT로
  // 다시 그리지 않는다. 바인딩이 꺼져 있으면 variantKey 없이 그린다 — SDK 기본 DEFAULT, 지금
  // 동작 그대로다. 약관 UI의 variantKey는 결제 UI와 독립이라(/guides/v2/payment-widget/admin
  // 약관 설정) 어느 쪽이든 기본 약관 UI를 쓴다. 결제 UI의 언어는 코드가 아니라 결제 어드민의
  // 결제 UI 구성이 정한다 — SDK에는 언어 파라미터가 없고, 기본 결제수단은 한글로만 제공된다
  // (/guides/v2/payment-widget FAQ "영문으로 사용할 수 있나요? 아니요").
  const rendered = await Promise.allSettled([
    widgets.renderPaymentMethods(
      payload.variantKey === undefined
        ? { selector: TOSS_PAYMENT_METHODS_SELECTOR }
        : { selector: TOSS_PAYMENT_METHODS_SELECTOR, variantKey: payload.variantKey },
    ),
    widgets.renderAgreement({ selector: TOSS_AGREEMENT_SELECTOR }),
  ]);
  const [paymentMethodsResult, agreementResult] = rendered;
  if (paymentMethodsResult.status === 'rejected' || agreementResult.status === 'rejected') {
    // 한쪽만 그려진 채로 남기지 않는다 — 결제 버튼은 실패 상태로 잠긴다.
    await Promise.allSettled(rendered.flatMap((result) => (
      result.status === 'fulfilled' ? [result.value.destroy()] : []
    )));
    throw paymentMethodsResult.status === 'rejected'
      ? paymentMethodsResult.reason
      : (agreementResult as PromiseRejectedResult).reason;
  }
  const paymentMethodWidget = paymentMethodsResult.value;
  const agreementWidget = agreementResult.value;

  // 2026-09-01 문서 테스트 키 실측: 필수 약관은 기본 동의(체크) 상태로 렌더되고
  // agreementStatusChange는 초기 상태를 통지하지 않는다(변경 시에만 발화). 초기
  // false로 잠그면 버튼이 영구히 잠기므로 동의 상태로 시작하고, 사용자가 체크를
  // 풀면 이벤트 값으로 잠근다.
  let agreedRequiredTerms = true;
  let subscriber: ((agreed: boolean) => void) | null = null;
  agreementWidget.on('agreementStatusChange', (status) => {
    agreedRequiredTerms = status.agreedRequiredTerms === true;
    subscriber?.(agreedRequiredTerms);
  });

  return {
    async requestPayment() {
      await widgets.requestPayment({
        orderId: payload.orderId,
        orderName: payload.orderName,
        successUrl: payload.successUrl,
        failUrl: payload.failUrl,
      });
    },
    async updateAmount(value: number) {
      await widgets.setAmount({ currency: payload.currency, value });
    },
    async destroy() {
      subscriber = null;
      // 한쪽 destroy가 실패해도 나머지를 반드시 정리한다.
      await Promise.allSettled([paymentMethodWidget.destroy(), agreementWidget.destroy()]);
    },
    onAgreementChange(callback) {
      subscriber = callback;
      callback(agreedRequiredTerms);
    },
  };
}

interface TossWidgetCheckoutProps {
  readonly payload: unknown;
}

export function TossWidgetCheckout({ payload }: TossWidgetCheckoutProps) {
  const parsed = useMemo(() => parseTossCheckoutPayload(payload), [payload]);
  const clientKey = parsed?.clientKey ?? null;
  const overseasVariantKey = parsed?.overseasVariantKey;
  // 해외 발급 카드 선택지. 고르면 해외카드 MID만 연결한 결제 UI로 결제창을 다시 그린다(같은 주문번호·금액).
  const [overseasCard, setOverseasCard] = useState(false);
  // 결제 UI 바인딩이 꺼져 있으면 undefined다(SDK 기본 DEFAULT) — 없는 것도 유효한 값이다.
  const variantKey = overseasCard && overseasVariantKey !== undefined ? overseasVariantKey : parsed?.variantKey;
  const orderId = parsed?.orderId ?? null;
  const orderName = parsed?.orderName ?? null;
  const currency = parsed?.currency ?? null;
  const successUrl = parsed?.successUrl ?? null;
  const failUrl = parsed?.failUrl ?? null;
  const amount = parsed?.amount ?? 0;

  // 마운트 실패 뒤 "다시 불러오기"가 올리는 회차. 키에 넣어 같은 payload로 재마운트한다.
  const [mountRound, setMountRound] = useState(0);
  // 위젯을 다시 띄워야 하는 축(금액 제외). 마운트 결과를 이 키와 함께 들고 있어
  // payload가 바뀌면 effect에서 상태를 되돌리지 않고도 '불러오는 중'으로 돌아간다.
  const mountKey = `${mountRound}|${clientKey}|${variantKey ?? ''}|${orderId}|${orderName}|${currency}|${successUrl}|${failUrl}`;

  const controllerRef = useRef<TossWidgetController | null>(null);
  // 결제 UI를 바꿔 다시 그릴 때 이전 위젯을 다 지운 뒤 새로 그린다(한 페이지에 결제 UI 2개는 불가).
  const teardownRef = useRef<Promise<unknown>>(Promise.resolve());
  // 마운트 effect는 금액을 deps에 넣지 않는다(금액 변경은 재렌더가 아니라
  // setAmount로 갱신한다). 최초 setAmount에 쓸 값만 ref로 넘긴다.
  const amountRef = useRef(amount);
  const [mounted, setMounted] = useState<{
    readonly key: string;
    readonly state: 'ready' | 'failed';
    readonly agreed: boolean;
  } | null>(null);
  const [requesting, setRequesting] = useState(false);
  const [requestError, setRequestError] = useState<string | null>(null);

  const current = mounted !== null && mounted.key === mountKey ? mounted : null;
  const mountState = current?.state ?? 'loading';
  const agreedRequiredTerms = current?.agreed ?? false;

  useEffect(() => {
    if (
      clientKey === null
      || orderId === null
      || orderName === null
      || currency === null
      || successUrl === null
      || failUrl === null
    ) return;

    let canceled = false;

    const mounting = teardownRef.current.then(() => mountTossPaymentWidgets({
      provider: 'toss',
      clientKey,
      customerKey: 'ANONYMOUS',
      ...(variantKey !== undefined ? { variantKey } : {}),
      orderId,
      orderName,
      amount: amountRef.current,
      currency,
      successUrl,
      failUrl,
    }));
    mounting
      .then((mountedController) => {
        // 정리(cleanup)가 먼저 돌았으면 아래 teardown 사슬이 이 위젯을 지운다.
        if (canceled) return;
        controllerRef.current = mountedController;
        // onAgreementChange가 등록 즉시 현재 상태(기본 동의)를 1회 통지하므로
        // ready 직후의 agreed 초기값은 컨트롤러가 결정한다.
        setMounted({ key: mountKey, state: 'ready', agreed: true });
        mountedController.onAgreementChange((agreed) => {
          if (!canceled) setMounted({ key: mountKey, state: 'ready', agreed });
        });
      })
      .catch(() => {
        if (!canceled) setMounted({ key: mountKey, state: 'failed', agreed: false });
      });

    return () => {
      canceled = true;
      controllerRef.current = null;
      teardownRef.current = mounting
        .then((mountedController) => mountedController.destroy(), () => undefined)
        .catch(() => undefined);
    };
  }, [mountKey, clientKey, variantKey, orderId, orderName, currency, successUrl, failUrl]);

  useEffect(() => {
    amountRef.current = amount;
    const controller = controllerRef.current;
    if (!controller) return;
    // 쿠폰 등으로 금액이 바뀌면 위젯 금액도 같이 옮긴다. 실패하면 화면 금액과
    // 위젯 금액이 어긋난 채 결제되지 않도록 결제 자체를 막는다.
    void controller.updateAmount(amount).catch(() => {
      setMounted({ key: mountKey, state: 'failed', agreed: false });
    });
  }, [amount, mountKey]);

  if (!parsed) {
    return (
      <p className="checkout-error" role="alert">
        결제 준비 정보를 확인하지 못했습니다. 잠시 후 다시 시도해주세요.
      </p>
    );
  }

  function handleClick() {
    const controller = controllerRef.current;
    if (!controller) return;
    setRequesting(true);
    setRequestError(null);
    // Redirect 방식이라 성공하면 이 페이지를 떠난다. reject는 사용자가 결제창을
    // 닫았거나 요청이 실패한 경우뿐이므로 버튼을 다시 열고 사유를 알려준다.
    void controller.requestPayment().catch((error: unknown) => {
      setRequesting(false);
      setRequestError(tossRequestPaymentErrorCopy(error));
    });
  }

  return (
    <div>
      {overseasVariantKey !== undefined ? (
        <label className="checkout-overseas-card">
          <input
            checked={overseasCard}
            disabled={requesting}
            onChange={(event) => {
              setRequestError(null);
              // 이전 결제 UI의 '준비됨'을 버린다. 켰다 바로 끄면 mountKey가 처음 값으로 돌아와 옛 준비 상태가
              // 그대로 맞아 버튼이 열리는데, 그 컨트롤러는 이미 지워져 클릭이 무시됐다(새로 그려질 때까지).
              setMounted(null);
              setOverseasCard(event.target.checked);
            }}
            type="checkbox"
          />
          <span>해외 발급 카드로 결제 (VISA · Mastercard · JCB · AMEX) / Card issued outside Korea</span>
        </label>
      ) : null}
      <div id={TOSS_PAYMENT_METHODS_ID} />
      <div id={TOSS_AGREEMENT_ID} />
      {mountState === 'loading' ? (
        <p role="status">결제 위젯을 불러오는 중입니다.</p>
      ) : null}
      {mountState === 'failed' ? (
        <div role="alert">
          <p className="checkout-error">결제 화면을 불러오지 못했습니다.</p>
          <button
            className="btn btn-ghost"
            onClick={() => setMountRound((round) => round + 1)}
            type="button"
          >
            결제 화면 다시 불러오기
          </button>
        </div>
      ) : null}
      <button
        className="btn btn-holo checkout-submit"
        disabled={mountState !== 'ready' || requesting || !agreedRequiredTerms}
        onClick={handleClick}
        type="button"
      >
        {requesting ? '결제창 여는 중…' : '결제하기'}
      </button>
      {mountState === 'ready' && !agreedRequiredTerms ? (
        <p role="status">필수 약관에 동의하면 결제할 수 있습니다.</p>
      ) : null}
      {requestError ? (
        <p className="checkout-error" role="alert">{requestError}</p>
      ) : null}
    </div>
  );
}
