import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { Settings, type SettingsKakaoChannelView } from '@/components/screens/Settings';
import { isUnusableLoginEmail } from '@/lib/auth/email-change';
import { emailChangeConfig } from '@/lib/auth/email-change.server';
import { isOnboarded, onboardingPath } from '@/lib/auth/onboarding';
import { getCurrentAuthState } from '@/lib/auth/server';
import { getMemberWithdrawalPresentation } from '@/lib/account-deletion.server';
import { UNAVAILABLE_MEMBER_WITHDRAWAL_PRESENTATION } from '@/lib/account-deletion';
import { getProfileAvatarPresentation } from '@/lib/profile-avatar.server';
import { readMyMarketingConsentState } from '@/lib/marketing-consent.server';
import { hasKakaoIdentity, KAKAO_LINK_RESULT_PARAM, kakaoLinkNotice, readKakaoLinkResult } from '@/lib/kakao/account-link';
import { kakaoChannelConfig, type KakaoChannelConfig } from '@/lib/kakao/channel-config.server';
import { MARKETING_CHANNELS, MARKETING_CHANNELS_WITH_KAKAO, marketingKakaoVisible } from '@/lib/marketing-consent';
import { phoneVerificationConfig, phoneVerificationView, readMyVerifiedPhone } from '@/lib/sms/phone-verification.server';
import { createClient } from '@/lib/supabase/server';

export const metadata: Metadata = {
  title: '설정 — 엑스스퀘어',
  description: '프로필을 편집하고 계정 정보와 마케팅 정보 수신 동의를 관리하세요.',
};

type PageProps = {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
};

/*
 * 카카오 계정 연결·카카오톡 채널 줄(1014-014, 리뷰 F10). 스위치가 켜졌을 때만 Auth에서 이 회원의 identity를 다시 읽는다.
 * 연결을 마치고 돌아온 결과(?kakao_link=)는 누구나 만들 수 있는 값이라 실제 연결 상태와 맞을 때만 안내한다.
 */
async function kakaoChannelView(
  config: KakaoChannelConfig,
  searchParams: PageProps['searchParams'],
): Promise<SettingsKakaoChannelView> {
  const supabase = await createClient();
  const [{ data }, params] = await Promise.all([supabase.auth.getUser(), searchParams]);
  const linked = hasKakaoIdentity(data.user?.identities);
  const couponOffered = Boolean(config.couponCode);
  const notice = kakaoLinkNotice(readKakaoLinkResult(params?.[KAKAO_LINK_RESULT_PARAM]), linked, couponOffered);
  return { channelPublicId: config.channelPublicId, linked, couponOffered, ...(notice ? { notice } : {}) };
}

export default async function Page({ searchParams }: PageProps = {}) {
  const auth = await getCurrentAuthState();

  if (auth.isConfigured && !auth.user) {
    redirect(`/login?next=${encodeURIComponent('/settings')}`);
  }

  if (auth.user && !isOnboarded(auth.profile, auth.user.email)) {
    redirect(onboardingPath('/settings'));
  }

  const nickname = auth.profile?.nickname ?? '';
  /* 휴대폰 번호 인증은 스위치가 켜졌을 때만 읽는다 — 꺼져 있으면 설정 화면은 예전과 같다(1014-005·006). */
  const phoneConfig = auth.isConfigured && auth.user ? phoneVerificationConfig() : null;
  const kakaoConfig = kakaoChannelConfig();
  const [avatar, accountDeletion, marketingConsent, verifiedPhone, kakaoChannel] = await Promise.all([
    getProfileAvatarPresentation({
      avatarPath: auth.profile?.avatar_path ?? null,
      nickname,
    }),
    auth.isConfigured && auth.user
      ? getMemberWithdrawalPresentation()
      : UNAVAILABLE_MEMBER_WITHDRAWAL_PRESENTATION,
    auth.isConfigured && auth.user ? readMyMarketingConsentState() : Promise.resolve(null),
    phoneConfig ? createClient().then(readMyVerifiedPhone) : Promise.resolve(null),
    kakaoConfig && auth.isConfigured && auth.user ? kakaoChannelView(kakaoConfig, searchParams) : Promise.resolve(undefined),
  ]);

  /* 카카오톡 수신 동의 줄은 카카오톡 채널 스위치가 켜졌거나 이미 동의한 회원에게만 그린다(1014-010). */
  const withKakao = marketingKakaoVisible(kakaoConfig !== null, marketingConsent);
  /* 로그인 이메일이 쓸 수 없는 주소(Apple 이메일 가리기 릴레이·빈 값)인 회원만 다른 이메일로 바꿀 수 있다(2026-11-17). */
  const loginEmail = auth.user?.email?.trim() ?? '';
  const emailChange = auth.isConfigured && auth.user && isUnusableLoginEmail(loginEmail) && emailChangeConfig()
    ? { currentEmail: loginEmail, required: !loginEmail }
    : undefined;

  return (
    <Settings
      accountDeletion={accountDeletion}
      accountDeletionRequestKey={crypto.randomUUID()}
      avatarInitial={avatar.avatarInitial}
      avatarUrl={avatar.avatarUrl}
      email={auth.profile?.email ?? auth.user?.email ?? ''}
      {...(emailChange ? { emailChange } : {})}
      marketingConsent={marketingConsent}
      marketingConsentUnavailable={auth.isConfigured && Boolean(auth.user) && marketingConsent === null}
      marketingChannels={withKakao ? MARKETING_CHANNELS_WITH_KAKAO : MARKETING_CHANNELS}
      isConfigured={auth.isConfigured}
      nickname={nickname}
      residenceCountry={auth.profile?.residence_country_code ?? ''}
      phoneVerification={phoneConfig ? phoneVerificationView(phoneConfig, verifiedPhone) : undefined}
      {...(kakaoChannel ? { kakaoChannel } : {})}
    />
  );
}
