import { after } from 'next/server';
import { trackingAdapterFromEnvironment } from '@/lib/fulfillment/tracking/adapter.server';
import { deliveryTrackingRepository } from '@/lib/fulfillment/tracking/repository.server';
import { handleDeliveryTrackingWebhook } from '@/lib/fulfillment/tracking/webhook.server';
import { RawBodyTooLargeError, readBoundedRawBody } from '@/lib/http/bounded-raw-body.server';
import { createServiceClient } from '@/lib/supabase/service';

/*
 * Delivery Tracker 운송장 변경 알림. 주소는 `${SITE_URL}/api/webhooks/delivery-tracking/<DELIVERY_TRACKING_WEBHOOK_SECRET>`이고, 추적 cron이
 * 배송 중인 운송장을 조회할 때마다 이 주소로 알림을 등록·연장한다(lib/fulfillment/tracking/run.ts). 판단은
 * lib/fulfillment/tracking/webhook.server.ts가 하고, 다시 조회·기록·판정은 응답(202)을 보낸 뒤(after) 한다.
 */
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 30;

/* 알림 본문은 택배사 id와 운송장번호뿐이다. */
const BODY_LIMIT_BYTES = 4 * 1024;
const NO_STORE = { 'Cache-Control': 'private, no-store, max-age=0' };
const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

export async function POST(request: Request, context: { params: Promise<{ secret: string }> }) {
  const { secret } = await context.params;
  let body: string;
  try {
    body = await readBoundedRawBody(request, BODY_LIMIT_BYTES);
  } catch (error) {
    return new Response(null, { status: error instanceof RawBodyTooLargeError ? 413 : 400, headers: NO_STORE });
  }
  const result = handleDeliveryTrackingWebhook({ secret, body, configuredSecret: process.env.DELIVERY_TRACKING_WEBHOOK_SECRET }, {
    async due(carrier, trackingNumber) {
      const { data, error } = await createServiceClient().rpc('service_delivery_tracking_due', { p_carrier: carrier, p_tracking_number: trackingNumber });
      if (error || !record(data)) return { enabled: false, due: false };
      return { enabled: data.enabled === true, due: data.due === true, ...(typeof data.provider === 'string' ? { provider: data.provider } : {}) };
    },
    repository: deliveryTrackingRepository,
    adapterFor: provider => trackingAdapterFromEnvironment(provider),
  });
  const work = result.work;
  if (work) after(async () => { await work().catch(() => undefined); });
  return new Response(null, { status: result.status, headers: NO_STORE });
}
