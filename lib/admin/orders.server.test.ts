import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getAdminOrderExportSize, getAdminOrderRecords } from './orders.server';
import type { AdminOrderFilters } from './orders';

const ORDER_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';

const mocks = vi.hoisted(() => ({ client: null as unknown, deliveryRows: [] as Record<string, unknown>[], holds: new Map<string, unknown[]>(), holdIds: [] as string[][],
  holdList: { total: 0, items: [] } as { total: number; items: unknown[] } }));
/* 출고 보류는 별도 로더(admin_order_fulfillment_holds)가 읽는다. 보류 표시 계약은 아래 전용 시험이 본다. */
vi.mock('./fulfillment-holds.server', () => ({
  loadOrderFulfillmentHolds: async (ids: string[]) => { mocks.holdIds.push(ids); return mocks.holds; },
  listOrderFulfillmentHolds: async () => mocks.holdList,
}));
vi.mock('@/lib/order-delivery.server', () => ({ loadAdminOrderDeliveries: async (ids: string[]) => new Map(ids.map(id => [id, { orderId: id, address: mocks.deliveryRows.find(row => row.id === id)?.address ?? null, isGift: false }])) }));
vi.mock('@/lib/order-transactions.server', () => ({ loadAdminOrderTransactions: async (ids: string[]) => new Map(ids.map(id => [id, null])) }));

vi.mock('@/lib/supabase/server', () => ({ createClient: () => mocks.client }));
/* 택배사 레지스트리는 DB(`public.shipping_carriers`)에서 온다(#251). 앱에 상수
   목록이 없으므로 테스트도 고정 레지스트리를 주입한다 — 여기서 확인하려는 것은
   목록 자체가 아니라 운송장이 그 목록을 거쳐 그려지는가다. */
vi.mock('@/lib/orders/shipment.server', () => {
  const carriers = [{
    code: 'hanjin',
    label: '한진택배',
    active: true,
    trackingUrlTemplate: 'https://www.hanjin.com/kor/CMS/DeliveryMgr/WaybillResult.do'
      + '?mCode=MN038&schLang=KR&wblnumText2={trackingNumber}',
  }];
  return {
    getShippingCarrierRegistry: async () => carriers,
    loadShippingCarrierRegistry: async () => carriers,
  };
});


type Row = Record<string, unknown>;
type Result = { data: Row[] | null; error: { message: string } | null };

interface QueryRecord {
  table: string;
  select: string | null;
  eq: Array<[string, unknown]>;
  in: Array<[string, unknown[]]>;
  order: Array<[string, { ascending?: boolean } | undefined]>;
  range?: [number, number];
}

function createClient(input: {
  rpcRows?: Row[];
  rpcError?: string;
  rpcRowsByName?: Record<string, Row[]>;
  rpcCounts?: Record<string, number>;
  rpcErrorsByName?: Record<string, string>;
  rows?: Record<string, Row[]>;
  errors?: Record<string, string>;
  records: QueryRecord[];
  rpc: ReturnType<typeof vi.fn>;
}) {
  mocks.deliveryRows = input.rpcRowsByName?.admin_search_orders_console ?? input.rpcRows ?? [];
  return {
    rpc: input.rpc.mockImplementation(async (name: string) => ({
      data: name === 'admin_sales_order_counts' ? input.rpcCounts ?? { pending: 0, paid: 0, confirmed: 0, shipping: 0, delivered: 0, done: 0, canceled: 0 } : input.rpcRowsByName?.[name] ?? input.rpcRows ?? [],
      error: input.rpcErrorsByName?.[name]
        ? { message: input.rpcErrorsByName[name] }
        : input.rpcError ? { message: input.rpcError } : null,
    })),
    from(table: string) {
      const record: QueryRecord = { table, select: null, eq: [], in: [], order: [] };
      input.records.push(record);
      // PostgREST처럼 응답은 max_rows(1,000)에서 잘리고, range를 주면 그 구간만 돌려준다.
      const resolve = (): Result => {
        const rows = input.rows?.[table] ?? [];
        const [from, to] = record.range ?? [0, rows.length - 1];
        return {
          data: rows.slice(from, Math.min(to, from + 999) + 1),
          error: input.errors?.[table] ? { message: input.errors[table] } : null,
        };
      };
      const query = {
        select(columns: string) {
          record.select = columns;
          return query;
        },
        eq(column: string, value: unknown) {
          record.eq.push([column, value]);
          return query;
        },
        in(column: string, values: unknown[]) {
          record.in.push([column, values]);
          return query;
        },
        order(column: string, options?: { ascending?: boolean }) {
          record.order.push([column, options]);
          return query;
        },
        range(from: number, to: number) {
          record.range = [from, to];
          return query;
        },
        then<TResult1 = Result, TResult2 = never>(
          onfulfilled?: ((value: Result) => TResult1 | PromiseLike<TResult1>) | null,
          onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
        ) {
          return Promise.resolve(resolve()).then(onfulfilled, onrejected);
        },
      };
      return query;
    },
  };
}

const filters: AdminOrderFilters = {
  field: 'all',
  from: '2026-07-01',
  orderId: ORDER_ID,
  page: 2,
  query: 'fan@example.test',
  status: 'paid',
  to: '2026-07-14',
};

describe('getAdminOrderRecords', () => {
  beforeEach(() => {
    mocks.client = null;
  });

  it('한 페이지 주문의 상품 줄이 API 상한 1,000줄을 넘어도 끝까지 읽는다', async () => {
    const records: QueryRecord[] = [];
    mocks.client = createClient({
      records,
      rpc: vi.fn(),
      rpcRows: [{
        id: ORDER_ID, user_id: USER_ID, buyer_name: 'bulk', buyer_email: null, status: 'paid', total: 1500, address: null,
        created_at: '2026-07-14T06:00:00.000Z', updated_at: '2026-07-14T06:00:00.000Z', total_count: 1,
      }],
      rows: {
        order_items: Array.from({ length: 1500 }, (_, index) => ({
          id: `item-${String(index).padStart(4, '0')}`, order_id: ORDER_ID, qty: 1, unit_price: 1,
          good_name_snapshot: `상품 ${index}`,
        })),
        payment_summaries: [],
      },
    });

    const result = await getAdminOrderRecords(filters);

    expect(result.items[0].items).toHaveLength(1500);
    expect(records.filter((record) => record.table === 'order_items').map((record) => record.range))
      .toEqual([[0, 999], [1000, 1999]]);
  });

  it('filters and paginates in the staff-gated DB RPC, then joins only safe ledger fields', async () => {
    const records: QueryRecord[] = [];
    const rpc = vi.fn();
    mocks.client = createClient({
      records,
      rpc,
      rpcRows: [{
        id: ORDER_ID,
        user_id: USER_ID,
        buyer_name: 'maple_fan',
        buyer_email: 'fan@example.test',
        status: 'paid',
        total: 32000,
        address: {
          recipientName: '김팬',
          phone: '01012345678',
          postalCode: '04799',
          address1: '서울 성동구 성수이로 1',
          address2: '101호',
        },
        created_at: '2026-07-14T06:00:00.000Z',
        updated_at: '2026-07-14T06:01:00.000Z',
        cancellation_request_id: '33333333-3333-4333-8333-333333333333',
        cancellation_request_status: 'requested',
        cancellation_claim_type: 'cancel',
        cancellation_stage: 'requested',
        cancellation_reason_type: 'defect',
        cancellation_requested_at: '2026-07-14T07:00:00.000Z',
        cancellation_decided_at: null,
        cancellation_decision_note: null,
        shipping_carrier: 'hanjin',
        tracking_number: '123456789012',
        total_count: 27,
        payment_key: 'must-not-leak',
        raw: { cardNumber: 'must-not-leak' },
      }],
      rows: {
        order_shipments: [{id:'shipment-1',order_id:ORDER_ID,origin_id:'origin',origin_name_snapshot:'김포',shipping_fee:3000,status:'shipping',carrier:'hanjin',tracking_number:'123456789012',shipped_at:null,delivered_at:null,exported_at:null,order_shipment_items:[{order_item_id:'item-1'}]}],
        order_items: [{
          id: 'item-1',
          order_id: ORDER_ID,
          qty: 1,
          unit_price: 32000,
          good_name_snapshot: '화산강림 아크릴 스탠드',
        }],
        payment_summaries: [{
          id: 'payment-1',
          ref_id: ORDER_ID,
          provider: 'toss',
          amount: 32000,
          status: 'paid',
          created_at: '2026-07-14T06:01:00.000Z',
          payment_key: 'must-not-leak',
          raw: { cardNumber: 'must-not-leak' },
        }],
        refunds: [{
          id: 'refund-1',
          payment_id: 'payment-1',
          amount: 32000,
          status: 'requested',
          created_at: '2026-07-14T07:00:00.000Z',
          reason: 'must-not-leak',
        }],
      },
    });

    const result = await getAdminOrderRecords(filters);

    expect(rpc).toHaveBeenCalledWith('admin_search_orders_console', {
      p_field: 'all',
      p_from: '2026-07-01',
      p_limit: 50,
      p_offset: 50,
      p_query: 'fan@example.test',
      p_status: 'paid',
      p_to: '2026-07-14',
      p_date_field: 'ordered', p_payment_method: null, p_sort: 'newest',
    });
    expect(result).toMatchObject({
      filters,
      pageSize: 50,
      total: 27,
      items: [{
        id: ORDER_ID,
        userId: USER_ID,
        buyerName: 'maple_fan',
        buyerEmail: 'fan@example.test',
        status: 'paid',
        total: 32000,
        items: [{ id: 'item-1', name: '화산강림 아크릴 스탠드', qty: 1, unitPrice: 32000 }],
        payments: [{ id: 'payment-1', provider: 'toss', amount: 32000, status: 'paid', createdAt: '2026-07-14T06:01:00.000Z' }],
        refunds: [{ id: 'refund-1', amount: 32000, status: 'requested', createdAt: '2026-07-14T07:00:00.000Z' }],
        cancellationRequest: {
          id: '33333333-3333-4333-8333-333333333333',
          status: 'requested',
          claimType: 'cancel',
          stage: 'requested',
          reasonType: 'defect',
          requestedAt: '2026-07-14T07:00:00.000Z',
          decidedAt: null,
          decisionNote: null,
        },
        shipments: [{
          carrier: 'hanjin',
          carrierLabel: '한진택배',
          trackingNumber: '123456789012',
        }],
      }],
    });
    expect(records.filter(record => record.table === 'order_shipments')).toHaveLength(1);
    expect(records.find(record => record.table === 'order_shipments')?.in).toEqual([['order_id', [ORDER_ID]]]);
    // 사유 구분(reasonType)은 운영 판단에 필요해 노출하지만, 고객이 적은 자유
    // 서술 reason은 여전히 새면 안 된다. 키 이름으로 정확히 구분한다.
    expect(JSON.stringify(result)).not.toMatch(/must-not-leak|payment_key|"raw"|"reason"/);
    expect(records.find((record) => record.table === 'payment_summaries')?.select).toBe(
      'id,ref_id,provider,amount,status,created_at',
    );
    expect(records.find((record) => record.table === 'refunds')?.select).toBe(
      'id,payment_id,amount,status,created_at',
    );
  });

  it('출고 보류가 있는 주문에만 보류 사유를 싣는다(주문 조회 권한이면 읽는다)', async () => {
    const records: QueryRecord[] = [];
    const hold = { reason: 'provider_canceled', placedAt: '2026-11-18T01:00:00.000Z', providerStatus: 'CANCELED', providerCanceledAmount: 32000, unexplainedAmount: 32000, paymentAmount: 32000, outboundBlocked: true };
    mocks.holds = new Map([[ORDER_ID, [hold]]]);
    mocks.holdIds = [];
    mocks.client = createClient({
      records,
      rpc: vi.fn(),
      rpcRows: [{ id: ORDER_ID, user_id: USER_ID, buyer_name: 'maple_fan', buyer_email: null, status: 'paid', total: 32000, address: null,
        created_at: '2026-07-14T06:00:00.000Z', updated_at: '2026-07-14T06:01:00.000Z', cancellation_request_id: null, total_count: 1 }],
      rows: { order_shipments: [], order_items: [], payment_summaries: [], refunds: [] },
    });
    try {
      const result = await getAdminOrderRecords(filters, false, { canManage: false });
      expect(mocks.holdIds).toEqual([[ORDER_ID]]);
      expect(result.items[0].fulfillmentHolds).toEqual([hold]);
      // 화면 호출(건수 포함)은 출고 보류 묶음도 싣고, 목록 엑셀(건수 없음)은 읽지 않는다.
      expect(result.fulfillmentHoldList).toEqual({ total: 0, items: [] });
      const exported = await getAdminOrderRecords(filters, false, { canManage: false, includeCounts: false });
      expect(exported.fulfillmentHoldList).toBeUndefined();
    } finally {
      mocks.holds = new Map();
    }
  });

  it('returns an empty page without issuing broad child-table queries', async () => {
    const records: QueryRecord[] = [];
    const rpc = vi.fn();
    mocks.client = createClient({ records, rpc, rpcRows: [] });

    /* 행이 없어도 택배사 레지스트리는 함께 싣는다 — 콘솔에 상수 목록이 없어서
       빈 목록에서도 운송장 폼이 고를 값을 응답에서 받아야 한다(#251). */
    await expect(getAdminOrderRecords({ ...filters, page: 1 })).resolves.toEqual({
      carriers: [{
        code: 'hanjin',
        label: '한진택배',
        active: true,
        trackingUrlTemplate: 'https://www.hanjin.com/kor/CMS/DeliveryMgr/WaybillResult.do'
          + '?mCode=MN038&schLang=KR&wblnumText2={trackingNumber}',
      }],
      filters: { ...filters, page: 1 },
      items: [],
      pageSize: 50,
      total: 0,
      counts: { pending: 0, paid: 0, confirmed: 0, shipping: 0, delivered: 0, done: 0, canceled: 0 },
      fulfillmentHoldList: { total: 0, items: [] },
    });
    expect(records).toEqual([]);
  });

  it('passes the selected search field through to the staff RPC', async () => {
    const rpc = vi.fn();
    mocks.client = createClient({ records: [], rpc, rpcRows: [] });

    await getAdminOrderRecords({ ...filters, field: 'tracking', page: 1 });

    expect(rpc).toHaveBeenCalledWith('admin_search_orders_console', expect.objectContaining({
      p_field: 'tracking',
    }));
  });

  it('loads only the staff-safe Korpay attempt summary for its active cancellation request', async () => {
    const records: QueryRecord[] = [];
    const rpc = vi.fn();
    const requestId = '33333333-3333-4333-8333-333333333333';
    mocks.client = createClient({
      records,
      rpc,
      rpcRowsByName: {
        admin_search_orders_console: [{
          id: ORDER_ID,
          user_id: USER_ID,
          buyer_name: 'maple_fan',
          buyer_email: 'fan@example.test',
          status: 'paid',
          total: 32000,
          address: null,
          created_at: '2026-07-14T06:00:00.000Z',
          updated_at: '2026-07-14T06:01:00.000Z',
          cancellation_request_id: requestId,
          cancellation_request_status: 'needs_review',
          cancellation_claim_type: 'cancel',
          cancellation_stage: 'needs_review',
          cancellation_reason_type: 'change_of_mind',
          cancellation_requested_at: '2026-07-14T07:00:00.000Z',
          cancellation_decided_at: '2026-07-14T07:05:00.000Z',
          cancellation_decision_note: null,
          shipping_carrier: null,
          tracking_number: null,
          total_count: 1,
        }],
        admin_goods_manual_recovery_attempts: [{
          order_id: ORDER_ID,
          request_id: requestId,
          attempt_id: '44444444-4444-4444-8444-444444444444',
          provider_order_id: 'O0123456789ABCDEF',
          state: 'approved',
          amount: 32000,
          currency: 'KRW',
          created_at: '2026-07-14T06:00:30.000Z',
          updated_at: '2026-07-14T06:01:00.000Z',
          manual_recovery_available: true,
          payment_key: 'must-not-leak',
          tid: 'must-not-leak',
        }],
      },
      rows: { order_items: [], payment_summaries: [] },
    });

    const result = await getAdminOrderRecords({ ...filters, page: 1 }, true);

    expect(rpc).toHaveBeenCalledWith('admin_goods_manual_recovery_attempts', {
      p_order_ids: [ORDER_ID],
    });
    expect(result.items[0].manualRecoveryAttempt).toEqual({
      attemptId: '44444444-4444-4444-8444-444444444444',
      requestId,
      providerOrderId: 'O0123456789ABCDEF',
      state: 'approved',
      amount: 32000,
      currency: 'KRW',
      manualRecoveryAvailable: true,
    });
    expect(JSON.stringify(result.items[0].manualRecoveryAttempt)).not.toMatch(/payment_key|tid|must-not-leak/);
  });

  it('fails closed when a Korpay attempt summary does not match the active request', async () => {
    const requestId = '33333333-3333-4333-8333-333333333333';
    mocks.client = createClient({
      records: [],
      rpc: vi.fn(),
      rpcRowsByName: {
        admin_search_orders_console: [{
          id: ORDER_ID,
          user_id: USER_ID,
          buyer_name: 'maple_fan',
          buyer_email: null,
          status: 'pending',
          total: 32000,
          address: null,
          created_at: '2026-07-14T06:00:00.000Z',
          updated_at: '2026-07-14T06:01:00.000Z',
          cancellation_request_id: requestId,
          cancellation_request_status: 'needs_review',
          cancellation_claim_type: 'cancel',
          cancellation_stage: 'needs_review',
          cancellation_reason_type: 'change_of_mind',
          cancellation_requested_at: '2026-07-14T07:00:00.000Z',
          cancellation_decided_at: null,
          cancellation_decision_note: null,
          shipping_carrier: null,
          tracking_number: null,
          total_count: 1,
        }],
        admin_goods_manual_recovery_attempts: [{
          order_id: ORDER_ID,
          request_id: '55555555-5555-4555-8555-555555555555',
          attempt_id: '44444444-4444-4444-8444-444444444444',
          provider_order_id: 'O0123456789ABCDEF',
          state: 'unknown',
          amount: 32000,
          currency: 'KRW',
          manual_recovery_available: true,
        }],
      },
      rows: { order_items: [], payment_summaries: [] },
    });

    await expect(getAdminOrderRecords({ ...filters, page: 1 }, true)).rejects.toThrow(
      'mismatched payment attempt relation',
    );
  });

  it('throws on RPC or child query failures instead of rendering a false empty ledger', async () => {
    mocks.client = createClient({ records: [], rpc: vi.fn(), rpcError: 'private search failure' });
    await expect(getAdminOrderRecords(filters)).rejects.toThrow('Failed to load admin orders');

    mocks.client = createClient({
      records: [],
      rpc: vi.fn(),
      rpcRows: [{
        id: ORDER_ID,
        user_id: USER_ID,
        buyer_name: 'fan',
        buyer_email: null,
        status: 'paid',
        total: 1,
        address: null,
        created_at: '2026-07-14T06:00:00.000Z',
        updated_at: '2026-07-14T06:00:00.000Z',
        cancellation_request_id: null,
        cancellation_request_status: null,
        cancellation_requested_at: null,
        cancellation_decided_at: null,
        cancellation_decision_note: null,
        total_count: 1,
      }],
      errors: { order_items: 'private item failure' },
    });
    await expect(getAdminOrderRecords(filters)).rejects.toThrow('Failed to load admin order items');
  });

  /* 모르는 단계를 'requested'로 접으면 수거 중인 반품이 주문 콘솔에서 승인
     가능한 청약철회로 보인다(#252 F1). 사유 구분과 같은 이유로 fail closed다. */
  it('fails closed on an unsupported claim stage', async () => {
    mocks.client = createClient({
      records: [],
      rpc: vi.fn(),
      rpcRows: [{
        id: ORDER_ID,
        user_id: USER_ID,
        buyer_name: 'fan',
        buyer_email: null,
        status: 'paid',
        total: 1,
        address: null,
        created_at: '2026-07-14T06:00:00.000Z',
        updated_at: '2026-07-14T06:00:00.000Z',
        cancellation_request_id: '33333333-3333-4333-8333-333333333333',
        cancellation_request_status: 'requested',
        cancellation_claim_type: 'cancel',
        cancellation_stage: 'awaiting_courier',
        cancellation_reason_type: 'change_of_mind',
        cancellation_requested_at: '2026-07-14T07:00:00.000Z',
        cancellation_decided_at: null,
        cancellation_decision_note: null,
        total_count: 1,
      }],
    });

    await expect(getAdminOrderRecords(filters)).rejects.toThrow('unsupported claim stage');
  });

  // 사유 구분은 기한과 배송비 부담 주체를 가른다. 모르는 값을 조용히 단순 변심으로
  // 접으면 운영자가 잘못된 근거로 승인한다.
  it('fails closed on an unsupported cancellation reason type', async () => {
    mocks.client = createClient({
      records: [],
      rpc: vi.fn(),
      rpcRows: [{
        id: ORDER_ID,
        user_id: USER_ID,
        buyer_name: 'fan',
        buyer_email: null,
        status: 'paid',
        total: 1,
        address: null,
        created_at: '2026-07-14T06:00:00.000Z',
        updated_at: '2026-07-14T06:00:00.000Z',
        cancellation_request_id: '33333333-3333-4333-8333-333333333333',
        cancellation_request_status: 'requested',
        cancellation_claim_type: 'cancel',
        cancellation_stage: 'requested',
        cancellation_reason_type: 'act_of_god',
        cancellation_requested_at: '2026-07-14T07:00:00.000Z',
        cancellation_decided_at: null,
        cancellation_decision_note: null,
        total_count: 1,
      }],
    });

    await expect(getAdminOrderRecords(filters)).rejects.toThrow(
      'unsupported cancellation reason type',
    );
  });

  /* 2026-10-12 QA-4·QA-10: 운영자 전액 취소는 운영 사유를, 결제확인필요 요청은 정합화
     오류 코드를 함께 싣는다. 운영 사유는 운영자 취소에만 있다 — 짝이 어긋나면 fail closed. */
  function staffRow(overrides: Record<string, unknown>) {
    return {
      id: ORDER_ID,
      user_id: USER_ID,
      buyer_name: 'fan',
      buyer_email: null,
      status: 'paid',
      total: 1,
      address: null,
      created_at: '2026-07-14T06:00:00.000Z',
      updated_at: '2026-07-14T06:00:00.000Z',
      cancellation_request_id: '33333333-3333-4333-8333-333333333333',
      cancellation_request_status: 'needs_review',
      cancellation_claim_type: 'cancel',
      cancellation_stage: 'needs_review',
      cancellation_reason_type: 'staff',
      cancellation_staff_reason_code: 'test_payment_cleanup',
      cancellation_last_error_code: 'provider_unavailable',
      cancellation_requested_at: '2026-07-14T07:00:00.000Z',
      cancellation_decided_at: '2026-07-14T07:00:00.000Z',
      cancellation_decision_note: null,
      total_count: 1,
      ...overrides,
    };
  }

  it('운영자 전액 취소의 운영 사유와 결제사 확인 오류 코드를 싣는다', async () => {
    mocks.client = createClient({ records: [], rpc: vi.fn(), rpcRows: [staffRow({})] });

    const result = await getAdminOrderRecords(filters);
    expect(result.items[0].cancellationRequest).toMatchObject({
      reasonType: 'staff',
      staffReasonCode: 'test_payment_cleanup',
      lastErrorCode: 'provider_unavailable',
    });
  });

  it('운영 사유 짝이 어긋나면 fail closed다', async () => {
    mocks.client = createClient({
      records: [], rpc: vi.fn(), rpcRows: [staffRow({ cancellation_staff_reason_code: null })],
    });
    await expect(getAdminOrderRecords(filters)).rejects.toThrow('unsupported staff cancellation reason');

    mocks.client = createClient({
      records: [], rpc: vi.fn(), rpcRows: [staffRow({ cancellation_reason_type: 'change_of_mind' })],
    });
    await expect(getAdminOrderRecords(filters)).rejects.toThrow('unexpected staff cancellation reason');
  });
});

it('read-only order search skips payment/refund queries and cancellation operating detail', async () => {
  const records: QueryRecord[] = []; const rpc = vi.fn();
  mocks.client = createClient({ records, rpc, rpcRows: [{ id: ORDER_ID, user_id: USER_ID, buyer_name: 'reader', buyer_email: null,
    status: 'paid', total: 100, address: null, created_at: '2026-10-13', updated_at: '2026-10-13', total_count: 1,
    cancellation_request_id: 'must-not-project', cancellation_decision_note: 'private-note' }], rows: { order_items: [] } });
  const result = await getAdminOrderRecords(filters, true, { canManage: false });
  expect(records.some(row => ['payment_summaries', 'refunds'].includes(row.table))).toBe(false);
  expect(rpc).not.toHaveBeenCalledWith('admin_goods_manual_recovery_attempts', expect.anything());
  expect(result.items[0]).toMatchObject({ payments: [], refunds: [], cancellationRequest: null, manualRecoveryAttempt: null });
  expect(JSON.stringify(result)).not.toContain('private-note');
});

/* 토스 가상계좌(ADR-0049): 처리 패널이 여는 주문 하나만 입금 정보를 읽는다(목록 전체·엑셀·조회 전용 권한은 읽지 않는다). */
describe('가상계좌 입금 정보(처리 패널 주문)', () => {
  const OTHER_ORDER_ID = '44444444-4444-4444-8444-444444444444';
  const row = (id: string) => ({ id, user_id: USER_ID, buyer_name: 'va', buyer_email: null, status: 'pending', total: 32000, address: null,
    created_at: '2026-11-24T01:00:00.000Z', updated_at: '2026-11-24T01:00:00.000Z', total_count: 2 });
  const account = { bankCode: '20', accountNumber: 'X1234567890', dueAt: '2026-11-25T01:00:00.000Z', amount: 32000, useEscrow: true, state: 'awaiting' };

  it('지정한 주문만 admin_order_virtual_account로 읽어 싣는다', async () => {
    const rpc = vi.fn();
    mocks.client = createClient({ records: [], rpc, rpcRowsByName: { admin_search_orders_console: [row(OTHER_ORDER_ID), row(ORDER_ID)],
      admin_order_virtual_account: account as never }, rows: { order_items: [] } });
    const result = await getAdminOrderRecords({ ...filters, orderId: ORDER_ID });
    expect(rpc.mock.calls.filter(([name]) => name === 'admin_order_virtual_account')).toEqual([['admin_order_virtual_account', { p_order_id: ORDER_ID }]]);
    expect(result.items.find(item => item.id === ORDER_ID)?.virtualAccount).toEqual({ ...account, escrow: null, refund: null });
    expect(result.items.find(item => item.id === OTHER_ORDER_ID)).not.toHaveProperty('virtualAccount');
  });

  it('고른 주문이 가상계좌가 아니면 null이다', async () => {
    const rpc = vi.fn();
    mocks.client = createClient({ records: [], rpc, rpcRowsByName: { admin_search_orders_console: [row(OTHER_ORDER_ID), row(ORDER_ID)] },
      rows: { order_items: [] } });
    /* 가상계좌가 아닌 주문은 RPC가 null을 돌려준다(이 시험 클라이언트의 이름별 응답은 null을 담지 못해 따로 둔다). */
    const base = rpc.getMockImplementation()!;
    rpc.mockImplementation(async (name: string, args: unknown) => name === 'admin_order_virtual_account' ? { data: null, error: null } : base(name, args));
    const result = await getAdminOrderRecords({ ...filters, orderId: OTHER_ORDER_ID });
    expect(rpc).toHaveBeenCalledWith('admin_order_virtual_account', { p_order_id: OTHER_ORDER_ID });
    expect(result.items[0].virtualAccount).toBeNull();
  });

  /* 처리 패널은 목록에서 주문을 골랐을 때만 그린다 — 고르지 않았거나 이 쪽에 없는 주문이면 맨 위 주문의 가상계좌를 읽지 않는다. */
  it.each([null, '55555555-5555-4555-8555-555555555555'])('고른 주문이 목록에 없으면(%s) 가상계좌를 읽지 않는다', async (orderId) => {
    const rpc = vi.fn();
    mocks.client = createClient({ records: [], rpc, rpcRowsByName: { admin_search_orders_console: [row(OTHER_ORDER_ID), row(ORDER_ID)],
      admin_order_virtual_account: account as never }, rows: { order_items: [] } });
    const result = await getAdminOrderRecords({ ...filters, orderId });
    expect(rpc.mock.calls.filter(([name]) => name === 'admin_order_virtual_account')).toEqual([]);
    for (const item of result.items) { expect(item).not.toHaveProperty('virtualAccount'); expect(item).not.toHaveProperty('virtualAccountUnavailable'); }
  });

  it('읽지 못하면 가상계좌가 아니라고 하지 않고 불러오지 못했다고 표시한다', async () => {
    mocks.client = createClient({ records: [], rpc: vi.fn(), rpcRowsByName: { admin_search_orders_console: [row(ORDER_ID)] },
      rpcErrorsByName: { admin_order_virtual_account: 'statement_timeout' }, rows: { order_items: [] } });
    const result = await getAdminOrderRecords({ ...filters, orderId: ORDER_ID });
    expect(result.items[0]).toMatchObject({ virtualAccountUnavailable: true });
    expect(result.items[0]).not.toHaveProperty('virtualAccount');
  });

  it('목록 엑셀(건수 안 읽음)과 조회 전용 권한은 읽지 않는다', async () => {
    for (const options of [{ includeCounts: false }, { canManage: false }]) {
      const rpc = vi.fn();
      mocks.client = createClient({ records: [], rpc, rpcRowsByName: { admin_search_orders_console: [row(ORDER_ID)], admin_order_virtual_account: account as never },
        rows: { order_items: [] } });
      const result = await getAdminOrderRecords({ ...filters, orderId: ORDER_ID }, false, options);
      expect(rpc, JSON.stringify(options)).not.toHaveBeenCalledWith('admin_order_virtual_account', expect.anything());
      expect(result.items[0]).not.toHaveProperty('virtualAccount');
    }
  });
});

/* 주문 목록 엑셀의 크기 미리 세기(T2-F07): 목록과 같은 조건을 넘기고, 믿을 수 없는 응답은 "세지 못함"으로 돌려 예전 확인에 맡긴다. */
describe('getAdminOrderExportSize', () => {
  const sizeFilters: AdminOrderFilters = { ...filters, query: '', status: 'all', dateField: 'shipped', paymentMethod: 'card' };

  it('목록과 같은 조건(상태·기간·기준일·검색·결제수단)으로 센다', async () => {
    const rpc = vi.fn(async () => ({ data: { orders: 7539, rows: 12372 }, error: null }));
    mocks.client = { rpc };
    await expect(getAdminOrderExportSize(sizeFilters)).resolves.toEqual({ orders: 7539, rows: 12372 });
    expect(rpc).toHaveBeenCalledWith('admin_sales_order_export_size', {
      p_status: null, p_from: '2026-07-01', p_to: '2026-07-14', p_query: null, p_field: 'all', p_date_field: 'shipped', p_payment_method: 'card',
    });

    await getAdminOrderExportSize(filters);
    expect(rpc).toHaveBeenLastCalledWith('admin_sales_order_export_size', expect.objectContaining({
      p_status: 'paid', p_query: 'fan@example.test', p_date_field: 'ordered', p_payment_method: null,
    }));
  });

  it.each([
    ['조회 오류', { data: null, error: { message: 'function does not exist' } }],
    ['빈 응답', { data: null, error: null }],
    ['글자로 온 건수', { data: { orders: '10', rows: 12 }, error: null }],
    ['음수', { data: { orders: 1, rows: -1 }, error: null }],
    ['행 수가 빠진 응답', { data: { orders: 1 }, error: null }],
  ])('%s이면 세지 못한 것으로 돌려준다', async (_label, response) => {
    mocks.client = { rpc: vi.fn(async () => response) };
    await expect(getAdminOrderExportSize(sizeFilters)).resolves.toBeNull();
  });
});
