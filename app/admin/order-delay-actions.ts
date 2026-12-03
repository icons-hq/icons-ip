'use server';

import { isUuid } from '@/lib/uuid';

import { revalidatePath } from 'next/cache';
import { requireAdminActionAccess } from '@/lib/admin/action-access.server';
import { createClient } from '@/lib/supabase/server';
import { emailDispatcherFromEnvironment } from '@/lib/email/dispatcher.server';
import { canOpenOperationsSwitches } from '@/lib/admin/operations-switches.server';
import { ADMIN_SALES_ACCESS_DENIED } from '@/lib/admin/vocabulary';
import {
  orderDelayNoticeError,
  parseOrderDelayNotice,
  type OrderDelayNoticeActionResult,
  type OrderDelayNoticeSummary,
  type PrepareOrderDelayNotice,
} from '@/lib/admin/order-delay-notices';

async function run(name: string, args: Record<string, unknown>): Promise<OrderDelayNoticeActionResult> {
  try {
    const client = await createClient();
    const { data, error } = await client.rpc(name, args);
    if (error) return { error: orderDelayNoticeError(error.message) };
    /* 예약 일정 일괄 변경 안내는 대상 전원의 이메일을 싣지 않는 일괄 결과 문서로만 연다(QNA-040). */
    if (data && typeof data === 'object' && (data as { kind?: unknown }).kind === 'preorder_schedule')
      return { error: orderDelayNoticeError('delay_notice_preorder_schedule') };
    const notice = parseOrderDelayNotice(data);
    if (!notice) return { error: orderDelayNoticeError('invalid_result') };
    return {
      notice,
      emailConfigured: Boolean(emailDispatcherFromEnvironment()),
      switchesLink: await canOpenOperationsSwitches(),
    };
  } catch {
    return { error: orderDelayNoticeError('connection_lost') };
  }
}

function isCalendarDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export async function prepareOrderDelayNoticeAction(input: PrepareOrderDelayNotice): Promise<OrderDelayNoticeActionResult> {
  if (!(await requireAdminActionAccess('/admin/sales/dispatch', { capability: 'sales.manage' }))) return { error: ADMIN_SALES_ACCESS_DENIED };
  if (
    !input ||
    typeof input.requestId !== 'string' ||
    !isUuid(input.requestId) ||
    !Array.isArray(input.shipmentIds) ||
    input.shipmentIds.length < 1 ||
    input.shipmentIds.length > 100 ||
    input.shipmentIds.some((id) => typeof id !== 'string' || !isUuid(id)) ||
    typeof input.title !== 'string' ||
    !input.title.trim() ||
    input.title.trim().length > 80 ||
    /[\r\n]/.test(input.title) ||
    typeof input.body !== 'string' ||
    !input.body.trim() ||
    input.body.trim().length > 350 ||
    (input.expectedShipDate !== null && !isCalendarDay(input.expectedShipDate))
  )
    return { error: orderDelayNoticeError('invalid_delay_notice') };
  if (input.nextUpdateDate != null && (input.expectedShipDate !== null || !isCalendarDay(input.nextUpdateDate))) {
    return { error: orderDelayNoticeError('invalid_delay_notice_followup') };
  }
  return run('admin_prepare_order_delay_notice', {
    target_notice: input.requestId.toLowerCase(),
    target_shipments: [...new Set(input.shipmentIds.map((id) => id.toLowerCase()))].sort(),
    customer_title: input.title.trim(),
    customer_body: input.body.trim(),
    expected_ship_date: input.expectedShipDate,
    ...(input.nextUpdateDate !== undefined ? { p_next_update_date: input.nextUpdateDate } : {}),
  });
}

export async function readOrderDelayNoticeAction(id: string): Promise<OrderDelayNoticeActionResult> {
  if (!(await requireAdminActionAccess('/admin/sales/dispatch', { capability: 'sales.manage' }))) return { error: ADMIN_SALES_ACCESS_DENIED };
  if (typeof id !== 'string' || !isUuid(id)) return { error: orderDelayNoticeError('delay_notice_not_found') };
  return run('admin_get_order_delay_notice', { target_notice: id });
}

async function mutate(id: string, name: string): Promise<OrderDelayNoticeActionResult> {
  if (!(await requireAdminActionAccess('/admin/sales/dispatch', { capability: 'sales.manage' }))) return { error: ADMIN_SALES_ACCESS_DENIED };
  if (typeof id !== 'string' || !isUuid(id)) return { error: orderDelayNoticeError('delay_notice_not_found') };
  // Read first so a committed request can always be recovered even if the provider was subsequently disabled.
  const current = await run('admin_get_order_delay_notice', {
    target_notice: id,
  });
  if (current.error || !current.notice) return current;
  if (name === 'admin_request_order_delay_notice' && current.notice.requestedAt) return current;
  if (!current.emailConfigured)
    return {
      ...current,
      error: '메일 발송 서비스 연결(발송 키·서명 설정)이 아직 준비되지 않았습니다. 개발 담당자에게 메일 발송 설정을 요청해주세요.',
    };
  if (!current.notice.emailEnabled)
    return {
      ...current,
      error: orderDelayNoticeError('delay_notice_delivery_disabled'),
    };
  const result = await run(name, { target_notice: id });
  if (result.notice) {
    revalidatePath('/admin/sales/dispatch');
    revalidatePath('/notifications');
  }
  return result;
}
export async function requestOrderDelayNoticeAction(id: string) {
  return mutate(id, 'admin_request_order_delay_notice');
}
export async function retryOrderDelayNoticeAction(id: string) {
  return mutate(id, 'admin_retry_order_delay_notice');
}

export async function listOrderDelayNoticesAction(): Promise<{
  notices?: OrderDelayNoticeSummary[];
  error?: string;
}> {
  if (!(await requireAdminActionAccess('/admin/sales/dispatch', { capability: 'sales.manage' }))) return { error: ADMIN_SALES_ACCESS_DENIED };
  try {
    const client = await createClient();
    const { data, error } = await client.rpc('admin_list_order_delay_notices', {
      target_order: null,
    });
    if (
      error ||
      !Array.isArray(data) ||
      data.length > 30 ||
      !data.every(
        (row) =>
          row &&
          typeof row.id === 'string' &&
          isUuid(row.id) &&
          typeof row.title === 'string' &&
          typeof row.createdAt === 'string' &&
          (row.kind === undefined || row.kind === 'dispatch_delay' || row.kind === 'preorder_schedule') &&
          (row.scheduleChangeId === undefined || row.scheduleChangeId === null || isUuid(row.scheduleChangeId)),
      )
    )
      return { error: '이전 안내 기록을 불러오지 못했습니다.' };
    return { notices: data as OrderDelayNoticeSummary[] };
  } catch {
    return { error: '이전 안내 기록을 불러오지 못했습니다.' };
  }
}
