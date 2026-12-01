import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import {
  AUTH_RECOVERY_NEXT_COOKIE_NAME,
  AUTH_RECOVERY_CALLBACK_PATH,
  AUTH_RECOVERY_PROOF_COOKIE_NAME,
  passwordResetErrorLoginPath,
  publicPasswordRecoveryErrorCode,
  recoveryLinkConfirmPath,
  updatePasswordSessionReadyPath,
} from '@/lib/auth/onboarding';
import {
  applyAuthResponseState,
  authCallbackCookieAdapter,
  clearExchangedAuthSession,
  createAuthResponseState,
  type AuthResponseState,
} from '@/lib/auth/callback.server';
import {
  authCookieSecret,
  authNextStateFromCookie,
  passwordRecoveryProofCookieOptions,
  signedPasswordRecoveryProofValue,
} from '@/lib/auth/recovery.server';
import { trustedAuthOrigin } from '@/lib/auth/trusted-origin';
import { getSupabaseConfig } from '@/lib/supabase/config';

/* GET(메일 링크)은 307로 충분하지만, 확인 화면의 form POST 뒤에는 303이어야 다음 화면을 GET으로 연다. */
type RedirectStatus = 303 | 307;

function redirectTo(
  request: NextRequest,
  path: string,
  status: RedirectStatus,
  authResponse?: AuthResponseState,
  clearRecoveryState = false,
) {
  const response = NextResponse.redirect(new URL(path, request.url), status);
  applyAuthResponseState(response, authResponse);
  if (clearRecoveryState) {
    response.cookies.set(AUTH_RECOVERY_NEXT_COOKIE_NAME, '', {
      path: AUTH_RECOVERY_CALLBACK_PATH,
      maxAge: 0,
    });
  }
  return response;
}

function recoveryNextFromCookie(request: NextRequest) {
  const signedState = authNextStateFromCookie(
    request.cookies.get(AUTH_RECOVERY_NEXT_COOKIE_NAME)?.value,
    Date.now(),
    authCookieSecret(),
  );
  return signedState?.purpose === 'recovery' ? signedState.next : null;
}

/*
 * 메일 링크의 token_hash를 검증해 recovery 세션을 만들고 /update-password로 보낸다. GET(요청한 브라우저)과
 * POST(다른 브라우저의 확인 화면)가 같은 길을 쓴다 — 요청 브라우저의 서명 상태는 돌아갈 곳(next)만 정한다.
 */
async function completeRecovery(
  request: NextRequest,
  tokenHash: string,
  next: string,
  status: RedirectStatus,
) {
  const secret = authCookieSecret();
  const { isConfigured, key, url } = getSupabaseConfig();
  if (!isConfigured || !url || !key) {
    return redirectTo(request, passwordResetErrorLoginPath('recovery_unavailable', next), status);
  }

  const authResponse = createAuthResponseState();
  const supabase = createServerClient(url, key, {
    cookies: authCallbackCookieAdapter(request, authResponse),
  });

  const { data: verificationData, error } = await supabase.auth.verifyOtp({
    token_hash: tokenHash,
    type: 'recovery',
  });
  if (error) {
    return redirectTo(
      request,
      passwordResetErrorLoginPath(publicPasswordRecoveryErrorCode(error.code), next),
      status,
      authResponse,
    );
  }
  if (!verificationData?.session || !verificationData?.user) {
    await clearExchangedAuthSession(supabase, authResponse);
    return redirectTo(
      request,
      passwordResetErrorLoginPath('session_not_found', next),
      status,
      authResponse,
    );
  }

  const { data, error: userError } = await supabase.auth.getUser();
  const claims = data.user && !userError ? (await supabase.auth.getClaims()).data?.claims : null;
  const sessionId = claims && claims.sub === data.user?.id ? claims.session_id : null;
  if (userError || !data.user || !secret || typeof sessionId !== 'string') {
    await clearExchangedAuthSession(supabase, authResponse);
    return redirectTo(
      request,
      passwordResetErrorLoginPath('session_not_found', next),
      status,
      authResponse,
    );
  }

  // /update-password가 비밀번호를 받는 유일한 근거 — 이 콜백을 통과한 그 세션에만 짧게 남긴다.
  const response = redirectTo(request, updatePasswordSessionReadyPath(next), status, authResponse, true);
  response.cookies.set(
    AUTH_RECOVERY_PROOF_COOKIE_NAME,
    signedPasswordRecoveryProofValue({ sessionId, userId: data.user.id }, Date.now(), secret),
    passwordRecoveryProofCookieOptions(request.nextUrl.protocol === 'https:'),
  );
  return response;
}

export async function GET(request: NextRequest) {
  const tokenHash = request.nextUrl.searchParams.get('token_hash');
  const tokenType = request.nextUrl.searchParams.get('type');
  const signedNext = recoveryNextFromCookie(request);
  const next = signedNext ?? '/';
  const providerError = request.nextUrl.searchParams.get('error_code')
    ?? request.nextUrl.searchParams.get('error');

  if (providerError) {
    return redirectTo(
      request,
      passwordResetErrorLoginPath(publicPasswordRecoveryErrorCode(providerError), next),
      307,
    );
  }
  if (!tokenHash) {
    return redirectTo(request, passwordResetErrorLoginPath('missing_code', next), 307);
  }
  if (tokenType !== 'recovery') {
    return redirectTo(request, passwordResetErrorLoginPath('browser_mismatch', next), 307);
  }
  /*
   * 요청한 브라우저가 아니면(메일 앱 안 브라우저 등) 바로 검증하지 않고 확인 화면을 거친다. 메일 보안 검사기처럼 링크를
   * 미리 여는 GET이 한 번뿐인 토큰을 써 버리지 않게 하고, 고객이 [계속]을 눌러야(POST) 검증한다.
   */
  if (signedNext === null) {
    return redirectTo(request, recoveryLinkConfirmPath(tokenHash), 307);
  }

  return completeRecovery(request, tokenHash, next, 307);
}

/* 브라우저가 요청을 보낸 주소의 origin — 프록시·바인딩 주소와 달라도 Host 머리글은 고객이 연 주소다. */
function requestedOrigin(request: NextRequest) {
  const host = (request.headers.get('x-forwarded-host') ?? request.headers.get('host'))?.split(',')[0]?.trim();
  if (!host) return null;
  const proto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() || request.nextUrl.protocol.replace(/:$/, '');
  return `${proto}://${host}`;
}

/* 확인 화면의 form만 받는다 — 다른 사이트가 만든 POST로 고객을 남의 계정에 로그인시키지 못하게 출처를 본다. */
function isOwnFormPost(request: NextRequest) {
  const fetchSite = request.headers.get('sec-fetch-site');
  if (fetchSite === 'cross-site') return false;
  const origin = request.headers.get('origin');
  /* 출처를 숨기는 화면 정책이면 같은 사이트 POST도 Origin이 'null'로 온다 — 그때는 브라우저가 붙이는 Sec-Fetch-Site만 믿는다. */
  if (origin === null || origin === 'null') return fetchSite === 'same-origin';
  return origin === request.nextUrl.origin || origin === requestedOrigin(request) || trustedAuthOrigin(origin) === origin;
}

export async function POST(request: NextRequest) {
  const next = recoveryNextFromCookie(request) ?? '/';
  if (!isOwnFormPost(request)) {
    return redirectTo(request, passwordResetErrorLoginPath('browser_mismatch', next), 303);
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return redirectTo(request, passwordResetErrorLoginPath('missing_code', next), 303);
  }
  const tokenHash = form.get('token_hash');
  const tokenType = form.get('type');
  if (typeof tokenHash !== 'string' || !tokenHash) {
    return redirectTo(request, passwordResetErrorLoginPath('missing_code', next), 303);
  }
  if (tokenType !== 'recovery') {
    return redirectTo(request, passwordResetErrorLoginPath('browser_mismatch', next), 303);
  }

  return completeRecovery(request, tokenHash, next, 303);
}
