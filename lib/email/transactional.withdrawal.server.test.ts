import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import {
  sendMemberWithdrawalCompletedEmail,
  sendMemberWithdrawalRequestedEmail,
} from './transactional.server';

/*
 * 고객이 직접 신청한 회원 탈퇴의 접수·완료 안내 메일(ADR-0054). 두 발송 함수는 어떤 경우에도 던지지 않고(신청·처리 결과를 메일이
 * 뒤집지 않는다), 받는 주소가 없거나 환경이 없으면 보내지 않고 이유를 돌려주며, 멱등은 email_deliveries 클레임이 맡는다.
 */

const mocks = vi.hoisted(() => ({
  deliveryStatus: 'sent' as string | null,
  providerConfigured: true,
  rpc: vi.fn(),
  send: vi.fn(),
  serviceConfigured: true,
}));

vi.mock('../supabase/service', () => ({
  getServiceRoleConfig: () => ({ isConfigured: mocks.serviceConfigured }),
  createServiceClient: () => ({
    /* 클레임을 못 받은 발송의 상태는 서비스 전용 RPC로 읽는다. 테스트별 rpc 대역과 따로 mocks.deliveryStatus를 돌려준다. */
    rpc: (name: string, args?: Record<string, unknown>) => (name === 'service_email_delivery_status'
      ? Promise.resolve({ data: mocks.deliveryStatus, error: null })
      : mocks.rpc(name, args)),
    /* 운영과 같다: email_deliveries 테이블은 service role에도 revoke되어 있다(20260807130001). */
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: null, error: { code: '42501', message: 'permission denied' } }),
        }),
      }),
    }),
  }),
}));
vi.mock('./provider.server', () => ({
  getEmailProviderConfig: () => ({ isConfigured: mocks.providerConfigured }),
  sendTransactionalEmail: mocks.send,
}));

const REQUEST_KEY = '123e4567-e89b-42d3-a456-426614174000';
const USER_ID = '00000000-0000-4000-8000-000000001201';

let errorLog: Mock<Console['error']>;

const rpcNames = () => mocks.rpc.mock.calls.map(([name]) => name);
const rpcArgs = (name: string) => mocks.rpc.mock.calls.find(([called]) => called === name)?.[1];
const loggedLines = () => errorLog.mock.calls.map((call) => String(call[0]));

beforeEach(() => {
  vi.stubEnv('SITE_URL', 'https://example.test/');
  mocks.serviceConfigured = true;
  mocks.providerConfigured = true;
  mocks.deliveryStatus = 'sent';
  mocks.send.mockReset();
  mocks.send.mockResolvedValue({ status: 'sent' });
  mocks.rpc.mockReset();
  mocks.rpc.mockImplementation(async (name: string) => (name === 'claim_email_delivery' ? { data: true, error: null } : { data: null, error: null }));
  errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
  errorLog.mockClear();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('sendMemberWithdrawalRequestedEmail', () => {
  const input = (overrides: Partial<Parameters<typeof sendMemberWithdrawalRequestedEmail>[0]> = {}) => ({
    requestKey: REQUEST_KEY, recipient: 'fan@example.com', scheduledDate: '2027년 1월 1일', ...overrides,
  });

  it('신청 키마다 한 통: 클레임 → 발송 → 결과 기록 순서로 접수 안내를 보낸다', async () => {
    await expect(sendMemberWithdrawalRequestedEmail(input())).resolves.toEqual({ status: 'sent' });

    expect(rpcNames()).toEqual(['claim_email_delivery', 'complete_email_delivery']);
    expect(rpcArgs('claim_email_delivery')).toEqual({
      target_dedupe_key: `member_withdrawal_requested:${REQUEST_KEY}`,
      target_template: 'member_withdrawal_requested',
      target_recipient: 'fan@example.com',
      target_subject: '[엑스스퀘어] 회원 탈퇴 신청이 접수됐어요',
    });
    expect(rpcArgs('complete_email_delivery')).toEqual({
      target_dedupe_key: `member_withdrawal_requested:${REQUEST_KEY}`,
      target_status: 'sent',
      target_error: null,
    });
    expect(mocks.rpc.mock.invocationCallOrder[0]).toBeLessThan(mocks.send.mock.invocationCallOrder[0]);
    expect(mocks.send.mock.invocationCallOrder[0]).toBeLessThan(mocks.rpc.mock.invocationCallOrder[1]);
  });

  it('본문에는 처리 예정일과 사이트 주소(끝 슬래시 정리)의 탈퇴 화면 링크가 실린다', async () => {
    await sendMemberWithdrawalRequestedEmail(input());

    const sent = mocks.send.mock.calls[0][0] as { to: string; subject: string; text: string; html: string };
    expect(sent.to).toBe('fan@example.com');
    expect(sent.subject).toBe('[엑스스퀘어] 회원 탈퇴 신청이 접수됐어요');
    expect(sent.text).toContain('2027년 1월 1일에 탈퇴가 처리돼요');
    expect(sent.text).toContain('회원 탈퇴 화면: https://example.test/settings/delete-account');
    expect(sent.html).toContain('href="https://example.test/settings/delete-account"');
  });

  it('받는 주소의 앞뒤 공백은 걷는다', async () => {
    await sendMemberWithdrawalRequestedEmail(input({ recipient: '  fan@example.com  ' }));

    expect(rpcArgs('claim_email_delivery')).toMatchObject({ target_recipient: 'fan@example.com' });
    expect(mocks.send.mock.calls[0][0]).toMatchObject({ to: 'fan@example.com' });
  });

  it.each([
    ['null', null],
    ['빈 문자열', ''],
    ['공백뿐', '   '],
    ['@가 없는 값', 'not-an-email'],
  ])('받을 주소가 없으면(%s) 보내지도 기록하지도 않고 이유만 돌려준다 — 받는 사람 주소는 로그에 남기지 않는다', async (_label, recipient) => {
    await expect(sendMemberWithdrawalRequestedEmail(input({ recipient }))).resolves.toEqual({ status: 'skipped', reason: 'recipient_missing' });

    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
    expect(loggedLines()).toEqual([`[email] member withdrawal requested not sent (withdrawal-request:${REQUEST_KEY}): recipient_missing`]);
  });

  it('service role이 없으면 DB도 메일 공급자도 부르지 않고 건너뛴다', async () => {
    mocks.serviceConfigured = false;

    await expect(sendMemberWithdrawalRequestedEmail(input())).resolves.toEqual({ status: 'skipped', reason: 'service_role_not_configured' });
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('이미 보낸 신청 키는 다시 보내지 않고(정상 멱등이라 로그도 없다) 진행 중이면 그렇게 알린다', async () => {
    mocks.rpc.mockImplementation(async (name: string) => (name === 'claim_email_delivery' ? { data: false, error: null } : { data: null, error: null }));

    await expect(sendMemberWithdrawalRequestedEmail(input())).resolves.toEqual({ status: 'skipped', reason: 'already_delivered' });
    expect(mocks.send).not.toHaveBeenCalled();
    expect(loggedLines()).toEqual([]);

    mocks.deliveryStatus = 'pending';
    await expect(sendMemberWithdrawalRequestedEmail(input())).resolves.toEqual({ status: 'skipped', reason: 'delivery_in_progress' });
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('메일 공급자 오류는 던지지 않고 실패로 기록한다(알려진 코드만 남기고 원문은 공급자 실패로 접는다)', async () => {
    mocks.send.mockResolvedValueOnce({ status: 'failed', error: 'provider_http_503' });
    await expect(sendMemberWithdrawalRequestedEmail(input())).resolves.toEqual({ status: 'failed', error: 'provider_http_503' });
    expect(rpcArgs('complete_email_delivery')).toMatchObject({ target_status: 'failed', target_error: 'provider_http_503' });

    mocks.rpc.mockClear();
    mocks.send.mockResolvedValueOnce({ status: 'failed', error: 'secret detail from provider' });
    await expect(sendMemberWithdrawalRequestedEmail(input())).resolves.toEqual({ status: 'failed', error: 'provider_failure' });
    expect(rpcArgs('complete_email_delivery')).toMatchObject({ target_status: 'failed', target_error: 'provider_failure' });
    expect(JSON.stringify(mocks.rpc.mock.calls)).not.toContain('secret detail');
    expect(loggedLines().join('\n')).not.toContain('secret detail');
  });

  it('클레임 RPC가 실패해도 던지지 않는다 — 신청 결과를 메일이 뒤집지 않는다', async () => {
    mocks.rpc.mockImplementation(async () => ({ data: null, error: { message: 'private db detail' } }));

    await expect(sendMemberWithdrawalRequestedEmail(input())).resolves.toEqual({ status: 'failed', error: 'unexpected_email_failure' });
    expect(mocks.send).not.toHaveBeenCalled();
    expect(loggedLines().join('\n')).not.toContain('private db detail');
  });

  it('preview 배포에서 사이트 주소가 정해지지 않았으면 링크를 만들 수 없어 보내지 않고 던지지도 않는다', async () => {
    vi.stubEnv('VERCEL_ENV', 'preview');
    vi.stubEnv('SITE_URL', '');

    await expect(sendMemberWithdrawalRequestedEmail(input())).resolves.toEqual({ status: 'failed', error: 'unexpected_email_failure' });
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
  });
});

describe('sendMemberWithdrawalCompletedEmail', () => {
  const input = (overrides: Partial<Parameters<typeof sendMemberWithdrawalCompletedEmail>[0]> = {}) => ({
    userId: USER_ID, recipient: 'fan@example.com', processedDate: '2027년 1월 1일', ...overrides,
  });

  it('회원마다 한 통: 처리일과 남는 기록·재가입 제한을 알리고 링크는 싣지 않는다', async () => {
    await expect(sendMemberWithdrawalCompletedEmail(input())).resolves.toEqual({ status: 'sent' });

    expect(rpcNames()).toEqual(['claim_email_delivery', 'complete_email_delivery']);
    expect(rpcArgs('claim_email_delivery')).toEqual({
      target_dedupe_key: `member_withdrawal_completed:${USER_ID}`,
      target_template: 'member_withdrawal_completed',
      target_recipient: 'fan@example.com',
      target_subject: '[엑스스퀘어] 회원 탈퇴가 처리됐어요',
    });
    const sent = mocks.send.mock.calls[0][0] as { text: string; html: string };
    expect(sent.html).toContain('탈퇴 처리일 2027년 1월 1일');
    expect(sent.text).toContain('1년 동안은 같은 이메일 주소나 같은 소셜 로그인 계정으로 다시 가입할 수 없어요');
    expect(sent.text).not.toContain('http');
    expect(sent.html).not.toContain('<a ');
  });

  it('사이트 주소가 정해지지 않은 preview에서도 보낼 수 있다(링크가 없다)', async () => {
    vi.stubEnv('VERCEL_ENV', 'preview');
    vi.stubEnv('SITE_URL', '');

    await expect(sendMemberWithdrawalCompletedEmail(input())).resolves.toEqual({ status: 'sent' });
  });

  it.each([
    ['null', null],
    ['빈 문자열', ''],
    ['@가 없는 값', 'gone'],
  ])('받을 주소가 없으면(%s) 보내지 않고 이유를 돌려준다', async (_label, recipient) => {
    await expect(sendMemberWithdrawalCompletedEmail(input({ recipient }))).resolves.toEqual({ status: 'skipped', reason: 'recipient_missing' });

    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
    expect(loggedLines()).toEqual([`[email] member withdrawal completed not sent (withdrawal:${USER_ID}): recipient_missing`]);
  });

  it('service role이 없으면 건너뛴다(cron은 이를 실패로 세어 다음 실행에 다시 한다)', async () => {
    mocks.serviceConfigured = false;

    await expect(sendMemberWithdrawalCompletedEmail(input())).resolves.toEqual({ status: 'skipped', reason: 'service_role_not_configured' });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('이미 보낸 회원에게는 다시 보내지 않는다', async () => {
    mocks.rpc.mockImplementation(async (name: string) => (name === 'claim_email_delivery' ? { data: false, error: null } : { data: null, error: null }));

    await expect(sendMemberWithdrawalCompletedEmail(input())).resolves.toEqual({ status: 'skipped', reason: 'already_delivered' });
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('공급자 오류도 던지지 않고 실패로 돌려준다(cron이 다시 시도한다)', async () => {
    mocks.send.mockResolvedValueOnce({ status: 'failed', error: 'provider_network_error' });

    await expect(sendMemberWithdrawalCompletedEmail(input())).resolves.toEqual({ status: 'failed', error: 'provider_network_error' });
    expect(rpcArgs('complete_email_delivery')).toMatchObject({
      target_dedupe_key: `member_withdrawal_completed:${USER_ID}`, target_status: 'failed', target_error: 'provider_network_error',
    });
  });
});
