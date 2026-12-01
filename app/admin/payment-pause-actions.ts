'use server';

import { revalidatePath } from 'next/cache';
import { unstable_rethrow } from 'next/navigation';
import { requireAdminActionAccess } from '@/lib/admin/action-access.server';
import {
  PAYMENT_PAUSE_PATH, PAYMENT_PAUSE_REASON_MAX, parseAdminPaymentPause, type AdminPaymentPause,
} from '@/lib/payments/payment-pause';
import { createClient } from '@/lib/supabase/server';

export type PaymentPauseResult = { state: AdminPaymentPause } | { error: string };

const FORBIDDEN = '결제 일시정지를 바꿀 권한이 없습니다. 관리자 계정으로 로그인했는지 확인해주세요.';
/* 비상 스위치라 실패 안내는 "지금 상태를 먼저 확인하고 다시 누르기"로 통일한다. 같은 상태로 다시 눌러도 한 번만 반영된다. */
const UNKNOWN = '처리 결과를 확인하지 못했습니다. 새로고침해 지금 상태를 확인한 뒤, 바뀌지 않았으면 다시 눌러주세요.';

/**
 * 결제 일시정지를 켜거나 끈다(관리자 전용). 권한은 화면 게이트와 DB 함수(platform.manage)가 각각 확인하고,
 * 누가·언제·켬/끔·사유가 감사 기록에 남는다. 켜면 DB가 새 결제 준비와 결제사 승인 직전의 결제를 바로 막는다.
 */
export async function setPaymentPauseAction(paused: unknown, reason: unknown): Promise<PaymentPauseResult> {
  if (!await requireAdminActionAccess(PAYMENT_PAUSE_PATH, { adminOnly: true, capability: 'platform.manage' })) return { error: FORBIDDEN };
  if (typeof paused !== 'boolean' || (reason !== null && typeof reason !== 'string')) return { error: UNKNOWN };
  const trimmed = (reason ?? '').trim();
  if ([...trimmed].length > PAYMENT_PAUSE_REASON_MAX) return { error: `사유는 ${PAYMENT_PAUSE_REASON_MAX}자 안으로 적어주세요.` };
  try {
    const { data, error } = await (await createClient()).rpc('admin_set_payment_pause', {
      p_paused: paused, p_reason: paused && trimmed ? trimmed : null,
    });
    if (error?.code === '42501' || error?.code === '28000') return { error: FORBIDDEN };
    const state = error ? null : parseAdminPaymentPause(data);
    if (!state || state.paused !== paused) return { error: UNKNOWN };
    revalidatePath(PAYMENT_PAUSE_PATH);
    return { state };
  } catch (error) {
    unstable_rethrow(error);
    return { error: UNKNOWN };
  }
}
