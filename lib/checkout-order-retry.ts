/**
 * 주문 생성 혼잡 재시도(2026-11-23 예약판매 동접 대비).
 *
 * 주문 생성 RPC는 장바구니의 모든 상품 행을 잠그므로 같은 상품을 담은 주문은 한 줄로 처리된다. 결제가 한꺼번에
 * 몰리면 잠금 대기(8초)를 넘긴 주문이 오류로 돌아온다. 그 오류를 고객에게 바로 보이지 않고, 같은 주문서 키로
 * 서버가 다시 시도해 '조금 기다림'으로 바꾼다.
 *
 * 다시 보내는 것은 DB가 주문을 만들지 않고 되돌렸음이 확실한 오류뿐이다 — 잠금 대기·문장 시간 초과·교착·직렬화
 * 실패(트랜잭션 롤백)와 API 연결 풀 대기·연결 실패(요청이 DB에 닿지 않음). 네트워크 오류처럼 결과를 모르는 경우는
 * 다시 보내지 않는다. 같은 키의 재요청은 DB가 원래 주문으로 돌려주므로(checkout_draft_used) 이중 주문은 없다.
 *
 * 재고 잠금 경합(PT409 `goods_group_retry`)도 다시 보낸다(T3-F06, 2026-12-01). 결제하지 않고 나갔다가 다시 주문하면 DB가 이전
 * 미결제 주문을 닫으며 재고를 돌려주는데, 그 상품 행을 다른 주문이 잡고 있으면 기다리지 않고(FOR UPDATE NOWAIT) 이 오류로
 * 트랜잭션을 통째로 되돌린다 — 주문은 만들어지지 않았고 잠금은 금방 풀린다. PT409를 통째로 넣지는 않는다: 같은 코드의
 * checkout_draft_used·checkout_payment_in_progress는 다시 보내도 결과가 같은 확정 거절이라 메시지까지 본다.
 */

const TRANSIENT_ORDER_ERROR_CODES = new Set([
  '55P03', // lock_not_available — lock_timeout
  '57014', // query_canceled — statement_timeout
  '40P01', // deadlock_detected
  '40001', // serialization_failure
  'PGRST000', // PostgREST가 DB에 연결하지 못했다
  'PGRST003', // PostgREST 연결 풀 대기 시간 초과
]);

export interface OrderRpcError { code?: string | null; message?: string | null }

/** 재고를 함께 바꾸는 다른 트랜잭션이 상품 행을 잡고 있어 DB가 기다리지 않고 되돌린 오류(PT409 + 메시지 goods_group_retry). */
export function isGoodsLockRetryError(error: OrderRpcError | null | undefined): boolean {
  return error?.code === 'PT409' && typeof error.message === 'string' && error.message.trim() === 'goods_group_retry';
}

export function isTransientOrderError(error: OrderRpcError | null | undefined): boolean {
  return (typeof error?.code === 'string' && TRANSIENT_ORDER_ERROR_CODES.has(error.code)) || isGoodsLockRetryError(error);
}

const LOCK_CONTENTION_ERROR_CODES = new Set([
  '55P03', // lock_not_available — lock_timeout·NOWAIT
  '40P01', // deadlock_detected
  '40001', // serialization_failure
]);

/**
 * 잠금 경합으로 DB가 트랜잭션을 되돌린 오류만(잠금 대기 초과·교착·직렬화 실패·재고 잠금 경합). 권한·상태·증거 불일치 같은
 * 확정 거절과, 결과를 모르는 오류(문장 시간 초과·연결 실패)는 넣지 않는다.
 */
export function isLockContentionError(error: OrderRpcError | null | undefined): boolean {
  return (typeof error?.code === 'string' && LOCK_CONTENTION_ERROR_CODES.has(error.code)) || isGoodsLockRetryError(error);
}

/** 화면이 '주문이 많아 처리 중'으로 바꾸는 시점(주문서 제출 뒤). */
export const ORDER_BUSY_NOTICE_DELAY_MS = 3_000;
/** 이 시간 안에서만 다시 시작한다. 한 번의 시도는 잠금 대기 한도(8초)까지 걸릴 수 있다. */
export const ORDER_BUSY_RETRY_BUDGET_MS = 25_000;
/** 재시도 사이 기다림(지터 0.5~1.5배). 한꺼번에 실패한 주문들이 같은 순간 다시 몰리지 않게 퍼뜨린다. */
export const ORDER_BUSY_RETRY_DELAYS_MS = [300, 700, 1_500, 2_500, 3_500] as const;

export interface OrderRetryOptions {
  budgetMs?: number;
  delaysMs?: readonly number[];
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  onRetry?: (attempt: number, code: string) => void;
  /** 다시 보낼 오류의 판정. 기본은 주문 생성의 일시 혼잡(isTransientOrderError). */
  isTransient?: (error: OrderRpcError | null | undefined) => boolean;
}

const defaultSleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/** 일시적 혼잡 오류면 예산 안에서 다시 부르고, 마지막 결과(성공·일반 오류·끝난 혼잡 오류)를 그대로 돌려준다. */
export async function retryTransientOrderErrors<T extends { error: OrderRpcError | null }>(
  attempt: () => PromiseLike<T>,
  options: OrderRetryOptions = {},
): Promise<T> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const random = options.random ?? Math.random;
  const delays = options.delaysMs ?? ORDER_BUSY_RETRY_DELAYS_MS;
  const budgetMs = options.budgetMs ?? ORDER_BUSY_RETRY_BUDGET_MS;
  const isTransient = options.isTransient ?? isTransientOrderError;
  const startedAt = now();
  let result = await attempt();
  for (let index = 0; index < delays.length && isTransient(result.error); index += 1) {
    const delay = Math.round(delays[index] * (0.5 + random()));
    if (now() - startedAt + delay > budgetMs) break;
    options.onRetry?.(index + 1, result.error?.code ?? '');
    await sleep(delay);
    result = await attempt();
  }
  return result;
}

/** 환불 확인 뒤 완료 RPC를 다시 부르는 간격(지터 0.5~1.5배) — 세 번까지. */
export const REFUND_COMPLETION_RETRY_DELAYS_MS = [300, 700, 1_500] as const;

/**
 * 결제사 환불이 확인된 뒤의 완료 RPC(취소·부분취소 확정)를 잠금 경합에 한해 짧게 다시 부른다(T3-F01, 2026-12-01).
 *
 * 완료 RPC는 재고를 돌려주며 상품 행을 기다리지 않고 잠근다(FOR UPDATE NOWAIT). 같은 상품에 주문이 몰리는 동안에는 그 잠금이
 * 자주 실패해, 돈은 이미 돌려줬는데 주문 확정만 '확인 필요'로 넘어가 운영자가 건별로 다시 눌러야 했다. 잠금 경합은 DB가
 * 트랜잭션을 통째로 되돌린 것이고 완료 RPC는 멱등이라(이미 완료면 그대로 돌려준다) 다시 불러도 이중 처리되지 않는다.
 * 다 써도 실패하면 마지막 오류를 그대로 돌려준다 — 호출부가 지금처럼 '확인 필요'로 남긴다.
 */
export function retryRefundCompletion<T extends { error: OrderRpcError | null }>(
  attempt: () => PromiseLike<T>,
  options: OrderRetryOptions = {},
): Promise<T> {
  return retryTransientOrderErrors(attempt, {
    delaysMs: REFUND_COMPLETION_RETRY_DELAYS_MS,
    budgetMs: 10_000,
    isTransient: isLockContentionError,
    ...options,
  });
}
