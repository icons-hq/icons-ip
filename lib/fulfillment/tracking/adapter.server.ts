import 'server-only';
import { readFile } from 'node:fs/promises';
import { deliveryTrackerCarrierId, deliveryTrackerLookup, deliveryTrackerWatch, type DeliveryTrackerCredentials } from './delivery-tracker.server';
import { epostOpenApiLookup } from './epost-openapi.server';
import { normalizeTrackingEvents, type TrackingAdapter, type TrackingLookup } from './types';

/**
 * 추적 서비스 어댑터 선택. 켜는 조건은 두 겹이다: DB 스위치(`private.delivery_tracking_settings`, 서비스 이름 포함)가 켜져 있고,
 * 이 서버의 `DELIVERY_TRACKING_PROVIDER`가 그 이름과 같아야 한다. env만으로는 아무것도 하지 않는다(DB가 대상을 고르지 않는다).
 *
 * 운영 어댑터는 `router`(택배사별로 우체국 공식 OpenAPI·Delivery Tracker를 고른다)이고, 키는 서버 전용 env
 * `EPOST_OPENAPI_SERVICE_KEY`·`DELIVERY_TRACKER_CLIENT_ID`·`DELIVERY_TRACKER_CLIENT_SECRET`(공개 접두어 금지)로 받는다. 응답에서 수령인
 * 이름·전화 같은 개인정보는 `raw`·설명에 남기지 않는다. 격리 시험에는 가짜 어댑터(`fake`)를 쓴다. 켜는 순서는 docs/runbooks/delivery-tracking.md.
 */
export type TrackingAdapterUnavailable = 'provider_missing' | 'provider_mismatch' | 'provider_unsupported' | 'fake_in_production' | 'fake_file_missing'
  | 'credentials_missing';
export type TrackingAdapterChoice = { configured: true; adapter: TrackingAdapter } | { configured: false; reason: TrackingAdapterUnavailable };

type Environment = Record<string, string | undefined>;

/**
 * 격리 시험용 가짜 어댑터. `DELIVERY_TRACKING_FAKE_EVENTS_FILE`(JSON)에서 운송장별 이벤트를 조회할 때마다 다시 읽는다 —
 * 시험자는 파일을 고친 뒤 다음 cron을 기다리면 된다. 열쇠는 `택배사코드:운송장번호`다.
 * `{ "hanjin:123456789012": [{ "eventKey": "d1", "status": "delivered", "occurredAt": "2026-11-12T15:00:00+09:00" }] }`
 * 열쇠가 없으면 not_found, 파일을 읽지 못하면 error다.
 */
export function fakeTrackingAdapter(file: string): TrackingAdapter {
  return {
    provider: 'fake',
    async lookup(target, signal): Promise<TrackingLookup> {
      let parsed: unknown;
      try { parsed = JSON.parse(await readFile(file, { encoding: 'utf8', signal })); }
      catch { return { outcome: 'error', errorCode: 'fake_events_unreadable' }; }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { outcome: 'error', errorCode: 'fake_events_invalid' };
      const events = (parsed as Record<string, unknown>)[`${target.carrier}:${target.trackingNumber}`];
      if (events === undefined) return { outcome: 'not_found' };
      return { outcome: 'ok', events: normalizeTrackingEvents(Array.isArray(events)
        ? events.map(event => event && typeof event === 'object' && !Array.isArray(event) && !('raw' in event) ? { ...event, raw: { fake: true } } : event)
        : []) };
    },
  };
}

/** 변경 알림 주소. 비밀값을 경로에 싣는다(Delivery Tracker 알림에는 서명이 없다 — 문서 권고대로 받은 뒤 다시 조회해 확인한다). */
export function deliveryTrackingWebhookUrl(env: Environment = process.env): string | null {
  const secret = env.DELIVERY_TRACKING_WEBHOOK_SECRET?.trim(), site = env.SITE_URL?.trim().replace(/\/+$/, '');
  if (!secret || secret.length < 24 || !site || !/^https:\/\//.test(site)) return null;
  return `${site}/api/webhooks/delivery-tracking/${encodeURIComponent(secret)}`;
}

/**
 * 택배사별로 고르는 기본 어댑터(`router`). 우체국은 공공데이터 공식 API 키가 있으면 그것으로(무료·새 수탁자 없음), 없으면 Delivery Tracker로
 * 조회한다. 한진 등 나머지는 Delivery Tracker로 조회하고, 키가 없거나 그 서비스가 모르는 택배사는 `carrier_unsupported`로 돌려준다(회차는
 * 조회 실패로 세지 않고 조회 기록만 남겨 다른 운송장이 차례를 잃지 않게 한다). 변경 알림은 Delivery Tracker로 조회하는 운송장만 등록한다.
 */
export function routerTrackingAdapter(options: { epostServiceKey?: string | null; deliveryTracker?: DeliveryTrackerCredentials | null; webhookUrl?: string | null;
  fetcher?: typeof fetch }): TrackingAdapter {
  const { epostServiceKey, deliveryTracker, webhookUrl, fetcher = fetch } = options;
  const viaDeliveryTracker = (carrier: string) => Boolean(deliveryTracker && deliveryTrackerCarrierId(carrier) && !(carrier === 'epost' && epostServiceKey));
  return {
    provider: 'router',
    async lookup(target, signal): Promise<TrackingLookup> {
      if (target.carrier === 'epost' && epostServiceKey) return epostOpenApiLookup(epostServiceKey, target, signal, fetcher);
      if (deliveryTracker && viaDeliveryTracker(target.carrier)) return deliveryTrackerLookup(deliveryTracker, target, signal, fetcher);
      return { outcome: 'error', errorCode: 'carrier_unsupported' };
    },
    ...(deliveryTracker && webhookUrl ? {
      async watch(target: { carrier: string; trackingNumber: string }, signal: AbortSignal) {
        return viaDeliveryTracker(target.carrier) ? deliveryTrackerWatch(deliveryTracker, target, webhookUrl, signal, fetcher) : false;
      },
    } : {}),
  };
}

const PROVIDERS: Record<string, (env: Environment) => TrackingAdapterChoice> = {
  router(env) {
    const epostServiceKey = env.EPOST_OPENAPI_SERVICE_KEY?.trim() || null;
    const clientId = env.DELIVERY_TRACKER_CLIENT_ID?.trim(), clientSecret = env.DELIVERY_TRACKER_CLIENT_SECRET?.trim();
    const deliveryTracker = clientId && clientSecret ? { clientId, clientSecret } : null;
    if (!epostServiceKey && !deliveryTracker) return { configured: false, reason: 'credentials_missing' };
    return { configured: true, adapter: routerTrackingAdapter({ epostServiceKey, deliveryTracker, webhookUrl: deliveryTrackingWebhookUrl(env) }) };
  },
  fake(env) {
    // 운영 배포에서는 DB·env가 모두 fake여도 만들지 않는다(가짜 배달완료로 철회 기간이 시작되지 않게).
    if (env.VERCEL_ENV === 'production') return { configured: false, reason: 'fake_in_production' };
    const file = env.DELIVERY_TRACKING_FAKE_EVENTS_FILE?.trim();
    return file ? { configured: true, adapter: fakeTrackingAdapter(file) } : { configured: false, reason: 'fake_file_missing' };
  },
};

/** DB 스위치가 고른 서비스(`provider`)와 이 서버 env가 같을 때만 어댑터를 만든다. */
export function trackingAdapterFromEnvironment(provider: string, env: Environment = process.env): TrackingAdapterChoice {
  const configured = env.DELIVERY_TRACKING_PROVIDER?.trim();
  if (!configured) return { configured: false, reason: 'provider_missing' };
  if (configured !== provider) return { configured: false, reason: 'provider_mismatch' };
  const factory = Object.hasOwn(PROVIDERS, provider) ? PROVIDERS[provider] : undefined;
  return factory ? factory(env) : { configured: false, reason: 'provider_unsupported' };
}
