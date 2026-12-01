import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/* AouadShowcaseCard.test.tsx와 달리 AOUAD 상수를 가짜로 바꾸지 않는다. 오픈 때 나가는 실제 기본값(공개 닫힘)에서
   온라인 팝업 디렉토리(/ip)가 일반 방문자에게는 시연 카드를 숨기고 스태프에게는 계속 보이는지 본다(2026-12-01 오픈 점검, T1-F15). */
const mocks = vi.hoisted(() => ({ isStaff: false }));
vi.mock('@/components/shell/StaffPreviewAvailability', () => ({ useStaffPreviewVisible: () => mocks.isStaff }));
import { IpDirectory } from '@/components/screens/IpDirectory';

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
