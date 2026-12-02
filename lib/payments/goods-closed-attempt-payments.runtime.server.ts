import 'server-only';

import { after } from 'next/server';
import { sendClosedAttemptRefundEmail } from '../email/transactional.server';
import { createServiceClient } from '../supabase/service';
import { createRuntimeAttemptPaymentGateway } from '../subscriptions/payment-dispatch.server';
import {
  createClosedAttemptPaymentRepository,
  createClosedAttemptPaymentResolver,
  type ClosedAttemptPaymentClaim,
  type ClosedAttemptPaymentResult,
} from './goods-closed-attempt-payments.server';
import { getPaymentGateway } from './runtime-gateway';

type ServiceClient = ReturnType<typeof createServiceClient>;

/** 토스 굿즈 결제의 조회·전액 취소(게이트웨이 reconcile·refund)로 닫힌 시도의 결제를 마무리하고, 자동 환불이면 고객에게 알린다. */
export function createRuntimeClosedAttemptPayments(service: ServiceClient = createServiceClient()) {
  const repository = createClosedAttemptPaymentRepository(service);
  const resolve = createClosedAttemptPaymentResolver({
    gateway: createRuntimeAttemptPaymentGateway(service, 'toss', getPaymentGateway('toss')),
    settle: repository.settle,
  });
  /**
   * 자동 환불 안내 메일을 보낸다. 보냈거나 보낼 수 없음이 확정되면(받는 사람 없음 등) 끝으로 남기고, 실패면 남기지 않아 10분 주기 재확인이
   * 다시 보낸다(dedupe 키가 시도 id라 이미 보낸 메일은 다시 나가지 않는다).
   */
  async function notifyRefund(attemptId: string, orderId: string): Promise<'sent' | 'skipped' | 'failed'> {
    const sent = await sendClosedAttemptRefundEmail(orderId, attemptId);
    if (sent.status === 'failed') {
      console.error(`[payments/goods] closed attempt refund email failed (attempt:${attemptId})`);
      return 'failed';
    }
    await repository.markRefundNotified(attemptId);
    return sent.status;
  }
  async function finish(claim: ClosedAttemptPaymentClaim): Promise<ClosedAttemptPaymentResult> {
    const result = await resolve(claim);
    // 처음 환불로 닫힌 때만 여기서 보낸다. 실패하면 재확인이 다시 보낸다.
    if (result.resolution === 'refunded' && result.settlement?.transitioned) {
      try {
        await notifyRefund(claim.attempt.id, result.settlement.orderId);
      } catch {
        console.error(`[payments/goods] closed attempt refund notice failed (attempt:${claim.attempt.id})`);
      }
    }
    return result;
  }
  return {
    note: repository.note,
    /** 이 시도의 처리 차례를 잡아 마무리한다. 다른 처리자가 쥐었거나 이미 닫혔으면 null. */
    async resolveNow(attemptId: string): Promise<ClosedAttemptPaymentResult | null> {
      const claim = await repository.claim(attemptId);
      return claim ? finish(claim) : null;
    },
    /** 재확인 때가 된 건들(10분 주기 크론). */
    claimDue: repository.claimDue,
    finish,
    /** 보내지 못한 자동 환불 안내 메일을 다시 보낸다(10분 주기 크론). */
    claimRefundNotices: repository.claimRefundNotices,
    notifyRefund,
  };
}

/**
 * 웹훅 응답 뒤에 처리한다(조회·취소·재조회가 웹훅 응답 예산 10초를 넘을 수 있다). 실패해도 관측은 이미 남았으므로 5분 임대가 풀린 뒤
 * 10분 주기 재확인이 같은 건을 다시 처리한다(취소 멱등키가 시도마다 고정이라 두 번 취소되지 않는다).
 */
export function resolveClosedAttemptPaymentAfterResponse(attemptId: string): void {
  const work = async () => {
    try {
      await createRuntimeClosedAttemptPayments().resolveNow(attemptId);
    } catch {
      console.error(`[payments/goods] closed attempt payment resolution failed (attempt:${attemptId})`);
    }
  };
  try {
    after(work);
  } catch {
    void work();
  }
}
