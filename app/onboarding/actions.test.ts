import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readOnboardingGenderDraft, rememberOnboardingGender } from '@/lib/auth/onboarding-gender.server';
import { completeOnboardingAction, finishOnboardingAction } from './actions';

const mocks = vi.hoisted(() => ({
  genderCookies: new Map<string, string>(),
  authGetUser: vi.fn(),
  createClient: vi.fn(),
  from: vi.fn(),
  getSupabaseConfig: vi.fn(),
  identity: vi.fn(),
  profileNickname: null as string | null,
  profileReadError: null as { message: string } | null,
  finishProfile: null as Record<string, unknown> | null,
  profilePayloads: [] as Record<string, unknown>[],
  profileResults: [] as { data: { id: string } | null; error: { message: string } | null }[],
  revalidatePath: vi.fn(),
  rpc: vi.fn(),
  serviceRpc: vi.fn(),
  serviceConfigured: true,
  after: vi.fn(),
  syncKakao: vi.fn(),
}));

vi.mock('@/lib/profile.server', () => ({ updateProfileIdentity: mocks.identity }));
vi.mock('@/lib/supabase/config', () => ({ getSupabaseConfig: mocks.getSupabaseConfig }));
vi.mock('@/lib/supabase/server', () => ({ createClient: mocks.createClient }));
vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({ rpc: mocks.serviceRpc }),
  getServiceRoleConfig: () => ({ isConfigured: mocks.serviceConfigured }),
}));
vi.mock('next/headers', () => ({
  cookies: async () => ({
    has: (name: string) => mocks.genderCookies.has(name),
    get: (name: string) => ({ value: mocks.genderCookies.get(name) }),
    set: (name: string, value: string) => value ? mocks.genderCookies.set(name, value) : mocks.genderCookies.delete(name),
  }),
}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('next/server', () => ({ after: mocks.after }));
vi.mock('@/lib/kakao/channel-reward.server', () => ({ syncKakaoChannelFriendReward: mocks.syncKakao }));
vi.mock('next/navigation', () => ({
  redirect: (path: string) => {
    throw new Error(`NEXT_REDIRECT:${path}`);
  },
}));

const USER_ID = '00000000-0000-4000-8000-000000001201';
const IP_ONE = '00000000-0000-4000-8000-000000000101';
const IP_TWO = '00000000-0000-4000-8000-000000000102';
const familyEmoji = '👨‍👩‍👧‍👦';

/* 온보딩은 닉네임을 묻지 않는다(1014-004) — 폼에는 생년월일·약관·선택 항목만 있다. */
function onboardingForm() {
  const formData = new FormData();
  formData.set('birthDate', '2000-01-01');
  formData.set('residenceCountry', 'CA');
  formData.set('terms', 'on');
  formData.set('privacy', 'on');
  formData.set('marketingEmail', 'on');
  formData.set('next', '/community');
  return formData;
}

function profileQuery() {
  return {
    select: (columns: string) => ({
      eq: () => ({
        maybeSingle: async () => {
          if (columns === 'birth_date,consents,onboarded_at') return { data: mocks.finishProfile, error: null };
          expect(columns).toBe('nickname');
          return mocks.profileReadError
            ? { data: null, error: mocks.profileReadError }
            : { data: { nickname: mocks.profileNickname }, error: null };
        },
      }),
    }),
    update: (payload: Record<string, unknown>) => {
      mocks.profilePayloads.push(payload);
      return {
        eq: () => ({
          select: () => ({
            single: async () => mocks.profileResults.shift() ?? {
              data: { id: USER_ID },
              error: null,
            },
          }),
        }),
      };
    },
  };
}

beforeEach(() => {
  mocks.genderCookies.clear();
  mocks.authGetUser.mockReset();
  mocks.createClient.mockReset();
  mocks.from.mockReset();
  mocks.getSupabaseConfig.mockReset();
  mocks.identity.mockReset();
  mocks.profileNickname = null;
  mocks.profileReadError = null;
  mocks.finishProfile = null;
  mocks.profilePayloads = [];
  mocks.profileResults = [];
  mocks.revalidatePath.mockReset();
  mocks.rpc.mockReset();
  mocks.serviceRpc.mockReset();
  mocks.serviceRpc.mockResolvedValue({ data: null, error: null });
  mocks.serviceConfigured = true;

  mocks.getSupabaseConfig.mockReturnValue({ isConfigured: true });
  mocks.authGetUser.mockResolvedValue({
    data: { user: { id: USER_ID, email: 'fan@icons.gg' } },
    error: null,
  });
  mocks.identity.mockResolvedValue({ ok: true, previousAvatarPath: null });
  mocks.rpc.mockResolvedValue({ data: null, error: null });
  mocks.from.mockImplementation((table: string) => {
    if (table === 'profiles') return profileQuery();
    throw new Error(`Unexpected table ${table}`);
  });
  mocks.createClient.mockResolvedValue({
    auth: { getUser: mocks.authGetUser },
    from: mocks.from,
    rpc: mocks.rpc,
  });
});

afterEach(() => vi.unstubAllEnvs());

describe('회원가입 완료 알림톡', () => {
  beforeEach(() => {
    mocks.after.mockReset();
    vi.stubEnv('VERCEL_ENV', 'preview');
    vi.stubEnv('ICONS_KAKAO_ALIMTALK_ENABLED', 'true');
    vi.stubEnv('NHN_ALIMTALK_APP_KEY', 'SampleApp01');
    vi.stubEnv('NHN_ALIMTALK_SECRET_KEY', 'SampleSecret01');
    vi.stubEnv('NHN_ALIMTALK_SENDER_KEY', 'a'.repeat(40));
    vi.stubEnv('NHN_ALIMTALK_TEMPLATE_SIGNUP_COMPLETE', 'XSQ_SIGNUP_COMPLETE');
  });
  afterEach(() => vi.unstubAllGlobals());

  it('신규 가입 권한을 받은 요청만 응답 뒤에 인증 번호 1개로 고정 본문을 보낸다', async () => {
    const claim = { ok: true, deliveryId: '148a63ba-2768-4016-8333-10cfbc28cd92', claimToken: '65f1eb22-594c-44a8-a2ba-7d16c0aa4be4', recipientNo: '01000000001' };
    mocks.serviceRpc.mockResolvedValueOnce({ data: claim, error: null }).mockResolvedValueOnce({ data: true, error: null });
    const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>().mockResolvedValue(Response.json({
      header: { isSuccessful: true, resultCode: 0 }, message: { requestId: 'test-only', sendResults: [{ resultCode: 0 }] },
    }));
    vi.stubGlobal('fetch', fetch);
    await expect(completeOnboardingAction({}, onboardingForm())).rejects.toThrow('NEXT_REDIRECT');
    expect(mocks.serviceRpc).toHaveBeenCalledWith('service_complete_member_onboarding_with_signup_notice', { p_user_id: USER_ID, p_require_phone: false });
    expect(fetch).not.toHaveBeenCalled();
    await mocks.after.mock.calls[0][0]();
    expect(fetch).toHaveBeenCalledOnce();
    expect(JSON.parse(String(fetch.mock.calls[0][1].body))).toMatchObject({
      templateCode: 'XSQ_SIGNUP_COMPLETE', recipientList: [{ recipientNo: claim.recipientNo, templateParameter: {}, resendParameter: { isResend: false } }],
    });
    expect(mocks.serviceRpc).toHaveBeenLastCalledWith('service_complete_kakao_alimtalk_delivery', expect.objectContaining({ p_status: 'sent', p_claim_token: claim.claimToken }));
  });

  it('이미 완료한 가입이면 발송을 예약하지 않는다', async () => {
    mocks.serviceRpc.mockResolvedValueOnce({ data: { ok: false, reason: 'already_onboarded' }, error: null });
    await expect(completeOnboardingAction({}, onboardingForm())).rejects.toThrow('NEXT_REDIRECT');
    expect(mocks.after).not.toHaveBeenCalled();
  });

  it.each(['PGRST202', '42501'])('알림톡용 RPC 오류 %s에도 기존 가입 완료 경로를 사용한다', async code => {
    mocks.serviceRpc.mockResolvedValueOnce({ data: null, error: { code } });
    await expect(completeOnboardingAction({}, onboardingForm())).rejects.toThrow('NEXT_REDIRECT');
    expect(mocks.serviceRpc).toHaveBeenLastCalledWith('service_complete_member_onboarding_v2', expect.objectContaining({ p_user_id: USER_ID }));
    expect(mocks.after).not.toHaveBeenCalled();
  });
});

it.each(['ZZ', '캐나다', '+1', ''])('선택 목록 밖의 거주 국가 %s는 저장하지 않는다', async value => {
  const form = onboardingForm();
  form.set('residenceCountry', value);
  await expect(completeOnboardingAction({}, form)).resolves.toEqual({ errors: { residenceCountry: '목록에서 거주 국가·지역을 선택해주세요.' } });
  expect(mocks.createClient).not.toHaveBeenCalled();
});

it('운영 가입에서도 공지일 설정 없이 거주 국가를 즉시 저장한다', async () => {
  vi.stubEnv('VERCEL_ENV', 'production');
  await expect(completeOnboardingAction({}, onboardingForm())).rejects.toThrow('NEXT_REDIRECT');
  expect(mocks.profilePayloads[0]).toHaveProperty('residence_country_code', 'CA');
  expect(mocks.serviceRpc).toHaveBeenCalledWith('service_complete_member_onboarding_v2', expect.any(Object));
});

describe('completeOnboardingAction profile identity', () => {
  it('normalizes grouped year, month, and day fields to the stored ISO date', async () => {
    const formData = onboardingForm();
    formData.delete('birthDate');
    formData.set('birthYear', '2000');
    formData.set('birthMonth', '1');
    formData.set('birthDay', '31');

    await expect(completeOnboardingAction({}, formData)).rejects.toThrow(
      'NEXT_REDIRECT:/onboarding/address?next=%2Fcommunity',
    );

    expect(mocks.profilePayloads[0]).toMatchObject({ birth_date: '2000-01-31' });
  });

  it('rejects a date that is not a real calendar date before any writes', async () => {
    const formData = onboardingForm();
    formData.set('birthDate', '2000-02-31');

    await expect(completeOnboardingAction({}, formData)).resolves.toEqual({
      errors: { birthDate: '실제로 존재하는 생년월일을 입력해주세요.' },
    });

    expect(mocks.getSupabaseConfig).not.toHaveBeenCalled();
    expect(mocks.createClient).not.toHaveBeenCalled();
    expect(mocks.identity).not.toHaveBeenCalled();
  });

  it('identifies incomplete grouped birth-date fields before any writes', async () => {
    const formData = onboardingForm();
    formData.delete('birthDate');
    formData.set('birthYear', '2000');
    formData.set('birthMonth', '1');

    await expect(completeOnboardingAction({}, formData)).resolves.toEqual({
      errors: { birthDate: '생년월일에 연도, 월, 일을 모두 입력해주세요.' },
    });

    expect(mocks.getSupabaseConfig).not.toHaveBeenCalled();
    expect(mocks.createClient).not.toHaveBeenCalled();
  });

  it('identifies a grouped future birth date before any writes', async () => {
    const formData = onboardingForm();
    formData.delete('birthDate');
    formData.set('birthYear', '2999');
    formData.set('birthMonth', '1');
    formData.set('birthDay', '1');

    await expect(completeOnboardingAction({}, formData)).resolves.toEqual({
      errors: { birthDate: '생년월일은 오늘 또는 이전 날짜로 입력해주세요.' },
    });

    expect(mocks.getSupabaseConfig).not.toHaveBeenCalled();
    expect(mocks.createClient).not.toHaveBeenCalled();
  });

  /*
   * #188 · ADR-0009 — v1 가입 기준은 만 14세다. 고정 날짜를 박으면 스위트가 시간이
   * 지나면서 의미를 잃으므로, KST 오늘에서 상대로 만든다.
   */
  function birthDateForExactAge(age: number) {
    const kst = new Date(Date.now() + 9 * 60 * 60 * 1000);
    const month = kst.getUTCMonth() + 1;
    /* 2월 29일에 돌리면 대상 연도에 그 날짜가 없을 수 있다 — 하루 당겨도 판정은 같은 쪽이다. */
    const day = month === 2 && kst.getUTCDate() === 29 ? 28 : kst.getUTCDate();
    const pad = (value: number) => String(value).padStart(2, '0');
    return `${kst.getUTCFullYear() - age}-${pad(month)}-${pad(day)}`;
  }

  it('rejects an under-14 birth date before any writes', async () => {
    const formData = onboardingForm();
    formData.set('birthDate', birthDateForExactAge(13));

    await expect(completeOnboardingAction({}, formData)).resolves.toEqual({
      errors: { birthDate: '만 14세 이상만 가입할 수 있습니다.' },
    });

    expect(mocks.getSupabaseConfig).not.toHaveBeenCalled();
    expect(mocks.createClient).not.toHaveBeenCalled();
  });

  /* 경계일은 거부가 아니라 허용 쪽이다 — 생일 당일에 가입할 수 있어야 한다. */
  it('accepts the exact fourteenth birthday', async () => {
    const formData = onboardingForm();
    formData.set('birthDate', birthDateForExactAge(14));

    await expect(completeOnboardingAction({}, formData)).rejects.toThrow('NEXT_REDIRECT:/onboarding/address?next=%2Fcommunity');
    expect(mocks.profilePayloads[0]?.birth_date).toBe(birthDateForExactAge(14));
  });

  /* DB 트리거가 앱 검증을 우회한 쓰기를 막았을 때, 이용자에게는 같은 문장이 보여야 한다. */
  it('maps the database age guard to the same field error', async () => {
    mocks.profileResults.push({ data: null, error: { message: 'minimum_age_required' } });

    const formData = onboardingForm();

    await expect(completeOnboardingAction({}, formData)).resolves.toEqual({
      errors: { birthDate: '만 14세 이상만 가입할 수 있습니다.' },
    });
  });

  /* 1014-004 — 닉네임은 묻지 않고 자동으로 만든다. 저장은 기존 프로필 저장 경로(identity helper)만 쓴다. */
  it('generates an automatic nickname for an account without one and saves it only through the identity helper', async () => {
    await expect(completeOnboardingAction({}, onboardingForm())).rejects.toThrow(
      'NEXT_REDIRECT:/onboarding/address?next=%2Fcommunity',
    );

    expect(mocks.identity).toHaveBeenCalledOnce();
    expect(mocks.identity).toHaveBeenCalledWith({
      userId: USER_ID,
      nickname: expect.stringMatching(/^fan_[a-z0-9]{8}$/),
      avatarPath: null,
      replaceAvatar: false,
    });
    expect(mocks.profilePayloads).toEqual([
      {
        birth_date: '2000-01-01',
        residence_country_code: 'CA',
        consents: { terms: true, privacy: true },
      },
    ]);
    expect(mocks.serviceRpc).toHaveBeenCalledWith('service_complete_member_onboarding_v2', { p_user_id: USER_ID, p_require_phone: false });
    expect(JSON.stringify(mocks.profilePayloads)).not.toContain('nickname');
  });

  it('keeps an existing nickname and ignores any submitted nickname field', async () => {
    mocks.profileNickname = '아이콘즈 팬';
    const formData = onboardingForm();
    formData.set('nickname', familyEmoji.repeat(31));

    await expect(completeOnboardingAction({}, formData)).rejects.toThrow(
      'NEXT_REDIRECT:/onboarding/address?next=%2Fcommunity',
    );

    expect(mocks.identity).not.toHaveBeenCalled();
    expect(mocks.serviceRpc).toHaveBeenCalledWith('service_complete_member_onboarding_v2', { p_user_id: USER_ID, p_require_phone: false });
  });

  it('retries a colliding automatic nickname with a new value', async () => {
    mocks.identity
      .mockResolvedValueOnce({ ok: false, errorCode: '23505' })
      .mockResolvedValueOnce({ ok: true, previousAvatarPath: null });

    await expect(completeOnboardingAction({}, onboardingForm())).rejects.toThrow(
      'NEXT_REDIRECT:/onboarding/address?next=%2Fcommunity',
    );

    expect(mocks.identity).toHaveBeenCalledTimes(2);
    const [first, second] = mocks.identity.mock.calls.map(([input]) => (input as { nickname: string }).nickname);
    expect(first).toMatch(/^fan_[a-z0-9]{8}$/);
    expect(second).toMatch(/^fan_[a-z0-9]{8}$/);
  });

  it('stops before any other write when an automatic nickname cannot be saved', async () => {
    mocks.identity.mockResolvedValue({ ok: false, errorCode: '23505' });

    await expect(completeOnboardingAction({}, onboardingForm())).resolves.toEqual({
      errors: { form: '프로필을 저장하지 못했습니다. 다시 시도해주세요.' },
    });
    expect(mocks.identity).toHaveBeenCalledTimes(5);
    expect(mocks.profilePayloads).toEqual([]);
    expect(mocks.rpc).not.toHaveBeenCalled();

    mocks.identity.mockReset();
    mocks.identity.mockResolvedValue({ ok: false, errorCode: 'P0002' });
    await expect(completeOnboardingAction({}, onboardingForm())).resolves.toEqual({
      errors: { form: '프로필을 저장하지 못했습니다. 다시 시도해주세요.' },
    });
    expect(mocks.identity).toHaveBeenCalledOnce();
  });

  it('does not guess when the current nickname cannot be read', async () => {
    mocks.profileReadError = { message: 'unavailable' };

    await expect(completeOnboardingAction({}, onboardingForm())).resolves.toEqual({
      errors: { form: '프로필을 확인하지 못했습니다. 다시 시도해주세요.' },
    });
    expect(mocks.identity).not.toHaveBeenCalled();
    expect(mocks.profilePayloads).toEqual([]);
  });

  /* 2026-11-17 사용자 결정 — 온보딩은 관심 IP를 묻지 않는다. 옛 화면이 팔로우 입력을 보내도 팔로우를 바꾸지 않는다. */
  it('completes onboarding without touching IP follows even when stale follow fields arrive', async () => {
    const formData = onboardingForm();
    formData.append('recommendedIpIds', IP_ONE);
    formData.append('recommendedIpIds', IP_TWO);
    formData.append('followIpIds', IP_TWO);

    await expect(completeOnboardingAction({}, formData)).rejects.toThrow('NEXT_REDIRECT:/onboarding/address?next=%2Fcommunity');

    expect(new Set(mocks.from.mock.calls.map(([table]) => table))).toEqual(new Set(['profiles']));
    expect(mocks.rpc.mock.calls).toEqual([
      ['set_my_marketing_consents', { p_email: true, p_sms: false, p_notice_version: 'marketing-channels-v1', p_source: 'onboarding' }],
    ]);
    expect(mocks.serviceRpc).toHaveBeenCalledWith('service_complete_member_onboarding_v2', { p_user_id: USER_ID, p_require_phone: false });
    expect(mocks.revalidatePath.mock.calls.map(([path]) => path)).toEqual(['/', '/ip']);
  });
});

describe('completeOnboardingAction login email', () => {
  /* 2026-11-17 — 소셜 로그인이 이메일을 주지 않은 계정은 온보딩을 마쳐도 게이트를 넘지 못한다. 이메일 변경 조각에서 먼저 확인하게 한다. */
  it('asks for an email first and writes nothing when the login has none', async () => {
    mocks.authGetUser.mockResolvedValue({ data: { user: { id: USER_ID, email: '' } }, error: null });

    await expect(completeOnboardingAction({}, onboardingForm())).resolves.toEqual({
      errors: { form: '이메일을 먼저 입력하고 메일로 받은 인증 코드로 확인해주세요. 이메일 칸이 보이지 않으면 고객센터로 알려주세요.' },
    });
    expect(mocks.profilePayloads).toEqual([]);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});

/* 10/14 회의 S4·S5 — 수단별 마케팅 수신 동의와 선택 성별. */
describe('completeOnboardingAction optional consents', () => {
  const DEMOGRAPHIC_STATE = {
    actorId: USER_ID, sessionId: '00000000-0000-4000-9000-000000001201', revision: 0, choice: 'unset', gender: null,
    noticeVersion: 'customer-demographics-v1', acceptedAt: null,
  };

  it('records email and SMS choices separately and does not write the derived marketing flag directly', async () => {
    const formData = onboardingForm();
    formData.delete('marketingEmail');
    formData.set('marketingSms', 'on');

    await expect(completeOnboardingAction({}, formData)).rejects.toThrow('NEXT_REDIRECT:/onboarding/address?next=%2Fcommunity');

    expect(mocks.rpc).toHaveBeenCalledWith('set_my_marketing_consents', {
      p_email: false, p_sms: true, p_notice_version: 'marketing-channels-v1', p_source: 'onboarding',
    });
    expect(JSON.stringify(mocks.profilePayloads)).not.toContain('marketing');
  });

  it('stops before completion when the channel consent cannot be recorded', async () => {
    mocks.rpc.mockImplementation(async (name: string) => name === 'set_my_marketing_consents'
      ? { data: null, error: { message: 'unavailable' } } : { data: null, error: null });

    await expect(completeOnboardingAction({}, onboardingForm())).resolves.toEqual({
      errors: { form: '마케팅 정보 수신 동의를 저장하지 못했습니다. 다시 시도해주세요.' },
    });
    expect(mocks.serviceRpc).not.toHaveBeenCalled();
  });

  it.each([
    [{ gender: 'female' }, '성별을 저장하려면 수집·이용에 동의해주세요.'],
    [{ genderConsent: 'on' }, '동의하려면 성별을 선택해주세요.'],
    [{ gender: 'unknown', genderConsent: 'on' }, '성별을 다시 선택해주세요.'],
    [{ consentedGender: 'unknown' }, '성별을 다시 선택해주세요.'],
  ])('rejects an incomplete gender choice %o before any writes', async (fields, message) => {
    const formData = onboardingForm();
    for (const [key, value] of Object.entries(fields)) formData.set(key, value);

    await expect(completeOnboardingAction({}, formData)).resolves.toEqual({ errors: { gender: message } });
    expect(mocks.createClient).not.toHaveBeenCalled();
  });

  it('saves a consented gender through the existing optional consent path right after completion', async () => {
    const order: string[] = [];
    mocks.from.mockImplementation((table: string) => {
      if (table !== 'profiles') throw new Error(`Unexpected table ${table}`);
      const query = profileQuery();
      return { ...query, update: (payload: Record<string, unknown>) => { order.push(Object.keys(payload).join(',')); return query.update(payload); } };
    });
    mocks.serviceRpc.mockImplementation(async () => { order.push('onboarded_at'); return { data: null, error: null }; });
    mocks.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
      order.push(name);
      if (name === 'customer_demographic_state') return { data: DEMOGRAPHIC_STATE, error: null };
      if (name === 'set_customer_demographic_consent') return { data: { ...DEMOGRAPHIC_STATE, revision: 1, choice: 'accepted', gender: args.p_gender, acceptedAt: '2026-10-27T00:00:00.000Z' }, error: null };
      return { data: null, error: null };
    });
    const formData = onboardingForm();
    formData.set('consentedGender', 'female');

    await expect(completeOnboardingAction({}, formData)).rejects.toThrow('NEXT_REDIRECT:/onboarding/address?next=%2Fcommunity');

    expect(mocks.rpc).toHaveBeenCalledWith('set_customer_demographic_consent', {
      p_choice: 'accepted', p_gender: 'female', p_expected_revision: 0, p_expected_actor: USER_ID,
      p_expected_session: DEMOGRAPHIC_STATE.sessionId, p_notice_version: 'customer-demographics-v1',
    });
    expect(order.indexOf('onboarded_at')).toBeLessThan(order.indexOf('customer_demographic_state'));
  });

  it('does not save gender without a choice and does not undo completion when the optional save fails', async () => {
    const allConsents = onboardingForm();
    allConsents.set('marketingSms', 'on');
    allConsents.set('consentedGender', '');
    await expect(completeOnboardingAction({}, allConsents)).rejects.toThrow('NEXT_REDIRECT:/onboarding/address?next=%2Fcommunity');
    expect(mocks.rpc.mock.calls.map(([name]) => name)).not.toContain('customer_demographic_state');

    mocks.rpc.mockImplementation(async (name: string) => name === 'customer_demographic_state'
      ? { data: null, error: { message: 'unavailable' } } : { data: null, error: null });
    const formData = onboardingForm();
    formData.set('gender', 'male');
    formData.set('genderConsent', 'on');
    await expect(completeOnboardingAction({}, formData)).rejects.toThrow('NEXT_REDIRECT:/onboarding/address?next=%2Fcommunity');
  });
});


/* 1014-005·006 — 휴대폰 번호 인증은 스위치가 켜졌을 때만 온보딩 완료 조건이다. */
describe('completeOnboardingAction phone verification switch', () => {
  const PHONE_ENV = {
    ICONS_PHONE_VERIFICATION_ENABLED: 'true',
    ICONS_PHONE_VERIFICATION_SECRET: 'phone-verification-test-secret-0123456789',
    ICONS_SMS_PROVIDER: 'console',
  } as const;
  const original = Object.fromEntries(Object.keys(PHONE_ENV).map((key) => [key, process.env[key]]));

  function setPhoneEnv(on: boolean) {
    for (const [key, value] of Object.entries(PHONE_ENV)) {
      if (on) process.env[key] = value;
      else delete process.env[key];
    }
  }

  afterEach(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('does not read phone verification at all while the switch is off', async () => {
    setPhoneEnv(false);

    await expect(completeOnboardingAction({}, onboardingForm())).rejects.toThrow('NEXT_REDIRECT:/onboarding/address?next=%2Fcommunity');
    expect(mocks.rpc.mock.calls.map(([name]) => name)).not.toContain('my_member_phone_verification');
  });

  /* 리뷰 F2 — 동의·만 14세 확인 전에 번호를 받지 않는다: 1단계(생년월일·약관)를 먼저 저장하고 인증 단계로 보낸다. */
  it('saves birth date and consents first and moves to the phone step without completing onboarding', async () => {
    setPhoneEnv(true);
    const order: string[] = [];
    mocks.from.mockImplementation((table: string) => {
      if (table !== 'profiles') throw new Error(`Unexpected table ${table}`);
      const query = profileQuery();
      return { ...query, update: (payload: Record<string, unknown>) => { order.push(Object.keys(payload).join(',')); return query.update(payload); } };
    });
    mocks.serviceRpc.mockImplementation(async () => { order.push('onboarded_at'); return { data: null, error: null }; });
    mocks.rpc.mockImplementation(async (name: string) => {
      order.push(name);
      return name === 'my_member_phone_verification'
        ? { data: { verified: false, phoneE164: null, verifiedAt: null, reverificationRequired: false }, error: null }
        : { data: null, error: null };
    });
    const formData = onboardingForm();
    formData.set('consentedGender', 'female');

    await expect(completeOnboardingAction({}, formData)).resolves.toEqual({ phoneStep: true, carriedGender: 'female' });
    expect(mocks.profilePayloads).toEqual([{ birth_date: '2000-01-01', residence_country_code: 'CA', consents: { terms: true, privacy: true } }]);
    expect(order.indexOf('birth_date,residence_country_code,consents')).toBeLessThan(order.indexOf('my_member_phone_verification'));
    expect(order).not.toContain('onboarded_at');
    expect(order).not.toContain('customer_demographic_state');
  });

  it('completes onboarding in one go when the switch is on and the phone is already verified', async () => {
    setPhoneEnv(true);
    mocks.rpc.mockImplementation(async (name: string) => name === 'my_member_phone_verification'
      ? { data: { verified: true, phoneE164: '+821012345678', verifiedAt: '2026-11-11T00:00:00Z', reverificationRequired: false }, error: null }
      : { data: null, error: null });

    await expect(completeOnboardingAction({}, onboardingForm())).rejects.toThrow('NEXT_REDIRECT:/onboarding/address?next=%2Fcommunity');
    expect(mocks.serviceRpc).toHaveBeenCalledWith('service_complete_member_onboarding_v2', { p_user_id: USER_ID, p_require_phone: true });
  });

  it('goes back to the phone step when the server write refuses an unverified phone', async () => {
    mocks.rpc.mockImplementation(async (name: string) => name === 'my_member_phone_verification'
      ? { data: { verified: true, phoneE164: '+821012345678', verifiedAt: '2026-11-11T00:00:00Z', reverificationRequired: false }, error: null }
      : { data: null, error: null });
    mocks.serviceRpc.mockResolvedValue({ data: null, error: { message: 'onboarding_phone_required' } });

    await expect(completeOnboardingAction({}, onboardingForm())).resolves.toEqual({
      phoneStep: true,
      errors: { form: '휴대폰 번호 인증을 먼저 마쳐주세요.' },
    });
  });

  it('does not complete onboarding when the server write is unavailable', async () => {
    mocks.serviceConfigured = false;
    mocks.rpc.mockImplementation(async (name: string) => name === 'my_member_phone_verification'
      ? { data: { verified: true, phoneE164: '+821012345678', verifiedAt: '2026-11-11T00:00:00Z', reverificationRequired: false }, error: null }
      : { data: null, error: null });

    await expect(completeOnboardingAction({}, onboardingForm())).resolves.toEqual({
      errors: { form: '온보딩 완료 상태를 저장하지 못했습니다. 다시 시도해주세요.' },
    });
    expect(mocks.serviceRpc).not.toHaveBeenCalled();
  });
});

/* 휴대폰 인증 단계의 [ICONS 시작하기] — 1단계 저장과 번호 인증을 모두 확인한 뒤에만 온보딩을 마친다. */
describe('finishOnboardingAction', () => {
  const PHONE_ENV = {
    ICONS_PHONE_VERIFICATION_ENABLED: 'true',
    ICONS_PHONE_VERIFICATION_SECRET: 'phone-verification-test-secret-0123456789',
    ICONS_SMS_PROVIDER: 'console',
  } as const;
  const original = Object.fromEntries(Object.keys(PHONE_ENV).map((key) => [key, process.env[key]]));
  const DEMOGRAPHIC_STATE = {
    actorId: USER_ID, sessionId: '00000000-0000-4000-9000-000000001201', revision: 0, choice: 'unset', gender: null,
    noticeVersion: 'customer-demographics-v1', acceptedAt: null,
  };

  function finishForm(values: Record<string, string> = {}) {
    const data = new FormData();
    data.set('next', '/community');
    for (const [key, value] of Object.entries(values)) data.set(key, value);
    return data;
  }

  function phoneState(verified: boolean) {
    mocks.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
      if (name === 'my_member_phone_verification') {
        return { data: { verified, phoneE164: verified ? '+821012345678' : null, verifiedAt: null, reverificationRequired: false }, error: null };
      }
      if (name === 'customer_demographic_state') return { data: DEMOGRAPHIC_STATE, error: null };
      if (name === 'set_customer_demographic_consent') return { data: { ...DEMOGRAPHIC_STATE, revision: 1, choice: 'accepted', gender: args.p_gender, acceptedAt: '2026-11-11T00:00:00.000Z' }, error: null };
      return { data: null, error: null };
    });
  }

  beforeEach(() => {
    Object.assign(process.env, PHONE_ENV);
    mocks.finishProfile = { birth_date: '2000-01-01', consents: { terms: true, privacy: true }, onboarded_at: null };
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('휴대폰 단계 새로고침 뒤 같은 계정의 선택 성별만 저장하고 임시 쿠키를 정리한다', async () => {
    phoneState(false);
    const form = onboardingForm();
    form.set('consentedGender', 'other');
    await expect(completeOnboardingAction({}, form)).resolves.toMatchObject({ phoneStep: true });
    expect(mocks.genderCookies.size).toBe(1);
    phoneState(true);
    await expect(finishOnboardingAction({}, finishForm())).rejects.toThrow('NEXT_REDIRECT');
    expect(mocks.rpc).toHaveBeenCalledWith('set_customer_demographic_consent', expect.objectContaining({ p_gender: 'other' }));
    expect(mocks.genderCookies.size).toBe(0);
  });

  it('다른 계정과 만료된 선택은 복원하지 않고 제공하지 않음으로 바꾸면 지운다', async () => {
    const secret = PHONE_ENV.ICONS_PHONE_VERIFICATION_SECRET;
    await rememberOnboardingGender(USER_ID, 'female', secret);
    expect(await readOnboardingGenderDraft(IP_TWO, secret)).toBeNull();
    expect(await readOnboardingGenderDraft(USER_ID, secret)).toBe('female');
    const future = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3_600_001);
    try {
      expect(await readOnboardingGenderDraft(USER_ID, secret)).toBeNull();
    } finally {
      future.mockRestore();
    }
    await rememberOnboardingGender(USER_ID, null, secret);
    expect(mocks.genderCookies.size).toBe(0);
  });

  it('refuses to finish before birth date and both consents are saved', async () => {
    phoneState(true);
    mocks.finishProfile = { birth_date: null, consents: { terms: true, privacy: true }, onboarded_at: null };

    await expect(finishOnboardingAction({}, finishForm())).resolves.toEqual({
      errors: { form: '생년월일과 약관 동의를 먼저 저장해주세요. 화면을 새로고침한 뒤 다시 시도해주세요.' },
    });
    expect(mocks.profilePayloads).toEqual([]);
  });

  /* 리뷰 P2 — 이메일 없는 계정은 휴대폰 단계에서 마쳐도 게이트를 넘지 못한다. 1단계(이메일 확인)로 돌려보낸다. */
  it('refuses to finish for an account without a login email', async () => {
    phoneState(true);
    mocks.authGetUser.mockResolvedValue({ data: { user: { id: USER_ID, email: null } }, error: null });

    await expect(finishOnboardingAction({}, finishForm())).resolves.toEqual({
      errors: { form: '이메일을 먼저 확인해야 해요. 화면을 새로고침한 뒤 이메일을 입력해주세요.' },
    });
    expect(mocks.profilePayloads).toEqual([]);
  });

  it('keeps the phone step until the phone is verified', async () => {
    phoneState(false);

    await expect(finishOnboardingAction({}, finishForm({ gender: 'female', genderConsent: 'on' }))).resolves.toEqual({
      phoneStep: true,
      carriedGender: 'female',
      errors: { form: '휴대폰 번호 인증을 먼저 마쳐주세요.' },
    });
    expect(mocks.profilePayloads).toEqual([]);
  });

  it('completes onboarding after verification and saves the carried gender', async () => {
    phoneState(true);

    await expect(finishOnboardingAction({}, finishForm({ consentedGender: 'female' }))).rejects.toThrow(
      'NEXT_REDIRECT:/onboarding/address?next=%2Fcommunity',
    );
    expect(mocks.profilePayloads).toEqual([]);
    expect(mocks.serviceRpc).toHaveBeenCalledWith('service_complete_member_onboarding_v2', { p_user_id: USER_ID, p_require_phone: true });
    expect(mocks.rpc).toHaveBeenCalledWith('set_customer_demographic_consent', expect.objectContaining({ p_choice: 'accepted', p_gender: 'female' }));
  });

  /* 사용자 결정 '옮기고 재인증 요구' — 번호를 잃은 회원이 다시 인증하면 완료 시각을 바꾸지 않고 하던 곳으로 돌아간다. */
  it('sends an already onboarded member straight back after re-verification', async () => {
    phoneState(true);
    mocks.finishProfile = { birth_date: '2000-01-01', consents: { terms: true, privacy: true }, onboarded_at: '2026-07-01T00:00:00.000Z' };

    await expect(finishOnboardingAction({}, finishForm())).rejects.toThrow('NEXT_REDIRECT:/community');
    expect(mocks.profilePayloads).toEqual([]);
  });
});

/* 1014-014 — 카카오톡 채널 친구 추가 쿠폰은 온보딩을 마친 뒤(응답 뒤) 확인한다. 스위치가 꺼져 있으면 아무것도 예약하지 않는다. */
describe('completeOnboardingAction kakao channel reward', () => {
  const KAKAO_ENV = {
    ICONS_KAKAO_CHANNEL_ENABLED: 'true',
    KAKAO_CHANNEL_PUBLIC_ID: '_IconsTest',
    KAKAO_ADMIN_KEY: '0123456789abcdef0123456789abcdef',
    ICONS_KAKAO_CHANNEL_COUPON_CODE: 'KAKAO-FRIEND',
  } as const;
  const original = Object.fromEntries(Object.keys(KAKAO_ENV).map((key) => [key, process.env[key]]));

  beforeEach(() => {
    mocks.after.mockReset();
    mocks.syncKakao.mockReset();
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('schedules nothing while the switch is off', async () => {
    for (const key of Object.keys(KAKAO_ENV)) delete process.env[key];

    await expect(completeOnboardingAction({}, onboardingForm())).rejects.toThrow('NEXT_REDIRECT:/onboarding/address?next=%2Fcommunity');
    expect(mocks.after).not.toHaveBeenCalled();
  });

  it('checks the channel friendship after completion when the switch is on', async () => {
    Object.assign(process.env, KAKAO_ENV);

    await expect(completeOnboardingAction({}, onboardingForm())).rejects.toThrow('NEXT_REDIRECT:/onboarding/address?next=%2Fcommunity');
    expect(mocks.after).toHaveBeenCalledOnce();
    await (mocks.after.mock.calls[0][0] as () => Promise<void>)();
    expect(mocks.syncKakao).toHaveBeenCalledWith({ userId: USER_ID, via: 'onboarding' });
  });
});
