import { describe, expect, it } from 'vitest';
import type { CatalogPostPreview, CatalogSnapshot } from './catalog';
import type { FandomEvent, Good, GoodOption, Ip, Vertical } from './data';
import type { GoodsVariantSupply } from './goods-preorders';
import {
  benefitTileIcon,
  buildHomeIpWorld,
  getHomeSelectableIps,
  HOME_NEW_ARRIVALS_COUNT,
  homeCardUnavailableLabel,
  isCommunityDestination,
  MAX_HOME_PICKER_IPS,
  prioritizeHomePostPreviews,
  readHomeGoodsSelection,
  resolveHomeLatestGoodsCards,
  resolveHomeGoodsCards,
  isSafeExternalLink,
  isSafeInternalLink,
  normalizeExternalLink,
  withoutCommunityCurations,
  withoutRetiredCurations,
  type HomeCurationSnapshot,
} from './home-catalog';

const vertical: Vertical = { key: 'global', label: '글로벌 IP', color: '#2DE2FF' };

it('링크 없는 프로모션 배너는 지운 화면·커뮤니티 게이트와 무관하게 남긴다', () => {
  const curation: HomeCurationSnapshot = { hero: null, announcement: null, featuredIpIds: [], editorPicks: [], goodsBands: [], categoryBestTabs: [], popularTabs: [], benefitTiles: [],
    heroSlides: [{ id: 'no-link', title: '', subtitle: null, imageUrl: '/banner.webp', mobileImageUrl: null, href: null }] };
  expect(withoutCommunityCurations(withoutRetiredCurations(curation)).heroSlides).toEqual(curation.heroSlides);
});

/* LD-15(11 DT-11): 혜택 밴드를 통째로 비우지 않는다 — 지운 화면(카드팩·게임·바인더·마켓·트레이드, ADR-0052) 목적지 타일만 뺀다. */
it('지운 카드팩·게임·바인더·마켓·트레이드 화면으로 가는 혜택 타일만 걸러내고 나머지 혜택은 남긴다', () => {
  const curation: HomeCurationSnapshot = { hero: null, announcement: null, featuredIpIds: [], heroSlides: [], editorPicks: [], goodsBands: [], categoryBestTabs: [], popularTabs: [],
    benefitTiles: [
      { id: 'packs', title: '카드팩', description: null, href: '/packs' },
      { id: 'game', title: '게임', description: null, href: '/games/reward?x=1' },
      { id: 'binder', title: '바인더', description: null, href: '/binder' },
      { id: 'market', title: '마켓', description: null, href: '/market?tab=sell' },
      { id: 'exchange', title: '트레이드', description: null, href: '/exchange/1' },
      { id: 'coupon', title: '쿠폰', description: null, href: '/events/welcome' },
      { id: 'lookalike', title: '비슷한 경로', description: null, href: '/packsale' },
      { id: 'broken', title: '깨진 링크', description: null, href: 'http://[' },
    ] };

  expect(withoutRetiredCurations(curation).benefitTiles.map((tile) => tile.id)).toEqual(['coupon', 'lookalike']);
  expect(curation.benefitTiles).toHaveLength(8);
});

/* 커뮤니티 노출 게이트는 지운 화면 판정과 별개다 — 혜택 타일도 다른 큐레이션처럼 커뮤니티 목적지를 거른다.
   지운 화면 판정을 거친 경로(홈 순서: 지운 화면 → 커뮤니티)와 거치지 않은 경로 모두에서 커뮤니티 타일이 남지 않아야 한다. */
it('커뮤니티가 닫히면 커뮤니티로 가는 혜택 타일도 지운 화면 판정과 무관하게 걸러낸다', () => {
  const curation: HomeCurationSnapshot = { hero: null, announcement: null, featuredIpIds: [], heroSlides: [], editorPicks: [], goodsBands: [], categoryBestTabs: [], popularTabs: [],
    benefitTiles: [
      { id: 'community-events', title: '팬 이벤트', description: null, href: '/community/events' },
      { id: 'community', title: '커뮤니티', description: null, href: '/community' },
      { id: 'packs', title: '카드팩', description: null, href: '/packs' },
      { id: 'coupon', title: '쿠폰', description: null, href: '/events/first' },
      { id: 'lookalike', title: '비슷한 경로', description: null, href: '/communitylike' },
      { id: 'broken', title: '깨진 링크', description: null, href: 'http://[' },
    ] };

  expect(withoutCommunityCurations(withoutRetiredCurations(curation)).benefitTiles.map((tile) => tile.id)).toEqual(['coupon', 'lookalike']);
  expect(withoutCommunityCurations(curation).benefitTiles.map((tile) => tile.id)).toEqual(['packs', 'coupon', 'lookalike']);
  expect(curation.benefitTiles).toHaveLength(6);
});

it('혜택 타일 아이콘은 목적지에서 엑스스퀘어 아이콘 이름으로 고른다', () => {
  expect(benefitTileIcon('/events/welcome')).toBe('event');
  expect(benefitTileIcon('/review-events/abc')).toBe('event');
  expect(benefitTileIcon('/shop?type=%ED%82%A4%EB%A7%81')).toBe('shop');
  expect(benefitTileIcon('/ip/rilakkuma')).toBe('ip');
  expect(benefitTileIcon('/my/coupons')).toBe('star');
  expect(benefitTileIcon('/packsale')).toBe('star');
});

describe('automatic home goods selection', () => {
  it('keeps the sale-period reason and boundary in compact home cards', () => {
    const salePeriod = { state: 'scheduled' as const, startsAt: '2026-10-14T00:00:00Z', endsAt: '2026-10-15T00:00:00Z', calculatedAt: '2026-10-13T00:00:00Z', nextChangeAt: '2026-10-14T00:00:00Z' };
    const selected = resolveHomeGoodsCards({ ips: [ip('brand')], goods: [{ ...good('scheduled', 'brand'), stock: 'soldout', stockQty: 0, salePeriod }] }, ['scheduled'], 1);
    expect(selected).toHaveLength(1); expect(selected[0].salePeriod).toEqual(salePeriod); expect(selected[0].href).toBe('/shop/scheduled');
  });
  it('keeps old manual payloads and rejects ambiguous or malformed automatic rules', () => {
    expect(readHomeGoodsSelection({ good_ids: ['g2', 'g1'] })).toEqual({ mode: 'manual', goodIds: ['g2', 'g1'] });
    expect(readHomeGoodsSelection({ selection_mode: 'latest', item_count: 6 })).toEqual({ mode: 'latest', count: 6 });
    for (const payload of [
      { selection_mode: 'latest' }, { selection_mode: 'latest', item_count: 2 },
      { selection_mode: 'latest', item_count: 11 }, { selection_mode: 'latest', item_count: 3.5 },
      { selection_mode: 'latest', item_count: '3' }, { selection_mode: 'latest', item_count: 3, good_ids: ['g1'] },
      { selection_mode: 'popular', item_count: 3 }, { item_count: 3 },
    ]) expect(readHomeGoodsSelection(payload)).toBeNull();
  });

  it('uses real registration dates, keeps ties stable and never fills missing catalog entries', () => {
    const goods = [
      { ...good('older', 'brand'), createdAt: '2026-01-01T00:00:00Z' },
      { ...good('new-b', 'brand'), createdAt: '2026-10-12T00:00:00Z' },
      { ...good('new-a', 'brand'), createdAt: '2026-10-12T00:00:00Z' },
      good('unknown', 'brand'),
      { ...good('invalid', 'brand'), createdAt: 'invalid' },
    ];
    const catalog = { ips: [ip('brand')], goods };
    expect(resolveHomeLatestGoodsCards(catalog, 3).map((row) => row.id)).toEqual(['new-a', 'new-b', 'older']);
    expect(resolveHomeLatestGoodsCards({ ...catalog, goods: goods.filter((row) => row.id !== 'new-a') }, 3).map((row) => row.id)).toEqual(['new-b', 'older']);
    expect(resolveHomeLatestGoodsCards(catalog, 11)).toEqual([]);
    expect(goods[0].id).toBe('older');
  });

  it('serves the NEW ARRIVAL count as the newest ten and keeps the latest-count range', () => {
    expect(HOME_NEW_ARRIVALS_COUNT).toBe(10);
    const goods = Array.from({ length: 12 }, (_, index) => ({
      ...good(`g${String(index).padStart(2, '0')}`, 'brand'),
      createdAt: new Date(Date.UTC(2026, 9, index + 1)).toISOString(),
    }));
    const cards = resolveHomeLatestGoodsCards({ ips: [ip('brand')], goods }, HOME_NEW_ARRIVALS_COUNT);
    expect(cards.map((row) => row.id)).toEqual(['g11', 'g10', 'g09', 'g08', 'g07', 'g06', 'g05', 'g04', 'g03', 'g02']);
  });
});

describe('home goods card chips and IP address', () => {
  const randomOption: GoodOption = { id: 'rand', name: '랜덤', code: 'R', price: 4000, stockQty: 5, isDefault: true, attributes: {} };
  const openSupply: GoodsVariantSupply = {
    mode: 'preorder', availableQty: 3, policyId: '11111111-1111-4111-8111-111111111111', policyRevision: 1, state: 'open',
    startsAt: '2026-11-10T00:00:00.000Z', endsAt: '2026-12-10T00:00:00.000Z', expectedShipDate: '2026-12-20',
    calculatedAt: '2026-11-17T00:00:00.000Z', nextChangeAt: '2026-12-10T00:00:00.000Z',
  };
  const preorderOption: GoodOption = { ...randomOption, id: 'pre', name: '예약', supply: openSupply };

  it('fills chips from the catalog projection in the shared order and keeps the operator badge as a tag chip', () => {
    const goods: Good[] = [
      { ...good('plain', 'brand') },
      { ...good('free', 'brand'), shippingFeeType: 'free', badge: 'NEW' },
      { ...good('capsule', 'brand'), optionSaleMode: 'random', options: [randomOption] },
      { ...good('pre', 'brand'), shippingFeeType: 'free', options: [preorderOption], optionSaleMode: 'random' },
    ];
    const cards = resolveHomeGoodsCards({ ips: [ip('brand')], goods }, goods.map((row) => row.id), 10);
    expect(cards.map((row) => row.chips)).toEqual([
      [],
      [{ kind: 'freeShipping', label: '무료배송' }, { kind: 'tag', label: 'NEW' }],
      [{ kind: 'random', label: '캡슐토이' }],
      [{ kind: 'preorder', label: '예약판매' }, { kind: 'freeShipping', label: '무료배송' }, { kind: 'random', label: '캡슐토이' }],
    ]);
    expect(cards[1].badge).toBe('NEW');
  });

  it('never shows a chip for a projection without shipping data (old rows) and keeps the policy fee silent', () => {
    const goods = [{ ...good('old', 'brand') }, { ...good('policy', 'brand'), shippingFeeType: 'policy' as const }, { ...good('own', 'brand'), shippingFeeType: 'individual' as const }];
    expect(resolveHomeGoodsCards({ ips: [ip('brand')], goods }, goods.map((row) => row.id), 5).map((row) => row.chips)).toEqual([[], [], []]);
  });

  /* 개편 리뷰 M2 — 홈 카드가 정가·할인율 표시 여부를 싣는다(목록 카드와 같은 PriceBlock 규칙으로 그리려면 둘 다 필요하다). */
  it('carries the compare-at price and the discount-rate switch so home cards can show the same rate as listing cards', () => {
    const goods = [
      { ...good('sale', 'brand'), price: 15200, compareAtPrice: 16000, showDiscountRate: true },
      { ...good('hidden-rate', 'brand'), price: 15200, compareAtPrice: 16000, showDiscountRate: false },
      good('plain', 'brand'),
    ];
    const cards = resolveHomeGoodsCards({ ips: [ip('brand')], goods }, goods.map((row) => row.id), 5);
    expect(cards.map((row) => [row.compareAtPrice, row.showDiscountRate])).toEqual([[16000, true], [16000, false], [null, undefined]]);
  });

  it('adds the public IP address, preferring the public slug and encoding the internal id otherwise', () => {
    const goods = [good('a', 'with-slug'), good('b', 'legacy ip'), good('c', 'unlisted')];
    const ips = [{ ...ip('with-slug'), publicSlug: 'hongsil-quest' }, ip('legacy ip')];
    const cards = resolveHomeGoodsCards({ ips, goods }, ['a', 'b', 'c'], 5);
    expect(cards.map((row) => row.ipHref)).toEqual(['/ip/hongsil-quest', '/ip/legacy%20ip', null]);
    expect(cards[2].brand).toBeNull();
  });
});

/* 2026-11-23 운영 홈 NEW ARRIVAL: 접수 시작 전 예약판매 굿즈가 재고 0(예약 옵션의 남은 물량)으로 읽혀 'SOLD OUT'으로 덮였다.
   카드 뷰모델은 옵션 예약 상태를 싣지 않으므로 서버가 상세와 같은 판정으로 문구를 채운다. */
describe('home goods card unavailable label', () => {
  const preorderSupply = (state: 'scheduled' | 'open', availableQty: number): GoodsVariantSupply => ({
    mode: 'preorder', availableQty, policyId: '11111111-1111-4111-8111-111111111111', policyRevision: 1, state,
    startsAt: '2026-12-02T02:00:00.000Z', endsAt: '2026-12-13T14:59:59.000Z', expectedShipDate: '2026-12-14',
    calculatedAt: state === 'scheduled' ? '2026-11-23T00:00:00.000Z' : '2026-12-03T00:00:00.000Z',
    nextChangeAt: state === 'scheduled' ? '2026-12-02T02:00:00.000Z' : '2026-12-13T14:59:59.000Z',
  });
  const option = (supply: GoodsVariantSupply | undefined, stockQty: number): GoodOption => ({
    id: 'o1', name: '겨울', code: 'W', price: 12000, stockQty, isDefault: true, attributes: {}, ...(supply ? { supply } : {}),
  });
  const goods: Good[] = [
    { ...good('scheduled', 'brand'), stock: 'soldout', stockQty: 0, options: [option(preorderSupply('scheduled', 0), 0)] },
    { ...good('open', 'brand'), stockQty: 30, options: [option(preorderSupply('open', 30), 30)] },
    { ...good('soldout', 'brand'), stock: 'soldout', stockQty: 0, options: [option(undefined, 0)] },
  ];

  it('fills 판매 예정 for a preorder before reception, a chip only once it opens, and nothing for a real sold-out', () => {
    const cards = resolveHomeGoodsCards({ ips: [ip('brand')], goods }, goods.map((row) => row.id), 5);
    expect(cards.map((row) => [row.id, row.soldOut, row.unavailableLabel, row.chips])).toEqual([
      ['scheduled', true, '판매 예정', []],
      ['open', false, undefined, [{ kind: 'preorder', label: '예약판매' }]],
      ['soldout', true, undefined, []],
    ]);
    expect(cards.map(homeCardUnavailableLabel)).toEqual(['판매 예정', null, null]);
  });

  it('falls back to the sale period for an old card view without the server label', () => {
    const salePeriod = { state: 'scheduled' as const, startsAt: '2026-10-14T00:00:00Z', endsAt: '2026-10-15T00:00:00Z', calculatedAt: '2026-10-13T00:00:00Z', nextChangeAt: '2026-10-14T00:00:00Z' };
    expect(homeCardUnavailableLabel({ soldOut: true, salePeriod })).toBe('판매 예정');
    expect(homeCardUnavailableLabel({ soldOut: true })).toBeNull();
  });
});

function ip(id: string, featured = false): Ip {
  return {
    id,
    title: `IP ${id}`,
    sub: '테스트',
    v: vertical,
    glyph: id.toUpperCase(),
    bg: `bg-${id}`,
    fans: 1000,
    goods: 1,
    cards: 1,
    featured,
    tagline: `${id} tagline`,
    synopsis: `${id} synopsis`,
  };
}

function good(id: string, ipId: string): Good {
  return {
    id,
    ip: ipId,
    name: `Good ${id}`,
    price: 12000,
    badge: null,
    stock: 'ok',
    stockQty: 10,
    img: `good-${id}`,
  };
}

function event(id: string, ipId: string | null): FandomEvent {
  return {
    id,
    ip: ipId,
    title: `Event ${id}`,
    mode: '오프라인',
    status: '예정',
    date: '6.30',
    loc: '서울',
    accent: '#2DE2FF',
    img: `event-${id}`,
  };
}

function post(id: string, ipName: string): CatalogPostPreview {
  return {
    id,
    user: `user-${id}`,
    ipName,
    avatar: '#2DE2FF',
    text: `${id} text`,
    likes: 10,
    comments: 2,
    time: '방금 전',
    tag: '후기',
  };
}

function catalog(overrides: Partial<CatalogSnapshot>): CatalogSnapshot {
  return {
    source: 'mock',
    verticals: [vertical],
    ips: [],
    goods: [],
    events: [],
    ...overrides,
  };
}

describe('getHomeSelectableIps', () => {
  it('returns featured IPs first and caps the picker at five entries', () => {
    const selectable = getHomeSelectableIps(catalog({
      ips: [
        ip('featured-1', true),
        ip('featured-2', true),
        ip('featured-3', true),
        ip('featured-4', true),
        ip('featured-5', true),
        ip('featured-6', true),
        ip('regular-1'),
      ],
    }));

    expect(selectable).toHaveLength(MAX_HOME_PICKER_IPS);
    expect(selectable.map((item) => item.id)).toEqual([
      'featured-1',
      'featured-2',
      'featured-3',
      'featured-4',
      'featured-5',
    ]);
  });

  it('falls back to the first five IPs when no featured IP exists', () => {
    const selectable = getHomeSelectableIps(catalog({
      ips: [ip('one'), ip('two'), ip('three'), ip('four'), ip('five'), ip('six')],
    }));

    expect(selectable.map((item) => item.id)).toEqual(['one', 'two', 'three', 'four', 'five']);
  });

  it('uses curated IP order, removes duplicates and missing IDs, and only then caps at five', () => {
    const selectable = getHomeSelectableIps(catalog({
      ips: [
        ip('one', true),
        ip('two'),
        ip('three'),
        ip('four'),
        ip('five'),
        ip('six'),
      ],
    }), ['missing', 'six', 'six', 'five', 'four', 'three', 'two', 'one']);

    expect(selectable.map((item) => item.id)).toEqual(['six', 'five', 'four', 'three', 'two']);
  });

  it('falls back to the first five catalog IPs for an explicit empty Supabase curation', () => {
    const selectable = getHomeSelectableIps(catalog({
      ips: [
        ip('regular-first'),
        ip('legacy-featured', true),
        ip('three'),
        ip('four'),
        ip('five'),
        ip('six'),
      ],
    }), []);

    expect(selectable.map((item) => item.id)).toEqual([
      'regular-first',
      'legacy-featured',
      'three',
      'four',
      'five',
    ]);
  });

  it('falls back to the first five catalog IPs when no curated ID exists in the catalog', () => {
    const selectable = getHomeSelectableIps(catalog({
      ips: [ip('regular-first'), ip('legacy-featured', true), ip('three')],
    }), ['missing', 'also-missing']);

    expect(selectable.map((item) => item.id)).toEqual(['regular-first', 'legacy-featured', 'three']);
  });

  it('keeps the legacy featured fallback only when curated IDs are undefined', () => {
    const snapshot = catalog({
      ips: [ip('regular-first'), ip('legacy-featured', true), ip('regular-last')],
    });

    expect(getHomeSelectableIps(snapshot, undefined).map((item) => item.id)).toEqual(['legacy-featured']);
    expect(getHomeSelectableIps(snapshot, []).map((item) => item.id)).toEqual([
      'regular-first',
      'legacy-featured',
      'regular-last',
    ]);
  });
});

describe('buildHomeIpWorld', () => {
  it('uses the first selectable IP as the default selection', () => {
    const world = buildHomeIpWorld(catalog({
      ips: [ip('featured-1', true), ip('featured-2', true), ip('regular-1')],
    }));

    expect(world.selectedIp?.id).toBe('featured-1');
    expect(world.selectableIps.map((item) => item.id)).toEqual(['featured-1', 'featured-2']);
  });

  it('derives representative goods and events from the selected IP only', () => {
    const world = buildHomeIpWorld(catalog({
      ips: [ip('hwasan', true), ip('lumen', true)],
      goods: [good('other-good', 'lumen'), good('selected-good', 'hwasan')],
      events: [event('global-event', null), event('other-event', 'lumen'), event('selected-event', 'hwasan')],
    }), 'hwasan', {
      hwasan: post('selected-post', 'IP hwasan'),
      lumen: post('other-post', 'IP lumen'),
    });

    expect(world.representativeGood?.id).toBe('selected-good');
    expect(world.representativeEvent?.id).toBe('selected-event');
    expect(world.representativePost?.id).toBe('selected-post');
  });

  it('recovers to the default IP when the requested selection is not available', () => {
    const world = buildHomeIpWorld(catalog({
      ips: [ip('featured-1', true), ip('featured-2', true)],
      goods: [good('default-good', 'featured-1'), good('other-good', 'featured-2')],
      events: [event('default-event', 'featured-1')],
    }), 'missing');

    expect(world.selectedIp?.id).toBe('featured-1');
    expect(world.representativeGood?.id).toBe('default-good');
  });

  it('uses null representative post when the selected IP has no preview', () => {
    const world = buildHomeIpWorld(catalog({
      ips: [ip('featured-1', true), ip('featured-2', true)],
    }), 'featured-2', {
      'featured-1': post('default-post', 'IP featured-1'),
    });

    expect(world.selectedIp?.id).toBe('featured-2');
    expect(world.representativePost).toBeNull();
  });
});

describe('prioritizeHomePostPreviews', () => {
  it('moves followed-IP previews first while preserving both groups order', () => {
    const previews = {
      hwasan: post('hwasan', 'IP hwasan'),
      lumen: post('lumen', 'IP lumen'),
      maple: post('maple', 'IP maple'),
    };

    expect(prioritizeHomePostPreviews(previews, new Set(['lumen', 'maple'])).map(([ipId]) => ipId)).toEqual([
      'lumen',
      'maple',
      'hwasan',
    ]);
  });

  it('keeps the existing order and excludes empty previews when there are no follows', () => {
    const previews = {
      hwasan: post('hwasan', 'IP hwasan'),
      empty: null,
      lumen: post('lumen', 'IP lumen'),
    };

    expect(prioritizeHomePostPreviews(previews, new Set()).map(([ipId]) => ipId)).toEqual(['hwasan', 'lumen']);
  });

  it('uses explicit selectable order for numeric-like IP IDs', () => {
    const previews = {
      '10': post('ten', 'IP ten'),
      '2': post('two', 'IP two'),
    };

    expect(
      prioritizeHomePostPreviews(previews, new Set(), ['10', '2']).map(([ipId]) => ipId),
    ).toEqual(['10', '2']);
  });
});

describe('커뮤니티 목적지 큐레이션 필터', () => {
  it('커뮤니티 경로만 목적지로 판정하고 파싱 불가 href는 안전하게 게이트한다', () => {
    expect(isCommunityDestination('/community')).toBe(true);
    expect(isCommunityDestination('/community?ip=rilakkuma')).toBe(true);
    expect(isCommunityDestination('/community/post/1')).toBe(true);
    expect(isCommunityDestination('/communityhub')).toBe(false);
    expect(isCommunityDestination('/shop')).toBe(false);
    expect(isCommunityDestination('%')).toBe(true);
  });

  it('히어로·에디터픽·상품밴드에서 커뮤니티 목적지만 걷어낸다', () => {
    const curation = {
      heroSlides: [
        { id: 'h1', title: '커뮤니티', subtitle: null, imageUrl: 'a', mobileImageUrl: null, href: '/community' },
        { id: 'h2', title: '쇼핑', subtitle: null, imageUrl: 'b', mobileImageUrl: null, href: '/shop' },
      ],
      editorPicks: [
        { id: 'p1', title: '팬덤', imageUrl: 'c', href: '/community?tag=notice' },
        { id: 'p2', title: '이벤트', imageUrl: 'd', href: '/events' },
      ],
      goodsBands: [
        { id: 'b1', title: '커뮤니티 밴드', href: '/community', goods: [] },
        { id: 'b2', title: '신상', href: '/shop/new', goods: [] },
      ],
      categoryBestTabs: [],
      popularTabs: [],
      benefitTiles: [],
    } as unknown as HomeCurationSnapshot;

    const filtered = withoutCommunityCurations(curation);

    expect(filtered.heroSlides.map((slide) => slide.href)).toEqual(['/shop']);
    expect(filtered.editorPicks.map((pick) => pick.href)).toEqual(['/events']);
    expect(filtered.goodsBands.map((band) => band.href)).toEqual(['/shop/new']);
  });
});

describe('홈 스트립 배너 게이트', () => {
  const base = { hero: null, announcement: null, featuredIpIds: [], heroSlides: [], editorPicks: [], goodsBands: [], categoryBestTabs: [], popularTabs: [], benefitTiles: [] };
  const strip = (href: string) => ({ id: 's1', title: '스트립', imageUrl: 'https://cdn.example/strip.webp', href });

  it('지운 화면·커뮤니티 목적지 스트립은 null로 걷어내고 나머지는 그대로 둔다', () => {
    const reward: HomeCurationSnapshot = { ...base, stripBanner: strip('/packs/season-1') };
    const community: HomeCurationSnapshot = { ...base, stripBanner: strip('/community?tag=notice') };
    const open: HomeCurationSnapshot = { ...base, stripBanner: strip('/events/summer') };
    expect(withoutRetiredCurations(reward).stripBanner).toBeNull();
    expect(withoutRetiredCurations(community).stripBanner).toEqual(community.stripBanner);
    expect(withoutCommunityCurations(community).stripBanner).toBeNull();
    expect(withoutCommunityCurations(reward).stripBanner).toEqual(reward.stripBanner);
    expect(withoutCommunityCurations(withoutRetiredCurations(open)).stripBanner).toEqual(open.stripBanner);
    expect(withoutRetiredCurations({ ...base, stripBanner: strip('http://[') }).stripBanner).toBeNull();
  });

  it('스트립이 없는 스냅샷에는 키를 만들지 않는다', () => {
    expect(withoutRetiredCurations(base)).not.toHaveProperty('stripBanner');
    expect(withoutCommunityCurations(base)).not.toHaveProperty('stripBanner');
    expect(withoutCommunityCurations({ ...base, stripBanner: null }).stripBanner).toBeNull();
  });
});

/* 개편 리뷰(review-c m2) — 점 조각 경로는 파서가 접어 `//외부호스트`가 된다. 정규화 뒤의 경로를 보고, `safeNextPath` 와 같은 규칙으로 맞춘다. */
describe('isSafeInternalLink', () => {
  it('keeps ordinary in-site links, including queries, hashes and dotted file names', () => {
    for (const link of ['/', '/shop', '/shop/new', '/shop?ip=maple&type=%ED%82%A4%EB%A7%81', '/events/e1#top', '/ip/maple-story',
      '/legal/terms.html', '/a/.hidden', '/a/..foo', '/shop?next=/../x', '/search?q=귀여운 상품', '/shop/%EA%B5%BF%EC%A6%88']) {
      expect(isSafeInternalLink(link), link).toBe(true);
    }
  });

  it('rejects dot segments that the URL parser folds into a scheme-relative `//host` (and the encoded forms)', () => {
    for (const link of ['/..//evil.example', '/.//evil.example', '/%2e%2e//evil.example', '/%2E%2E//evil.example', '/a/..//evil.example',
      '/.%2e//evil.example', '/%252e%252e//evil.example', '/a/./b', '/a/../b', '/a/..', '/a/.', '/a/%2e', '/%2e/x']) {
      expect(isSafeInternalLink(link), link).toBe(false);
    }
  });

  it('rejects protocol-relative, backslash, whitespace-in-path and control characters', () => {
    for (const link of ['//evil.example', '/%2F%2Fevil.example', '/\\evil.example', '/%5Cevil.example', '/a b', '/a\u00a0b', '/a\u3000b',
      '/a\tb', '/a\nb', 'https://evil.example', 'javascript:alert(1)', 'shop', '', '/%']) {
      expect(isSafeInternalLink(link), JSON.stringify(link)).toBe(false);
    }
  });
});

describe('home strip banner external links', () => {
  it('accepts only https addresses with a dotted host and printable ASCII', () => {
    for (const value of ['https://www.instagram.com/xsquare.kr/?hl=ko', 'https://pf.kakao.com/_CVlrn', 'https://ex-ample.co.kr:8443/a#b']) {
      expect(isSafeExternalLink(value), value).toBe(true);
    }
    for (const value of ['http://a.com/', 'https://a@b.com/', 'https://localhost/x', 'https://example.com/a b', 'https://example.com/한글',
      'https://example.com/a\\b', '/events', '//evil.example', 'javascript:alert(1)']) {
      expect(isSafeExternalLink(value), value).toBe(false);
    }
  });

  it('normalizes pasted addresses to the encoded form the database stores', () => {
    expect(normalizeExternalLink('  https://Example.com/새소식  ')).toBe('https://example.com/%EC%83%88%EC%86%8C%EC%8B%9D');
    expect(normalizeExternalLink('https://www.instagram.com')).toBe('https://www.instagram.com/');
    for (const value of ['http://example.com', 'https://user:pw@example.com/', 'https://example.com/\u202eevil', 'https://exa mple.com']) {
      expect(normalizeExternalLink(value), value).toBeNull();
    }
  });

  it('never treats an external address as a retired or community screen', () => {
    const curation: HomeCurationSnapshot = { hero: null, announcement: null, featuredIpIds: [], editorPicks: [], goodsBands: [], categoryBestTabs: [], popularTabs: [], benefitTiles: [], heroSlides: [],
      stripBanner: { id: 'strip', title: '소식', imageUrl: '/strip.webp', href: 'https://www.instagram.com/community/packs' } };
    expect(withoutCommunityCurations(withoutRetiredCurations(curation)).stripBanner).toEqual(curation.stripBanner);
    expect(isCommunityDestination('https://example.com/community')).toBe(false);
  });
});
