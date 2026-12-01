import { describe, expect, it } from 'vitest';
import {
  authCallbackUrl,
  authErrorMessage,
  authNextCookieValue,
  authNextPathFromCookie,
  authSignUpErrorMessage,
  ACCOUNT_INQUIRY_PATH,
  isAccountDeletionEntryPath,
  isAccountSuspended,
  isOnboarded,
  nextPathWithSearch,
  passwordResetErrorLoginPath,
  passwordResetErrorMessage,
  passwordResetSuccessLoginPath,
  passwordUpdateErrorMessage,
  postAuthenticationPath,
  safeNextPath,
  signupConfirmedLoginPath,
  updatePasswordPath,
  updatePasswordSessionReadyPath,
  type ProfileForOnboarding,
} from './onboarding';

const completeProfile = (overrides: Partial<ProfileForOnboarding> = {}): ProfileForOnboarding => ({
  email: 'fan@icons.gg',
  nickname: 'neonfan',
  birth_date: '2000-01-01',
  consents: {
    terms: true,
    privacy: true,
    marketing: false,
  },
  onboarded_at: '2026-06-22T00:00:00.000Z',
  suspended_at: null,
  ...overrides,
});

describe('isAccountSuspended', () => {
  it('treats only a populated suspension timestamp as suspended', () => {
    expect(isAccountSuspended(null)).toBe(false);
    expect(isAccountSuspended({ suspended_at: null })).toBe(false);
    expect(isAccountSuspended({ suspended_at: '2026-07-17T00:00:00.000Z' })).toBe(true);
  });
});

describe('isOnboarded', () => {
  it('returns false when profile is missing', () => {
    expect(isOnboarded(null)).toBe(false);
  });

  it.each([
    ['email', { email: null }],
    ['nickname', { nickname: '   ' }],
    ['birth date', { birth_date: null }],
    ['onboarded timestamp', { onboarded_at: null }],
    ['terms consent', { consents: { terms: false, privacy: true, marketing: false } }],
    ['privacy consent', { consents: { terms: true, privacy: false, marketing: false } }],
  ])('returns false when %s is missing', (_label, overrides) => {
    expect(isOnboarded(completeProfile(overrides))).toBe(false);
  });

  it('returns false when birth date is in the future', () => {
    expect(isOnboarded(completeProfile({ birth_date: '2999-01-01' }))).toBe(false);
  });

  it('accepts the authenticated user email when the profile email is missing', () => {
    expect(isOnboarded(completeProfile({ email: null }), 'fan@icons.gg')).toBe(true);
  });

  it('returns true when required fields are complete and marketing consent is false', () => {
    expect(isOnboarded(completeProfile())).toBe(true);
  });
});

describe('safeNextPath', () => {
  it('keeps safe relative paths', () => {
    expect(safeNextPath('/community')).toBe('/community');
  });

  it('keeps safe relative paths with query and hash', () => {
    expect(safeNextPath('/community?sort=hot#feed')).toBe('/community?sort=hot#feed');
  });

  it.each([
    'https://evil.example',
    '//evil.example',
    '/\\\\evil.example',
    '/%5C%5Cevil.example',
    '/%2f%2fevil.example',
    '',
    null,
    undefined,
  ])('falls back for unsafe path %s', (value) => {
    expect(safeNextPath(value)).toBe('/');
  });

  it.each([
    '/..//evil.example',
    '%2F..%2F%2Fevil.example',
    '/a/..//evil.example',
    '/%2e%2e//evil.example',
    '/%252e%252e//evil.example',
    '/.//evil.example',
    '/%2e//evil.example',
    '/.%09.//evil.example',
    '/..%0A//evil.example',
    '/..//evil.example/path?x=1#y',
  ])('falls back when dot-segment normalization turns %s into a protocol-relative path', (value) => {
    expect(safeNextPath(value)).toBe('/');
  });

  it.each(['/%09/[', '/%0A/%20'])('falls back instead of throwing when %s does not parse as a URL', (value) => {
    expect(safeNextPath(value)).toBe('/');
  });

  // 로그인 페이지 → postAuthenticationPath, 온보딩 페이지 → 완료 액션처럼 한 번 정제된 값이
  // 다시 정제된다. 한 겹 더 인코딩한 점 조각이 두 번째 디코드에서 `..`로 살아나도 같은 출처에 머문다.
  it.each([
    '/..//evil.example',
    '/%25252e%25252e//evil.example',
    '/%252F%252Fevil.example',
    '/%255C%255Cevil.example',
  ])('keeps %s on the same origin even when sanitized twice', (value) => {
    const once = safeNextPath(value);
    const twice = safeNextPath(once);

    for (const path of [once, twice]) {
      expect(new URL(path, 'https://iconsip.com/onboarding').origin).toBe('https://iconsip.com');
    }
  });

  it('resolves same-origin dot segments', () => {
    expect(safeNextPath('/a/../b')).toBe('/b');
  });

  it('keeps a path with query and hash unchanged', () => {
    expect(safeNextPath('/shop?x=1#y')).toBe('/shop?x=1#y');
  });
});

describe('postAuthenticationPath', () => {
  it('lets an authenticated user return to the self-service deletion route before onboarding', () => {
    expect(postAuthenticationPath(null, 'fan@icons.gg', '/settings/delete-account')).toBe(
      '/settings/delete-account',
    );
  });

  it('keeps onboarding mandatory for every other protected destination', () => {
    expect(postAuthenticationPath(null, 'fan@icons.gg', '/orders')).toBe(
      '/onboarding?next=%2Forders',
    );
  });

  /* 탈퇴 요청은 1:1 계정 문의로 받는다(원장 CUS-035) — 온보딩·정지 게이트를 건너뛰는 경로는 탈퇴 화면과 계정 문의 작성뿐이다. */
  it('also returns to the account inquiry route used for withdrawal requests, and nothing broader', () => {
    expect(ACCOUNT_INQUIRY_PATH).toBe('/my/inquiries/new?category=account');
    expect(postAuthenticationPath(null, 'fan@icons.gg', ACCOUNT_INQUIRY_PATH)).toBe(ACCOUNT_INQUIRY_PATH);
    expect(isAccountDeletionEntryPath('/settings/delete-account')).toBe(true);
    for (const other of ['/my/inquiries/new', '/my/inquiries/new?category=order', '/my/inquiries/new?category=account&orderId=x', '/my/inquiries']) {
      expect(isAccountDeletionEntryPath(other)).toBe(false);
    }
    /* 답변 알림 메일의 문의 스레드 링크 — 정확한 uuid 경로만. 유형 판정은 스레드 화면이 한다. */
    const thread = '/my/inquiries/11111111-1111-4111-8111-111111111111';
    expect(isAccountDeletionEntryPath(thread)).toBe(true);
    expect(postAuthenticationPath(null, 'fan@icons.gg', thread)).toBe(thread);
    for (const other of ['/my/inquiries/not-a-uuid', `${thread}/edit`, `${thread}?x=1`, `${thread}#reply`, '/my/inquiries/11111111-1111-4111-8111-11111111111']) {
      expect(isAccountDeletionEntryPath(other)).toBe(false);
    }
    expect(postAuthenticationPath(null, 'fan@icons.gg', '/my/inquiries/new?category=order')).toBe(
      '/onboarding?next=%2Fmy%2Finquiries%2Fnew%3Fcategory%3Dorder',
    );
  });
});

describe('nextPathWithSearch', () => {
  it('returns the pathname when search params are empty', () => {
    expect(nextPathWithSearch('/community', new URLSearchParams())).toBe('/community');
  });

  it('keeps the current query string for auth redirects', () => {
    expect(nextPathWithSearch('/community', new URLSearchParams({ channel: '전체', sort: '인기순' }))).toBe(
      '/community?channel=%EC%A0%84%EC%B2%B4&sort=%EC%9D%B8%EA%B8%B0%EC%88%9C',
    );
  });
});

describe('authCallbackUrl', () => {
  it('builds the exact production auth callback URL allowed by Supabase', () => {
    expect(authCallbackUrl('https://iconsip.com')).toBe('https://iconsip.com/auth/callback');
  });
});

describe('auth next cookie helpers', () => {
  it('round-trips a safe next path for the auth callback cookie', () => {
    const value = authNextCookieValue('/community?sort=hot#feed');

    expect(authNextPathFromCookie(value)).toBe('/community?sort=hot#feed');
  });

  it('falls back to root when the cookie value is unsafe', () => {
    expect(authNextPathFromCookie(authNextCookieValue('https://evil.example'))).toBe('/');
    expect(authNextPathFromCookie('%')).toBe('/');
  });
});

describe('authErrorMessage', () => {
  it.each([
    ['otp_expired', '만료되었거나 이미 사용'],
    ['missing_code', '다시 열어주세요'],
    ['email_address_invalid', '이메일 주소'],
    ['weak_password', '비밀번호'],
    ['over_email_send_rate_limit', '잠시 후'],
    ['over_request_rate_limit', '요청이 너무 많습니다'],
    ['unknown_provider_error', '인증을 완료하지 못했습니다'],
  ])('maps %s to an actionable Korean message', (code, expected) => {
    expect(authErrorMessage(code)).toContain(expected);
  });

  it.each(['flow_state_expired', 'flow_state_not_found', 'bad_code_verifier', 'bad_oauth_callback', 'exchange_failed', 'pkce_code_verifier_not_found'])(
    'tells %s (code exchange failure) users their email may already be confirmed and to sign in',
    (code) => {
      const message = authErrorMessage(code);

      expect(message).toContain('이메일 인증은 완료되었을 수 있습니다');
      expect(message).toContain('로그인');
      expect(message).not.toBe(authErrorMessage('otp_expired'));
    },
  );

  it('does not push confirmed users back into repeat sign-up on exchange failure', () => {
    expect(authErrorMessage('exchange_failed')).not.toContain('회원가입');
  });
});

describe('password reset paths and messages', () => {
  it('keeps recovery errors separate from signup confirmation guidance', () => {
    const message = passwordResetErrorMessage('pkce_code_verifier_not_found');

    expect(message).toContain('가장 최근에 받은 재설정 메일');
    expect(message).not.toContain('이메일 인증은 완료');
  });

  it.each([
    ['otp_expired', '만료되었거나 이미 사용'],
    ['link_expired_or_used', '만료되었거나 이미 사용'],
    ['missing_code', '올바르게 열리지 않았습니다'],
    ['flow_state_expired', '가장 최근에 받은 재설정 메일'],
    ['browser_mismatch', '가장 최근에 받은 재설정 메일'],
    ['session_not_found', '세션이 만료'],
    ['recovery_unavailable', '잠시 후'],
    ['unknown', '비밀번호 재설정을 완료하지 못했습니다'],
  ])('maps recovery callback error %s', (code, expected) => {
    expect(passwordResetErrorMessage(code)).toContain(expected);
  });

  it('builds reset, update, and success routes with a normalized same-origin next path', () => {
    expect(passwordResetErrorLoginPath('otp_expired', '/community?sort=hot')).toBe(
      '/login?mode=reset&reset_error=otp_expired&next=%2Fcommunity%3Fsort%3Dhot',
    );
    expect(updatePasswordPath('/community?sort=hot')).toBe('/update-password?next=%2Fcommunity%3Fsort%3Dhot');
    expect(updatePasswordSessionReadyPath('/community?sort=hot')).toBe(
      '/update-password?session_ready=1&next=%2Fcommunity%3Fsort%3Dhot',
    );
    expect(passwordResetSuccessLoginPath('/community?sort=hot')).toBe(
      '/login?password_reset=success&next=%2Fcommunity%3Fsort%3Dhot',
    );

    expect(passwordResetErrorLoginPath('otp_expired', 'https://evil.example')).not.toContain('evil');
    expect(updatePasswordPath('//evil.example')).toBe('/update-password');
    expect(updatePasswordSessionReadyPath('//evil.example')).toBe('/update-password?session_ready=1');
    expect(passwordResetSuccessLoginPath('https://evil.example')).toBe('/login?password_reset=success');
  });

  /* 가입 확인 코드로 이메일 확인은 끝났지만 비밀번호 로그인 세션을 만들지 못했을 때(새로고침 등, 리뷰 F1). */
  it('builds the signup-confirmed sign-in route with a normalized next path', () => {
    expect(signupConfirmedLoginPath('/community?sort=hot')).toBe(
      '/login?mode=signin&signup_confirmed=1&next=%2Fcommunity%3Fsort%3Dhot',
    );
    expect(signupConfirmedLoginPath()).toBe('/login?mode=signin&signup_confirmed=1');
    expect(signupConfirmedLoginPath('https://evil.example')).toBe('/login?mode=signin&signup_confirmed=1');
  });
});

describe('passwordUpdateErrorMessage', () => {
  it.each([
    ['weak_password', '보안 조건'],
    ['same_password', '현재 비밀번호와 다르게'],
    ['session_expired', '세션이 만료'],
    ['session_not_found', '세션이 만료'],
    ['reauthentication_needed', '세션이 만료'],
    ['current_password_required', '세션이 만료'],
    ['current_password_invalid', '세션이 만료'],
    ['unknown', '비밀번호를 변경하지 못했습니다'],
  ])('maps %s without exposing provider details', (code, expected) => {
    expect(passwordUpdateErrorMessage({ code, message: 'private provider detail' })).toContain(expected);
    expect(passwordUpdateErrorMessage({ code, message: 'private provider detail' })).not.toContain('private');
  });
});

describe('authSignUpErrorMessage', () => {
  it('does not reveal whether an email is already registered', () => {
    const message = authSignUpErrorMessage({ code: 'user_already_exists', message: 'User already registered' });

    expect(message).toContain('가입 요청을 처리하지 못했습니다');
    expect(message).not.toContain('이미 가입');
  });

  it('explains email send rate limits without exposing account existence', () => {
    expect(authSignUpErrorMessage({ code: 'over_email_send_rate_limit' })).toContain('확인 메일 요청이 너무 많습니다');
  });
});

describe('isOnboarded phone re-verification', () => {
  const complete = {
    email: 'fan@icons.gg', nickname: 'fan', birth_date: '2000-01-01',
    consents: { terms: true, privacy: true }, onboarded_at: '2026-07-01T00:00:00.000Z',
  };

  /* 번호를 다른 계정에 옮겨 간 회원은 다시 인증할 때까지 보호 액션 전에 온보딩(인증 단계)으로 간다. */
  it('treats a member needing phone re-verification as not onboarded', () => {
    expect(isOnboarded(complete)).toBe(true);
    expect(isOnboarded({ ...complete, phone_reverification_required: false })).toBe(true);
    expect(isOnboarded({ ...complete, phone_reverification_required: true })).toBe(false);
  });
});
