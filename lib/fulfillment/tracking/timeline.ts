import { isTrackingEventStatus, type TrackingEventStatus } from './types';

/**
 * 배송 건의 택배 추적 진행(`order_shipments` 계산 칸 `shipment_tracking_timeline`). 주문 본인과 운영자에게 같은 모양으로 온다.
 * DB 스위치가 꺼져 있거나 택배 배송 중·완료가 아니면 null이다 — 화면은 진행 칸을 그리지 않고 지금처럼 [배송조회] 링크만 둔다.
 * 운송장마다 그 배송 건에 쓰이기 시작한 시각(자동 배송완료 판정과 같은 하한) 이후 이벤트만, 최근 것부터 온다.
 */
export interface TrackingTimelineEvent {
  status: TrackingEventStatus;
  occurredAt: string;
  /** 택배사가 적은 처리 내용(예: '배달준비', '배달완료(배달)'). 없으면 null이다. */
  description: string | null;
  /** 처리한 곳(예: '부천우체국'). 없으면 null이다. */
  location: string | null;
}
export interface TrackingTimelineParcel {
  carrier: string;
  trackingNumber: string;
  events: TrackingTimelineEvent[];
}
export interface ShipmentTrackingTimeline {
  /** 이 배송 건의 운송장을 마지막으로 조회한 시각. 아직 조회 전이면 null이다. */
  checkedAt: string | null;
  /** 대표 운송장이 먼저, 추가 운송장은 등록 순서대로다. */
  trackings: TrackingTimelineParcel[];
}

const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const instant = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value));
const optionalText = (value: unknown): string | null | undefined => value === null || value === undefined ? null : typeof value === 'string' ? value.trim() || null : undefined;

function parseEvent(value: unknown): TrackingTimelineEvent | null {
  if (!record(value) || !isTrackingEventStatus(value.status) || !instant(value.occurredAt)) return null;
  const description = optionalText(value.description), location = optionalText(value.location);
  if (description === undefined || location === undefined) return null;
  return { status: value.status, occurredAt: value.occurredAt, description, location };
}

/** 모양이 틀린 값은 null(진행 칸을 그리지 않음)로 읽는다 — 배송 정보 전체를 실패시키지 않는다. 틀린 이벤트 하나는 그 이벤트만 뺀다. */
export function parseShipmentTrackingTimeline(value: unknown): ShipmentTrackingTimeline | null {
  if (!record(value) || !Array.isArray(value.trackings) || (value.checkedAt !== null && value.checkedAt !== undefined && !instant(value.checkedAt))) return null;
  const trackings = value.trackings.flatMap((entry): TrackingTimelineParcel[] => {
    if (!record(entry) || typeof entry.carrier !== 'string' || typeof entry.trackingNumber !== 'string' || !Array.isArray(entry.events)) return [];
    const events = entry.events.map(parseEvent).filter((event): event is TrackingTimelineEvent => event !== null)
      .sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt));
    return [{ carrier: entry.carrier, trackingNumber: entry.trackingNumber, events }];
  });
  return trackings.length ? { checkedAt: typeof value.checkedAt === 'string' ? value.checkedAt : null, trackings } : null;
}

/** 고객 화면의 진행 단계. 택배사 이벤트를 이 네 단계로 묶어 보인다. */
export const TRACKING_STEPS = ['accepted', 'in_transit', 'out_for_delivery', 'delivered'] as const;
export type TrackingStep = (typeof TRACKING_STEPS)[number];
export const TRACKING_STEP_LABELS: Record<TrackingStep, string> = {
  accepted: '상품 인수', in_transit: '이동 중', out_for_delivery: '배송 출발', delivered: '배송 완료',
};

/** 이벤트 한 줄의 이름. 택배사가 적은 처리 내용이 있으면 그것을 쓰고, 없으면 이 이름을 쓴다. */
export const TRACKING_EVENT_CUSTOMER_LABELS: Record<TrackingEventStatus, string> = {
  accepted: '상품 인수', in_transit: '이동 중', out_for_delivery: '배송 출발', delivered: '배송 완료',
  exception: '배송 확인 필요', returned: '반송', unknown: '처리 중',
};

/**
 * 한 운송장의 지금 단계(0~3)와 확인할 일. 진행 단계는 지금까지 받은 이벤트 가운데 가장 앞선 단계다(이동 중 다음에 늦게 온 '상품 인수'가
 * 단계를 되돌리지 않게). 반송 기록이 한 번이라도 있으면 반송 전 기록으로만 단계를 정하고 `issue`를 'returned'로 둔다 — 반송된 상자는 보낸
 * 곳에 '배달완료'로 끝나므로 고객 화면에 '배송 완료'로 보이면 안 된다(DB 자동 배송완료도 같은 기준). 최근 기록이 배송 이상이면 'exception'이다.
 */
export function trackingProgress(events: readonly TrackingTimelineEvent[]): { step: number; issue: 'exception' | 'returned' | null } {
  const returnedAt = Math.min(...events.filter(event => event.status === 'returned').map(event => Date.parse(event.occurredAt)));
  let step = -1;
  for (const event of events) {
    if (Date.parse(event.occurredAt) >= returnedAt) continue;
    const index = (TRACKING_STEPS as readonly string[]).indexOf(event.status);
    if (index > step) step = index;
  }
  if (Number.isFinite(returnedAt)) return { step, issue: 'returned' };
  return { step, issue: events[0]?.status === 'exception' ? 'exception' : null };
}

/** 배송 건 전체(여러 상자)의 가장 늦은 단계 — 모든 상자가 배송 완료여야 '배송 완료'다. 운송장이 하나도 기록이 없으면 -1이다. */
export function shipmentTrackingStep(timeline: ShipmentTrackingTimeline): number {
  return Math.min(...timeline.trackings.map(parcel => trackingProgress(parcel.events).step));
}

/**
 * 머리말 "오늘 도착 예정이에요"를 말해도 되는지. 아직 도착하지 않은 상자가 모두 최근 18시간 안의 '배송 출발'을 마지막 기록으로 가져야 하고
 * 반송·배송 이상이 없어야 한다 — 며칠 전 배송 출발에서 멈춘 상자나 배송 출발 뒤 배달 실패한 상자를 오늘 도착으로 말하지 않는다.
 * 배송 앱 알림과 같은 18시간이다.
 */
export function trackingArrivingToday(timeline: ShipmentTrackingTimeline, now: number): boolean {
  if (shipmentTrackingStep(timeline) !== 2) return false;
  return timeline.trackings.every(parcel => {
    const { step, issue } = trackingProgress(parcel.events);
    if (issue) return false;
    if (step === 3) return true;
    /* 가장 최근 기록이 배송 출발이어야 한다(배송 출발 뒤 배달 실패·보관이 오면 오늘 도착이 아니다). */
    const latest = parcel.events[0];
    return latest?.status === 'out_for_delivery' && now - Date.parse(latest.occurredAt) <= 18 * 60 * 60 * 1000;
  });
}
