import 'server-only';
import { AdminListExportChangedError, AdminListExportLoadError } from './list-export-errors';
export { AdminListExportChangedError, AdminListExportLoadError } from './list-export-errors';
import { loadSmartStoreDeliveryLines } from './smartstore-delivery-list.server';
import { smartStoreDeliveryListSheet } from './smartstore-delivery-list';
import { readGoodsCustomInputSnapshot } from '@/lib/goods-custom-inputs';

import { createClient } from '@/lib/supabase/server';
import { loadAdminOrderDeliveries } from '@/lib/order-delivery.server';
import { getShippingCarrierRegistry } from '@/lib/orders/shipment.server';
import { loadOrderShipments } from '@/lib/orders/shipments.server';
import type { ShipmentRecord } from '@/lib/orders/shipments';
import type { OrderClaimType } from '@/lib/orders/claims';
import { normalizeAdminOrderFilters } from './orders';
import { getAdminOrderExportSize, getAdminOrderRecords } from './orders.server';
import { normalizeAdminOrderItemFilters } from './order-items';
import { getAdminOrderItemData } from './order-items.server';
import { orderItemsExportSheet } from './order-items-export';
import { loadOrderItemAllocations } from './item-allocation.server';
import type { OrderItemAllocation } from './item-allocation';
import { normalizeAdminUnpaidFilters } from './unpaid';
import { getAdminUnpaidOrders } from './unpaid.server';
import { normalizeShipmentFilters, type ShipmentConsoleData } from './shipment-dispatch';
import { getShipmentConsoleData } from './shipment-dispatch.server';
import { normalizeAdminClaimFilters } from './claims';
import { getAdminClaimConsoleData } from './claims.server';
import {
  ADMIN_LIST_EXPORT_ROW_LIMIT,
  assertAdminListExportWithinLimit,
  type AdminListExportScreenId,
  type AdminListExportSheet,
} from './list-export';
import {
  claimsListExportSheet,
  listExportContact,
  ordersListExportSheet,
  REFUND_TRANSFER_EXPORT_INCLUDES_ACCOUNT,
  refundTransfersListExportSheet,
  shipmentsListExportSheet,
  unpaidListExportSheet,
  type ListExportClaimItem,
  type ListExportClaimOrder,
  type ListExportContact,
} from './list-export-sheets';
import { loadRefundTransfers } from './refund-transfers.server';
import { REFUND_TRANSFERS_PAGE_SIZE, refundTransferRowKey } from './refund-transfers';
import { refundTransferExportCaller, revealRefundTransferAccounts } from './list-export-refund-transfers.server';

/*
 * 목록 엑셀 다운로드 로더.
 *
 * 화면과 같은 파서·로더를 그대로 쓰고 페이지 크기만 각 RPC 상한까지 키워 전체 결과를
 * 모은다 — 화면에서 본 조건과 파일의 조건이 다른 의미가 되지 않게 하기 위해서다.
 * 모든 조회는 호출자 세션(staff RLS·staff RPC)으로 한다. service role은 쓰지 않는다.
 */

type SearchParams = Record<string, string | string[] | undefined>;

/* 주문 로더는 한 페이지의 품목·결제·배송을 `.in()`으로 함께 읽는다. PostgREST 응답 상한
   (max_rows 1,000)을 넘지 않도록 주문 50건씩 읽는다. */
const ORDER_PAGE_SIZE = 50;
const UNPAID_PAGE_SIZE = 200;
const SHIPMENT_PAGE_SIZE = 1000;
const CLAIM_PAGE_SIZE = 100;
const ID_CHUNK = 100;
const ITEM_ORDER_CHUNK = 50;
const ITEM_PAGE_ROWS = 1000;
const PAGE_CONCURRENCY = 4;

export class AdminListExportAuditError extends Error {
  constructor() {
    super('다운로드 기록을 남기지 못해 파일을 만들지 않았습니다. 잠시 후 다시 내려받아 주세요.');
    this.name = 'AdminListExportAuditError';
  }
}

function chunks<T>(values: readonly T[], size: number): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < values.length; index += size) result.push(values.slice(index, index + size));
  return result;
}

async function mapLimited<T, R>(values: readonly T[], limit: number, task: (value: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (const batch of chunks(values, limit)) results.push(...await Promise.all(batch.map(task)));
  return results;
}

/**
 * 페이지 로더를 마지막 페이지까지 반복해 전체 결과를 모은다.
 *
 * 첫 페이지의 전체 건수가 상한을 넘으면 더 읽지 않고 멈춘다. 화면 RPC는 offset 페이지라
 * 읽는 사이 다른 운영자의 처리로 건이 빠지거나 생기면 페이지 경계가 밀려, 아직 조건에
 * 맞는 건이 오류 없이 빠질 수 있다. 그래서 모든 페이지의 전체 건수가 첫 페이지와 같고
 * 중복 없이 모은 건수가 그 전체 건수와 정확히 같을 때만 결과를 돌려준다. 아니면 일부만
 * 담긴 파일 대신 AdminListExportChangedError로 다시 받도록 안내한다.
 *
 * `rowCount`를 주면 상품 줄로 펼친 엑셀 행 수를 읽는 도중 누적해, 행 상한을 넘는 순간
 * 남은 페이지를 읽지 않고 멈춘다.
 */
export async function collectAdminListExportPages<T>(
  pageSize: number,
  loadPage: (page: number) => Promise<{ items: T[]; total: number }>,
  key: (item: T) => string,
  rowCount?: (item: T) => number,
): Promise<T[]> {
  const first = await loadPage(1);
  assertAdminListExportWithinLimit(first.total);
  const total = first.total;
  const seen = new Set<string>();
  const unique: T[] = [];
  let rows = 0;
  const add = (page: { items: T[]; total: number }) => {
    if (page.total !== total) throw new AdminListExportChangedError();
    for (const item of page.items) {
      const id = key(item);
      if (seen.has(id)) throw new AdminListExportChangedError();
      seen.add(id);
      unique.push(item);
      if (rowCount) rows += Math.max(1, rowCount(item));
    }
    if (rowCount) assertAdminListExportWithinLimit(rows, ADMIN_LIST_EXPORT_ROW_LIMIT, 'rows');
  };
  add(first);

  const lastPage = Math.ceil(total / pageSize);
  const rest = Array.from({ length: Math.max(0, lastPage - 1) }, (_, index) => index + 2);
  for (const batch of chunks(rest, PAGE_CONCURRENCY)) {
    (await Promise.all(batch.map(loadPage))).forEach(add);
  }
  if (unique.length !== total) throw new AdminListExportChangedError();
  return unique;
}

async function orderContacts(orderIds: readonly string[]) {
  const supabase = await createClient();
  const contacts = new Map<string, { contact: ListExportContact | null; paymentMethod: string | null }>();
  await mapLimited(chunks([...new Set(orderIds)], ID_CHUNK), PAGE_CONCURRENCY, async (ids) => {
    const [{ data, error }, deliveries] = await Promise.all([
      supabase.from('orders').select('id,payment_method').in('id', ids), loadAdminOrderDeliveries(ids),
    ]);
    if (error) throw new AdminListExportLoadError();
    for (const row of (data ?? []) as { id: string; payment_method: string | null }[]) {
      const delivery = deliveries.get(row.id); if (!delivery) throw new AdminListExportLoadError();
      contacts.set(row.id, { contact: listExportContact(delivery.address), paymentMethod: row.payment_method });
    }
    if (ids.some(id => !contacts.has(id))) throw new AdminListExportLoadError();
  });
  return contacts;
}

/** 품목별 쿠폰·적립금 배분(거래확정 엑셀과 같은 공통 규칙). 일부만 빈 파일을 만들지 않게 실패하면 멈춘다. */
async function orderAllocations(orderIds: readonly string[]) {
  const allocations = new Map<string, OrderItemAllocation>();
  try {
    for (const batch of chunks([...new Set(orderIds)], 1000)) {
      for (const [itemId, loaded] of await loadOrderItemAllocations(batch)) allocations.set(itemId, loaded.allocation);
    }
  } catch { throw new AdminListExportLoadError(); }
  return allocations;
}

async function ordersSheet(params: SearchParams) {
  if (params.view === 'items') {
    const filters = normalizeAdminOrderItemFilters(params);
    let fingerprint: string | undefined;
    const rows = await collectAdminListExportPages(500, async page => {
      const data = await getAdminOrderItemData({ ...filters, page }, 500, { strictAllocations: true });
      if (fingerprint !== undefined && fingerprint !== data.fingerprint) throw new AdminListExportChangedError();
      fingerprint = data.fingerprint;
      return { items: data.rows, total: data.total };
    }, row => row.id);
    return orderItemsExportSheet(rows, filters, fingerprint ?? '');
  }
  const filters = { ...normalizeAdminOrderFilters(params), orderId: null };
  /* 상한을 넘는 요청은 주문을 읽기 전에 거절한다. 예전에는 주문 50건씩 읽으며 행을 세어, 주문 수는 상한 안이지만 상품 줄이
     상한을 넘는 조건이면 100쪽 넘게 읽은 뒤에야 거절했다(1만 건 규모에서 71초 — 라우트 시한 60초를 넘겼다).
     세지 못했을 때(null)와 세고 난 뒤 주문이 늘어난 경우는 아래 쪽 읽기의 확인이 그대로 막는다. */
  const size = await getAdminOrderExportSize(filters);
  if (size) {
    assertAdminListExportWithinLimit(size.orders);
    assertAdminListExportWithinLimit(size.rows, ADMIN_LIST_EXPORT_ROW_LIMIT, 'rows');
  }
  const records = await collectAdminListExportPages(
    ORDER_PAGE_SIZE,
    async (page) => {
      const data = await getAdminOrderRecords({ ...filters, page }, false, { pageSize: ORDER_PAGE_SIZE, includeCounts: false });
      return { items: data.items, total: data.total };
    },
    (record) => record.id,
    (record) => record.items.length,
  );
  const extras = await orderContacts(records.map((record) => record.id));
  const paymentMethods = new Map([...extras].map(([id, value]) => [id, value.paymentMethod]));
  const allocations = await orderAllocations(records.map((record) => record.id));
  return ordersListExportSheet({ records, paymentMethods, filters, allocations });
}

async function unpaidSheet(params: SearchParams) {
  const filters = { ...normalizeAdminUnpaidFilters(params), selectedOrderId: null };
  const rows = await collectAdminListExportPages(
    UNPAID_PAGE_SIZE,
    async (page) => {
      const data = await getAdminUnpaidOrders({ ...filters, page }, { pageSize: UNPAID_PAGE_SIZE, includeDeposits: false });
      return { items: data.rows, total: data.total };
    },
    (row) => row.id,
  );
  return unpaidListExportSheet({ rows, filters });
}

async function shipmentsSheet(surface: 'dispatch' | 'shipping', params: SearchParams) {
  const filters = normalizeShipmentFilters(params, surface);
  const meta: { value: Pick<ShipmentConsoleData, 'origins'> | null } = { value: null };
  let noticeFingerprint: string | undefined;
  const verifyNoticeFingerprint = (data: ShipmentConsoleData) => {
    if (surface !== 'dispatch') return;
    if (!data.delayNoticeFingerprint || !/^[a-f0-9]{64}$/.test(data.delayNoticeFingerprint)) throw new AdminListExportLoadError();
    if (noticeFingerprint !== undefined && data.delayNoticeFingerprint !== noticeFingerprint) throw new AdminListExportChangedError();
    noticeFingerprint = data.delayNoticeFingerprint;
  };
  const rows = await collectAdminListExportPages(
    SHIPMENT_PAGE_SIZE,
    async (page) => {
      const data = await getShipmentConsoleData({ ...filters, page }, surface, { pageSize: SHIPMENT_PAGE_SIZE });
      verifyNoticeFingerprint(data);
      meta.value ??= { origins: data.origins };
      return { items: data.rows, total: data.total };
    },
    (row) => row.id,
    (row) => row.items.length,
  );
  const lines = await loadSmartStoreDeliveryLines(rows);
  const deliveries = await orderContacts(rows.map((row) => row.orderId));
  // Recheck the entire result set, including rows outside the first page, after
  // collecting item lines. A channel callback may change results without changing counts.
  if (surface === 'dispatch') verifyNoticeFingerprint(await getShipmentConsoleData({ ...filters, page: 1 }, surface, { pageSize: 1 }));
  const contacts = new Map([...deliveries].map(([id, value]) => [id, value.contact]));
  const base = shipmentsListExportSheet({ surface, recordCount: rows.length, filters, origins: meta.value?.origins ?? [] });
  return smartStoreDeliveryListSheet(base, lines, { shipments: rows, contacts });
}

async function claimOrders(claimType: OrderClaimType, orderIds: readonly string[]) {
  const supabase = await createClient();
  const ids = [...new Set(orderIds)];
  const orders = new Map<string, ListExportClaimOrder>(ids.map((id) => [id, { items: [], contact: null, shipments: [] }]));

  await mapLimited(chunks(ids, ITEM_ORDER_CHUNK), PAGE_CONCURRENCY, async (chunk) => {
    /* 주문 50건의 상품 줄도 max_rows(1,000)를 넘을 수 있어 끝까지 페이지로 읽는다(조용한 잘림 방지). */
    for (let start = 0; ; start += ITEM_PAGE_ROWS) {
      const { data, error } = await supabase
        .from('order_items')
        .select('id,order_id,good_name_snapshot,variant_name_snapshot,custom_inputs_snapshot,qty')
        .in('order_id', chunk)
        .order('id', { ascending: true })
        .range(start, start + ITEM_PAGE_ROWS - 1);
      if (error) throw new AdminListExportLoadError();
      const page = (data ?? []) as { id: string; order_id: string; good_name_snapshot: string; variant_name_snapshot: string | null; custom_inputs_snapshot?:unknown; qty: number }[];
      for (const row of page) {
        const item: ListExportClaimItem = { id: row.id, name: row.good_name_snapshot, variantName: row.variant_name_snapshot ?? null, customInputs:readGoodsCustomInputSnapshot(row.custom_inputs_snapshot),qty: row.qty };
        orders.get(row.order_id)?.items.push(item);
      }
      if (page.length < ITEM_PAGE_ROWS) break;
    }
  });

  if (claimType !== 'cancel') {
    const contacts = await orderContacts(ids);
    for (const [id, value] of contacts) {
      const order = orders.get(id);
      if (order) order.contact = value.contact;
    }
    const carriers = await getShippingCarrierRegistry();
    const shipments: ShipmentRecord[] = (await mapLimited(chunks(ids, ID_CHUNK), PAGE_CONCURRENCY,
      (chunk) => loadOrderShipments(supabase, chunk, carriers))).flat();
    for (const shipment of shipments) orders.get(shipment.orderId)?.shipments.push(shipment);
  }
  return orders;
}

async function claimsSheet(claimType: OrderClaimType, params: SearchParams, now: Date) {
  // 화면(sales/claims/[claimType])과 같은 유형별 사유 필터 규칙을 써서 화면과 파일의 조건을 맞춘다(R7).
  const filters = normalizeAdminClaimFilters(params, claimType);
  const rows = await collectAdminListExportPages(
    CLAIM_PAGE_SIZE,
    async (page) => {
      const data = await getAdminClaimConsoleData(claimType, { ...filters, page }, { pageSize: CLAIM_PAGE_SIZE, includeCounts: false });
      return { items: data.rows, total: data.total };
    },
    (row) => row.id,
  );
  const orders = await claimOrders(claimType, rows.map((row) => row.orderId));
  return claimsListExportSheet({ claimType, rows, filters, orders, now });
}

const CLAIM_TYPES: Record<string, OrderClaimType> = {
  'claims-cancels': 'cancel',
  'claims-returns': 'return',
  'claims-exchanges': 'exchange',
};

/**
 * 환불 송금 대기 — 화면과 같은 조회(리비전 포함)를 끝 페이지까지 모으고, 계좌 열을 켰으면 그 요청들의 계좌를 한 번에 연다.
 * 계좌 열람은 라우트가 비밀번호를 확인한 뒤에만 이 함수로 들어온다(감사 기록은 DB가 남긴다).
 */
async function refundTransfersSheet(now: Date, actorId: string | undefined) {
  const caller = REFUND_TRANSFER_EXPORT_INCLUDES_ACCOUNT ? await refundTransferExportCaller(await createClient(), actorId) : null;
  const rows = await collectAdminListExportPages(
    REFUND_TRANSFERS_PAGE_SIZE,
    async (page) => {
      let data: Awaited<ReturnType<typeof loadRefundTransfers>>;
      try { data = await loadRefundTransfers(page); } catch { throw new AdminListExportLoadError(); }
      return { items: data.rows, total: data.total };
    },
    refundTransferRowKey,
  );
  if (!caller) return refundTransfersListExportSheet({ rows, accounts: null, accountExportId: null, now });
  const { exportId, accounts } = await revealRefundTransferAccounts(caller, rows);
  return refundTransfersListExportSheet({ rows, accounts, accountExportId: exportId, now });
}

/**
 * 화면 id와 화면 검색 파라미터로 목록 시트를 만든다. 상한을 넘으면 AdminListExportLimitError.
 * `actorId`는 라우트 권한 게이트를 통과한 운영자다. 환불 송금 대기의 계좌 열람은 쿠키 세션이 이 운영자와 같을 때만 한다.
 */
export async function loadAdminListExportSheet(
  screen: AdminListExportScreenId,
  params: SearchParams,
  now: Date,
  actorId?: string,
): Promise<AdminListExportSheet> {
  let sheet: AdminListExportSheet;
  if (screen === 'orders') sheet = await ordersSheet(params);
  else if (screen === 'unpaid') sheet = await unpaidSheet(params);
  else if (screen === 'dispatch' || screen === 'shipping') sheet = await shipmentsSheet(screen, params);
  else if (screen === 'refund-transfers') sheet = await refundTransfersSheet(now, actorId);
  else sheet = await claimsSheet(CLAIM_TYPES[screen], params, now);
  assertAdminListExportWithinLimit(sheet.rows.length, ADMIN_LIST_EXPORT_ROW_LIMIT, 'rows');
  return sheet;
}

/** 누가·언제·어느 화면·어떤 조건·몇 건을 내려받았는지 남긴다. 실패하면 파일을 내보내지 않는다. */
export async function recordAdminListExport(sheet: AdminListExportSheet): Promise<string> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('admin_record_list_export', {
    p_screen: sheet.screen,
    p_filters: sheet.filters,
    p_row_count: sheet.rows.length,
    p_record_count: sheet.recordCount,
  });
  if (error || typeof data !== 'string') throw new AdminListExportAuditError();
  return data;
}
