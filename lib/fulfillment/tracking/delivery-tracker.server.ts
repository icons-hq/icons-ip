import 'server-only';
import { createHash } from 'node:crypto';
import { sanitizeTrackingText } from './sanitize';
import type { TrackingEvent, TrackingEventStatus, TrackingLookup, TrackingTarget } from './types';

/**
 * Delivery Tracker Cloud(tracker.delivery) V2 GraphQL. 한진·우체국·CJ대한통운·롯데·로젠을 한 API로 조회하고, 운송장마다 변경 알림(웹훅)을
 * 등록할 수 있다. 문서: https://tracker.delivery/docs/tracking-api · /docs/tracking-webhook-api (2026-11-30 확인).
 *
 * - 인증: `Authorization: TRACKQL-API-KEY <client id>:<client secret>`(서버 전용 env). 오류는 HTTP 200 본문의 `errors[].extensions.code`로도 온다.
 * - events는 오래된 순이고 한 번에 최대 20개다 — 최근 20개(`last: 20`)만 읽는다(진행·판정에는 최근 기록이면 충분하다).
 * - 변경 알림은 본문에 운송장 id만 있고 서명이 없다(문서: 위조 가능 전제로 설계). 알림은 "다시 조회하라"는 신호로만 쓴다.
 * - 응답의 보내는 분·받는 분(sender·recipient·contact)은 읽지 않는다 — 쿼리에 그 필드를 넣지 않는다.
 */
export const DELIVERY_TRACKER_ENDPOINT = 'https://apis.tracker.delivery/graphql';

/**
 * ICONS 택배사 코드(`shipping_carriers.code`) ↔ Delivery Tracker carrierId. 한 carrierId에 코드 하나만 둔다(변경 알림을 코드로 되돌린다).
 * 지금 레지스트리에는 hanjin·epost만 있다 — 택배사를 레지스트리에 더할 때 그 코드를 여기에 맞춘다.
 */
export const DELIVERY_TRACKER_CARRIERS: Record<string, string> = {
  hanjin: 'kr.hanjin', epost: 'kr.epost', cjlogistics: 'kr.cjlogistics', lotte: 'kr.lotte', logen: 'kr.logen',
};
export function deliveryTrackerCarrierId(carrier: string): string | null {
  return Object.hasOwn(DELIVERY_TRACKER_CARRIERS, carrier) ? DELIVERY_TRACKER_CARRIERS[carrier] : null;
}
export function iconsCarrierFromDeliveryTracker(carrierId: string): string | null {
  return Object.entries(DELIVERY_TRACKER_CARRIERS).find(([, id]) => id === carrierId)?.[0] ?? null;
}

const TRACK_QUERY = `query Track($carrierId: ID!, $trackingNumber: String!) {
  track(carrierId: $carrierId, trackingNumber: $trackingNumber) {
    events(last: 20) { edges { node { time status { code name } description location { name } } } }
  }
}`;
const REGISTER_WEBHOOK = `mutation RegisterTrackWebhook($input: RegisterTrackWebhookInput!) { registerTrackWebhook(input: $input) }`;

const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): string | null => typeof value === 'string' && value.trim() ? value.trim() : null;

/**
 * Delivery Tracker 상태 코드 → ICONS 정규 상태. 운송장 출력(INFORMATION_RECEIVED)은 아직 택배사가 물건을 받지 않은 것이라 '상품 인수'로
 * 올리지 않는다. 문 앞 수령 대기(AVAILABLE_FOR_PICKUP)·배달 실패(ATTEMPT_FAIL)는 고객이 받지 못한 상태라 '배송 이상'으로 둔다.
 * 반송은 따로 코드가 없어 택배사 설명에 '반송'이 있으면 반송으로 본다(배달완료는 그대로). 모르는 코드(문서상 늘어날 수 있다)는 확인 중이다.
 */
export function deliveryTrackerStatus(code: unknown, description: string | null): TrackingEventStatus {
  if (code !== 'DELIVERED' && description && /반송/.test(description)) return 'returned';
  switch (code) {
    case 'AT_PICKUP': return 'accepted';
    case 'IN_TRANSIT': return 'in_transit';
    case 'OUT_FOR_DELIVERY': return 'out_for_delivery';
    case 'DELIVERED': return 'delivered';
    case 'ATTEMPT_FAIL': case 'AVAILABLE_FOR_PICKUP': case 'EXCEPTION': return 'exception';
    default: return 'unknown';
  }
}

/** GraphQL 응답 → 정규 이벤트. 시각이 없는 이벤트는 근거로 쓸 수 없어 뺀다. 이벤트 id가 없으므로 시각·코드·지점·설명으로 열쇠를 만든다. */
export function deliveryTrackerEvents(data: unknown): TrackingEvent[] {
  const edges = record(data) && record(data.track) && record(data.track.events) && Array.isArray(data.track.events.edges) ? data.track.events.edges : [];
  return edges.flatMap((edge): TrackingEvent[] => {
    const node = record(edge) ? edge.node : null;
    if (!record(node) || typeof node.time !== 'string' || !record(node.status)) return [];
    const description = sanitizeTrackingText(text(node.description)), location = sanitizeTrackingText(record(node.location) ? text(node.location.name) : null);
    const code = typeof node.status.code === 'string' ? node.status.code : 'UNKNOWN';
    const eventKey = createHash('sha256').update(JSON.stringify([node.time, code, location, description])).digest('hex').slice(0, 40);
    return [{
      eventKey, status: deliveryTrackerStatus(code, description), occurredAt: node.time,
      ...(description ? { description } : {}), ...(location ? { location } : {}),
      raw: { source: 'delivery_tracker', code, ...(text(node.status.name) ? { name: text(node.status.name) } : {}) },
    }];
  });
}

/** GraphQL 오류 코드 → 조회 결과. NOT_FOUND는 아직 택배사 기록이 없는 번호이고, 나머지는 조회 오류다. */
function errorLookup(errors: unknown): TrackingLookup | null {
  if (!Array.isArray(errors) || !errors.length) return null;
  const codes = errors.map(error => record(error) && record(error.extensions) && typeof error.extensions.code === 'string' ? error.extensions.code : 'INTERNAL');
  if (codes.includes('NOT_FOUND')) return { outcome: 'not_found' };
  const code = codes[0].toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 40);
  return { outcome: 'error', errorCode: `delivery_tracker_${code || 'error'}` };
}

export interface DeliveryTrackerCredentials { clientId: string; clientSecret: string }

async function call(credentials: DeliveryTrackerCredentials, query: string, variables: Record<string, unknown>, signal: AbortSignal, fetcher: typeof fetch) {
  const response = await fetcher(DELIVERY_TRACKER_ENDPOINT, {
    method: 'POST', signal, cache: 'no-store',
    headers: { 'Content-Type': 'application/json', Authorization: `TRACKQL-API-KEY ${credentials.clientId}:${credentials.clientSecret}` },
    body: JSON.stringify({ query, variables }),
  });
  const body: unknown = await response.json().catch(() => null);
  return { status: response.status, body: record(body) ? body : null };
}

export async function deliveryTrackerLookup(credentials: DeliveryTrackerCredentials, target: TrackingTarget, signal: AbortSignal,
  fetcher: typeof fetch = fetch): Promise<TrackingLookup> {
  const carrierId = deliveryTrackerCarrierId(target.carrier);
  if (!carrierId) return { outcome: 'error', errorCode: 'carrier_unsupported' };
  const { status, body } = await call(credentials, TRACK_QUERY, { carrierId, trackingNumber: target.trackingNumber }, signal, fetcher);
  const failed = errorLookup(body?.errors);
  if (failed) return failed;
  if (status === 429) return { outcome: 'error', errorCode: 'delivery_tracker_rate_limited' };
  if (status < 200 || status >= 300 || !body) return { outcome: 'error', errorCode: `delivery_tracker_http_${status}` };
  if (!record(body.data) || body.data.track === null) return { outcome: 'not_found' };
  return { outcome: 'ok', events: deliveryTrackerEvents(body.data) };
}

/**
 * 운송장 변경 알림을 등록(또는 연장)한다. 만료 시각을 넘기면 Delivery Tracker가 지우므로 조회할 때마다 48시간 뒤로 다시 미룬다(문서 권장 —
 * now+48h를 주기적으로 갱신). 등록 실패는 조회·판정을 막지 않는다(주기 조회가 그대로 돈다).
 */
export async function deliveryTrackerWatch(credentials: DeliveryTrackerCredentials, target: TrackingTarget, callbackUrl: string,
  signal: AbortSignal, fetcher: typeof fetch = fetch, now: number = Date.now()): Promise<boolean> {
  const carrierId = deliveryTrackerCarrierId(target.carrier);
  if (!carrierId) return false;
  const { status, body } = await call(credentials, REGISTER_WEBHOOK, { input: {
    carrierId, trackingNumber: target.trackingNumber, callbackUrl, expirationTime: new Date(now + 48 * 60 * 60 * 1000).toISOString(),
  } }, signal, fetcher);
  return status >= 200 && status < 300 && !body?.errors && record(body?.data) && body.data.registerTrackWebhook === true;
}
