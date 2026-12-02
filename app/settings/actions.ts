'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { isOnboarded, onboardingPath } from '@/lib/auth/onboarding';
import { getCurrentAuthState } from '@/lib/auth/server';
import type { CurrentAuthState } from '@/lib/auth/server';
import {
  formatMemberWithdrawalDate,
  isMemberWithdrawalReason,
  type MemberWithdrawalPresentation,
} from '@/lib/account-deletion';
import { getMemberWithdrawalPresentation } from '@/lib/account-deletion.server';
import { sendMemberWithdrawalRequestedEmail } from '@/lib/email/transactional.server';
import {
  buildProfileAvatarPath,
  matchesProfileImageMagicBytes,
  normalizeProfileImageMetadata,
  normalizeProfileNickname,
  parseProfileAvatarPath,
} from '@/lib/profile';
import {
  cleanupProfileAvatar,
  prepareProfileAvatarClaim,
  rejectProfileAvatarClaim,
  updateProfileIdentity,
} from '@/lib/profile.server';
import { kakaoChannelRewardNotice, type KakaoRewardOutcome } from '@/lib/kakao/account-link';
import { kakaoChannelConfig } from '@/lib/kakao/channel-config.server';
import { syncKakaoChannelFriendReward } from '@/lib/kakao/channel-reward.server';
import {
  MARKETING_KAKAO_OFFERED_FIELD,
  marketingChannelChoices,
  marketingConsentResultMessage,
  readMarketingChannelChoices,
} from '@/lib/marketing-consent';
import { saveMyMarketingConsents } from '@/lib/marketing-consent.server';
import { createClient } from '@/lib/supabase/server';
import { findCountryName } from '@/lib/country-names';
import { ADULT_VERIFICATION_PATH } from '@/lib/identity/adult-verification-routes';
import { OVERSEAS_REVIEW_PATH } from '@/lib/identity/overseas-adult';

export interface SettingsActionState {
  errors?: {
    nickname?: string;
    avatar?: string;
    residenceCountry?: string;
    form?: string;
  };
  message?: string;
}

export interface MemberWithdrawalActionState {
  error?: string;
  message?: string;
  /** 현재 세션이 오래돼 다시 로그인해야 신청할 수 있다. */
  reauth?: boolean;
  /** 신청·철회 뒤 다시 읽은 탈퇴 상태(화면이 바로 바꿔 그린다). */
  presentation?: MemberWithdrawalPresentation;
}

export interface PrepareProfileAvatarUploadInput {
  nickname: unknown;
  mimeType: unknown;
  size: unknown;
}

export type PrepareProfileAvatarUploadResult =
  | { ok: true; path: string }
  | { ok: false; errors: NonNullable<SettingsActionState['errors']> };

const SETTINGS_PATH = '/settings';
const USER_UPLOADS_BUCKET = 'user-uploads';
const SETTINGS_CONFIG_ERROR = 'Supabase 환경변수를 설정한 뒤 설정을 변경할 수 있습니다.';
const AVATAR_PATH_ERROR = '아바타 경로를 확인할 수 없습니다. 다시 업로드해주세요.';
const AVATAR_VALIDATION_ERROR = '아바타 파일을 확인하지 못했습니다. 다시 업로드해주세요.';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type RequireSettingsAuthResult =
  | {
      ok: true;
      auth: CurrentAuthState;
      user: NonNullable<CurrentAuthState['user']>;
    }
  | { ok: false; state: SettingsActionState };

type RequireAccountDeletionAuthResult =
  | { ok: true; user: NonNullable<CurrentAuthState['user']>; email: string | null }
  | { ok: false; error: string };

async function requireAccountDeletionAuth(): Promise<RequireAccountDeletionAuthResult> {
  const auth = await getCurrentAuthState();
  if (!auth.isConfigured) return { ok: false, error: SETTINGS_CONFIG_ERROR };
  if (!auth.user) {
    redirect(`/login?next=${encodeURIComponent('/settings/delete-account')}`);
  }
  return { ok: true, user: auth.user, email: auth.profile?.email ?? auth.user.email ?? null };
}

async function requireSettingsAuth(): Promise<RequireSettingsAuthResult> {
  const auth = await getCurrentAuthState();
  if (!auth.isConfigured) {
    return { ok: false, state: { errors: { form: SETTINGS_CONFIG_ERROR } } };
  }
  if (!auth.user) {
    redirect(`/login?next=${encodeURIComponent(SETTINGS_PATH)}`);
  }
  if (!isOnboarded(auth.profile, auth.user.email)) {
    redirect(onboardingPath(SETTINGS_PATH));
  }

  return { ok: true, auth, user: auth.user };
}

const WITHDRAWAL_PATHS = ['/settings', '/settings/delete-account', '/my'] as const;

function revalidateWithdrawalViews() {
  for (const path of WITHDRAWAL_PATHS) revalidatePath(path);
}

function memberWithdrawalError(message: string): MemberWithdrawalActionState {
  if (message.includes('member_withdrawal_reauthentication_required')) {
    return { error: '안전을 위해 다시 로그인한 뒤 탈퇴를 신청해 주세요.', reauth: true };
  }
  if (message.includes('member_withdrawal_request_blocked')) {
    return { error: '먼저 정리해야 할 항목이 있어요. 아래 안내를 확인해 주세요.' };
  }
  if (message.includes('member_withdrawal_request_key_conflict')) {
    return { error: '화면을 새로고침한 뒤 다시 시도해 주세요.' };
  }
  if (message.includes('member_withdrawal_already_processed')) {
    return { error: '이미 탈퇴가 처리된 계정이에요. 화면을 새로고침해 주세요.' };
  }
  if (message.includes('member_withdrawal_not_scheduled')) {
    return { error: '철회할 탈퇴 신청이 없어요. 화면을 새로고침해 주세요.' };
  }
  return { error: '처리하지 못했어요. 잠시 뒤 다시 시도해 주세요.' };
}

/**
 * 고객이 직접 하는 회원 탈퇴 신청(30일 유예, ADR-0054). DB `request_my_member_withdrawal`이 최근 로그인 세션·운영 권한·정기배송을
 * 확인하고 예정을 기록하며 광고 수신 동의를 철회한다. 접수 안내 메일은 신청 직후 보내고, 보내지 못해도 신청은 그대로다.
 */
export async function requestMemberWithdrawalAction(
  _state: MemberWithdrawalActionState,
  formData: FormData,
): Promise<MemberWithdrawalActionState> {
  const requestKey = formData.get('requestKey');
  const reasonValue = formData.get('reason');
  if (formData.get('confirmed') !== 'yes') {
    return { error: '안내 내용을 확인했다고 체크해 주세요.' };
  }
  if (typeof requestKey !== 'string' || !UUID_PATTERN.test(requestKey)) {
    return { error: '화면을 새로고침한 뒤 다시 시도해 주세요.' };
  }
  const reason = reasonValue === null || reasonValue === '' ? null : reasonValue;
  if (reason !== null && !isMemberWithdrawalReason(reason)) {
    return { error: '탈퇴 사유를 다시 골라 주세요.' };
  }

  const required = await requireAccountDeletionAuth();
  if (!required.ok) return { error: required.error };

  const supabase = await createClient();
  const { data, error } = await supabase.rpc('request_my_member_withdrawal', {
    p_request_key: requestKey,
    p_reason: reason,
  });
  if (error) return memberWithdrawalError(error.message);

  const scheduledFor = data && typeof data === 'object' && typeof (data as { scheduledFor?: unknown }).scheduledFor === 'string'
    ? (data as { scheduledFor: string }).scheduledFor
    : null;
  const replayed = Boolean(data && typeof data === 'object' && (data as { replayed?: unknown }).replayed === true);
  if (!scheduledFor || !Number.isFinite(Date.parse(scheduledFor))) {
    return { error: '탈퇴 신청 상태를 확인하지 못했어요. 화면을 새로고침해 주세요.' };
  }
  const scheduledDate = formatMemberWithdrawalDate(scheduledFor);
  if (!replayed) {
    await sendMemberWithdrawalRequestedEmail({
      requestKey,
      recipient: required.email,
      scheduledDate,
    });
  }
  revalidateWithdrawalViews();
  return {
    message: `탈퇴 신청을 접수했어요. ${scheduledDate}에 탈퇴가 처리돼요.`,
    presentation: await getMemberWithdrawalPresentation(),
  };
}

/** 예정된 탈퇴를 철회한다(처리일 전까지). 광고 수신 동의는 되살리지 않는다 — 원하면 설정에서 다시 동의한다. */
export async function cancelMemberWithdrawalAction(
  _state: MemberWithdrawalActionState,
  _formData: FormData,
): Promise<MemberWithdrawalActionState> {
  void _formData;
  const required = await requireAccountDeletionAuth();
  if (!required.ok) return { error: required.error };
  const supabase = await createClient();
  const { error } = await supabase.rpc('cancel_my_member_withdrawal');
  if (error) return memberWithdrawalError(error.message);
  revalidateWithdrawalViews();
  return {
    message: '탈퇴 신청을 철회했어요. 광고성 정보를 받으려면 설정의 마케팅 정보 수신 동의에서 다시 동의해 주세요.',
    presentation: await getMemberWithdrawalPresentation(),
  };
}

async function safeCleanupProfileAvatar(input: {
  userId: string;
  path: string;
  stage: 'candidate' | 'previous';
}) {
  try {
    await cleanupProfileAvatar(input);
  } catch {
    // The helper is best-effort; an unexpected rejection must not replace the intended result.
  }
}

async function rejectAndCleanupProfileAvatarCandidate(input: {
  userId: string;
  path: string;
}) {
  let cleanupSafe = false;
  try {
    const rejected = await rejectProfileAvatarClaim(input);
    cleanupSafe = rejected.cleanupSafe;
  } catch {
    // Unknown claim state must never authorize deletion.
  }

  if (cleanupSafe) {
    await safeCleanupProfileAvatar({ ...input, stage: 'candidate' });
  }
}

export async function prepareProfileAvatarUploadAction(
  input: PrepareProfileAvatarUploadInput,
): Promise<PrepareProfileAvatarUploadResult> {
  const nickname = normalizeProfileNickname(input.nickname);
  const metadata = normalizeProfileImageMetadata({
    mimeType: input.mimeType,
    size: input.size,
  });
  if (!nickname.ok || !metadata.ok) {
    const errors: NonNullable<SettingsActionState['errors']> = {};
    if (!nickname.ok) errors.nickname = nickname.error;
    if (!metadata.ok) errors.avatar = metadata.error;
    return { ok: false, errors };
  }

  const required = await requireSettingsAuth();
  if (!required.ok) {
    return {
      ok: false,
      errors: required.state.errors ?? {
        form: '아바타 업로드를 준비하지 못했습니다. 다시 시도해주세요.',
      },
    };
  }

  try {
    const path = buildProfileAvatarPath({
      userId: required.user.id,
      mimeType: metadata.value.mimeType,
      nonce: crypto.randomUUID(),
    });
    const claim = await prepareProfileAvatarClaim({
      userId: required.user.id,
      path,
    });
    if (!claim.ok) {
      return {
        ok: false,
        errors: { avatar: '아바타 업로드를 준비하지 못했습니다. 다시 시도해주세요.' },
      };
    }
    return { ok: true, path };
  } catch {
    return {
      ok: false,
      errors: { avatar: '아바타 업로드를 준비하지 못했습니다. 다시 시도해주세요.' },
    };
  }
}

function readProfileUpdateForm(formData: FormData): {
  nickname: ReturnType<typeof normalizeProfileNickname>;
  avatarPath: string | null;
  avatarPathError: boolean;
} {
  const nickname = normalizeProfileNickname(formData.get('nickname'));
  const avatarPathEntry = formData.get('avatarPath');
  const legacyAvatarEntry = formData.get('avatar');
  const legacyFileSubmitted =
    typeof File !== 'undefined'
    && legacyAvatarEntry instanceof File
    && legacyAvatarEntry.size > 0;

  if (avatarPathEntry === null || avatarPathEntry === '') {
    return { nickname, avatarPath: null, avatarPathError: legacyFileSubmitted };
  }
  if (typeof avatarPathEntry !== 'string') {
    return { nickname, avatarPath: null, avatarPathError: true };
  }

  return { nickname, avatarPath: avatarPathEntry, avatarPathError: legacyFileSubmitted };
}

async function validateStoredProfileAvatar(input: {
  path: string;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
}): Promise<boolean> {
  try {
    const supabase = await createClient();
    const storage = supabase.storage.from(USER_UPLOADS_BUCKET);
    const { data: info, error: infoError } = await storage.info(input.path);
    if (infoError || !info) return false;

    const metadata = normalizeProfileImageMetadata({
      mimeType: info.contentType,
      size: info.size,
    });
    if (!metadata.ok || metadata.value.mimeType !== input.mimeType) return false;

    const { data: blob, error: downloadError } = await storage.download(input.path);
    if (downloadError || !blob || typeof blob.arrayBuffer !== 'function') return false;

    const bytes = new Uint8Array(await blob.arrayBuffer());
    return matchesProfileImageMagicBytes(bytes, input.mimeType);
  } catch {
    return false;
  }
}

export async function updateProfileAction(
  _state: SettingsActionState,
  formData: FormData,
): Promise<SettingsActionState> {
  const input = readProfileUpdateForm(formData);
  const errors: NonNullable<SettingsActionState['errors']> = {};
  if (!input.nickname.ok) errors.nickname = input.nickname.error;
  if (input.avatarPathError) errors.avatar = AVATAR_PATH_ERROR;
  if (Object.keys(errors).length > 0) return { errors };

  const required = await requireSettingsAuth();
  if (!required.ok) return required.state;

  const { auth, user } = required;
  const parsedAvatar = input.avatarPath
    ? parseProfileAvatarPath(input.avatarPath, user.id)
    : null;
  if (input.avatarPath && !parsedAvatar) {
    return { errors: { avatar: AVATAR_PATH_ERROR } };
  }
  if (parsedAvatar && parsedAvatar.path === auth.profile?.avatar_path) {
    return { errors: { avatar: '현재 아바타와 다른 이미지를 선택해주세요.' } };
  }

  if (parsedAvatar) {
    const valid = await validateStoredProfileAvatar(parsedAvatar);
    if (!valid) {
      await rejectAndCleanupProfileAvatarCandidate({
        userId: user.id,
        path: parsedAvatar.path,
      });
      return { errors: { avatar: AVATAR_VALIDATION_ERROR } };
    }
  }

  let updateResult: Awaited<ReturnType<typeof updateProfileIdentity>>;
  try {
    updateResult = await updateProfileIdentity({
      userId: user.id,
      nickname: input.nickname.ok ? input.nickname.value : '',
      avatarPath: parsedAvatar?.path ?? null,
      replaceAvatar: parsedAvatar !== null,
    });
  } catch {
    updateResult = { ok: false, cleanupSafe: false };
  }

  if (!updateResult.ok) {
    if (parsedAvatar && updateResult.cleanupSafe) {
      await safeCleanupProfileAvatar({
        userId: user.id,
        path: parsedAvatar.path,
        stage: 'candidate',
      });
    }
    if (updateResult.errorCode === '23505') {
      return { errors: { nickname: '이미 사용 중인 닉네임입니다.' } };
    }
    return { errors: { form: '프로필을 저장하지 못했습니다. 다시 시도해주세요.' } };
  }

  if (
    parsedAvatar
    && updateResult.previousAvatarPath
    && updateResult.previousAvatarPath !== parsedAvatar.path
  ) {
    await safeCleanupProfileAvatar({
      userId: user.id,
      path: updateResult.previousAvatarPath,
      stage: 'previous',
    });
  }

  revalidatePath(SETTINGS_PATH);
  revalidatePath('/');
  revalidatePath('/community');
  revalidatePath('/search');
  return { message: '프로필을 저장했어요.' };
}

/* 거주 국가·지역 변경(2026-12-02 사용자 결정). 해외 신분증 성인 인증의 국내 회원 판정이 이 값을 읽는다 — 가입 때
   대한민국을 잘못 고른 해외 거주 회원이 직접 고친다. 본인 행 RLS와 열 권한으로 쓰고, 바뀐 기록은 DB 트리거가
   감사 기록(member.residence_country_changed)에 남긴다. 값을 비우는 쓰기는 DB가 막는다. */
export async function updateResidenceCountryAction(
  _state: SettingsActionState,
  formData: FormData,
): Promise<SettingsActionState> {
  const entry = formData.get('residenceCountry');
  const country = typeof entry === 'string' ? findCountryName(entry.trim()) : undefined;
  if (!country) return { errors: { residenceCountry: '목록에서 거주 국가·지역을 선택해주세요.' } };

  const required = await requireSettingsAuth();
  if (!required.ok) return required.state;

  const supabase = await createClient();
  const { error } = await supabase
    .from('profiles')
    .update({ residence_country_code: country.code })
    .eq('id', required.user.id)
    .select('id')
    .single();
  if (error) return { errors: { form: '거주 국가를 저장하지 못했습니다. 다시 시도해주세요.' } };

  revalidatePath(SETTINGS_PATH);
  revalidatePath(ADULT_VERIFICATION_PATH);
  revalidatePath(OVERSEAS_REVIEW_PATH);
  return { message: '거주 국가를 저장했어요.' };
}

/* 수단별(이메일·SMS) 마케팅 정보 수신 동의(10/14 회의 S4). 원장 기록·동의/철회 시각·파생값
   consents.marketing 갱신은 RPC가 한 트랜잭션으로 한다 — terms·privacy는 건드리지 않는다.
   카카오톡 줄(1014-010)은 화면이 그렸을 때만 읽고, 카카오톡 채널 스위치가 꺼져 있으면 철회만 받는다. */
export async function updateMarketingConsentAction(
  _state: SettingsActionState,
  formData: FormData,
): Promise<SettingsActionState> {
  const choices = readMarketingChannelChoices(formData, { kakaoChannelOn: kakaoChannelConfig() !== null });

  const required = await requireSettingsAuth();
  if (!required.ok) return required.state;

  const supabase = await createClient();
  const result = await saveMyMarketingConsents(supabase, choices, 'settings');
  if (!result.ok) {
    return { errors: { form: result.reason === 'account_suspended'
      ? '정지된 계정은 마케팅 정보 수신에 새로 동의할 수 없어요. 수신 거부는 언제든 할 수 있어요.'
      : '설정을 저장하지 못했습니다. 다시 시도해주세요.' } };
  }

  revalidatePath(SETTINGS_PATH);
  /* 카카오톡 줄을 그린 저장은 고른 값과 저장된 값이 다를 수 있다(스위치 OFF면 새 카카오톡 동의를 버린다). 처리 결과
     고지는 저장 뒤 DB 상태로 만든다(리뷰 F8). 응답 모양이 다르면 고른 값으로 알린다. */
  const kakaoOffered = formData.get(MARKETING_KAKAO_OFFERED_FIELD) === '1';
  const saved = kakaoOffered && result.state ? marketingChannelChoices(result.state, { withKakao: true }) : choices;
  return { message: marketingConsentResultMessage(saved, new Date()) };
}

/*
 * 설정의 [친구 추가 쿠폰 받기](1014-014, 리뷰 F10). 카카오 계정을 연결한 회원이면 가입 수단과 무관하게, 카카오 채널 관계
 * 조회 API로 친구 추가를 다시 확인한 뒤 회원·채널당 한 번 쿠폰을 발급한다(DB 멱등, 지정 고객 발급 쿠폰만).
 * 카카오톡 채널 스위치가 꺼져 있으면 아무것도 하지 않는다.
 */
export async function checkKakaoChannelRewardAction(): Promise<SettingsActionState> {
  if (!kakaoChannelConfig()) return kakaoChannelRewardState('disabled');

  const required = await requireSettingsAuth();
  if (!required.ok) return required.state;

  return kakaoChannelRewardState(await syncKakaoChannelFriendReward({ userId: required.user.id, via: 'settings' }));
}

function kakaoChannelRewardState(outcome: KakaoRewardOutcome): SettingsActionState {
  const notice = kakaoChannelRewardNotice(outcome);
  return 'error' in notice ? { errors: { form: notice.error } } : { message: notice.message };
}
