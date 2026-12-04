import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  AOUAD_POPUP_ENABLED: true,
  find: vi.fn(),
}));

vi.mock('@/lib/aouad-popup', () => mocks);
vi.mock('@/lib/aouad-share.server', () => ({
  AOUAD_SHARE_COOKIE: 'aouad_share',
  aouadShareCookieMaxAge: () => 604800,
  findAouadShareLink: mocks.find,
}));
import { GET } from './route';

const TOKEN = 'Abcdefghijklmnopqrstuv';
const LINK = { label: '시험', sha256: 'x', expiresAt: '2027-01-01T00:00:00+09:00' };

function open(token = TOKEN) {
  return GET(new NextRequest(`https://xsquare.kr/ip/aouad/share/${token}`), { params: Promise.resolve({ token }) });
}

function expectClosedRedirect(response: Response) {
  expect(response.status).toBe(303);
  expect(response.headers.get('location')).toBe('/ip/aouad');
  expect(response.headers.get('set-cookie')).toBeNull();
  expect(response.headers.get('cache-control')).toBe('private, no-store, max-age=0');
}

beforeEach(() => {
  mocks.AOUAD_POPUP_ENABLED = true;
  mocks.find.mockReset().mockReturnValue(LINK);
  vi.stubEnv('NODE_ENV', 'production');
});
afterEach(() => vi.unstubAllEnvs());

describe('지우학 공유 링크 Route Handler', () => {
  it('유효한 토큰이면 출입 쿠키를 심고 시연으로 303 이동한다', async () => {
    const response = await open();
    expect(mocks.find).toHaveBeenCalledWith(TOKEN);
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('/ip/aouad');
    const cookie = response.headers.get('set-cookie') ?? '';
    expect(cookie).toContain(`aouad_share=${TOKEN}`);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Secure/i);
    expect(cookie).toMatch(/SameSite=lax/i);
    expect(cookie).toMatch(/Path=\//);
    expect(cookie).toMatch(/Max-Age=604800/);
    expect(response.headers.get('cache-control')).toBe('private, no-store, max-age=0');
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
    expect(response.headers.get('x-robots-tag')).toBe('noindex, nofollow');
  });

  it('개발 서버에서는 Secure 없이 심는다', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    const response = await open();
    expect(response.headers.get('set-cookie') ?? '').not.toMatch(/Secure/i);
  });

  it('틀리거나 만료·회수된 토큰은 쿠키 없이 시연 주소로 보내 404 화면을 받게 한다', async () => {
    mocks.find.mockReturnValue(null);
    expectClosedRedirect(await open());
  });

  it('전체 회수 스위치가 꺼지면 토큰을 보지도 않고 쿠키 없이 보낸다', async () => {
    mocks.AOUAD_POPUP_ENABLED = false;
    expectClosedRedirect(await open());
    expect(mocks.find).not.toHaveBeenCalled();
  });
});
