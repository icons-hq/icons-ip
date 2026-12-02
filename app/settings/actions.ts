'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { isOnboarded, onboardingPath } from '@/lib/auth/onboarding';
import { getCurrentAuthState } from '@/lib/auth/server';
import type { CurrentAuthState } from '@/lib/auth/server';
import {
  ACCOUNT_DELETION_CONFIRMATION,
  normalizeAccountDeletionStatus,
  type AccountDeletionStatus,
} from '@/lib/account-deletion';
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
import { cleanupFencedGoodsAccount } from '@/lib/account-goods-cleanup.server';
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

export interface AccountDeletionActionState {
  error?: string;
  message?: string;
  status?: AccountDeletionStatus;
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
  | { ok: true; user: NonNullable<CurrentAuthState['user']> }
  | { ok: false; error: string };

async function requireAccountDeletionAuth(): Promise<RequireAccountDeletionAuthResult> {
  const auth = await getCurrentAuthState();
  if (!auth.isConfigured) return { ok: false, error: SETTINGS_CONFIG_ERROR };
  if (!auth.user) {
    redirect(`/login?next=${encodeURIComponent('/settings/delete-account')}`);
  }
  return { ok: true, user: auth.user };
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

export async function requestAccountDeletionAction(
  _state: AccountDeletionActionState,
  formData: FormData,
): Promise<AccountDeletionActionState> {
  const confirmation = formData.get('confirmation');
  const idempotencyKey = formData.get('idempotencyKey');

  if (confirmation !== ACCOUNT_DELETION_CONFIRMATION) {
    return { error: '확인 문구를 정확히 입력해주세요.' };
  }
  if (typeof idempotencyKey !== 'string' || !UUID_PATTERN.test(idempotencyKey)) {
    return { error: '탈퇴 신청 화면을 새로고침한 뒤 다시 시도해주세요.' };
  }

  const required = await requireAccountDeletionAuth();
  if (!required.ok) {
    return { error: required.error };
  }

  const supabase = await createClient();
  const { data, error } = await supabase.rpc('request_my_account_deletion', {
    p_confirmation: confirmation,
    p_idempotency_key: idempotencyKey,
  });

  if (error) {
    if (error.message.includes('account_deletion_not_available')) {
      return { error: '탈퇴 신청 기능을 준비 중입니다.' };
    }
    if (error.message.includes('account_deletion_reauthentication_required')) {
      return { error: '보안을 위해 다시 로그인한 뒤 탈퇴를 신청해주세요.' };
    }
    if (error.message.includes('account_deletion_idempotency_conflict')) {
      return { error: '이미 접수된 탈퇴 신청 상태를 확인해주세요.' };
    }
    return { error: '탈퇴 신청을 접수하지 못했습니다. 다시 시도해주세요.' };
  }

  const status = normalizeAccountDeletionStatus(data);
  if (status.status === 'not_requested') {
    return { error: '탈퇴 신청 상태를 확인하지 못했습니다. 다시 시도해주세요.' };
  }

  const cleaned = await cleanupFencedGoodsAccount(required.user.id);
  revalidatePath(SETTINGS_PATH);
  return {
    message: cleaned ? '탈퇴 신청을 접수했어요. 계정은 아직 삭제되지 않았습니다.' : '탈퇴 신청을 접수했어요. 계정은 아직 삭제되지 않았으며, 일부 임시 정보의 정리를 확인하고 있습니다.',
    status,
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
