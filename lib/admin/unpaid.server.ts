import 'server-only';

import { normalizeBankDepositConfidence } from '@/lib/payments/bank-deposit-feed';
import { createClient } from '@/lib/supabase/server';
import {
  ADMIN_UNPAID_PAGE_SIZE,
  type AdminBankDepositRow,
  type AdminUnpaidConsoleData,
  type AdminUnpaidFilters,
  type AdminUnpaidOrderRow,
} from './unpaid';

interface UnpaidRow {
  order_number?: string;
  order_id: string;
  buyer_name: string | null;
  buyer_id: string;
  recipient_name: string | null;
  total: number;
  created_at: string;
  expires_at: string | null;
  extended_at: string | null;
  deposit_code: string;
  item_summary: string | null;
  attempt_state: string | null;
  total_count: number;
}

interface DepositRow {
  deposit_id: string;
  source: string;
  external_id: string;
  deposited_at: string;
  depositor_name: string;
  amount: number;
  raw_reference: string | null;
  suggested_order_id: string | null;
  suggested_order_code: string | null;
  suggested_confidence: string | null;
}

/**
 * 입금 내역이 제안한 주문의 금액과 주문번호(주문 id → 값). 금액은 화면이 "입금액이 주문 금액과 다르다"를 말하고 금액이 다른
 * 이유를 받을지 가리는 데, 주문번호는 확정한 뒤 결과 한 줄이 어느 주문인지 말하는 데만 쓴다 — 확정할 때의 판정은
 * DB(admin_confirm_bank_deposit)가 같은 두 금액으로 다시 한다.
 * 지금 쪽 목록에 있는 주문은 그 줄의 값을 쓰고, 없는 주문만 따로 읽는다(주문 조회 권한으로 읽는 읽기 전용 조회).
 * 읽지 못한 주문은 비워 둔다 — 그 줄은 입금 제안의 확신도('주문코드 일치 · 금액 다름')로 가리고 입금확인코드로 가리킨다.
 */
async function suggestedOrderFacts(
  supabase: Awaited<ReturnType<typeof createClient>>,
  rows: readonly UnpaidRow[],
  depositRows: readonly DepositRow[],
): Promise<Map<string, { total: number | null; orderNumber: string | null }>> {
  const facts = new Map<string, { total: number | null; orderNumber: string | null }>();
  const fact = (total: unknown, orderNumber: unknown) => ({
    total: typeof total === 'number' && Number.isSafeInteger(total) ? total : null,
    orderNumber: typeof orderNumber === 'string' && orderNumber ? orderNumber : null,
  });
  const wanted = new Set(depositRows.map((row) => row.suggested_order_id).filter((id): id is string => Boolean(id)));
  if (wanted.size === 0) return facts;
  for (const row of rows) if (wanted.has(row.order_id)) facts.set(row.order_id, fact(row.total, row.order_number));
  const missing = [...wanted].filter((id) => !facts.has(id));
  if (missing.length === 0) return facts;
  try {
    const { data, error } = await supabase.from('orders').select('id,total,order_number').in('id', missing);
    if (error) return facts;
    for (const row of (data ?? []) as { id?: unknown; total?: unknown; order_number?: unknown }[]) {
      if (typeof row.id === 'string') facts.set(row.id, fact(row.total, row.order_number));
    }
  } catch { /* 주문을 못 읽어도 목록은 그대로 보인다. */ }
  return facts;
}

/**
 * 미입금 무통장 주문 목록.
 *
 * staff RLS만으로는 주문·품목·프로필을 한 번에 읽을 수 없어 전용 RPC를 쓴다.
 * 주소·연락처는 일부러 싣지 않는다 — 입금 대조에 필요한 정보가 아니고, 목록
 * 화면에 개인정보를 늘어놓을 이유가 없다.
 */
export async function getAdminUnpaidOrders(
  filters: AdminUnpaidFilters,
  /* 목록 엑셀 다운로드 전용: RPC 상한(200건) 안에서 페이지를 키우고 입금 큐는 읽지 않는다. */
  options: { pageSize?: number; includeDeposits?: boolean } = {},
): Promise<AdminUnpaidConsoleData> {
  const pageSize = Math.min(Math.max(Math.trunc(options.pageSize ?? filters.pageSize ?? ADMIN_UNPAID_PAGE_SIZE) || ADMIN_UNPAID_PAGE_SIZE, 1), 200);
  const supabase = await createClient();
  const [{ data, error }, { data: depositData, error: depositError }] = await Promise.all([
    supabase.rpc('admin_unpaid_bank_transfer_orders_console', {
      p_query: filters.query || null,
      p_limit: pageSize,
      p_offset: (filters.page - 1) * pageSize,
      p_state: filters.state ?? null,
      p_sort: filters.sort ?? 'oldest',
    }),
    options.includeDeposits === false
      ? Promise.resolve({ data: [], error: null })
      : supabase.rpc('admin_bank_deposit_queue', { p_status: 'unmatched', p_limit: 30 }),
  ]);

  if (error) throw new Error(`Failed to load unpaid orders: ${error.message}`);
  if (depositError) throw new Error(`Failed to load bank deposits: ${depositError.message}`);

  const rows = (data ?? []) as UnpaidRow[];
  const depositRows = (depositData ?? []) as DepositRow[];
  const suggestedOrders = await suggestedOrderFacts(supabase, rows, depositRows);
  const deposits: AdminBankDepositRow[] = depositRows.map((row) => ({
    id: row.deposit_id,
    source: row.source,
    externalId: row.external_id,
    depositedAt: row.deposited_at,
    depositorName: row.depositor_name,
    amount: row.amount,
    rawReference: row.raw_reference,
    suggestedOrderId: row.suggested_order_id,
    suggestedOrderCode: row.suggested_order_code,
    suggestedConfidence: normalizeBankDepositConfidence(row.suggested_confidence),
    suggestedOrderTotal: row.suggested_order_id ? suggestedOrders.get(row.suggested_order_id)?.total ?? null : null,
    suggestedOrderNumber: row.suggested_order_id ? suggestedOrders.get(row.suggested_order_id)?.orderNumber ?? null : null,
  }));
  const unpaid: AdminUnpaidOrderRow[] = rows.map((row) => ({
    id: row.order_id,
    ...(row.order_number ? { orderNumber: row.order_number } : {}),
    buyerName: row.buyer_name?.trim() || `fan_${row.buyer_id.slice(0, 6)}`,
    buyerId: row.buyer_id,
    recipientName: row.recipient_name?.trim() ?? '',
    total: row.total,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    extendedAt: row.extended_at,
    depositCode: row.deposit_code,
    itemSummary: row.item_summary ?? '',
    attemptState: row.attempt_state,
  }));

  return {
    filters,
    pageSize,
    rows: unpaid,
    total: rows[0]?.total_count ?? 0,
    deposits,
  };
}
