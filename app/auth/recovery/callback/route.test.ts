import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import {
  passwordRecoveryProofFromCookie,
  signedAuthNextCookieValue,
} from '../../../../lib/auth/recovery.server';
import { GET, POST } from './route';

const AUTH_NEXT_COOKIE_NAME = 'icons_auth_recovery_next';
const RECOVERY_PROOF_COOKIE_NAME = 'icons_auth_recovery_proof';
const SECRET = 'test-recovery-callback-secret-with-enough-entropy';
const ORIGINAL_SECRET = process.env.AUTH_SIGNUP_RESEND_SECRET;

const mocks = vi.hoisted(() => ({
  configured: true,
  verifyOtp: vi.fn(),
  getUser: vi.fn(),
  getClaims: vi.fn(),
  signOut: vi.fn(),
  setAll: null as null | ((
    cookies: Array<{ name: string; value: string; options: Record<string, unknown> }>,
    headers: Record<string, string>,
  ) => void),
}));

vi.mock('@/lib/supabase/config', () => ({
  getSupabaseConfig: () => ({
    isConfigured: mocks.configured,
    url: mocks.configured ? 'http://127.0.0.1:54321' : undefined,
    key: mocks.configured ? 'publishable-key' : undefined,
  }),
}));

vi.mock('@supabase/ssr', () => ({
  createServerClient: (_url: string, _key: string, options: {
    cookies: { setAll: typeof mocks.setAll };
  }) => {
    mocks.setAll = options.cookies.setAll;
    return {
      auth: {
        verifyOtp: mocks.verifyOtp,
        getUser: mocks.getUser,
        getClaims: mocks.getClaims,
        signOut: mocks.signOut,
      },
    };
  },
}));

function request(path: string, cookieValue?: string) {
  return new NextRequest(new URL(path, 'https://iconsip.com'), {
    headers: cookieValue ? { cookie: `${AUTH_NEXT_COOKIE_NAME}=${cookieValue}` } : undefined,
  });
}

function confirmPost(
  fields: Record<string, string>,
  headers: Record<string, string> = { origin: 'https://iconsip.com', 'sec-fetch-site': 'same-origin' },
  cookieValue?: string,
) {
  return new NextRequest(new URL('/auth/recovery/callback', 'https://iconsip.com'), {
    method: 'POST',
    body: new URLSearchParams(fields),
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      ...headers,
      ...(cookieValue ? { cookie: `${AUTH_NEXT_COOKIE_NAME}=${cookieValue}` } : {}),
    },
  });
}

function signedRecoveryCookie(next = '/community?sort=hot') {
  return signedAuthNextCookieValue(next, 'recovery', Date.now(), SECRET);
}

function locationPath(response: Response) {
  const location = response.headers.get('location');
  expect(location).toBeTruthy();
  const url = new URL(location ?? 'https://iconsip.com');
  return `${url.pathname}${url.search}`;
}

describe('GET /auth/recovery/callback', () => {
  beforeEach(() => {
    process.env.AUTH_SIGNUP_RESEND_SECRET = SECRET;
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-12T00:00:00.000Z'));
    mocks.configured = true;
    mocks.verifyOtp.mockReset();
    mocks.getUser.mockReset();
    mocks.getClaims.mockReset();
    mocks.signOut.mockReset();
    mocks.setAll = null;
    mocks.getUser.mockResolvedValue({
      data: { user: { id: 'user-1', email: 'fan@icons.gg' } },
      error: null,
    });
    mocks.getClaims.mockResolvedValue({
      data: { claims: { sub: 'user-1', session_id: 'recovery-session-1' } },
      error: null,
    });
    mocks.signOut.mockResolvedValue({ error: null });
  });

  afterEach(() => {
    vi.useRealTimers();
    if (ORIGINAL_SECRET === undefined) delete process.env.AUTH_SIGNUP_RESEND_SECRET;
    else process.env.AUTH_SIGNUP_RESEND_SECRET = ORIGINAL_SECRET;
  });

  it('rejects a legacy recovery code without exchanging a session', async () => {
    const response = await GET(request(
      '/auth/recovery/callback?code=recovery-code',
      signedRecoveryCookie(),
    ));

    expect(locationPath(response)).toBe(
      '/login?mode=reset&reset_error=missing_code&next=%2Fcommunity%3Fsort%3Dhot',
    );
    expect(response.headers.get('location')).not.toContain('recovery-code');
    expect(mocks.verifyOtp).not.toHaveBeenCalled();
    expect(mocks.getUser).not.toHaveBeenCalled();
  });

  it('verifies a recovery token hash and opens password update in the requesting browser', async () => {
    mocks.verifyOtp.mockImplementationOnce(async () => {
      mocks.setAll?.([
        {
          name: 'sb-local-auth-token',
          value: 'session-value',
          options: { httpOnly: true, path: '/', sameSite: 'lax' },
        },
      ], {
        'Cache-Control': 'private, no-cache, no-store, must-revalidate, max-age=0',
      });
      return {
        data: { session: { access_token: 'redacted' }, user: { id: 'user-1' } },
        error: null,
      };
    });

    const response = await GET(request(
      '/auth/recovery/callback?token_hash=recovery-token-hash&type=recovery',
      signedRecoveryCookie(),
    ));

    expect(mocks.verifyOtp).toHaveBeenCalledWith({
      token_hash: 'recovery-token-hash',
      type: 'recovery',
    });
    expect(mocks.getUser).toHaveBeenCalledOnce();
    expect(locationPath(response)).toBe(
      '/update-password?session_ready=1&next=%2Fcommunity%3Fsort%3Dhot',
    );
    expect(response.headers.get('set-cookie')).toContain('sb-local-auth-token=session-value');
    expect(response.headers.get('cache-control')).toContain('no-store');

    const proofCookie = response.cookies.get(RECOVERY_PROOF_COOKIE_NAME);
    expect(proofCookie).toMatchObject({
      httpOnly: true,
      maxAge: 15 * 60,
      path: '/update-password',
      sameSite: 'lax',
      secure: true,
    });
    expect(passwordRecoveryProofFromCookie(proofCookie?.value, Date.now(), SECRET)).toEqual({
      issuedAt: Date.now(),
      sessionId: 'recovery-session-1',
      userId: 'user-1',
    });
  });

  it.each([
    ['another user', { sub: 'user-2', session_id: 'recovery-session-1' }],
    ['no session id', { sub: 'user-1' }],
  ])('does not issue a recovery proof when the verified claims name %s', async (_label, claims) => {
    mocks.verifyOtp.mockImplementationOnce(async () => {
      mocks.setAll?.([
        {
          name: 'sb-local-auth-token',
          value: 'session-value',
          options: { httpOnly: true, path: '/', sameSite: 'lax' },
        },
      ], {});
      return {
        data: { session: { access_token: 'redacted' }, user: { id: 'user-1' } },
        error: null,
      };
    });
    mocks.getClaims.mockResolvedValueOnce({ data: { claims }, error: null });

    const response = await GET(request(
      '/auth/recovery/callback?token_hash=recovery-token-hash&type=recovery',
      signedRecoveryCookie(),
    ));

    expect(locationPath(response)).toBe(
      '/login?mode=reset&reset_error=session_not_found&next=%2Fcommunity%3Fsort%3Dhot',
    );
    expect(mocks.signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(response.headers.get('set-cookie')).toContain('sb-local-auth-token=;');
    expect(response.cookies.get(RECOVERY_PROOF_COOKIE_NAME)).toBeUndefined();
  });

  it('routes an expired or reused token hash through the recovery error UX', async () => {
    mocks.verifyOtp.mockResolvedValueOnce({
      data: { session: null, user: null },
      error: { code: 'otp_expired', message: 'private token detail' },
    });

    const response = await GET(request(
      '/auth/recovery/callback?token_hash=reused-token-hash&type=recovery',
      signedRecoveryCookie(),
    ));

    expect(locationPath(response)).toBe(
      '/login?mode=reset&reset_error=link_expired_or_used&next=%2Fcommunity%3Fsort%3Dhot',
    );
    expect(response.headers.get('location')).not.toContain('private');
    expect(response.headers.get('location')).not.toContain('reused-token-hash');
    expect(response.cookies.get(RECOVERY_PROOF_COOKIE_NAME)).toBeUndefined();
    expect(response.headers.get('set-cookie') ?? '').not.toContain(
      `${AUTH_NEXT_COOKIE_NAME}=;`,
    );
    expect(mocks.getUser).not.toHaveBeenCalled();
  });

  it('rejects a token hash with a non-recovery type before verification', async () => {
    const response = await GET(request(
      '/auth/recovery/callback?token_hash=recovery-token-hash&type=signup',
      signedRecoveryCookie(),
    ));

    expect(locationPath(response)).toBe(
      '/login?mode=reset&reset_error=browser_mismatch&next=%2Fcommunity%3Fsort%3Dhot',
    );
    expect(mocks.verifyOtp).not.toHaveBeenCalled();
  });

  it('sends a link opened in another browser to the confirm screen without consuming the token hash', async () => {
    const response = await GET(request(
      '/auth/recovery/callback?token_hash=recovery-token-hash&type=recovery',
    ));

    expect(response.status).toBe(307);
    expect(locationPath(response)).toBe(
      '/auth/recovery/confirm?token_hash=recovery-token-hash&type=recovery',
    );
    expect(mocks.verifyOtp).not.toHaveBeenCalled();
    expect(mocks.getUser).not.toHaveBeenCalled();
  });

  it('verifies the token hash from the confirm screen in a browser that did not request the reset', async () => {
    mocks.verifyOtp.mockImplementationOnce(async () => {
      mocks.setAll?.([
        {
          name: 'sb-local-auth-token',
          value: 'session-value',
          options: { httpOnly: true, path: '/', sameSite: 'lax' },
        },
      ], {});
      return {
        data: { session: { access_token: 'redacted' }, user: { id: 'user-1' } },
        error: null,
      };
    });

    const response = await POST(confirmPost({ token_hash: 'recovery-token-hash', type: 'recovery' }));

    expect(mocks.verifyOtp).toHaveBeenCalledWith({ token_hash: 'recovery-token-hash', type: 'recovery' });
    expect(response.status).toBe(303);
    expect(locationPath(response)).toBe('/update-password?session_ready=1');
    expect(response.headers.get('set-cookie')).toContain('sb-local-auth-token=session-value');
    expect(passwordRecoveryProofFromCookie(
      response.cookies.get(RECOVERY_PROOF_COOKIE_NAME)?.value,
      Date.now(),
      SECRET,
    )).toMatchObject({ sessionId: 'recovery-session-1', userId: 'user-1' });
  });

  it('accepts the confirm form from the host the customer opened even behind a proxy address', async () => {
    mocks.verifyOtp.mockResolvedValueOnce({
      data: { session: { access_token: 'redacted' }, user: { id: 'user-1' } },
      error: null,
    });

    const response = await POST(confirmPost(
      { token_hash: 'recovery-token-hash', type: 'recovery' },
      { origin: 'https://www.xsquare.kr', 'x-forwarded-host': 'www.xsquare.kr', 'x-forwarded-proto': 'https', 'sec-fetch-site': 'same-origin' },
    ));

    expect(locationPath(response)).toBe('/update-password?session_ready=1');
    expect(mocks.verifyOtp).toHaveBeenCalledOnce();
  });

  it('accepts an opaque origin only when the browser marks the post as same-origin', async () => {
    mocks.verifyOtp.mockResolvedValueOnce({
      data: { session: { access_token: 'redacted' }, user: { id: 'user-1' } },
      error: null,
    });

    const response = await POST(confirmPost(
      { token_hash: 'recovery-token-hash', type: 'recovery' },
      { origin: 'null', 'sec-fetch-site': 'same-origin' },
    ));

    expect(locationPath(response)).toBe('/update-password?session_ready=1');
  });

  it('keeps the requesting browser next path when the confirm screen posts with the signed state', async () => {
    mocks.verifyOtp.mockResolvedValueOnce({
      data: { session: { access_token: 'redacted' }, user: { id: 'user-1' } },
      error: null,
    });

    const response = await POST(confirmPost(
      { token_hash: 'recovery-token-hash', type: 'recovery' },
      undefined,
      signedRecoveryCookie(),
    ));

    expect(locationPath(response)).toBe('/update-password?session_ready=1&next=%2Fcommunity%3Fsort%3Dhot');
  });

  it.each([
    ['a cross-site form', { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' }],
    ['an untrusted origin', { origin: 'https://evil.example' }],
    ['an origin that differs from the requested host', { origin: 'https://evil.example', host: 'xsquare.kr' }],
    ['an opaque origin', { origin: 'null' }],
    ['an opaque origin from another site', { origin: 'null', 'sec-fetch-site': 'cross-site' }],
    ['no origin or fetch metadata', {}],
  ])('rejects %s without consuming the token hash', async (_label, headers) => {
    const response = await POST(confirmPost({ token_hash: 'recovery-token-hash', type: 'recovery' }, headers));

    expect(response.status).toBe(303);
    expect(locationPath(response)).toBe('/login?mode=reset&reset_error=browser_mismatch');
    expect(mocks.verifyOtp).not.toHaveBeenCalled();
  });

  it('rejects a confirm post without a recovery token hash', async () => {
    const missing = await POST(confirmPost({ type: 'recovery' }));
    expect(locationPath(missing)).toBe('/login?mode=reset&reset_error=missing_code');

    const wrongType = await POST(confirmPost({ token_hash: 'recovery-token-hash', type: 'signup' }));
    expect(locationPath(wrongType)).toBe('/login?mode=reset&reset_error=browser_mismatch');
    expect(mocks.verifyOtp).not.toHaveBeenCalled();
  });

  it('routes an expired token hash from the confirm screen through the recovery error UX', async () => {
    mocks.verifyOtp.mockResolvedValueOnce({
      data: { session: null, user: null },
      error: { code: 'otp_expired', message: 'private token detail' },
    });

    const response = await POST(confirmPost({ token_hash: 'reused-token-hash', type: 'recovery' }));

    expect(response.status).toBe(303);
    expect(locationPath(response)).toBe('/login?mode=reset&reset_error=link_expired_or_used');
    expect(response.cookies.get(RECOVERY_PROOF_COOKIE_NAME)).toBeUndefined();
  });

  it('normalizes an expired provider link before attempting verification', async () => {
    const response = await GET(request(
      '/auth/recovery/callback?error_code=otp_expired&error_description=private-token-detail',
      signedRecoveryCookie(),
    ));

    expect(locationPath(response)).toBe(
      '/login?mode=reset&reset_error=link_expired_or_used&next=%2Fcommunity%3Fsort%3Dhot',
    );
    expect(response.headers.get('location')).not.toContain('private');
    expect(mocks.verifyOtp).not.toHaveBeenCalled();
  });

  it('rejects a missing token hash without trusting a query next path', async () => {
    const response = await GET(request(
      '/auth/recovery/callback?next=https%3A%2F%2Fevil.example%2Fsteal',
      signedRecoveryCookie(),
    ));

    expect(locationPath(response)).toBe(
      '/login?mode=reset&reset_error=missing_code&next=%2Fcommunity%3Fsort%3Dhot',
    );
    expect(response.headers.get('location')).not.toContain('evil');
    expect(mocks.verifyOtp).not.toHaveBeenCalled();
  });

  it('expires a verified recovery session when the current user cannot be revalidated', async () => {
    mocks.verifyOtp.mockImplementationOnce(async () => {
      mocks.setAll?.([
        {
          name: 'sb-local-auth-token',
          value: 'session-value',
          options: { httpOnly: true, path: '/', sameSite: 'lax' },
        },
      ], {});
      return {
        data: { session: { access_token: 'redacted' }, user: { id: 'user-1' } },
        error: null,
      };
    });
    mocks.getUser.mockResolvedValueOnce({
      data: { user: null },
      error: { code: 'session_not_found', message: 'private session detail' },
    });

    const response = await GET(request(
      '/auth/recovery/callback?token_hash=recovery-token-hash&type=recovery',
      signedRecoveryCookie(),
    ));

    expect(locationPath(response)).toBe(
      '/login?mode=reset&reset_error=session_not_found&next=%2Fcommunity%3Fsort%3Dhot',
    );
    expect(mocks.signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(response.headers.get('set-cookie')).not.toContain('session-value');
    expect(response.headers.get('set-cookie')).toContain('sb-local-auth-token=;');
    expect(response.headers.get('set-cookie') ?? '').not.toContain(
      `${AUTH_NEXT_COOKIE_NAME}=;`,
    );
    expect(response.headers.get('location')).not.toContain('private');
    expect(mocks.getClaims).not.toHaveBeenCalled();
    expect(response.cookies.get(RECOVERY_PROOF_COOKIE_NAME)).toBeUndefined();
  });
});
