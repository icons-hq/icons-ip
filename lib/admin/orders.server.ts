import { isUuid } from '@/lib/uuid';
import 'server-only';
import { readGoodsCustomInputSnapshot } from '@/lib/goods-custom-inputs';

import { loadAdminOrderDeliveries } from '@/lib/order-delivery.server';
import { loadAdminOrderTransactions } from '@/lib/order-transactions.server';
import {
  isOrderClaimReasonType,
  isOrderClaimStage,
  isOrderClaimType,
  isOrderStaffCancellationReasonCode,
  type OrderClaimReasonType,
  type OrderClaimStage,
  type OrderClaimType,
  type OrderStaffCancellationReasonCode,
} from '@/lib/orders/claims';
import { loadOrderShipments } from '@/lib/orders/shipments.server';
import { getShippingCarrierRegistry } from '@/lib/orders/shipment.server';
import { createClient } from '@/lib/supabase/server';
import { listOrderFulfillmentHolds, loadOrderFulfillmentHolds } from './fulfillment-holds.server';
import { loadAdminOrderVirtualAccount } from './order-detail.server';
import {
  ADMIN_ORDER_STATUSES,
  GOODS_PAYMENT_ATTEMPT_STATES,
  isKorpayManualRecoveryState,
  ORDER_CANCELLATION_REQUEST_STATUSES,
  type AdminOrderConsoleData,
  type AdminOrderFilters,
  type AdminOrderRecord,
  type AdminOrderStatus,
  type GoodsPaymentAttemptState,
  type OrderCancellationRequestStatus,
} from './orders';

const PAGE_SIZE = 50;
const ORDER_STATUS_SET = new Set<string>(ADMIN_ORDER_STATUSES);
const REQUEST_STATUS_SET = new Set<string>(ORDER_CANCELLATION_REQUEST_STATUSES);
const ATTEMPT_STATE_SET = new Set<string>(GOODS_PAYMENT_ATTEMPT_STATES);

interface SearchRow {
  order_number?: string;
  id: string;
  user_id: string;
  buyer_name: string | null;
  buyer_email: string | null;
  status: string;
  total: number;
  address: unknown;
  created_at: string;
  updated_at: string;
  cancellation_request_id: string | null;
  cancellation_request_status: string | null;
  cancellation_reason_type: string | null;
  cancellation_requested_at: string | null;
  cancellation_decided_at: string | null;
  cancellation_decision_note: string | null;
  cancellation_claim_type: string | null;
  cancellation_stage: string | null;
  cancellation_staff_reason_code: string | null;
  cancellation_last_error_code: string | null;
  total_count: number;
}

/* PostgREST max_rows(1,000)는 넘친 행을 오류 없이 자른다. 한 페이지의 주문 상품 줄이 그보다 많을 수 있어
   2MiB 거래 선택 한도에서도) 1,000행씩 끝까지 읽는다. 화면과 목록 엑셀이 같은 로더를 쓴다. */
const ORDER_ITEM_PAGE_ROWS = 1000;

async function loadOrderItemRows(
  supabase: Awaited<ReturnType<typeof createClient>>,
  orderIds: readonly string[],
): Promise<{ data: ItemRow[] | null; error: { message: string } | null }> {
  const rows: ItemRow[] = [];
  for (let start = 0; ; start += ORDER_ITEM_PAGE_ROWS) {
    const { data, error } = await supabase
      .from('order_items')
      .select('id,product_order_number,order_id,qty,unit_price,good_name_snapshot,variant_id,variant_name_snapshot,variant_code_snapshot,custom_inputs_snapshot')
      .in('order_id', [...orderIds])
      .order('id', { ascending: true })
      .range(start, start + ORDER_ITEM_PAGE_ROWS - 1);
    if (error) return { data: null, error };
    const page = (data ?? []) as ItemRow[];
    rows.push(...page);
    if (page.length < ORDER_ITEM_PAGE_ROWS) return { data: rows, error: null };
  }
}

interface ItemRow {
  product_order_number?: string;
  id: string;
  order_id: string;
  qty: number;
  unit_price: number;
  good_name_snapshot: string;
  variant_id: string;
  variant_name_snapshot?: string | null;
  custom_inputs_snapshot?: unknown;
  variant_code_snapshot?: string | null;
}

interface PaymentRow {
  id: string;
  ref_id: string;
  provider: string | null;
  amount: number;
  status: string;
  created_at: string;
}

interface RefundRow {
  id: string;
  payment_id: string;
  amount: number;
  status: string;
  created_at: string;
}

interface ManualRecoveryAttemptRow {
  order_id: string;
  request_id: string;
  attempt_id: string;
  provider_order_id: string;
  state: string;
  amount: number;
  currency: string;
  manual_recovery_available: boolean;
}

function requireOrderStatus(value: string): AdminOrderStatus {
  if (!ORDER_STATUS_SET.has(value)) throw new Error('Failed to load admin orders: unsupported status');
  return value as AdminOrderStatus;
}

function requireRequestStatus(value: string): OrderCancellationRequestStatus {
  if (!REQUEST_STATUS_SET.has(value)) {
    throw new Error('Failed to load admin orders: unsupported cancellation status');
  }
  return value as OrderCancellationRequestStatus;
}

function requireAttemptState(value: string): GoodsPaymentAttemptState {
  if (!ATTEMPT_STATE_SET.has(value)) {
    throw new Error('Failed to load admin orders: unsupported payment attempt state');
  }
  return value as GoodsPaymentAttemptState;
}

function normalizeManualRecoveryAttemptRow(value: ManualRecoveryAttemptRow) {
  if (!isUuid(value.order_id)
    || !isUuid(value.request_id)
    || !isUuid(value.attempt_id)
    || typeof value.provider_order_id !== 'string'
    || value.provider_order_id !== value.provider_order_id.trim()
    || value.provider_order_id.length < 1
    || value.provider_order_id.length > 200
    || !Number.isSafeInteger(value.amount)
    || value.amount < 0
    || typeof value.currency !== 'string'
    || !/^[A-Z]{3}$/.test(value.currency)
    || typeof value.manual_recovery_available !== 'boolean'
  ) {
    throw new Error('Failed to load admin orders: invalid payment attempt summary');
  }
  const state = requireAttemptState(value.state);
  if (value.manual_recovery_available && !isKorpayManualRecoveryState(state)) {
    throw new Error('Failed to load admin orders: invalid payment recovery availability');
  }
  return {
    orderId: value.order_id,
    requestId: value.request_id,
    attemptId: value.attempt_id,
    providerOrderId: value.provider_order_id,
    state,
    amount: value.amount,
    currency: value.currency,
    manualRecoveryAvailable: value.manual_recovery_available,
  };
}

// 클레임 유형·단계도 모르는 값을 기본값으로 접지 않는다. 'cancel'/'requested'로
// 접으면 수거 중인 반품이 주문 콘솔에서 승인 가능한 청약철회로 보인다(#252 F1).
function requireClaimType(value: string): OrderClaimType {
  if (!isOrderClaimType(value)) {
    throw new Error('Failed to load admin orders: unsupported claim type');
  }
  return value;
}

function requireClaimStage(value: string): OrderClaimStage {
  if (!isOrderClaimStage(value)) {
    throw new Error('Failed to load admin orders: unsupported claim stage');
  }
  return value;
}

// 사유 구분은 기한과 반품 배송비 부담 주체를 가른다. 모르는 값을 기본값으로 접으면
// 운영자가 틀린 근거로 승인한다.
function requireReasonType(value: string): OrderClaimReasonType {
  if (!isOrderClaimReasonType(value)) {
    throw new Error('Failed to load admin orders: unsupported cancellation reason type');
  }
  return value;
}

// 운영자 전액 취소(reason_type 'staff')만 운영 사유를 갖는다. DB 제약과 같은 짝이다.
function requireStaffReasonCode(
  reasonType: OrderClaimReasonType,
  value: string | null,
): OrderStaffCancellationReasonCode | null {
  if (reasonType !== 'staff') {
    if (value !== null) throw new Error('Failed to load admin orders: unexpected staff cancellation reason');
    return null;
  }
  if (!isOrderStaffCancellationReasonCode(value)) {
    throw new Error('Failed to load admin orders: unsupported staff cancellation reason');
  }
  return value;
}

function buyerName(value: string | null, userId: string) {
  return value?.trim() || `fan_${userId.slice(0, 6)}`;
}

/**
 * 주문 목록 엑셀에 담길 주문 수와 행 수(주문의 상품 줄 수, 상품 줄이 없는 주문은 1행)를 주문을 읽기 전에 센다.
 * 목록(`admin_search_orders_console`)과 같은 조건·같은 권한이다. 상한을 넘는 요청을 여러 쪽을 읽은 뒤에야 거절하지 않게 한다.
 * 세지 못하면 null을 돌려준다 — 부르는 쪽은 쪽을 읽으며 하던 상한 확인을 그대로 한다(상한 자체는 그 확인이 지킨다).
 */
export async function getAdminOrderExportSize(filters: AdminOrderFilters): Promise<{ orders: number; rows: number } | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('admin_sales_order_export_size', {
    p_status: filters.status === 'all' ? null : filters.status,
    p_from: filters.from,
    p_to: filters.to,
    p_query: filters.query || null,
    p_field: filters.field,
    p_date_field: filters.dateField ?? 'ordered',
    p_payment_method: filters.paymentMethod ?? null,
  });
  if (error || !data || typeof data !== 'object' || Array.isArray(data)) return null;
  const { orders, rows } = data as { orders?: unknown; rows?: unknown };
  const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
  return count(orders) && count(rows) ? { orders: orders as number, rows: rows as number } : null;
}

/**
 * 화면의 목록 수와 출력의 페이지 크기를 모두 RPC 상한(100건) 안에서 적용한다.
 */
export async function getAdminOrderRecords(
  filters: AdminOrderFilters,
  includeManualRecovery = false,
  options: { pageSize?: number; includeCounts?: boolean; canManage?: boolean } = {},
): Promise<AdminOrderConsoleData> {
  const canManage = options.canManage !== false;
  const pageSize = Math.min(Math.max(Math.trunc(options.pageSize ?? filters.pageSize ?? PAGE_SIZE) || PAGE_SIZE, 1), 100);
  const supabase = await createClient();
  /* 드롭다운과 배송조회 링크가 같은 레지스트리를 봐야 한다. 클라이언트 콘솔에는
     상수가 없으므로 목록 응답에 실어 보낸다(#251). */
  const search = {
    p_field: filters.field,
    p_from: filters.from,
    p_query: filters.query || null,
    p_to: filters.to,
    p_date_field: filters.dateField ?? 'ordered',
    p_payment_method: filters.paymentMethod ?? null,
  };
  const [carriers, { data, error }, countsResult, fulfillmentHoldList] = await Promise.all([
    getShippingCarrierRegistry(),
    supabase.rpc('admin_search_orders_console', { ...search, p_limit: pageSize, p_offset: (filters.page - 1) * pageSize,
      p_status: filters.status === 'all' ? null : filters.status, p_sort: filters.sort ?? 'newest' }),
    options.includeCounts === false ? Promise.resolve(null) : supabase.rpc('admin_sales_order_counts', search),
    /* 화면(건수를 읽는 호출)만 출고 보류 묶음을 읽는다. 목록 엑셀은 읽지 않는다. */
    options.includeCounts === false ? Promise.resolve(undefined) : listOrderFulfillmentHolds(20),
  ]);

  if (error) throw new Error(`Failed to load admin orders: ${error.message}`);
  if (countsResult?.error) throw new Error(`Failed to count admin orders: ${countsResult.error.message}`);
  let counts: Record<AdminOrderStatus, number> | undefined;
  if (options.includeCounts !== false) {
    const source = countsResult?.data;
    if (!source || typeof source !== 'object' || Array.isArray(source)
      || ADMIN_ORDER_STATUSES.some(status => !Number.isSafeInteger(Number(source[status])) || Number(source[status]) < 0)) {
      throw new Error('Failed to count admin orders: invalid counts');
    }
    counts = Object.fromEntries(ADMIN_ORDER_STATUSES.map(status => [status, Number(source[status])])) as Record<AdminOrderStatus, number>;
  }
  const rows = (data ?? []) as SearchRow[];
  if (!rows.length) {
    return { carriers, filters, items: [], pageSize, total: 0, ...(counts ? { counts } : {}), ...(fulfillmentHoldList ? { fulfillmentHoldList } : {}) };
  }

  const orderIds = rows.map((row) => row.id);
  /* 가상계좌 입금 정보(ADR-0049)는 처리 패널이 여는 주문 하나만 읽는다 — 패널의 '결제·환불'은 주문 처리 권한에만 보이고,
     화면(건수를 읽는 호출)에서만 그린다(목록 엑셀은 읽지 않는다). 패널은 목록에서 고른 주문만 연다(OrdersSection) — 고르지 않았으면 읽지 않는다. */
  const panelOrderId = canManage && options.includeCounts !== false && filters.orderId && orderIds.includes(filters.orderId)
    ? filters.orderId
    : null;
  /* 출고 보류는 주문 조회 권한이면 읽는다(발주확인·출고를 막는 상태라 처리 권한이 없어도 보여야 한다). */
  const [shipments, deliveries, transactions, holds, panelVirtualAccount] = await Promise.all([
    loadOrderShipments(supabase, orderIds, carriers), loadAdminOrderDeliveries(orderIds), loadAdminOrderTransactions(orderIds),
    loadOrderFulfillmentHolds(orderIds, supabase),
    panelOrderId ? loadAdminOrderVirtualAccount(supabase, panelOrderId) : Promise.resolve(null),
  ]);
  const recoveryOrderIds = canManage && includeManualRecovery
    ? rows.filter((row) => row.cancellation_request_id
      && (row.cancellation_request_status === 'processing'
        || row.cancellation_request_status === 'needs_review'))
      .map((row) => row.id)
    : [];
  const [itemsResult, paymentsResult, recoveryAttemptsResult] = await Promise.all([
    loadOrderItemRows(supabase, orderIds),
    canManage ? supabase
      .from('payment_summaries')
      .select('id,ref_id,provider,amount,status,created_at')
      .eq('purpose', 'order')
      .in('ref_id', orderIds)
      .order('created_at', { ascending: true })
      .order('id', { ascending: true }) : Promise.resolve({ data: [], error: null }),
    recoveryOrderIds.length
      ? supabase.rpc('admin_goods_manual_recovery_attempts', {
          p_order_ids: recoveryOrderIds,
        })
      : Promise.resolve({ data: [], error: null }),
  ]);

  if (itemsResult.error) {
    throw new Error(`Failed to load admin order items: ${itemsResult.error.message}`);
  }
  if (paymentsResult.error) {
    throw new Error(`Failed to load admin order payments: ${paymentsResult.error.message}`);
  }
  if (recoveryAttemptsResult.error) {
    throw new Error(`Failed to load admin payment attempts: ${recoveryAttemptsResult.error.message}`);
  }

  const itemRows = (itemsResult.data ?? []) as ItemRow[];
  const paymentRows = (paymentsResult.data ?? []) as PaymentRow[];
  const recoveryAttemptRows = (recoveryAttemptsResult.data ?? []) as ManualRecoveryAttemptRow[];
  let refundRows: RefundRow[] = [];
  if (paymentRows.length) {
    const { data: refundData, error: refundError } = await supabase
      .from('refunds')
      .select('id,payment_id,amount,status,created_at')
      .in('payment_id', paymentRows.map((payment) => payment.id))
      .order('created_at', { ascending: true })
      .order('id', { ascending: true });
    if (refundError) {
      throw new Error(`Failed to load admin order refunds: ${refundError.message}`);
    }
    refundRows = (refundData ?? []) as RefundRow[];
  }

  const itemsByOrder = new Map<string, ItemRow[]>();
  for (const item of itemRows) {
    const entries = itemsByOrder.get(item.order_id) ?? [];
    entries.push(item);
    itemsByOrder.set(item.order_id, entries);
  }

  const paymentsByOrder = new Map<string, PaymentRow[]>();
  const orderByPayment = new Map<string, string>();
  for (const payment of paymentRows) {
    const entries = paymentsByOrder.get(payment.ref_id) ?? [];
    entries.push(payment);
    paymentsByOrder.set(payment.ref_id, entries);
    orderByPayment.set(payment.id, payment.ref_id);
  }

  const refundsByOrder = new Map<string, RefundRow[]>();
  for (const refund of refundRows) {
    const orderId = orderByPayment.get(refund.payment_id);
    if (!orderId) continue;
    const entries = refundsByOrder.get(orderId) ?? [];
    entries.push(refund);
    refundsByOrder.set(orderId, entries);
  }

  const recoveryAttemptByOrder = new Map<
    string,
    ReturnType<typeof normalizeManualRecoveryAttemptRow>
  >();
  for (const row of recoveryAttemptRows) {
    const attempt = normalizeManualRecoveryAttemptRow(row);
    if (!orderIds.includes(attempt.orderId) || recoveryAttemptByOrder.has(attempt.orderId)) {
      throw new Error('Failed to load admin orders: invalid payment attempt relation');
    }
    recoveryAttemptByOrder.set(attempt.orderId, attempt);
  }

  const items: AdminOrderRecord[] = rows.map((row) => {
    const delivery = deliveries.get(row.id), transaction = transactions.get(row.id)?.display;
    if (!delivery) throw new Error('Failed to load admin order delivery');
    const orderItems = itemsByOrder.get(row.id) ?? [];
    if (transaction && (transaction.totals.onlineTotal !== row.total || transaction.lines.length !== orderItems.length
      || transaction.lines.some(line => !orderItems.some(item => item.id === line.lineId && item.variant_id === line.variantId && item.qty === line.qty && item.unit_price === line.unitPrice)))) {
      throw new Error('Failed to load admin order transaction: snapshot mismatch');
    }
    const reasonType = canManage && row.cancellation_request_id
      ? requireReasonType(row.cancellation_reason_type ?? '')
      : null;
    const cancellationRequest = canManage && row.cancellation_request_id && reasonType
      ? {
          id: row.cancellation_request_id,
          status: requireRequestStatus(row.cancellation_request_status ?? ''),
          claimType: requireClaimType(row.cancellation_claim_type ?? ''),
          stage: requireClaimStage(row.cancellation_stage ?? ''),
          reasonType,
          staffReasonCode: requireStaffReasonCode(reasonType, row.cancellation_staff_reason_code ?? null),
          requestedAt: row.cancellation_requested_at ?? '',
          decidedAt: row.cancellation_decided_at,
          decisionNote: row.cancellation_decision_note,
          lastErrorCode: row.cancellation_last_error_code?.trim() || null,
        }
      : null;

    if (cancellationRequest && !cancellationRequest.requestedAt) {
      throw new Error('Failed to load admin orders: incomplete cancellation request');
    }

    const relatedAttempt = recoveryAttemptByOrder.get(row.id) ?? null;
    if (relatedAttempt && (
      !cancellationRequest
      || !['processing', 'needs_review'].includes(cancellationRequest.status)
      || relatedAttempt.requestId !== cancellationRequest.id
    )) {
      throw new Error('Failed to load admin orders: mismatched payment attempt relation');
    }

    return {
      id: row.id,
      ...(row.order_number ?? delivery.orderNumber ? { orderNumber: row.order_number ?? delivery.orderNumber } : {}),
      userId: row.user_id,
      buyerName: buyerName(row.buyer_name, row.user_id),
      buyerEmail: row.buyer_email,
      status: requireOrderStatus(row.status),
      total: row.total,
      address: delivery.address,
      ...(delivery.addressNeedsReview ? { addressNeedsReview: true } : {}),
      isGift: delivery.isGift,
      ...(transaction ? { transaction } : {}),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      items: (itemsByOrder.get(row.id) ?? []).map((item) => ({
        id: item.id,
        ...(item.product_order_number ? { productOrderNumber: item.product_order_number } : {}),
        name: item.good_name_snapshot,
        ...(item.custom_inputs_snapshot == null ? {} : {customInputs:readGoodsCustomInputSnapshot(item.custom_inputs_snapshot)}),
      variantId: item.variant_id, variantName: item.variant_name_snapshot ?? null, variantCode: item.variant_code_snapshot ?? null,
        qty: item.qty,
        unitPrice: item.unit_price,
      })),
      payments: (paymentsByOrder.get(row.id) ?? []).map((payment) => ({
        id: payment.id,
        provider: typeof payment.provider === 'string' ? payment.provider : null,
        amount: payment.amount,
        status: payment.status,
        createdAt: payment.created_at,
      })),
      refunds: (refundsByOrder.get(row.id) ?? []).map((refund) => ({
        id: refund.id,
        amount: refund.amount,
        status: refund.status,
        createdAt: refund.created_at,
      })),
      cancellationRequest,
      manualRecoveryAttempt: relatedAttempt && {
        attemptId: relatedAttempt.attemptId,
        requestId: relatedAttempt.requestId,
        providerOrderId: relatedAttempt.providerOrderId,
        state: relatedAttempt.state,
        amount: relatedAttempt.amount,
        currency: relatedAttempt.currency,
        manualRecoveryAvailable: relatedAttempt.manualRecoveryAvailable,
      },
      shipments: shipments.filter(shipment => shipment.orderId === row.id),
      ...(holds.has(row.id) ? { fulfillmentHolds: holds.get(row.id) } : {}),
      ...(row.id === panelOrderId && panelVirtualAccount ? panelVirtualAccount : {}),
    };
  });

  return {
    ...(counts ? { counts } : {}),
    ...(fulfillmentHoldList ? { fulfillmentHoldList } : {}),
    carriers,
    filters,
    items,
    pageSize,
    total: rows[0].total_count,
  };
}
