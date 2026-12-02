import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const rpc = vi.fn();
  return {
    rpc,
    client: { rpc },
    record: vi.fn(),
    createServiceClient: vi.fn(),
    ban: vi.fn(),
    erase: vi.fn(),
    unlink: vi.fn(),
    completedEmail: vi.fn(),
    /** 호출 순서를 한 줄로 본다(RPC는 rpc:이름, 앱 쪽 단계는 이름만). */
    events: [] as string[],
  };
});

vi.mock('@/lib/system-health/cron-run-recorder.server', () => ({ recordCronJobRun: mocks.record }));
vi.mock('@/lib/supabase/service', () => ({ createServiceClient: mocks.createServiceClient }));
vi.mock('@/lib/admin/member-withdrawal.server', () => ({
  banWithdrawnMemberSignin: mocks.ban,
  eraseWithdrawnMemberAvatar: mocks.erase,
}));
vi.mock('@/lib/kakao/user-unlink.server', () => ({ unlinkKakaoUser: mocks.unlink }));
vi.mock('@/lib/email/transactional.server', () => ({ sendMemberWithdrawalCompletedEmail: mocks.completedEmail }));

import { GET } from './route';

const SECRET = 'TEST-cron';
const USER_A = '93942100-0000-4000-8000-000000000001';
const USER_B = '93942100-0000-4000-8000-000000000002';
const USER_C = '93942100-0000-4000-8000-000000000003';
const KAKAO_1 = '1234567890';
const KAKAO_2 = '1234567891';
/** 한국 시각으로 2027년 1월 1일인 처리 시각. */
const PROCESSED_AT = '2027-01-01T01:00:00.000Z';

/** 서로 다른 유효한 uuid n개. */
const uuids = (count: number) => Array.from({ length: count }, (_, index) => `93942100-0000-4000-8000-${String(index + 100).padStart(12, '0')}`);

const request = (token: string | null = SECRET) => new Request('https://example.test/api/cron/member-withdrawals', {
  headers: token === null ? {} : { authorization: `Bearer ${token}` },
});

function followup(overrides: Record<string, unknown> = {}) {
  return {
    userId: USER_A,
    basis: 'inquiry',
    processedAt: PROCESSED_AT,
    signinBlockPending: false,
    avatarErasePending: false,
    kakaoUserIds: [] as string[],
    completionNotice: null as string | null,
    ...overrides,
  };
}

type RpcHandler = (args: Record<string, unknown>) => { data: unknown; error: unknown } | undefined;

/** 기본은 모든 RPC가 성공한다. 이름별로 덮어써 실패·다른 응답을 만든다. */
function arrange(options: { due?: unknown; followups?: unknown; rpc?: Record<string, RpcHandler> } = {}) {
  const { due = [], followups = [], rpc = {} } = options;
  mocks.rpc.mockImplementation(async (name: string, args: Record<string, unknown> = {}) => {
    mocks.events.push(`rpc:${name}`);
    const custom = rpc[name]?.(args);
    if (custom) return custom;
    switch (name) {
      case 'service_list_due_member_withdrawals': return { data: due, error: null };
      case 'service_process_due_member_withdrawal': return { data: { status: 'processed', revokedSessions: 1 }, error: null };
      case 'service_member_withdrawal_followups': return { data: followups, error: null };
      case 'service_confirm_member_withdrawal_signin_block': return { data: true, error: null };
      case 'service_finish_member_withdrawal_kakao_unlink': return { data: true, error: null };
      case 'service_mark_member_withdrawal_completion_notice': return { data: true, error: null };
      default: throw new Error(`unexpected rpc ${name}`);
    }
  });
}

const rpcNames = () => mocks.rpc.mock.calls.map(([name]) => name);
const rpcCalls = (name: string) => mocks.rpc.mock.calls.filter(([called]) => called === name).map(([, args]) => args);
const rpcError = { data: null, error: { message: 'private db detail' } };

beforeEach(() => {
  vi.stubEnv('CRON_SECRET', SECRET);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  mocks.events.length = 0;
  mocks.record.mockReset().mockResolvedValue({ incident: false });
  mocks.rpc.mockReset();
  mocks.createServiceClient.mockReset().mockReturnValue(mocks.client);
  mocks.ban.mockReset().mockImplementation(async () => { mocks.events.push('ban'); return true; });
  mocks.erase.mockReset().mockImplementation(async () => { mocks.events.push('erase'); return true; });
  mocks.unlink.mockReset().mockImplementation(async (id: string) => { mocks.events.push(`unlink:${id}`); return { ok: true }; });
  mocks.completedEmail.mockReset().mockImplementation(async () => { mocks.events.push('email'); return { status: 'sent' }; });
  arrange();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('회원 탈퇴 cron 인증', () => {
  it.each([
    ['Authorization 헤더가 없음', null],
    ['비밀값이 다름', 'wrong'],
    ['앞부분만 같음', 'TEST-cro'],
    ['뒤에 글자가 더 붙음', 'TEST-cron-extra'],
    ['대소문자가 다름', 'test-cron'],
    ['빈 토큰', ''],
  ])('401이고 DB도 앱 쪽 후속도 건드리지 않는다: %s', async (_label, token) => {
    const response = await GET(request(token));

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ ok: false });
    expect(response.headers.get('cache-control')).toBe('private, no-store, max-age=0');
    expect(mocks.createServiceClient).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.ban).not.toHaveBeenCalled();
    expect(mocks.erase).not.toHaveBeenCalled();
    expect(mocks.unlink).not.toHaveBeenCalled();
    expect(mocks.completedEmail).not.toHaveBeenCalled();
  });

  it('Bearer 방식이 아니면 401이다', async () => {
    const response = await GET(new Request('https://example.test/api/cron/member-withdrawals', { headers: { authorization: `Basic ${SECRET}` } }));

    expect(response.status).toBe(401);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('서버에 CRON_SECRET이 없으면 어떤 토큰도 받지 않는다', async () => {
    vi.stubEnv('CRON_SECRET', '');

    expect((await GET(request(''))).status).toBe(401);
    expect((await GET(request('undefined'))).status).toBe(401);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});

describe('예정일이 지난 탈퇴 처리', () => {
  it('도래한 회원 목록을 10명까지 읽어 회원마다 따로 처리 RPC를 부른다', async () => {
    arrange({ due: [USER_A, USER_B] });

    const response = await GET(request());

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store, max-age=0');
    expect(await response.json()).toEqual({
      ok: true, processed: 2, waiting: 0, signinBlocked: 0, avatarsErased: 0, kakaoUnlinked: 0, notices: 0, failed: 0,
    });
    expect(rpcCalls('service_list_due_member_withdrawals')).toEqual([{ p_limit: 10 }]);
    expect(rpcCalls('service_process_due_member_withdrawal')).toEqual([{ p_user: USER_A }, { p_user: USER_B }]);
    expect(rpcCalls('service_member_withdrawal_followups')).toEqual([{ p_limit: 10 }]);
  });

  it('진행 중 거래가 남아 보류된 회원은 waiting이고 실패가 아니다. 처리할 것이 없는 응답은 세지 않는다', async () => {
    const statuses: Record<string, string> = { [USER_A]: 'processed', [USER_B]: 'blocked', [USER_C]: 'already_processed' };
    arrange({
      due: [USER_A, USER_B, USER_C, '93942100-0000-4000-8000-000000000004', '93942100-0000-4000-8000-000000000005'],
      rpc: {
        service_process_due_member_withdrawal: (args) => {
          const status = statuses[args.p_user as string] ?? (args.p_user === '93942100-0000-4000-8000-000000000004' ? 'not_due' : 'not_scheduled');
          return { data: { status, ...(status === 'blocked' ? { blockers: [{ code: 'active_order', count: 1, path: '/orders' }] } : {}) }, error: null };
        },
      },
    });

    const response = await GET(request());

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, processed: 1, waiting: 1, failed: 0 });
    expect(rpcCalls('service_process_due_member_withdrawal')).toHaveLength(5);
  });

  it('회원 한 명의 처리 RPC가 실패해도 나머지는 계속 처리하고 실패 수만 더해 503을 낸다(오류 원문은 응답에 없다)', async () => {
    arrange({
      due: [USER_A, USER_B, USER_C],
      rpc: { service_process_due_member_withdrawal: (args) => (args.p_user === USER_B ? rpcError : undefined) },
    });

    const response = await GET(request());
    const body = await response.json();

    expect(response.status).toBe(503);
    expect(body).toEqual({
      ok: false, processed: 2, waiting: 0, signinBlocked: 0, avatarsErased: 0, kakaoUnlinked: 0, notices: 0, failed: 1,
    });
    expect(JSON.stringify(body)).not.toContain('private');
    expect(rpcCalls('service_process_due_member_withdrawal')).toHaveLength(3);
    /* 처리 단계가 실패해도 이미 처리한 회원의 후속은 이어서 한다. */
    expect(rpcCalls('service_member_withdrawal_followups')).toHaveLength(1);
  });

  it('정확히 10명까지는 모두 처리한다(회원마다 Auth·Storage·카카오·메일을 차례로 부르므로 한 번에 10명)', async () => {
    arrange({ due: uuids(10) });

    const response = await GET(request());

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, processed: 10, failed: 0 });
    expect(rpcCalls('service_process_due_member_withdrawal')).toHaveLength(10);
  });

  it('DB가 처리 중 오류(status error)를 알리면 실패로 세지만 다음 회원은 계속 처리한다(코드는 응답에 싣지 않는다)', async () => {
    arrange({
      due: [USER_A, USER_B, USER_C],
      rpc: { service_process_due_member_withdrawal: (args) => (args.p_user === USER_A ? { data: { status: 'error', code: '40001' }, error: null } : undefined) },
    });

    const response = await GET(request());
    const body = await response.json();

    expect(response.status).toBe(503);
    expect(body).toMatchObject({ ok: false, processed: 2, waiting: 0, failed: 1 });
    expect(JSON.stringify(body)).not.toContain('40001');
    expect(rpcCalls('service_process_due_member_withdrawal')).toHaveLength(3);
  });

  it('응답에 status 문자열이 없으면 실패로 센다', async () => {
    arrange({
      due: [USER_A, USER_B],
      rpc: { service_process_due_member_withdrawal: (args) => ({ data: args.p_user === USER_A ? null : { status: 7 }, error: null }) },
    });

    const response = await GET(request());

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ processed: 0, failed: 2 });
  });

  it.each([
    ['목록 RPC 오류', { data: null, error: { message: 'private' } }],
    ['배열이 아닌 응답', { data: USER_A, error: null }],
    ['10명을 넘는 응답', { data: uuids(11), error: null }],
    ['uuid가 아닌 값이 섞인 응답', { data: [USER_A, 'not-a-uuid'], error: null }],
  ])('도래 목록을 믿을 수 없으면 아무 회원도 처리하지 않고 503이다: %s', async (_label, listed) => {
    arrange({ rpc: { service_list_due_member_withdrawals: () => listed } });

    const response = await GET(request());

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ ok: false });
    expect(rpcNames()).toEqual(['service_list_due_member_withdrawals']);
  });
});

describe('처리한 회원의 앱 쪽 후속', () => {
  it('후속 목록이 없으면 아무 것도 하지 않고 200이다', async () => {
    const response = await GET(request());

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true, processed: 0, waiting: 0, signinBlocked: 0, avatarsErased: 0, kakaoUnlinked: 0, notices: 0, failed: 0,
    });
    expect(mocks.ban).not.toHaveBeenCalled();
    expect(mocks.erase).not.toHaveBeenCalled();
    expect(mocks.unlink).not.toHaveBeenCalled();
    expect(mocks.completedEmail).not.toHaveBeenCalled();
  });

  it.each([
    ['목록 RPC 오류', { data: null, error: { message: 'private' } }],
    ['배열이 아닌 응답', { data: { userId: USER_A }, error: null }],
    ['10명을 넘는 응답', { data: Array.from({ length: 11 }, () => followup()), error: null }],
  ])('후속 목록을 믿을 수 없으면 503이다: %s', async (_label, listed) => {
    arrange({ rpc: { service_member_withdrawal_followups: () => listed } });

    const response = await GET(request());

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ ok: false });
    expect(mocks.ban).not.toHaveBeenCalled();
  });

  it('재로그인 차단: Auth ban을 건 뒤 DB 확인 RPC를 부른다', async () => {
    arrange({ followups: [followup({ signinBlockPending: true })] });

    const response = await GET(request());

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, signinBlocked: 1, failed: 0 });
    /* 이미 만든 service 클라이언트로 Auth 관리 API를 부른다. */
    expect(mocks.ban).toHaveBeenCalledWith(USER_A, mocks.client);
    expect(rpcCalls('service_confirm_member_withdrawal_signin_block')).toEqual([{ p_user: USER_A }]);
    expect(mocks.events.indexOf('ban')).toBeLessThan(mocks.events.indexOf('rpc:service_confirm_member_withdrawal_signin_block'));
  });

  it('Auth ban이 실패하면 DB 확인을 하지 않고 실패로 세어 다음 실행에 다시 한다', async () => {
    mocks.ban.mockResolvedValue(false);
    arrange({ followups: [followup({ signinBlockPending: true })] });

    const response = await GET(request());

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ ok: false, signinBlocked: 0, failed: 1 });
    expect(rpcCalls('service_confirm_member_withdrawal_signin_block')).toEqual([]);
  });

  it('DB가 차단을 확인하지 못하면(RPC 오류) 차단됨으로 세지 않는다', async () => {
    arrange({
      followups: [followup({ signinBlockPending: true })],
      rpc: { service_confirm_member_withdrawal_signin_block: () => rpcError },
    });

    const response = await GET(request());

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ signinBlocked: 0, failed: 1 });
  });

  it('차단이 이미 끝난 회원은 Auth를 다시 부르지 않는다', async () => {
    arrange({ followups: [followup({ signinBlockPending: false, avatarErasePending: true })] });

    await GET(request());

    expect(mocks.ban).not.toHaveBeenCalled();
    expect(rpcCalls('service_confirm_member_withdrawal_signin_block')).toEqual([]);
  });

  it('프로필 사진 삭제: service 경로(전용 RPC)로 지운다', async () => {
    arrange({ followups: [followup({ avatarErasePending: true })] });

    const response = await GET(request());

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, avatarsErased: 1, failed: 0 });
    expect(mocks.erase).toHaveBeenCalledTimes(1);
    expect(mocks.erase).toHaveBeenCalledWith(mocks.client, USER_A, undefined, 'service');
  });

  it('사진을 지우지 못하면 실패로 센다', async () => {
    mocks.erase.mockResolvedValue(false);
    arrange({ followups: [followup({ avatarErasePending: true })] });

    const response = await GET(request());

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ avatarsErased: 0, failed: 1 });
  });

  it('지울 사진이 없다고 표시된 회원은 Storage를 부르지 않는다', async () => {
    arrange({ followups: [followup({ avatarErasePending: false })] });

    await GET(request());

    expect(mocks.erase).not.toHaveBeenCalled();
  });

  describe('카카오 연결 끊기', () => {
    it('끊은 번호마다 성공을 DB에 알려 지우게 한다', async () => {
      arrange({ followups: [followup({ kakaoUserIds: [KAKAO_1, KAKAO_2] })] });

      const response = await GET(request());

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ ok: true, kakaoUnlinked: 2, failed: 0 });
      expect(mocks.unlink.mock.calls).toEqual([[KAKAO_1], [KAKAO_2]]);
      expect(rpcCalls('service_finish_member_withdrawal_kakao_unlink')).toEqual([
        { p_user: USER_A, p_provider_id: KAKAO_1, p_ok: true, p_error: null },
        { p_user: USER_A, p_provider_id: KAKAO_2, p_ok: true, p_error: null },
      ]);
    });

    it('카카오가 거절하면 실패 사유를 DB에 알리고(다음 시도를 미룬다) 실패로 센다', async () => {
      mocks.unlink.mockResolvedValue({ ok: false, reason: 'http_error', status: 401 });
      arrange({ followups: [followup({ kakaoUserIds: [KAKAO_1] })] });

      const response = await GET(request());

      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ ok: false, kakaoUnlinked: 0, failed: 1 });
      expect(rpcCalls('service_finish_member_withdrawal_kakao_unlink')).toEqual([
        { p_user: USER_A, p_provider_id: KAKAO_1, p_ok: false, p_error: 'http_error' },
      ]);
    });

    it('어드민 키가 없으면(unconfigured) 사유를 알리되 실패로 세지 않는다 — 환경 설정 전에는 cron을 흔들지 않는다', async () => {
      mocks.unlink.mockResolvedValue({ ok: false, reason: 'unconfigured' });
      arrange({ followups: [followup({ kakaoUserIds: [KAKAO_1] })] });

      const response = await GET(request());

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ ok: true, kakaoUnlinked: 0, failed: 0 });
      expect(rpcCalls('service_finish_member_withdrawal_kakao_unlink')).toEqual([
        { p_user: USER_A, p_provider_id: KAKAO_1, p_ok: false, p_error: 'unconfigured' },
      ]);
    });

    it('끊었는데 DB 기록이 실패하면 끊긴 것으로 세지 않고 실패로 센다', async () => {
      arrange({
        followups: [followup({ kakaoUserIds: [KAKAO_1] })],
        rpc: { service_finish_member_withdrawal_kakao_unlink: () => rpcError },
      });

      const response = await GET(request());

      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ kakaoUnlinked: 0, failed: 1 });
    });

    it('번호마다 따로 본다 — 하나가 실패해도 다음 번호를 끊는다', async () => {
      mocks.unlink.mockImplementation(async (id: string) => (id === KAKAO_1 ? { ok: false, reason: 'network_error' } : { ok: true }));
      arrange({ followups: [followup({ kakaoUserIds: [KAKAO_1, KAKAO_2] })] });

      const response = await GET(request());

      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ kakaoUnlinked: 1, failed: 1 });
      expect(rpcCalls('service_finish_member_withdrawal_kakao_unlink').map((args) => [args.p_provider_id, args.p_ok])).toEqual([
        [KAKAO_1, false], [KAKAO_2, true],
      ]);
    });
  });

  describe('완료 안내 메일(본인 신청 처리분)', () => {
    it('받을 주소가 있으면 KST 처리일로 보내고 보냈음을 DB에 표시한다', async () => {
      arrange({ followups: [followup({ basis: 'self', completionNotice: 'fan@example.test' })] });

      const response = await GET(request());

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ ok: true, notices: 1, failed: 0 });
      expect(mocks.completedEmail).toHaveBeenCalledTimes(1);
      expect(mocks.completedEmail).toHaveBeenCalledWith({ userId: USER_A, recipient: 'fan@example.test', processedDate: '2027년 1월 1일' });
      expect(rpcCalls('service_mark_member_withdrawal_completion_notice')).toEqual([{ p_user: USER_A }]);
    });

    it('UTC로는 전날이어도 한국 날짜로 적는다', async () => {
      arrange({ followups: [followup({ basis: 'self', completionNotice: 'fan@example.test', processedAt: '2026-12-31T15:30:00.000Z' })] });

      await GET(request());

      expect(mocks.completedEmail).toHaveBeenCalledWith(expect.objectContaining({ processedDate: '2027년 1월 1일' }));
    });

    it('받을 주소가 없으면(이메일이 이미 지워짐) 메일 없이 표시만 해 다시 보지 않는다', async () => {
      arrange({ followups: [followup({ basis: 'self', completionNotice: null })] });

      const response = await GET(request());

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ ok: true, notices: 0, failed: 0 });
      expect(mocks.completedEmail).not.toHaveBeenCalled();
      expect(rpcCalls('service_mark_member_withdrawal_completion_notice')).toEqual([{ p_user: USER_A }]);
    });

    it('이미 보낸 메일(skipped)은 다시 표시만 하고 보낸 건수에는 더하지 않는다', async () => {
      mocks.completedEmail.mockResolvedValue({ status: 'skipped', reason: 'already_delivered' });
      arrange({ followups: [followup({ basis: 'self', completionNotice: 'fan@example.test' })] });

      const response = await GET(request());

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ notices: 0, failed: 0 });
      expect(rpcCalls('service_mark_member_withdrawal_completion_notice')).toHaveLength(1);
    });

    it('이미 표시돼 있으면(RPC가 false) 보낸 건수에 더하지 않는다', async () => {
      arrange({
        followups: [followup({ basis: 'self', completionNotice: 'fan@example.test' })],
        rpc: { service_mark_member_withdrawal_completion_notice: () => ({ data: false, error: null }) },
      });

      const response = await GET(request());

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ notices: 0, failed: 0 });
    });

    it('발송이 실패하면 표시하지 않고 실패로 센다 — 이메일을 지우기 전까지 다음 실행에 다시 한다', async () => {
      mocks.completedEmail.mockResolvedValue({ status: 'failed', error: 'provider_http_500' });
      arrange({ followups: [followup({ basis: 'self', completionNotice: 'fan@example.test' })] });

      const response = await GET(request());

      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ ok: false, notices: 0, failed: 1 });
      expect(rpcCalls('service_mark_member_withdrawal_completion_notice')).toEqual([]);
    });

    /* 끝낸 것으로 보는 것은 보냈음·이미 보냈음·받을 주소 없음뿐이다. 나머지는 이메일을 지우는 3일 안에 다시 시도한다. */
    it.each([
      ['메일 환경(service role)이 없어 건너뜀', { status: 'skipped', reason: 'service_role_not_configured' }],
      ['다른 실행이 보내는 중', { status: 'skipped', reason: 'delivery_in_progress' }],
      ['모르는 건너뜀 사유', { status: 'skipped', reason: 'something_new' }],
    ])('표시하지 않고 실패로 센다: %s', async (_label, outcome) => {
      mocks.completedEmail.mockResolvedValue(outcome);
      arrange({ followups: [followup({ basis: 'self', completionNotice: 'fan@example.test' })] });

      const response = await GET(request());

      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ notices: 0, failed: 1 });
      expect(rpcCalls('service_mark_member_withdrawal_completion_notice')).toEqual([]);
    });

    it('메일 모듈이 받을 주소가 없다고 하면(recipient_missing) 끝난 것으로 표시한다', async () => {
      mocks.completedEmail.mockResolvedValue({ status: 'skipped', reason: 'recipient_missing' });
      arrange({ followups: [followup({ basis: 'self', completionNotice: 'not-an-email' })] });

      const response = await GET(request());

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ notices: 0, failed: 0 });
      expect(rpcCalls('service_mark_member_withdrawal_completion_notice')).toEqual([{ p_user: USER_A }]);
    });

    it('표시 RPC가 실패하면 실패로 센다', async () => {
      arrange({
        followups: [followup({ basis: 'self', completionNotice: 'fan@example.test' })],
        rpc: { service_mark_member_withdrawal_completion_notice: () => rpcError },
      });

      const response = await GET(request());

      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ notices: 0, failed: 1 });
    });

    it.each(['inquiry', 'kakao_unlink'])('본인 신청이 아닌 처리(%s)에는 완료 안내를 보내지도 표시하지도 않는다', async (basis) => {
      arrange({ followups: [followup({ basis, completionNotice: 'fan@example.test', avatarErasePending: true })] });

      const response = await GET(request());

      expect(response.status).toBe(200);
      expect(mocks.completedEmail).not.toHaveBeenCalled();
      expect(rpcCalls('service_mark_member_withdrawal_completion_notice')).toEqual([]);
    });
  });

  it('한 회원의 후속은 차단 → 사진 삭제 → 카카오 끊기 → 완료 메일 순서로 이어진다', async () => {
    arrange({
      due: [USER_A],
      followups: [followup({
        basis: 'self', signinBlockPending: true, avatarErasePending: true, kakaoUserIds: [KAKAO_1], completionNotice: 'fan@example.test',
      })],
    });

    const response = await GET(request());

    expect(await response.json()).toEqual({
      ok: true, processed: 1, waiting: 0, signinBlocked: 1, avatarsErased: 1, kakaoUnlinked: 1, notices: 1, failed: 0,
    });
    expect(mocks.events).toEqual([
      'rpc:service_list_due_member_withdrawals',
      'rpc:service_process_due_member_withdrawal',
      'rpc:service_member_withdrawal_followups',
      'ban',
      'rpc:service_confirm_member_withdrawal_signin_block',
      'erase',
      `unlink:${KAKAO_1}`,
      'rpc:service_finish_member_withdrawal_kakao_unlink',
      'email',
      'rpc:service_mark_member_withdrawal_completion_notice',
    ]);
  });

  it('회원마다 따로 본다 — 한 회원의 단계가 실패해도 다른 회원의 후속은 모두 마친다', async () => {
    mocks.ban.mockImplementation(async (id: string) => id !== USER_A);
    arrange({
      followups: [
        followup({ userId: USER_A, signinBlockPending: true, avatarErasePending: true }),
        followup({ userId: USER_B, basis: 'self', signinBlockPending: true, kakaoUserIds: [KAKAO_1], completionNotice: 'b@example.test' }),
      ],
    });

    const response = await GET(request());

    expect(response.status).toBe(503);
    /* A는 차단이 실패(1)했지만 사진은 지웠고, B는 차단·카카오·메일을 모두 끝냈다. */
    expect(await response.json()).toEqual({
      ok: false, processed: 0, waiting: 0, signinBlocked: 1, avatarsErased: 1, kakaoUnlinked: 1, notices: 1, failed: 1,
    });
    expect(rpcCalls('service_confirm_member_withdrawal_signin_block')).toEqual([{ p_user: USER_B }]);
    expect(mocks.completedEmail).toHaveBeenCalledWith(expect.objectContaining({ userId: USER_B }));
  });

  it('모양이 어긋난 후속 줄은 실패로 세고 건너뛴다(그 줄의 단계는 아무 것도 하지 않는다)', async () => {
    arrange({
      followups: [
        null,
        'garbage',
        followup({ userId: 'not-a-uuid', signinBlockPending: true }),
        followup({ signinBlockPending: 'yes' }),
        followup({ kakaoUserIds: [1] }),
        followup({ completionNotice: 7 }),
        { ...followup(), basis: undefined },
        followup({ userId: USER_C, avatarErasePending: true }),
      ],
    });

    const response = await GET(request());

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ ok: false, avatarsErased: 1, failed: 7 });
    expect(mocks.ban).not.toHaveBeenCalled();
    expect(mocks.unlink).not.toHaveBeenCalled();
    expect(mocks.erase).toHaveBeenCalledTimes(1);
    expect(mocks.erase).toHaveBeenCalledWith(mocks.client, USER_C, undefined, 'service');
  });
});

describe('실패 응답', () => {
  it('어느 단계든 실패가 있으면 503이고 응답에는 건수만 담는다(회원 id·오류 원문 없음)', async () => {
    mocks.erase.mockResolvedValue(false);
    arrange({
      due: [USER_A],
      followups: [followup({ avatarErasePending: true })],
      rpc: { service_process_due_member_withdrawal: () => rpcError },
    });

    const response = await GET(request());
    const text = await response.text();

    expect(response.status).toBe(503);
    expect(response.headers.get('cache-control')).toBe('private, no-store, max-age=0');
    expect(JSON.parse(text)).toEqual({
      ok: false, processed: 0, waiting: 0, signinBlocked: 0, avatarsErased: 0, kakaoUnlinked: 0, notices: 0, failed: 2,
    });
    expect(text).not.toContain(USER_A);
    expect(text).not.toContain('private');
  });

  it('service role 클라이언트를 만들 수 없으면 503이다', async () => {
    mocks.createServiceClient.mockImplementation(() => { throw new Error('Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY'); });

    const response = await GET(request());

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ ok: false });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('예상하지 못한 예외도 503으로 접는다', async () => {
    mocks.rpc.mockImplementation(async () => { throw new Error('socket hang up'); });

    const response = await GET(request());

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ ok: false });
  });
});

/* 시스템 상태 화면의 '자동 작업' 기록(OPS-039). 5xx는 실패로 남고 응답 본문의 건수가 상세가 된다. */
describe('실행 기록', () => {
  it('성공한 실행은 회원 탈퇴 작업의 성공으로 남긴다', async () => {
    await GET(request());

    expect(mocks.record).toHaveBeenCalledTimes(1);
    expect(mocks.record).toHaveBeenCalledWith(expect.objectContaining({
      job: 'member-withdrawals', intervalMinutes: 10, ok: true, statusCode: 200, errorCode: null,
    }));
  });

  it('일부 실패한 실행은 실패로 남기고 상세에는 건수만 싣는다', async () => {
    mocks.erase.mockResolvedValue(false);
    arrange({ followups: [followup({ avatarErasePending: true })] });

    await GET(request());

    expect(mocks.record).toHaveBeenCalledWith(expect.objectContaining({
      job: 'member-withdrawals',
      ok: false,
      statusCode: 503,
      errorCode: 'unhealthy_result',
      detail: { processed: 0, waiting: 0, signinBlocked: 0, avatarsErased: 0, kakaoUnlinked: 0, notices: 0, failed: 1 },
    }));
  });

  it('목록을 읽지 못한 예외는 오류 코드로만 남긴다', async () => {
    arrange({ rpc: { service_list_due_member_withdrawals: () => rpcError } });

    await GET(request());

    expect(mocks.record).toHaveBeenCalledWith(expect.objectContaining({
      job: 'member-withdrawals', ok: false, statusCode: 503, errorCode: 'member_withdrawal_due_list_failed',
    }));
  });

  it('인증에 실패한 요청은 기록을 열지 않는다', async () => {
    await GET(request('wrong'));

    expect(mocks.record).not.toHaveBeenCalled();
  });
});
