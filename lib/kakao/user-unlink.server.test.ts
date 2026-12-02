import { describe, expect, it, vi } from 'vitest';
import { kakaoUnlinkAdminKey, unlinkKakaoUser } from './user-unlink.server';

const ADMIN_KEY = 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6';

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('unlinkKakaoUser', () => {
  it('어드민 키로 회원번호의 연결을 끊는다', async () => {
    const fetch = vi.fn(async () => jsonResponse(200, { id: 1234567890 }));
    await expect(unlinkKakaoUser('1234567890', { adminKey: ADMIN_KEY, fetch })).resolves.toEqual({ ok: true });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://kapi.kakao.com/v1/user/unlink');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).Authorization).toBe(`KakaoAK ${ADMIN_KEY}`);
    expect(init.body).toBe('target_id_type=user_id&target_id=1234567890');
  });

  it('이미 끊긴 회원(-101)은 성공으로 본다', async () => {
    const fetch = vi.fn(async () => jsonResponse(400, { code: -101, msg: 'not registered user' }));
    await expect(unlinkKakaoUser('42', { adminKey: ADMIN_KEY, fetch })).resolves.toEqual({ ok: true });
  });

  it('다른 오류와 다른 회원번호 응답은 실패다', async () => {
    await expect(unlinkKakaoUser('42', { adminKey: ADMIN_KEY, fetch: vi.fn(async () => jsonResponse(401, { code: -401 })) }))
      .resolves.toEqual({ ok: false, reason: 'http_error', status: 401, code: -401 });
    await expect(unlinkKakaoUser('42', { adminKey: ADMIN_KEY, fetch: vi.fn(async () => jsonResponse(200, { id: 43 })) }))
      .resolves.toEqual({ ok: false, reason: 'unexpected_response', status: 200 });
    await expect(unlinkKakaoUser('42', { adminKey: ADMIN_KEY, fetch: vi.fn(async () => { throw new Error('down'); }) }))
      .resolves.toEqual({ ok: false, reason: 'network_error' });
  });

  it('키가 없거나 회원번호 형식이 어긋나면 부르지 않는다', async () => {
    const fetch = vi.fn();
    await expect(unlinkKakaoUser('42', { adminKey: null, fetch })).resolves.toEqual({ ok: false, reason: 'unconfigured' });
    await expect(unlinkKakaoUser('abc', { adminKey: ADMIN_KEY, fetch })).resolves.toEqual({ ok: false, reason: 'invalid_user' });
    expect(fetch).not.toHaveBeenCalled();
    expect(kakaoUnlinkAdminKey({ KAKAO_ADMIN_KEY: ' short ' })).toBeNull();
    expect(kakaoUnlinkAdminKey({ KAKAO_ADMIN_KEY: ADMIN_KEY })).toBe(ADMIN_KEY);
  });
});
