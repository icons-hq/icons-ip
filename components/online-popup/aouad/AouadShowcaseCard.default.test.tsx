import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/* AouadShowcaseCard.test.tsx와 달리 AOUAD 상수를 가짜로 바꾸지 않는다. 오픈 때 나가는 실제 기본값(공개 닫힘)에서
   온라인 팝업 디렉토리(/ip)와 GNB 의 POP-UP(/popups)이 일반 방문자에게는 시연 카드를 숨기고 스태프에게는 보이는지 본다
   (2026-12-01 오픈 점검 T1-F15, 2026-12-03 관리자 진입점). */
const mocks = vi.hoisted(() => ({ isStaff: false }));
vi.mock('@/components/shell/StaffPreviewAvailability', () => ({ useStaffPreviewVisible: () => mocks.isStaff }));
import { IpDirectory } from '@/components/screens/IpDirectory';
import { PopupHub } from '@/components/screens/PopupHub';
import type { PopupItem } from '@/lib/popups';

beforeEach(() => { mocks.isStaff = false; });

describe('/ip 디렉토리의 AOUAD 시연 카드(실제 기본값)', () => {
  it('일반 방문자에게는 카드도 /ip/aouad 링크도 보이지 않는다', () => {
    const html = renderToStaticMarkup(<IpDirectory ips={[]} />);
    expect(html).toContain('온라인 팝업');
    expect(html).not.toContain('지금 우리 학교는');
    expect(html).not.toContain('/ip/aouad');
    expect(html).not.toContain('시연 전용 경험');
  });

  it('스태프에게는 카드가 계속 보인다', () => {
    mocks.isStaff = true;
    const html = renderToStaticMarkup(<IpDirectory ips={[]} />);
    expect(html).toContain('지금 우리 학교는');
    expect(html).toContain('href="/ip/aouad"');
    expect(html).toContain('시연 전용 경험입니다.');
  });
});

describe('POP-UP(/popups)의 AOUAD 시연 카드(실제 기본값)', () => {
  const item: PopupItem = {
    id: 'a', key: 'campaign:a', source: 'campaign', title: '진행 중 팝업', href: '/popups/a', imageBg: null,
    phase: 'ongoing', startsAtMs: 0, meta: '오프라인 · 서울 · 2026.12.1 – 12.31',
  };

  it('일반 방문자에게는 진행 중 팝업이 있든 없든 카드도 /ip/aouad 링크도 없다', () => {
    for (const items of [[], [item]]) {
      const html = renderToStaticMarkup(<PopupHub items={items} />);
      expect(html).not.toContain('지금 우리 학교는');
      expect(html).not.toContain('/ip/aouad');
    }
  });

  it('스태프에게는 POP-UP 제목 바로 아래에 카드가 보이고, 진행 중 팝업 목록·빈 상태는 그대로다', () => {
    mocks.isStaff = true;
    const listed = renderToStaticMarkup(<PopupHub items={[item]} />);
    expect(listed).toContain('href="/ip/aouad"');
    expect(listed).toContain('시연 전용 경험입니다.');
    expect(listed.indexOf('<h1 class="wc-promo-page__title">POP-UP</h1>')).toBeLessThan(listed.indexOf('/ip/aouad'));
    expect(listed.indexOf('/ip/aouad')).toBeLessThan(listed.indexOf('class="wc-promo-grid"'));
    expect(listed).toContain('href="/popups/a"');

    const empty = renderToStaticMarkup(<PopupHub items={[]} />);
    expect(empty).toContain('href="/ip/aouad"');
    expect(empty).toContain('진행 중인 POP-UP이 없어요');
    expect(empty.match(/<h1\b/g)).toHaveLength(1);
  });
});
