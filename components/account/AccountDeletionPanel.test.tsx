import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  INQUIRY_WITHDRAWAL_SCOPE,
  MEMBER_WITHDRAWAL_REASONS,
  UNAVAILABLE_MEMBER_WITHDRAWAL_PRESENTATION,
  type MemberWithdrawalPresentation,
} from '@/lib/account-deletion';
import {
  ACCOUNT_DELETION_INQUIRY_HREF,
  ACCOUNT_DELETION_REAUTH_HREF,
  AccountDeletionPanel,
} from './AccountDeletionPanel';

interface MockActionState {
  error?: string;
  message?: string;
  reauth?: boolean;
  presentation?: MemberWithdrawalPresentation;
}

const mocks = vi.hoisted(() => ({
  cancelAction: vi.fn(),
  cancelPending: false,
  cancelState: {} as MockActionState,
  cancelSubmit: vi.fn(),
  requestAction: vi.fn(),
  requestPending: false,
  requestState: {} as MockActionState,
  requestSubmit: vi.fn(),
}));

vi.mock('@/app/settings/actions', () => ({
  cancelMemberWithdrawalAction: mocks.cancelAction,
  requestMemberWithdrawalAction: mocks.requestAction,
}));
vi.mock('react', async () => {
  const actual = await vi.importActual<typeof import('react')>('react');
  return {
    ...actual,
    /* 신청·철회 두 폼이 각자 useActionState를 쓴다 — 액션 함수로 가려 각각의 상태를 꽂는다. */
    useActionState: (action: unknown) => {
      if (action === mocks.requestAction) return [mocks.requestState, mocks.requestSubmit, mocks.requestPending];
      if (action === mocks.cancelAction) return [mocks.cancelState, mocks.cancelSubmit, mocks.cancelPending];
      throw new Error('Unexpected account deletion action');
    },
  };
});

const REQUEST_KEY = '123e4567-e89b-42d3-a456-426614174000';
const REQUESTED_AT = '2026-12-02T01:00:00.000Z';
const SCHEDULED_FOR = '2027-01-01T01:00:00.000Z';

/** 신청 전·최근 로그인·막는 것 없음 — 신청 폼이 보이는 기본 상태. */
const NONE: MemberWithdrawalPresentation = {
  available: true,
  state: 'none',
  recentAuth: true,
  requestBlockers: [],
  pendingBlockers: [],
  losses: { storeCredit: 0, coupons: 0, coins: 0 },
  requestedAt: null,
  scheduledFor: null,
  due: false,
};

const SCHEDULED: MemberWithdrawalPresentation = { ...NONE, state: 'scheduled', requestedAt: REQUESTED_AT, scheduledFor: SCHEDULED_FOR };

function render(presentation: Partial<MemberWithdrawalPresentation> = {}) {
  return renderToStaticMarkup(
    <AccountDeletionPanel presentation={{ ...NONE, ...presentation }} requestKey={REQUEST_KEY} />,
  );
}

const formCount = (html: string) => (html.match(/<form /g) ?? []).length;
const fieldNames = (html: string) => [...html.matchAll(/<input[^>]*\sname="([^"]+)"/g)].map(([, name]) => name);

beforeEach(() => {
  mocks.cancelPending = false;
  mocks.cancelState = {};
  mocks.requestPending = false;
  mocks.requestState = {};
});

describe('AccountDeletionPanel · 읽지 못했을 때', () => {
  const html = () => render(UNAVAILABLE_MEMBER_WITHDRAWAL_PRESENTATION);

  it('신청 화면을 쓸 수 없다고 말하고 계정 유형 1:1 문의로 잇는다', () => {
    expect(html()).toContain('지금은 탈퇴 신청 화면을 불러오지 못했어요');
    expect(html()).toContain('1:1 문의로 탈퇴 요청하기');
    expect(html()).toContain(`href="${ACCOUNT_DELETION_INQUIRY_HREF}"`);
    expect(ACCOUNT_DELETION_INQUIRY_HREF).toBe('/my/inquiries/new?category=account');
  });

  it('신청·철회 폼도 안내 목록도 그리지 않는다', () => {
    const rendered = html();

    expect(formCount(rendered)).toBe(0);
    expect(rendered).not.toContain('name="requestKey"');
    expect(rendered).not.toContain('탈퇴 철회');
    expect(rendered).not.toContain('account-deletion-facts');
    expect(rendered).toContain('<h2 class="account-deletion-title">회원 탈퇴</h2>');
  });
});

describe('AccountDeletionPanel · 신청 전', () => {
  it('유예·철회·광고 동의 철회·재가입 제한·보관 기간을 신청 전에 알린다', () => {
    const html = render();

    expect(html).toContain('data-member-withdrawal="none"');
    expect(html).toContain('신청하면 30일 뒤에 탈퇴가 처리되고, 그 전까지는 언제든 철회할 수 있어요');
    expect(html).toContain('기다리는 동안 새로 주문할 수는 없지만');
    expect(html).toContain('진행 중인 주문이 있으면 모두 끝난 뒤 처리돼요');
    expect(html).toContain('신청하면 광고성 정보 수신 동의는 바로 철회돼요');
    expect(html).toContain('처리되면 이 계정으로 다시 로그인할 수 없고');
    expect(html).toContain(`${INQUIRY_WITHDRAWAL_SCOPE.posts}은 지워지지 않고 작성자가 ‘${INQUIRY_WITHDRAWAL_SCOPE.anonymizedName}’으로 보여요`);
    expect(html).toContain('지우고 싶은 리뷰는 신청 전에 직접 삭제해 주세요');
    expect(html).toContain('관련 법에 따라 주문·결제·환불·티켓 거래 기록은 5년, 1:1 문의·상품 문의 기록은 3년 동안 따로 보관한 뒤 파기하고');
    expect(html).toContain('탈퇴 처리 뒤 1년 동안은 같은 이메일이나 같은 소셜 계정으로 다시 가입할 수 없어요');
  });

  it('30일을 기다리지 않고 바로 탈퇴하려면 1:1 문의로 요청하라고 잇는다', () => {
    const html = render();

    expect(html).toContain('바로 탈퇴하려면 <a href="/my/inquiries/new?category=account">1:1 문의</a>로 요청해 주세요');
  });

  it('신청 폼은 서버가 준 신청 키·선택 사유·확인 체크·제출 버튼 하나뿐이고 회원 식별자를 싣지 않는다', () => {
    const html = render();

    expect(formCount(html)).toBe(1);
    const key = html.match(/<input[^>]*name="requestKey"[^>]*>/)?.[0];
    expect(key).toContain('type="hidden"');
    expect(key).toContain(`value="${REQUEST_KEY}"`);
    expect(new Set(fieldNames(html))).toEqual(new Set(['requestKey', 'reason', 'confirmed']));
    expect(html).not.toContain('name="userId"');
    expect(html).not.toContain('type="password"');
    expect(html).toContain('account-deletion-submit');
    expect(html).toMatch(/<button class="wc-btn account-deletion-submit" type="submit">탈퇴 신청<\/button>/);
  });

  it('탈퇴 사유는 선택이라 라디오 여덟 개 어느 것에도 required나 checked가 없다', () => {
    const html = render();
    const radios = [...html.matchAll(/<input[^>]*name="reason"[^>]*>/g)].map(([tag]) => tag);

    expect(html).toContain('<legend>떠나시는 이유를 알려 주세요(선택)</legend>');
    expect(radios).toHaveLength(MEMBER_WITHDRAWAL_REASONS.length);
    expect(radios.map((tag) => tag.match(/value="([^"]+)"/)?.[1])).toEqual(MEMBER_WITHDRAWAL_REASONS.map((reason) => reason.code));
    for (const tag of radios) {
      expect(tag).toContain('type="radio"');
      expect(tag).not.toContain('required');
      expect(tag).not.toContain('checked');
    }
    for (const reason of MEMBER_WITHDRAWAL_REASONS) expect(html).toContain(` ${reason.label}</label>`);
  });

  it('안내를 확인했다는 체크는 필수이고 값은 액션이 읽는 yes다', () => {
    const html = render();
    const confirm = html.match(/<input[^>]*name="confirmed"[^>]*>/)?.[0];

    expect(confirm).toContain('type="checkbox"');
    expect(confirm).toContain('required=""');
    expect(confirm).toContain('value="yes"');
    expect(confirm).not.toContain('checked');
    expect(html).toContain('위 안내를 확인했');
  });

  it('신청하는 중에는 제출 버튼을 잠그고 문구를 바꾼다', () => {
    mocks.requestPending = true;
    const html = render();

    expect(html).toMatch(/<button class="wc-btn account-deletion-submit" disabled="" type="submit">신청 중<\/button>/);
  });

  describe('잃는 것', () => {
    it('0이 아닌 것만 이름과 함께 말한다', () => {
      expect(render({ losses: { storeCredit: 12_500, coupons: 3, coins: 40 } })).toContain(
        '탈퇴가 처리되면 지금 가진 적립금 12,500원 · 쿠폰 3장 · 출석 코인 40개은 사라지고 다시 쓸 수 없어요.',
      );
      expect(render({ losses: { storeCredit: 0, coupons: 2, coins: 0 } })).toContain('지금 가진 쿠폰 2장은 사라지고');
      expect(render({ losses: { storeCredit: 0, coupons: 2, coins: 0 } })).not.toMatch(/적립금 \d|출석 코인 \d/);
      expect(render({ losses: { storeCredit: 1_234_567, coupons: 0, coins: 0 } })).toContain('적립금 1,234,567원');
    });

    it('잃는 것이 없으면 그 줄을 그리지 않는다', () => {
      expect(render()).not.toContain('탈퇴가 처리되면 지금 가진');
    });
  });

  describe('신청을 막는 항목(운영 권한·정기배송)', () => {
    const requestBlockers = [
      { code: 'subscription_active' as const, count: 1, path: '/my/subscriptions' as const },
      { code: 'staff_handover' as const, count: 1, path: '/settings' as const },
    ];

    it('먼저 정리할 항목을 해소 경로 링크와 함께 보이고 신청 폼은 그리지 않는다', () => {
      const html = render({ requestBlockers });

      expect(html).toContain('탈퇴를 신청하기 전에 아래 항목을 먼저 정리해 주세요.');
      expect(html).toContain('<a href="/my/subscriptions">정기배송 해지 1건</a>');
      expect(html).toContain('<a href="/settings">운영 권한 인계 1건</a>');
      expect(formCount(html)).toBe(0);
      expect(html).not.toContain('name="requestKey"');
      expect(html).not.toContain('다시 로그인하고 탈퇴 신청하기');
    });

    it('신청을 막는 항목이 있으면 진행 중 거래 안내보다 먼저 보이고 그 안내는 그리지 않는다', () => {
      const html = render({ requestBlockers, pendingBlockers: [{ code: 'active_order', count: 2, path: '/orders' }] });

      expect(html).toContain('먼저 정리해 주세요');
      expect(html).not.toContain('진행 중인 거래는 신청 뒤에도 그대로 진행되고');
      expect(html).not.toContain('진행 중인 상품 주문 2건');
    });

    it('건수는 천 단위로 끊어 보인다', () => {
      const html = render({ requestBlockers: [{ code: 'billing_card_cleanup', count: 1_200, path: '/my/subscriptions' }] });

      expect(html).toContain('정기결제 카드 해지 1,200건');
    });
  });

  describe('진행 중인 거래(신청은 막지 않는다)', () => {
    const pendingBlockers = [
      { code: 'active_order' as const, count: 2, path: '/orders' as const },
      { code: 'active_ticket' as const, count: 1, path: '/tickets' as const },
    ];

    it('신청 뒤에도 그대로 진행되고 끝난 뒤 처리된다고 말하며 신청 폼은 그대로 둔다', () => {
      const html = render({ pendingBlockers });

      expect(html).toContain('진행 중인 거래는 신청 뒤에도 그대로 진행되고, 모두 끝난 뒤 탈퇴가 처리돼요.');
      expect(html).toContain('<a href="/orders">진행 중인 상품 주문 2건</a>');
      expect(html).toContain('<a href="/tickets">이용 전 티켓 1건</a>');
      expect(html).not.toContain('먼저 정리해 주세요');
      expect(formCount(html)).toBe(1);
      expect(html).toContain('name="requestKey"');
    });

    it('거래가 없으면 그 안내를 그리지 않는다', () => {
      expect(render()).not.toContain('account-deletion-blockers');
    });
  });

  describe('최근 로그인이 필요할 때', () => {
    it('폼 대신 다시 로그인하고 돌아오는 링크를 보인다', () => {
      const html = render({ recentAuth: false });

      expect(html).toContain('안전을 위해 다시 로그인한 뒤 신청할 수 있어요.');
      expect(html).toContain('href="/login?next=%2Fsettings%2Fdelete-account&amp;reauth=1"');
      expect(ACCOUNT_DELETION_REAUTH_HREF).toBe('/login?next=%2Fsettings%2Fdelete-account&reauth=1');
      expect(html).toContain('다시 로그인하고 탈퇴 신청하기');
      expect(formCount(html)).toBe(0);
      expect(html).not.toContain('name="requestKey"');
    });

    it('신청이 오래된 세션으로 거절되면(reauth) 로그인한 것으로 보였더라도 폼을 걷고 링크를 보인다', () => {
      mocks.requestState = { error: '안전을 위해 다시 로그인한 뒤 탈퇴를 신청해 주세요.', reauth: true };
      const html = render();

      expect(formCount(html)).toBe(0);
      expect(html).toContain('다시 로그인하고 탈퇴 신청하기');
      expect(html).toContain('role="alert"');
      expect(html).toContain('안전을 위해 다시 로그인한 뒤 탈퇴를 신청해 주세요.');
      /* 오류 상자 안에도 다시 로그인하기 링크가 있다. */
      expect(html).toContain('<a href="/login?next=%2Fsettings%2Fdelete-account&amp;reauth=1">다시 로그인하기</a>');
    });
  });

  describe('신청 결과 안내', () => {
    it('오류는 alert로 알리고 폼은 그대로 둔다(reauth가 아니면 로그인 링크를 더하지 않는다)', () => {
      mocks.requestState = { error: '먼저 정리해야 할 항목이 있어요. 아래 안내를 확인해 주세요.' };
      const html = render();

      expect(html).toContain('<div class="account-deletion-feedback account-deletion-feedback--error" role="alert">먼저 정리해야 할 항목이 있어요. 아래 안내를 확인해 주세요.</div>');
      expect(html).not.toContain('다시 로그인하기');
      expect(formCount(html)).toBe(1);
    });

    /* 신청 액션은 화면 경로를 다시 검증하고 서버가 새 상태(예정)로 다시 그린다 — 패널은 그 상태만 따르고 접수 결과는 예정 화면의 상태 상자가 말한다. */
    it('신청이 접수돼 서버가 예정 상태를 내려주면 신청 폼 대신 처리 예정일과 철회 버튼을 보인다', () => {
      const html = render(SCHEDULED);

      expect(html).toContain('data-member-withdrawal="scheduled"');
      expect(html).toContain('탈퇴 신청이 접수됐어요. 2027년 1월 1일에 탈퇴가 처리돼요.');
      expect(html).toContain('탈퇴 철회');
      expect(html).not.toContain('name="requestKey"');
      expect(html).not.toContain('name="confirmed"');
      expect(formCount(html)).toBe(1);
    });

    it('접수 결과 메시지는 예정 화면의 상태 상자 하나로 말하고 같은 말을 한 번 더 그리지 않는다', () => {
      mocks.requestState = {
        message: '탈퇴 신청을 접수했어요. 2027년 1월 1일에 탈퇴가 처리돼요.',
        presentation: SCHEDULED,
      };
      const html = render(SCHEDULED);

      expect(html.match(/role="status"/g)).toHaveLength(1);
      expect(html).not.toContain('탈퇴 신청을 접수했어요');
      expect(html).toContain('탈퇴 신청이 접수됐어요. 2027년 1월 1일에 탈퇴가 처리돼요.');
    });
  });
});

describe('AccountDeletionPanel · 신청한 뒤(처리 예정)', () => {
  it('처리 예정일을 한국 날짜로 보이고 처리일 전 철회·주문 제한·광고 동의를 알린다', () => {
    const html = render(SCHEDULED);

    expect(html).toContain('data-member-withdrawal="scheduled"');
    expect(html).toContain('<div class="account-deletion-feedback account-deletion-feedback--processing" role="status">탈퇴 신청이 접수됐어요. 2027년 1월 1일에 탈퇴가 처리돼요.</div>');
    expect(html).toContain('처리일 전까지 언제든 철회할 수 있어요. 철회하면 지금처럼 이용할 수 있어요.');
    expect(html).toContain('새로 주문할 수는 없지만, 이미 한 주문의 배송 조회·취소·반품·교환과 1:1 문의는 그대로 이용할 수 있어요');
    expect(html).toContain('광고성 정보 수신 동의는 신청할 때 철회됐어요');
  });

  it('철회 폼 하나만 그리고 신청 폼의 필드는 그리지 않는다', () => {
    const html = render(SCHEDULED);

    expect(formCount(html)).toBe(1);
    expect(html).toMatch(/<button class="wc-btn primary" type="submit">탈퇴 철회<\/button>/);
    expect(fieldNames(html)).toEqual([]);
    expect(html).not.toContain('name="requestKey"');
    expect(html).not.toContain('name="reason"');
    expect(html).not.toContain('name="confirmed"');
    expect(html).not.toContain('탈퇴 신청</button>');
  });

  it('신청한 회원에게는 신청 전 안내(30일 뒤 처리 등)를 다시 그리지 않는다', () => {
    const html = render(SCHEDULED);

    expect(html).not.toContain('신청하면 30일 뒤에');
    expect(html).not.toContain('탈퇴를 신청하기 전에');
    expect(html).not.toContain('다시 로그인하고 탈퇴 신청하기');
  });

  it('처리를 기다리게 하는 진행 중 거래를 해소 경로 링크와 함께 보인다', () => {
    const html = render({ ...SCHEDULED, pendingBlockers: [{ code: 'active_order', count: 2, path: '/orders' }, { code: 'active_received_gift', count: 1, path: '/gifts' }] });

    expect(html).toContain('아래 거래가 모두 끝난 뒤 탈퇴가 처리돼요.');
    expect(html).toContain('<a href="/orders">진행 중인 상품 주문 2건</a>');
    expect(html).toContain('<a href="/gifts">받은 선물의 배송·취소 처리 1건</a>');
  });

  it('기다리는 거래가 없으면 그 안내를 그리지 않는다', () => {
    expect(render(SCHEDULED)).not.toContain('account-deletion-blockers');
  });

  it('처리 예정일이 지났는데 거래가 남아 있으면 날짜 대신 거래가 끝나길 기다리는 중이라고 말한다', () => {
    const html = render({ ...SCHEDULED, due: true, pendingBlockers: [{ code: 'active_order', count: 1, path: '/orders' }] });

    expect(html).toContain('탈퇴 신청 기간이 지났어요. 아래 진행 중인 거래가 끝나면 바로 탈퇴가 처리돼요.');
    expect(html).not.toContain('2027년 1월 1일에 탈퇴가 처리돼요');
    expect(html).toContain('진행 중인 상품 주문 1건');
  });

  it('처리 예정일이 지났어도 기다리는 거래가 없으면 일반 접수 안내 그대로다(곧 처리된다)', () => {
    const html = render({ ...SCHEDULED, due: true });

    expect(html).toContain('탈퇴 신청이 접수됐어요. 2027년 1월 1일에 탈퇴가 처리돼요.');
    expect(html).not.toContain('탈퇴 신청 기간이 지났어요');
  });

  it('UTC로는 전날 밤인 예정 시각도 한국 날짜로 보인다', () => {
    expect(render({ ...SCHEDULED, scheduledFor: '2026-12-31T15:30:00.000Z' })).toContain('2027년 1월 1일에 탈퇴가 처리돼요');
  });

  it('철회하는 중에는 버튼을 잠그고 문구를 바꾼다', () => {
    mocks.cancelPending = true;

    expect(render(SCHEDULED)).toMatch(/<button class="wc-btn primary" disabled="" type="submit">철회 중<\/button>/);
  });

  it('철회에 실패하면 alert로 알리고 철회 버튼은 그대로 둔다', () => {
    mocks.cancelState = { error: '철회할 탈퇴 신청이 없어요. 화면을 새로고침해 주세요.' };
    const html = render(SCHEDULED);

    expect(html).toContain('role="alert">철회할 탈퇴 신청이 없어요. 화면을 새로고침해 주세요.</div>');
    expect(html).toContain('탈퇴 철회</button>');
  });

  it('철회 성공 메시지는 예정 화면이 아니라 서버가 다시 그린 신청 화면 맨 위에 남는다', () => {
    mocks.cancelState = {
      message: '탈퇴 신청을 철회했어요. 광고성 정보를 받으려면 설정의 마케팅 정보 수신 동의에서 다시 동의해 주세요.',
      presentation: NONE,
    };

    /* 서버가 철회를 반영해 신청 전 상태로 다시 그린 뒤. */
    const after = render(NONE);
    expect(after).toContain('data-member-withdrawal="none"');
    expect(after).toContain('<div class="account-deletion-feedback account-deletion-feedback--success" role="status">탈퇴 신청을 철회했어요.');
    expect(after.indexOf('탈퇴 신청을 철회했어요.')).toBeLessThan(after.indexOf('account-deletion-facts'));
    /* 다시 신청할 수 있도록 폼은 그대로다. */
    expect(after).toContain('name="requestKey"');
    expect(formCount(after)).toBe(1);

    /* 아직 예정 상태로 그려진 순간에는 철회 결과를 그리지 않는다(서버 상태만 따른다). */
    expect(render(SCHEDULED)).not.toContain('탈퇴 신청을 철회했어요.');
  });

  it('철회 메시지가 없으면 신청 화면 맨 위에 성공 상자를 그리지 않는다', () => {
    expect(render(NONE)).not.toContain('account-deletion-feedback--success');
  });

  it('철회 오류는 신청 화면에는 그리지 않고 예정 화면(철회 버튼 곁)에만 그린다', () => {
    mocks.cancelState = { error: '철회할 탈퇴 신청이 없어요. 화면을 새로고침해 주세요.' };

    expect(render(SCHEDULED)).toContain('철회할 탈퇴 신청이 없어요');
    expect(render(NONE)).not.toContain('철회할 탈퇴 신청이 없어요');
  });
});

describe('AccountDeletionPanel · 공통', () => {
  it('접근성·표면 클래스: 의미 있는 계정 표면 클래스를 쓰고 옛 어두운 토큰은 쓰지 않는다', () => {
    for (const html of [render(), render(SCHEDULED), render(UNAVAILABLE_MEMBER_WITHDRAWAL_PRESENTATION)]) {
      expect(html).toContain('<section class="account-deletion-panel col">');
      expect(html).toContain('<h2 class="account-deletion-title">회원 탈퇴</h2>');
      expect(html).not.toContain('rgba(21,17,42');
      expect(html).not.toContain('#FFD08A');
      expect(html).not.toContain('var(--pink)');
    }
    expect(render()).toContain('<fieldset class="account-deletion-reasons">');
  });

  it('신청 폼의 필드 이름·값은 서버 액션이 읽는 계약과 같다', () => {
    const html = render();

    /* requestMemberWithdrawalAction이 읽는 키: requestKey(uuid)·reason(코드)·confirmed('yes'). */
    expect(new Set(fieldNames(html))).toEqual(new Set(['requestKey', 'reason', 'confirmed']));
    expect(html.match(/<input[^>]*name="confirmed"[^>]*value="yes"/)).not.toBeNull();
    expect(html.match(/<input[^>]*name="requestKey"[^>]*>/)?.[0]).toContain(`value="${REQUEST_KEY}"`);
  });
});
