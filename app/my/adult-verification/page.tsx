import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

import { AdultVerification } from '@/components/screens/AdultVerification';
import { ADULT_AGE_YEARS } from '@/lib/age/adult-age';
import { kstCalendarDate } from '@/lib/age/minimum-age';
import { isOnboarded, onboardingPath } from '@/lib/auth/onboarding';
import { getCurrentAuthState } from '@/lib/auth/server';
import { adultVerificationReturnPath } from '@/lib/identity/adult-verification.server';
import { ADULT_VERIFICATION_PATH, adultVerificationHref } from '@/lib/identity/adult-verification-routes';
import { loadMyAdultVerification } from '@/lib/identity/adult-verification-status.server';
import { adultVerificationEnabledFor } from '@/lib/identity/kcp-cert-config';
import { readOwnOverseasRequest } from './overseas/actions';

export const metadata: Metadata = {
  title: '성인 인증 — 엑스스퀘어',
  description: '국내 휴대폰 또는 해외 신분증으로 19금 상품의 성인 인증을 신청하고 결과를 확인합니다.',
  robots: { index: false, follow: false },
};

/* 성인 인증은 계정에 붙는 증거라 로그인·온보딩을 마친 회원만 연다. 돌아갈 경로(next)는
   서버가 같은 사이트 화면 경로로 좁힌 값만 화면에 넘긴다. */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const requestedNext = typeof params.next === 'string' ? params.next : null;
  const next = adultVerificationReturnPath(requestedNext ?? ADULT_VERIFICATION_PATH);
  const selfHref = adultVerificationHref(requestedNext ? next : null);

  const auth = await getCurrentAuthState();
  if (!auth.user) redirect(`/login?next=${encodeURIComponent(selfHref)}`);
  if (!isOnboarded(auth.profile, auth.user.email)) redirect(onboardingPath(selfHref));

  /* 국내 회원(거주 국가 한국·인증 번호 +82)에게는 해외 신분증 신청을 보이지 않는다. 판정은 DB가 하고(접수도 DB가 거절한다),
     읽지 못하면 신청 링크를 그대로 둔다 — 링크를 눌러도 접수는 DB가 막는다. 거주 국가만으로 막힌 회원에게는
     설정의 거주 국가 칸으로 가는 길을 보인다(2026-12-02). */
  const [status, overseas] = await Promise.all([loadMyAdultVerification(), readOwnOverseasRequest().catch(() => null)]);

  return (
    <AdultVerification
      eligibleBirthYear={kstCalendarDate(new Date()).year - ADULT_AGE_YEARS}
      enabled={adultVerificationEnabledFor(auth.user.id)}
      next={next}
      overseasAvailable={overseas?.intakeStatus !== 'domestic_member'}
      residenceChangeOpens={overseas?.residenceChangeOpens === true}
      status={status}
    />
  );
}
