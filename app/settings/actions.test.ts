import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cancelMemberWithdrawalAction,
  checkKakaoChannelRewardAction,
  prepareProfileAvatarUploadAction,
  requestMemberWithdrawalAction,
  updateMarketingConsentAction,
  updateProfileAction,
  updateResidenceCountryAction,
} from './actions';
import type { MemberWithdrawalPresentation } from '@/lib/account-deletion';
import type { OnboardingConsents } from '@/lib/auth/onboarding';
import type { CurrentAuthState } from '@/lib/auth/server';
import { MAX_PROFILE_IMAGE_BYTES, PROFILE_IMAGE_ERROR } from '@/lib/profile';

const mocks = vi.hoisted(() => ({
  cleanupProfileAvatar: vi.fn(),
  createClient: vi.fn(),
  dbEq: vi.fn(),
  dbUpdate: vi.fn(),
  download: vi.fn(),
  getCurrentAuthState: vi.fn(),
  info: vi.fn(),
  list: vi.fn(),
  prepareProfileAvatarClaim: vi.fn(),
  rpc: vi.fn(),
  rejectProfileAvatarClaim: vi.fn(),
  revalidatePath: vi.fn(),
  sendWithdrawalRequestedEmail: vi.fn(),
  storageFrom: vi.fn(),
  syncKakaoReward: vi.fn(),
  updateProfileIdentity: vi.fn(),
  upload: vi.fn(),
  withdrawalPresentation: vi.fn(),
}));

vi.mock('@/lib/auth/server', () => ({
  getCurrentAuthState: mocks.getCurrentAuthState,
}));
vi.mock('@/lib/profile.server', () => ({
  cleanupProfileAvatar: mocks.cleanupProfileAvatar,
  prepareProfileAvatarClaim: mocks.prepareProfileAvatarClaim,
  rejectProfileAvatarClaim: mocks.rejectProfileAvatarClaim,
  updateProfileIdentity: mocks.updateProfileIdentity,
}));
vi.mock('@/lib/supabase/server', () => ({
  createClient: mocks.createClient,
}));
vi.mock('@/lib/account-deletion.server', () => ({
  getMemberWithdrawalPresentation: mocks.withdrawalPresentation,
}));
vi.mock('@/lib/email/transactional.server', () => ({
  sendMemberWithdrawalRequestedEmail: mocks.sendWithdrawalRequestedEmail,
}));
vi.mock('next/cache', () => ({
  revalidatePath: mocks.revalidatePath,
}));
vi.mock('@/lib/kakao/channel-reward.server', () => ({
  syncKakaoChannelFriendReward: mocks.syncKakaoReward,
}));
vi.mock('next/navigation', () => ({
  redirect: (path: string) => {
    throw new Error(`NEXT_REDIRECT:${path}`);
  },
}));

const USER_ID = '00000000-0000-4000-8000-000000001201';
const OTHER_USER_ID = '00000000-0000-4000-8000-000000001202';
const AVATAR_UUID = '123e4567-e89b-42d3-a456-426614174000';
const AVATAR_PATH = `${USER_ID}/profile/${AVATAR_UUID}.png`;
const PREVIOUS_AVATAR_PATH = `${USER_ID}/profile/11111111-1111-4111-8111-111111111111.jpg`;
const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00,
]);
/** 신청 직후 다시 읽은 탈퇴 상태(신청한 상태). */
const SCHEDULED_PRESENTATION: MemberWithdrawalPresentation = {
  available: true,
  state: 'scheduled',
  recentAuth: true,
  requestBlockers: [],
  pendingBlockers: [{ code: 'active_order', count: 1, path: '/orders' }],
  losses: { storeCredit: 0, coupons: 0, coins: 0 },
  requestedAt: '2026-12-02T01:00:00.000Z',
  scheduledFor: '2027-01-01T01:00:00.000Z',
  due: false,
};

function onboardedAuth(
  consents: OnboardingConsents,
  avatarPath: string | null = PREVIOUS_AVATAR_PATH,
): CurrentAuthState {
  return {
    isConfigured: true,
    user: { id: USER_ID, email: 'fan@icons.test' },
    profile: {
      email: 'fan@icons.test',
      nickname: 'fan',
      birth_date: '2000-01-01',
      avatar_path: avatarPath,
      consents,
      onboarded_at: '2026-06-23T00:00:00.000Z',
    },
    isStaff: false,
  };
}

function profileForm(nickname: string, avatarPath?: string | File) {
  const formData = new FormData();
  formData.set('nickname', nickname);
  if (avatarPath !== undefined) formData.set('avatarPath', avatarPath);
  return formData;
}

function marketingForm(email: boolean, sms = false) {
  const formData = new FormData();
  if (email) formData.set('marketingEmail', 'on');
  if (sms) formData.set('marketingSms', 'on');
  return formData;
}

beforeEach(() => {
  vi.spyOn(globalThis.crypto, 'randomUUID').mockReturnValue(AVATAR_UUID);
  mocks.cleanupProfileAvatar.mockReset();
  mocks.createClient.mockReset();
  mocks.dbEq.mockReset();
  mocks.dbUpdate.mockReset();
  mocks.download.mockReset();
  mocks.getCurrentAuthState.mockReset();
  mocks.info.mockReset();
  mocks.list.mockReset();
  mocks.prepareProfileAvatarClaim.mockReset();
  mocks.rpc.mockReset();
  mocks.rejectProfileAvatarClaim.mockReset();
  mocks.revalidatePath.mockReset();
  mocks.sendWithdrawalRequestedEmail.mockReset();
  mocks.storageFrom.mockReset();
  mocks.updateProfileIdentity.mockReset();
  mocks.upload.mockReset();
  mocks.withdrawalPresentation.mockReset();

  mocks.getCurrentAuthState.mockResolvedValue(
    onboardedAuth({ terms: true, privacy: true, marketing: false }),
  );
  mocks.cleanupProfileAvatar.mockResolvedValue(undefined);
  mocks.sendWithdrawalRequestedEmail.mockResolvedValue({ status: 'sent' });
  mocks.withdrawalPresentation.mockResolvedValue(SCHEDULED_PRESENTATION);
  mocks.prepareProfileAvatarClaim.mockResolvedValue({ ok: true });
  mocks.rejectProfileAvatarClaim.mockResolvedValue({ cleanupSafe: true });
  mocks.info.mockResolvedValue({
    data: { contentType: 'image/png', size: PNG_BYTES.byteLength },
    error: null,
  });
  mocks.download.mockResolvedValue({
    data: new Blob([PNG_BYTES], { type: 'image/png' }),
    error: null,
  });
  mocks.updateProfileIdentity.mockResolvedValue({
    ok: true,
    previousAvatarPath: PREVIOUS_AVATAR_PATH,
  });
  mocks.dbEq.mockReturnValue({
    select: () => ({
      single: async () => ({ data: { id: USER_ID }, error: null }),
    }),
  });
  mocks.dbUpdate.mockReturnValue({ eq: mocks.dbEq });
  mocks.storageFrom.mockImplementation((bucket: string) => {
    if (bucket !== 'user-uploads') throw new Error(`Unexpected bucket ${bucket}`);
    return {
      download: mocks.download,
      info: mocks.info,
      list: mocks.list,
      upload: mocks.upload,
    };
  });
  mocks.createClient.mockResolvedValue({
    from: (table: string) => {
      if (table !== 'profiles') throw new Error(`Unexpected table ${table}`);
      return { update: mocks.dbUpdate };
    },
    rpc: mocks.rpc,
    storage: { from: mocks.storageFrom },
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

/* 고객이 직접 신청하는 회원 탈퇴(30일 유예·철회, ADR-0054). 판정은 DB RPC가 하고 액션은 입력 검증·오류 문구·후속(메일·재검증)만 맡는다. */
describe('requestMemberWithdrawalAction', () => {
  const REQUEST_KEY = '123e4567-e89b-42d3-a456-426614174000';
  const RPC_SUCCESS = {
    status: 'scheduled',
    replayed: false,
    requestedAt: '2026-12-02T01:00:00.000Z',
    scheduledFor: '2027-01-01T01:00:00.000Z',
    marketingConsentsWithdrawn: 1,
  };

  function withdrawalForm(fields: Record<string, string | null> = {}) {
    const form = new FormData();
    form.set('requestKey', REQUEST_KEY);
    form.set('confirmed', 'yes');
    for (const [name, value] of Object.entries(fields)) {
      if (value === null) form.delete(name);
      else form.set(name, value);
    }
    return form;
  }

  const revalidated = () => mocks.revalidatePath.mock.calls.map(([path]) => path);

  it('안내 확인 체크가 없으면 인증이나 RPC 전에 거절한다', async () => {
    for (const confirmed of [null, '', 'on', 'no', 'YES', 'true']) {
      await expect(requestMemberWithdrawalAction({}, withdrawalForm({ confirmed }))).resolves.toEqual({
        error: '안내 내용을 확인했다고 체크해 주세요.',
      });
    }

    expect(mocks.getCurrentAuthState).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.sendWithdrawalRequestedEmail).not.toHaveBeenCalled();
  });

  it('확인 체크 검사가 신청 키 검사보다 먼저다', async () => {
    await expect(requestMemberWithdrawalAction({}, withdrawalForm({ confirmed: null, requestKey: 'nope' }))).resolves.toEqual({
      error: '안내 내용을 확인했다고 체크해 주세요.',
    });
  });

  it.each([
    ['없음', null],
    ['빈 값', ''],
    ['uuid가 아님', 'not-a-uuid'],
    ['버전 자리가 0인 uuid', '00000000-0000-0000-0000-000000000000'],
    ['끝에 글자가 붙음', `${REQUEST_KEY}x`],
  ])('신청 키가 올바른 uuid가 아니면 새로고침을 안내하고 인증이나 RPC 전에 멈춘다: %s', async (_label, requestKey) => {
    await expect(requestMemberWithdrawalAction({}, withdrawalForm({ requestKey }))).resolves.toEqual({
      error: '화면을 새로고침한 뒤 다시 시도해 주세요.',
    });

    expect(mocks.getCurrentAuthState).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each(['unknown', 'Price', ' price', 'toString', '__proto__', '탈퇴 사유'])(
    '정해 둔 사유 코드가 아니면(%s) 다시 고르게 하고 인증이나 RPC 전에 멈춘다',
    async (reason) => {
      await expect(requestMemberWithdrawalAction({}, withdrawalForm({ reason }))).resolves.toEqual({
        error: '탈퇴 사유를 다시 골라 주세요.',
      });

      expect(mocks.getCurrentAuthState).not.toHaveBeenCalled();
      expect(mocks.rpc).not.toHaveBeenCalled();
    },
  );

  it('로그인하지 않았으면 탈퇴 화면으로 돌아오는 로그인 경로로 보낸다', async () => {
    mocks.getCurrentAuthState.mockResolvedValue({ isConfigured: true, user: null, profile: null, isStaff: false });

    await expect(requestMemberWithdrawalAction({}, withdrawalForm())).rejects.toThrow(
      'NEXT_REDIRECT:/login?next=%2Fsettings%2Fdelete-account',
    );
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('Supabase 설정이 없으면 RPC 없이 설정 안내 오류를 낸다', async () => {
    mocks.getCurrentAuthState.mockResolvedValue({ isConfigured: false, user: null, profile: null, isStaff: false });

    await expect(requestMemberWithdrawalAction({}, withdrawalForm())).resolves.toEqual({
      error: 'Supabase 환경변수를 설정한 뒤 설정을 변경할 수 있습니다.',
    });
    expect(mocks.createClient).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('신청 키와 고른 사유만 본인 전용 RPC에 보내고, 접수 메일·재검증·다시 읽은 상태를 돌려준다', async () => {
    mocks.rpc.mockResolvedValue({ data: RPC_SUCCESS, error: null });

    await expect(requestMemberWithdrawalAction({}, withdrawalForm({ reason: 'price' }))).resolves.toEqual({
      message: '탈퇴 신청을 접수했어요. 2027년 1월 1일에 탈퇴가 처리돼요.',
      presentation: SCHEDULED_PRESENTATION,
    });

    expect(mocks.rpc).toHaveBeenCalledOnce();
    expect(mocks.rpc).toHaveBeenCalledWith('request_my_member_withdrawal', { p_request_key: REQUEST_KEY, p_reason: 'price' });
    expect(mocks.sendWithdrawalRequestedEmail).toHaveBeenCalledOnce();
    expect(mocks.sendWithdrawalRequestedEmail).toHaveBeenCalledWith({
      requestKey: REQUEST_KEY,
      recipient: 'fan@icons.test',
      scheduledDate: '2027년 1월 1일',
    });
    expect(revalidated()).toEqual(['/settings', '/settings/delete-account', '/my']);
    expect(mocks.withdrawalPresentation).toHaveBeenCalledOnce();
  });

  it('처리 예정일은 한국 날짜로 적는다', async () => {
    mocks.rpc.mockResolvedValue({ data: { ...RPC_SUCCESS, scheduledFor: '2026-12-31T15:30:00.000Z' }, error: null });

    await expect(requestMemberWithdrawalAction({}, withdrawalForm())).resolves.toMatchObject({
      message: '탈퇴 신청을 접수했어요. 2027년 1월 1일에 탈퇴가 처리돼요.',
    });
  });

  it.each([
    ['사유를 고르지 않음', {}],
    ['사유가 빈 값', { reason: '' }],
  ])('사유는 선택이다: %s → p_reason은 null', async (_label, fields) => {
    mocks.rpc.mockResolvedValue({ data: RPC_SUCCESS, error: null });

    await expect(requestMemberWithdrawalAction({}, withdrawalForm(fields))).resolves.toMatchObject({ presentation: SCHEDULED_PRESENTATION });

    expect(mocks.rpc).toHaveBeenCalledWith('request_my_member_withdrawal', { p_request_key: REQUEST_KEY, p_reason: null });
  });

  it('정해 둔 사유 여덟 가지를 모두 DB에 그대로 넘긴다', async () => {
    mocks.rpc.mockResolvedValue({ data: RPC_SUCCESS, error: null });
    const codes = ['no_products', 'price', 'delivery', 'usability', 'privacy', 'other_account', 'not_using', 'other'];

    for (const reason of codes) await requestMemberWithdrawalAction({}, withdrawalForm({ reason }));

    expect(mocks.rpc.mock.calls.map(([, args]) => (args as { p_reason: string }).p_reason)).toEqual(codes);
  });

  it('이미 접수된 신청의 같은 요청(replayed)은 접수 메일을 다시 보내지 않지만 상태는 새로 읽어 알린다', async () => {
    mocks.rpc.mockResolvedValue({ data: { ...RPC_SUCCESS, replayed: true }, error: null });

    await expect(requestMemberWithdrawalAction({}, withdrawalForm())).resolves.toEqual({
      message: '탈퇴 신청을 접수했어요. 2027년 1월 1일에 탈퇴가 처리돼요.',
      presentation: SCHEDULED_PRESENTATION,
    });

    expect(mocks.sendWithdrawalRequestedEmail).not.toHaveBeenCalled();
    expect(revalidated()).toEqual(['/settings', '/settings/delete-account', '/my']);
    expect(mocks.withdrawalPresentation).toHaveBeenCalledOnce();
  });

  it('replayed가 true가 아니면(문자열·누락) 새 신청으로 보고 메일을 보낸다', async () => {
    for (const replayed of ['true', 1, undefined]) {
      mocks.sendWithdrawalRequestedEmail.mockClear();
      mocks.rpc.mockResolvedValue({ data: { ...RPC_SUCCESS, replayed }, error: null });

      await requestMemberWithdrawalAction({}, withdrawalForm());

      expect(mocks.sendWithdrawalRequestedEmail).toHaveBeenCalledOnce();
    }
  });

  it('메일을 보내지 못해도 신청 결과는 그대로다', async () => {
    mocks.sendWithdrawalRequestedEmail.mockResolvedValue({ status: 'failed', error: 'provider_http_500' });
    mocks.rpc.mockResolvedValue({ data: RPC_SUCCESS, error: null });

    await expect(requestMemberWithdrawalAction({}, withdrawalForm())).resolves.toMatchObject({
      message: '탈퇴 신청을 접수했어요. 2027년 1월 1일에 탈퇴가 처리돼요.',
      presentation: SCHEDULED_PRESENTATION,
    });
    expect(revalidated()).toEqual(['/settings', '/settings/delete-account', '/my']);
  });

  it('접수 메일은 프로필 이메일을 먼저, 없으면 로그인 이메일로 보낸다. 둘 다 없으면 받는 사람 없이 부른다', async () => {
    mocks.rpc.mockResolvedValue({ data: RPC_SUCCESS, error: null });
    const recipientOf = () => (mocks.sendWithdrawalRequestedEmail.mock.calls.at(-1)?.[0] as { recipient: string | null }).recipient;

    mocks.getCurrentAuthState.mockResolvedValue({
      isConfigured: true,
      user: { id: USER_ID, email: 'login@icons.test' },
      profile: { email: 'profile@icons.test' },
      isStaff: false,
    });
    await requestMemberWithdrawalAction({}, withdrawalForm());
    expect(recipientOf()).toBe('profile@icons.test');

    mocks.getCurrentAuthState.mockResolvedValue({
      isConfigured: true, user: { id: USER_ID, email: 'login@icons.test' }, profile: null, isStaff: false,
    });
    await requestMemberWithdrawalAction({}, withdrawalForm());
    expect(recipientOf()).toBe('login@icons.test');

    mocks.getCurrentAuthState.mockResolvedValue({
      isConfigured: true, user: { id: USER_ID, email: null }, profile: null, isStaff: false,
    });
    await requestMemberWithdrawalAction({}, withdrawalForm());
    expect(recipientOf()).toBeNull();
  });

  it('온보딩을 마치지 못한 회원도 탈퇴를 신청할 수 있다', async () => {
    mocks.getCurrentAuthState.mockResolvedValue({
      isConfigured: true, user: { id: USER_ID, email: 'pending@icons.test' }, profile: null, isStaff: false,
    });
    mocks.rpc.mockResolvedValue({ data: RPC_SUCCESS, error: null });

    await expect(requestMemberWithdrawalAction({}, withdrawalForm())).resolves.toMatchObject({ presentation: SCHEDULED_PRESENTATION });
    expect(mocks.sendWithdrawalRequestedEmail).toHaveBeenCalledWith(expect.objectContaining({ recipient: 'pending@icons.test' }));
  });

  describe('DB 오류를 고객 문구로 바꾼다(오류 원문은 내지 않는다)', () => {
    it('오래된 로그인 세션이면 다시 로그인하라고 안내하고 reauth를 켠다', async () => {
      mocks.rpc.mockResolvedValue({ data: null, error: { message: 'member_withdrawal_reauthentication_required' } });

      await expect(requestMemberWithdrawalAction({}, withdrawalForm())).resolves.toEqual({
        error: '안전을 위해 다시 로그인한 뒤 탈퇴를 신청해 주세요.',
        reauth: true,
      });
    });

    it.each([
      ['member_withdrawal_request_blocked', '먼저 정리해야 할 항목이 있어요. 아래 안내를 확인해 주세요.'],
      ['member_withdrawal_request_key_conflict', '화면을 새로고침한 뒤 다시 시도해 주세요.'],
      ['member_withdrawal_not_scheduled', '철회할 탈퇴 신청이 없어요. 화면을 새로고침해 주세요.'],
      ['member_withdrawal_already_processed', '이미 탈퇴가 처리된 계정이에요. 화면을 새로고침해 주세요.'],
      ['raw private failure', '처리하지 못했어요. 잠시 뒤 다시 시도해 주세요.'],
    ])('%s → 안내 문구만 돌려주고 reauth는 켜지 않는다', async (message, error) => {
      mocks.rpc.mockResolvedValue({ data: null, error: { message: `${message}: private detail` } });

      const result = await requestMemberWithdrawalAction({}, withdrawalForm());

      expect(result).toEqual({ error });
      expect(JSON.stringify(result)).not.toContain('private');
    });

    it('오류가 나면 메일도 재검증도 상태 재조회도 하지 않는다', async () => {
      mocks.rpc.mockResolvedValue({ data: null, error: { message: 'member_withdrawal_request_blocked' } });

      await requestMemberWithdrawalAction({}, withdrawalForm());

      expect(mocks.sendWithdrawalRequestedEmail).not.toHaveBeenCalled();
      expect(mocks.revalidatePath).not.toHaveBeenCalled();
      expect(mocks.withdrawalPresentation).not.toHaveBeenCalled();
    });
  });

  it.each([
    ['빈 응답', null],
    ['문자열 응답', 'scheduled'],
    ['처리 예정일이 없음', { status: 'scheduled', replayed: false }],
    ['처리 예정일이 문자열이 아님', { status: 'scheduled', scheduledFor: 1_800_000_000_000 }],
    ['처리 예정일이 날짜가 아님', { status: 'scheduled', scheduledFor: 'not a date' }],
  ])('RPC 응답에서 처리 예정일을 읽지 못하면 새로고침을 안내하고 메일·재검증을 하지 않는다: %s', async (_label, data) => {
    mocks.rpc.mockResolvedValue({ data, error: null });

    await expect(requestMemberWithdrawalAction({}, withdrawalForm())).resolves.toEqual({
      error: '탈퇴 신청 상태를 확인하지 못했어요. 화면을 새로고침해 주세요.',
    });
    expect(mocks.sendWithdrawalRequestedEmail).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});

describe('cancelMemberWithdrawalAction', () => {
  const revalidated = () => mocks.revalidatePath.mock.calls.map(([path]) => path);

  it('인자 없는 본인 전용 RPC로 철회하고, 광고 동의는 되살리지 않는다는 안내와 다시 읽은 상태를 돌려준다', async () => {
    mocks.rpc.mockResolvedValue({ data: { status: 'none' }, error: null });
    const withdrawn: MemberWithdrawalPresentation = {
      ...SCHEDULED_PRESENTATION, state: 'none', requestedAt: null, scheduledFor: null, pendingBlockers: [],
    };
    mocks.withdrawalPresentation.mockResolvedValue(withdrawn);

    const result = await cancelMemberWithdrawalAction({}, new FormData());

    expect(result).toEqual({ message: expect.stringContaining('탈퇴 신청을 철회했어요'), presentation: withdrawn });
    /* 광고 수신 동의는 철회로 되살아나지 않는다 — 다시 동의하라는 안내가 따라붙는다. */
    expect(result.message).toContain('다시 동의해 주세요');

    expect(mocks.rpc).toHaveBeenCalledOnce();
    expect(mocks.rpc).toHaveBeenCalledWith('cancel_my_member_withdrawal');
    expect(revalidated()).toEqual(['/settings', '/settings/delete-account', '/my']);
    expect(mocks.withdrawalPresentation).toHaveBeenCalledOnce();
    /* 철회에는 안내 메일이 없다. */
    expect(mocks.sendWithdrawalRequestedEmail).not.toHaveBeenCalled();
  });

  it('폼에 담긴 값은 쓰지 않는다 — 회원은 세션으로만 정해진다', async () => {
    mocks.rpc.mockResolvedValue({ data: { status: 'none' }, error: null });
    const form = new FormData();
    form.set('userId', OTHER_USER_ID);
    form.set('p_user', OTHER_USER_ID);

    await cancelMemberWithdrawalAction({}, form);

    expect(mocks.rpc).toHaveBeenCalledWith('cancel_my_member_withdrawal');
    expect(JSON.stringify(mocks.rpc.mock.calls)).not.toContain(OTHER_USER_ID);
  });

  it('철회할 신청이 없으면 새로고침을 안내한다', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'member_withdrawal_not_scheduled' } });

    await expect(cancelMemberWithdrawalAction({}, new FormData())).resolves.toEqual({
      error: '철회할 탈퇴 신청이 없어요. 화면을 새로고침해 주세요.',
    });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
    expect(mocks.withdrawalPresentation).not.toHaveBeenCalled();
  });

  it('이미 탈퇴가 처리된 계정이면 새로고침을 안내한다', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'member_withdrawal_already_processed' } });

    await expect(cancelMemberWithdrawalAction({}, new FormData())).resolves.toEqual({
      error: '이미 탈퇴가 처리된 계정이에요. 화면을 새로고침해 주세요.',
    });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('알 수 없는 오류는 원문 없이 일반 안내로 접는다', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'raw private failure' } });

    const result = await cancelMemberWithdrawalAction({}, new FormData());

    expect(result).toEqual({ error: '처리하지 못했어요. 잠시 뒤 다시 시도해 주세요.' });
    expect(JSON.stringify(result)).not.toContain('private');
  });

  it('로그인하지 않았으면 탈퇴 화면으로 돌아오는 로그인 경로로 보내고, 설정이 없으면 RPC 없이 오류를 낸다', async () => {
    mocks.getCurrentAuthState.mockResolvedValueOnce({ isConfigured: true, user: null, profile: null, isStaff: false });
    await expect(cancelMemberWithdrawalAction({}, new FormData())).rejects.toThrow('NEXT_REDIRECT:/login?next=%2Fsettings%2Fdelete-account');

    mocks.getCurrentAuthState.mockResolvedValueOnce({ isConfigured: false, user: null, profile: null, isStaff: false });
    await expect(cancelMemberWithdrawalAction({}, new FormData())).resolves.toEqual({
      error: 'Supabase 환경변수를 설정한 뒤 설정을 변경할 수 있습니다.',
    });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});

describe('prepareProfileAvatarUploadAction', () => {
  it('validates nickname and file metadata before reading auth', async () => {
    await expect(prepareProfileAvatarUploadAction({
      nickname: ' ',
      mimeType: 'image/svg+xml',
      size: 0,
    })).resolves.toEqual({
      ok: false,
      errors: {
        avatar: PROFILE_IMAGE_ERROR,
        nickname: '닉네임을 입력해주세요.',
      },
    });

    expect(mocks.getCurrentAuthState).not.toHaveBeenCalled();
    expect(mocks.storageFrom).not.toHaveBeenCalled();
  });

  it('rejects a 5MiB+1 request before auth or Storage', async () => {
    await expect(prepareProfileAvatarUploadAction({
      nickname: 'fan',
      mimeType: 'image/png',
      size: MAX_PROFILE_IMAGE_BYTES + 1,
    })).resolves.toEqual({
      ok: false,
      errors: { avatar: PROFILE_IMAGE_ERROR },
    });

    expect(mocks.getCurrentAuthState).not.toHaveBeenCalled();
    expect(mocks.storageFrom).not.toHaveBeenCalled();
  });

  it('returns the existing config gate after pure validation', async () => {
    mocks.getCurrentAuthState.mockResolvedValue({
      isConfigured: false,
      user: null,
      profile: null,
      isStaff: false,
    });

    await expect(prepareProfileAvatarUploadAction({
      nickname: 'fan',
      mimeType: 'image/png',
      size: PNG_BYTES.byteLength,
    })).resolves.toEqual({
      ok: false,
      errors: { form: 'Supabase 환경변수를 설정한 뒤 설정을 변경할 수 있습니다.' },
    });
  });

  it('retains the exact login redirect', async () => {
    mocks.getCurrentAuthState.mockResolvedValue({
      isConfigured: true,
      user: null,
      profile: null,
      isStaff: false,
    });

    await expect(prepareProfileAvatarUploadAction({
      nickname: 'fan',
      mimeType: 'image/png',
      size: PNG_BYTES.byteLength,
    })).rejects.toThrow('NEXT_REDIRECT:/login?next=%2Fsettings');
  });

  it('retains the exact onboarding redirect', async () => {
    mocks.getCurrentAuthState.mockResolvedValue({
      isConfigured: true,
      user: { id: USER_ID, email: 'fan@icons.test' },
      profile: null,
      isStaff: false,
    });

    await expect(prepareProfileAvatarUploadAction({
      nickname: 'fan',
      mimeType: 'image/png',
      size: PNG_BYTES.byteLength,
    })).rejects.toThrow('NEXT_REDIRECT:/onboarding?next=%2Fsettings');
  });

  it('prepares a server UUID path without minting a Storage-bypassing signed token', async () => {
    await expect(prepareProfileAvatarUploadAction({
      nickname: '  새 닉네임  ',
      mimeType: 'image/png',
      size: PNG_BYTES.byteLength,
    })).resolves.toEqual({
      ok: true,
      path: AVATAR_PATH,
    });

    expect(mocks.prepareProfileAvatarClaim).toHaveBeenCalledWith({
      userId: USER_ID,
      path: AVATAR_PATH,
    });
    expect(mocks.storageFrom).not.toHaveBeenCalled();
    expect(mocks.upload).not.toHaveBeenCalled();
    expect(mocks.list).not.toHaveBeenCalled();
  });

  it('does not grant or clean a path when the pending claim cannot be committed', async () => {
    mocks.prepareProfileAvatarClaim.mockResolvedValue({ ok: false });

    await expect(prepareProfileAvatarUploadAction({
      nickname: 'fan',
      mimeType: 'image/png',
      size: PNG_BYTES.byteLength,
    })).resolves.toEqual({
      ok: false,
      errors: { avatar: '아바타 업로드를 준비하지 못했습니다. 다시 시도해주세요.' },
    });

    expect(mocks.storageFrom).not.toHaveBeenCalled();
    expect(mocks.rejectProfileAvatarClaim).not.toHaveBeenCalled();
    expect(mocks.cleanupProfileAvatar).not.toHaveBeenCalled();
  });

  it('does not clean when claim preparation rejects with an unknown commit state', async () => {
    mocks.prepareProfileAvatarClaim.mockRejectedValue(new Error('private claim rejection'));

    await expect(prepareProfileAvatarUploadAction({
      nickname: 'fan',
      mimeType: 'image/png',
      size: PNG_BYTES.byteLength,
    })).resolves.toEqual({
      ok: false,
      errors: { avatar: '아바타 업로드를 준비하지 못했습니다. 다시 시도해주세요.' },
    });

    expect(mocks.rejectProfileAvatarClaim).not.toHaveBeenCalled();
    expect(mocks.cleanupProfileAvatar).not.toHaveBeenCalled();
  });
});

describe('updateProfileAction', () => {
  it('validates nickname and rejects file-valued candidate input before auth', async () => {
    await expect(updateProfileAction(
      {},
      profileForm(' ', new File(['not-a-path'], 'avatar.png', { type: 'image/png' })),
    )).resolves.toEqual({
      errors: {
        avatar: '아바타 경로를 확인할 수 없습니다. 다시 업로드해주세요.',
        nickname: '닉네임을 입력해주세요.',
      },
    });

    expect(mocks.getCurrentAuthState).not.toHaveBeenCalled();
    expect(mocks.info).not.toHaveBeenCalled();
  });

  it('returns the config gate without profile writes', async () => {
    mocks.getCurrentAuthState.mockResolvedValue({
      isConfigured: false,
      user: null,
      profile: null,
      isStaff: false,
    });

    await expect(updateProfileAction({}, profileForm('fan'))).resolves.toEqual({
      errors: { form: 'Supabase 환경변수를 설정한 뒤 설정을 변경할 수 있습니다.' },
    });
    expect(mocks.updateProfileIdentity).not.toHaveBeenCalled();
  });

  it('retains the exact login redirect', async () => {
    mocks.getCurrentAuthState.mockResolvedValue({
      isConfigured: true,
      user: null,
      profile: null,
      isStaff: false,
    });

    await expect(updateProfileAction({}, profileForm('fan'))).rejects.toThrow(
      'NEXT_REDIRECT:/login?next=%2Fsettings',
    );
  });

  it('retains the exact onboarding redirect', async () => {
    mocks.getCurrentAuthState.mockResolvedValue({
      isConfigured: true,
      user: { id: USER_ID, email: 'fan@icons.test' },
      profile: null,
      isStaff: false,
    });

    await expect(updateProfileAction({}, profileForm('fan'))).rejects.toThrow(
      'NEXT_REDIRECT:/onboarding?next=%2Fsettings',
    );
  });

  it.each([
    `${OTHER_USER_ID}/profile/${AVATAR_UUID}.png`,
    `${USER_ID}/profile/AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA.png`,
    `${USER_ID}/community/${AVATAR_UUID}.png`,
  ])('rejects a non-contract candidate before Storage reads: %s', async (candidate) => {
    await expect(updateProfileAction({}, profileForm('fan', candidate))).resolves.toEqual({
      errors: { avatar: '아바타 경로를 확인할 수 없습니다. 다시 업로드해주세요.' },
    });

    expect(mocks.info).not.toHaveBeenCalled();
    expect(mocks.download).not.toHaveBeenCalled();
    expect(mocks.cleanupProfileAvatar).not.toHaveBeenCalled();
    expect(mocks.updateProfileIdentity).not.toHaveBeenCalled();
  });

  it('rejects the current avatar candidate without reading or deleting it', async () => {
    mocks.getCurrentAuthState.mockResolvedValue(
      onboardedAuth({ terms: true, privacy: true, marketing: false }, AVATAR_PATH),
    );

    await expect(updateProfileAction({}, profileForm('fan', AVATAR_PATH))).resolves.toEqual({
      errors: { avatar: '현재 아바타와 다른 이미지를 선택해주세요.' },
    });

    expect(mocks.info).not.toHaveBeenCalled();
    expect(mocks.cleanupProfileAvatar).not.toHaveBeenCalled();
    expect(mocks.updateProfileIdentity).not.toHaveBeenCalled();
  });

  it.each([
    ['zero size', { contentType: 'image/png', size: 0 }],
    ['fractional size', { contentType: 'image/png', size: 8.5 }],
    ['oversized', { contentType: 'image/png', size: MAX_PROFILE_IMAGE_BYTES + 1 }],
    ['MIME mismatch', { contentType: 'image/jpeg', size: PNG_BYTES.byteLength }],
  ])('rejects invalid Storage info after durably rejecting the claim: %s', async (_label, data) => {
    mocks.info.mockResolvedValue({ data, error: null });

    await expect(updateProfileAction({}, profileForm('fan', AVATAR_PATH))).resolves.toEqual({
      errors: { avatar: '아바타 파일을 확인하지 못했습니다. 다시 업로드해주세요.' },
    });

    expect(mocks.download).not.toHaveBeenCalled();
    expect(mocks.updateProfileIdentity).not.toHaveBeenCalled();
    expect(mocks.rejectProfileAvatarClaim).toHaveBeenCalledWith({
      userId: USER_ID,
      path: AVATAR_PATH,
    });
    expect(mocks.cleanupProfileAvatar).toHaveBeenCalledWith({
      userId: USER_ID,
      path: AVATAR_PATH,
      stage: 'candidate',
    });
  });

  it.each([
    ['resolved info error', () => mocks.info.mockResolvedValue({
      data: null,
      error: { message: 'private info error' },
    })],
    ['info rejection', () => mocks.info.mockRejectedValue(new Error('private info rejection'))],
  ])('rejects and cleans the candidate after a %s', async (_label, arrange) => {
    arrange();

    await expect(updateProfileAction({}, profileForm('fan', AVATAR_PATH))).resolves.toEqual({
      errors: { avatar: '아바타 파일을 확인하지 못했습니다. 다시 업로드해주세요.' },
    });
    expect(mocks.rejectProfileAvatarClaim).toHaveBeenCalledWith({
      userId: USER_ID,
      path: AVATAR_PATH,
    });
    expect(mocks.cleanupProfileAvatar).toHaveBeenCalledWith({
      userId: USER_ID,
      path: AVATAR_PATH,
      stage: 'candidate',
    });
  });

  it.each([
    ['resolved download error', () => mocks.download.mockResolvedValue({
      data: null,
      error: { message: 'private download error' },
    })],
    ['download rejection', () => mocks.download.mockRejectedValue(
      new Error('private download rejection'),
    )],
    ['magic mismatch', () => mocks.download.mockResolvedValue({
      data: new Blob([new Uint8Array([0x00, 0x01, 0x02])], { type: 'image/png' }),
      error: null,
    })],
  ])('rejects and cleans the candidate after a %s', async (_label, arrange) => {
    arrange();

    await expect(updateProfileAction({}, profileForm('fan', AVATAR_PATH))).resolves.toEqual({
      errors: { avatar: '아바타 파일을 확인하지 못했습니다. 다시 업로드해주세요.' },
    });
    expect(mocks.updateProfileIdentity).not.toHaveBeenCalled();
    expect(mocks.rejectProfileAvatarClaim).toHaveBeenCalledWith({
      userId: USER_ID,
      path: AVATAR_PATH,
    });
    expect(mocks.cleanupProfileAvatar).toHaveBeenCalledWith({
      userId: USER_ID,
      path: AVATAR_PATH,
      stage: 'candidate',
    });
  });

  it('does not clean an invalid candidate when the DB cannot confirm rejection', async () => {
    mocks.info.mockResolvedValue({
      data: { contentType: 'image/png', size: 0 },
      error: null,
    });
    mocks.rejectProfileAvatarClaim.mockResolvedValue({ cleanupSafe: false });

    await expect(updateProfileAction({}, profileForm('fan', AVATAR_PATH))).resolves.toEqual({
      errors: { avatar: '아바타 파일을 확인하지 못했습니다. 다시 업로드해주세요.' },
    });

    expect(mocks.cleanupProfileAvatar).not.toHaveBeenCalled();
  });

  it('updates a nickname without Storage reads or avatar replacement', async () => {
    mocks.updateProfileIdentity.mockResolvedValue({ ok: true, previousAvatarPath: null });

    await expect(updateProfileAction({}, profileForm('  새 닉네임  '))).resolves.toEqual({
      message: '프로필을 저장했어요.',
    });

    expect(mocks.info).not.toHaveBeenCalled();
    expect(mocks.download).not.toHaveBeenCalled();
    expect(mocks.updateProfileIdentity).toHaveBeenCalledWith({
      userId: USER_ID,
      nickname: '새 닉네임',
      avatarPath: null,
      replaceAvatar: false,
    });
    expect(mocks.cleanupProfileAvatar).not.toHaveBeenCalled();
  });

  it('validates bytes before RPC, then cleans only the locked previous path', async () => {
    await expect(updateProfileAction({}, profileForm('fan', AVATAR_PATH))).resolves.toEqual({
      message: '프로필을 저장했어요.',
    });

    expect(mocks.info).toHaveBeenCalledWith(AVATAR_PATH);
    expect(mocks.download).toHaveBeenCalledWith(AVATAR_PATH);
    expect(mocks.updateProfileIdentity).toHaveBeenCalledWith({
      userId: USER_ID,
      nickname: 'fan',
      avatarPath: AVATAR_PATH,
      replaceAvatar: true,
    });
    expect(mocks.cleanupProfileAvatar).toHaveBeenCalledOnce();
    expect(mocks.cleanupProfileAvatar).toHaveBeenCalledWith({
      userId: USER_ID,
      path: PREVIOUS_AVATAR_PATH,
      stage: 'previous',
    });
    expect(mocks.info.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.download.mock.invocationCallOrder[0],
    );
    expect(mocks.download.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.updateProfileIdentity.mock.invocationCallOrder[0],
    );
    expect(mocks.updateProfileIdentity.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.cleanupProfileAvatar.mock.invocationCallOrder[0],
    );
    expect(mocks.upload).not.toHaveBeenCalled();
    expect(mocks.list).not.toHaveBeenCalled();
    expect(mocks.revalidatePath.mock.calls.map(([path]) => path)).toEqual([
      '/settings',
      '/',
      '/community',
      '/search',
    ]);
  });

  it('maps a known 23505 rejection and cleans its candidate exactly once', async () => {
    mocks.updateProfileIdentity.mockResolvedValue({
      ok: false,
      errorCode: '23505',
      cleanupSafe: true,
    });

    await expect(updateProfileAction({}, profileForm('taken', AVATAR_PATH))).resolves.toEqual({
      errors: { nickname: '이미 사용 중인 닉네임입니다.' },
    });
    expect(mocks.cleanupProfileAvatar).toHaveBeenCalledOnce();
    expect(mocks.cleanupProfileAvatar).toHaveBeenCalledWith({
      userId: USER_ID,
      path: AVATAR_PATH,
      stage: 'candidate',
    });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('maps an unknown RPC failure without deleting the candidate', async () => {
    mocks.updateProfileIdentity.mockResolvedValue({ ok: false, cleanupSafe: false });

    await expect(updateProfileAction({}, profileForm('fan', AVATAR_PATH))).resolves.toEqual({
      errors: { form: '프로필을 저장하지 못했습니다. 다시 시도해주세요.' },
    });
    expect(mocks.cleanupProfileAvatar).not.toHaveBeenCalled();
  });

  it('never cleans a replayed candidate even when the submitted nickname conflicts', async () => {
    mocks.updateProfileIdentity.mockResolvedValue({
      ok: false,
      errorCode: 'avatar_replayed',
      cleanupSafe: false,
    });

    await expect(updateProfileAction({}, profileForm('taken', AVATAR_PATH))).resolves.toEqual({
      errors: { form: '프로필을 저장하지 못했습니다. 다시 시도해주세요.' },
    });

    expect(mocks.cleanupProfileAvatar).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('does not clean a candidate when the profile helper unexpectedly rejects', async () => {
    mocks.updateProfileIdentity.mockRejectedValue(new Error('private transport failure'));

    await expect(updateProfileAction({}, profileForm('fan', AVATAR_PATH))).resolves.toEqual({
      errors: { form: '프로필을 저장하지 못했습니다. 다시 시도해주세요.' },
    });

    expect(mocks.cleanupProfileAvatar).not.toHaveBeenCalled();
  });

  it('preserves the intended result when cleanup unexpectedly rejects', async () => {
    mocks.info.mockResolvedValue({
      data: null,
      error: { message: 'private info error' },
    });
    mocks.cleanupProfileAvatar.mockRejectedValue(new Error('private cleanup rejection'));

    await expect(updateProfileAction({}, profileForm('fan', AVATAR_PATH))).resolves.toEqual({
      errors: { avatar: '아바타 파일을 확인하지 못했습니다. 다시 업로드해주세요.' },
    });
  });

  it('does not clean when the locked previous path is null or equals the candidate', async () => {
    mocks.updateProfileIdentity.mockResolvedValueOnce({
      ok: true,
      previousAvatarPath: null,
    });
    await updateProfileAction({}, profileForm('fan', AVATAR_PATH));

    mocks.cleanupProfileAvatar.mockClear();
    mocks.updateProfileIdentity.mockResolvedValueOnce({
      ok: true,
      previousAvatarPath: AVATAR_PATH,
    });
    await updateProfileAction({}, profileForm('fan', AVATAR_PATH));

    expect(mocks.cleanupProfileAvatar).not.toHaveBeenCalled();
  });
});

function residenceForm(code?: string) {
  const formData = new FormData();
  if (code !== undefined) formData.set('residenceCountry', code);
  return formData;
}

/* 거주 국가·지역 변경(2026-12-02). 해외 신분증 성인 인증의 국내 회원 판정이 이 값을 읽는다. */
describe('updateResidenceCountryAction', () => {
  it('rejects a missing or unknown country before auth or writes', async () => {
    for (const form of [residenceForm(), residenceForm(''), residenceForm('ZZ'), residenceForm('kr')]) {
      await expect(updateResidenceCountryAction({}, form)).resolves.toEqual({
        errors: { residenceCountry: '목록에서 거주 국가·지역을 선택해주세요.' },
      });
    }
    expect(mocks.getCurrentAuthState).not.toHaveBeenCalled();
    expect(mocks.dbUpdate).not.toHaveBeenCalled();
  });

  it('retains the config gate and login·onboarding redirects', async () => {
    mocks.getCurrentAuthState.mockResolvedValueOnce({ isConfigured: false, user: null, profile: null, isStaff: false });
    await expect(updateResidenceCountryAction({}, residenceForm('CN'))).resolves.toEqual({
      errors: { form: 'Supabase 환경변수를 설정한 뒤 설정을 변경할 수 있습니다.' },
    });
    mocks.getCurrentAuthState.mockResolvedValueOnce({ isConfigured: true, user: null, profile: null, isStaff: false });
    await expect(updateResidenceCountryAction({}, residenceForm('CN'))).rejects.toThrow('NEXT_REDIRECT:/login?next=%2Fsettings');
    mocks.getCurrentAuthState.mockResolvedValueOnce({
      isConfigured: true, user: { id: USER_ID, email: 'fan@icons.test' }, profile: null, isStaff: false,
    });
    await expect(updateResidenceCountryAction({}, residenceForm('CN'))).rejects.toThrow('NEXT_REDIRECT:/onboarding?next=%2Fsettings');
    expect(mocks.dbUpdate).not.toHaveBeenCalled();
  });

  it('writes only the chosen code to the signed-in member row and refreshes the adult verification screens', async () => {
    await expect(updateResidenceCountryAction({}, residenceForm(' CN '))).resolves.toEqual({ message: '거주 국가를 저장했어요.' });
    expect(mocks.dbUpdate).toHaveBeenCalledWith({ residence_country_code: 'CN' });
    expect(mocks.dbEq).toHaveBeenCalledWith('id', USER_ID);
    expect(mocks.revalidatePath.mock.calls.map(([path]) => path)).toEqual([
      '/settings',
      '/my/adult-verification',
      '/my/adult-verification/overseas',
    ]);
  });

  it('returns a safe form error when the row is not written', async () => {
    mocks.dbEq.mockReturnValueOnce({
      select: () => ({ single: async () => ({ data: null, error: { message: 'onboarding_residence_country_required' } }) }),
    });
    await expect(updateResidenceCountryAction({}, residenceForm('JP'))).resolves.toEqual({
      errors: { form: '거주 국가를 저장하지 못했습니다. 다시 시도해주세요.' },
    });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});

describe('updateMarketingConsentAction', () => {
  it('returns a disabled notice without writing when Supabase is not configured', async () => {
    mocks.getCurrentAuthState.mockResolvedValue({
      isConfigured: false,
      user: null,
      profile: null,
      isStaff: false,
    });

    await expect(updateMarketingConsentAction({}, marketingForm(true))).resolves.toEqual({
      errors: { form: 'Supabase 환경변수를 설정한 뒤 설정을 변경할 수 있습니다.' },
    });
    expect(mocks.dbUpdate).not.toHaveBeenCalled();
  });

  it('retains login and onboarding redirects', async () => {
    mocks.getCurrentAuthState.mockResolvedValueOnce({
      isConfigured: true,
      user: null,
      profile: null,
      isStaff: false,
    });
    await expect(updateMarketingConsentAction({}, marketingForm(true))).rejects.toThrow(
      'NEXT_REDIRECT:/login?next=%2Fsettings',
    );

    mocks.getCurrentAuthState.mockResolvedValueOnce({
      isConfigured: true,
      user: { id: USER_ID, email: 'fan@icons.test' },
      profile: null,
      isStaff: false,
    });
    await expect(updateMarketingConsentAction({}, marketingForm(true))).rejects.toThrow(
      'NEXT_REDIRECT:/onboarding?next=%2Fsettings',
    );
  });

  /* 10/14 회의 S4 — 수단별 선택을 원장 RPC 하나로 저장한다. terms·privacy와 파생값은 DB가 지킨다. */
  it('saves email and SMS choices through the channel consent RPC without touching required consents', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: null });
    const formData = marketingForm(true, false);
    formData.set('terms', 'off');
    formData.set('privacy', 'off');

    const result = await updateMarketingConsentAction({}, formData);
    expect(result.message).toMatch(/^엑스스퀘어 마케팅 정보 수신 설정을 저장했어요 · 이메일 수신 동의 · SMS 수신 거부 · \d{4}\. \d{1,2}\. \d{1,2}\. 처리$/);
    expect(mocks.rpc).toHaveBeenCalledWith('set_my_marketing_consents', {
      p_email: true, p_sms: false, p_notice_version: 'marketing-channels-v1', p_source: 'settings',
    });
    expect(mocks.dbUpdate).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/settings');
  });

  it('withdraws both channels when the checkboxes are absent', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: null });

    const result = await updateMarketingConsentAction({}, marketingForm(false));
    expect(result.message).toContain('이메일 수신 거부 · SMS 수신 거부');
    expect(mocks.rpc).toHaveBeenCalledWith('set_my_marketing_consents', expect.objectContaining({ p_email: false, p_sms: false }));
  });

  it('returns a safe form error when the consent RPC fails', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'private DB error' } });

    await expect(updateMarketingConsentAction({}, marketingForm(true))).resolves.toEqual({
      errors: { form: '설정을 저장하지 못했습니다. 다시 시도해주세요.' },
    });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  /* 정지 회원은 새로 동의할 수 없고 수신 거부는 언제든 할 수 있다 — DB가 새 동의만 account_suspended로 거절한다. */
  it('explains that a suspended account can withdraw but not newly agree', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'account_suspended' } });

    await expect(updateMarketingConsentAction({}, marketingForm(true))).resolves.toEqual({
      errors: { form: '정지된 계정은 마케팅 정보 수신에 새로 동의할 수 없어요. 수신 거부는 언제든 할 수 있어요.' },
    });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});

/* 1014-010 — 카카오톡 줄은 화면이 그렸을 때만 읽는다. 스위치가 켜졌으면 세 수단 v2로, 꺼졌으면 철회만 받는다. */
describe('updateMarketingConsentAction kakao channel', () => {
  const KAKAO_ENV = {
    ICONS_KAKAO_CHANNEL_ENABLED: 'true',
    KAKAO_CHANNEL_PUBLIC_ID: '_IconsTest',
    KAKAO_ADMIN_KEY: '0123456789abcdef0123456789abcdef',
  } as const;
  const original = Object.fromEntries(Object.keys(KAKAO_ENV).map((key) => [key, process.env[key]]));

  afterEach(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  function kakaoForm(kakao: boolean) {
    const data = marketingForm(false);
    data.set('marketingKakaoOffered', '1');
    if (kakao) data.set('marketingKakao', 'on');
    return data;
  }

  it('saves three channels through the v2 RPC while the kakao switch is on', async () => {
    Object.assign(process.env, KAKAO_ENV);
    mocks.rpc.mockResolvedValue({ data: null, error: null });

    const result = await updateMarketingConsentAction({}, kakaoForm(true));
    expect(mocks.rpc).toHaveBeenCalledWith('set_my_marketing_consents_v2', {
      p_email: false, p_sms: false, p_kakao: true, p_notice_version: 'marketing-channels-v2', p_source: 'settings',
    });
    expect(result.message).toContain('카카오톡 수신 동의');
  });

  it('accepts a kakao withdrawal but never a new kakao consent while the switch is off', async () => {
    for (const key of Object.keys(KAKAO_ENV)) delete process.env[key];
    mocks.rpc.mockResolvedValue({ data: null, error: null });

    await updateMarketingConsentAction({}, kakaoForm(false));
    expect(mocks.rpc).toHaveBeenLastCalledWith('set_my_marketing_consents_v2', expect.objectContaining({ p_kakao: false }));

    await updateMarketingConsentAction({}, kakaoForm(true));
    expect(mocks.rpc).toHaveBeenLastCalledWith('set_my_marketing_consents', {
      p_email: false, p_sms: false, p_notice_version: 'marketing-channels-v1', p_source: 'settings',
    });
  });

  /* 리뷰 F8 — 카카오톡 줄을 그린 저장의 처리 결과 고지는 고른 값이 아니라 저장 뒤 DB 상태를 따른다. */
  it('reports the saved state, not the submitted choice, after a kakao-row save', async () => {
    for (const key of Object.keys(KAKAO_ENV)) delete process.env[key];
    const agreed = { agreed: true, agreedAt: '2026-11-01T00:00:00.000Z', withdrawnAt: null, noticeVersion: 'marketing-channels-v2', source: 'settings' };
    const withdrawn = { agreed: false, agreedAt: null, withdrawnAt: '2026-11-01T00:00:00.000Z', noticeVersion: 'marketing-channels-v1', source: 'settings' };
    mocks.rpc.mockResolvedValue({
      data: { noticeVersion: 'marketing-channels-v1', marketing: true, email: withdrawn, sms: withdrawn, kakao: agreed },
      error: null,
    });

    /* 스위치 OFF라 새 카카오톡 동의(체크)는 버려지고 v1 저장이 된다 — 기존 카카오톡 동의는 DB에 그대로 남는다. */
    const result = await updateMarketingConsentAction({}, kakaoForm(true));
    expect(mocks.rpc).toHaveBeenLastCalledWith('set_my_marketing_consents', expect.objectContaining({ p_email: false, p_sms: false }));
    expect(result.message).toContain('이메일 수신 거부 · SMS 수신 거부 · 카카오톡 수신 동의');
    expect(result.message).not.toContain('알림함 마케팅 소식도 받지 않아요');
  });

  it('falls back to the submitted choice when the saved state is unreadable', async () => {
    Object.assign(process.env, KAKAO_ENV);
    mocks.rpc.mockResolvedValue({ data: { unexpected: true }, error: null });

    const result = await updateMarketingConsentAction({}, kakaoForm(false));
    expect(result.message).toContain('이메일 수신 거부 · SMS 수신 거부 · 카카오톡 수신 거부');
  });
});

/* 리뷰 F10 — 설정의 [친구 추가 쿠폰 받기]. 가입 수단과 무관하게 카카오 계정을 연결한 회원의 채널 관계를 다시 확인한다. */
describe('checkKakaoChannelRewardAction', () => {
  const KAKAO_ENV = {
    ICONS_KAKAO_CHANNEL_ENABLED: 'true',
    KAKAO_CHANNEL_PUBLIC_ID: '_IconsTest',
    KAKAO_ADMIN_KEY: '0123456789abcdef0123456789abcdef',
    ICONS_KAKAO_CHANNEL_COUPON_CODE: 'KAKAO-FRIEND',
  } as const;
  const original = Object.fromEntries(Object.keys(KAKAO_ENV).map((key) => [key, process.env[key]]));

  beforeEach(() => {
    Object.assign(process.env, KAKAO_ENV);
    mocks.syncKakaoReward.mockReset();
  });
  afterEach(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('rechecks the friendship as a settings grant and reports the grant', async () => {
    mocks.syncKakaoReward.mockResolvedValue('granted');

    await expect(checkKakaoChannelRewardAction()).resolves.toEqual({
      message: '카카오톡 채널 친구 추가 쿠폰을 쿠폰함에 넣었어요.',
    });
    expect(mocks.syncKakaoReward).toHaveBeenCalledWith({ userId: USER_ID, via: 'settings' });
  });

  it.each([
    ['already_granted', { message: '이미 친구 추가 쿠폰을 받았어요. 쿠폰함에서 확인해주세요.' }],
    ['not_friend', { errors: { form: '아직 엑스스퀘어 카카오톡 채널이 친구로 추가되지 않았어요. 채널을 추가한 뒤 다시 눌러주세요.' } }],
    ['no_kakao_identity', { errors: { form: '카카오 계정을 먼저 연결해주세요.' } }],
    ['relation_unknown', { errors: { form: '지금은 쿠폰을 확인할 수 없어요. 잠시 후 다시 시도해주세요.' } }],
  ])('explains the %s outcome', async (outcome, expected) => {
    mocks.syncKakaoReward.mockResolvedValue(outcome);

    await expect(checkKakaoChannelRewardAction()).resolves.toEqual(expected);
  });

  it('does nothing while the kakao channel switch is off', async () => {
    for (const key of Object.keys(KAKAO_ENV)) delete process.env[key];

    await expect(checkKakaoChannelRewardAction()).resolves.toEqual({
      errors: { form: '지금은 쿠폰을 확인할 수 없어요. 잠시 후 다시 시도해주세요.' },
    });
    expect(mocks.getCurrentAuthState).not.toHaveBeenCalled();
    expect(mocks.syncKakaoReward).not.toHaveBeenCalled();
  });

  it('keeps the settings sign-in and onboarding gates', async () => {
    mocks.getCurrentAuthState.mockResolvedValueOnce({ isConfigured: true, user: null, profile: null, isStaff: false });

    await expect(checkKakaoChannelRewardAction()).rejects.toThrow('NEXT_REDIRECT:/login?next=%2Fsettings');
    expect(mocks.syncKakaoReward).not.toHaveBeenCalled();
  });
});
