import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ canView: vi.fn(), experience: vi.fn(() => <div>AOUAD</div>) }));
vi.mock('@/lib/aouad-popup.server', () => ({ canViewAouadPopup: mocks.canView }));
vi.mock('@/components/online-popup/aouad/AouadExperience', () => ({ AouadExperience: mocks.experience }));
vi.mock('next/navigation', () => ({ notFound: () => { throw new Error('NEXT_NOT_FOUND'); } }));
import Page, { dynamic, generateMetadata } from './page';

beforeEach(() => { mocks.canView.mockReset().mockResolvedValue(false); mocks.experience.mockClear(); });

describe('/ip/aouad 서버 페이지', () => {
  it('권한이 없는 직접 URL 진입은 경험을 렌더하지 않는다', async () => {
    await expect(Page()).rejects.toThrow('NEXT_NOT_FOUND');
    expect(mocks.experience).not.toHaveBeenCalled();
  });

  it('서버 허가 후에만 독립 경험을 렌더한다', async () => {
    mocks.canView.mockResolvedValue(true);
    expect(renderToStaticMarkup(await Page())).toContain('AOUAD');
  });

  it('검색 노출과 공유 캐시를 사용하지 않는다', async () => {
    expect((await generateMetadata()).robots).toEqual({ index: false, follow: false });
    mocks.canView.mockResolvedValue(true);
    expect((await generateMetadata()).robots).toEqual({ index: false, follow: false });
    expect(dynamic).toBe('force-dynamic');
  });

  /* 권한 없는 요청이 받는 404 의 탭 제목·설명에 캠페인 이름이 실리지 않는다 — 레이아웃 기본 제목으로 떨어진다. */
  it('권한이 없으면 제목·설명에 캠페인 이름을 싣지 않는다', async () => {
    const hidden = await generateMetadata();
    expect(hidden.title).toBeUndefined();
    expect(hidden.description).toBeUndefined();
    expect(JSON.stringify(hidden)).not.toContain('지금 우리 학교는');

    mocks.canView.mockResolvedValue(true);
    expect((await generateMetadata()).title).toBe('지금 우리 학교는 — 온라인 팝업 프레젠테이션 | 엑스스퀘어');
  });
});
