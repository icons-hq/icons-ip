'use client';

import {
  startTransition,
  useActionState,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { linkKakaoAccountAction, requestPasswordResetAction, type AuthActionState } from '@/app/login/actions';
import {
  checkKakaoChannelRewardAction,
  updateMarketingConsentAction,
  updateProfileAction,
  updateResidenceCountryAction,
  type SettingsActionState,
} from '@/app/settings/actions';
import Link from 'next/link';
import { AccountDeletionPanel } from '@/components/account/AccountDeletionPanel';
import { CountryPicker } from '@/components/account/CountryPicker';
import { MemberActivityConsent } from '@/components/account/MemberActivityConsent';
import { CustomerDemographicConsent } from '@/components/account/CustomerDemographicConsent';
import { EmailChangePanel, type EmailChangePanelView } from '@/components/screens/EmailChangePanel';
import { PhoneVerificationPanel, type PhoneVerificationPanelView } from '@/components/screens/OnboardingPhoneVerification';
import { Icon } from '@/components/ui/Icon';
import { TurnstileField } from '@/components/auth/TurnstileField';
import { MypageShell } from '@/components/wc/MypageShell';
import { WcButton } from '@/components/wc/WcButton';
import type { MemberWithdrawalPresentation } from '@/lib/account-deletion';
import { ADDRESS_BOOK_PATH } from '@/lib/address-book';
import { RESIDENCE_COUNTRIES } from '@/lib/country-names';
import { RESIDENCE_COUNTRY_SECTION_ID } from '@/lib/identity/overseas-adult';
import { kakaoChannelAddUrl, type KakaoLinkNotice } from '@/lib/kakao/account-link';
import { LEGAL_DOCUMENT_LABELS, legalDocumentHref } from '@/lib/legal/links';
import {
  marketingChannelConsentLabel,
  marketingConsentNoticeFor,
  MARKETING_CHANNEL_FIELDS,
  MARKETING_CHANNEL_LABELS,
  MARKETING_CHANNELS,
  MARKETING_CONSENT_NOTICE,
  MARKETING_KAKAO_OFFERED_FIELD,
  type MarketingChannel,
  type MarketingChannelConsent,
  type MarketingConsentState,
} from '@/lib/marketing-consent';
import { PROFILE_IMAGE_ACCEPT } from '@/lib/profile';
import { uploadProfileAvatar } from '@/lib/profile-upload.client';

interface SettingsProps {
  accountDeletion: MemberWithdrawalPresentation;
  accountDeletionRequestKey: string;
  avatarInitial: string;
  avatarUrl: string | null;
  email: string;
  /** 수단별 마케팅 정보 수신 동의. 읽지 못하면 null — 미동의로 그리고 저장은 서버가 판정한다. */
  marketingConsent: MarketingConsentState | null;
  /** 동의 상태를 읽지 못했다. 미동의로 그려 저장하면 실제 동의를 철회하게 되므로 폼을 잠근다. */
  marketingConsentUnavailable?: boolean;
  /** 그릴 수신 동의 수단. 카카오톡 채널 스위치가 꺼져 있으면 이메일·SMS 두 줄 그대로다(1014-010). */
  marketingChannels?: readonly MarketingChannel[];
  isConfigured: boolean;
  nickname: string;
  /** 가입 때 고른 거주 국가·지역(ISO 3166-1 alpha-2). 2026-11-27 이전 가입 회원은 비어 있다. */
  residenceCountry?: string;
  /** 휴대폰 번호 인증(1014-005·006). 스위치가 꺼져 있으면 없다 — 그때 설정 화면은 예전과 같다. */
  phoneVerification?: PhoneVerificationPanelView;
  /** 로그인 이메일이 쓸 수 없는 주소(Apple 이메일 가리기 릴레이·빈 값)일 때만 있다 — 다른 이메일로 바꾸는 조각(2026-11-17). */
  emailChange?: EmailChangePanelView;
  /** 카카오 계정 연결·카카오톡 채널(1014-014, 리뷰 F10). 카카오톡 채널 스위치가 꺼져 있으면 없다 — 화면은 예전과 같다. */
  kakaoChannel?: SettingsKakaoChannelView;
}

export interface SettingsKakaoChannelView {
  /** 카카오톡 채널 프로필 ID — 채널 추가 링크에 쓴다. */
  channelPublicId: string;
  /** 이 회원에게 카카오 identity가 있는지(서버가 Auth에서 확인한 값). */
  linked: boolean;
  /** 친구 추가 쿠폰을 설정했는지. */
  couponOffered: boolean;
  /** 카카오 계정 연결을 마치고 돌아온 결과 안내 — 서버가 실제 연결 상태와 맞는 것만 넘긴다. */
  notice?: KakaoLinkNotice;
}

const emptyState: SettingsActionState = {};
const emptyResetState: AuthActionState = {};
const emptyKakaoLinkState: AuthActionState = {};
const emptyKakaoRewardState: SettingsActionState = {};

/* 필수 동의(이용약관·개인정보)는 변경 불가 — 동의 완료 상태만 읽기 전용으로 표시 */
function RequiredConsentRow({ label }: { label: string }) {
  return (
    <div className="wc-auth__agree-row">
      <span aria-hidden className="wc-settings__consent-check">✓</span>
      <span>
        {label} <em className="wc-auth__req">필수</em>
      </span>
      <span className="wc-settings__consent-state">동의 완료</span>
    </div>
  );
}

/* 설정에서 나가는 링크 행(11 §5.7 ④ 약관 및 정책 — 16/700 + ›). */
function SettingsLinkRow({ href, label, hint }: { href: string; label: string; hint?: string }) {
  return (
    <li>
      <Link className="wc-settings__link-row" href={href}>
        <span>
          <strong>{label}</strong>
          {hint ? <span className="wc-settings__link-hint">{hint}</span> : null}
        </span>
        <span aria-hidden className="wc-settings__link-arrow"><Icon name="chevronRight" size={18} /></span>
      </Link>
    </li>
  );
}

/*
 * 비밀번호 변경 진입(MY-09). 로그인 세션만으로 비밀번호를 바꾸는 화면을 열지 않는다 — 세션을 가진 사람이
 * 현재 비밀번호 없이 비밀번호를 바꾸고 소유자를 모든 기기에서 로그아웃시킬 수 있기 때문이다(L6 리뷰 l6-data-2).
 * 대신 로그인 화면의 '비밀번호 재설정'과 같은 서버 액션으로 계정 이메일에 재설정 링크를 보낸다. 링크(recovery
 * 콜백)를 연 사람만 새 비밀번호를 저장할 수 있어 메일함 소유가 재인증이 되고, 저장 뒤 설정으로 돌아온다.
 *
 * 보내는 동안은 disabled 대신 aria-disabled 로 두고 onSubmit 에서 다시 보내기를 막는다 — 포커스된 버튼이
 * disabled 가 되면 브라우저가 포커스를 body 로 떨궈, 키보드로 보낸 사람이 결과 행에서 이어가지 못한다(L6 QA
 * l6-qa-2). 계정 이메일·Supabase 설정이 없을 때는 처음부터 누를 수 없으니 그대로 disabled 다.
 */
export function PasswordResetRow({ email, isConfigured }: { email: string; isConfigured: boolean }) {
  const [state, action, pending] = useActionState(requestPasswordResetAction, emptyResetState);
  const error = state.errors?.form ?? state.errors?.email;

  return (
    <li>
      <form
        action={action}
        className="wc-settings__reset-form"
        onSubmit={(event) => {
          /* 기본 동작을 막으면 React 가 폼 action 을 부르지 않는다 — 보내는 중의 두 번째 제출은 메일을 또 보내지 않는다. */
          if (pending) event.preventDefault();
        }}
      >
        <input name="email" type="hidden" value={email} />
        <input name="next" type="hidden" value="/settings" />
        <TurnstileField />
        <button
          className="wc-settings__link-row"
          aria-busy={pending || undefined}
          aria-disabled={pending ? 'true' : undefined}
          disabled={!isConfigured || !email}
          type="submit"
        >
          <span>
            <strong>비밀번호 변경</strong>
            <span className="wc-settings__link-hint">
              가입한 이메일로 재설정 링크를 보내요. 링크에서 새 비밀번호를 저장하면 모든 기기에서 로그아웃되고 새 비밀번호로 다시 로그인해요.
            </span>
          </span>
          <span className="wc-settings__link-action">{pending ? '보내는 중' : '메일 받기'}</span>
        </button>
      </form>
      <div aria-label="비밀번호 재설정 메일 상태" aria-live="polite" role="group">
        {error ? <div className="wc-auth__alert" role="alert">{error}</div> : null}
        {!error && state.message ? <div className="wc-auth__status" role="status">{state.message}</div> : null}
      </div>
    </li>
  );
}

/*
 * 카카오 계정 연결·카카오톡 채널(1014-014, 리뷰 F10). 카카오로 가입하지 않은 회원도 [카카오 계정 연결]로 카카오 계정을
 * 붙이면서 같은 카카오 동의 화면에서 채널을 추가할 수 있다. 연결된 회원은 채널 추가 링크와 [친구 추가 쿠폰 받기]로
 * 채널 관계를 다시 확인받는다 — 발급은 서버가 카카오 관계 조회 API로 확인한 뒤 회원·채널당 한 번만 한다.
 * 보내는 동안의 다시 보내기는 PasswordResetRow와 같이 onSubmit에서 막는다.
 */
function KakaoChannelSection({ isConfigured, view }: { isConfigured: boolean; view: SettingsKakaoChannelView }) {
  const [linkState, linkAction, linkPending] = useActionState(linkKakaoAccountAction, emptyKakaoLinkState);
  const [rewardState, rewardAction, rewardPending] = useActionState(checkKakaoChannelRewardAction, emptyKakaoRewardState);
  const linkError = linkState.errors?.form;
  const rewardError = rewardState.errors?.form;

  return (
    <section aria-labelledby="settings-kakao-heading" className="wc-settings__links" id="kakao-channel">
      <h2 className="wc-mypage__subtitle" id="settings-kakao-heading">카카오톡 채널</h2>
      {view.notice ? (
        <div className={view.notice.tone === 'alert' ? 'wc-auth__alert' : 'wc-auth__status'} role={view.notice.tone}>
          {view.notice.message}
        </div>
      ) : null}
      <ul>
        {view.linked ? (
          <>
            <li>
              <a className="wc-settings__link-row" href={kakaoChannelAddUrl(view.channelPublicId)} rel="noopener noreferrer" target="_blank">
                <span>
                  <strong>채널 추가하기</strong>
                  <span className="wc-settings__link-hint">카카오 계정이 연결돼 있어요. 엑스스퀘어 카카오톡 채널을 친구로 추가해요.</span>
                </span>
                <span className="wc-settings__link-action">채널 열기</span>
              </a>
            </li>
            {view.couponOffered ? (
              <li>
                <form
                  action={rewardAction}
                  className="wc-settings__reset-form"
                  data-kakao-channel-reward
                  onSubmit={(event) => {
                    if (rewardPending) event.preventDefault();
                  }}
                >
                  <button
                    aria-busy={rewardPending || undefined}
                    aria-disabled={rewardPending ? 'true' : undefined}
                    className="wc-settings__link-row"
                    disabled={!isConfigured}
                    type="submit"
                  >
                    <span>
                      <strong>친구 추가 쿠폰 받기</strong>
                      <span className="wc-settings__link-hint">채널을 추가했다면 눌러서 쿠폰을 받아요. 회원마다 한 번 드려요.</span>
                    </span>
                    <span className="wc-settings__link-action">{rewardPending ? '확인 중' : '쿠폰 받기'}</span>
                  </button>
                </form>
                <div aria-label="친구 추가 쿠폰 상태" aria-live="polite" role="group">
                  {rewardError ? <div className="wc-auth__alert" role="alert">{rewardError}</div> : null}
                  {!rewardError && rewardState.message ? <div className="wc-auth__status" role="status">{rewardState.message}</div> : null}
                </div>
              </li>
            ) : null}
          </>
        ) : (
          <li>
            <form
              action={linkAction}
              className="wc-settings__reset-form"
              data-kakao-account-link
              onSubmit={(event) => {
                if (linkPending) event.preventDefault();
              }}
            >
              <button
                aria-busy={linkPending || undefined}
                aria-disabled={linkPending ? 'true' : undefined}
                className="wc-settings__link-row"
                disabled={!isConfigured}
                type="submit"
              >
                <span>
                  <strong>카카오 계정 연결</strong>
                  <span className="wc-settings__link-hint">
                    카카오 계정을 연결하면서 같은 동의 화면에서 엑스스퀘어 카카오톡 채널을 추가할 수 있어요.
                    {view.couponOffered ? ' 채널을 추가하면 친구 추가 쿠폰을 한 번 드려요.' : ''}
                  </span>
                </span>
                <span className="wc-settings__link-action">{linkPending ? '이동 중' : '연결하기'}</span>
              </button>
            </form>
            <div aria-label="카카오 계정 연결 상태" aria-live="polite" role="group">
              {linkError ? <div className="wc-auth__alert" role="alert">{linkError}</div> : null}
              {!linkError && linkState.message ? <div className="wc-auth__status" role="status">{linkState.message}</div> : null}
            </div>
          </li>
        )}
      </ul>
    </section>
  );
}

/* 거주 국가·지역(2026-12-02). 해외 신분증 성인 인증의 국내 회원 판정이 이 값을 읽는다 — 성인 인증 화면이
   거주 국가만으로 막힌 회원을 이 칸(#residence-country)으로 보낸다. 고른 값은 저장해야 반영된다. 저장하면 서버가 화면을
   다시 그려 initialCountry가 새 값이 되므로, 저장된 값과 같으면 버튼을 잠그고 다른 값을 고르면 지난 결과 문구를 내린다. */
function ResidenceCountryForm({ initialCountry, isConfigured }: { initialCountry: string; isConfigured: boolean }) {
  const [state, action, pending] = useActionState(updateResidenceCountryAction, emptyState);
  const [country, setCountry] = useState(initialCountry);
  const fieldError = state.errors?.residenceCountry;
  const unchanged = country === initialCountry;

  return (
    <form action={action} aria-labelledby="settings-residence-heading" className="wc-mypage__form" id={RESIDENCE_COUNTRY_SECTION_ID}>
      <h2 className="wc-mypage__subtitle" id="settings-residence-heading">거주 국가·지역</h2>
      <CountryPicker
        errorId={fieldError ? 'settings-residence-country-error' : undefined}
        id="settings-residence-country"
        name="residenceCountry"
        onChange={setCountry}
        options={RESIDENCE_COUNTRIES}
        value={country}
      />
      <div aria-label="거주 국가 저장 상태" aria-live="polite" role="group">
        {fieldError ? (
          <p className="wc-auth__error" id="settings-residence-country-error" role="alert">{fieldError}</p>
        ) : null}
        {state.errors?.form ? <div className="wc-auth__alert" role="alert">{state.errors.form}</div> : null}
        {!pending && unchanged && state.message ? <div className="wc-auth__status" role="status">{state.message}</div> : null}
      </div>
      <WcButton className="settings-residence-submit" disabled={!isConfigured || pending || !country || unchanged} type="submit" variant="primary">
        {pending ? '저장 중' : '거주 국가 저장'}
      </WcButton>
    </form>
  );
}

/* 수단별 마케팅 정보 수신 동의(10/14 회의 S4 — LFS 설정의 메일·SMS 수신 동의와 같은 두 줄).
   동의 중이면 동의일을 함께 보여 준다(2년 재확인의 기준일). 이관 동의는 날짜 대신 "기존 동의(기록 전)". */
function MarketingConsentRow({ channel, consent, disabled }: { channel: MarketingChannel; consent: MarketingChannelConsent | null; disabled: boolean }) {
  const consentLabel = marketingChannelConsentLabel(consent);
  return (
    <div className="wc-auth__agree-row">
      <label>
        <input
          className="settings-marketing-input"
          defaultChecked={consent?.agreed === true}
          disabled={disabled}
          name={MARKETING_CHANNEL_FIELDS[channel]}
          type="checkbox"
        />
        <span>
          {MARKETING_CONSENT_NOTICE.title} ({MARKETING_CHANNEL_LABELS[channel]}) <em className="wc-auth__opt">선택</em>
        </span>
      </label>
      {consentLabel ? <span className="wc-settings__consent-state">{consentLabel}</span> : null}
    </div>
  );
}

export function Settings({
  accountDeletion,
  accountDeletionRequestKey,
  avatarInitial,
  avatarUrl,
  email,
  emailChange,
  marketingConsent,
  marketingConsentUnavailable = false,
  marketingChannels = MARKETING_CHANNELS,
  isConfigured,
  nickname,
  residenceCountry = '',
  phoneVerification,
  kakaoChannel,
}: SettingsProps) {
  const [profileState, profileAction, profilePending] = useActionState(updateProfileAction, emptyState);
  const [marketingState, marketingAction, marketingPending] = useActionState(updateMarketingConsentAction, emptyState);
  const [uploadErrors, setUploadErrors] = useState<SettingsActionState['errors']>();
  const [uploadPending, setUploadPending] = useState(false);
  const avatarInputRef = useRef<HTMLInputElement>(null);
  const profileBusy = uploadPending || profilePending;
  const visibleProfileErrors = uploadErrors ?? profileState.errors;
  const { notice: marketingNotice } = marketingConsentNoticeFor(marketingChannels);
  const kakaoOffered = marketingChannels.includes('kakao');

  async function handleProfileSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (profileBusy) return;

    const form = event.currentTarget;
    const payload = new FormData(form);
    const nicknameEntry = payload.get('nickname');
    const submittedNickname = typeof nicknameEntry === 'string' ? nicknameEntry : '';
    const file = avatarInputRef.current?.files?.[0] ?? null;
    setUploadErrors(undefined);

    if (file) {
      setUploadPending(true);
      const result = await uploadProfileAvatar({ nickname: submittedNickname, file });
      setUploadPending(false);

      if (!result.ok) {
        setUploadErrors(result.errors);
        return;
      }

      payload.set('avatarPath', result.path);
      if (avatarInputRef.current) avatarInputRef.current.value = '';
    }

    startTransition(() => profileAction(payload));
  }

  return (
    <MypageShell active="/settings">
      <div className="wc-mypage__headbar">
        <h1 className="wc-mypage__headbar-title">설정</h1>
      </div>
      <p className="wc-mypage__lede">프로필을 수정하고 마케팅 정보 수신 동의를 관리해요.</p>

      <form action={profileAction} className="wc-mypage__form" onSubmit={handleProfileSubmit}>
        <h2 className="wc-mypage__subtitle">프로필</h2>
        <div className="wc-settings__avatar-row">
          <span className="wc-mypage__avatar">
            {avatarUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img alt="프로필 아바타" height={72} src={avatarUrl} width={72} />
            ) : (
              <span aria-hidden>{avatarInitial}</span>
            )}
          </span>
          <label className="wc-mypage__field" htmlFor="settings-avatar">
            프로필 이미지
            <input
              accept={PROFILE_IMAGE_ACCEPT}
              aria-describedby={visibleProfileErrors?.avatar ? 'settings-avatar-error' : undefined}
              aria-invalid={visibleProfileErrors?.avatar ? true : undefined}
              className="settings-avatar-input"
              id="settings-avatar"
              ref={avatarInputRef}
              type="file"
            />
            <small>JPEG, PNG, WebP · 최대 5MB</small>
          </label>
        </div>
        <input disabled value={email} aria-label="이메일" />
        <label className="wc-mypage__field" htmlFor="settings-nickname">
          닉네임
          <input
            aria-describedby={visibleProfileErrors?.nickname ? 'settings-nickname-error' : undefined}
            aria-invalid={visibleProfileErrors?.nickname ? true : undefined}
            className="settings-nickname-control"
            defaultValue={nickname}
            id="settings-nickname"
            name="nickname"
            required
          />
        </label>

        <div aria-label="프로필 저장 상태" aria-live="polite" role="group">
          {visibleProfileErrors?.nickname && (
            <p className="wc-auth__error" id="settings-nickname-error" role="alert">
              {visibleProfileErrors.nickname}
            </p>
          )}
          {visibleProfileErrors?.avatar && (
            <p className="wc-auth__error" id="settings-avatar-error" role="alert">
              {visibleProfileErrors.avatar}
            </p>
          )}
          {visibleProfileErrors?.form && (
            <div className="wc-auth__alert" role="alert">
              {visibleProfileErrors.form}
            </div>
          )}
          {!profileBusy && profileState.message && (
            <div className="wc-auth__status" role="status">
              {profileState.message}
            </div>
          )}
        </div>

        <WcButton className="settings-profile-submit" disabled={!isConfigured || profileBusy} type="submit" variant="primary">
          {profileBusy ? '저장 중' : '프로필 저장'}
        </WcButton>
      </form>

      <ResidenceCountryForm initialCountry={residenceCountry} isConfigured={isConfigured} />

      {emailChange ? <EmailChangePanel context="settings" isConfigured={isConfigured} view={emailChange} /> : null}
      {phoneVerification ? (
        <PhoneVerificationPanel context="settings" isConfigured={isConfigured} view={phoneVerification} />
      ) : null}
      <MemberActivityConsent />
      <CustomerDemographicConsent />
      {/* 알림함 마케팅 소식의 '마케팅 수신 동의 관리' 링크가 이 폼(#marketing-consent)으로 온다. */}
      <form action={marketingAction} aria-labelledby="settings-consent-heading" className="wc-mypage__form" id="marketing-consent">
        <h2 className="wc-mypage__subtitle" id="settings-consent-heading">약관 동의</h2>
        <ul className="wc-auth__agree">
          <li><RequiredConsentRow label="이용약관 동의" /></li>
          <li><RequiredConsentRow label="개인정보 처리방침 동의" /></li>
          {marketingChannels.map((channel) => (
            <li key={channel}>
              <MarketingConsentRow channel={channel} consent={marketingConsent?.[channel] ?? null} disabled={marketingConsentUnavailable} />
            </li>
          ))}
        </ul>
        {kakaoOffered ? <input name={MARKETING_KAKAO_OFFERED_FIELD} type="hidden" value="1" /> : null}
        {marketingConsentUnavailable ? (
          <div className="wc-auth__alert" role="alert">
            마케팅 정보 수신 동의를 불러오지 못했어요. 지금은 변경할 수 없으니 새로고침한 뒤 다시 확인해주세요.
          </div>
        ) : null}
        <p className="wc-mypage__note">
          {marketingNotice.summary} {marketingNotice.sms}{kakaoOffered ? ` ${marketingNotice.kakao}` : ''} {marketingNotice.inApp}
        </p>

        <div aria-label="마케팅 동의 저장 상태" aria-live="polite" role="group">
          {marketingState.errors?.form && (
            <div className="wc-auth__alert" role="alert">
              {marketingState.errors.form}
            </div>
          )}
          {marketingState.message && (
            <div className="wc-auth__status" role="status">
              {marketingState.message}
            </div>
          )}
        </div>

        <WcButton className="settings-marketing-submit" disabled={!isConfigured || marketingPending || marketingConsentUnavailable} type="submit" variant="primary">
          {marketingPending ? '저장 중' : '변경사항 저장'}
        </WcButton>
        <p className="wc-mypage__note">
          필수 동의는 서비스 이용을 위해 유지돼요 · 마케팅 수신 동의는 언제든 변경할 수 있어요
        </p>
      </form>

      {/* 배송지 — 레퍼런스 내 정보 수정의 '내 주소 관리'는 여기서 주소록(배송지 관리)으로 들어간다(L7 · MY-11). */}
      <section aria-labelledby="settings-address-heading" className="wc-settings__links">
        <h2 className="wc-mypage__subtitle" id="settings-address-heading">배송지</h2>
        <ul>
          <SettingsLinkRow href={ADDRESS_BOOK_PATH} hint="주문서에서 불러올 배송지를 등록하고 기본 배송지를 정해요" label="배송지 관리" />
        </ul>
      </section>

      {/* 로그인 정보 — 비밀번호 변경은 계정 이메일로 보내는 재설정 링크로만 들어간다(PasswordResetRow).
          저장하면 모든 기기에서 로그아웃되므로 보내기 전에 미리 알린다. */}
      <section aria-labelledby="settings-login-heading" className="wc-settings__links">
        <h2 className="wc-mypage__subtitle" id="settings-login-heading">로그인 정보</h2>
        <ul>
          <PasswordResetRow email={email} isConfigured={isConfigured} />
        </ul>
      </section>

      {kakaoChannel ? <KakaoChannelSection isConfigured={isConfigured} view={kakaoChannel} /> : null}

      <section aria-labelledby="settings-policy-heading" className="wc-settings__links">
        <h2 className="wc-mypage__subtitle" id="settings-policy-heading">약관 및 정책</h2>
        <ul>
          <SettingsLinkRow href={legalDocumentHref('terms')} label={LEGAL_DOCUMENT_LABELS.terms} />
          <SettingsLinkRow href={legalDocumentHref('privacy')} label={LEGAL_DOCUMENT_LABELS.privacy} />
        </ul>
      </section>

      <div className="wc-settings__danger">
        <AccountDeletionPanel
          presentation={accountDeletion}
          requestKey={accountDeletionRequestKey}
        />
      </div>
    </MypageShell>
  );
}
