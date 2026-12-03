import { loadAdminOrderTransactions } from '@/lib/order-transactions.server';
import { parseAdminReturnPickup, type AdminReturnPickup } from '@/lib/admin/claim-return-pickup';
import type { GoodsTransactionDisplay } from '@/lib/goods-transaction';
import { isUuid } from '@/lib/uuid';
import type { ShipmentRecord } from '@/lib/orders/shipments';
import { parseSellerClaimReceipt, type SellerClaimReceipt } from './seller-claim-intake';
import 'server-only';
import { readGoodsCustomInputSnapshot, type GoodsCustomInputSelection } from '@/lib/goods-custom-inputs';

import { createClient } from '@/lib/supabase/server';
import {
  AdminClaimDetailLoadError,
  claimItemsMatchTransaction,
  parseClaimPartialCancels,
  parseClaimSnapshotItems,
} from './claim-transaction-snapshot';
import { parseReturnFeeDeduction, type ReturnFeeDeduction } from '@/lib/claims/return-fee-deduction';
import {
  isOrderClaimReasonType,
  isOrderClaimRecordedRefundMethod,
  isOrderClaimStage,
  isOrderClaimType,
  isOrderStaffCancellationReasonCode,
  type OrderClaimReasonType,
  type OrderClaimRecordedRefundMethod,
  type OrderClaimStage,
  type OrderClaimType,
  type OrderStaffCancellationReasonCode,
} from '@/lib/orders/claims';
import {
  ADMIN_CLAIM_PAGE_SIZE,
  adminClaimBuyerLabel,
  adminClaimSearchQuery,
  type AdminClaimOperationalFee,
  type AdminClaimConsoleData,
  type AdminClaimFilters,
  type AdminClaimRow,
} from './claims';

/* 어드민 클레임 콘솔 로더(#252).
 *
 * 목록·집계·상세 모두 staff 게이트가 붙은 RPC로만 읽는다. 상세는 권한이 확인된 RPC와 불변 거래 영수증으로
 * 주문 요약·결제·환불 원장·마스킹된 환불계좌·타임라인을 함께
 * 받는다 — 운영자가 승인 버튼을 누르기 전에 봐야 하는 것들이 화면을 옮기지 않고
 * 한 자리에 있어야 한다. */

interface ClaimQueueRow {
  order_number?: string;
  id: string;
  reference: number | string;
  order_id: string;
  claim_type: string;
  stage: string;
  reason_type: string;
  staff_reason_code: string | null;
  buyer_id: string;
  buyer_name: string | null;
  buyer_email: string | null;
  order_status: string;
  order_total: number | string;
  requested_at: string;
  collected_at: string | null;
  /** 회수 완료일(실제 입고일, KST 날짜). 2026-11-12 이전 기록은 null이다. */
  collection_received_on?: string | null;
  completed_at: string | null;
  refund_method: string | null;
  handler_name: string | null;
  total_count: number | string;
}

interface StageCountRow {
  stage: string;
  total: number | string;
}

function toNumber(value: number | string | null | undefined) {
  const parsed = typeof value === 'number' ? value : Number(value ?? 0);
  return Number.isSafeInteger(parsed) ? parsed : 0;
}

function emptyCounts(): Record<OrderClaimStage, number> {
  return {
    requested: 0,
    in_review: 0,
    collecting: 0,
    collected: 0,
    on_hold: 0,
    processing: 0,
    needs_review: 0,
    completed: 0,
    rejected: 0,
    withdrawn: 0,
  };
}

function toRow(row: ClaimQueueRow): AdminClaimRow {
  return {
    id: row.id,
    reference: toNumber(row.reference),
    orderId: row.order_id,
    ...(row.order_number ? { orderNumber: row.order_number } : {}),
    claimType: (isOrderClaimType(row.claim_type) ? row.claim_type : 'cancel') as OrderClaimType,
    stage: (isOrderClaimStage(row.stage) ? row.stage : 'requested') as OrderClaimStage,
    reasonType: (isOrderClaimReasonType(row.reason_type)
      ? row.reason_type
      : 'change_of_mind') as OrderClaimReasonType,
    staffReasonCode: isOrderStaffCancellationReasonCode(row.staff_reason_code) ? row.staff_reason_code : null,
    buyerName: adminClaimBuyerLabel(row.buyer_name, row.buyer_id),
    buyerEmail: row.buyer_email,
    orderStatus: row.order_status,
    orderTotal: toNumber(row.order_total),
    requestedAt: row.requested_at,
    collectedAt: row.collected_at,
    collectionReceivedOn: row.collection_received_on ?? null,
    completedAt: row.completed_at,
    refundMethod: (isOrderClaimRecordedRefundMethod(row.refund_method)
      ? row.refund_method
      : null) as OrderClaimRecordedRefundMethod | null,
    handlerName: row.handler_name?.trim() || null,
  };
}

export async function getAdminClaimConsoleData(
  claimType: OrderClaimType,
  filters: AdminClaimFilters,
  /* 목록 엑셀 다운로드 전용: RPC 상한(100건) 안에서 페이지를 키우고 단계별 집계는 읽지 않는다. */
  options: { pageSize?: number; includeCounts?: boolean } = {},
): Promise<AdminClaimConsoleData> {
  const pageSize = Math.min(Math.max(Math.trunc(options.pageSize ?? filters.pageSize ?? ADMIN_CLAIM_PAGE_SIZE) || ADMIN_CLAIM_PAGE_SIZE, 1), 100);
  const supabase = await createClient();
  /* 화면에 보이는 요청번호(C00021)는 바꾸지 않고 그대로 보낸다 — DB가 그 꼴을 요청번호 하나로 읽는다. 목록과 단계별 건수가 같은 값을 쓴다. */
  const query = adminClaimSearchQuery(filters.query) || null;

  const [listResult, countResult] = await Promise.all([
    supabase.rpc('admin_search_order_claims_console', {
      p_claim_type: claimType,
      p_from: filters.from,
      p_limit: pageSize,
      p_offset: (filters.page - 1) * pageSize,
      p_query: query,
      p_reason_type: filters.reasonType === 'all' ? null : filters.reasonType,
      p_stage: filters.stage === 'all' ? null : filters.stage,
      p_to: filters.to,
      p_field: filters.field ?? 'all',
      p_date_field: filters.dateField ?? 'requested',
      p_sort: filters.sort ?? 'newest',
    }),
    options.includeCounts === false
      ? Promise.resolve({ data: [], error: null })
      : supabase.rpc('admin_order_claim_stage_counts_console', {
        p_claim_type: claimType, p_reason_type: filters.reasonType === 'all' ? null : filters.reasonType,
        p_from: filters.from, p_to: filters.to, p_query: query,
        p_field: filters.field ?? 'all', p_date_field: filters.dateField ?? 'requested',
      }),
  ]);

  if (listResult.error) {
    throw new Error(`Failed to load claims: ${listResult.error.message}`);
  }
  if (countResult.error) {
    throw new Error(`Failed to count claims: ${countResult.error.message}`);
  }

  const counts = emptyCounts();
  for (const entry of (countResult.data ?? []) as StageCountRow[]) {
    if (isOrderClaimStage(entry.stage)) counts[entry.stage] = toNumber(entry.total);
  }

  const rows = (listResult.data ?? []) as ClaimQueueRow[];

  return {
    claimType,
    counts,
    filters,
    pageSize,
    rows: rows.map(toRow),
    total: rows.length ? toNumber(rows[0].total_count) : 0,
  };
}

export interface AdminClaimReshipItem {
  id: string; goodId: string; name: string; qty: number; unitPrice: number;
  variantId: string; variantName: string | null; currentVariantId: string; currentGoodId?: string; customInputs?:GoodsCustomInputSelection|null;
  options: { id: string; goodId?: string; goodName?: string; name: string; code: string; stockQty: number }[];
}
export interface AdminClaimDetailOrder {
  orderNumber?: string;
  transaction?: GoodsTransactionDisplay;
  id: string;
  status: string;
  total: number;
  shippingFee: number;
  createdAt: string;
  deliveredAt: string | null;
  shipments: ShipmentRecord[];
  buyerName: string | null;
  buyerEmail: string | null;
  items: AdminClaimReshipItem[];
}

export interface AdminClaimDetailPayment {
  id: string;
  provider: string | null;
  status: string;
  amount: number;
  createdAt: string;
}

export interface AdminClaimDetailRefund {
  status: string;
  amount: number;
  method: OrderClaimRecordedRefundMethod | null;
  filedAt: string | null;
  completedAt: string | null;
  settlementNote: string | null;
  handlerName: string | null;
}

export interface AdminClaimCollection {
  shipmentId: string;
  originId: string;
  originName: string;
  returnAddress: string;
  items: { orderItemId: string; name: string; qty: number }[];
  collectedAt: string | null;
  collectedBy: string | null;
  collectorName: string | null;
  evidence: string | null;
  /** 운영자가 적은 실제 입고일(KST 날짜). 2026-11-12 이전 확인은 null이다. */
  receivedOn?: string | null;
  /** 회수 생략(ADR-0041)으로 이미 재출고한 배송 건. 늦게 도착한 입고 확인은 재고를 바꾸지 않는다. */
  collectionWaived?: boolean;
  /** 배송 건이 이미 나갔는가(배송중·배송완료). 배송 분실 기록은 나간 배송 건에만 쓴다. */
  shipmentDispatched?: boolean;
  /** 배송 분실(택배사 확인, 2026-11-19) 기록. 반품의 회수를 대신하고 분실 품목은 재고로 되돌리지 않는다. 없으면 null이다. */
  carrierLoss?: AdminClaimCarrierLoss | null;
  /** 회수 묶음(배송 건 × 반품지, S36-040). 승인 때 상품 우선으로 고정한 회수 주소마다 입고를 따로 확인한다. */
  bundles?: AdminClaimCollectionBundle[];
}

/** 배송 건 하나의 배송 분실 기록(택배사 사고 번호·메모·근거 사진·처리자). */
export interface AdminClaimCarrierLoss {
  accidentNumber: string;
  reason: string;
  evidenceFileIds: string[];
  recordedAt: string;
  recordedByName: string | null;
}

/** 회수 묶음 하나. returnAddressId가 null이면 출고지 반품 주소를 쓰는 묶음이다(이름·연락처 없음). */
export interface AdminClaimCollectionBundle {
  bundleId: string;
  returnAddressId: string | null;
  returnName: string;
  returnAddress: string;
  returnPhone: string;
  items: { orderItemId: string; name: string; qty: number }[];
  collectedAt: string | null;
  collectorName: string | null;
  evidence: string | null;
  receivedOn: string | null;
  /**
   * 반품지 주소가 준비됐는지(DB 판정 — 묶음 주소 또는 출고지의 반품 주소가 있으면 true). 운영자 조회에만 있다.
   * 응답에 없으면 undefined이고, 화면은 값을 모르면 회수 확인 양식을 잠그지 않는다(DB가 확인 때 다시 판정한다).
   */
  returnAddressReady?: boolean;
  /** 반품 자동 회수 접수(QNA-032). 스위치를 켠 뒤 접수 큐에 들어간 묶음에만 있다. */
  pickup?: AdminReturnPickup | null;
}

/** 배송 건 하나의 회수 생략 결정(사유·근거 사진). 하자·오배송 교환인 동안에만 회수를 대신한다(QNA-039). */
export interface AdminClaimCollectionWaiver {
  reason: string;
  waivedAt: string;
  waivedByName: string | null;
  evidence: { id: string; mimeType: string; size: number }[];
}

/** 교환 재출고 대상 배송 건(출고지). shipmentId가 null이면 배송 건 없는 옛 주문 전체다(TKT-166). */
export interface AdminClaimReshipmentTarget {
  shipmentId: string | null;
  originName: string | null;
  /** 출고지별 회수 확인을 쓰는 배송 건인지. 아니면 클레임 단계(입고완료)가 재출고 조건이다. */
  collectionTracked: boolean;
  collectedAt: string | null;
  reshipped: boolean;
  orderItemIds: string[];
  /** 회수 생략을 먼저 결정한 배송 건(주문제작 상품). 결정이 없으면 null이다. */
  waiver: AdminClaimCollectionWaiver | null;
  /** 주문제작 상품이 있어 교환품을 새로 만들어야 하는 배송 건인지. */
  productionRequired: boolean;
  /** 교환품 제작이 아직 끝나지 않아 재출고를 기다리는지. */
  productionPending: boolean;
  /** 회수품 재고 처리 결정(CLM-046). 옛 응답에는 없어 null이다(그때는 DB가 재출고에서 다시 막는다). */
  stockDecision?: AdminClaimStockDecision | null;
}

/**
 * 교환 출고지의 회수품 재고 처리 결정(CLM-046). 회수를 확인한 뒤·재출고 전에 회수 품목 중 불량을 고르며(빈 선택 = 모두 정상 재고
 * 복원), 하자·오배송 교환(required)은 이 결정이 있어야 재출고한다. 불량 품목은 재출고 때 판매 재고로 되돌리지 않고 불량 재고에 기록된다.
 */
export interface AdminClaimStockDecision {
  required: boolean;
  decided: boolean;
  decidedAt: string | null;
  decidedByName: string | null;
  /** 불량으로 고른 품목(기록 전·후 모두). */
  defectiveOrderItemIds: string[];
  /** 재출고 때 불량 재고에 기록된 품목. */
  recordedOrderItemIds: string[];
}

/** 배송 건 하나의 재출고 기록. 회수 생략이면 사유와 근거 사진이 함께 남는다(QNA-039). */
export interface AdminClaimReshipment {
  id: string;
  shipmentId: string | null;
  originName: string | null;
  carrier: string;
  carrierLabel: string | null;
  trackingNumber: string;
  reshippedAt: string;
  reshippedByName: string | null;
  collectionWaived: boolean;
  waiverReason: string | null;
  waiverEvidence: { id: string; mimeType: string; size: number }[];
  deliveredAt: string | null;
  deliveredByName: string | null;
  deliveryEvidence: string | null;
  items: { orderItemId: string; name: string; variantName: string; variantCode: string; qty: number }[];
}

function parseAdminClaimCarrierLoss(value: unknown): AdminClaimCarrierLoss | null {
  if (!isRecord(value) || typeof value.accidentNumber !== 'string' || typeof value.reason !== 'string' || typeof value.recordedAt !== 'string') return null;
  return {
    accidentNumber: value.accidentNumber,
    reason: value.reason,
    evidenceFileIds: Array.isArray(value.evidenceFileIds) ? value.evidenceFileIds.filter((id): id is string => typeof id === 'string') : [],
    recordedAt: value.recordedAt,
    recordedByName: typeof value.recordedByName === 'string' ? value.recordedByName : null,
  };
}

export interface AdminClaimDetail {
  gift?: { giftId: string; requesterRole: 'payer' | 'recipient'; requesterName: string } | null;
  sellerIntake?: SellerClaimReceipt | null;
  claim: {
    id: string;
    reference: number;
    orderId: string;
    claimType: OrderClaimType;
    stage: OrderClaimStage;
    status: string;
    reason: string;
    reasonType: OrderClaimReasonType;
    /** 요청 발원. 운영자 전액 취소(ADR-0018)면 'staff'다. */
    origin: 'customer' | 'staff';
    /** 운영자 전액 취소의 운영 사유와 메모. 구매자 요청은 null이다. 구매자에게 보이지 않는다. */
    staffReasonCode: OrderStaffCancellationReasonCode | null;
    staffNote: string | null;
    decisionNote: string | null;
    holdReason: string | null;
    heldAt: string | null;
    /** 보류 해제 시 돌아갈 단계. 보류가 아니면 null이다. */
    heldFrom: OrderClaimStage | null;
    requestedAt: string;
    decidedAt: string | null;
    collectingAt: string | null;
    collectedAt: string | null;
    /** 회수 완료일(실제 입고일, KST 날짜). 환급 기한은 이 날부터 센다. 옛 기록은 null이라 collectedAt을 쓴다. */
    collectionReceivedOn?: string | null;
    /** 클레임 리비전(배송 분실 기록의 동시성 가드). 읽지 못하면 null이라 그 기록 폼을 그리지 않는다. */
    claimRevision?: number | null;
    collectionPolicy: 'origin' | 'legacy' | null;
    collectionComplete: boolean;
    collections: AdminClaimCollection[];
    completedAt: string | null;
    reshipCarrier: string | null;
    reshipTrackingNumber: string | null;
    reshippedAt: string | null;
    reshipDeliveredAt: string | null;
    reshipDeliveredBy: string | null;
    reshipDeliveredByName: string | null;
    reshipDeliveryEvidence: string | null;
    reshippedItems?: { orderItemId: string; goodId?: string; originalGoodId?: string; name: string; variantId: string; variantName: string; variantCode: string; qty: number }[];
    /** 배송 건별 재출고 대상과 기록. 이 표가 비어 있으면 옛 단일 열(reship*)이 기록이다. */
    reshipmentTargets?: AdminClaimReshipmentTarget[];
    reshipments?: AdminClaimReshipment[];
    /** 하자·오배송 교환이고 출고지별 회수를 쓰면 회수 없이 재출고할 수 있다. */
    collectionWaiverAllowed?: boolean;
    lastErrorCode: string | null;
    handlerName: string | null;
    updatedAt: string;
    operationalFee: AdminClaimOperationalFee;
  };
  order: AdminClaimDetailOrder | null;
  payment: AdminClaimDetailPayment | null;
  refund: AdminClaimDetailRefund | null;
  /** 반품배송비 차감(ADR-0031) — 접수 전 판정 또는 접수 때 정한 결정. 스위치가 꺼져 있고 결정이 없으면 null. */
  refundDeduction?: ReturnFeeDeduction | null;
  refundAccount: {
    maskedAccount: string;
    maskedHolder: string;
    purgeAfter: string | null;
    purgedAt: string | null;
  } | null;
  timeline: {
    action: string;
    createdAt: string;
    actorName: string | null;
    diff: Record<string, unknown> | null;
  }[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function evidenceFiles(value: unknown) {
  return (Array.isArray(value) ? value : []).filter(isRecord).map((file) => ({
    id: String(file.id ?? ''), mimeType: String(file.mimeType ?? ''), size: toNumber(file.size as number | string),
  }));
}

function collectionWaiver(value: unknown): AdminClaimCollectionWaiver | null {
  if (!isRecord(value) || !text(value.reason) || !text(value.waivedAt)) return null;
  return { reason: String(value.reason), waivedAt: String(value.waivedAt), waivedByName: text(value.waivedByName), evidence: evidenceFiles(value.evidence) };
}

function reshipmentTargets(value: unknown): AdminClaimReshipmentTarget[] {
  return (Array.isArray(value) ? value : []).filter(isRecord).map((target) => ({
    shipmentId: text(target.shipmentId), originName: text(target.originName),
    collectionTracked: target.collectionTracked === true, collectedAt: text(target.collectedAt), reshipped: target.reshipped === true,
    orderItemIds: (Array.isArray(target.orderItemIds) ? target.orderItemIds : []).filter((id): id is string => typeof id === 'string'),
    waiver: collectionWaiver(target.waiver),
    productionRequired: target.productionRequired === true,
    productionPending: target.productionPending === true,
    stockDecision: stockDecision(target.stockDecision),
  }));
}

function idList(value: unknown) {
  return (Array.isArray(value) ? value : []).filter((id): id is string => typeof id === 'string');
}

function stockDecision(value: unknown): AdminClaimStockDecision | null {
  if (!isRecord(value)) return null;
  return {
    required: value.required === true, decided: value.decided === true,
    decidedAt: text(value.decidedAt), decidedByName: text(value.decidedByName),
    defectiveOrderItemIds: idList(value.defectiveOrderItemIds), recordedOrderItemIds: idList(value.recordedOrderItemIds),
  };
}

function reshipments(value: unknown): AdminClaimReshipment[] {
  return (Array.isArray(value) ? value : []).filter(isRecord).map((row) => ({
    id: String(row.id ?? ''), shipmentId: text(row.shipmentId), originName: text(row.originName),
    carrier: String(row.carrier ?? ''), carrierLabel: text(row.carrierLabel), trackingNumber: String(row.trackingNumber ?? ''),
    reshippedAt: String(row.reshippedAt ?? ''), reshippedByName: text(row.reshippedByName),
    collectionWaived: row.collectionWaived === true, waiverReason: text(row.waiverReason),
    waiverEvidence: evidenceFiles(row.waiverEvidence),
    deliveredAt: text(row.deliveredAt), deliveredByName: text(row.deliveredByName), deliveryEvidence: text(row.deliveryEvidence),
    items: (Array.isArray(row.items) ? row.items : []).filter(isRecord).map((item) => ({
      orderItemId: String(item.orderItemId ?? ''), name: String(item.name ?? ''), variantName: String(item.variantName ?? ''),
      variantCode: String(item.variantCode ?? ''), qty: toNumber(item.qty as number | string),
    })),
  }));
}

function nullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = toNumber(value as number | string);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

export async function loadAdminClaimDetail(
  claimId: string,
): Promise<AdminClaimDetail | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('admin_order_claim_detail', {
    p_claim_id: claimId,
  });

  if (error) {
    const denied = /operator_capability_required|staff[ _]required|insufficient_privilege/i.test(error.message ?? '') || error.code === '42501';
    throw new AdminClaimDetailLoadError(denied ? 'claim_access_denied' : 'claim_unavailable', `Failed to load claim: ${error.message}`);
  }
  if (!isRecord(data)) return null;

  const claim = isRecord(data.claim) ? data.claim : null;
  if (!claim || typeof claim.id !== 'string') return null;

  const order = isRecord(data.order) ? data.order : null;
  const payment = isRecord(data.payment) ? data.payment : null;
  const refund = isRecord(data.refund) ? data.refund : null;
  const account = isRecord(data.refundAccount) ? data.refundAccount : null;
  const timeline = Array.isArray(data.timeline) ? data.timeline : [];
  const operationalFee = isRecord(claim.operationalFee) ? claim.operationalFee : {};
  let gift: AdminClaimDetail['gift'] = null;
  if (data.gift != null) {
    const value = data.gift;
    if (!isRecord(value) || Object.keys(value).length !== 3 || typeof value.giftId !== 'string' || !isUuid(value.giftId)
      || (value.requesterRole !== 'payer' && value.requesterRole !== 'recipient') || typeof value.requesterName !== 'string'
      || !value.requesterName.trim()) throw new AdminClaimDetailLoadError('gift_requester_invalid', 'Failed to load gift claim requester');
    gift = { giftId: value.giftId, requesterRole: value.requesterRole, requesterName: value.requesterName };
  }
  let transaction: GoodsTransactionDisplay | undefined;
  try {
    transaction = typeof order?.id === 'string' ? (await loadAdminOrderTransactions([order.id])).get(order.id)?.display : undefined;
  } catch (cause) {
    throw new AdminClaimDetailLoadError('transaction_receipt_unavailable', `Failed to load claim transaction receipt: ${cause instanceof Error ? cause.message : 'unknown'}`);
  }
  /* 버전 2 주문은 원 거래 영수증과 대조한다. 품목은 살아 있는 수량이라 영수증 줄을 '원 수량 − 적용된 부분 취소 수량'으로 맞춘다
     (claim-transaction-snapshot.ts). 어긋나면 환불·재출고를 시작하지 않도록 멈춘다. 버전 1 주문은 영수증이 없어 지나간다. */
  if (transaction) {
    const items = parseClaimSnapshotItems(order?.items);
    const partialCancels = parseClaimPartialCancels(order?.partialCancels);
    if (!items || !partialCancels
      || !claimItemsMatchTransaction(transaction, { total: toNumber(order?.total as number | string), items, partialCancels })) {
      throw new AdminClaimDetailLoadError('transaction_snapshot_mismatch', 'Failed to load claim transaction snapshot');
    }
  }

  const sellerIntake = data.sellerIntake == null ? null : parseSellerClaimReceipt(data.sellerIntake);
  if (data.sellerIntake != null && !sellerIntake) throw new AdminClaimDetailLoadError('seller_intake_invalid', 'Failed to load seller claim intake evidence');

  return {
    gift,
    sellerIntake,
    claim: {
      id: claim.id,
      reference: toNumber(claim.reference as number | string),
      orderId: String(claim.orderId ?? ''),
      claimType: (isOrderClaimType(claim.claimType) ? claim.claimType : 'cancel') as OrderClaimType,
      stage: (isOrderClaimStage(claim.stage) ? claim.stage : 'requested') as OrderClaimStage,
      status: String(claim.status ?? ''),
      reason: String(claim.reason ?? ''),
      reasonType: (isOrderClaimReasonType(claim.reasonType)
        ? claim.reasonType
        : 'change_of_mind') as OrderClaimReasonType,
      origin: claim.origin === 'staff' ? 'staff' : 'customer',
      staffReasonCode: isOrderStaffCancellationReasonCode(claim.staffReasonCode) ? claim.staffReasonCode : null,
      staffNote: text(claim.staffNote),
      decisionNote: text(claim.decisionNote),
      holdReason: text(claim.holdReason),
      heldAt: text(claim.heldAt),
      heldFrom: isOrderClaimStage(claim.heldFrom) ? claim.heldFrom : null,
      requestedAt: String(claim.requestedAt ?? ''),
      decidedAt: text(claim.decidedAt),
      collectingAt: text(claim.collectingAt),
      collectedAt: text(claim.collectedAt),
      collectionReceivedOn: text(claim.collectionReceivedOn),
      claimRevision: Number.isSafeInteger(claim.claimRevision) && (claim.claimRevision as number) >= 0 ? claim.claimRevision as number : null,
      collectionPolicy: claim.collectionPolicy === 'origin' || claim.collectionPolicy === 'legacy' ? claim.collectionPolicy : null,
      collectionComplete: claim.collectionComplete === true,
      collections: (Array.isArray(claim.collections) ? claim.collections : []).filter(isRecord).map((collection) => ({
        shipmentId: String(collection.shipmentId ?? ''), originId: String(collection.originId ?? ''),
        originName: String(collection.originName ?? ''), returnAddress: String(collection.returnAddress ?? ''),
        items: (Array.isArray(collection.items) ? collection.items : []).filter(isRecord).map((item) => ({
          orderItemId: String(item.orderItemId ?? ''), name: String(item.name ?? ''), qty: toNumber(item.qty as number | string),
        })),
        collectedAt: text(collection.collectedAt), collectedBy: text(collection.collectedBy),
        collectorName: text(collection.collectorName), evidence: text(collection.evidence),
        receivedOn: text(collection.receivedOn), collectionWaived: collection.collectionWaived === true,
        shipmentDispatched: collection.shipmentDispatched === true,
        carrierLoss: parseAdminClaimCarrierLoss(collection.carrierLoss),
        bundles: (Array.isArray(collection.bundles) ? collection.bundles : []).filter(isRecord).map((bundle) => ({
          bundleId: String(bundle.bundleId ?? ''), returnAddressId: text(bundle.returnAddressId),
          returnName: String(bundle.returnName ?? ''), returnAddress: String(bundle.returnAddress ?? ''), returnPhone: String(bundle.returnPhone ?? ''),
          items: (Array.isArray(bundle.items) ? bundle.items : []).filter(isRecord).map((item) => ({
            orderItemId: String(item.orderItemId ?? ''), name: String(item.name ?? ''), qty: toNumber(item.qty as number | string),
          })),
          collectedAt: text(bundle.collectedAt), collectorName: text(bundle.collectorName), evidence: text(bundle.evidence), receivedOn: text(bundle.receivedOn),
          ...(typeof bundle.returnAddressReady === 'boolean' ? { returnAddressReady: bundle.returnAddressReady } : {}),
          ...(bundle.pickup === undefined ? {} : { pickup: parseAdminReturnPickup(bundle.pickup) }),
        })),
      })),
      completedAt: text(claim.completedAt),
      reshipCarrier: text(claim.reshipCarrier),
      reshipTrackingNumber: text(claim.reshipTrackingNumber),
      reshippedAt: text(claim.reshippedAt),
      reshipDeliveredAt: text(claim.reshipDeliveredAt),
      reshipDeliveredBy: text(claim.reshipDeliveredBy),
      reshipDeliveredByName: text(claim.reshipDeliveredByName),
      reshipDeliveryEvidence: text(claim.reshipDeliveryEvidence),
      reshippedItems: (Array.isArray(claim.reshippedItems) ? claim.reshippedItems : []).filter(isRecord).map((item) => ({
        orderItemId: String(item.orderItemId ?? ''), goodId: text(item.goodId) ?? undefined, originalGoodId: text(item.originalGoodId) ?? undefined, name: String(item.name ?? ''), variantId: String(item.variantId ?? ''),
        variantName: String(item.variantName ?? ''), variantCode: String(item.variantCode ?? ''), qty: toNumber(item.qty as number | string),
      })),
      reshipmentTargets: reshipmentTargets(claim.reshipmentTargets),
      reshipments: reshipments(claim.reshipments),
      collectionWaiverAllowed: claim.collectionWaiverAllowed === true,
      lastErrorCode: text(claim.lastErrorCode),
      handlerName: text(claim.handlerName),
      updatedAt: String(claim.updatedAt ?? ''),
      operationalFee: {
        kind: operationalFee.kind === 'return_shipping' || operationalFee.kind === 'exchange_shipping' || operationalFee.kind === 'other'
          ? operationalFee.kind : null,
        amount: nullableNumber(operationalFee.amount),
        note: text(operationalFee.note),
        evidence: text(operationalFee.evidence),
        confirmedBy: text(operationalFee.confirmedBy),
        confirmedAt: text(operationalFee.confirmedAt),
        updatedAt: String(operationalFee.updatedAt ?? claim.updatedAt ?? ''),
      },
    },
    order: order
      ? {
        id: String(order.id ?? ''),
        ...(typeof order.orderNumber === 'string' ? { orderNumber: order.orderNumber } : {}),
        ...(transaction ? { transaction } : {}),
        status: String(order.status ?? ''),
        total: toNumber(order.total as number | string),
        shippingFee: toNumber(order.shippingFee as number | string),
        createdAt: String(order.createdAt ?? ''),
        deliveredAt: text(order.deliveredAt),
        shipments: (Array.isArray(order.shipments) ? order.shipments : []) as ShipmentRecord[],
        buyerName: text(order.buyerName),
        buyerEmail: text(order.buyerEmail),
        items: (Array.isArray(order.items) ? order.items : [])
          .filter(isRecord)
          .map((item) => ({
            id: String(item.id ?? ''), goodId: String(item.goodId ?? ''),
            name: String(item.name ?? ''),customInputs:readGoodsCustomInputSnapshot(item.customInputs),
            qty: toNumber(item.qty as number | string),
            unitPrice: toNumber(item.unitPrice as number | string),
            variantId: String(item.variantId ?? ''), variantName: text(item.variantName), currentVariantId: String(item.currentVariantId ?? item.variantId ?? ''), currentGoodId: String(item.currentGoodId ?? item.goodId ?? ''),
            options: (Array.isArray(item.options) ? item.options : []).filter(isRecord).map((option) => ({
              id: String(option.id ?? ''), goodId: text(option.goodId) ?? undefined, goodName: text(option.goodName) ?? undefined, name: String(option.name ?? ''), code: String(option.code ?? ''), stockQty: toNumber(option.stockQty as number | string),
            })),
          })),
      }
      : null,
    payment: payment
      ? {
        id: String(payment.id ?? ''),
        provider: text(payment.provider),
        status: String(payment.status ?? ''),
        amount: toNumber(payment.amount as number | string),
        createdAt: String(payment.createdAt ?? ''),
      }
      : null,
    refund: refund
      ? {
        status: String(refund.status ?? ''),
        amount: toNumber(refund.amount as number | string),
        method: (isOrderClaimRecordedRefundMethod(refund.method)
          ? refund.method
          : null) as OrderClaimRecordedRefundMethod | null,
        filedAt: text(refund.filedAt),
        completedAt: text(refund.completedAt),
        settlementNote: text(refund.settlementNote),
        handlerName: text(refund.handlerName),
      }
      : null,
    refundDeduction: parseReturnFeeDeduction(data.refundDeduction),
    refundAccount: account
      ? {
        maskedAccount: String(account.maskedAccount ?? ''),
        maskedHolder: String(account.maskedHolder ?? ''),
        purgeAfter: text(account.purgeAfter),
        purgedAt: text(account.purgedAt),
      }
      : null,
    timeline: timeline.filter(isRecord).map((entry) => ({
      action: String(entry.action ?? ''),
      createdAt: String(entry.createdAt ?? ''),
      actorName: text(entry.actorName),
      diff: isRecord(entry.diff) ? entry.diff : null,
    })),
  };
}
