import 'server-only';
import type {
  ConfirmOutcome,
  PaymentAttempt,
  PaymentOutcome,
  PaymentProvider,
  PaymentProviderEvidence,
} from './gateway';
import { PAYMENT_OUTCOMES } from './gateway';
import type {
  GoodsPaymentAttemptClaim,
  GoodsPaymentAttemptRepository,
  GoodsPaymentFinalization,
} from './goods-checkout';

interface RpcResult {
  readonly data: unknown;
  readonly error: { readonly message: string } | null;
}

interface RpcClient {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<RpcResult>;
}

interface AttemptRow {
  readonly id: string;
  readonly provider: PaymentProvider;
  readonly purpose: 'order';
  readonly ref_id: string;
  readonly amount: number;
  readonly currency: string;
  readonly idempotency_key: string;
  readonly provider_order_id: string;
  readonly provider_product_code: string;
  readonly expires_at: string;
}

interface ClaimRow {
  readonly claim_status: 'claimed' | 'in_progress' | 'terminal';
  readonly attempt: AttemptRow;
  readonly outcome?: PaymentOutcome;
}

const paymentOutcomeSet = new Set<PaymentOutcome>(PAYMENT_OUTCOMES);

export class GoodsPaymentRepositoryError extends Error {
  constructor(readonly code: 'goods_sale_not_open' | 'payment_paused' | 'goods_payment_repository_failed' = 'goods_payment_repository_failed') {
    super(code);
    this.name = 'GoodsPaymentRepositoryError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseAttempt(value: unknown): PaymentAttempt {
  if (!isRecord(value)) throw new GoodsPaymentRepositoryError();
  const row = value as unknown as AttemptRow;
  if (
    typeof row.id !== 'string'
    || (row.provider !== 'toss' && row.provider !== 'korpay' && row.provider !== 'nicepay')
    || row.purpose !== 'order'
    || typeof row.ref_id !== 'string'
    || !Number.isSafeInteger(row.amount)
    || row.amount <= 0
    || typeof row.currency !== 'string'
    || typeof row.idempotency_key !== 'string'
    || typeof row.provider_order_id !== 'string'
    || typeof row.provider_product_code !== 'string'
    || typeof row.expires_at !== 'string'
  ) throw new GoodsPaymentRepositoryError();

  return {
    id: row.id,
    provider: row.provider,
    purpose: row.purpose,
    refId: row.ref_id,
    amount: row.amount,
    currency: row.currency,
    idempotencyKey: row.idempotency_key,
    providerOrderId: row.provider_order_id,
    providerProductCode: row.provider_product_code,
    expiresAt: row.expires_at,
  };
}

function parseClaim(value: unknown): GoodsPaymentAttemptClaim {
  if (!isRecord(value)) throw new GoodsPaymentRepositoryError();
  const row = value as unknown as ClaimRow;
  const attempt = parseAttempt(row.attempt);
  if (row.claim_status === 'claimed') {
    return { status: 'claimed', attempt, claimToken: '' };
  }
  if (row.claim_status === 'in_progress') return { status: 'in_progress', attempt };
  if (
    row.claim_status === 'terminal'
    && typeof row.outcome === 'string'
    && paymentOutcomeSet.has(row.outcome)
  ) {
    return {
      status: 'terminal',
      attempt,
      outcome: {
        attemptId: attempt.id,
        provider: attempt.provider,
        outcome: row.outcome,
      },
    };
  }
  throw new GoodsPaymentRepositoryError();
}

async function rpc(client: RpcClient, name: string, args: Record<string, unknown>) {
  const { data, error } = await client.rpc(name, args);
  /* payment_paused: 결제 일시정지 중 DB가 새 결제 준비를 거절했다(migration 20261201130000). 주문서가 따로 안내한다. */
  if (error) throw new GoodsPaymentRepositoryError(
    error.message === 'goods_sale_not_open' || error.message === 'payment_paused' ? error.message : undefined,
  );
  return data;
}

function evidenceArgs(evidence: PaymentProviderEvidence | undefined) {
  return {
    p_provider_payment_key: evidence?.providerPaymentKey ?? null,
    p_provider_transaction_id: evidence?.providerTransactionId ?? null,
    p_provider_approval_reference: evidence?.providerApprovalReference ?? null,
    p_result_code: evidence?.resultCode ?? null,
    p_payment_method: evidence?.paymentMethod ?? null,
    p_masked_payment_method: evidence?.maskedPaymentMethod ?? null,
    p_approved_at: evidence?.approvedAt ?? null,
  };
}

/**
 * 입금 대기(가상계좌 발급, ADR-0049) 전용 finalizer 인자. 게이트웨이가 awaiting_deposit에 계좌를 싣지 않았으면 계약 위반이라
 * null을 돌려주고, 호출자는 needs_review로 일반 finalizer를 부른다(계좌를 안내할 수 없는 주문을 잡아 두지 않는다).
 */
function awaitingDepositArgs(evidence: PaymentProviderEvidence | undefined) {
  const account = evidence?.virtualAccount;
  if (!account || !evidence?.providerPaymentKey) return null;
  return {
    p_provider_payment_key: evidence.providerPaymentKey,
    p_bank_code: account.bankCode,
    p_account_number: account.accountNumber,
    p_due_at: account.dueAt,
    p_use_escrow: account.useEscrow,
    p_refund_bank_code: account.refundReceiveAccount?.bankCode ?? null,
    p_refund_account_number: account.refundReceiveAccount?.accountNumber ?? null,
    p_refund_holder_name: account.refundReceiveAccount?.holderName ?? null,
  };
}

function finalizedOutcome(input: GoodsPaymentFinalization, finalized: unknown): ConfirmOutcome {
  if (typeof finalized !== 'string' || !paymentOutcomeSet.has(finalized as PaymentOutcome)) {
    throw new GoodsPaymentRepositoryError();
  }
  if (finalized === input.outcome.outcome) return input.outcome;
  return {
    ...input.outcome,
    outcome: finalized as PaymentOutcome,
    reasonCode: 'database_finalization_guard',
  };
}

/**
 * 굿즈 결제 시도의 결제사 키 모드를 남긴다(service_role RPC). 테스트 키로 승인된 운영 결제를 DB가 출고 보류하는 근거다.
 * 결제 전(prepared)에만 바꿀 수 있고, 실패는 throw한다 — 호출자(prepare)가 체크아웃을 열지 않는다.
 */
export function createGoodsPaymentKeyModeRecorder(client: RpcClient) {
  return async ({ attemptId, keyMode }: { readonly attemptId: string; readonly keyMode: 'test' | 'live' }) => {
    await rpc(client, 'service_record_goods_payment_key_mode', { p_attempt_id: attemptId, p_key_mode: keyMode });
  };
}

export type GoodsReconciliationFinalizer ='finalize_goods_payment_reconciliation' | 'service_finalize_subscription_payment_reconciliation';

export function createGoodsPaymentAttemptRepository(client: RpcClient, options: {
  readonly reconciliationFinalizer?: (attemptId: string) => Promise<GoodsReconciliationFinalizer>;
} = {}): GoodsPaymentAttemptRepository {
  return {
    async prepareOrderAttempt({ userId, orderId, provider }) {
      return parseAttempt(await rpc(client, 'prepare_goods_payment_attempt', {
        p_user_id: userId,
        p_order_id: orderId,
        p_provider: provider,
      }));
    },

    async bindCallbackNonce({ attemptId, callbackNonceDigest }) {
      await rpc(client, 'bind_goods_payment_callback_nonce', {
        p_attempt_id: attemptId,
        p_callback_nonce_digest: callbackNonceDigest,
      });
    },

    async claimOrderAttempt({
      provider,
      providerOrderId,
      callbackNonceDigest,
      claimToken,
    }) {
      const claim = parseClaim(await rpc(client, 'claim_goods_payment_attempt', {
        p_provider: provider,
        p_provider_order_id: providerOrderId,
        p_callback_nonce_digest: callbackNonceDigest,
        p_claim_token: claimToken,
      }));
      return claim.status === 'claimed'
        ? { ...claim, claimToken }
        : claim;
    },

    async finalizeOrderAttempt(input: GoodsPaymentFinalization): Promise<ConfirmOutcome> {
      if (input.outcome.outcome === 'awaiting_deposit') {
        const args = awaitingDepositArgs(input.outcome.evidence);
        if (args) {
          return finalizedOutcome(input, await rpc(client, 'finalize_goods_payment_awaiting_deposit', {
            p_attempt_id: input.attemptId,
            p_claim_token: input.claimToken,
            ...args,
          }));
        }
        return finalizedOutcome(input, await rpc(client, 'finalize_goods_payment_attempt', {
          p_attempt_id: input.attemptId,
          p_claim_token: input.claimToken,
          p_outcome: 'needs_review',
          ...evidenceArgs(input.outcome.evidence),
        }));
      }
      return finalizedOutcome(input, await rpc(client, 'finalize_goods_payment_attempt', {
        p_attempt_id: input.attemptId,
        p_claim_token: input.claimToken,
        p_outcome: input.outcome.outcome,
        ...evidenceArgs(input.outcome.evidence),
      }));
    },

    async claimOrderReconciliation({ attemptId, claimToken, caseRef }) {
      const claim = parseClaim(await rpc(client, 'claim_goods_payment_reconciliation', {
        p_attempt_id: attemptId,
        p_claim_token: claimToken,
        p_case_ref: caseRef,
      }));
      return claim.status === 'claimed'
        ? { ...claim, claimToken }
        : claim;
    },

    async finalizeOrderReconciliation(input: GoodsPaymentFinalization): Promise<ConfirmOutcome> {
      const finalizer = options.reconciliationFinalizer
        ? await options.reconciliationFinalizer(input.attemptId) : 'finalize_goods_payment_reconciliation';
      if (finalizer !== 'finalize_goods_payment_reconciliation' && finalizer !== 'service_finalize_subscription_payment_reconciliation') {
        throw new GoodsPaymentRepositoryError();
      }
      if (input.outcome.outcome === 'awaiting_deposit') {
        const args = finalizer === 'finalize_goods_payment_reconciliation' ? awaitingDepositArgs(input.outcome.evidence) : null;
        if (args) {
          return finalizedOutcome(input, await rpc(client, 'finalize_goods_payment_reconciliation_awaiting_deposit', {
            p_attempt_id: input.attemptId,
            p_claim_token: input.claimToken,
            ...args,
          }));
        }
        return finalizedOutcome(input, await rpc(client, finalizer, {
          p_attempt_id: input.attemptId,
          p_claim_token: input.claimToken,
          p_outcome: 'needs_review',
          ...evidenceArgs(input.outcome.evidence),
        }));
      }
      return finalizedOutcome(input, await rpc(client, finalizer, {
        p_attempt_id: input.attemptId,
        p_claim_token: input.claimToken,
        p_outcome: input.outcome.outcome,
        ...evidenceArgs(input.outcome.evidence),
      }));
    },
  };
}
