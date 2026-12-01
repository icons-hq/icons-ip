import 'server-only';

import { isAuthRetryableFetchError } from '@supabase/supabase-js';
import { cookies } from 'next/headers';
import { phoneVerificationConfig, readMyVerifiedPhone } from '@/lib/sms/phone-verification.server';
import { createClient } from '@/lib/supabase/server';
import { getSupabaseConfig } from '@/lib/supabase/config';
import {
  AUTH_RECOVERY_PROOF_COOKIE_NAME,
  type OnboardingConsents,
  type ProfileForOnboarding,
} from './onboarding';
import { passwordUpdateAccess, type PasswordUpdateAccess } from './recovery.server';

type SupabaseServerClient = Awaited<ReturnType<typeof createClient>>;

interface ProfileRow {
  email: string | null;
  nickname: string | null;
  birth_date: string | null;
  residence_country_code: string | null;
  avatar_path: string | null;
  consents: OnboardingConsents | null;
  onboarded_at: string | null;
  role: 'user' | 'staff' | 'admin' | null;
  suspended_at: string | null;
}

export interface CurrentAuthState {
  isConfigured: boolean;
  /** 인증 서버에 닿지 않아 신원을 확인할 수 없다. 같은 세션으로 다시 시도할 수 있다. */
  authUnavailable?: true;
  user: {
    id: string;
    email: string | null;
  } | null;
  profile: ProfileForOnboarding | null;
  isStaff: boolean;
}

export async function getProfileForUser(supabase: SupabaseServerClient, userId: string): Promise<ProfileForOnboarding | null> {
  const { data, error } = await supabase
    .from('profiles')
    .select('email,nickname,birth_date,residence_country_code,avatar_path,consents,onboarded_at,role,suspended_at')
    .eq('id', userId)
    .maybeSingle<ProfileRow>();

  if (error || !data) return null;
  /* 휴대폰 번호 인증 스위치가 켜졌을 때만: 번호를 다른 계정에 옮겨 간 회원은 다시 인증할 때까지 온보딩 미완료로 본다
     (2026-11-11 사용자 결정 '옮기고 재인증 요구'). 보호 액션의 서버 판정이 모두 이 프로필로 isOnboarded를 부른다.
     스위치가 꺼져 있으면 읽지 않는다 — 판정과 DB 호출이 예전과 같다. */
  if (phoneVerificationConfig()) {
    const phone = await readMyVerifiedPhone(supabase);
    if (phone?.reverificationRequired) return { ...data, phone_reverification_required: true };
  }
  return data;
}

export async function getCurrentAuthState(): Promise<CurrentAuthState> {
  const { isConfigured } = getSupabaseConfig();
  if (!isConfigured) return { isConfigured: false, user: null, profile: null, isStaff: false };

  // 첫 연결이 멈춰도 전송 계층의 10초 타임아웃까지 기다리지 않고 같은 세션을 다시 확인한다.
  const supabase = await createClient({ firstUserLookupTimeoutMs: 800 });
  let verified = await supabase.auth.getUser();
  if (isAuthRetryableFetchError(verified.error)) verified = await supabase.auth.getUser();
  const { data, error } = verified;
  const user = data.user;

  if (error || !user) {
    const guest = { isConfigured: true, user: null, profile: null, isStaff: false };
    if (error && (!error.status || error.status === 429 || error.status >= 500)) return { ...guest, authUnavailable: true };
    return guest;
  }

  const profile = await getProfileForUser(supabase, user.id);

  return {
    isConfigured: true,
    user: {
      id: user.id,
      email: user.email ?? null,
    },
    profile,
    isStaff: !profile?.suspended_at && (profile?.role === 'staff' || profile?.role === 'admin'),
  };
}

export interface PasswordUpdateState {
  user: { id: string; email: string | null } | null;
  access: PasswordUpdateAccess;
  /** 계정 기록(identities)의 가입 수단(apple·google·kakao·email …) — SNS 계정 안내가 실제 가입 수단을 짚는다. */
  providers?: string[];
}

/** /update-password 화면 판정 — 로그인 사용자와 그 세션이 새 비밀번호를 받을 수 있는지. 서버 action은 같은 판정을 자기 클라이언트로 한다. */
export async function getPasswordUpdateState(): Promise<PasswordUpdateState> {
  const { isConfigured } = getSupabaseConfig();
  if (!isConfigured) return { user: null, access: 'recovery_required' };

  const [supabase, cookieStore] = await Promise.all([createClient(), cookies()]);
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) return { user: null, access: 'recovery_required' };

  return {
    user: { id: data.user.id, email: data.user.email ?? null },
    providers: (data.user.identities ?? []).flatMap((identity) => identity.provider ? [identity.provider] : []),
    access: await passwordUpdateAccess(
      supabase,
      data.user,
      cookieStore.get(AUTH_RECOVERY_PROOF_COOKIE_NAME)?.value,
    ),
  };
}
