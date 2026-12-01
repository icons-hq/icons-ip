import 'server-only';

import { createClient } from '@/lib/supabase/server';
import { parseAdminPaymentPause, readPaymentPaused, type AdminPaymentPause } from './payment-pause';

function logUnreadable() {
  console.error('[payments/pause] 결제 일시정지 상태를 읽지 못했습니다. 멈추지 않은 것으로 진행합니다.');
}

/**
 * 지금 결제가 일시정지 상태인지. 부를 때마다 DB를 읽는다 — 요청 사이에 공유하거나 캐시하지 않는다(켜고 끈 즉시 반영).
 *
 * 읽지 못하면 false(멈추지 않음)다. 스위치를 읽는 길이 고장 났다고 판매 전체가 멈추면 안 되기 때문이다. 이 값이 틀려도
 * 돈은 안전하다 — 결제 준비와 결제 승인 직전의 거절은 DB가 같은 표를 직접 읽어 따로 강제한다.
 */
export async function loadPaymentPaused(): Promise<boolean> {
  try {
    const { data, error } = await (await createClient()).rpc('get_payment_pause');
    if (error) {
      logUnreadable();
      return false;
    }
    return readPaymentPaused(data);
  } catch {
    logUnreadable();
    return false;
  }
}

/** 어드민 화면용(platform.manage 운영자 전용 RPC). 못 읽으면 null — 화면은 상태를 모른 채 바꾸지 못하게 안내한다. */
export async function loadAdminPaymentPause(): Promise<AdminPaymentPause | null> {
  try {
    const { data, error } = await (await createClient()).rpc('admin_get_payment_pause');
    return error ? null : parseAdminPaymentPause(data);
  } catch {
    return null;
  }
}
