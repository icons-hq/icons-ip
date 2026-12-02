import { describe, expect, it } from 'vitest';
import { INQUIRY_WITHDRAWAL_SCOPE } from '@/lib/account-deletion';
import {
  KAKAO_UNLINK_WITHDRAWAL_EXTRA_EFFECT,
  kakaoUnlinkWithdrawalConfirmMessage,
  MEMBER_WITHDRAWAL_EFFECTS,
  MEMBER_WITHDRAWAL_RETAINED,
  memberWithdrawalBasisLabel,
  normalizeKakaoUnlinkWithdrawalForm,
  MEMBER_WITHDRAWAL_UNCONFIRMED,
  memberWithdrawalConfirmMessage,
  memberWithdrawalErasedSummary,
  memberWithdrawalRpcError,
  normalizeMemberWithdrawalForm,
  parseInquiryReference,
  parseMemberWithdrawalInquiry,
  parseMemberWithdrawalOutcome,
  parseMemberWithdrawalStatus,
} from './member-withdrawal';

const MEMBER = '00000000-0000-4000-8000-000000000301';
const PROCESSED_AT = '2026-11-18T10:00:00.123456+00:00';
const STATUS = { processed: true, processedAt: PROCESSED_AT, inquiryReference: 1234, signinBlocked: false, signinBlockedAt: null };
const ERASED = { addressBookEntries: 2, phoneNumbers: 1, marketingConsents: 2, demographicConsents: 0, activityEvents: 0,
  activityConsents: 0, emailChangeRequests: 0, restockAlerts: 1 };

function form(entries: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.set(key, value);
  return data;
}

describe('탈퇴 요청 처리 입력', () => {
  it('문의 번호는 숫자와 화면 표기(#번호)를 받는다', () => {
    expect(parseInquiryReference('1234')).toBe(1234);
    expect(parseInquiryReference(' #1234 ')).toBe(1234);
    for (const value of ['', '0', '01', '-3', '12a', '1.5', '#', '1234567890123456']) expect(parseInquiryReference(value)).toBeNull();
  });

  it('회원·문의 번호·메모(2~200자, 제어 문자 없음)를 검증하고 앞뒤 공백을 걷는다', () => {
    expect(normalizeMemberWithdrawalForm(form({ profileId: MEMBER.toUpperCase(), inquiryReference: '#77', confirmedInquiryReference: '77', note: '  고객 요청 확인  ' })))
      .toEqual({ ok: true, value: { profileId: MEMBER, inquiryReference: 77, note: '고객 요청 확인' } });
    const invalid = normalizeMemberWithdrawalForm(form({ profileId: 'nope', inquiryReference: 'x', note: '가' }));
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) expect(Object.keys(invalid.errors).sort()).toEqual(['inquiryReference', 'note', 'profileId']);
    expect(normalizeMemberWithdrawalForm(form({ profileId: MEMBER, inquiryReference: '7', note: '가'.repeat(201) })).ok).toBe(false);
    expect(normalizeMemberWithdrawalForm(form({ profileId: MEMBER, inquiryReference: '7', note: '고객\u0001요청' })).ok).toBe(false);
    expect(normalizeMemberWithdrawalForm(form({ profileId: MEMBER, inquiryReference: '7', confirmedInquiryReference: '7', note: '고객\n요청' })).ok).toBe(true);
  });

  it('확인창에서 대조한 번호와 다르거나 대조를 거치지 않은 제출은 받지 않는다', () => {
    for (const confirmed of [undefined, '', '8', 'abc']) {
      const entries: Record<string, string> = { profileId: MEMBER, inquiryReference: '7', note: '고객 요청' };
      if (confirmed !== undefined) entries.confirmedInquiryReference = confirmed;
      const result = normalizeMemberWithdrawalForm(form(entries));
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors.inquiryReference).toBe(MEMBER_WITHDRAWAL_UNCONFIRMED);
    }
    expect(normalizeMemberWithdrawalForm(form({ profileId: MEMBER, inquiryReference: '#7', confirmedInquiryReference: '7', note: '고객 요청' })).ok).toBe(true);
  });
});

describe('탈퇴 처리 응답 검증', () => {
  it('처리 상태 문서는 처리 전·처리 후 모양만 받는다', () => {
    expect(parseMemberWithdrawalStatus({ processed: false, processedAt: null, inquiryReference: null, signinBlocked: false, signinBlockedAt: null }))
      .toEqual({ processed: false, processedAt: null, inquiryReference: null, signinBlocked: false, signinBlockedAt: null });
    expect(parseMemberWithdrawalStatus(STATUS)).toEqual(STATUS);
    expect(parseMemberWithdrawalStatus({ ...STATUS, signinBlocked: true, signinBlockedAt: PROCESSED_AT })).toMatchObject({ signinBlocked: true });
    for (const broken of [
      null, { ...STATUS, inquiryReference: 0 }, { ...STATUS, processedAt: null }, { ...STATUS, signinBlocked: true },
      { processed: false, processedAt: PROCESSED_AT, inquiryReference: null, signinBlocked: false, signinBlockedAt: null },
    ]) expect(parseMemberWithdrawalStatus(broken)).toBeNull();
  });

  it('처리·이미 처리·남은 의무 결과를 구분하고 모양이 다르면 null이다', () => {
    expect(parseMemberWithdrawalOutcome({ ...STATUS, status: 'processed', suspended: true, erased: ERASED, revokedSessions: 2 }))
      .toEqual({ status: 'processed', withdrawal: STATUS, erased: ERASED, revokedSessions: 2 });
    expect(parseMemberWithdrawalOutcome({ ...STATUS, status: 'already_processed', revokedSessions: 0 }))
      .toEqual({ status: 'already_processed', withdrawal: STATUS, revokedSessions: 0 });
    expect(parseMemberWithdrawalOutcome({ status: 'blocked', blockers: [{ code: 'active_order', count: 1, path: '/orders' }] }))
      .toEqual({ status: 'blocked', blockers: [{ code: 'active_order', count: 1, path: '/orders' }] });
    for (const broken of [
      { status: 'blocked', blockers: [] },
      { status: 'blocked', blockers: [{ code: 'active_order', count: 1, path: '/tickets' }] },
      { ...STATUS, status: 'processed', erased: { ...ERASED, restockAlerts: -1 }, revokedSessions: 0 },
      { ...STATUS, status: 'processed', erased: ERASED },
      { ...STATUS, processed: false, status: 'already_processed', revokedSessions: 0 },
      { ...STATUS, status: 'done', revokedSessions: 0 },
    ]) expect(parseMemberWithdrawalOutcome(broken)).toBeNull();
  });

  it('처리 결과 요약은 지운 것만 말한다', () => {
    expect(memberWithdrawalErasedSummary(ERASED, 2)).toBe('배송지 2건 · 휴대폰 번호 1건 · 마케팅 수신 동의 철회 2건 · 대기 중인 재입고 알림 신청 1건 · 로그인 2건 종료');
    expect(memberWithdrawalErasedSummary({ ...ERASED, addressBookEntries: 0, phoneNumbers: 0, marketingConsents: 0, restockAlerts: 0 }, 0))
      .toBe('지울 정보가 없었습니다');
  });

  it('RPC 오류를 운영자 문구로 바꾸고 모르는 오류는 일반 실패로 접는다', () => {
    expect(memberWithdrawalRpcError('member_withdrawal_inquiry_not_found')).toContain('1:1 문의 번호가 아닙니다');
    expect(memberWithdrawalRpcError('cannot_withdraw_self')).toBe('본인 계정은 탈퇴 처리할 수 없습니다.');
    expect(memberWithdrawalRpcError('operator_capability_required')).toBe('이 계정을 탈퇴 처리할 권한이 없습니다.');
    expect(memberWithdrawalRpcError('boom')).toContain('처리하지 못했습니다');
  });
});

describe('처리 전 문의 대조', () => {
  const INQUIRY = { reference: 1234, category: 'account', title: '회원 탈퇴 요청합니다', createdAt: '2026-11-18T01:00:00+00:00' };

  it('문의 요약을 검증하고, 그 회원의 문의가 아니면 null·모양이 다르면 undefined다', () => {
    expect(parseMemberWithdrawalInquiry({ ...INQUIRY, status: 'open' })).toEqual(INQUIRY);
    expect(parseMemberWithdrawalInquiry(null)).toBeNull();
    expect(parseMemberWithdrawalInquiry({ ...INQUIRY, reference: 0 })).toBeUndefined();
    expect(parseMemberWithdrawalInquiry({ ...INQUIRY, createdAt: 'yesterday' })).toBeUndefined();
  });

  it('확인 문구는 유형·제목·접수 시각을 보이고 계정 유형이 아니면 경고를 앞에 둔다', () => {
    const account = memberWithdrawalConfirmMessage(INQUIRY);
    expect(account).toMatch(/^문의 #1234 · 계정 · 회원 탈퇴 요청합니다 · 2026\. 11\. 18\./);
    expect(account).toContain('되돌릴 수 없고');
    const order = memberWithdrawalConfirmMessage({ ...INQUIRY, category: 'order', title: '배송 문의' });
    expect(order).toMatch(/^주의: 이 문의는 '계정' 유형이 아닙니다\(주문\/배송\)/);
  });
});

describe('남는 정보 고지의 원천', () => {
  it('어드민 처리 화면은 고객 안내와 같은 원천(INQUIRY_WITHDRAWAL_SCOPE)에서 남는 항목과 보관 근거·기간을 만든다', () => {
    const text = MEMBER_WITHDRAWAL_RETAINED.join('\n');
    for (const item of [INQUIRY_WITHDRAWAL_SCOPE.transactionRecords, INQUIRY_WITHDRAWAL_SCOPE.inquiries, INQUIRY_WITHDRAWAL_SCOPE.posts]) {
      expect(text).toContain(item);
    }
    expect(text).toContain('전자상거래법에 따라 5년 보관');
    expect(text).toContain('전자상거래법에 따라 3년 보관');
    expect(text).toContain('재가입을 막는 값(복원할 수 없게 바꾼 값)을 1년 보관');
    /* 이메일·로그인 연결은 남는 것이 아니다 — 이메일은 3일 뒤 지워진다. */
    expect(text).not.toMatch(/이메일\)|회원 프로필\(이메일|완전 삭제 절차/);
    expect(MEMBER_WITHDRAWAL_EFFECTS.join('\n')).toContain('3일 동안 둔 뒤 자동 삭제');
    expect(MEMBER_WITHDRAWAL_EFFECTS.join('\n')).toContain('1년 동안 다시 가입할 수 없음');
  });
});

describe('보존 근거 없는 개인정보 삭제(20261126104000)', () => {
  const PERSONAL = { wishlistItems: 2, cartItems: 1, notifications: 3, follows: 1, coupons: 1, loginIdentities: 1 };

  it('처리 결과는 위시·장바구니·알림함·팔로우·쿠폰·로그인 연결 삭제 수를 받고, 옛 응답(칸 없음)도 받는다', () => {
    const base = { ...STATUS, status: 'processed', suspended: true, revokedSessions: 0 };
    expect(parseMemberWithdrawalOutcome({ ...base, erased: { ...ERASED, ...PERSONAL } }))
      .toEqual({ status: 'processed', withdrawal: STATUS, erased: { ...ERASED, ...PERSONAL }, revokedSessions: 0 });
    expect(parseMemberWithdrawalOutcome({ ...base, erased: ERASED })).toMatchObject({ status: 'processed', erased: ERASED });
    expect(parseMemberWithdrawalOutcome({ ...base, erased: { ...ERASED, wishlistItems: -1 } })).toBeNull();
    expect(parseMemberWithdrawalOutcome({ ...base, erased: { ...ERASED, loginIdentities: '1' } })).toBeNull();
  });

  it('요약은 지운 개인화 데이터와 로그인 연결 수를 말한다', () => {
    const none = { ...ERASED, addressBookEntries: 0, phoneNumbers: 0, marketingConsents: 0, restockAlerts: 0 };
    expect(memberWithdrawalErasedSummary({ ...none, ...PERSONAL }, 0))
      .toBe('위시리스트 2건 · 장바구니 1건 · 알림함 3건 · IP 팔로우 1건 · 쓰지 않은 쿠폰 1건 · 로그인 연결 1건');
    expect(memberWithdrawalErasedSummary({ ...none, wishlistItems: 0, loginIdentities: 0 }, 0)).toBe('지울 정보가 없었습니다');
  });

  it('고객 안내는 새로 지우는 항목과 이메일 보관·재가입 차단 기간을 같은 원천에서 말한다', () => {
    for (const item of ['위시리스트·장바구니', '알림함', 'IP 팔로우', '쓰지 않은 쿠폰', '출석 코인', '소셜 로그인 연결']) {
      expect(INQUIRY_WITHDRAWAL_SCOPE.erased).toContain(item);
    }
    expect(INQUIRY_WITHDRAWAL_SCOPE.emailRetentionDays).toBe(3);
    expect(INQUIRY_WITHDRAWAL_SCOPE.rejoinBlockYears).toBe(1);
    expect(INQUIRY_WITHDRAWAL_SCOPE.rejoin).toContain('1년 동안은 같은 이메일이나 같은 소셜 계정');
    expect(memberWithdrawalConfirmMessage({ reference: 1, category: 'account', title: 't', createdAt: PROCESSED_AT }))
      .toContain('이메일은 3일 뒤 자동으로 지워지니 처리한 뒤 바로 문의에 답변해주세요');
  });
});

describe('카카오 알림 근거', () => {
  const UNLINK = { reason: 'ACCOUNT_DELETE', eventAt: '2026-11-19T01:00:00.5+00:00', accountClosed: true };
  const PENDING = { processed: false, processedAt: null, inquiryReference: null, signinBlocked: false, signinBlockedAt: null };
  const KAKAO = { ...STATUS, inquiryReference: null, basis: 'kakao_unlink', kakaoUnlink: UNLINK };

  it('처리 전 대기 중이면 해제를, 카카오 알림으로 처리했으면 근거를 함께 받는다', () => {
    expect(parseMemberWithdrawalStatus({ ...PENDING, kakaoUnlink: { ...UNLINK, accountClosed: false } }))
      .toEqual({ ...PENDING, kakaoUnlink: { ...UNLINK, accountClosed: false } });
    expect(parseMemberWithdrawalStatus(KAKAO)).toEqual(KAKAO);
    for (const broken of [
      { ...KAKAO, inquiryReference: 1234 }, { ...KAKAO, kakaoUnlink: undefined }, { ...KAKAO, basis: 'email' },
      { ...STATUS, kakaoUnlink: UNLINK }, { ...PENDING, basis: 'kakao_unlink' }, { ...PENDING, kakaoUnlink: { reason: 'x' } },
    ]) expect(parseMemberWithdrawalStatus(broken)).toBeNull();
  });

  it('카카오 알림 처리 결과는 카카오 연결 삭제 수를 갖고, 문의 처리 결과에는 없어야 한다', () => {
    const erased = { ...ERASED, kakaoIdentities: 1 };
    expect(parseMemberWithdrawalOutcome({ ...KAKAO, status: 'processed', suspended: true, erased, revokedSessions: 1 }))
      .toEqual({ status: 'processed', withdrawal: KAKAO, erased, revokedSessions: 1 });
    expect(parseMemberWithdrawalOutcome({ ...KAKAO, status: 'processed', erased: ERASED, revokedSessions: 1 })).toBeNull();
    expect(parseMemberWithdrawalOutcome({ ...STATUS, status: 'processed', erased, revokedSessions: 1 })).toBeNull();
    expect(memberWithdrawalErasedSummary({ ...ERASED, addressBookEntries: 0, phoneNumbers: 0, marketingConsents: 0, restockAlerts: 0, kakaoIdentities: 1 }, 0))
      .toBe('카카오 로그인 연결 1건');
  });

  it('근거 표시는 문의 번호 또는 카카오 해제 사유다', () => {
    expect(memberWithdrawalBasisLabel(STATUS)).toBe('문의 #1234');
    expect(memberWithdrawalBasisLabel(KAKAO as never)).toBe('카카오 알림 · 카카오계정 탈퇴');
  });

  it('입력은 회원과 메모뿐이고 확인 문구는 사유·수신 시각·되돌릴 수 없음을 말한다', () => {
    expect(normalizeKakaoUnlinkWithdrawalForm(form({ profileId: MEMBER.toUpperCase(), note: '  카카오 알림 확인  ' })))
      .toEqual({ ok: true, value: { profileId: MEMBER, note: '카카오 알림 확인' } });
    const invalid = normalizeKakaoUnlinkWithdrawalForm(form({ profileId: 'nope', note: '가' }));
    expect(invalid.ok ? [] : Object.keys(invalid.errors).sort()).toEqual(['note', 'profileId']);
    const message = kakaoUnlinkWithdrawalConfirmMessage(UNLINK);
    expect(message).toMatch(/^카카오 연결 해제 알림 · 카카오계정 탈퇴 · 2026\. 11\. 19\./);
    expect(message).toContain('카카오 로그인 연결');
    /* 카카오 근거는 답변할 문의가 없어 이메일을 처리 때 바로 지운다(문의 근거만 3일). */
    expect(message).toContain('답변할 문의가 없어 계정 이메일도 바로 지웁니다');
    expect(KAKAO_UNLINK_WITHDRAWAL_EXTRA_EFFECT).toContain('계정 이메일 바로 삭제');
    expect(MEMBER_WITHDRAWAL_EFFECTS.join('\n')).toContain('카카오 알림 처리는 답변할 문의가 없어 처리 때 바로 삭제');
    expect(message).toContain('되돌릴 수 없고');
  });

  it('카카오 처리 거절 사유를 운영자 문구로 바꾼다', () => {
    expect(memberWithdrawalRpcError('kakao_unlink_member_request_required', 'kakao_unlink')).toContain('확인 연락 뒤');
    expect(memberWithdrawalRpcError('kakao_unlink_withdrawal_not_queued', 'kakao_unlink')).toContain('탈퇴 검토 대기 회원이 아닙니다');
    expect(memberWithdrawalRpcError('invalid_member_withdrawal', 'kakao_unlink')).toBe('처리 메모를 2~200자로 다시 적어주세요.');
    expect(memberWithdrawalRpcError('invalid_member_withdrawal')).toBe('문의 번호(숫자)와 처리 메모(2~200자)를 다시 확인해주세요.');
  });
});

describe('프로필 익명화 계약(2026-11-19)', () => {
  it('처리 상태는 지울 프로필 사진 여부를 조건부로 받는다. 처리 전에는 true일 수 없다', () => {
    expect(parseMemberWithdrawalStatus({ ...STATUS, avatarErasePending: true })).toEqual({ ...STATUS, avatarErasePending: true });
    expect(parseMemberWithdrawalStatus({ ...STATUS, avatarErasePending: false })).toMatchObject({ avatarErasePending: false });
    expect(parseMemberWithdrawalStatus(STATUS)).not.toHaveProperty('avatarErasePending');
    expect(parseMemberWithdrawalStatus({ ...STATUS, avatarErasePending: 'yes' })).toBeNull();
    expect(parseMemberWithdrawalStatus({ processed: false, processedAt: null, inquiryReference: null, signinBlocked: false, signinBlockedAt: null, avatarErasePending: true })).toBeNull();
  });

  it('처리 결과는 익명화한 칸 이름을 받고 모르는 이름은 거절하며 옛 응답(칸 없음)도 받는다', () => {
    const base = { ...STATUS, status: 'processed', suspended: true, revokedSessions: 0 };
    const parsed = parseMemberWithdrawalOutcome({ ...base, avatarErasePending: true, erased: { ...ERASED, profileFields: ['nickname', 'avatar'], adultVerifications: 2 } });
    expect(parsed).toMatchObject({ status: 'processed', withdrawal: { avatarErasePending: true }, erased: { profileFields: ['nickname', 'avatar'] } });
    expect(parseMemberWithdrawalOutcome({ ...base, erased: { ...ERASED, profileFields: ['email'] } })).toBeNull();
    expect(parseMemberWithdrawalOutcome({ ...base, erased: { ...ERASED, adultVerifications: -1 } })).toBeNull();
    expect(parseMemberWithdrawalOutcome({ ...base, erased: ERASED })).toMatchObject({ status: 'processed' });
    if (parsed?.status !== 'processed') throw new Error('processed expected');
    expect(memberWithdrawalErasedSummary(parsed.erased, 0)).toContain('프로필 익명화(닉네임·프로필 사진)');
    expect(memberWithdrawalErasedSummary(parsed.erased, 0)).toContain('성인 인증 기록 2건');
  });

  it('고객 안내와 어드민 범위가 같은 원천에서 닉네임 익명화·생년월일·사진 삭제를 말한다', () => {
    expect(INQUIRY_WITHDRAWAL_SCOPE.erased.join(' ')).toContain('생년월일·프로필 사진');
    expect(INQUIRY_WITHDRAWAL_SCOPE.erased).toContain('성인 인증 기록');
    expect(MEMBER_WITHDRAWAL_EFFECTS.join('\n')).toContain('성인 인증 기록');
    expect([INQUIRY_WITHDRAWAL_SCOPE.inquiries, INQUIRY_WITHDRAWAL_SCOPE.posts].join(' ')).not.toMatch(/닉네임|생년월일|프로필 사진/);
    expect(MEMBER_WITHDRAWAL_EFFECTS.join('\n')).toContain(`닉네임은 '${INQUIRY_WITHDRAWAL_SCOPE.anonymizedName}'과 구분 번호로 바뀌고 생년월일·프로필 사진 파일은 삭제`);
    expect(memberWithdrawalConfirmMessage({ reference: 1, category: 'account', title: 't', createdAt: PROCESSED_AT })).toContain('닉네임·생년월일·프로필 사진을 익명화하고 성인 인증 기록을 지운');
  });
});

/* 고객이 직접 신청한 탈퇴(30일 유예, ADR-0054). 예정일에 cron이 처리하면 근거(basis)가 'self'이고 문의 번호가 없다. */
describe('본인 탈퇴 신청 근거(ADR-0054)', () => {
  const PENDING = { processed: false, processedAt: null, inquiryReference: null, signinBlocked: false, signinBlockedAt: null };
  const SELF = { ...STATUS, inquiryReference: null, basis: 'self' };
  const REQUESTED_AT = '2026-12-02T01:00:00.123456+00:00';
  const SCHEDULED_FOR = '2027-01-01T01:00:00.123456+00:00';
  const REQUEST = { requestedAt: REQUESTED_AT, scheduledFor: SCHEDULED_FOR, due: false, blockers: [] };

  it('예정일에 처리한 회원은 basis self와 문의 번호 없음으로 받는다', () => {
    expect(parseMemberWithdrawalStatus(SELF)).toEqual(SELF);
    expect(parseMemberWithdrawalStatus({ ...SELF, signinBlocked: true, signinBlockedAt: PROCESSED_AT, avatarErasePending: false }))
      .toMatchObject({ basis: 'self', inquiryReference: null, signinBlocked: true, avatarErasePending: false });
  });

  it('본인 신청 근거에는 문의 번호도 카카오 근거도 함께 올 수 없다', () => {
    const UNLINK = { reason: 'ACCOUNT_DELETE', eventAt: '2026-11-19T01:00:00.5+00:00', accountClosed: true };
    for (const broken of [
      { ...SELF, inquiryReference: 1234 },
      { ...SELF, kakaoUnlink: UNLINK },
      { ...SELF, processedAt: null },
      { ...SELF, signinBlocked: true },
      { ...SELF, basis: 'SELF' },
      { ...SELF, basis: 'self ' },
    ]) expect(parseMemberWithdrawalStatus(broken)).toBeNull();
  });

  it('처리 전 문서는 basis(self·kakao_unlink)를 가질 수 없다', () => {
    expect(parseMemberWithdrawalStatus({ ...PENDING, basis: 'self' })).toBeNull();
    expect(parseMemberWithdrawalStatus({ ...PENDING, basis: 'kakao_unlink' })).toBeNull();
  });

  it('처리 전 회원의 신청 예정은 request로 받는다(신청·처리 예정 시각·예정일 경과·진행 중 거래)', () => {
    expect(parseMemberWithdrawalStatus({ ...PENDING, request: REQUEST })).toEqual({ ...PENDING, request: REQUEST });
    const blockers = [{ code: 'active_order', count: 2, path: '/orders' }, { code: 'subscription_active', count: 1, path: '/my/subscriptions' }];
    expect(parseMemberWithdrawalStatus({ ...PENDING, request: { ...REQUEST, due: true, blockers } }))
      .toEqual({ ...PENDING, request: { ...REQUEST, due: true, blockers } });
  });

  it('request는 카카오 대기 알림과 함께 올 수 있고, 없으면 키를 만들지 않는다', () => {
    const unlink = { reason: 'UNLINK_FROM_APPS', eventAt: '2026-11-19T01:00:00.5+00:00', accountClosed: false };
    expect(parseMemberWithdrawalStatus({ ...PENDING, kakaoUnlink: unlink, request: REQUEST })).toEqual({ ...PENDING, kakaoUnlink: unlink, request: REQUEST });
    expect(parseMemberWithdrawalStatus(PENDING)).not.toHaveProperty('request');
  });

  it('처리를 마친 문서에는 request가 올 수 없다', () => {
    expect(parseMemberWithdrawalStatus({ ...STATUS, request: REQUEST })).toBeNull();
    expect(parseMemberWithdrawalStatus({ ...SELF, request: REQUEST })).toBeNull();
  });

  it.each([
    ['null', null],
    ['객체가 아님', 'scheduled'],
    ['신청 시각이 날짜가 아님', { ...REQUEST, requestedAt: 'yesterday' }],
    ['처리 예정 시각 없음', { ...REQUEST, scheduledFor: undefined }],
    ['처리 예정 시각이 시간대 없는 표기', { ...REQUEST, scheduledFor: '2027-01-01T01:00:00' }],
    ['due가 불리언이 아님', { ...REQUEST, due: 'false' }],
    ['blockers가 배열이 아님', { ...REQUEST, blockers: null }],
    ['blockers가 계약과 다름', { ...REQUEST, blockers: [{ code: 'active_order', count: 1, path: '/tickets' }] }],
    ['blockers의 코드가 모르는 값', { ...REQUEST, blockers: [{ code: 'toString', count: 1, path: '/settings' }] }],
  ])('모양이 다른 request는 문서 전체를 거절한다: %s', (_label, request) => {
    expect(parseMemberWithdrawalStatus({ ...PENDING, request })).toBeNull();
  });

  it('근거 표시는 본인 탈퇴 신청이다', () => {
    expect(memberWithdrawalBasisLabel({ basis: 'self', inquiryReference: null })).toBe('본인 탈퇴 신청');
    expect(memberWithdrawalBasisLabel(SELF as never)).toBe('본인 탈퇴 신청');
    /* 다른 근거의 표시는 그대로다. */
    expect(memberWithdrawalBasisLabel(STATUS)).toBe('문의 #1234');
  });

  it('처리 결과(processed·already_processed)도 본인 신청 근거로 받는다. 카카오 identity 수는 이 근거에 없다', () => {
    expect(parseMemberWithdrawalOutcome({ ...SELF, status: 'processed', suspended: true, erased: ERASED, revokedSessions: 2 }))
      .toEqual({ status: 'processed', withdrawal: SELF, erased: ERASED, revokedSessions: 2 });
    expect(parseMemberWithdrawalOutcome({ ...SELF, status: 'already_processed', revokedSessions: 0 }))
      .toEqual({ status: 'already_processed', withdrawal: SELF, revokedSessions: 0 });
    expect(parseMemberWithdrawalOutcome({ ...SELF, status: 'processed', erased: { ...ERASED, kakaoIdentities: 1 }, revokedSessions: 0 })).toBeNull();
    expect(parseMemberWithdrawalOutcome({ ...SELF, inquiryReference: 7, status: 'already_processed', revokedSessions: 0 })).toBeNull();
  });
});
