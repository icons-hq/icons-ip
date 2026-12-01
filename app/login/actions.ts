'use server';

import { createHmac, timingSafeEqual } from 'node:crypto';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { isSignupCode } from '@/lib/auth/signup-code.mjs';
import {
  AUTH_CALLBACK_PATH,
  AUTH_RECOVERY_CALLBACK_PATH,
  AUTH_RECOVERY_NEXT_COOKIE_NAME,
  AUTH_NEXT_COOKIE_NAME,
  ACCOUNT_SUSPENDED_PATH,
  isAccountDeletionEntryPath,
  authCallbackUrl,
  authRecoveryCallbackUrl,
  authSignUpErrorMessage,
  isAccountSuspended,
  onboardingPath,
  postAuthenticationPath,
  safeNextPath,
  signupCodeErrorMessage,
  signupConfirmedLoginPath,
} from '@/lib/auth/onboarding';
import {
  AUTH_NEXT_RECOVERY_MAX_AGE_SECONDS,
  AUTH_NEXT_SIGNUP_MAX_AGE_SECONDS,
  AUTH_PASSWORD_RESET_COOKIE_MAX_AGE_SECONDS,
  AUTH_PASSWORD_RESET_COOKIE_NAME,
  authCookieSecret,
  consumePasswordResetAttempt,
  signedAuthNextCookieValue,
  type AuthNextPurpose,
} from '@/lib/auth/recovery.server';
import {
  authMailLimitedWait,
  captchaFailedMessage,
  captchaTokenFromForm,
  consumeAuthMailAttempt,
  isCaptchaError,
  logAuthMailLimit,
  requestClientIp,
  type AuthMailAction,
} from '@/lib/auth/mail-abuse.server';
import { getProfileForUser } from '@/lib/auth/server';
import { isPasswordSessionAccessToken } from '@/lib/auth/session-amr';
import { hasKakaoIdentity, KAKAO_LINK_SETTINGS_PATH } from '@/lib/kakao/account-link';
import { KAKAO_CHANNEL_LOGIN_SCOPE, kakaoChannelConfig } from '@/lib/kakao/channel-config.server';
import { getSupabaseConfig } from '@/lib/supabase/config';
import { createClient } from '@/lib/supabase/server';
import { AUTH_SESSION_ONLY_COOKIE, sessionOnlyPreferenceCookie } from '@/lib/supabase/session-persistence';
import { CANONICAL_AUTH_ORIGIN, trustedAuthOrigin } from '@/lib/auth/trusted-origin';

export interface AuthActionState {
  message?: string;
  errors?: {
    email?: string;
    password?: string;
    code?: string;
    form?: string;
  };
  /**
   * 가입 확인 메일을 보낸 이메일(정규화된 값). 화면은 이 값이 있으면 같은 자리에서 확인 코드 입력 단계를
   * 연다(10/14 회의 1014-004). 메일의 확인 링크도 그대로 동작한다.
   */
  pendingSignupEmail?: string;
}

export interface SignOutActionState {
  errors?: {
    form?: string;
  };
}

export type SocialAuthProvider = 'google' | 'apple' | 'kakao';

interface Credentials {
  email: string;
  password: string;
  next: string;
}

interface SignupResendState {
  emailHash: string;
  resendCount: number;
  windowStartedAt: number;
}

interface AuthErrorLike {
  code?: string | null;
  message?: string | null;
  status?: number | null;
}

const AUTH_SIGNUP_RESEND_COOKIE_NAME = 'icons_auth_signup_resend';
const AUTH_SIGNUP_RESEND_COOKIE_MAX_AGE_SECONDS = 24 * 60 * 60;
const AUTH_SIGNUP_RESEND_STATE_MAX_AGE_MS = AUTH_SIGNUP_RESEND_COOKIE_MAX_AGE_SECONDS * 1000;
const AUTH_SIGNUP_RESEND_WINDOW_MS = 10 * 60 * 1000;
const AUTH_SIGNUP_RESEND_MAX_ATTEMPTS = 3;
/* 확인 메일에는 확인 코드와 확인 링크가 함께 있다(supabase/templates/confirmation.html). 화면은 코드 입력을
   먼저 안내하고, 링크도 계속 동작한다. */
const SIGNUP_CONFIRMATION_SENT_MESSAGE = '가입 확인 메일을 보냈습니다. 메일에 적힌 확인 코드를 아래에 입력해주세요. 메일이 보이지 않으면 스팸함을 확인해주세요. 이미 가입한 이메일이라면 로그인도 시도할 수 있습니다.';
const SIGNUP_CONFIRMATION_RESENT_MESSAGE = '새 확인 메일을 보냈습니다. 가장 최근에 받은 메일의 확인 코드를 입력해주세요.';
const SIGNUP_CODE_FORMAT_MESSAGE = '메일로 받은 확인 코드 전체를 숫자로 입력해주세요.';
const SIGNUP_CODE_EMAIL_MISSING_MESSAGE = '확인할 이메일을 찾지 못했습니다. 회원가입을 다시 시작해주세요.';
const SIGNUP_CODE_RESTART_MESSAGE = '코드를 다시 받으려면 [다른 이메일로 가입하기]를 눌러 같은 이메일로 회원가입을 다시 제출해주세요.';
/* SNS로 가입한 계정은 비밀번호가 없어 이메일 로그인이 늘 실패한다(2026-12-01 CS: Apple 가입을 잊고 비밀번호를 찾았다).
   계정이 있는지는 알리지 않고 모든 실패에 같은 문구로 SNS 버튼을 짚는다. */
const SIGN_IN_FAILED_MESSAGE = '이메일 또는 비밀번호를 확인해주세요. Google·카카오·Apple로 가입했다면 비밀번호가 없으니 아래 SNS 버튼으로 로그인해주세요.';
const PASSWORD_RESET_SENT_MESSAGE = '해당 이메일로 가입한 계정이 있다면 재설정 메일을 보냈습니다. 가장 최근에 받은 메일의 링크를 열어주세요.';
const SOCIAL_AUTH_PROVIDERS = new Set<SocialAuthProvider>(['google', 'apple', 'kakao']);
const SOCIAL_AUTH_UNAVAILABLE_MESSAGE = '현재 해당 소셜 로그인을 사용할 수 없습니다. 잠시 후 다시 시도해주세요.';
const KAKAO_LINK_UNAVAILABLE_MESSAGE = '지금은 카카오 계정을 연결할 수 없어요. 잠시 후 다시 시도해주세요.';

type CookieStore = Awaited<ReturnType<typeof cookies>>;

function readString(formData: FormData, key: string) {
  const value = formData.get(key);
  return typeof value === 'string' ? value : '';
}

function socialAuthProvider(value: FormDataEntryValue | null): SocialAuthProvider | null {
  return typeof value === 'string' && SOCIAL_AUTH_PROVIDERS.has(value as SocialAuthProvider)
    ? value as SocialAuthProvider
    : null;
}

function validateCredentials(formData: FormData): { ok: true; credentials: Credentials } | { ok: false; state: AuthActionState } {
  const email = readString(formData, 'email').trim();
  const password = readString(formData, 'password');
  const next = safeNextPath(formData.get('next'));
  const errors: NonNullable<AuthActionState['errors']> = {};

  if (!email) errors.email = '이메일을 입력해주세요.';
  if (!password) errors.password = '비밀번호를 입력해주세요.';

  if (Object.keys(errors).length) return { ok: false, state: { errors } };
  return { ok: true, credentials: { email, password, next } };
}

async function requestOrigin() {
  const headersList = await headers();
  const origin = trustedAuthOrigin(headersList.get('origin'));
  if (origin) return origin;

  const host = headersList.get('x-forwarded-host') ?? headersList.get('host');
  if (!host) return CANONICAL_AUTH_ORIGIN;

  const firstHost = host.split(',')[0]?.trim();
  if (!firstHost) return CANONICAL_AUTH_ORIGIN;

  const firstProto = (headersList.get('x-forwarded-proto') ?? '').split(',')[0]?.trim();
  const proto = firstProto || (firstHost.startsWith('localhost') || firstHost.startsWith('127.') ? 'http' : 'https');

  return trustedAuthOrigin(`${proto}://${firstHost}`) ?? CANONICAL_AUTH_ORIGIN;
}

async function rememberAuthNextPath(
  origin: string,
  next: string,
  purpose: AuthNextPurpose,
  issuedAt: number,
  secret: string | null,
) {
  const cookieStore = await cookies();
  const safeNext = safeNextPath(next);
  const callbackPath = purpose === 'recovery' ? AUTH_RECOVERY_CALLBACK_PATH : AUTH_CALLBACK_PATH;
  const cookieName = purpose === 'recovery' ? AUTH_RECOVERY_NEXT_COOKIE_NAME : AUTH_NEXT_COOKIE_NAME;

  if (!secret || (purpose === 'signup' && safeNext === '/')) {
    cookieStore.set(cookieName, '', { path: callbackPath, maxAge: 0 });
    return;
  }

  cookieStore.set(cookieName, signedAuthNextCookieValue(safeNext, purpose, issuedAt, secret), {
    httpOnly: true,
    maxAge: purpose === 'recovery' ? AUTH_NEXT_RECOVERY_MAX_AGE_SECONDS : AUTH_NEXT_SIGNUP_MAX_AGE_SECONDS,
    path: callbackPath,
    sameSite: 'lax',
    secure: origin.startsWith('https://'),
  });
}

function normalizedEmail(email: string) {
  return email.trim().toLowerCase();
}

function signupResendSecret() {
  return process.env.AUTH_SIGNUP_RESEND_SECRET?.trim() || null;
}

function hmacDigest(secret: string, value: string) {
  return createHmac('sha256', secret).update(value).digest('base64url');
}

function emailHash(email: string, secret: string) {
  return hmacDigest(secret, normalizedEmail(email));
}

function signaturesMatch(actual: string, expected: string) {
  const actualBuffer = Buffer.from(actual);
  const expectedBuffer = Buffer.from(expected);
  return actualBuffer.length === expectedBuffer.length && timingSafeEqual(actualBuffer, expectedBuffer);
}

function encodeSignupResendState(state: SignupResendState, secret: string) {
  const payload = Buffer.from(JSON.stringify(state), 'utf8').toString('base64url');
  return `${payload}.${hmacDigest(secret, payload)}`;
}

function signupResendStateFromCookie(value: string | null | undefined, now: number, secret: string | null): SignupResendState | null {
  if (!value) return null;
  if (!secret) return null;

  try {
    const [payload, signature, extra] = value.split('.');
    if (!payload || !signature || extra !== undefined) return null;
    if (!signaturesMatch(signature, hmacDigest(secret, payload))) return null;

    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Partial<SignupResendState>;
    const resendCount = parsed.resendCount;
    const windowStartedAt = parsed.windowStartedAt;
    if (typeof parsed.emailHash !== 'string' || !parsed.emailHash) return null;
    if (typeof resendCount !== 'number' || !Number.isInteger(resendCount) || resendCount < 0) return null;
    if (typeof windowStartedAt !== 'number' || !Number.isFinite(windowStartedAt)) return null;
    if (windowStartedAt > now) return null;
    if (now - windowStartedAt >= AUTH_SIGNUP_RESEND_STATE_MAX_AGE_MS) return null;

    return {
      emailHash: parsed.emailHash,
      resendCount,
      windowStartedAt,
    };
  } catch {
    return null;
  }
}

function setSignupResendState(cookieStore: CookieStore, origin: string, state: SignupResendState, secret: string | null) {
  if (!secret) return;

  cookieStore.set(AUTH_SIGNUP_RESEND_COOKIE_NAME, encodeSignupResendState(state, secret), {
    httpOnly: true,
    maxAge: AUTH_SIGNUP_RESEND_COOKIE_MAX_AGE_SECONDS,
    path: '/login',
    sameSite: 'lax',
    secure: origin.startsWith('https://'),
  });
}

function isSignupResendWindowActive(state: SignupResendState, now: number) {
  return now - state.windowStartedAt < AUTH_SIGNUP_RESEND_WINDOW_MS;
}

function currentSignupResendWindow(state: SignupResendState, now: number): SignupResendState {
  if (isSignupResendWindowActive(state, now)) return state;
  return {
    emailHash: state.emailHash,
    resendCount: 0,
    windowStartedAt: now,
  };
}

function normalizeAuthCode(error: AuthErrorLike | null | undefined) {
  return error?.code?.trim() || undefined;
}

function isExistingAccountSignUpError(error: AuthErrorLike | null | undefined) {
  switch (normalizeAuthCode(error)) {
    case 'email_exists':
    case 'identity_already_exists':
    case 'user_already_exists':
      return true;
    default:
      return false;
  }
}

function isOperationalAuthEmailError(error: AuthErrorLike | null | undefined) {
  switch (normalizeAuthCode(error)) {
    case 'over_email_send_rate_limit':
    case 'over_request_rate_limit':
    case 'signup_disabled':
    case 'email_provider_disabled':
    case 'provider_disabled':
    case 'email_address_not_authorized':
      return true;
    default:
      return false;
  }
}

function passwordResetOperationalErrorMessage(error: AuthErrorLike | null | undefined) {
  if (!error) return undefined;

  switch (normalizeAuthCode(error)) {
    case 'user_not_found':
    case 'email_not_found':
      return undefined;
    case 'over_email_send_rate_limit':
    case 'over_request_rate_limit':
      return '비밀번호 재설정 요청이 너무 많습니다. 잠시 후 다시 시도해주세요.';
    case 'email_provider_disabled':
    case 'provider_disabled':
    case 'email_address_not_authorized':
      return '현재 비밀번호 재설정 메일을 보낼 수 없습니다. 잠시 후 다시 시도해주세요.';
    default:
      return '현재 비밀번호 재설정 요청을 처리할 수 없습니다. 잠시 후 다시 시도해주세요.';
  }
}

export async function signInWithSocialAction(
  _state: AuthActionState,
  formData: FormData,
): Promise<AuthActionState> {
  const provider = socialAuthProvider(formData.get('provider'));
  if (!provider) return { errors: { form: SOCIAL_AUTH_UNAVAILABLE_MESSAGE } };

  const { isConfigured } = getSupabaseConfig();
  const secret = authCookieSecret();
  if (!isConfigured || !secret) {
    return { errors: { form: SOCIAL_AUTH_UNAVAILABLE_MESSAGE } };
  }

  const next = safeNextPath(formData.get('next'));
  const origin = await requestOrigin();
  /* '로그인 상태 유지'(SHEET-005)를 소셜 로그인에도 적용한다 — 끄고 소셜 버튼을 누르면 콜백이 만드는 세션도 브라우저 세션
     쿠키다(lib/auth/callback.server.ts). PKCE 확인값 쿠키도 같은 선택으로 쓴다. */
  const keepSignedIn = socialKeepSignedInFrom(formData);
  const supabase = await createClient({ sessionOnly: !keepSignedIn });
  /* 카카오톡 채널 스위치가 켜졌을 때만 카카오 로그인에 채널 관계 동의항목(plusfriends)을 더 요청한다 — 동의 화면에
     채널 추가 항목이 보이고, 친구 추가 쿠폰을 확인할 수 있다(1014-014). 꺼져 있으면 요청은 예전과 같다. */
  const channelScope = provider === 'kakao' && kakaoChannelConfig() ? KAKAO_CHANNEL_LOGIN_SCOPE : null;
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider,
    options: channelScope
      ? { redirectTo: authCallbackUrl(origin), scopes: channelScope }
      : { redirectTo: authCallbackUrl(origin) },
  });

  if (error || !data.url) {
    return { errors: { form: SOCIAL_AUTH_UNAVAILABLE_MESSAGE } };
  }

  await rememberAuthNextPath(origin, next, 'oauth', Date.now(), secret);
  await rememberSessionPersistence(keepSignedIn);
  redirect(data.url);
}

/*
 * 설정의 [카카오 계정 연결](1014-014, 리뷰 F10). 이메일·Google·Apple로 가입한 회원도 카카오 계정을 연결하면서 같은 카카오
 * 동의 화면에서 ICONS 카카오톡 채널을 추가할 수 있다(plusfriends 동의항목). Supabase identity linking이라 Auth의
 * manual linking이 켜져 있어야 한다 — 운영은 사람 게이트이고, 꺼져 있으면 GoTrue가 거절해 이 안내로 끝난다
 * (docs/runbooks/signup-contact-channels.md). 연결이 끝나면 /auth/callback이 채널 관계를 다시 확인해 쿠폰을 한 번
 * 발급하고 설정으로 돌려보낸다. 카카오톡 채널 스위치가 꺼져 있으면 아무것도 하지 않는다.
 */
export async function linkKakaoAccountAction(): Promise<AuthActionState> {
  const { isConfigured } = getSupabaseConfig();
  const secret = authCookieSecret();
  if (!kakaoChannelConfig() || !isConfigured || !secret) return { errors: { form: KAKAO_LINK_UNAVAILABLE_MESSAGE } };

  const supabase = await createClient();
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData.user) redirect(`/login?next=${encodeURIComponent(KAKAO_LINK_SETTINGS_PATH)}`);
  if (hasKakaoIdentity(userData.user.identities)) return { message: '이미 카카오 계정이 연결돼 있어요.' };

  const origin = await requestOrigin();
  const { data, error } = await supabase.auth.linkIdentity({
    provider: 'kakao',
    options: { redirectTo: authCallbackUrl(origin), scopes: KAKAO_CHANNEL_LOGIN_SCOPE },
  });
  if (error || !data.url) return { errors: { form: KAKAO_LINK_UNAVAILABLE_MESSAGE } };

  await rememberAuthNextPath(origin, KAKAO_LINK_SETTINGS_PATH, 'link', Date.now(), secret);
  redirect(data.url);
}

/*
 * '로그인 상태 유지'(SHEET-005 — MD-0004 '로그인 정보 저장', 결정 "상태 유지 체크 추가"). 로그인 화면의 체크(기본 체크)는
 * keepSignedIn=1 로 온다. 체크하면 지금처럼 세션을 400일 유지하고, 끄면 이 브라우저에 '유지하지 않음' 표시(세션 쿠키)를 남겨
 * 세션 쿠키도 브라우저 세션 쿠키로 쓴다 — 브라우저를 닫으면 로그아웃된다(lib/supabase/session-persistence.ts).
 * 체크 칸은 이메일 로그인 폼 안에 있고, 같은 화면의 소셜 로그인도 이 선택을 따른다(오케스트레이터 결정 11/12 — 끄고 소셜 버튼을
 * 누른 사람도 같은 선택을 기대하고, 공용 PC 개인정보 보호 쪽이 안전). 소셜 세션은 OAuth 콜백이 쓰므로 표시 쿠키로 넘긴다.
 */
function keepSignedInFrom(formData: FormData): boolean {
  return formData.get('keepSignedIn') === '1';
}

/** 소셜 폼은 체크 칸이 없어 화면의 선택을 숨은 칸(keepSignedIn=1|0)으로 보낸다. 값이 없는 호출은 기본값(유지)이다. */
function socialKeepSignedInFrom(formData: FormData): boolean {
  return formData.get('keepSignedIn') !== '0';
}

async function rememberSessionPersistence(keepSignedIn: boolean) {
  const cookieStore = await cookies();
  if (keepSignedIn) {
    if (cookieStore.get(AUTH_SESSION_ONLY_COOKIE)) cookieStore.delete(AUTH_SESSION_ONLY_COOKIE);
    return;
  }
  const preference = sessionOnlyPreferenceCookie((await requestOrigin()).startsWith('https://'));
  cookieStore.set(preference.name, preference.value, preference.options);
}

export async function signInWithEmailAction(_state: AuthActionState, formData: FormData): Promise<AuthActionState> {
  const parsed = validateCredentials(formData);
  if (!parsed.ok) return parsed.state;
  const { email, next, password } = parsed.credentials;
  const keepSignedIn = keepSignedInFrom(formData);

  const { isConfigured } = getSupabaseConfig();
  if (!isConfigured) return { errors: { form: 'Supabase 환경변수를 설정한 뒤 로그인할 수 있습니다.' } };

  /* 이 응답에서 표시 쿠키를 막 바꾸므로 요청의 표시 대신 이번 선택으로 세션 쿠키 속성을 정한다. */
  const captchaToken = captchaTokenFromForm(formData);
  if (captchaToken === null) return { errors: { form: captchaFailedMessage('signin') } };

  const supabase = await createClient({ sessionOnly: !keepSignedIn });
  const { data, error } = await supabase.auth.signInWithPassword({
    email,
    password,
    ...(captchaToken ? { options: { captchaToken } } : {}),
  });

  if (isCaptchaError(error)) return { errors: { form: captchaFailedMessage('signin') } };
  if (error || !data.user) {
    return { errors: { form: SIGN_IN_FAILED_MESSAGE } };
  }
  await rememberSessionPersistence(keepSignedIn);

  const profile = await getProfileForUser(supabase, data.user.id);
  if (isAccountSuspended(profile) && !isAccountDeletionEntryPath(next)) {
    redirect(ACCOUNT_SUSPENDED_PATH);
  }
  redirect(postAuthenticationPath(profile, data.user.email, next));
}

type SupabaseServerClient = Awaited<ReturnType<typeof createClient>>;

/*
 * 메일을 보내는 세 요청(가입·확인 메일 재전송·비밀번호 재설정)의 공통 방어. Supabase를 부르기 전에 먼저 거친다.
 * 1) Turnstile 토큰 확인 — 사이트 키가 있으면 토큰이 있어야 한다. 토큰 검증은 앱이 아니라 GoTrue가 한다(captchaToken으로 넘긴다,
 *    lib/auth/mail-abuse.server.ts). 2) 접속 IP·이메일 DB 한도.
 * 거절이면 사용자에게 보일 상태를, 통과면 GoTrue에 넘길 토큰(꺼져 있으면 undefined)을 돌려준다. 한도 문구는 앱 쿠키 한도와 같은
 * 형태이고 IP 때문인지 이메일 때문인지는 밝히지 않는다(운영 로그에만 사유 종류를 남긴다 — 원문 IP·이메일은 남기지 않는다).
 */
type AuthMailGuard = { ok: true; captchaToken: string | undefined } | { ok: false; state: AuthActionState };

async function guardAuthMail(input: {
  action: AuthMailAction;
  email: string;
  formData: FormData;
  pendingSignupEmail?: string;
}): Promise<AuthMailGuard> {
  const withPending = (state: AuthActionState): AuthActionState => (
    input.pendingSignupEmail ? { ...state, pendingSignupEmail: input.pendingSignupEmail } : state
  );
  const captchaToken = captchaTokenFromForm(input.formData);
  if (captchaToken === null) {
    console.warn('[auth-mail-abuse] rejected', { action: input.action, reason: 'turnstile_token_missing' });
    return { ok: false, state: withPending({ errors: { form: captchaFailedMessage(input.action) } }) };
  }
  const attempt = await consumeAuthMailAttempt({ action: input.action, email: input.email, ip: await requestClientIp() });
  if (attempt.ok) return { ok: true, captchaToken };
  console.warn('[auth-mail-abuse] rejected', { action: input.action, reason: 'rate_limited', scope: attempt.scope });
  const wait = authMailLimitedWait(attempt.retryAfterSeconds);
  return {
    ok: false,
    state: withPending({
      errors: {
        form: input.action === 'reset'
          ? `비밀번호 재설정 요청이 너무 많습니다. ${wait} 다시 시도해주세요.`
          : `확인 메일 재요청이 너무 많습니다. ${wait} 다시 시도해주세요.`,
      },
    }),
  };
}

/*
 * 같은 이메일로 확인 메일을 다시 보낸다. 10분에 3번까지만 보내고(서명 쿠키 창), 넘으면 Supabase를 부르지 않는다.
 * 회원가입 폼을 같은 이메일로 다시 제출한 경우와 코드 입력 단계의 [코드 다시 받기]가 같은 창을 나눠 쓴다.
 * 창 상태가 없거나 다른 이메일의 창이면 새 창을 연다. 서명 비밀값이 없으면 앱 창 없이 Supabase 한도만 적용된다.
 */
async function resendSignupConfirmation(input: {
  supabase: SupabaseServerClient;
  cookieStore: CookieStore;
  origin: string;
  email: string;
  next: string;
  now: number;
  secret: string | null;
  state: SignupResendState | null;
  action: 'signup' | 'resend';
  formData: FormData;
}): Promise<AuthActionState> {
  const { supabase, cookieStore, origin, email, next, now, secret, state } = input;
  const signupEmailHash = secret ? emailHash(email, secret) : null;

  const window = signupEmailHash
    ? state?.emailHash === signupEmailHash
      ? currentSignupResendWindow(state, now)
      : { emailHash: signupEmailHash, resendCount: 0, windowStartedAt: now }
    : null;
  if (window && isSignupResendWindowActive(window, now) && window.resendCount >= AUTH_SIGNUP_RESEND_MAX_ATTEMPTS) {
    return {
      errors: { form: '확인 메일 재요청이 너무 많습니다. 10분 후 다시 시도해주세요.' },
      pendingSignupEmail: email,
    };
  }

  /* 쿠키 창 검사를 통과한 요청만 서버 한도를 소비한다 — 창에 막힌 요청이 IP·이메일 한도를 갉아먹지 않게. */
  const guard = await guardAuthMail({ action: input.action, email, formData: input.formData, pendingSignupEmail: email });
  if (!guard.ok) return guard.state;

  if (signupEmailHash && window) {
    setSignupResendState(cookieStore, origin, {
      emailHash: signupEmailHash,
      resendCount: window.resendCount + 1,
      windowStartedAt: window.windowStartedAt,
    }, secret);
  }

  await rememberAuthNextPath(origin, next, 'signup', now, secret);
  const { error } = await supabase.auth.resend({
    type: 'signup',
    email,
    options: {
      emailRedirectTo: authCallbackUrl(origin),
      ...(guard.captchaToken ? { captchaToken: guard.captchaToken } : {}),
    },
  });

  await logAuthMailLimit(error, 'resend');
  if (error) {
    return {
      errors: { form: isCaptchaError(error) ? captchaFailedMessage('resend') : authSignUpErrorMessage(error) },
      pendingSignupEmail: email,
    };
  }

  return { message: SIGNUP_CONFIRMATION_RESENT_MESSAGE, pendingSignupEmail: email };
}

export async function signUpWithEmailAction(_state: AuthActionState, formData: FormData): Promise<AuthActionState> {
  const parsed = validateCredentials(formData);
  if (!parsed.ok) return parsed.state;
  const { email, next, password } = parsed.credentials;

  const { isConfigured } = getSupabaseConfig();
  if (!isConfigured) return { errors: { form: 'Supabase 환경변수를 설정한 뒤 가입할 수 있습니다.' } };

  const normalizedSignupEmail = normalizedEmail(email);
  const supabase = await createClient();
  const origin = await requestOrigin();
  const emailRedirectTo = authCallbackUrl(origin);
  const cookieStore = await cookies();
  const now = Date.now();
  const resendSecret = signupResendSecret();
  const signupResendState = signupResendStateFromCookie(
    cookieStore.get(AUTH_SIGNUP_RESEND_COOKIE_NAME)?.value,
    now,
    resendSecret,
  );
  const signupEmailHash = resendSecret ? emailHash(normalizedSignupEmail, resendSecret) : null;

  if (signupEmailHash && signupResendState?.emailHash === signupEmailHash) {
    return resendSignupConfirmation({
      supabase,
      cookieStore,
      origin,
      email: normalizedSignupEmail,
      next,
      now,
      secret: resendSecret,
      state: signupResendState,
      action: 'signup',
      formData,
    });
  }

  const guard = await guardAuthMail({ action: 'signup', email: normalizedSignupEmail, formData });
  if (!guard.ok) return guard.state;

  const { data, error } = await supabase.auth.signUp({
    email: normalizedSignupEmail,
    password,
    options: {
      emailRedirectTo,
      ...(guard.captchaToken ? { captchaToken: guard.captchaToken } : {}),
    },
  });

  await logAuthMailLimit(error, 'signup');
  if (error) {
    if (isCaptchaError(error)) return { errors: { form: captchaFailedMessage('signup') } };
    if (isExistingAccountSignUpError(error)) {
      await rememberAuthNextPath(origin, next, 'signup', now, resendSecret);
      if (signupEmailHash) {
        setSignupResendState(cookieStore, origin, {
          emailHash: signupEmailHash,
          resendCount: 1,
          windowStartedAt: now,
        }, resendSecret);
      }

      const { error: resendError } = await supabase.auth.resend({
        type: 'signup',
        email: normalizedSignupEmail,
        options: {
          emailRedirectTo,
        },
      });

      if (resendError && isOperationalAuthEmailError(resendError)) {
        return { errors: { form: authSignUpErrorMessage(resendError) } };
      }

      return { message: SIGNUP_CONFIRMATION_SENT_MESSAGE, pendingSignupEmail: normalizedSignupEmail };
    }

    return { errors: { form: authSignUpErrorMessage(error) } };
  }

  if (!data.user) {
    return { errors: { form: authSignUpErrorMessage(error) } };
  }

  if (!data.session) {
    await rememberAuthNextPath(origin, next, 'signup', now, resendSecret);
    if (signupEmailHash) {
      setSignupResendState(cookieStore, origin, {
        emailHash: signupEmailHash,
        resendCount: 0,
        windowStartedAt: now,
      }, resendSecret);
    }
    return { message: SIGNUP_CONFIRMATION_SENT_MESSAGE, pendingSignupEmail: normalizedSignupEmail };
  }

  redirect(onboardingPath(next));
}

function signupEmailFromForm(formData: FormData): string | null {
  const email = normalizedEmail(readString(formData, 'email'));
  return email.length > 0 && email.length <= 320 && /^[^\s@]+@[^\s@]+$/.test(email) ? email : null;
}

/*
 * 코드 입력 단계의 [코드 다시 받기](1014-004). 회원가입 폼 재제출과 같은 10분 3회 창을 쓴다.
 * 이 브라우저에서 그 이메일로 가입을 시작한 창(서명 쿠키)이 있을 때만 보낸다 — 아무 이메일로나 확인 메일을 보내는
 * 통로가 되지 않게 한다. 창이 없으면(쿠키 만료·다른 브라우저) 회원가입을 다시 제출하면 된다.
 * 가입하지 않은 이메일이나 이미 확인된 이메일이어도 Supabase는 같은 응답을 주므로 결과 문장도 같다.
 */
export async function resendSignupCodeAction(_state: AuthActionState, formData: FormData): Promise<AuthActionState> {
  const email = signupEmailFromForm(formData);
  if (!email) return { errors: { form: SIGNUP_CODE_EMAIL_MISSING_MESSAGE } };
  const next = safeNextPath(formData.get('next'));

  const { isConfigured } = getSupabaseConfig();
  if (!isConfigured) return { errors: { form: 'Supabase 환경변수를 설정한 뒤 가입할 수 있습니다.' }, pendingSignupEmail: email };

  const cookieStore = await cookies();
  const now = Date.now();
  const secret = signupResendSecret();
  const state = signupResendStateFromCookie(cookieStore.get(AUTH_SIGNUP_RESEND_COOKIE_NAME)?.value, now, secret);
  if (secret && state?.emailHash !== emailHash(email, secret)) {
    return { errors: { form: SIGNUP_CODE_RESTART_MESSAGE }, pendingSignupEmail: email };
  }

  const supabase = await createClient();
  const origin = await requestOrigin();
  return resendSignupConfirmation({ supabase, cookieStore, origin, email, next, now, secret, state, action: 'resend', formData });
}

/* Supabase SSR 세션 쿠키(sb-<ref>-auth-token, 큰 세션은 .0·.1 조각). */
const SUPABASE_AUTH_COOKIE = /^sb-.+-auth-token(?:\.\d+)?$/;

/*
 * 가입 확인 코드로 만든 세션을 닫는다. 이 세션은 AMR이 otp라 운영 Auth의 '현재 비밀번호 요구' 가드를 면제받는다
 * (recovery·magic link와 같은 판정 — docs/runbooks/supabase-auth-password-update-guards.md). 그래서 브라우저에 주지 않는다.
 * signOut이 실패하면 auth-js가 로컬 세션을 지우지 않으므로, 이 응답이 세션 쿠키를 들고 나가지 않게 직접 지운다.
 */
async function closeSignupCodeSession(supabase: SupabaseServerClient) {
  try {
    const { error } = await supabase.auth.signOut({ scope: 'local' });
    if (!error) return;
  } catch {
    // 아래에서 쿠키를 직접 지운다.
  }
  const cookieStore = await cookies();
  for (const cookie of cookieStore.getAll()) {
    if (SUPABASE_AUTH_COOKIE.test(cookie.name)) cookieStore.delete(cookie.name);
  }
}

/*
 * 가입 확인 코드(1014-004). 메일 링크를 새 창에서 열지 않고 가입한 화면에서 그대로 확인을 끝낸다.
 * Supabase verifyOtp(type email)는 가입 확인 토큰을 먼저 보고(PKCE 가입의 pkce_ 토큰도 같은 코드로 통과) 이메일을
 * 확인한다. 이때 생긴 세션은 AMR otp라 현재 비밀번호 없이 비밀번호를 바꿀 수 있는 세션이므로(리뷰 F1) 바로 닫고,
 * 가입 화면에서 입력한 비밀번호로 다시 로그인해 password 세션만 브라우저에 준다. 비밀번호는 화면 메모리에서만 이
 * 요청에 실려 오고 저장하지 않는다. 비밀번호가 없거나(새로고침 등) 로그인이 안 되면 로그인 화면으로 보낸다 —
 * 이메일 확인은 이미 끝났다. 그다음은 링크 콜백과 같은 로그인 뒤 경로(온보딩·정지 계정)를 탄다.
 * 코드 대입 시도는 GoTrue의 IP별 검증 한도(token_verifications)와 코드 만료가 막는다. 코드가 틀렸는지 만료됐는지는
 * GoTrue가 구분해 주지 않는다(otp_expired 하나).
 */
export async function verifySignupCodeAction(_state: AuthActionState, formData: FormData): Promise<AuthActionState> {
  const email = signupEmailFromForm(formData);
  if (!email) return { errors: { form: SIGNUP_CODE_EMAIL_MISSING_MESSAGE } };
  const code = readString(formData, 'code').replace(/\s+/g, '');
  const password = readString(formData, 'password');
  const next = safeNextPath(formData.get('next'));
  if (!isSignupCode(code)) return { errors: { code: SIGNUP_CODE_FORMAT_MESSAGE }, pendingSignupEmail: email };

  const { isConfigured } = getSupabaseConfig();
  if (!isConfigured) return { errors: { form: 'Supabase 환경변수를 설정한 뒤 가입할 수 있습니다.' }, pendingSignupEmail: email };

  const supabase = await createClient();
  const { data, error } = await supabase.auth.verifyOtp({ email, token: code, type: 'email' });
  if (error || !data.user) {
    return { errors: { code: signupCodeErrorMessage(error) }, pendingSignupEmail: email };
  }

  await closeSignupCodeSession(supabase);
  /* 비밀번호 재로그인도 CAPTCHA 토큰이 필요하다(1회용이라 이 폼의 위젯 토큰을 쓴다). 없으면 로그인 화면으로 보낸다. */
  const captchaToken = captchaTokenFromForm(formData);
  if (!password || captchaToken === null) redirect(signupConfirmedLoginPath(next));

  const { data: signIn, error: signInError } = await supabase.auth.signInWithPassword({
    email,
    password,
    ...(captchaToken ? { options: { captchaToken } } : {}),
  });
  if (signInError || !signIn.user || !isPasswordSessionAccessToken(signIn.session?.access_token)) {
    if (!signInError && signIn.session) await closeSignupCodeSession(supabase);
    redirect(signupConfirmedLoginPath(next));
  }

  const profile = await getProfileForUser(supabase, signIn.user.id);
  if (isAccountSuspended(profile) && !isAccountDeletionEntryPath(next)) {
    redirect(ACCOUNT_SUSPENDED_PATH);
  }
  redirect(postAuthenticationPath(profile, signIn.user.email, next));
}

export async function requestPasswordResetAction(
  _state: AuthActionState,
  formData: FormData,
): Promise<AuthActionState> {
  const email = normalizedEmail(readString(formData, 'email'));
  const next = safeNextPath(formData.get('next'));

  if (!email) return { errors: { email: '이메일을 입력해주세요.' } };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { errors: { email: '이메일 주소 형식을 확인해주세요. 예: you@icons.gg' } };
  }

  const { isConfigured } = getSupabaseConfig();
  if (!isConfigured) {
    return { errors: { form: 'Supabase 환경변수를 설정한 뒤 비밀번호를 재설정할 수 있습니다.' } };
  }

  const secret = authCookieSecret();
  if (!secret) {
    return { errors: { form: '인증 보안 환경변수를 설정한 뒤 비밀번호를 재설정할 수 있습니다.' } };
  }

  const origin = await requestOrigin();
  const cookieStore = await cookies();
  const now = Date.now();
  const attempt = consumePasswordResetAttempt(
    cookieStore.get(AUTH_PASSWORD_RESET_COOKIE_NAME)?.value,
    email,
    now,
    secret,
  );

  if (attempt.blocked) {
    return { errors: { form: '비밀번호 재설정 요청이 너무 많습니다. 10분 후 다시 시도해주세요.' } };
  }

  const guard = await guardAuthMail({ action: 'reset', email, formData });
  if (!guard.ok) return guard.state;

  // 로그인 화면과 설정 화면이 같은 action을 쓰므로 어느 쪽에서 보내도 같은 쿠키를 읽고 쓴다.
  cookieStore.set(AUTH_PASSWORD_RESET_COOKIE_NAME, attempt.cookieValue, {
    httpOnly: true,
    maxAge: AUTH_PASSWORD_RESET_COOKIE_MAX_AGE_SECONDS,
    path: '/',
    sameSite: 'lax',
    secure: origin.startsWith('https://'),
  });
  await rememberAuthNextPath(origin, next, 'recovery', now, secret);

  const supabase = await createClient();
  const { error } = await supabase.auth.resetPasswordForEmail(email, {
    redirectTo: authRecoveryCallbackUrl(origin),
    ...(guard.captchaToken ? { captchaToken: guard.captchaToken } : {}),
  });
  await logAuthMailLimit(error, 'reset');
  if (isCaptchaError(error)) return { errors: { form: captchaFailedMessage('reset') } };
  const operationalError = passwordResetOperationalErrorMessage(error);
  if (operationalError) return { errors: { form: operationalError } };

  return { message: PASSWORD_RESET_SENT_MESSAGE };
}

const SIGN_OUT_FAILURE_MESSAGE = '로그아웃을 완료하지 못했습니다. 잠시 후 다시 시도해주세요.';

async function signOutLocally() {
  const { isConfigured } = getSupabaseConfig();
  if (!isConfigured) return true;

  try {
    const supabase = await createClient();
    const { error } = await supabase.auth.signOut({ scope: 'local' });
    if (error) return false;
    /* 세션이 끝났으니 '로그인 상태 유지' 표시도 걷는다 — 다음 로그인이 자기 선택으로 다시 정한다(SHEET-005). */
    const cookieStore = await cookies();
    if (cookieStore.get(AUTH_SESSION_ONLY_COOKIE)) cookieStore.delete(AUTH_SESSION_ONLY_COOKIE);
    return true;
  } catch {
    return false;
  }
}

function safeAdminReturnPath(value: FormDataEntryValue | string | null | undefined) {
  const next = safeNextPath(value);
  return next === '/admin' || next.startsWith('/admin/') ? next : '/admin';
}

export async function adminSignOutAction(
  _state: SignOutActionState,
  formData: FormData,
): Promise<SignOutActionState> {
  if (!await signOutLocally()) {
    return { errors: { form: SIGN_OUT_FAILURE_MESSAGE } };
  }

  redirect(`/login?next=${encodeURIComponent(safeAdminReturnPath(formData.get('next')))}`);
}

export async function signOutAction() {
  await signOutLocally();

  redirect('/');
}
