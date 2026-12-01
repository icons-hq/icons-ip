import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CATEGORY_MEGA_GROUPS,
  CATEGORY_SHEET_SHORTCUTS,
  FOOTER_COMMUNITY_STAFF_ITEMS,
  MEMBER_UTIL_ITEMS,
  MENU_SHEET_GROUPS,
  MOB_ITEMS,
  STOREFRONT_MENU_ITEMS,
  NAV_ACTIVE_ALIASES,
  NAV_ITEMS,
  UTIL_HELP_ITEM,
  UTIL_ITEMS,
  activeNavId,
  bulkPurchaseMailto,
  hrefFor,
  isActive,
  hidesSiteFooter,
  isAuthShellPath,
  isGoodDetailPath,
  isStandaloneShellPath,
} from './routes';
import { COMMUNITY_ENABLED } from './community-visibility';

describe('ticket routes', () => {
  it('maps and activates the protected my-tickets surface', () => {
    expect(hrefFor('tickets')).toBe('/tickets');
    expect(isActive('tickets', '/tickets')).toBe(true);
    expect(isActive('tickets', '/tickets/5cbcbfed-202d-4676-821a-7706398e57c0')).toBe(true);
  });
});

describe('account routes', () => {
  it('maps and activates the protected my hub', () => {
    expect(hrefFor('my')).toBe('/my');
    expect(isActive('my', '/my')).toBe(true);
    expect(isActive('my', '/my/preferences')).toBe(true);
    expect(isActive('my', '/settings')).toBe(false);
  });

  it('maps and activates the protected notification inbox and settings surface', () => {
    expect(hrefFor('notifications')).toBe('/notifications');
    expect(isActive('notifications', '/notifications')).toBe(true);
    expect(isActive('notifications', '/notifications/settings')).toBe(true);
    expect(isActive('notifications', '/settings')).toBe(false);
  });
});

describe('legal routes', () => {
  it('maps the three public legal notices', () => {
    expect(hrefFor('terms')).toBe('/legal/terms');
    expect(hrefFor('privacy')).toBe('/legal/privacy');
    expect(hrefFor('shipping')).toBe('/legal/shipping');
  });

  it('keeps legal notices outside the auth-only shell so guests can read them', () => {
    expect(isAuthShellPath('/legal/terms')).toBe(false);
  });
});

describe('isAuthShellPath', () => {
  it.each(['/update-password', '/account-suspended', '/manager-invitation'])('treats %s as an auth-only shell', (pathname) => {
    expect(isAuthShellPath(pathname)).toBe(true);
  });

  it('does not hide the product shell on normal routes', () => {
    expect(isAuthShellPath('/community')).toBe(false);
  });

  /* CH-13: 로그인·가입·재설정은 레퍼런스처럼 전역 헤더·푸터·모바일 탭바 안에서 연다. 모드는 쿼리라 경로는 하나다. */
  it('opens /login inside the global chrome', () => {
    expect(isAuthShellPath('/login')).toBe(false);
    expect(isStandaloneShellPath('/login')).toBe(false);
  });
});

describe('독립 경험 셸', () => {
  it.each(['/ip/aouad', '/ip/aouad/scene', '/games', '/games/hyosan-memories', '/admin/orders', '/update-password', '/account-suspended', '/manager-invitation'])('%s에는 공용 크롬을 겹치지 않는다', (pathname) => {
    expect(isStandaloneShellPath(pathname)).toBe(true);
  });
  it.each(['/ip', '/ip/aouad-other', '/ip/maplestory', '/games-guide', '/administrator', '/shop', '/login'])('%s의 공용 크롬은 유지한다', (pathname) => {
    expect(isStandaloneShellPath(pathname)).toBe(false);
  });
  it('온라인 팝업 하위의 전용 프레젠테이션 경로를 등록한다', () => {
    expect(hrefFor('aouadPopup')).toBe('/ip/aouad');
    expect(isActive('iphub', '/ip/aouad')).toBe(true);
  });
});

/* 1014-X36 "인증 화면 빼고 전부" — 푸터는 독립 경험(캠페인·게임)에도 남고, 인증 집중 셸과 어드민에서만 비운다. */
describe('푸터 숨김 범위', () => {
  it.each(['/update-password', '/account-suspended', '/manager-invitation', '/admin', '/admin/orders'])('%s에서는 푸터를 비운다', (pathname) => {
    expect(hidesSiteFooter(pathname)).toBe(true);
  });
  it.each(['/ip/aouad', '/ip/aouad/scene', '/games', '/games/hyosan-memories', '/login', '/', '/shop', '/legal/terms', '/administrator', '/games-guide'])('%s에는 푸터를 둔다', (pathname) => {
    expect(hidesSiteFooter(pathname)).toBe(false);
  });
  it('푸터를 비우는 경로는 모두 공용 크롬도 비우는 경로다', () => {
    for (const pathname of ['/update-password', '/account-suspended', '/manager-invitation', '/admin', '/admin/orders']) {
      expect(isStandaloneShellPath(pathname), pathname).toBe(true);
    }
  });
});

describe('White Catalog 내비게이션 경로', () => {
  it('카탈로그 진입 표면을 쇼핑 하위 경로로 건다', () => {
    expect(hrefFor('new')).toBe('/shop/new');
    expect(hrefFor('best')).toBe('/shop/best');
  });

  it('위시 표면을 건다', () => {
    expect(hrefFor('wish')).toBe('/my/wishlist');
  });

  /* 회사 소개(/about)는 2026-12-01에 홈으로 영구 이동했다(next.config.ts redirects, T7-F01). 경로 id를 남기면 이동하는 주소로 링크를 걸게 된다. */
  it('옮겨 간 회사 소개 경로 id는 두지 않는다 — 미등록 id는 홈 폴백이라 링크가 조용히 홈이 된다', () => {
    expect(hrefFor('about')).toBe('/');
    expect(activeNavId('/about', [{ id: 'about', label: '회사 소개' }])).toBeNull();
  });

  it('오프라인 팝업 예매와 캠페인 허브를 서로 다른 경로로 가른다', () => {
    /* CONTEXT.md에서 '오프라인 팝업'(예매)과 '이벤트'(캠페인 허브)는 별개 도메인이다.
       한쪽이 다른 쪽 경로로 폴백하면 두 표면이 다시 한 화면으로 합쳐진다. */
    expect(hrefFor('offlinePopups')).toBe('/offline-popups');
    expect(hrefFor('events')).toBe('/events');
    expect(isActive('offlinePopups', '/offline-popups/e100')).toBe(true);
    expect(isActive('events', '/offline-popups/e100')).toBe(false);
  });

  it.each(['wish', 'new', 'best', 'offlinePopups', 'aouadPopup'])('%s 링크는 실제 페이지 파일에 묶인다', (id) => {
    /* S2 셸이 이 링크들을 노출하고도 라우트가 없어 위시는 전 표면 프리페치 404를,
       NEW·BEST는 /shop/[goodId]에 잡힌 soft 404 화면을 만든 이력이 있다.
       동적 세그먼트 없는 경로만 넣는다 — 미등록 id는 hrefFor가 '/'로 폴백해
       app/page.tsx에 헛매칭되므로 폴백 여부부터 가른다. */
    const href = hrefFor(id);
    expect(href).not.toBe('/');
    const page = join(process.cwd(), 'app', ...href.split('/').filter(Boolean), 'page.tsx');
    expect(existsSync(page)).toBe(true);
  });
});

describe('내비게이션 항목 구성', () => {
  it('GNB는 계약된 항목을 순서대로 유지한다', () => {
    /* 커뮤니티만 임시 비공개 스위치 대상이라 기대를 분기한다 — 스위치를 되돌리면 이 테스트도
       손대지 않고 커뮤니티가 돌아온다(lib/community-visibility.ts). 앞 5개가 Figma GNB(NEW·BEST·카테고리·POP-UP·EVENT)다.
       카드팩('packs')은 2026-11-24 삭제한 퇴역 칸이라 저장 계약(STOREFRONT_MENU_ITEMS)에만 남고 GNB 목록에는 없다(ADR-0052). */
    expect(NAV_ITEMS.map((item) => item.id)).toEqual(
      COMMUNITY_ENABLED
        ? ['new', 'best', 'shop', 'popups', 'events', 'iphub', 'community', 'stories']
        : ['new', 'best', 'shop', 'popups', 'events', 'iphub', 'stories'],
    );
  });

  /* 새 기본 노출: Figma GNB 5개만 켜고 나머지(온라인 팝업·카드팩·커뮤니티·쇼핑스토리)는 숨긴다(MD-0035). 이름은 POP-UP·EVENT. */
  it('기본 노출은 NEW·BEST·카테고리·POP-UP·EVENT이고 항목 이름은 Figma를 따른다', () => {
    expect(STOREFRONT_MENU_ITEMS.filter((item) => item.defaultVisible).map((item) => `${item.id}:${item.label}`)).toEqual([
      'new:NEW', 'best:BEST', 'shop:카테고리', 'popups:POP-UP', 'events:EVENT',
    ]);
    expect(STOREFRONT_MENU_ITEMS.filter((item) => !item.defaultVisible).map((item) => item.id)).toEqual(['iphub', 'packs', 'community', 'stories']);
    /* 기본 GNB 계열 목록은 이름·id뿐이다 — 노출 필드가 다른 소비처(활성 판정·시트)로 새지 않는다. */
    for (const item of NAV_ITEMS) expect(Object.keys(item).sort()).toEqual(['id', 'label']);
  });

  /* 미등록 id는 hrefFor가 '/'로 폴백한다 — POP-UP 항목이 홈 링크로 둔갑하지 않게 경로를 계약으로 묶는다. 화면은 설계자 C의 WP가 만든다. */
  it('POP-UP 경로를 등록하고 고객센터 유틸 항목을 둔다', () => {
    expect(hrefFor('popups')).toBe('/popups');
    expect(hrefFor('events')).toBe('/events');
    expect(UTIL_HELP_ITEM).toEqual({ id: 'help', label: '고객센터' });
    expect(hrefFor(UTIL_HELP_ITEM.id)).toBe('/help');
  });

  it('커뮤니티 스위치가 GNB·메뉴시트 진입점을 한꺼번에 좌우한다(푸터에는 스태프 전용 한 곳뿐)', () => {
    const inMenuSheet = MENU_SHEET_GROUPS.some((group) => group.items.some((item) => item.id === 'community'));

    expect(NAV_ITEMS.some((item) => item.id === 'community')).toBe(COMMUNITY_ENABLED);
    expect(inMenuSheet).toBe(COMMUNITY_ENABLED);
    expect(FOOTER_COMMUNITY_STAFF_ITEMS.map((item) => item.id)).toEqual(['community']);
    /* 경로 등록은 스위치와 무관하게 유지한다 — 지우면 hrefFor가 '/'로 폴백한다. */
    expect(hrefFor('community')).toBe('/community');
  });

  it('모바일 탭은 홈을 가운데 둔 5개 항목이다', () => {
    expect(MOB_ITEMS.map((item) => item.id)).toEqual(['menu', 'shop', 'home', 'wish', 'my']);
    expect(MOB_ITEMS[2].id).toBe('home');
  });

  it('유틸 항목은 주문조회와 알림함이다', () => {
    expect(UTIL_ITEMS.map((item) => item.id)).toEqual(['orders', 'notifications']);
  });

  /* MY-13: 데스크톱 위시 진입은 회원 전용 유틸 링크다. 운영 저장 내비(고정 8개)에 섞으면 저장된 설정이
     개수 불일치로 통째로 무시되므로 STOREFRONT_MENU_ITEMS 밖에 둔다. */
  it('회원 전용 유틸 항목은 위시리스트 하나이고 저장 내비 목록에 섞지 않는다', () => {
    expect(MEMBER_UTIL_ITEMS).toEqual([{ id: 'wish', label: '위시리스트' }]);
    expect(hrefFor('wish')).toBe('/my/wishlist');
    expect(STOREFRONT_MENU_ITEMS.map((item) => item.id)).not.toContain('wish');
    expect(STOREFRONT_MENU_ITEMS).toHaveLength(9);
  });
});

describe('내비게이션 경로 등록 계약', () => {
  /* 미등록 id는 hrefFor가 '/'로 삼켜서 항목 전체가 홈 링크로 둔갑한다. 침묵하는 실패라 계약으로 막는다. */
  const routedItems = [...NAV_ITEMS, ...UTIL_ITEMS, ...MOB_ITEMS].filter((item) => item.id !== 'menu');

  it.each(routedItems.map((item) => [item.id] as const))('%s 항목이 홈 폴백이 아닌 경로로 해석된다', (id) => {
    const href = hrefFor(id);

    expect(href.startsWith('/')).toBe(true);
    /* 'home'만 '/'가 정답이다. */
    if (id !== 'home') expect(href).not.toBe('/');
  });

  it('메뉴 탭은 목적지가 없어 홈으로 폴백된다', () => {
    expect(hrefFor('menu')).toBe('/');
  });
});

describe('푸터·메뉴 경로 등록 계약', () => {
  /* GNB와 같은 함정을 공유한다 — 미등록 id 하나가 '/'로 폴백해 항목 전체가 홈 링크로 둔갑한다.
     푸터·메가메뉴·시트는 링크만 있고 활성 표시가 없어 눈으로는 더 안 보인다. */
  const groupedItems = [...CATEGORY_MEGA_GROUPS, ...MENU_SHEET_GROUPS, CATEGORY_SHEET_SHORTCUTS].flatMap((group) => group.items);
  const routedItems = [
    ...groupedItems,
    ...FOOTER_COMMUNITY_STAFF_ITEMS,
  ];

  it.each([...new Set(routedItems.map((item) => item.id))].map((id) => [id] as const))(
    '%s 항목이 홈 폴백이 아닌 경로로 해석된다',
    (id) => {
      const href = hrefFor(id);

      expect(href.startsWith('/')).toBe(true);
      /* 이 상수들에는 홈('home') 항목이 없다 — '/'는 전부 폴백이다. */
      expect(href).not.toBe('/');
    },
  );

  it('그룹은 제목과 항목을 비우지 않는다', () => {
    for (const group of [...CATEGORY_MEGA_GROUPS, ...MENU_SHEET_GROUPS, CATEGORY_SHEET_SHORTCUTS]) {
      expect(group.heading.length).toBeGreaterThan(0);
      expect(group.items.length).toBeGreaterThan(0);
    }
  });
});

describe('isGoodDetailPath', () => {
  it.each(['/shop/g3', '/shop/demo-rilakkuma-keycap-trio', '/shop/newbie', '/shop/best-seller'])('%s는 상품 상세다', (pathname) => {
    expect(isGoodDetailPath(pathname)).toBe(true);
  });

  it.each(['/shop', '/shop/', '/shop/new', '/shop/best', '/shop/g3/reviews', '/shops/g3', '/'])('%s는 상품 상세가 아니다', (pathname) => {
    expect(isGoodDetailPath(pathname)).toBe(false);
  });
});

describe('activeNavId', () => {
  it('하위 경로에서 상위 카테고리가 아니라 가장 특정한 항목을 고른다', () => {
    expect(activeNavId('/shop/new')).toBe('new');
    expect(activeNavId('/shop/best')).toBe('best');
  });

  it('카테고리 목록에서는 카테고리를 고른다', () => {
    expect(activeNavId('/shop')).toBe('shop');
  });

  /* X SQUARE GNB: POP-UP은 /popups와 오프라인 팝업 예매 도메인(/offline-popups, 활성 별칭), EVENT는 /events 아래에서 켜진다. */
  it('POP-UP은 /popups·/offline-popups 하위에서, EVENT는 /events 하위에서 현재 위치다', () => {
    expect(NAV_ACTIVE_ALIASES).toEqual({ popups: ['/offline-popups'] });
    for (const pathname of ['/popups', '/popups/seongsu', '/offline-popups', '/offline-popups/seongsu']) expect(activeNavId(pathname), pathname).toBe('popups');
    for (const pathname of ['/events', '/events/fall-drop']) expect(activeNavId(pathname), pathname).toBe('events');
    /* 별칭은 접두 경계를 지킨다 — 이름이 비슷한 다른 경로를 켜지 않는다. */
    expect(activeNavId('/offline-popups-archive')).toBeNull();
    expect(activeNavId('/popups-archive')).toBeNull();
    /* 별칭이 있어도 가장 길게 맞는 항목 하나만 고른다. */
    expect(activeNavId('/shop/new')).toBe('new');
  });

  it('활성 별칭은 운영 메뉴로 항목이 빠지면 따라 빠진다', () => {
    expect(activeNavId('/offline-popups', NAV_ITEMS.filter((item) => item.id !== 'popups'))).toBeNull();
  });

  /* CH-12: 굿즈 상세는 어떤 1차 내비의 목록도 아니다 — '/shop' 접두가 맞아도 카테고리를 켜지 않는다(레퍼런스 실측). */
  it('상품 상세에서는 아무 항목도 고르지 않는다', () => {
    expect(activeNavId('/shop/g3')).toBeNull();
    expect(activeNavId('/shop/g3', MOB_ITEMS)).toBeNull();
    expect(activeNavId('/shop/new')).toBe('new');
    expect(activeNavId('/shop/best')).toBe('best');
  });

  it('GNB에 홈이 없으므로 루트에서는 아무것도 고르지 않는다', () => {
    expect(activeNavId('/')).toBeNull();
  });

  it('모바일 탭 기준으로는 루트에서 홈을 고른다', () => {
    expect(activeNavId('/', MOB_ITEMS)).toBe('home');
  });

  it('경로 없는 메뉴 탭이 홈을 가로채지 않는다', () => {
    expect(activeNavId('/', [{ id: 'menu', label: '메뉴' }])).toBeNull();
  });

  it('위시 경로에서 마이가 아니라 위시를 고른다', () => {
    expect(activeNavId('/my/wishlist', MOB_ITEMS)).toBe('wish');
    expect(activeNavId('/my', MOB_ITEMS)).toBe('my');
  });

  it('매칭이 없으면 null을 돌려준다', () => {
    expect(activeNavId('/legal/terms')).toBeNull();
  });
});

/* 카드팩·바인더·굿즈 마켓·카드 트레이드 화면은 2026-11-24 일반 쇼핑몰 전환으로 지웠다(ADR-0052). */
describe('지운 카드·거래 화면 진입점', () => {
  it('메뉴·푸터 어디에도 지운 화면 항목이 없고 라우트 파일도 없다', () => {
    const removed = ['packs', 'binder', 'market', 'exchange'];
    const items = [...CATEGORY_MEGA_GROUPS, ...MENU_SHEET_GROUPS, CATEGORY_SHEET_SHORTCUTS].flatMap((group) => group.items);
    for (const id of removed) {
      expect(items.some((item) => item.id === id), id).toBe(false);
      expect(existsSync(join(process.cwd(), 'app', id, 'page.tsx')), id).toBe(false);
    }
    /* 경로 표에도 없다 — 부르면 홈 폴백이다. */
    for (const id of removed) expect(hrefFor(id), id).toBe('/');
  });
});

describe('푸터 대량구매 mailto', () => {
  /* 문의 게시판이 생기기 전까지 대표 이메일로 연다. 값은 어드민 사업자 정보 설정이고, 형식이 아니면 죽은 링크를 만들지 않는다. */
  it('이메일이 있으면 제목을 인코딩한 mailto 를, 비었거나 형식이 아니면 null 을 돌려준다', () => {
    expect(bulkPurchaseMailto('bulk@example.test')).toBe(`mailto:bulk@example.test?subject=${encodeURIComponent('[대량구매 문의]')}`);
    expect(bulkPurchaseMailto('  bulk@example.test  ')).toBe(`mailto:bulk@example.test?subject=${encodeURIComponent('[대량구매 문의]')}`);
    for (const email of ['', '   ', 'no-at-sign', 'a b@example.test', '<a@b.test>', 'a@b.test?bcc=x@y.test z', 'a@b.test?bcc=x', 'a@b.test,c@d.test', 'a@b.test&cc=x']) expect(bulkPurchaseMailto(email), email).toBeNull();
  });
});
