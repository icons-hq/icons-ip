import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ cookie: undefined as string | undefined }));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (name === 'aouad_share' && mocks.cookie ? { value: mocks.cookie } : undefined) }),
}));

import {
  AOUAD_SHARE_LINKS,
  aouadShareCookieMaxAge,
  findAouadShareLink,
  hasAouadShareAccess,
  type AouadShareLink,
} from './aouad-share.server';

const TOKEN = 'Abcdefghijklmnopqrstuv';
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const LINK: AouadShareLink = { label: '시험', sha256: sha(TOKEN), expiresAt: '2027-01-01T00:00:00+09:00' };
const BEFORE = new Date('2026-12-04T12:00:00+09:00');

beforeEach(() => {
  mocks.cookie = undefined;
});

describe('지우학 공유 링크 토큰', () => {
  it('해시가 맞고 만료 전이면 링크를 돌려준다', () => {
    expect(findAouadShareLink(TOKEN, BEFORE, [LINK])).toBe(LINK);
  });

  it('틀리거나 형식이 아닌 토큰은 거절한다', () => {
    expect(findAouadShareLink(`${TOKEN.slice(0, -1)}w`, BEFORE, [LINK])).toBeNull();
    expect(findAouadShareLink('short', BEFORE, [LINK])).toBeNull();
    expect(findAouadShareLink(`${TOKEN}/../x`, BEFORE, [LINK])).toBeNull();
    expect(findAouadShareLink(sha(TOKEN), BEFORE, [LINK])).toBeNull();
  });

  it('만료 시각부터는 열리지 않고, 목록에서 지우면 회수된다', () => {
    expect(findAouadShareLink(TOKEN, new Date('2027-01-01T00:00:00+09:00'), [LINK])).toBeNull();
    expect(findAouadShareLink(TOKEN, BEFORE, [])).toBeNull();
  });

  it('쿠키 수명은 7일을 넘지 않고 만료 시각도 넘지 않는다', () => {
    expect(aouadShareCookieMaxAge(LINK, BEFORE)).toBe(7 * 24 * 60 * 60);
    expect(aouadShareCookieMaxAge(LINK, new Date('2026-12-31T23:00:00+09:00'))).toBe(60 * 60);
    expect(aouadShareCookieMaxAge(LINK, new Date('2027-02-01T00:00:00+09:00'))).toBe(0);
  });

  it('저장소의 링크 목록에는 토큰 원문이 아니라 해시만 있다', () => {
    expect(AOUAD_SHARE_LINKS.length).toBeGreaterThan(0);
    for (const link of AOUAD_SHARE_LINKS) {
      expect(link.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(Number.isNaN(Date.parse(link.expiresAt))).toBe(false);
      expect(link.label.trim()).not.toBe('');
    }
    expect(new Set(AOUAD_SHARE_LINKS.map((link) => link.sha256)).size).toBe(AOUAD_SHARE_LINKS.length);
    expect(new Set(AOUAD_SHARE_LINKS.map((link) => link.label)).size).toBe(AOUAD_SHARE_LINKS.length);
  });

  it('쿠키가 없거나 맞지 않으면 공유 접근이 아니다', async () => {
    await expect(hasAouadShareAccess()).resolves.toBe(false);
    mocks.cookie = TOKEN;
    await expect(hasAouadShareAccess()).resolves.toBe(false);
  });
});
