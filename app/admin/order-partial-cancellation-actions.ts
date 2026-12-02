'use server';

import { isUuid } from '@/lib/uuid';
import { revalidatePath } from 'next/cache';
import { requireAdminActionAccess } from '@/lib/admin/action-access.server';
import { ADMIN_ORDER_READ_ACCESS_DENIED, ADMIN_SALES_ACCESS_DENIED } from '@/lib/admin/vocabulary';
import {
  ORDER_PARTIAL_CANCELLATION_STOCK_KEPT,
  orderPartialCancellationErrorMessage,
  orderPartialCancellationReconcileMessage,
  orderPartialCancellationResolutionMessage,
} from '@/lib/admin/order-partial-cancellation';
import {
  normalizeOrderPartialCancellationSelection,
  parseOrderPartialCancellationContext,
  parseOrderPartialCancellationPlan,
  type OrderPartialCancellationContext,
  type OrderPartialCancellationPlan,
  type OrderPartialCancellationState,
} from '@/lib/orders/partial-cancellation';
import {
  inspectOrderPartialCancellationResolution,
  reconcileOrderPartialCancellation,
} from '@/lib/orders/partial-cancellation-orchestrator.server';
import { refundTransferExportCaller } from '@/lib/admin/list-export-refund-transfers.server';
import { createClient } from '@/lib/supabase/server';
import { createServiceClient } from '@/lib/supabase/service';


export type PartialCancellationActionResult<T> = { ok: true; value: T } | { ok: false; error: string };

async function staff(capability: 'sales.manage' | 'sales.read' = 'sales.manage') {
  return requireAdminActionAccess('/admin/sales/orders', { capability });
}

function uuid(value: unknown): string | null {
  return typeof value === 'string' && isUuid(value) ? value.toLowerCase() : null;
}

function refresh(orderId: string) {
  revalidatePath('/admin/sales/orders');
  revalidatePath(`/admin/sales/orders/${orderId}`);
  revalidatePath('/admin/sales/dispatch');
  revalidatePath('/admin/sales/shipping');
  revalidatePath(`/orders/${orderId}`);
  revalidatePath('/orders');
}

/**
 * 주문 상세 패널의 문맥. 스위치가 꺼져 있고 기록이 없으면 enabled false · 빈 기록이다(화면은 아무것도 그리지 않는다).
 * 주문 조회 권한(sales.read)이면 기록을 읽는다 — 처리 권한(sales.manage)은 DB가 canManage로 알려준다.
 */
export async function loadOrderPartialCancellationAction(orderId: unknown): Promise<PartialCancellationActionResult<OrderPartialCancellationContext>> {
  if (!await staff('sales.read')) return { ok: false, error: ADMIN_ORDER_READ_ACCESS_DENIED };
  const id = uuid(orderId);
  if (!id) return { ok: false, error: '주문 정보를 확인하지 못했습니다. 주문 화면을 새로고침해주세요.' };
  const { data, error } = await (await createClient()).rpc('admin_order_partial_cancellation_context', { p_order_id: id });
  if (error) return { ok: false, error: orderPartialCancellationErrorMessage(error.message) };
  try {
    return { ok: true, value: parseOrderPartialCancellationContext(data) };
  } catch {
    return { ok: false, error: '부분 취소 정보를 읽지 못했습니다. 새로고침해주세요.' };
  }
}

/** 확인창 미리보기 — DB가 시작과 같은 계산으로 환불액·닫히는 배송 건·창고 확인 필요 여부를 돌려준다. */
export async function previewOrderPartialCancellationAction(input: { orderId: unknown; items: unknown }): Promise<PartialCancellationActionResult<OrderPartialCancellationPlan>> {
  if (!await staff()) return { ok: false, error: ADMIN_SALES_ACCESS_DENIED };
  const id = uuid(input.orderId);
  const items = normalizeOrderPartialCancellationSelection(input.items);
  if (!id || !items) return { ok: false, error: '취소할 상품을 고르고 수량을 남은 수량 안에서 입력해주세요.' };
  const { data, error } = await (await createClient()).rpc('admin_preview_order_partial_cancellation', { p_order_id: id, p_items: items });
  if (error) return { ok: false, error: orderPartialCancellationErrorMessage(error.message) };
  try {
    return { ok: true, value: parseOrderPartialCancellationPlan(data) };
  } catch {
    return { ok: false, error: '부분 취소 금액을 읽지 못했습니다. 새로고침해주세요.' };
  }
}

export interface StartOrderPartialCancellationInput {
  orderId: unknown;
  items: unknown;
  customerDecision: unknown;
  note: unknown;
  warehouseStopConfirmed: unknown;
  expectedRefundAmount: unknown;
  operationId: unknown;
  refundAccount?: unknown;
}

export interface StartOrderPartialCancellationResult {
  state: OrderPartialCancellationState | 'unknown';
  message: string;
}

function refundAccount(value: unknown) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) return undefined;
  const { bankName, accountNumber, accountHolder } = value as Record<string, unknown>;
  if (typeof bankName !== 'string' || typeof accountNumber !== 'string' || typeof accountHolder !== 'string') return undefined;
  return { bankName: bankName.trim(), accountNumber: accountNumber.replace(/\s+/g, ''), accountHolder: accountHolder.trim() };
}

/**
 * 부분 취소 시작. 토스는 DB가 연 요청을 바로 결제사 부분 취소 → 조회 검증 → 적용까지 실행하고, 무통장은 DB가 바로 적용해
 * 송금 대기로 둔다. 같은 operationId 재전송은 같은 결과다(이미 끝났으면 결제사를 다시 부르지 않는다).
 */
export async function startOrderPartialCancellationAction(input: StartOrderPartialCancellationInput): Promise<PartialCancellationActionResult<StartOrderPartialCancellationResult>> {
  const auth = await staff();
  if (!auth?.user) return { ok: false, error: ADMIN_SALES_ACCESS_DENIED };
  const orderId = uuid(input.orderId);
  const operationId = uuid(input.operationId);
  const items = normalizeOrderPartialCancellationSelection(input.items);
  const account = refundAccount(input.refundAccount);
  if (!orderId || !operationId || !items || account === undefined
    || typeof input.customerDecision !== 'string' || (input.note !== null && input.note !== undefined && typeof input.note !== 'string')
    || typeof input.expectedRefundAmount !== 'number' || !Number.isSafeInteger(input.expectedRefundAmount) || input.expectedRefundAmount < 0) {
    return { ok: false, error: '취소할 상품·수량과 고객이 정한 내용을 확인하고, 무통장 주문이면 환불받을 계좌까지 입력한 뒤 다시 확정해주세요.' };
  }
  const { data, error } = await (await createClient()).rpc('admin_start_order_partial_cancellation', {
    p_order_id: orderId,
    p_items: items,
    p_customer_decision: input.customerDecision,
    p_note: typeof input.note === 'string' ? input.note : null,
    p_warehouse_stop_confirmed: input.warehouseStopConfirmed === true,
    p_expected_refund_amount: input.expectedRefundAmount,
    p_operation_id: operationId,
    p_refund_account: account,
  });
  if (error) {
    refresh(orderId);
    return { ok: false, error: orderPartialCancellationErrorMessage(error.message) };
  }
  const started = data as { id?: unknown; state?: unknown; provider?: unknown } | null;
  const partialCancellationId = uuid(started?.id);
  if (!partialCancellationId) {
    refresh(orderId);
    return { ok: false, error: '부분 취소 요청을 확인하지 못했습니다. 새로고침해 기록을 확인해주세요.' };
  }
  if (started?.state === 'completed') {
    // 환불 0원(전액 할인 상품만 고름) — 결제사·송금 없이 DB가 바로 적용했다.
    refresh(orderId);
    return { ok: true, value: { state: 'completed', message: `부분 취소를 적용했습니다. 환불할 금액이 0원이라 결제사를 부르지 않았습니다. 배송 건에서 그 상품을 뺐고 구매자에게 알렸습니다. ${ORDER_PARTIAL_CANCELLATION_STOCK_KEPT}` } };
  }
  if (started?.provider === 'bank_transfer') {
    refresh(orderId);
    return { ok: true, value: { state: 'awaiting_transfer', message: `부분 취소를 적용했습니다. 배송 건에서 그 상품을 뺐습니다. ${ORDER_PARTIAL_CANCELLATION_STOCK_KEPT} 환불은 송금 대기로 남았으니 계좌로 송금한 뒤 송금 완료를 기록해주세요.` } };
  }
  return reconcile(orderId, partialCancellationId, auth.user.id);
}

async function reconcile(orderId: string, partialCancellationId: string, actorId: string): Promise<PartialCancellationActionResult<StartOrderPartialCancellationResult>> {
  let result: Awaited<ReturnType<typeof reconcileOrderPartialCancellation>>;
  try {
    result = await reconcileOrderPartialCancellation({ partialCancellationId, actorId });
  } catch {
    result = { ok: false, code: 'local_finalize_failed' };
  }
  refresh(orderId);
  if (result.ok) {
    return { ok: true, value: { state: 'completed', message: `토스 부분 취소를 확인하고 적용했습니다. 배송 건에서 그 상품을 뺐고 구매자에게 알렸습니다. ${ORDER_PARTIAL_CANCELLATION_STOCK_KEPT}` } };
  }
  if (result.code === 'partial_cancel_rejected') {
    return { ok: true, value: { state: 'rejected', message: orderPartialCancellationReconcileMessage(result.code) } };
  }
  return { ok: true, value: { state: 'needs_review', message: orderPartialCancellationReconcileMessage(result.code) } };
}

/** 결제확인필요·처리 중인 부분 취소를 같은 경로로 다시 확인한다(이미 반영된 결제사 취소는 다시 취소하지 않는다). */
export async function retryOrderPartialCancellationAction(input: { orderId: unknown; partialCancellationId: unknown }): Promise<PartialCancellationActionResult<StartOrderPartialCancellationResult>> {
  const auth = await staff();
  if (!auth?.user) return { ok: false, error: ADMIN_SALES_ACCESS_DENIED };
  const orderId = uuid(input.orderId);
  const id = uuid(input.partialCancellationId);
  if (!orderId || !id) return { ok: false, error: '부분 취소 기록을 찾지 못했습니다. 주문 화면을 새로고침한 뒤 다시 시도해주세요.' };
  return reconcile(orderId, id, auth.user.id);
}

/**
 * 결제확인필요 해소(결제 담당 = sales.manage + 레거시 관리자, 로그인 세션 — DB가 다시 판정한다). 서버가 결제사 잔액을 조회만 해
 * 돈이 움직이지 않았으면 진행하지 않음으로, 이미 취소됐으면 그 거래 키로 적용한다. 운영자는 해소 방법을 고르지 않는다(사유만 적는다).
 */
export async function resolveOrderPartialCancellationAction(input: { orderId: unknown; partialCancellationId: unknown; reason: unknown }): Promise<PartialCancellationActionResult<string>> {
  const auth = await staff();
  if (!auth?.user) return { ok: false, error: ADMIN_SALES_ACCESS_DENIED };
  const orderId = uuid(input.orderId);
  const id = uuid(input.partialCancellationId);
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (!orderId || !id) return { ok: false, error: '부분 취소 기록을 찾지 못했습니다. 주문 화면을 새로고침한 뒤 다시 시도해주세요.' };
  if (reason.length < 5 || reason.length > 500) return { ok: false, error: orderPartialCancellationErrorMessage('partial_cancel_resolution_reason_required') };
  let evidence: Awaited<ReturnType<typeof inspectOrderPartialCancellationResolution>>;
  try {
    evidence = await inspectOrderPartialCancellationResolution(id);
  } catch {
    evidence = { ok: false, code: 'local_state_unavailable' };
  }
  if (!evidence.ok) return { ok: false, error: orderPartialCancellationResolutionMessage(evidence.code) };
  // 해소 RPC는 service_role 전용이다: 방법·잔액·거래 키는 위 결제사 조회가 정한 값뿐이고, 운영자 신원(사용자·세션)은 서버가 증명해 넘긴다.
  let caller: Awaited<ReturnType<typeof refundTransferExportCaller>>;
  try {
    caller = await refundTransferExportCaller(await createClient(), auth.user.id);
  } catch {
    return { ok: false, error: orderPartialCancellationErrorMessage('refund_account_auth_changed') };
  }
  const { error } = await createServiceClient().rpc('service_resolve_order_partial_cancellation', {
    p_id: id,
    p_resolution: evidence.resolution,
    p_reason: reason,
    p_provider_transaction_key: evidence.resolution === 'already_canceled' ? evidence.transactionKey : null,
    p_observed_balance: evidence.observedBalance,
    p_actor_id: caller.actorId,
    p_session_id: caller.sessionId,
  });
  refresh(orderId);
  if (error) return { ok: false, error: orderPartialCancellationErrorMessage(error.message) };
  return { ok: true, value: evidence.resolution === 'not_moved'
    ? '결제사 잔액이 시작 때 그대로라 돈이 움직이지 않았습니다. 이 부분 취소를 진행하지 않음으로 닫았습니다. 주문·재고는 그대로입니다.'
    : `결제사에서 이미 취소된 것을 확인하고 그 거래로 부분 취소를 적용했습니다. 배송 건에서 그 상품을 뺐고 구매자에게 알렸습니다. ${ORDER_PARTIAL_CANCELLATION_STOCK_KEPT}` };
}

/**
 * 무통장 부분 취소의 송금 완료(불변 송금 증빙). 송금 근거는 필수이고, 확인 메모(note)는 받지 않아도 된다(2026-11-27) —
 * 화면은 메모 칸을 두지 않는다(적어도 다시 볼 곳이 없었다). 메모 없이 오면 빈 글로 보내고 DB가 빈 글로 저장한다.
 */
export async function recordOrderPartialCancellationTransferAction(input: { orderId: unknown; partialCancellationId: unknown; evidence: unknown; note?: unknown; operationId: unknown }): Promise<PartialCancellationActionResult<string>> {
  if (!await staff()) return { ok: false, error: ADMIN_SALES_ACCESS_DENIED };
  const orderId = uuid(input.orderId);
  const id = uuid(input.partialCancellationId);
  const operationId = uuid(input.operationId);
  const note = input.note === undefined || input.note === null ? '' : input.note;
  if (!orderId || !id || !operationId || typeof input.evidence !== 'string' || typeof note !== 'string') {
    return { ok: false, error: '송금 근거를 입력해주세요.' };
  }
  const { error } = await (await createClient()).rpc('admin_record_order_partial_cancellation_transfer', {
    p_id: id, p_evidence: input.evidence, p_note: note, p_operation_id: operationId,
  });
  refresh(orderId);
  if (error) return { ok: false, error: orderPartialCancellationErrorMessage(error.message) };
  return { ok: true, value: '송금 완료를 기록했습니다. 구매자에게 알렸고 저장된 계좌번호는 30일 뒤 지웁니다.' };
}

/** 송금할 계좌 원문(감사 기록). */
export async function viewOrderPartialCancellationRefundAccountAction(partialCancellationId: unknown): Promise<PartialCancellationActionResult<{ bankName: string; accountNumber: string; accountHolder: string; amount: number }>> {
  if (!await staff()) return { ok: false, error: ADMIN_SALES_ACCESS_DENIED };
  const id = uuid(partialCancellationId);
  if (!id) return { ok: false, error: '부분 취소 기록을 찾지 못했습니다. 주문 화면을 새로고침한 뒤 다시 시도해주세요.' };
  const { data, error } = await (await createClient()).rpc('admin_view_order_partial_cancellation_refund_account', { p_id: id });
  if (error) return { ok: false, error: orderPartialCancellationErrorMessage(error.message) };
  const row = data as Record<string, unknown> | null;
  if (!row || typeof row.bankName !== 'string' || typeof row.accountNumber !== 'string' || typeof row.accountHolder !== 'string'
    || typeof row.amount !== 'number') {
    return { ok: false, error: '계좌번호를 읽지 못했습니다. 잠시 뒤 다시 눌러주세요.' };
  }
  return { ok: true, value: { bankName: row.bankName, accountNumber: row.accountNumber, accountHolder: row.accountHolder, amount: row.amount } };
}
