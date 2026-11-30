import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ShipmentTrackingTimeline } from './ShipmentTrackingTimeline';

const timeline = {
  checkedAt: '2026-11-28T07:00:00Z',
  trackings: [
    { carrier: 'hanjin', trackingNumber: '512345678911', events: [
      { status: 'delivered' as const, occurredAt: '2026-11-29T05:10:00Z', description: '배송완료', location: '부천원미' },
      { status: 'accepted' as const, occurredAt: '2026-11-27T01:00:00Z', description: null, location: '김포터미널' },
    ] },
    { carrier: 'hanjin', trackingNumber: '512345678912', events: [
      { status: 'returned' as const, occurredAt: '2026-11-29T02:00:00Z', description: '반송 출발', location: '대전HUB' },
      { status: 'in_transit' as const, occurredAt: '2026-11-28T00:00:00Z', description: '간선하차', location: '대전HUB' },
    ] },
    { carrier: 'hanjin', trackingNumber: '512345678913', events: [] },
  ],
};

describe('배송 진행', () => {
  const html = renderToStaticMarkup(<ShipmentTrackingTimeline timeline={timeline} carrierLabel={() => '한진택배'} />);

  it('상자마다 단계·최근 기록·전체 기록을 그린다', () => {
    expect(html).toContain('상자 1 · 한진택배 512345678911');
    expect(html).toContain('상자 3 · 한진택배 512345678913');
    expect(html.match(/aria-current="step"/g)).toHaveLength(2);
    expect(html).toContain('배송완료');
    expect(html).toContain('전체 기록 보기 (2)');
    expect(html).toContain('택배사 기록 확인');
  });

  it('반송은 안내를 보이고, 기록이 없는 상자는 아직 기록이 없다고 말한다', () => {
    expect(html).toContain('택배사가 반송으로 기록했어요');
    expect(html).toContain('택배사에 아직 기록이 없어요');
  });

  it('운영자 화면은 같은 내용을 kit 유틸리티 클래스로 그린다', () => {
    const admin = renderToStaticMarkup(<ShipmentTrackingTimeline admin timeline={timeline} carrierLabel={() => '한진택배'} />);
    expect(admin).not.toContain('wc-tracking');
    expect(admin).toContain('상자 2 · 한진택배 512345678912');
  });
});
