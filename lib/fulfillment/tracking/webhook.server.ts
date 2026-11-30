import 'server-only';
import { timingSafeEqual } from 'node:crypto';
import { iconsCarrierFromDeliveryTracker } from './delivery-tracker.server';
import type { TrackingAdapterChoice } from './adapter.server';
import { refreshDeliveryTracking, type DeliveryTrackingRepository } from './run';

/**
 * Delivery Tracker 변경 알림(웹훅) 처리. 본문은 `{ carrierId, trackingNumber }`뿐이고 서명이 없다(문서: 위조 가능 전제로 설계).
 * 그래서 (1) 주소 경로의 비밀값이 맞아야 하고, (2) DB가 지금 조회할 운송장(배송 중 택배의 대표·추가 운송장, 최근 30일 발송, 1분 안에 조회하지
 * 않음)이라고 답할 때만, (3) 추적 서비스에 다시 조회해 기록하고 배송완료를 판정한다 — 알림 본문으로는 아무것도 바꾸지 않는다.
 * 응답은 1초 안에 202로 주고 조회는 응답 뒤에 한다(문서 권장). 모르는 운송장·형식이 틀린 본문도 202다 — 2xx가 아니면 만료 때까지 재전송된다.
 */
export interface DeliveryTrackingWebhookDeps {
  due(carrier: string, trackingNumber: string): Promise<{ enabled: boolean; provider?: string; due: boolean }>;
  repository: () => Pick<DeliveryTrackingRepository, 'record' | 'complete'>;
  adapterFor: (provider: string) => TrackingAdapterChoice;
}
export type DeliveryTrackingWebhookResult = { status: 202 | 400 | 404; work?: () => Promise<void> };

const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

export function deliveryTrackingWebhookSecretMatches(given: string, configured: string | undefined): boolean {
  const expected = Buffer.from(configured?.trim() ?? ''), actual = Buffer.from(given);
  return expected.length >= 24 && actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function handleDeliveryTrackingWebhook(input: { secret: string; body: string; configuredSecret: string | undefined },
  deps: DeliveryTrackingWebhookDeps): DeliveryTrackingWebhookResult {
  if (!deliveryTrackingWebhookSecretMatches(input.secret, input.configuredSecret)) return { status: 404 };
  let parsed: unknown;
  try { parsed = JSON.parse(input.body); } catch { return { status: 400 }; }
  if (!record(parsed) || typeof parsed.carrierId !== 'string' || typeof parsed.trackingNumber !== 'string') return { status: 400 };
  const carrier = iconsCarrierFromDeliveryTracker(parsed.carrierId);
  const trackingNumber = parsed.trackingNumber.replace(/[\s-]/g, '').toUpperCase();
  if (!carrier || !/^[A-Z0-9]{8,30}$/.test(trackingNumber)) return { status: 202 };
  return {
    status: 202,
    async work() {
      const state = await deps.due(carrier, trackingNumber);
      if (!state.enabled || !state.due || !state.provider) return;
      const choice = deps.adapterFor(state.provider);
      if (!choice.configured) return;
      await refreshDeliveryTracking({ repository: deps.repository(), adapter: choice.adapter, provider: state.provider, targets: [{ carrier, trackingNumber }] });
    },
  };
}
