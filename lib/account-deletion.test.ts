import { describe, expect, it } from 'vitest';
import {
  formatMemberWithdrawalDate,
  isMemberWithdrawalReason,
  MEMBER_WITHDRAWAL_GRACE_DAYS,
  MEMBER_WITHDRAWAL_REASONS,
  MEMBER_WITHDRAWAL_REQUEST_BLOCKER_CODES,
  parseAccountDeletionBlockers,
  parseMemberWithdrawalPreview,
  UNAVAILABLE_MEMBER_WITHDRAWAL_PRESENTATION,
} from './account-deletion';

const REQUESTED_AT = '2026-12-02T01:00:00.000Z';
const SCHEDULED_FOR = '2027-01-01T01:00:00.000Z';

/** DB `preview_my_member_withdrawal`이 신청 전 회원에게 돌려주는 모양. */
const NONE = {
  state: 'none',
  recentAuth: true,
  requestBlockers: [],
  pendingBlockers: [],
  losses: { storeCredit: 0, coupons: 0, coins: 0 },
  requestedAt: null,
  scheduledFor: null,
  due: false,
};

/** 신청한 회원 — 신청 시각과 처리 예정 시각이 함께 온다. */
const SCHEDULED = { ...NONE, state: 'scheduled', requestedAt: REQUESTED_AT, scheduledFor: SCHEDULED_FOR };

describe('진행 중 의무 목록 검증', () => {
  it('허용한 코드·건수·해소 경로만 받는다', () => {
    const blockers = [
      { code: 'active_order', count: 2, path: '/orders' },
      { code: 'active_ticket_payment', count: 1, path: '/tickets' },
      { code: 'active_ticket_refund', count: 1, path: '/tickets' },
    ];
    expect(parseAccountDeletionBlockers(blockers)).toEqual(blockers);
    expect(parseAccountDeletionBlockers([])).toEqual([]);
  });

  it('계약과 다르면 한 줄만 어긋나도 전체를 거절한다(원문을 되돌려 주지 않는다)', () => {
    expect(parseAccountDeletionBlockers([
      { code: 'active_order', count: 1, path: '/orders' },
      { code: 'private_internal', count: -1, path: 'https://evil.test' },
    ])).toBeNull();
    for (const broken of [
      null, undefined, 'active_order', {}, [null], ['active_order'],
      [{ code: 'active_order', count: 0, path: '/orders' }],
      [{ code: 'active_order', count: 1.5, path: '/orders' }],
      [{ code: 'active_order', count: '1', path: '/orders' }],
      [{ code: 'active_order', count: Number.MAX_SAFE_INTEGER + 1, path: '/orders' }],
      [{ code: 'active_order', count: 1, path: '/tickets' }],
      [{ code: 7, count: 1, path: '/orders' }],
    ]) expect(parseAccountDeletionBlockers(broken)).toBeNull();
  });

  // `in` 허용 목록이면 프로토타입 키가 통과했을 것이다. 지금은 경로 대조도 막지만, 코드 판정이 한 겹에만 기대지 않게 고정한다.
  it.each(['toString', 'constructor', 'valueOf', 'hasOwnProperty', '__proto__'])(
    '프로토타입 키 %s는 의무 코드로 받지 않는다',
    (code) => {
      expect(parseAccountDeletionBlockers([{ code, count: 1, path: '/settings' }])).toBeNull();
    },
  );

  it.each([
    ['active_received_gift', '/gifts'], ['active_shipping_collect', '/orders'], ['active_claim_fee', '/orders'], ['subscription_active', '/my/subscriptions'],
    ['subscription_payment_pending', '/my/subscriptions'], ['billing_registration_pending', '/my/subscriptions'], ['billing_card_cleanup', '/my/subscriptions'],
  ])('의무 %s는 지정된 고객 경로 %s로만 안내한다', (code, path) => {
    expect(parseAccountDeletionBlockers([{ code, count: 1, path }])).toEqual([{ code, count: 1, path }]);
    expect(parseAccountDeletionBlockers([{ code, count: 1, path: '/settings' }])).toBeNull();
  });
});

describe('회원 탈퇴 상수(DB와 같은 집합)', () => {
  it('유예는 30일이고 사유는 DB check와 같은 여덟 가지를 같은 순서로 둔다', () => {
    expect(MEMBER_WITHDRAWAL_GRACE_DAYS).toBe(30);
    expect(MEMBER_WITHDRAWAL_REASONS.map((reason) => reason.code)).toEqual([
      'no_products', 'price', 'delivery', 'usability', 'privacy', 'other_account', 'not_using', 'other',
    ]);
    expect(MEMBER_WITHDRAWAL_REASONS.every((reason) => reason.label.length > 0)).toBe(true);
  });

  it('신청을 막는 사유는 운영 권한 인계와 정기배송·정기결제뿐이다', () => {
    expect([...MEMBER_WITHDRAWAL_REQUEST_BLOCKER_CODES].sort()).toEqual([
      'billing_card_cleanup', 'billing_registration_pending', 'staff_handover', 'subscription_active', 'subscription_payment_pending',
    ]);
  });

  it('탈퇴 사유는 정해 둔 코드만 받는다(자유 입력·프로토타입 키·비문자열 거절)', () => {
    for (const reason of MEMBER_WITHDRAWAL_REASONS) expect(isMemberWithdrawalReason(reason.code)).toBe(true);
    for (const value of ['', 'unknown', 'Price', ' price', 'toString', 'constructor', '__proto__', null, undefined, 1, {}, ['price']]) {
      expect(isMemberWithdrawalReason(value)).toBe(false);
    }
  });

  it('읽지 못했을 때의 표시는 신청할 수 없음이고 아무 것도 잃지 않는다고 말하지 않는다', () => {
    expect(UNAVAILABLE_MEMBER_WITHDRAWAL_PRESENTATION).toEqual({
      available: false,
      state: 'none',
      recentAuth: false,
      requestBlockers: [],
      pendingBlockers: [],
      losses: { storeCredit: 0, coupons: 0, coins: 0 },
      requestedAt: null,
      scheduledFor: null,
      due: false,
    });
  });
});

describe('parseMemberWithdrawalPreview', () => {
  it('신청 전 회원은 신청할 수 있는 상태로 받는다', () => {
    expect(parseMemberWithdrawalPreview(NONE)).toEqual({ available: true, ...NONE });
  });

  it('신청한 회원은 신청·처리 예정 시각과 진행 중 거래를 받는다', () => {
    const pendingBlockers = [{ code: 'active_order', count: 2, path: '/orders' }, { code: 'active_ticket', count: 1, path: '/tickets' }];
    expect(parseMemberWithdrawalPreview({ ...SCHEDULED, pendingBlockers })).toEqual({ available: true, ...SCHEDULED, pendingBlockers });
    /* 예정일이 지났는데 진행 중 거래가 끝나길 기다리는 상태. */
    expect(parseMemberWithdrawalPreview({ ...SCHEDULED, due: true, pendingBlockers })).toMatchObject({ available: true, state: 'scheduled', due: true });
  });

  it('신청을 막는 사유(운영 권한·정기배송)는 requestBlockers로 받는다', () => {
    const requestBlockers = [
      { code: 'staff_handover', count: 1, path: '/settings' },
      { code: 'subscription_active', count: 1, path: '/my/subscriptions' },
      { code: 'subscription_payment_pending', count: 1, path: '/my/subscriptions' },
      { code: 'billing_registration_pending', count: 1, path: '/my/subscriptions' },
      { code: 'billing_card_cleanup', count: 3, path: '/my/subscriptions' },
    ];
    expect(parseMemberWithdrawalPreview({ ...NONE, requestBlockers })).toMatchObject({ available: true, requestBlockers });
  });

  it('잃는 것(적립금·쿠폰·출석 코인)은 0 이상의 정수로 받는다', () => {
    const losses = { storeCredit: 12_500, coupons: 3, coins: 40 };
    expect(parseMemberWithdrawalPreview({ ...NONE, losses })).toMatchObject({ available: true, losses });
  });

  it('DB 응답의 모르는 필드는 화면 모양에 싣지 않는다', () => {
    const parsed = parseMemberWithdrawalPreview({ ...NONE, subjectUserId: 'secret', reason: 'price', extra: { a: 1 } });
    expect(parsed).toEqual({ available: true, ...NONE });
    expect(JSON.stringify(parsed)).not.toContain('secret');
  });

  it('신청을 막지 않는 거래(진행 중 주문 등)를 requestBlockers에 담은 응답은 계약 위반이다', () => {
    for (const code of ['active_order', 'active_ticket', 'active_received_gift', 'active_refund', 'not_available']) {
      const blocker = { code, count: 1, path: code === 'active_ticket' ? '/tickets' : code === 'active_received_gift' ? '/gifts' : code === 'active_order' ? '/orders' : '/settings' };
      expect(parseMemberWithdrawalPreview({ ...NONE, requestBlockers: [blocker] })).toBe(UNAVAILABLE_MEMBER_WITHDRAWAL_PRESENTATION);
      /* 같은 거래가 pendingBlockers에 있으면 정상이다. */
      expect(parseMemberWithdrawalPreview({ ...NONE, pendingBlockers: [blocker] })).toMatchObject({ available: true, pendingBlockers: [blocker] });
    }
  });

  // 프로토타입 키를 허용 목록이 받으면 안 된다 — 신청 막힘·대기 거래 두 목록 모두.
  it.each(['toString', 'constructor', 'valueOf'])('프로토타입 키 %s를 의무 코드로 단 응답은 사용할 수 없음으로 본다', (code) => {
    const blocker = { code, count: 1, path: '/settings' };
    expect(parseMemberWithdrawalPreview({ ...NONE, requestBlockers: [blocker] })).toBe(UNAVAILABLE_MEMBER_WITHDRAWAL_PRESENTATION);
    expect(parseMemberWithdrawalPreview({ ...NONE, pendingBlockers: [blocker] })).toBe(UNAVAILABLE_MEMBER_WITHDRAWAL_PRESENTATION);
  });

  it.each([
    ['객체가 아님(null)', null],
    ['객체가 아님(undefined)', undefined],
    ['객체가 아님(문자열)', 'none'],
    ['객체가 아님(배열)', [NONE]],
    ['losses 없음', { ...NONE, losses: undefined }],
    ['losses가 객체가 아님', { ...NONE, losses: 0 }],
    ['losses가 배열', { ...NONE, losses: [0, 0, 0] }],
    ['적립금이 음수', { ...NONE, losses: { storeCredit: -1, coupons: 0, coins: 0 } }],
    ['쿠폰이 소수', { ...NONE, losses: { storeCredit: 0, coupons: 1.5, coins: 0 } }],
    ['코인이 문자열', { ...NONE, losses: { storeCredit: 0, coupons: 0, coins: '1' } }],
    ['코인이 안전한 정수가 아님', { ...NONE, losses: { storeCredit: 0, coupons: 0, coins: Number.MAX_SAFE_INTEGER + 1 } }],
    ['코인 칸 없음', { ...NONE, losses: { storeCredit: 0, coupons: 0 } }],
    ['recentAuth가 불리언이 아님', { ...NONE, recentAuth: 'true' }],
    ['recentAuth 없음', { ...NONE, recentAuth: undefined }],
    ['due가 불리언이 아님', { ...NONE, due: 0 }],
    ['requestBlockers가 배열이 아님', { ...NONE, requestBlockers: {} }],
    ['pendingBlockers 없음', { ...NONE, pendingBlockers: undefined }],
    ['모르는 상태', { ...NONE, state: 'processed' }],
    ['상태 없음', { ...NONE, state: undefined }],
    ['의무 경로가 계약과 다름', { ...NONE, pendingBlockers: [{ code: 'active_order', count: 1, path: 'https://evil.test' }] }],
    ['의무 건수가 0', { ...NONE, pendingBlockers: [{ code: 'active_order', count: 0, path: '/orders' }] }],
  ])('계약과 다르면 사용할 수 없음으로 본다: %s', (_label, value) => {
    expect(parseMemberWithdrawalPreview(value)).toBe(UNAVAILABLE_MEMBER_WITHDRAWAL_PRESENTATION);
  });

  describe('상태와 신청·예정 시각의 일관성', () => {
    it.each([
      ['신청 상태인데 신청 시각이 없음', { ...SCHEDULED, requestedAt: null }],
      ['신청 상태인데 처리 예정 시각이 없음', { ...SCHEDULED, scheduledFor: null }],
      ['신청 상태인데 두 시각 모두 없음', { ...SCHEDULED, requestedAt: null, scheduledFor: null }],
      ['신청 전인데 신청 시각이 있음', { ...NONE, requestedAt: REQUESTED_AT }],
      ['신청 전인데 처리 예정 시각이 있음', { ...NONE, scheduledFor: SCHEDULED_FOR }],
      ['신청 전인데 예정일이 지났다고 함', { ...NONE, due: true }],
      ['신청 시각 칸이 아예 없음', { ...NONE, requestedAt: undefined }],
      ['처리 예정 시각 칸이 아예 없음', { ...NONE, scheduledFor: undefined }],
      ['신청 시각이 날짜가 아님', { ...SCHEDULED, requestedAt: 'not a date' }],
      ['처리 예정 시각이 문자열이 아님', { ...SCHEDULED, scheduledFor: 1_800_000_000_000 }],
      ['처리 예정 시각이 빈 문자열', { ...SCHEDULED, scheduledFor: '' }],
    ])('사용할 수 없음으로 본다: %s', (_label, value) => {
      expect(parseMemberWithdrawalPreview(value)).toBe(UNAVAILABLE_MEMBER_WITHDRAWAL_PRESENTATION);
    });

    it('신청 상태는 신청·처리 예정 시각이 함께 있어야 하고 신청 전은 둘 다 없어야 한다', () => {
      expect(parseMemberWithdrawalPreview(SCHEDULED)).toMatchObject({ state: 'scheduled', requestedAt: REQUESTED_AT, scheduledFor: SCHEDULED_FOR });
      expect(parseMemberWithdrawalPreview(NONE)).toMatchObject({ state: 'none', requestedAt: null, scheduledFor: null });
    });

    it('DB가 마이크로초·시간대 표기로 준 시각도 그대로 받는다', () => {
      const requestedAt = '2026-12-02T10:00:00.123456+00:00';
      const scheduledFor = '2027-01-01T10:00:00.123456+00:00';
      expect(parseMemberWithdrawalPreview({ ...SCHEDULED, requestedAt, scheduledFor })).toMatchObject({ requestedAt, scheduledFor });
    });
  });
});

describe('formatMemberWithdrawalDate', () => {
  it('한국 표준시 날짜로 쓴다', () => {
    expect(formatMemberWithdrawalDate('2027-01-01T01:00:00.000Z')).toBe('2027년 1월 1일');
    expect(formatMemberWithdrawalDate('2026-12-02T10:30:00+09:00')).toBe('2026년 12월 2일');
  });

  it('UTC로는 전날인 늦은 밤도 한국 날짜로 센다(15:00 UTC가 자정 경계)', () => {
    expect(formatMemberWithdrawalDate('2026-12-31T15:00:00.000Z')).toBe('2027년 1월 1일');
    expect(formatMemberWithdrawalDate('2026-12-31T14:59:59.999Z')).toBe('2026년 12월 31일');
    expect(formatMemberWithdrawalDate('2027-01-01T14:59:00.000Z')).toBe('2027년 1월 1일');
    expect(formatMemberWithdrawalDate('2027-01-01T15:00:00.000Z')).toBe('2027년 1월 2일');
  });

  it('월·일에 0을 붙이지 않는다', () => {
    expect(formatMemberWithdrawalDate('2027-03-05T00:00:00.000Z')).toBe('2027년 3월 5일');
    expect(formatMemberWithdrawalDate('2027-11-09T00:00:00.000Z')).toBe('2027년 11월 9일');
  });
});
