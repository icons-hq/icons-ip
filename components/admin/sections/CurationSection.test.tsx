import { renderToStaticMarkup } from 'react-dom/server';
vi.mock('@/app/admin/curation-archive-actions', () => ({ readArchivedHeroBannersAction: vi.fn(), setHeroBannerArchivedAction: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminCurationActionState } from '@/lib/admin/curations';
import type { AdminCurationRecord } from '@/lib/admin/curations.server';
import { CurationSection, getCurationFormKey, SearchTermFields } from './CurationSection';

const mocks = vi.hoisted(() => ({
  action: vi.fn(),
  onSelect: vi.fn(),
  reducer: null as null | ((state: AdminCurationActionState, data: FormData) => Promise<AdminCurationActionState>),
  state: {} as AdminCurationActionState,
}));
vi.mock('react', async () => ({
  ...await vi.importActual<typeof import('react')>('react'),
  useActionState: (reducer: typeof mocks.reducer) => {
    mocks.reducer = reducer;
    return [mocks.state, vi.fn(), false];
  },
}));
vi.mock('@/app/admin/curation-actions', () => ({ upsertAdminCurationAction: mocks.action }));
vi.mock('@/components/ui/Icon', () => ({ Icon: () => null }));
vi.mock('../../../lib/admin/artwork-upload.client', () => ({ uploadAdminArtwork: vi.fn() }));
/* 공개 홈 목록에 없는 상품의 이유는 가벼운 읽기로 받는다 — 정적 렌더에서는 받은 뒤의 값을 바로 준다. */
vi.mock('../useGoodReferenceInfo', () => ({
  useGoodReferenceInfo: (ids: readonly string[]) => {
    const reasons: Record<string, string> = { 'draft-good': 'draft', 'ip-good': 'ip_draft' };
    return { info: new Map(ids.filter(id => id in reasons).map(id => [id, { name: null, code: null, visibility: reasons[id] }])), remember: () => undefined };
  },
}));

const record: AdminCurationRecord = {
  id: '11111111-1111-4111-8111-111111111111', kind: 'hero', ipId: null, title: '여름 신작',
  imagePath: 'public-media/catalog/curation/77777777-7777-4777-8777-777777777777.webp',
  imageUrl: 'https://cdn.example/desktop.webp', mobileImageUrl: 'https://cdn.example/mobile.webp',
  linkPath: '/shop/g13', displayOrder: 2, activeFrom: '2026-07-15T00:00:00.000Z', activeTo: null,
  enabled: true, slot: null, payload: { subtitle: '여름 한정', mobile_image_path: 'public-media/catalog/curation/99999999-9999-4999-8999-999999999999.webp' },
  createdAt: '2026-07-14T00:00:00.000Z', updatedAt: '2026-07-15T01:00:00.000Z', status: 'active',
};
const goodOptions = [
  { id: 'g13', title: '홍실 아크릴 블록', archivedAt: null },
  { id: 'archived-good', title: '보관 상품', archivedAt: '2026-07-01' },
];
/* 체크박스 하나의 태그 — 속성 순서와 무관하게 값으로 찾는다. */
function checkboxTag(html: string, value: string) {
  return html.match(new RegExp(`<input[^>]*name="pageTypes"[^>]*value="${value}"[^>]*/>`))?.[0] ?? '';
}
function renderSection(selected: AdminCurationRecord | null = record) {
  return renderToStaticMarkup(<CurationSection
    draftActiveFrom="2026-07-15T03:04:05.000Z" draftId="22222222-2222-4222-8222-222222222222"
    eventOptions={[]} goodOptions={goodOptions} ipOptions={[{ id: 'ip-1', title: '홍실', archivedAt: null }]}
    onSelect={mocks.onSelect} operationId="33333333-3333-4333-8333-333333333333" records={selected ? [selected] : []} selected={selected}
  />);
}

describe('CurationSection', () => {
  it('keeps missing legacy banner style selected and exposes archive only on saved heroes', () => {
    const html = renderSection(record);
    expect(html).toContain('name="imageDim"'); expect(html).toContain('name="textColor"');
    expect(html).toContain('<option value="" selected="">기존 표시 유지</option>');
    expect(html).toContain('배너 삭제'); expect(html).toContain('삭제한 배너');
    const styled = renderSection({ ...record, payload: { image_dim: 'white', text_color: 'black' } });
    expect(styled).toContain('value="white" selected=""'); expect(styled).toContain('value="black" selected=""');
  });
  beforeEach(() => { mocks.action.mockReset(); mocks.onSelect.mockReset(); mocks.reducer = null; mocks.state = {}; });
  it('edits free-product design, shape, candidates and count without an artwork or destination input', () => {
    const html = renderSection({ ...record, kind: 'product_collection', imagePath: null, imageUrl: null, linkPath: null,
      payload: { layout: 'full_image', image_shape: 'landscape', item_count: 8, good_ids: ['g13', 'gone'] } });
    for (const name of ['productLayout', 'productImageShape', 'productItemCount', 'goodIds']) expect(html).toContain(`name="${name}"`);
    expect(html).toContain('value="full_image" selected=""');
    expect(html).toContain('value="landscape" selected=""');
    expect(html).toContain('type="hidden" name="linkPath" value=""');
    expect(html).toContain('type="hidden" name="goodIds" value="g13, gone"');
    expect(html).toContain('자유상품 1 / 5개 · 모자이크·비노출·종료 포함');
    expect(html).not.toContain('data-artwork-kind="curation"');
    expect(html).not.toContain('눌렀을 때 이동할 화면');
  });

  it('배너 문구와 대체텍스트를 분리하고 null 링크와 저장본 시각을 유지한다', () => {
    const html = renderSection({ ...record, title: '', linkPath: null, payload: { alt_enabled: true, alt_title: '이미지 제목', alt_content: '이미지 설명' } });
    expect(html).toContain('제목 없는 배너');
    expect(html).toContain('대체텍스트 제목');
    expect(html).toContain('대체텍스트 내용');
    expect(html).toContain('value="이미지 제목"');
    expect(html).toContain('>이미지 설명</textarea>');
    expect(html).toContain('<option value="" selected="">링크 없음</option>');
    expect(html).toContain(`type="hidden" name="expectedUpdatedAt" value="${record.updatedAt}"`);
    expect(html).toContain('프로모션 배너 1 / 10개 · 비노출 포함');
  });

  it('응답 불명확 때 같은 원본 요청만 재확인하고 필드 편집을 잠근다', async () => {
    renderSection();
    const first = new FormData(); first.set('id', record.id); first.set('title', '보낸 원본');
    const changed = new FormData(); changed.set('id', record.id); changed.set('title', '바꾼 값');
    mocks.action.mockResolvedValueOnce({ errors: { form: '결과 확인 필요' }, uncertain: true });
    await mocks.reducer!({}, first);
    mocks.action.mockResolvedValueOnce({ message: '저장했습니다.' });
    await mocks.reducer!({ uncertain: true }, changed);
    expect(mocks.action.mock.calls[1][1].get('title')).toBe('보낸 원본');
    mocks.state = { errors: { form: '결과 확인 필요' }, uncertain: true };
    expect(renderSection()).toMatch(/<fieldset disabled=""[ >]/);
    expect(renderSection()).toContain('같은 요청 결과 확인');
  });

  it('keeps a lost save request fixed when a later retry is denied or conflicts', async () => {
    renderSection();
    const first = new FormData(); first.set('id', record.id); first.set('title', '첫 요청');
    mocks.action.mockResolvedValueOnce({ errors: { form: '응답 유실' }, uncertain: true });
    await mocks.reducer!({}, first);
    for (const denied of [{ errors: { form: '권한 없음' } }, { errors: { form: '충돌' }, conflict: true }]) {
      mocks.action.mockResolvedValueOnce(denied);
      expect(await mocks.reducer!({ uncertain: true }, new FormData())).toMatchObject({ uncertain: true, conflict: false });
      expect(mocks.action.mock.lastCall?.[1]).toBe(first);
    }
  });

  it('저장본 충돌은 입력을 유지하고 명시적인 다시 불러오기를 제공한다', () => {
    mocks.state = { errors: { form: '저장본 충돌' }, conflict: true };
    const html = renderSection();
    expect(html).toContain('value="여름 신작"');
    expect(html).toMatch(/<fieldset disabled=""[ >]/);
    expect(html).toContain('입력을 취소하고 최신 저장본 불러오기');
  });

  it('구성 목록·입력·실제 화면 미리보기와 기기 전환을 함께 제공한다', () => {
    const html = renderSection();
    expect(html).toContain('aria-label="홈 구성 목록"');
    expect(html).toContain('aria-label="홈 구성 편집"');
    expect(html).toContain('aria-label="스토어 미리보기"');
    expect(html).toContain('aria-current="true"');
    expect(html).toContain('여름 신작');
    expect(html).toContain('노출 중');
    expect(html).toContain('순서 2');
    expect(html).toContain('2026-07-15 09:00');
    expect(html).toContain('모바일');
    expect(html).toContain('PC');
    expect(html).toContain('전체보기');
    expect(html).toContain('미리보기 준비 중…');
    expect(html).not.toContain('<iframe');
    expect(html).not.toContain('allow-scripts');
    expect(html).toContain('현재 공개 홈');
  });

  it('PC·모바일 이미지, 순서·KST 일정과 기존 RPC 필드 계약을 유지한다', () => {
    const html = renderSection();
    for (const field of ['id', 'operationId', 'kind', 'title', 'subtitle', 'linkPath', 'imagePath', 'mobileImagePath', 'displayOrder', 'activeFrom', 'activeTo', 'enabled']) {
      expect(html).toContain(`name="${field}"`);
    }
    expect(html).toContain('>여름 한정</textarea>');
    expect(html).toContain('PC 이미지');
    expect(html).toContain('모바일 이미지');
    expect(html.match(/data-artwork-kind="curation"/g)).toHaveLength(2);
    expect(html).toContain('value="2026-07-15T09:00"');
    expect(html).toContain('이 구성 적용하기');
  });

  /* kit Button은 type을 주지 않으면 type="button"이라 폼을 제출하지 않는다 — 적용 버튼이 제출 버튼인지 지킨다. */
  it('이 구성 적용하기 버튼은 홈 구성 폼을 제출한다', () => {
    const html = renderSection();
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*>이 구성 적용하기<\/button>/);
    expect(html).toMatch(/<button[^>]*type="button"[^>]*>전체보기<\/button>/);
  });

  /* 적용은 곧 공개다 — 고객 화면에 바로 나간다는 걸 버튼 앞에서 말하고, 화면 이름은 메뉴 라벨 하나로 쓴다. */
  it('적용이 고객 화면에 바로 나간다고 알리고 목록에 노출 상태 배지를 둔다', () => {
    const html = renderSection();
    expect(html).toContain('적용하면 고객 화면에 바로 나갑니다');
    expect(html).toMatch(/data-tone="[a-z]+"[^>]*>(노출 중|노출 예정|종료|비노출)<\/span>/);
    expect(html).toContain('>홈 전시 관리</h2>');
    expect(html).not.toContain('홈 큐레이션');
    expect(html).not.toContain('스토어 전시관리');
  });

  it('이동 대상에 실재 상품을 표시하고 보관 상품을 새 선택지에서 제외한다', () => {
    const select = renderSection().match(/<select[^>]*name="linkPath"[\s\S]*?<\/select>/)?.[0];
    expect(select).toContain('value="/shop/g13"');
    expect(select).not.toContain('/shop/archived-good');
  });

  it('상품을 이름과 순서로 편집하고 기존 상품 ID 제출 형식을 유지한다', () => {
    const html = renderSection({ ...record, kind: 'best_tab', slot: 'popular', payload: { good_ids: ['g13', 'gone'] } });
    expect(html).toContain('전시할 상품');
    expect(html).toContain('상품 추가');
    expect(html).toContain('홍실 아크릴 블록 위로');
    expect(html).toContain('홍실 아크릴 블록 아래로');
    expect(html).toContain('현재 선택 상품');
    expect(html).toContain('type="hidden" name="goodIds" value="g13, gone"');
    expect(html).toContain('value="popular" selected=""');
    expect(html).not.toContain('data-artwork-kind="curation"');
  });

  /* QA1 MD major·후속: 고객 화면에 안 보이는 상품도 담을 수 있지만, 담은 목록과 미리보기 위에 그 이유(초안·IP 초안·보관됨·찾을 수 없음)를 이름과 함께 보인다. */
  it('공개 홈에 없는 상품을 목록에 이유 배지로 표시하고 미리보기 위에 빠지는 이유를 이름과 함께 알린다', () => {
    const options = [...goodOptions, { id: 'draft-good', title: 'QA 초안 상품', archivedAt: null }, { id: 'ip-good', title: 'QA IP 준비 상품', archivedAt: null }];
    const html = renderToStaticMarkup(<CurationSection
      draftActiveFrom="2026-07-15T03:04:05.000Z" draftId="22222222-2222-4222-8222-222222222222"
      eventOptions={[]} goodOptions={options} ipOptions={[]} onSelect={mocks.onSelect} operationId="33333333-3333-4333-8333-333333333333"
      preview={{ curation: { hero: null, announcement: null, featuredIpIds: [], heroSlides: [], editorPicks: [], goodsBands: [], categoryBestTabs: [], popularTabs: [], benefitTiles: [] } as never,
        noticeStrip: null, goods: [{ id: 'g13', name: '홍실 아크릴 블록', brand: null, price: 12000, badge: null, imageBg: '#eee', href: '/shop/g13', soldOut: false }] }}
      records={[]} selected={{ ...record, kind: 'best_tab', slot: 'popular', payload: { good_ids: ['g13', 'draft-good', 'ip-good', 'archived-good', 'gone'] } }}
    />);
    const row = (goodId: string) => html.match(new RegExp(`<li[^>]*>(?:(?!</li>).)*<small[^>]*>${goodId}</small>(?:(?!</li>).)*</li>`))?.[0] ?? '';
    expect(row('g13')).not.toContain('data-good-visibility');
    expect(row('draft-good')).toMatch(/data-good-visibility="draft"[^>]*>.*초안<\/span>공개 전까지 고객 화면에 보이지 않습니다\./);
    expect(row('ip-good')).toMatch(/IP 초안<\/span>IP 공개 전까지 고객 화면에 보이지 않습니다\./);
    expect(row('archived-good')).toMatch(/보관됨<\/span>보관된 상품이라 고객 화면에 보이지 않습니다\./);
    expect(row('gone')).toMatch(/찾을 수 없음<\/span>찾을 수 없는 상품이라 고객 화면에 보이지 않습니다\./);
    expect(html).toContain('초안 상품 1개(QA 초안 상품)는 공개 전까지 고객 화면에 보이지 않습니다. IP가 공개 전인 상품 1개(QA IP 준비 상품)는 IP 공개 전까지 고객 화면에 보이지 않습니다. 보관된 상품 1개(보관 상품)는 고객 화면에 보이지 않습니다. 찾을 수 없는 상품 1개(gone)는 고객 화면에 보이지 않습니다. 미리보기에도 보이지 않습니다.');
    expect(html).toContain('초안 등 고객 화면에 보이지 않는 상품도 담을 수 있지만 공개 홈에는 보이지 않습니다(목록에 이유 표시).');
    expect(html).not.toContain('비공개');
  });

  it('검증 실패를 표시하면서 편집 값과 업로드된 경로를 유지한다', () => {
    mocks.state = { errors: { title: '제목을 확인해주세요.', imagePath: '이미지를 확인해주세요.' } };
    const html = renderSection();
    expect(html).toContain('제목을 확인해주세요.');
    expect(html).toContain('value="여름 신작"');
    expect(html).toContain(record.imagePath);
    expect(html).toContain('aria-invalid="true"');
  });

  it('실패한 저장은 선택을 이동하지 않고 성공한 저장만 실제 id를 선택한다', async () => {
    renderSection();
    const data = new FormData(); data.set('id', record.id);
    mocks.action.mockResolvedValueOnce({ errors: { form: '저장 실패' } });
    await mocks.reducer!({}, data);
    expect(mocks.onSelect).not.toHaveBeenCalled();
    mocks.action.mockResolvedValueOnce({ message: '저장했습니다.' });
    await mocks.reducer!({}, data);
    expect(mocks.onSelect).toHaveBeenCalledWith({ id: record.id });
    expect(mocks.action).toHaveBeenCalledWith({}, data);
  });

  it('현재 공개 홈에 없는 기존 타입은 가짜 미리보기를 만들지 않는다', () => {
    const html = renderSection({ ...record, kind: 'featured_ip', ipId: 'ip-1' });
    expect(html).toContain('현재 홈 본문에는 특집 IP 영역이 없습니다.');
    expect(html).toContain('name="ipId"');
    expect(html).not.toContain('<iframe');
  });

  it('텍스트 공지 바는 문구·선택 버튼·노출 화면을 편집하고 이미지 업로드를 두지 않는다', () => {
    const notice: AdminCurationRecord = { ...record, kind: 'notice_bar', title: '이용약관 개정 안내', imagePath: null, imageUrl: null, mobileImageUrl: null,
      linkPath: '/shop/g13', payload: { page_types: ['home', 'product'], cta_label: '자세히 보기' } };
    const html = renderSection(notice);
    expect(html).toContain('텍스트 공지 바 관리');
    expect(html).toContain('공지 문구');
    expect(html).toContain('10 / 60자');
    expect(html).toContain('name="ctaLabel"');
    expect(html).toContain('value="자세히 보기"');
    expect(html).toContain('버튼을 눌렀을 때 이동할 화면');
    expect(html).toContain('<option value="">링크 없음</option>');
    expect(html).toContain('type="hidden" name="pageTypesField" value="1"');
    expect(checkboxTag(html, 'home')).toContain('checked=""');
    expect(checkboxTag(html, 'collection')).toContain('type="checkbox"');
    expect(checkboxTag(html, 'collection')).not.toContain('checked');
    expect(checkboxTag(html, 'product')).toContain('checked=""');
    expect(html).toContain('상품 목록(쇼핑·NEW·BEST·IP관)');
    expect(html).not.toContain('data-artwork-kind="curation"');
    expect(html).toContain('type="hidden" name="imagePath" value=""');
    /* 띠배너를 공지 바로 바꿔도 이전 이미지 경로를 싣지 않는다 — 이미지 칸이 없어 오류를 보여 줄 자리도 없다. */
    expect(renderSection({ ...notice, imagePath: record.imagePath })).toContain('type="hidden" name="imagePath" value=""');
    /* 링크를 비우면 버튼 문구 칸이 사라진다 — 저장 계약에서도 버튼 문구를 싣지 않는다. */
    expect(renderSection({ ...notice, linkPath: null })).not.toContain('name="ctaLabel"');
  });

  it('띠배너도 노출 화면을 고르고, 대상 없이 저장된 기존 띠배너는 모든 화면이 켜진 채로 보인다', () => {
    const strip: AdminCurationRecord = { ...record, kind: 'notice_strip', payload: null };
    const html = renderSection(strip);
    for (const type of ['home', 'collection', 'product', 'content', 'other']) {
      expect(checkboxTag(html, type), type).toContain('checked=""');
    }
    expect(html).toContain('스토어를 새로 열 때마다 하나를 무작위로 보여줍니다');
    expect(renderSection({ ...strip, payload: { page_types: ['product'] } })).toContain('홈이 노출 화면에 없어 공개 홈에서는 보이지 않습니다.');
  });

  it('저장본 변경은 폼을 초기화하지만 서버 요청 ID 교체는 폼의 식별자가 아니다', () => {
    expect(getCurationFormKey(record, 'draft')).not.toBe(getCurationFormKey({ ...record, updatedAt: 'later' }, 'draft'));
    expect(getCurationFormKey(record, 'draft')).toBe(getCurationFormKey(record, 'other-server-draft'));
    expect(getCurationFormKey(null, 'draft')).not.toBe(getCurationFormKey(null, 'new-explicit-draft'));
  });

  /* LD-15(12 §4) — 지운 카드팩·게임 화면(ADR-0052)으로 가는 혜택 타일만 숨고 다른 혜택 타일은 노출된다.
     안내와 미리보기 알림이 "혜택 타일 전체가 숨는다"고 말하면 운영자가 쿠폰·이벤트 타일까지 내려 버린다. */
  it('혜택 타일 안내는 목적지 기준 게이트를 설명하고 카드팩·게임 목적지일 때만 숨김 알림을 띄운다', () => {
    const benefit = (linkPath: string): AdminCurationRecord => ({ ...record, kind: 'benefit', title: '첫 구매 혜택', imagePath: null, imageUrl: null,
      mobileImageUrl: null, linkPath, payload: { description: '쿠폰을 받아 가세요' } });
    const packs = renderSection(benefit('/packs'));
    const events = renderSection(benefit('/events'));

    expect(packs).toContain('쿠폰·이벤트 같은 혜택을 제목과 설명, 이동할 화면으로 보여줍니다. 운영을 끝낸 카드팩·게임 화면으로 가는 타일은 보이지 않습니다.');
    expect(packs).not.toContain('카드팩·게임 혜택을');
    expect(packs).toContain('<strong>운영을 끝낸 카드팩·게임 화면으로 가는 혜택 타일은 노출되지 않습니다. 다른 화면을 이동할 화면으로 골라주세요.</strong>');
    expect(events).not.toContain('혜택 타일은 노출되지 않습니다');
    expect(renderSection(benefit('/games/runner'))).toContain('카드팩·게임 화면으로 가는 혜택 타일은 노출되지 않습니다');
  });

  /* L8b(#574) — 컬렉션 배너(CL-09): 슬롯·한 줄 문구·부제·PC/MO 이미지·딤/글자색·대체텍스트, 링크는 선택. */
  it('컬렉션 배너는 컬렉션 선택·문구·부제·PC/MO 이미지·스타일·대체텍스트를 편집한다', () => {
    const banner: AdminCurationRecord = { ...record, kind: 'collection_banner', title: 'BEST 아이템', slot: 'best', linkPath: null,
      payload: { subtitle: '지금 많이 찾는 굿즈', image_alt: '키링 세 종', image_dim: 'none', text_color: 'black', mobile_image_path: 'public-media/catalog/curation/99999999-9999-4999-8999-999999999999.webp' } };
    const html = renderSection(banner);
    expect(html).toContain('컬렉션 배너 관리');
    expect(html).toContain('배너를 보일 컬렉션');
    expect(html).toContain('<option value="best" selected="">BEST</option>');
    expect(html).toContain('<option value="all">전체 상품(슬라이드)</option>');
    expect(html).toContain('배너 문구');
    expect(html).toContain('8 / 40자');
    expect(html).toContain('name="subtitle"');
    expect(html).toContain('11 / 80자');
    expect(html).toContain('name="imageAlt"');
    expect(html).toContain('value="키링 세 종"');
    expect(html).toContain('<option value="" selected="">링크 없음</option>');
    expect(html).toContain('name="mobileImagePath"');
    expect(html).toContain('name="imageDim"');
    /* 새 종류라 '기존 표시 유지' 같은 옛 선택지가 없다. */
    expect(html).not.toContain('기존 표시 유지');
    expect(html).not.toContain('기존 흰색 유지');
    expect(html).not.toContain('배너 삭제');
  });

  /* CH-10 — 추천 검색어: 칸 하나가 칩 하나, 최대 10개, 이미지·링크 없음. */
  it('추천 검색어는 목록 이름과 검색어 칸을 편집하고 이미지·이동 화면 입력을 두지 않는다', () => {
    const terms: AdminCurationRecord = { ...record, kind: 'search_terms', title: '11월 추천 검색어', imagePath: null, imageUrl: null, mobileImageUrl: null,
      linkPath: null, payload: { terms: ['리락쿠마', '키링'] } };
    const html = renderSection(terms);
    expect(html).toContain('추천 검색어 관리');
    expect(html).toContain('목록 이름 (관리용)');
    expect(html.match(/name="searchTerm"/g)).toHaveLength(2);
    expect(html).toContain('value="리락쿠마"');
    expect(html).toContain('aria-label="추천 검색어 2 삭제"');
    expect(html).toContain('2 / 10');
    expect(html).toContain('type="hidden" name="linkPath" value=""');
    expect(html).toContain('type="hidden" name="imagePath" value=""');
    expect(html).not.toContain('data-artwork-kind="curation"');
    expect(html).not.toContain('눌렀을 때 이동할 화면');
    /* 빈 목록도 입력 칸 하나로 시작한다. */
    expect(renderSection({ ...terms, payload: { terms: [] } }).match(/name="searchTerm"/g)).toHaveLength(1);
  });

  /* l8b-data-2 — 이미지가 있던 구성을 추천 검색어로 바꿔도 숨은 이미지 칸이 이전 이미지를 보내지 않고, 이미지 오류는 보인다. */
  it('추천 검색어는 이전 종류의 이미지 경로를 보내지 않고, 이미지 오류가 와도 숨기지 않는다', () => {
    const carried: AdminCurationRecord = { ...record, kind: 'search_terms', title: '11월', linkPath: null, payload: { terms: ['키링'] } };
    const html = renderSection(carried);
    expect(html).toContain('type="hidden" name="imagePath" value=""');
    expect(html).not.toContain('77777777-7777-4777-8777-777777777777');
    mocks.state = { errors: { imagePath: '추천 검색어는 이미지를 쓰지 않습니다.' } };
    expect(renderSection(carried)).toMatch(/role="alert"[^>]*>추천 검색어는 이미지를 쓰지 않습니다\.</);
  });

  /* l8b-qa-3 — 목록 단위 오류여도 겹친 칸만 오류로 표시한다(10칸 전부가 빨갛고 스크린리더가 전부 오류로 읽던 결함). */
  it('추천 검색어 저장 거절은 문제 칸만 aria-invalid·오류 설명으로 잇는다', () => {
    const terms = ['메이플스토리', '리락쿠마', '담곰이', '카카오프렌즈', '진격의 거인', '키링', '인형', '아크릴', 'BT21', 'bt21'];
    const inputs = (html: string) => html.match(/<input[^>]*name="searchTerm"[^>]*>/g) ?? [];
    const html = renderToStaticMarkup(<SearchTermFields error="겹치는 추천 검색어가 있습니다: BT21 · bt21." onChange={vi.fn()} terms={terms} />);
    const invalid = inputs(html).filter((tag) => tag.includes('aria-invalid="true"'));
    expect(inputs(html)).toHaveLength(10);
    expect(invalid).toHaveLength(2);
    expect(invalid.map((tag) => tag.match(/aria-label="([^"]+)"/)?.[1])).toEqual(['추천 검색어 9', '추천 검색어 10']);
    expect(invalid.every((tag) => /aria-describedby="[^"]+-error"/.test(tag))).toBe(true);
    expect(inputs(html).filter((tag) => tag.includes('aria-describedby'))).toHaveLength(2);
    expect(html).toMatch(/role="alert"[^>]*>겹치는 추천 검색어가 있습니다: BT21 · bt21\.</);

    /* 저장 전·문제 없는 칸은 표시하지 않고, 전부 비어 거절되면 첫 칸만 짚는다. */
    expect(inputs(renderToStaticMarkup(<SearchTermFields onChange={vi.fn()} terms={terms} />)).filter((tag) => tag.includes('aria-invalid="true"'))).toHaveLength(0);
    const empty = inputs(renderToStaticMarkup(<SearchTermFields error="추천 검색어를 1개 이상 입력해주세요." onChange={vi.fn()} terms={['', '']} />));
    expect(empty.map((tag) => tag.includes('aria-invalid="true"'))).toEqual([true, false]);
    const long = inputs(renderToStaticMarkup(<SearchTermFields error="추천 검색어는 20자까지 입력할 수 있습니다." onChange={vi.fn()} terms={['키링', '가'.repeat(21)]} />));
    expect(long.map((tag) => tag.includes('aria-invalid="true"'))).toEqual([false, true]);
  });

  /* l8b-data-5 — 목록 이름은 화면에 없지만 공개 읽기로 나간다. 내부 메모를 적지 않게 안내한다. */
  it('추천 검색어 목록 이름 안내는 공개 데이터임을 알린다', () => {
    const html = renderSection({ ...record, kind: 'search_terms', title: '11월', imagePath: null, imageUrl: null, mobileImageUrl: null, linkPath: null, payload: { terms: ['키링'] } });
    expect(html).toContain('공개 데이터로 읽힐 수 있으니 내부 메모나 협력사 정보는 적지 마세요');
    expect(html).not.toContain('고객에게는 보이지 않는 이름입니다');
  });

  /* l8b-ui-2 — 지운 카드팩 화면으로 가는 컬렉션 배너는 공개 화면에 없다. 혜택 타일처럼 알린다. */
  it('지운 카드팩 화면으로 가는 컬렉션 배너에 노출되지 않음을 알리고, 다른 목적지는 알리지 않는다', () => {
    const banner: AdminCurationRecord = { ...record, kind: 'collection_banner', title: 'BEST 아이템', slot: 'best', linkPath: '/packs', payload: null };
    expect(renderSection(banner)).toContain('카드팩·게임 화면으로 가는 컬렉션 배너는 노출되지 않습니다');
    expect(renderSection({ ...banner, linkPath: '/shop/best' })).not.toContain('이 컬렉션 배너는 노출되지 않습니다');
    expect(renderSection({ ...banner, linkPath: null })).not.toContain('이 컬렉션 배너는 노출되지 않습니다');
  });

  /* l8b-data-4 — 한 컬렉션에 노출 기간이 겹치는 배너 상한을 편집기에서도 알린다(DB 트리거가 강제). */
  it('컬렉션 배너 안내는 겹치는 노출 10장 상한과 BEST·NEW 한 장 규칙을 함께 알린다', () => {
    const html = renderSection({ ...record, kind: 'collection_banner', title: 'BEST 아이템', slot: 'best', linkPath: null, payload: null });
    expect(html).toContain('노출 기간이 겹치는 배너는 비노출을 빼고 10장까지');
    expect(html).toContain('BEST·NEW는 노출 순서가 가장 앞선 한 장을 보여줍니다');
  });

  /* PR2 리뷰: 세 컬렉션 모두 화면은 같은 스트립 배너 1272×340이다 — 옛 전폭(1440×580)·칸(1180×260) 치수를 안내하지 않는다. */
  it('컬렉션 배너 이미지 안내는 세 슬롯 모두 화면 1272×340 기준 권장 치수를 알린다', () => {
    for (const slot of ['all', 'best', 'new']) {
      const html = renderSection({ ...record, kind: 'collection_banner', title: '컬렉션 배너', slot, linkPath: null, payload: null });
      expect(html, slot).toContain('PC 2544×680px(화면 1272×340), 모바일은 750×350px을 권장합니다');
      for (const old of ['2880', '1440×580', '2360×520', '1180×260', '375×175']) expect(html, `${slot} ${old}`).not.toContain(old);
    }
  });

  /* ── X SQUARE 홈(ADR-0043) 어드민 — 라벨·도움말·그리드형·홈 스트립 배너 ── */

  it('추천 콘텐츠는 IP 바로가기 줄로, 기획전 배너는 X SQUARE PICK 카드로 보이는 방식을 안내한다', () => {
    const pick = renderSection({ ...record, kind: 'editor_pick', title: '언니! 아직 안데려간 마루', linkPath: '/ip/maru', payload: { badge: '마루는강쥐' } });
    expect(pick).toContain('IP 바로가기(추천 콘텐츠) 관리');
    expect(pick).toContain('홈 배너 아래 IP 바로가기 줄입니다. 배지 문구 = 작은 회색 줄(IP 이름), 제목 = 아래 줄 문구. 설명은 지금 화면에 보이지 않습니다.');
    expect(pick).toContain('IP 바로가기 이미지는 필수입니다. 권장 530×360px');

    const band = renderSection({ ...record, kind: 'band_banner', title: '팝업 인기 굿즈', linkPath: '/events/popup', payload: { good_ids: ['g13'] } });
    expect(band).toContain('홈 &#x27;X SQUARE PICK&#x27; 카드로 보입니다. 배너 이미지와 제목, 고른 상품 앞 2개가 카드에 나옵니다. 홈 영역 순서에서 연달아 놓은 기획전은 한 줄(3장)로 묶입니다.');
    expect(band).toContain('X SQUARE PICK 카드 이미지는 필수입니다. 권장 816×520px');
  });

  it('텍스트 공지 바 안내는 무작위 노출과 빨간 띠 흐름을 알린다', () => {
    const html = renderSection({ ...record, kind: 'notice_bar', title: '배송 안내', imagePath: null, imageUrl: null, mobileImageUrl: null, linkPath: null, payload: { page_types: ['home'] } });
    expect(html).toContain('같은 화면에 여러 개가 있으면 스토어를 새로 열 때마다 하나를 무작위로 보여줍니다. 문구는 빨간 띠에서 흘러갑니다.');
    expect(html).not.toContain('순서가 앞선 하나를 보여줍니다');
  });

  /* 옛 '공지 배너'(announcement)는 이제 '홈 스트립 배너'다 — 안내만 있던 읽기 전용에서 이미지 필수 편집 폼으로 바뀐다. */
  it('홈 스트립 배너는 이미지를 필수로 두고 제목이 대체 텍스트임을 알리며 실제 편집 폼과 미리보기를 보인다', () => {
    const strip: AdminCurationRecord = { ...record, kind: 'announcement', title: '홍실퀘스트 겨울 MD 출시', linkPath: '/events/winter', payload: null };
    const html = renderSection(strip);

    expect(html).toContain('홈 스트립 배너 관리');
    expect(html).toContain('홈 본문 가운데 가로로 긴 배너입니다(권장 2544×340). 노출 중인 첫 배너 하나를 보여줍니다.');
    expect(html).toContain('data-artwork-kind="curation"');
    expect(html).toContain('홈 스트립 배너 이미지는 필수입니다. 권장 2544×340px');
    expect(html).toContain('제목은 화면에 보이지 않고 이미지의 대체 텍스트로 쓰입니다.');
    expect(html).toContain('눌렀을 때 이동할 화면');
    /* 옛 읽기 전용 안내('가짜 미리보기를 만들지 않는다')가 미리보기 자리를 대신하지 않는다 — 안내 문장은 머리 도움말 한 번뿐이다. */
    expect((html.match(/홈 본문 가운데 가로로 긴 배너입니다/g) ?? []).length).toBe(1);
    expect(html).toContain('aria-label="스토어 미리보기"');
  });

  it('홈 스트립 배너는 엑스스퀘어 화면과 외부 주소 가운데 연결할 곳을 고르고, 저장된 외부 주소는 주소 칸에 보인다', () => {
    const internal = renderSection({ ...record, kind: 'announcement', title: '새 소식', linkPath: '/events/winter', payload: null });
    expect(internal).toContain('눌렀을 때 연결할 곳');
    expect(internal).toMatch(/aria-pressed="true"[^>]*>엑스스퀘어 화면</);
    expect(internal).toContain('<input type="hidden" name="linkMode" value="internal"/>');
    expect(internal).toMatch(/<select[^>]*name="linkPath"/);

    const external = renderSection({ ...record, kind: 'announcement', title: '새 소식', linkPath: 'https://www.instagram.com/xsquare.kr/', payload: null });
    expect(external).toMatch(/aria-pressed="true"[^>]*>외부 주소</);
    expect(external).toContain('<input type="hidden" name="linkMode" value="external"/>');
    expect(external).toMatch(/<input[^>]*name="linkPath"[^>]*value="https:\/\/www.instagram.com\/xsquare.kr\/"/);
    expect(external).toContain('새 창으로 열립니다');
    /* 외부 주소를 화면 목록의 '현재 값'으로 얹지 않는다. */
    expect(external).not.toMatch(/<option[^>]*value="https:/);

    /* 다른 영역에는 연결 방식 선택이 없다. */
    expect(renderSection({ ...record, kind: 'benefit', title: '혜택', linkPath: '/events', payload: null })).not.toContain('눌렀을 때 연결할 곳');
  });

  it('그리드형 자유상품은 5개·10개와 정사각 고정만 고르게 하고 한 IP 전체보기 규칙을 안내한다', () => {
    const grid: AdminCurationRecord = { ...record, kind: 'product_collection', imagePath: null, imageUrl: null, linkPath: null,
      payload: { layout: 'grid', image_shape: 'square', item_count: 5, good_ids: ['g13'] } };
    const html = renderSection(grid);

    expect(html).toContain('<option value="grid" selected="">그리드형(5열)</option>');
    expect(html).toMatch(/<select[^>]*name="productItemCount"[^>]*>[\s\S]*?<\/select>/);
    const count = html.match(/<select[^>]*name="productItemCount"[^>]*>([\s\S]*?)<\/select>/)?.[1] ?? '';
    expect([...count.matchAll(/<option value="(\d+)"/g)].map((match) => match[1])).toEqual(['5', '10']);
    /* 사진 비율 선택은 숨기고 정사각 값만 제출한다. */
    expect(html).not.toMatch(/<select[^>]*name="productImageShape"/);
    expect(html).toContain('type="hidden" name="productImageShape" value="square"');
    expect(html).toContain('NEW ARRIVAL과 같은 상품 카드');
    expect(html).toContain('고른 상품이 모두 한 IP일 때만 그 IP관으로 연결됩니다');
  });

  it('그리드형이 아닌 자유상품은 기존 개수 범위와 사진 비율 선택을 그대로 둔다', () => {
    const list: AdminCurationRecord = { ...record, kind: 'product_collection', imagePath: null, imageUrl: null, linkPath: null,
      payload: { layout: 'list', image_shape: 'portrait', item_count: 4, good_ids: ['g13'] } };
    const html = renderSection(list);
    const count = html.match(/<select[^>]*name="productItemCount"[^>]*>([\s\S]*?)<\/select>/)?.[1] ?? '';

    expect(html).toContain('name="productImageShape"');
    expect([...count.matchAll(/<option value="(\d+)"/g)].map((match) => match[1])).toEqual(['3', '4', '5', '6', '7', '8', '9', '10', '11', '12']);
    expect(html).toContain('상품 대표이미지의 가운데를 기준으로 잘라 표시합니다.');
  });

  /* 그리드형이 아닌 값(예: 리스트형에서 쓰던 7개)이 남은 채 그리드형으로 저장된 레코드는 개수를 다시 고르게 한다. */
  it('그리드형에 허용되지 않는 개수는 다시 선택하라고 알린다', () => {
    const odd: AdminCurationRecord = { ...record, kind: 'product_collection', imagePath: null, imageUrl: null, linkPath: null,
      payload: { layout: 'grid', image_shape: 'square', item_count: 7, good_ids: ['g13'] } };
    const html = renderSection(odd);

    expect(html).toContain('5개 또는 10개 중에서 다시 선택해주세요.');
    expect(html).toContain('7개 · 새 개수를 선택해주세요');
  });
});

