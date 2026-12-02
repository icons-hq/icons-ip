import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UNAVAILABLE_MEMBER_WITHDRAWAL_PRESENTATION, type MemberWithdrawalPresentation } from '@/lib/account-deletion';
import { PasswordResetRow, Settings } from './Settings';

interface MockActionState {
  errors?: {
    nickname?: string;
    avatar?: string;
    residenceCountry?: string;
    form?: string;
  };
  message?: string;
}

const mocks = vi.hoisted(() => ({
  kakaoLinkAction: vi.fn(),
  kakaoLinkState: {} as MockActionState,
  kakaoRewardAction: vi.fn(),
  kakaoRewardPending: false,
  kakaoRewardState: {} as MockActionState,
  marketingAction: vi.fn(),
  marketingPending: false,
  marketingState: {} as MockActionState,
  marketingSubmit: vi.fn(),
  profileAction: vi.fn(),
  profilePending: false,
  profileState: {} as MockActionState,
  profileSubmit: vi.fn(),
  resetAction: vi.fn(),
  resetPending: false,
  resetState: {} as { message?: string; errors?: { email?: string; form?: string } },
  resetSubmit: vi.fn(),
  residenceAction: vi.fn(),
  residencePending: false,
  residenceState: {} as MockActionState,
  uploadProfileAvatar: vi.fn(),
  withdrawalCancelAction: vi.fn(),
  withdrawalCancelState: {} as { error?: string; message?: string },
  withdrawalPending: false,
  withdrawalRequestAction: vi.fn(),
  withdrawalRequestState: {} as { error?: string; message?: string; reauth?: boolean },
  withdrawalSubmit: vi.fn(),
}));

vi.mock('@/app/login/actions', () => ({
  linkKakaoAccountAction: mocks.kakaoLinkAction,
  requestPasswordResetAction: mocks.resetAction,
}));

vi.mock('@/app/settings/actions', () => ({
  cancelMemberWithdrawalAction: mocks.withdrawalCancelAction,
  checkKakaoChannelRewardAction: mocks.kakaoRewardAction,
  requestMemberWithdrawalAction: mocks.withdrawalRequestAction,
  updateMarketingConsentAction: mocks.marketingAction,
  updateProfileAction: mocks.profileAction,
  updateResidenceCountryAction: mocks.residenceAction,
}));
vi.mock('@/lib/profile-upload.client', () => ({
  uploadProfileAvatar: mocks.uploadProfileAvatar,
}));
vi.mock('react', async () => {
  const actual = await vi.importActual<typeof import('react')>('react');
  return {
    ...actual,
    useActionState: (action: unknown) => {
      if (action === mocks.profileAction) {
        return [mocks.profileState, mocks.profileSubmit, mocks.profilePending];
      }
      if (action === mocks.marketingAction) {
        return [mocks.marketingState, mocks.marketingSubmit, mocks.marketingPending];
      }
      /* 회원 탈퇴 구역은 어느 상태로 그리든 신청·철회 두 액션을 모두 연결한다. */
      if (action === mocks.withdrawalRequestAction) {
        return [mocks.withdrawalRequestState, mocks.withdrawalSubmit, mocks.withdrawalPending];
      }
      if (action === mocks.withdrawalCancelAction) {
        return [mocks.withdrawalCancelState, mocks.withdrawalSubmit, mocks.withdrawalPending];
      }
      if (action === mocks.resetAction) {
        return [mocks.resetState, mocks.resetSubmit, mocks.resetPending];
      }
      if (action === mocks.residenceAction) return [mocks.residenceState, vi.fn(), mocks.residencePending];
      if (action === mocks.kakaoLinkAction) return [mocks.kakaoLinkState, vi.fn(), false];
      if (action === mocks.kakaoRewardAction) return [mocks.kakaoRewardState, vi.fn(), mocks.kakaoRewardPending];
      throw new Error('Unexpected settings action');
    },
  };
});

/** 신청 전·최근 로그인·막는 것 없음 — 탈퇴 신청 폼이 보이는 상태. */
const NONE_WITHDRAWAL: MemberWithdrawalPresentation = {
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

const SCHEDULED_WITHDRAWAL: MemberWithdrawalPresentation = {
  ...NONE_WITHDRAWAL,
  state: 'scheduled',
  requestedAt: '2026-12-02T01:00:00.000Z',
  scheduledFor: '2027-01-01T01:00:00.000Z',
};

function render(overrides: Partial<React.ComponentProps<typeof Settings>> = {}) {
  return renderToStaticMarkup(
    <Settings
      accountDeletion={UNAVAILABLE_MEMBER_WITHDRAWAL_PRESENTATION}
      accountDeletionRequestKey="123e4567-e89b-42d3-a456-426614174000"
      avatarInitial="아"
      avatarUrl="https://signed.example/avatar.png"
      email="fan@icons.gg"
      marketingConsent={null}
      isConfigured
      nickname="아이콘즈 팬"
      {...overrides}
    />,
  );
}

function statusMarkup(html: string, label: string) {
  const start = html.indexOf(`aria-label="${label}"`);
  const end = html.indexOf('<button', start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return html.slice(start, end);
}

describe('Settings', () => {
  beforeEach(() => {
    mocks.withdrawalPending = false;
    mocks.withdrawalCancelState = {};
    mocks.withdrawalRequestState = {};
    mocks.marketingPending = false;
    mocks.marketingState = {};
    mocks.profilePending = false;
    mocks.profileState = {};
    mocks.resetPending = false;
    mocks.resetState = {};
    mocks.uploadProfileAvatar.mockReset();
  });

  /* 탈퇴 상태를 읽지 못하면 신청 화면 대신 1:1 문의 접수 경로를 안내한다(원장 CUS-035). */
  it('routes withdrawal to a 1:1 inquiry when the withdrawal state could not be read', () => {
    const html = render();

    expect(html).toContain('지금은 탈퇴 신청 화면을 불러오지 못했어요');
    expect(html).toContain('href="/my/inquiries/new?category=account"');
    expect(html).toContain('1:1 문의로 탈퇴 요청하기');
    expect(html).not.toContain('name="requestKey"');
    expect(html).not.toContain('name="confirmed"');
    expect(html).not.toContain('탈퇴 철회');
  });

  /* 회원 탈퇴 신청(ADR-0054): 폼은 서버가 준 신청 키·선택 사유·확인 체크뿐이다. */
  it('renders the withdrawal request form with the issued key while exposing no target user identifier', () => {
    const html = render({ accountDeletion: NONE_WITHDRAWAL });

    expect(html).toContain('<input type="hidden" name="requestKey" value="123e4567-e89b-42d3-a456-426614174000"/>');
    expect(html).toContain('name="confirmed"');
    expect(html).toContain('name="reason"');
    expect(html).toContain('떠나시는 이유를 알려 주세요(선택)');
    expect(html).toContain('신청하면 30일 뒤에 탈퇴가 처리되고');
    expect(html).not.toContain('name="userId"');
    expect(html).not.toContain('name="confirmation"');
    expect(html).not.toContain('name="idempotencyKey"');
    /* 프로필·거주 국가·마케팅·탈퇴 네 폼 + 비밀번호 재설정 메일 폼. */
    expect(html.match(/<form /g)).toHaveLength(5);
    expect(html.match(/<form class="wc-settings__reset-form"/g)).toHaveLength(1);
    expect(html.match(/<form class="account-deletion-form"/g)).toHaveLength(1);
  });

  it('keeps the request form inside the last (danger) section after the policy links', () => {
    const html = render({ accountDeletion: NONE_WITHDRAWAL });

    expect(html.indexOf('id="settings-policy-heading"')).toBeLessThan(html.indexOf('wc-settings__danger'));
    expect(html.indexOf('wc-settings__danger')).toBeLessThan(html.indexOf('name="requestKey"'));
  });

  it('shows request-blocking items with their recovery paths and no form', () => {
    const html = render({
      accountDeletion: { ...NONE_WITHDRAWAL, requestBlockers: [{ code: 'subscription_active', count: 2, path: '/my/subscriptions' }] },
    });

    expect(html).toContain('탈퇴를 신청하기 전에 아래 항목을 먼저 정리해 주세요.');
    expect(html).toContain('정기배송 해지 2건');
    expect(html).toContain('href="/my/subscriptions"');
    expect(html).not.toContain('name="requestKey"');
    /* 탈퇴 폼이 없어 프로필·거주 국가·마케팅 세 폼 + 재설정 폼뿐이다. */
    expect(html.match(/<form /g)).toHaveLength(4);
  });

  it('shows pending trades before the first request without blocking it', () => {
    const html = render({
      accountDeletion: { ...NONE_WITHDRAWAL, pendingBlockers: [{ code: 'active_order', count: 2, path: '/orders' }] },
    });

    expect(html).toContain('진행 중인 거래는 신청 뒤에도 그대로 진행되고, 모두 끝난 뒤 탈퇴가 처리돼요.');
    expect(html).toContain('진행 중인 상품 주문 2건');
    expect(html).toContain('href="/orders"');
    expect(html).toContain('name="requestKey"');
  });

  it('asks for a fresh login instead of the form when the session is not recent', () => {
    const html = render({ accountDeletion: { ...NONE_WITHDRAWAL, recentAuth: false } });

    expect(html).toContain('안전을 위해 다시 로그인한 뒤 신청할 수 있어요.');
    expect(html).toContain('href="/login?next=%2Fsettings%2Fdelete-account&amp;reauth=1"');
    expect(html).not.toContain('name="requestKey"');
    expect(html.match(/<form /g)).toHaveLength(4);
  });

  it('shows the scheduled date and the cancel button once a withdrawal is requested', () => {
    const html = render({ accountDeletion: SCHEDULED_WITHDRAWAL });

    expect(html).toContain('data-member-withdrawal="scheduled"');
    expect(html).toContain('탈퇴 신청이 접수됐어요. 2027년 1월 1일에 탈퇴가 처리돼요.');
    expect(html).toContain('탈퇴 철회');
    expect(html).not.toContain('name="requestKey"');
    expect(html).not.toContain('name="confirmed"');
    /* 신청 폼 대신 철회 폼 하나. */
    expect(html.match(/<form /g)).toHaveLength(5);
    expect(html.match(/<form class="account-deletion-form"/g)).toHaveLength(1);
  });

  it('surfaces a withdrawal request error next to the form without touching the other sections', () => {
    mocks.withdrawalRequestState = { error: '먼저 정리해야 할 항목이 있어요. 아래 안내를 확인해 주세요.' };
    const html = render({ accountDeletion: NONE_WITHDRAWAL });

    expect(html).toContain('먼저 정리해야 할 항목이 있어요. 아래 안내를 확인해 주세요.');
    expect(statusMarkup(html, '프로필 저장 상태')).not.toContain('먼저 정리해야');
    expect(statusMarkup(html, '마케팅 동의 저장 상태')).not.toContain('먼저 정리해야');
  });

  it('renders independent profile and marketing forms with an editable signed avatar preview', () => {
    const html = render();

    /* 프로필·거주 국가·마케팅 세 폼 + 비밀번호 재설정 메일 폼(탈퇴 미가용이라 탈퇴 폼은 없다). */
    expect(html.match(/<form /g)).toHaveLength(4);
    expect(html.match(/<form class="wc-settings__reset-form"/g)).toHaveLength(1);
    expect(html).toContain('action=');
    expect(html).toContain('name="nickname"');
    expect(html).toContain('accept="image/jpeg,image/png,image/webp"');
    expect(html).toContain('프로필 저장');
    expect(html).toContain('변경사항 저장');
    expect(html).toContain('alt="프로필 아바타"');
    expect(html).toContain('src="https://signed.example/avatar.png"');

    const fileInput = html.match(/<input[^>]*id="settings-avatar"[^>]*>/)?.[0];
    expect(fileInput).toBeDefined();
    expect(fileInput).not.toContain('name=');
  });

  it('renders only the server-computed avatar initial, including the empty fallback', () => {
    const emojiHtml = render({ avatarInitial: '👩‍🎤', avatarUrl: null, nickname: 'ignored' });
    const emptyHtml = render({ avatarInitial: 'I', avatarUrl: null, nickname: '' });

    expect(emojiHtml).toContain('>👩‍🎤</span>');
    expect(emojiHtml).not.toContain('ignored</span>');
    expect(emptyHtml).toContain('>I</span>');
    expect(emptyHtml).not.toContain('alt="프로필 아바타"');
  });

  it('adds explicit focus-visible hooks to every editable settings control', () => {
    const html = render();

    expect(html).toContain('settings-nickname-control');
    expect(html).toContain('settings-avatar-input');
    expect(html).toContain('settings-profile-submit');
    /* 마케팅 체크박스는 S6에서 네이티브 컨트롤로 돌아왔다 — 프록시 스팬 없이
       wc-foundation 의 .wc-root :focus-visible 링이 직접 받는다. */
    expect(html).toContain('settings-marketing-input');
    expect(html).toContain('settings-marketing-submit');
    expect(html).not.toContain('outline:none');
  });

  it('keeps profile and marketing action pending states independent', () => {
    mocks.profilePending = true;
    const profileHtml = render();
    expect(profileHtml).toContain('저장 중');
    expect(profileHtml).toContain('settings-profile-submit" disabled=""');
    expect(profileHtml).not.toContain('settings-marketing-submit" disabled=""');

    mocks.profilePending = false;
    mocks.marketingPending = true;
    const marketingHtml = render();
    expect(marketingHtml).toContain('settings-marketing-submit" disabled=""');
    expect(marketingHtml).not.toContain('settings-profile-submit" disabled=""');
  });

  it('hides a stale profile success message while the next profile save is pending', () => {
    mocks.profileState = { message: '이전 프로필 저장 성공' };
    mocks.profilePending = true;

    const html = render();
    const profileStatus = statusMarkup(html, '프로필 저장 상태');

    expect(profileStatus).not.toContain('이전 프로필 저장 성공');
    expect(html).toContain('저장 중');
  });

  /* MY-09(11 §5.7): 비밀번호 변경 진입과 약관 링크를 둔다. 비밀번호 변경은 세션만으로 열리는 화면이 아니라
     계정 이메일로 보내는 재설정 링크(로그인 화면의 재설정과 같은 서버 액션)로만 들어간다 — l6-data-2. */
  it('offers the password change entry and the policy documents', () => {
    const html = render();
    const login = html.slice(html.indexOf('id="settings-login-heading"'), html.indexOf('id="settings-policy-heading"'));
    const policy = html.slice(html.indexOf('id="settings-policy-heading"'), html.indexOf('wc-settings__danger'));

    expect(login).not.toContain('/update-password');
    expect(login).not.toContain('href=');
    expect(login).toContain('<input type="hidden" name="email" value="fan@icons.gg"/>');
    expect(login).toContain('<input type="hidden" name="next" value="/settings"/>');
    expect(login).toMatch(/<button class="wc-settings__link-row" type="submit">/);
    expect(login).toContain('<strong>비밀번호 변경</strong>');
    expect(login).toContain('가입한 이메일로 재설정 링크를 보내요');
    expect(login).toContain('모든 기기에서 로그아웃');
    expect(policy).toContain('href="/legal/terms"');
    expect(policy).toContain('<strong>이용약관</strong>');
    expect(policy).toContain('href="/legal/privacy"');
    expect(policy).toContain('<strong>개인정보처리방침</strong>');
    /* 회원 탈퇴는 늘 맨 끝이다. */
    expect(html.indexOf('id="settings-policy-heading"')).toBeLessThan(html.indexOf('wc-settings__danger'));
  });

  /* L7 · MY-11: 레퍼런스 내 정보 수정의 '내 주소 관리' 자리는 주소록(배송지 관리)으로 들어가는 링크 행 하나다. */
  it('enters the address book once from settings, before the login and policy rows', () => {
    const html = render();
    const address = html.slice(html.indexOf('id="settings-address-heading"'), html.indexOf('id="settings-login-heading"'));
    const content = html.slice(html.indexOf('wc-mypage__content'));

    expect(address).toContain('>배송지</h2>');
    expect(address).toMatch(/<a class="wc-settings__link-row" href="\/my\/addresses">/);
    expect(address).toContain('<strong>배송지 관리</strong>');
    expect(address).toContain('주문서에서 불러올 배송지를 등록하고 기본 배송지를 정해요');
    expect(content.match(/href="\/my\/addresses"/g)).toHaveLength(1);
    expect(html.indexOf('id="settings-address-heading"')).toBeLessThan(html.indexOf('id="settings-login-heading"'));
  });

  it('reports the reset mail result in its own region and blocks resubmission while sending', () => {
    const resetStatus = (html: string) => {
      const start = html.indexOf('aria-label="비밀번호 재설정 메일 상태"');
      expect(start).toBeGreaterThan(-1);
      return html.slice(start, html.indexOf('</li>', start));
    };
    mocks.resetState = { message: '해당 이메일로 가입한 계정이 있다면 재설정 메일을 보냈습니다.' };
    const sent = resetStatus(render());
    expect(sent).toContain('role="status"');
    expect(sent).toContain('재설정 메일을 보냈습니다');

    mocks.resetState = { errors: { form: '비밀번호 재설정 요청이 너무 많습니다. 10분 후 다시 시도해주세요.' } };
    const blocked = resetStatus(render());
    expect(blocked).toContain('role="alert"');
    expect(blocked).not.toContain('role="status"');

    mocks.resetState = {};
    mocks.resetPending = true;
    const pending = render();
    /* L6 QA l6-qa-2: 보내는 중에도 disabled 를 달지 않는다 — 포커스된 버튼이 disabled 가 되면 포커스가 body 로
       빠져 키보드 사용자가 결과 행에서 이어가지 못한다. 비활성은 aria-disabled 로 알린다. */
    const pendingButton = pending.match(/<button class="wc-settings__link-row"[^>]*>/)?.[0];
    expect(pendingButton).toBe('<button class="wc-settings__link-row" aria-busy="true" aria-disabled="true" type="submit">');
    expect(pendingButton).not.toContain('disabled=""');
    expect(pending).toContain('보내는 중');
  });

  /* l6-qa-2: disabled 를 빼도 보내는 중의 두 번째 제출은 폼 action 에 닿지 않는다(onSubmit 이 기본 동작을 막으면
     React 는 폼 action 을 부르지 않는다). 대기 중이 아니면 막지 않는다. */
  it('blocks a second reset submission while sending without dropping focus', () => {
    const submit = (pending: boolean) => {
      mocks.resetPending = pending;
      /* useActionState 가 목이라 행을 함수로 불러 폼 요소의 onSubmit 을 직접 확인한다. */
      const row = PasswordResetRow({ email: 'fan@icons.gg', isConfigured: true });
      const form = (row.props as { children: React.ReactElement[] }).children[0] as React.ReactElement<{ onSubmit: (event: { preventDefault: () => void }) => void }>;
      const preventDefault = vi.fn();
      form.props.onSubmit({ preventDefault });
      return preventDefault;
    };

    expect(submit(true)).toHaveBeenCalledTimes(1);
    expect(submit(false)).not.toHaveBeenCalled();
  });

  it('disables the reset mail without an account email or Supabase config', () => {
    expect(render({ email: '' })).toMatch(/<button class="wc-settings__link-row" disabled="" type="submit">/);
    expect(render({ isConfigured: false })).toMatch(/<button class="wc-settings__link-row" disabled="" type="submit">/);
  });

  it('keeps profile and marketing feedback inside their own status regions', () => {
    mocks.profileState = {
      errors: {
        avatar: '프로필 이미지 오류',
        form: '프로필 저장 오류',
        nickname: '닉네임 오류',
      },
      message: '프로필 저장 성공',
    };
    mocks.marketingState = {
      errors: { form: '마케팅 저장 오류' },
      message: '마케팅 저장 성공',
    };

    const html = render();
    const profileStatus = statusMarkup(html, '프로필 저장 상태');
    const marketingStatus = statusMarkup(html, '마케팅 동의 저장 상태');

    expect(profileStatus).toContain('닉네임 오류');
    expect(profileStatus).toContain('프로필 이미지 오류');
    expect(profileStatus).toContain('프로필 저장 오류');
    expect(profileStatus).toContain('프로필 저장 성공');
    expect(profileStatus).not.toContain('마케팅 저장 오류');
    expect(profileStatus).not.toContain('마케팅 저장 성공');

    expect(marketingStatus).toContain('마케팅 저장 오류');
    expect(marketingStatus).toContain('마케팅 저장 성공');
    expect(marketingStatus).not.toContain('프로필 저장 오류');
    expect(marketingStatus).not.toContain('프로필 저장 성공');
  });
});

/* 10/14 회의 S4 — 설정에서도 이메일·SMS 수신 동의를 각각 바꾼다. 동의 중이면 동의일을 보여 준다. */
/* 거주 국가·지역(2026-12-02). 성인 인증 화면이 거주 국가만으로 막힌 회원을 #residence-country로 보낸다. */
describe('Settings residence country', () => {
  beforeEach(() => {
    mocks.residencePending = false;
    mocks.residenceState = {};
  });

  it('anchors its own form with the current country and a save button', () => {
    const html = render({ residenceCountry: 'KR' });
    const form = html.slice(html.indexOf('aria-labelledby="settings-residence-heading"'), html.indexOf('settings-residence-submit'));
    expect(form).toContain('id="residence-country"');
    expect(form).toContain('거주 국가·지역</h2>');
    expect(form).toContain('대한민국');
    expect(form).toContain('id="settings-residence-country"');
    expect(html).toContain('거주 국가 저장');
    /* 저장된 값 그대로면 저장할 것이 없다 — 다른 국가를 고르면 열린다(브라우저 QA). */
    expect(html).toContain('settings-residence-submit" disabled=""');
  });

  it('asks for a choice when nothing was recorded at signup', () => {
    const html = render();
    expect(html).toContain('국가·지역 선택');
    expect(html).toContain('settings-residence-submit" disabled=""');
  });

  it('keeps its feedback and pending state apart from the profile form', () => {
    mocks.residenceState = { errors: { residenceCountry: '목록에서 거주 국가·지역을 선택해주세요.' } };
    const invalid = render({ residenceCountry: 'CN' });
    expect(statusMarkup(invalid, '거주 국가 저장 상태')).toContain('id="settings-residence-country-error"');
    expect(invalid).toContain('aria-describedby="settings-residence-country-error"');
    expect(statusMarkup(invalid, '프로필 저장 상태')).not.toContain('거주 국가');

    mocks.residenceState = { message: '거주 국가를 저장했어요.' };
    expect(statusMarkup(render({ residenceCountry: 'CN' }), '거주 국가 저장 상태')).toContain('거주 국가를 저장했어요.');

    mocks.residencePending = true;
    const pending = render({ residenceCountry: 'CN' });
    expect(pending).toContain('settings-residence-submit" disabled=""');
    expect(pending).not.toContain('settings-profile-submit" disabled=""');
    expect(statusMarkup(pending, '거주 국가 저장 상태')).not.toContain('거주 국가를 저장했어요.');
  });
});

describe('Settings marketing channels', () => {
  it('renders one optional row per channel with the current choice and consent date', () => {
    const html = render({ marketingConsent: {
      marketing: true,
      email: { agreed: true, agreedAt: '2026-10-27T03:00:00.000Z', withdrawnAt: null, noticeVersion: 'marketing-channels-v1', source: 'onboarding' },
      sms: { agreed: false, agreedAt: null, withdrawnAt: '2026-10-27T04:00:00.000Z', noticeVersion: 'marketing-channels-v1', source: 'settings' },
    } });

    const inputs = [...html.matchAll(/<input class="settings-marketing-input"[^>]*>/g)].map(([tag]) => tag);
    expect(inputs).toHaveLength(2);
    expect(inputs[0]).toContain('name="marketingEmail"'); expect(inputs[0]).toContain('checked=""');
    expect(inputs[1]).toContain('name="marketingSms"'); expect(inputs[1]).not.toContain('checked');
    expect(html).toContain('마케팅 정보 수신 동의 (이메일)');
    expect(html).toContain('마케팅 정보 수신 동의 (SMS)');
    expect(html).toContain('2026. 10. 27. 동의');
    expect(html).not.toContain('name="marketing"');
  });
});

describe('Settings marketing consent edge states', () => {
  /* 이관 동의는 실제 동의 시각이 기록된 적이 없다 — 날짜 대신 기존 동의로 말한다. */
  it('labels a migrated consent without a fabricated date', () => {
    const html = render({ marketingConsent: { marketing: true, sms: null,
      email: { agreed: true, agreedAt: '2026-07-01T00:00:00.000Z', withdrawnAt: null, noticeVersion: 'marketing-legacy-v0', source: 'legacy' } } });
    expect(html).toContain('기존 동의(기록 전)');
    expect(html).not.toContain('2026. 7. 1. 동의');
  });

  /* 알림함 마케팅 소식의 '마케팅 수신 동의 관리' 링크로 온 고객이 두 수단을 끄면 알림함도 끊긴다는 것을 본다. */
  it('anchors the consent form and says the in-app feed follows either channel', () => {
    const html = render();
    expect(html).toContain('id="marketing-consent"');
    expect(html).toContain('두 수단을 모두 끄면 알림함 마케팅 소식도 받지 않아요');
  });

  /* 상태를 못 읽었는데 미동의로 그려 저장하면 실제 동의를 철회한다 — 폼을 잠그고 이유를 말한다. */
  it('locks the marketing form when the consent state could not be read', () => {
    const html = render({ marketingConsentUnavailable: true });
    const inputs = [...html.matchAll(/<input class="settings-marketing-input"[^>]*>/g)].map(([tag]) => tag);
    expect(inputs).toHaveLength(2);
    for (const input of inputs) expect(input).toContain('disabled=""');
    expect(html).toMatch(/settings-marketing-submit"[^>]*disabled=""|disabled=""[^>]*settings-marketing-submit"/);
    expect(html).toContain('마케팅 정보 수신 동의를 불러오지 못했어요');
  });
});


/* 1014-010 — 카카오톡 채널 스위치가 켜지면(또는 이미 동의한 회원이면) 카카오톡 수신 동의 줄이 더해진다. */
describe('Settings kakao marketing channel', () => {
  it('draws the kakao row with the v2 notice and marks the form as offering kakao', () => {
    const html = render({
      marketingChannels: ['email', 'sms', 'kakao'],
      marketingConsent: {
        marketing: true,
        email: null,
        sms: null,
        kakao: { agreed: true, agreedAt: '2026-11-11T01:00:00.000Z', withdrawnAt: null, noticeVersion: 'marketing-channels-v2', source: 'settings' },
      },
    });

    expect(html).toContain('마케팅 정보 수신 동의 (카카오톡) <em class="wc-auth__opt">선택</em>');
    expect(html).toMatch(/<input[^>]*name="marketingKakao"[^>]*checked=""|<input[^>]*checked=""[^>]*name="marketingKakao"/);
    expect(html).toContain('<input type="hidden" name="marketingKakaoOffered" value="1"/>');
    expect(html).toContain('카카오톡은 엑스스퀘어 카카오톡 채널 메시지로 보내 드려요.');
    expect(html).toContain('이메일·SMS·카카오톡 중 하나라도');
  });

  it('keeps the two rows and no kakao marker by default', () => {
    const html = render();
    expect(html).not.toContain('marketingKakao');
    expect(html).not.toContain('카카오톡');
  });
});

/* 리뷰 F10 — 카카오톡 채널 스위치가 켜졌을 때만 [카카오 계정 연결]·채널 추가·[친구 추가 쿠폰 받기]를 그린다. */
describe('Settings kakao channel section', () => {
  beforeEach(() => {
    mocks.kakaoLinkState = {};
    mocks.kakaoRewardState = {};
    mocks.kakaoRewardPending = false;
  });

  const section = (html: string) => {
    const start = html.indexOf('<section aria-labelledby="settings-kakao-heading"');
    expect(start).toBeGreaterThan(-1);
    return html.slice(start, html.indexOf('</section>', start) + '</section>'.length);
  };

  it('offers members without Kakao the account link that also adds the channel', () => {
    const html = section(render({ kakaoChannel: { channelPublicId: '_IconsTest', linked: false, couponOffered: true } }));

    expect(html).toContain('id="kakao-channel"');
    expect(html).toContain('data-kakao-account-link');
    expect(html).toContain('<strong>카카오 계정 연결</strong>');
    expect(html).toContain('같은 동의 화면에서 엑스스퀘어 카카오톡 채널을 추가할 수 있어요. 채널을 추가하면 친구 추가 쿠폰을 한 번 드려요.');
    expect(html).not.toContain('data-kakao-channel-reward');
    expect(html).not.toContain('pf.kakao.com');
  });

  it('gives a linked member the channel link and the coupon check with its own status region', () => {
    mocks.kakaoRewardState = { errors: { form: '아직 엑스스퀘어 카카오톡 채널이 친구로 추가되지 않았어요. 채널을 추가한 뒤 다시 눌러주세요.' } };
    const html = section(render({
      kakaoChannel: { channelPublicId: '_IconsTest', linked: true, couponOffered: true, notice: { tone: 'status', message: '카카오 계정을 연결했어요.' } },
    }));

    expect(html).toContain('<div class="wc-auth__status" role="status">카카오 계정을 연결했어요.</div>');
    expect(html).toContain('href="https://pf.kakao.com/_IconsTest/friend" rel="noopener noreferrer" target="_blank"');
    expect(html).toContain('data-kakao-channel-reward');
    expect(html).toContain('<strong>친구 추가 쿠폰 받기</strong>');
    expect(html).toMatch(/aria-label="친구 추가 쿠폰 상태"[^>]*><div class="wc-auth__alert" role="alert">아직 엑스스퀘어 카카오톡 채널이/);
    expect(html).not.toContain('data-kakao-account-link');
  });

  it('omits the coupon check when no friend coupon is configured', () => {
    const html = section(render({ kakaoChannel: { channelPublicId: '_IconsTest', linked: true, couponOffered: false } }));

    expect(html).toContain('pf.kakao.com/_IconsTest/friend');
    expect(html).not.toContain('data-kakao-channel-reward');
  });

  it('draws nothing while the kakao channel switch is off', () => {
    const html = render();

    expect(html).not.toContain('settings-kakao-heading');
    expect(html).not.toContain('카카오 계정 연결');
  });
});
