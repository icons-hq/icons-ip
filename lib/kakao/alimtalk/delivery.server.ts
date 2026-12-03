import 'server-only';

import type { createServiceClient } from '@/lib/supabase/service';
import { isUuid } from '@/lib/uuid';
import type { AlimtalkSendResult, NhnAlimtalkSender } from './nhn.server';

export type AlimtalkClaim =
  | { ok: true; deliveryId: string; claimToken: string; recipientNo: string }
  | { ok: false; reason: string };

const CLAIM_REASONS = new Set([
  'order_missing', 'shipment_missing', 'account_unavailable', 'no_verified_phone', 'unsupported_number',
  'already_onboarded', 'already_sent', 'in_progress', 'outcome_unknown', 'attempts_exhausted', 'before_order_notice_activation',
]);

export function parseAlimtalkClaim(data: unknown): AlimtalkClaim {
  const value = data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : null;
  if (value?.ok === true && isUuid(value.deliveryId) && isUuid(value.claimToken)
    && typeof value.recipientNo === 'string' && /^01[016789][0-9]{7,8}$/.test(value.recipientNo)) {
    return { ok: true, deliveryId: value.deliveryId, claimToken: value.claimToken, recipientNo: value.recipientNo };
  }
  if (value?.ok === false && typeof value.reason === 'string' && CLAIM_REASONS.has(value.reason)) {
    return { ok: false, reason: value.reason };
  }
  throw new Error('alimtalk_claim_invalid');
}

type Claimed = Extract<AlimtalkClaim, { ok: true }>;

export async function completeAlimtalkDelivery(service: ReturnType<typeof createServiceClient>, claim: Claimed, result: AlimtalkSendResult) {
  const { data, error } = await service.rpc('service_complete_kakao_alimtalk_delivery', {
    p_delivery_id: claim.deliveryId,
    p_claim_token: claim.claimToken,
    p_status: result.status,
    p_provider_request_id: result.status === 'sent' ? result.requestId : null,
    p_error_code: result.status === 'sent' ? null : result.error,
  });
  if (error || typeof data !== 'boolean') throw new Error('alimtalk_complete_failed');
  return data;
}

export async function sendClaimedAlimtalk(input: {
  claim: Claimed;
  sender: Pick<NhnAlimtalkSender, 'send'>;
  templateCode: string;
  parameters: Record<string, string>;
  complete: (claim: Claimed, result: AlimtalkSendResult) => Promise<boolean>;
  onRecordFailure: () => void;
}): Promise<AlimtalkSendResult> {
  let result: AlimtalkSendResult;
  try {
    result = await input.sender.send({
      templateCode: input.templateCode, recipientNo: input.claim.recipientNo,
      templateParameter: input.parameters, idempotencyKey: input.claim.claimToken,
    });
  } catch {
    result = { status: 'unknown', error: 'unexpected_send_failure' };
  }
  try {
    if (!await input.complete(input.claim, result)) input.onRecordFailure();
  } catch {
    input.onRecordFailure();
  }
  return result;
}
