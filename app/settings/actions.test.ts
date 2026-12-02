vi.mock('@/lib/account-goods-cleanup.server', () => ({ cleanupFencedGoodsAccount: vi.fn(async () => true) }));
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  checkKakaoChannelRewardAction,
  prepareProfileAvatarUploadAction,
  requestAccountDeletionAction,
  updateMarketingConsentAction,
  updateProfileAction,
  updateResidenceCountryAction,
} from './actions';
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
  storageFrom: vi.fn(),
  syncKakaoReward: vi.fn(),
  updateProfileIdentity: vi.fn(),
  upload: vi.fn(),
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
  mocks.storageFrom.mockReset();
  mocks.updateProfileIdentity.mockReset();
  mocks.upload.mockReset();

  mocks.getCurrentAuthState.mockResolvedValue(
    onboardedAuth({ terms: true, privacy: true, marketing: false }),
  );
  mocks.cleanupProfileAvatar.mockResolvedValue(undefined);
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

describe('requestAccountDeletionAction', () => {
  function deletionForm(confirmation: string, idempotencyKey: string) {
    const form = new FormData();
    form.set('confirmation', confirmation);
    form.set('idempotencyKey', idempotencyKey);
    return form;
  }

  it('rejects a mismatched irreversible confirmation before auth or RPC', async () => {
    await expect(requestAccountDeletionAction({}, deletionForm(
      '탈퇴',
      '123e4567-e89b-42d3-a456-426614174000',
    ))).resolves.toEqual({ error: '확인 문구를 정확히 입력해주세요.' });

    expect(mocks.getCurrentAuthState).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('submits only confirmation and an opaque idempotency key to the self-only RPC', async () => {
    mocks.rpc.mockResolvedValue({
      data: {
        status: 'processing',
        phase: 'awaiting_notification',
        nextAction: 'retry_later',
        blockers: [],
      },
      error: null,
    });

    await expect(requestAccountDeletionAction({}, deletionForm(
      '회원 탈퇴를 신청합니다',
      '123e4567-e89b-42d3-a456-426614174000',
    ))).resolves.toEqual({
      message: '탈퇴 신청을 접수했어요. 계정은 아직 삭제되지 않았습니다.',
      status: {
        status: 'processing',
        phase: 'awaiting_notification',
        nextAction: 'retry_later',
        blockers: [],
      },
    });

    expect(mocks.rpc).toHaveBeenCalledWith('request_my_account_deletion', {
      p_confirmation: '회원 탈퇴를 신청합니다',
      p_idempotency_key: '123e4567-e89b-42d3-a456-426614174000',
    });
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/settings');
  });

  it('keeps withdrawal available before onboarding is complete', async () => {
    mocks.getCurrentAuthState.mockResolvedValue({
      isConfigured: true,
      user: { id: USER_ID, email: 'pending@icons.test' },
      profile: null,
      isStaff: false,
    });
    mocks.rpc.mockResolvedValue({
      data: {
        status: 'processing',
        phase: 'awaiting_notification',
        nextAction: 'retry_later',
        blockers: [],
      },
      error: null,
    });

    await expect(requestAccountDeletionAction({}, deletionForm(
      '회원 탈퇴를 신청합니다',
      '123e4567-e89b-42d3-a456-426614174000',
    ))).resolves.toMatchObject({ status: { status: 'processing' } });
  });

  it('maps disabled and unknown database errors without reflecting provider details', async () => {
    mocks.rpc.mockResolvedValue({
      data: null,
      error: { message: 'account_deletion_not_available: private detail' },
    });

    await expect(requestAccountDeletionAction({}, deletionForm(
      '회원 탈퇴를 신청합니다',
      '123e4567-e89b-42d3-a456-426614174000',
    ))).resolves.toEqual({ error: '탈퇴 신청 기능을 준비 중입니다.' });

    mocks.rpc.mockResolvedValue({
      data: null,
      error: { message: 'account_deletion_reauthentication_required' },
    });
    await expect(requestAccountDeletionAction({}, deletionForm(
      '회원 탈퇴를 신청합니다',
      '123e4567-e89b-42d3-a456-426614174000',
    ))).resolves.toEqual({
      error: '보안을 위해 다시 로그인한 뒤 탈퇴를 신청해주세요.',
    });

    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'raw private failure' } });
    await expect(requestAccountDeletionAction({}, deletionForm(
      '회원 탈퇴를 신청합니다',
      '123e4567-e89b-42d3-a456-426614174000',
    ))).resolves.toEqual({ error: '탈퇴 신청을 접수하지 못했습니다. 다시 시도해주세요.' });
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
