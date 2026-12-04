import 'server-only';

import { createHash, timingSafeEqual } from 'node:crypto';
import { cookies } from 'next/headers';

/* 지우학 시연을 운영자 계정 없이 보여 줘야 할 때(IR 자료·제안서에 넣는 링크) 쓰는 공유 링크다.
 *
 * 링크는 `/ip/aouad/share/<토큰>`이다. 저장소에는 토큰 원문이 아니라 SHA-256 해시만 둔다. 링크를 열면 Route Handler가
 * 토큰을 확인해 브라우저에 출입 쿠키를 심고 `/ip/aouad`로 보낸다. 그 뒤 페이지·에셋 요청마다 `canViewAouadPopup()`이 쿠키의
 * 토큰을 이 목록과 다시 대조하므로, 항목을 지우거나 만료 시각이 지나면 이미 쿠키를 받은 브라우저도 다음 요청부터 닫힌다.
 * 링크를 받은 사람이 다시 전달하면 그 사람도 열 수 있다 — 그래서 용도별로 따로 두고 따로 회수한다. 새 링크를 만들거나 회수하는
 * 순서는 docs/runbooks/aouad-executive-demo.md 의 '공유 링크'를 따른다. */
export type AouadShareLink = {
  /** 용도(회수할 때 찾는 이름). 화면·응답에 내보내지 않는다. */
  readonly label: string;
  /** 토큰 원문의 SHA-256 hex. */
  readonly sha256: string;
  /** 이 시각부터는 열리지 않는다. */
  readonly expiresAt: string;
};

export const AOUAD_SHARE_LINKS: readonly AouadShareLink[] = [
  {
    label: 'IR 자료(2026-12)',
    sha256: 'ea2067e059eea8b61915a59c338c536e7b67ee9b360c23aebcfa097300f5025f',
    expiresAt: '2027-07-01T00:00:00+09:00',
  },
];

export const AOUAD_SHARE_COOKIE = 'aouad_share';

/** 쿠키 수명은 짧게 두고, 링크를 다시 열면 새로 심는다. 만료 시각을 넘기지 않는다. */
const COOKIE_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{22,64}$/;

export function findAouadShareLink(
  token: string,
  now: Date = new Date(),
  links: readonly AouadShareLink[] = AOUAD_SHARE_LINKS,
): AouadShareLink | null {
  if (!TOKEN_PATTERN.test(token)) return null;
  const digest = createHash('sha256').update(token).digest();
  for (const link of links) {
    const expected = Buffer.from(link.sha256, 'hex');
    if (expected.length !== digest.length || !timingSafeEqual(expected, digest)) continue;
    return now.getTime() < Date.parse(link.expiresAt) ? link : null;
  }
  return null;
}

export function aouadShareCookieMaxAge(link: AouadShareLink, now: Date = new Date()): number {
  const untilExpiry = Math.floor((Date.parse(link.expiresAt) - now.getTime()) / 1000);
  return Math.max(0, Math.min(COOKIE_MAX_AGE_SECONDS, untilExpiry));
}

/** 현재 요청이 유효한 공유 링크 쿠키를 가졌는지. 운영자 확인보다 먼저, DB 조회 없이 판정한다. */
export async function hasAouadShareAccess(): Promise<boolean> {
  const token = (await cookies()).get(AOUAD_SHARE_COOKIE)?.value;
  return Boolean(token && findAouadShareLink(token));
}
