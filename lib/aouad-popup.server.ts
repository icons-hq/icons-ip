import 'server-only';

import { hasAdminCapability } from '@/lib/admin/access';
import { getCurrentAdminAuthState } from '@/lib/auth/admin';
import { AOUAD_POPUP_ENABLED, AOUAD_POPUP_PUBLIC } from './aouad-popup';
import { hasAouadShareAccess } from './aouad-share.server';

/** 로컬 브라우저 QA용. Preview/production 빌드는 환경 변수가 남아도 우회하지 못한다. */
export function isAouadLocalPreviewEnabled(): boolean {
  return process.env.NODE_ENV === 'development'
    && process.env.ICONS_AOUAD_LOCAL_PREVIEW === '1';
}

/** 공개 모드는 익명을 허용한다. 비공개 모드는 유효한 공유 링크 쿠키(`lib/aouad-share.server.ts`)가 있거나,
 *  정지되지 않은 계정의 `platform.manage` 권한이 있을 때만 연다. */
export async function canViewAouadPopup(): Promise<boolean> {
  if (!AOUAD_POPUP_ENABLED) return false;
  if (AOUAD_POPUP_PUBLIC || isAouadLocalPreviewEnabled()) return true;
  if (await hasAouadShareAccess()) return true;
  const auth = await getCurrentAdminAuthState();
  return hasAdminCapability(auth, 'platform.manage');
}
