const { legacyOperatorAccessFixture } = await vi.hoisted(() => import('@/lib/admin/access.test-fixtures'));
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ auth: vi.fn(), shareCookie: undefined as string | undefined }));
vi.mock('@/lib/auth/admin', () => ({ getCurrentAdminAuthState: mocks.auth }));
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (name === 'aouad_share' && mocks.shareCookie ? { value: mocks.shareCookie } : undefined),
  }),
}));

import { AOUAD_POPUP_ENABLED, AOUAD_POPUP_PUBLIC } from './aouad-popup';
import { canViewAouadPopup } from './aouad-popup.server';

/* 이 파일은 AOUAD 상수를 가짜로 바꾸지 않고 코드에 적힌 값을 그대로 본다. aouad-popup.server.test.ts·AouadShowcaseCard.test.tsx는 상수를
   가짜로 바꿔 두 모드의 동작을 각각 확인하므로, 오픈 때 실제로 어느 모드로 나가는지는 여기서 잠근다(2026-12-01 오픈 점검, T1-F15).
   사이트맵에 이 경로가 없다는 것은 search-engines.test.ts가 잠근다. */
beforeEach(() => {
  mocks.auth.mockReset().mockResolvedValue({ isStaff: false });
  mocks.shareCookie = undefined;
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('ICONS_AOUAD_LOCAL_PREVIEW', '');
});
afterEach(() => vi.unstubAllEnvs());

describe('AOUAD 시연 스위치 기본값', () => {
  it('공개는 닫고 스태프 열람(전체 회수 스위치)은 켜 둔다', () => {
    expect(AOUAD_POPUP_PUBLIC).toBe(false);
    expect(AOUAD_POPUP_ENABLED).toBe(true);
  });

  it('이 기본값에서 비로그인·일반 회원은 열 수 없고 platform.manage 권한 운영자는 연다', async () => {
    await expect(canViewAouadPopup()).resolves.toBe(false);
    expect(mocks.auth).toHaveBeenCalledOnce();

    mocks.auth.mockResolvedValue({ isStaff: true, operatorAccess: legacyOperatorAccessFixture() });
    await expect(canViewAouadPopup()).resolves.toBe(true);
  });

  it('맞지 않는 공유 링크 쿠키로는 열리지 않고 운영자 확인으로 넘어간다', async () => {
    mocks.shareCookie = 'Abcdefghijklmnopqrstuv';
    await expect(canViewAouadPopup()).resolves.toBe(false);
    expect(mocks.auth).toHaveBeenCalledOnce();
  });
});
