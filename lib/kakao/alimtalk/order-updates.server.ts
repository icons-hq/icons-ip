import 'server-only';

import { orderReferenceLabel } from '@/lib/orders';
import { createServiceClient, getServiceRoleConfig } from '@/lib/supabase/service';
import { isUuid } from '@/lib/uuid';
import { completeAlimtalkDelivery, parseAlimtalkClaim, sendClaimedAlimtalk } from './delivery.server';
import { createNhnAlimtalkSender, kakaoAlimtalkConfig, type KakaoAlimtalkConfig, type NhnAlimtalkSender } from './nhn.server';
import { ALIMTALK_TEMPLATES, alimtalkItemSummary, type OrderUpdateTemplate } from './templates';
import { approvedOrderUpdates } from './template-review.server';

const BATCH = 50;
const PARALLEL_SENDS = 8;
type Service = ReturnType<typeof createServiceClient>;

function object(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parameters(job: Record<string, unknown>, template: OrderUpdateTemplate): Record<string, string> | null {
  if (!isUuid(job.orderId) || (job.orderNumber !== null && typeof job.orderNumber !== 'string')
    || !Array.isArray(job.itemNames) || !job.itemNames.length || !job.itemNames.every(name => typeof name === 'string' && name.trim())
    || !object(job.fields)) return null;
  const result: Record<string, string> = {
    주문ID: job.orderId, 주문번호: orderReferenceLabel(job.orderId, job.orderNumber), 상품명: alimtalkItemSummary(job.itemNames),
  };
  for (const [key, value] of Object.entries(job.fields)) {
    if (Object.hasOwn(result, key) || !ALIMTALK_TEMPLATES[template].variables.includes(key)
      || typeof value !== 'string' || !value.trim() || value.length > 200) return null;
    result[key] = value;
  }
  return ALIMTALK_TEMPLATES[template].variables.every(key => Object.hasOwn(result, key)) ? result : null;
}

async function dispatch(job: unknown, config: KakaoAlimtalkConfig, enabled: readonly OrderUpdateTemplate[], sender: NhnAlimtalkSender, service: Service) {
  const claim = parseAlimtalkClaim(job);
  if (!claim.ok || !object(job)) throw new Error('kakao_update_claim_invalid');
  const template = enabled.find(name => name === job.template);
  const code = template && config.templateCodes[template];
  const values = template && parameters(job, template);
  if (!code || !values) {
    const recorded = await completeAlimtalkDelivery(service, claim, { status: 'failed', error: 'invalid_update_context' });
    return { status: 'failed' as const, recorded };
  }
  let recorded = true;
  const result = await sendClaimedAlimtalk({
    claim, sender, templateCode: code, parameters: values,
    complete: (value, outcome) => completeAlimtalkDelivery(service, value, outcome),
    onRecordFailure: () => { recorded = false; },
  });
  return { status: result.status, recorded };
}

export async function processKakaoOrderUpdates() {
  const config = kakaoAlimtalkConfig();
  const enabled = config ? await approvedOrderUpdates(config) : [];
  const result = { disabled: !enabled.length, claimed: 0, accepted: 0, failed: 0, unknown: 0, unrecorded: 0, skipped: 0 };
  if (!getServiceRoleConfig().isConfigured) {
    if (enabled.length) throw new Error('kakao_update_service_unavailable');
    return result;
  }
  const service = createServiceClient();
  // 빈 목록도 전달해야 발송을 끈 기간에 발생한 거래가 재활성화 때 소급되지 않는다.
  const { data, error } = await service.rpc('service_claim_kakao_order_updates', { p_templates: enabled, p_limit: BATCH });
  if (error || !object(data) || !Array.isArray(data.jobs) || data.jobs.length > BATCH
    || !Number.isSafeInteger(data.skipped) || !Number.isSafeInteger(data.expired)) throw new Error('kakao_update_claim_failed');
  result.skipped = Number(data.skipped);
  result.unknown = Number(data.expired);
  result.claimed = data.jobs.length;
  if (!data.jobs.length) return result;
  if (!config || !enabled.length) throw new Error('kakao_update_unexpected_claim');
  const sender = createNhnAlimtalkSender(config);
  for (let offset = 0; offset < data.jobs.length; offset += PARALLEL_SENDS) {
    const outcomes = await Promise.allSettled(data.jobs.slice(offset, offset + PARALLEL_SENDS)
      .map(job => dispatch(job, config, enabled, sender, service)));
    for (const outcome of outcomes) {
      if (outcome.status === 'rejected') { result.unrecorded++; continue; }
      const { status, recorded } = outcome.value;
      if (!recorded) result.unrecorded++;
      if (status === 'sent') result.accepted++;
      else result[status]++;
    }
  }
  return result;
}
