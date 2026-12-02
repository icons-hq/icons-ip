'use server';
import { revalidatePath } from 'next/cache';
import { OVERSEAS_REVIEW_PATH, type OverseasRequestStatus } from '@/lib/identity/overseas-adult';
import { purgeOverseasEvidence } from '@/lib/identity/overseas-evidence.server';
import { createClient } from '@/lib/supabase/server';
import { isUuid } from '@/lib/uuid';

export async function readOwnOverseasRequest(): Promise<OverseasRequestStatus | null> {
  const { data, error } = await (await createClient()).rpc('my_overseas_adult_request');
  if (error || !data?.intakeStatus) return null;
  return {
    // 국내 인증이 이미 유효하면 'domestic', 거주 국가가 한국이거나 인증한 번호가 +82면 'domestic_member'(휴대폰 본인확인으로 안내)다.
    intakeStatus: data.domesticVerified ? 'domestic' : data.domesticMember ? 'domestic_member' : data.intakeStatus,
    // 번호(+82)가 아니라 거주 국가만으로 국내 회원이면 거주 국가를 바꿔 해외 신분증으로 신청할 수 있다. 이미 받은 해외 승인이
    // 있으면 새로 신청할 일이 없다. DB가 이 값을 주지 않으면 안내하지 않는다.
    residenceChangeOpens: !data.domesticVerified && data.domesticMember === true && data.domesticByPhone === false && !data.request?.validUntil,
    request: data.request ?? null,
    checkedAt: new Date().toISOString(),
  };
}

export async function cancelOverseasRequest(id: string) {
  if (!isUuid(id)) return false;
  const { data, error } = await (await createClient()).rpc('cancel_overseas_adult_request', { p_id: id });
  if (error || data !== true) return false;
  await purgeOverseasEvidence(id).catch(() => null);
  revalidatePath(OVERSEAS_REVIEW_PATH);
  return true;
}
