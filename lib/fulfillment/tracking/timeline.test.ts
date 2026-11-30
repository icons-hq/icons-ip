import { describe, expect, it } from 'vitest';
import { parseShipmentTrackingTimeline, shipmentTrackingStep, trackingArrivingToday, trackingProgress, type TrackingTimelineEvent } from './timeline';

const event = (status: TrackingTimelineEvent['status'], occurredAt: string, extra: Partial<TrackingTimelineEvent> = {}): TrackingTimelineEvent =>
  ({ status, occurredAt, description: null, location: null, ...extra });

describe('택배 추적 진행 읽기', () => {
  it('운송장마다 이벤트를 최근 것부터 놓고 틀린 이벤트는 그 이벤트만 뺀다', () => {
    const parsed = parseShipmentTrackingTimeline({
      checkedAt: '2026-11-28T07:00:00Z',
      trackings: [{ carrier: 'epost', trackingNumber: '6082252289155', events: [
        { status: 'accepted', occurredAt: '2026-11-26T07:30:00Z', description: '운송장출력', location: '서울광진우체국' },
        { status: 'delivered', occurredAt: '2026-11-28T06:44:00Z', description: '배달완료(배달)', location: '부천우체국' },
        { status: 'teleported', occurredAt: '2026-11-27T00:00:00Z' },
        { status: 'in_transit', occurredAt: 'not-a-time' },
      ] }],
    });
    expect(parsed?.checkedAt).toBe('2026-11-28T07:00:00Z');
    expect(parsed?.trackings[0].events.map(row => row.status)).toEqual(['delivered', 'accepted']);
    expect(parsed?.trackings[0].events[0]).toMatchObject({ description: '배달완료(배달)', location: '부천우체국' });
  });

  it('꺼진 스위치(null)·모양이 틀린 값·운송장이 없는 값은 진행 칸을 그리지 않는다', () => {
    expect(parseShipmentTrackingTimeline(null)).toBeNull();
    expect(parseShipmentTrackingTimeline({ checkedAt: null, trackings: [] })).toBeNull();
    expect(parseShipmentTrackingTimeline({ checkedAt: 'yesterday', trackings: [] })).toBeNull();
    expect(parseShipmentTrackingTimeline('oops')).toBeNull();
  });

  it('단계는 지금까지 받은 가장 앞선 단계이고 늦게 온 앞 단계가 되돌리지 않는다', () => {
    expect(trackingProgress([]).step).toBe(-1);
    expect(trackingProgress([event('accepted', '2026-11-27T02:00:00Z'), event('in_transit', '2026-11-27T01:00:00Z')]).step).toBe(1);
    expect(trackingProgress([event('out_for_delivery', '2026-11-28T00:00:00Z')]).step).toBe(2);
    expect(trackingProgress([event('returned', '2026-11-29T00:00:00Z'), event('delivered', '2026-11-28T00:00:00Z')]))
      .toEqual({ step: 3, issue: 'returned' });
    expect(trackingProgress([event('exception', '2026-11-28T00:00:00Z'), event('in_transit', '2026-11-27T00:00:00Z')]))
      .toEqual({ step: 1, issue: 'exception' });
  });

  it('여러 상자는 모두 배송 완료여야 배송 건이 배송 완료 단계다', () => {
    const timeline = {
      checkedAt: null,
      trackings: [
        { carrier: 'hanjin', trackingNumber: 'A0000001', events: [event('delivered', '2026-11-28T00:00:00Z')] },
        { carrier: 'hanjin', trackingNumber: 'A0000002', events: [event('in_transit', '2026-11-27T00:00:00Z')] },
      ],
    };
    expect(shipmentTrackingStep(timeline)).toBe(1);
  });

  it('오늘 도착 예정은 남은 상자가 모두 18시간 안에 배송 출발한 때만이다', () => {
    const now = Date.parse('2026-11-28T06:00:00Z');
    const parcel = (trackingNumber: string, events: TrackingTimelineEvent[]) => ({ carrier: 'hanjin', trackingNumber, events });
    expect(trackingArrivingToday({ checkedAt: null, trackings: [parcel('A0000001', [event('out_for_delivery', '2026-11-27T23:00:00Z')])] }, now)).toBe(true);
    expect(trackingArrivingToday({ checkedAt: null, trackings: [parcel('A0000001', [event('out_for_delivery', '2026-11-26T23:00:00Z')])] }, now)).toBe(false);
    expect(trackingArrivingToday({ checkedAt: null, trackings: [
      parcel('A0000001', [event('delivered', '2026-11-27T05:00:00Z')]), parcel('A0000002', [event('out_for_delivery', '2026-11-28T00:00:00Z')])] }, now)).toBe(true);
    expect(trackingArrivingToday({ checkedAt: null, trackings: [parcel('A0000001', [event('in_transit', '2026-11-28T00:00:00Z')])] }, now)).toBe(false);
  });

  it('반송 뒤의 배달완료는 단계로 세지 않고, 배송 출발 뒤 배달 실패는 오늘 도착이 아니다', () => {
    expect(trackingProgress([
      event('delivered', '2026-11-30T03:00:00Z'), event('returned', '2026-11-29T03:00:00Z'), event('in_transit', '2026-11-28T03:00:00Z'),
    ])).toEqual({ step: 1, issue: 'returned' });
    const now = Date.parse('2026-11-28T09:00:00Z');
    expect(trackingArrivingToday({ checkedAt: null, trackings: [{ carrier: 'hanjin', trackingNumber: 'A0000001', events: [
      event('exception', '2026-11-28T05:00:00Z'), event('out_for_delivery', '2026-11-28T00:00:00Z')] }] }, now)).toBe(false);
  });
});
