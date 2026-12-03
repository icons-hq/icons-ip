import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from './route';
import { ALIMTALK_TEMPLATES, ORDER_UPDATE_TEMPLATES, type OrderUpdateTemplate } from '@/lib/kakao/alimtalk/templates';

const { rpc, approved } = vi.hoisted(() => ({ rpc: vi.fn(), approved: vi.fn() }));
vi.mock('@/lib/kakao/alimtalk/template-review.server', () => ({ approvedOrderUpdates: approved }));
vi.mock('@/lib/supabase/service', () => ({ getServiceRoleConfig: () => ({ isConfigured: true }), createServiceClient: () => ({ rpc }) }));
vi.mock('@/lib/system-health/cron-run-recorder.server', () => ({ recordCronJobRun: async () => ({ incident: false }) }));
const request = (key = 'synthetic') => new Request('https://example.test/api/cron/kakao-order-updates', { headers: { Authorization: `Bearer ${key}` } });
const example = {
  deliveryId: '6c011111-1000-4000-8000-000000000003', claimToken: '6c011111-1000-4000-8000-000000000002',
  orderId: '6c011111-1000-4000-8000-000000000001', orderNumber: null, ok: true, recipientNo: '01000000001', itemNames: ['합성 키링'],
};
const fields: Record<OrderUpdateTemplate, Record<string, string>> = {
  claim_received: { 신청유형: '반품' }, claim_closed_zero: { 신청유형: '취소' },
  refund_completed: { 환불금액: '9,900', 처리내역: '계좌 환불 송금 완료' },
  dispatch_delayed: { 기존일정: '2026-12-01', 다음안내일: '2026-12-03' },
  dispatch_rescheduled: { 기존일정: '2026-12-01', 변경일정: '2026-12-05' },
  out_for_delivery: { 택배사: '한진택배', 송장번호: '000000000001' }, shipment_delivered: {},
};
beforeEach(() => {
  rpc.mockReset();
  approved.mockReset().mockImplementation(async config => ORDER_UPDATE_TEMPLATES.filter(key => config.templateCodes[key]));
  for (const [key, value] of Object.entries({
    CRON_SECRET: 'synthetic', VERCEL_ENV: 'preview', ICONS_KAKAO_ALIMTALK_ENABLED: 'true', NHN_ALIMTALK_APP_KEY: 'SyntheticKey123',
    NHN_ALIMTALK_SECRET_KEY: 'SyntheticSecret', NHN_ALIMTALK_SENDER_KEY: 'a'.repeat(40),
    NHN_ALIMTALK_ORDER_UPDATE_CODES: ORDER_UPDATE_TEMPLATES.map(k => ALIMTALK_TEMPLATES[k].suggestedCode).join(','),
  })) vi.stubEnv(key, value);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('거래 알림톡 발송 작업', () => {
  it('인증이 틀리면 번호 조회 전 거절한다', async () => {
    expect((await GET(request('wrong'))).status).toBe(401);
    expect(rpc).not.toHaveBeenCalled();
  });
  it('방침 미시행 운영에서는 등록 코드를 넣어도 추가 발송을 비활성화한다', async () => {
    vi.useFakeTimers().setSystemTime(new Date('2026-12-10T14:59:59Z'));
    vi.stubEnv('VERCEL_ENV', 'production');
    rpc.mockResolvedValue({ data: { jobs: [], skipped: 0, expired: 0 }, error: null });
    const safe = vi.fn(); vi.stubGlobal('fetch', safe);
    expect((await (await GET(request())).json()).disabled).toBe(true);
    expect(rpc).toHaveBeenCalledWith('service_claim_kakao_order_updates', { p_templates: [], p_limit: 50 });
    expect(safe).not.toHaveBeenCalled();
  });
  it('승인 조회를 복구할 때까지 기존 활성 목록과 발송 건을 보존한다', async () => {
    approved.mockRejectedValueOnce(new Error('kakao_template_review_unavailable'));
    expect((await GET(request())).status).toBe(503);
    expect(rpc).not.toHaveBeenCalled();
  });
  it.each(ORDER_UPDATE_TEMPLATES)('%s는 등록한 양식의 변수와 검증된 수신자 한 명만 전달한다', async template => {
    const code = ALIMTALK_TEMPLATES[template].suggestedCode;
    vi.stubEnv('NHN_ALIMTALK_ORDER_UPDATE_CODES', code);
    rpc.mockResolvedValueOnce({ data: { jobs: [{ ...example, template, fields: fields[template] }], skipped: 0, expired: 0 }, error: null })
      .mockResolvedValueOnce({ data: true, error: null });
    const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>().mockResolvedValue(Response.json({
      header: { isSuccessful: true, resultCode: 0 }, message: { requestId: 'mock-rcpt', sendResults: [{ resultCode: 0 }] },
    }));
    vi.stubGlobal('fetch', fetch);
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ accepted: 1, claimed: 1, failed: 0, unknown: 0 });
    expect(rpc.mock.calls[0][1].p_templates).toEqual([template]);
    const sent = JSON.parse(String(fetch.mock.calls[0][1].body));
    expect(sent).toMatchObject({ templateCode: code, recipientList: [{ recipientNo: example.recipientNo, resendParameter: { isResend: false } }] });
    expect(Object.keys(sent.recipientList[0].templateParameter).sort()).toEqual([...ALIMTALK_TEMPLATES[template].variables].sort());
    expect(rpc.mock.calls[1][1]).toMatchObject({ p_claim_token: example.claimToken, p_status: 'sent' });
  });
  it('필수 변수가 빠진 건은 전송하지 않고 결과 불명·기록 실패를 운영 상태에 표시한다', async () => {
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
    rpc.mockResolvedValueOnce({ data: { jobs: [{ ...example, template: 'refund_completed', fields: {} }], skipped: 0, expired: 1 }, error: null })
      .mockResolvedValueOnce({ data: false, error: null });
    const response = await GET(request());
    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body).toMatchObject({ failed: 1, unknown: 1, unrecorded: 1 });
    expect(JSON.stringify(body)).not.toContain(example.recipientNo);
    expect(fetch).not.toHaveBeenCalled();
  });
});
