import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  auth: vi.fn(), inspect: vi.fn(), create: vi.fn(), userRpc: vi.fn(), serviceRpc: vi.fn(), caller: vi.fn(), revalidate: vi.fn(),
}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }));
/* 가드 자체는 action-access.server.test.ts가 본다. 여기서는 직원 세션과 sales.manage만 흉내 낸다. */
vi.mock('@/lib/admin/action-access.server', () => ({
  requireAdminActionAccess: async (_path: string, options: { capability?: string } = {}) => {
    const auth = await mocks.auth();
    if (!(auth?.isConfigured && auth.user && auth.isStaff)) return null;
    const have = new Set<string>(auth.capabilities ?? ['sales.manage']);
    return !options.capability || have.has(options.capability) ? auth : null;
  },
}));
vi.mock('@/lib/orders/claim-outside-refund.server', () => ({ inspectClaimOutsideRefund: mocks.inspect }));
vi.mock('@/lib/admin/list-export-refund-transfers.server', () => ({ refundTransferExportCaller: mocks.caller }));
vi.mock('@/lib/supabase/server', () => ({ createClient: mocks.create }));
vi.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({ rpc: mocks.serviceRpc }) }));
import { completeClaimOutsideRefundAction } from './claim-outside-refund-actions';
import { kstDateString } from '@/lib/admin/claim-outside-refund';

const ids = {
  claimId: 'c5510000-0000-4000-8000-000000000001', orderId: 'c5510000-0000-4000-8000-000000000002',
  actor: 'c5510000-0000-4000-8000-000000000003', session: 'c5510000-0000-4000-8000-000000000004',
};
const today = kstDateString(new Date());
const input = { claimId: ids.claimId, orderId: ids.orderId, channel: 'alipay', transferredOn: today, evidence: '  알리페이 1,560위안 송금, 거래번호 2026120300001 ' };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.auth.mockResolvedValue({ isConfigured: true, isStaff: true, user: { id: ids.actor } });
  mocks.create.mockResolvedValue({ rpc: mocks.userRpc });
  mocks.caller.mockResolvedValue({ actorId: ids.actor, sessionId: ids.session });
  mocks.inspect.mockResolvedValue({ ok: true, amount: 330500, observedStatus: 'DONE', observedBalance: 330500 });
  mocks.serviceRpc.mockResolvedValue({ data: { state: 'completed', replayed: false, orderId: ids.orderId, amount: 330500 }, error: null });
});

describe('결제사 밖 환불로 취소 완료 서버 액션', () => {
  it('토스 조회값과 서버가 증명한 신원만 서비스 RPC로 넘기고, 브라우저 세션 RPC는 쓰지 않는다', async () => {
    const result = await completeClaimOutsideRefundAction({ ...input, observedBalance: 1 } as typeof input);
    expect(result).toEqual({ ok: true, message: expect.stringContaining('알리페이 환불을 기록하고 취소를 끝냈습니다') });
    expect(mocks.inspect).toHaveBeenCalledWith(ids.claimId);
    expect(mocks.serviceRpc).toHaveBeenCalledWith('service_complete_order_claim_outside_refund', {
      p_claim_id: ids.claimId, p_channel: 'alipay', p_transferred_on: today, p_evidence: '알리페이 1,560위안 송금, 거래번호 2026120300001',
      p_observed_status: 'DONE', p_observed_balance: 330500, p_actor_id: ids.actor, p_session_id: ids.session,
    });
    expect(mocks.userRpc).not.toHaveBeenCalled();
    expect(mocks.revalidate).toHaveBeenCalledWith(`/admin/sales/claims/cancels/${ids.claimId}`);
    expect(mocks.revalidate).toHaveBeenCalledWith(`/orders/${ids.orderId}`);
  });

  it('토스에서 이미 환불이 움직였거나 조회하지 못하면 기록하지 않는다', async () => {
    for (const code of ['outside_refund_provider_moved', 'provider_unavailable', 'outside_refund_claim_not_needs_review']) {
      mocks.inspect.mockResolvedValueOnce({ ok: false, code });
      const result = await completeClaimOutsideRefundAction(input);
      expect(result.ok).toBe(false);
    }
    expect(mocks.serviceRpc).not.toHaveBeenCalled();
    const moved = await (mocks.inspect.mockResolvedValueOnce({ ok: false, code: 'outside_refund_provider_moved' }), completeClaimOutsideRefundAction(input));
    expect(moved).toEqual({ ok: false, error: expect.stringContaining('토스에서 이 결제가 이미 일부 또는 전부 환불됐습니다') });
  });

  it('권한이 없거나 입력이 틀리면 토스 조회도 하지 않는다', async () => {
    mocks.auth.mockResolvedValueOnce({ isConfigured: true, isStaff: true, capabilities: ['sales.read'], user: { id: ids.actor } });
    expect((await completeClaimOutsideRefundAction(input)).ok).toBe(false);
    for (const bad of [
      { ...input, channel: 'paypal' },
      { ...input, transferredOn: '2999-01-01' },
      { ...input, transferredOn: '12/28' },
      { ...input, evidence: '송금' },
      { ...input, evidence: `알리페이 송금\n거래번호` },
      { ...input, claimId: 'not-a-uuid' },
    ]) {
      expect((await completeClaimOutsideRefundAction(bad)).ok).toBe(false);
    }
    expect(mocks.inspect).not.toHaveBeenCalled();
    expect(mocks.serviceRpc).not.toHaveBeenCalled();
  });

  it('DB가 코드를 붙여 거절하면 기록하지 않았다고 확정해 알린다(모르는 사유도 다시 누르게 하지 않는다)', async () => {
    mocks.serviceRpc.mockResolvedValueOnce({ data: null, error: { code: '42501', message: 'outside_refund_permission_required' } });
    expect(await completeClaimOutsideRefundAction(input)).toEqual({ ok: false, error: expect.stringContaining('결제 담당 권한') });
    mocks.serviceRpc.mockResolvedValueOnce({ data: null, error: { code: '23514', message: 'outside_refund_payment_unsupported' } });
    expect(await completeClaimOutsideRefundAction(input)).toEqual({ ok: false, error: expect.stringContaining('에스크로가 아닌 토스 가상계좌') });
    mocks.serviceRpc.mockResolvedValueOnce({ data: null, error: { code: 'P0001', message: 'order not cancelable' } });
    expect(await completeClaimOutsideRefundAction(input)).toEqual({ ok: false, error: expect.stringContaining('기록하지 않았습니다') });
  });

  it('응답을 받지 못하면 기록 여부를 모른다고 알린다(같은 내용으로만 다시 확인)', async () => {
    mocks.serviceRpc.mockRejectedValueOnce(new Error('network'));
    expect(await completeClaimOutsideRefundAction(input)).toEqual({ ok: false, error: expect.any(String), uncertain: true });
    // supabase-js는 연결 실패를 던지지 않고 코드 없는 error로 돌려준다.
    mocks.serviceRpc.mockResolvedValueOnce({ data: null, error: { code: '', message: 'TypeError: fetch failed' } });
    expect((await completeClaimOutsideRefundAction(input)) as { uncertain?: boolean }).toMatchObject({ ok: false, uncertain: true });
    mocks.serviceRpc.mockResolvedValueOnce({ data: { state: 'odd' }, error: null });
    expect((await completeClaimOutsideRefundAction(input)) as { uncertain?: boolean }).toMatchObject({ ok: false, uncertain: true });
  });

  it('이미 같은 기록으로 끝난 요청은 성공으로, 다른 길로 끝난 요청은 이중 지급 경고로 알린다', async () => {
    mocks.inspect.mockResolvedValueOnce({ ok: false, code: 'outside_refund_already_recorded' });
    expect(await completeClaimOutsideRefundAction(input)).toEqual({ ok: true, message: expect.stringContaining('이미 결제사 밖 환불로 끝난 요청') });
    mocks.inspect.mockResolvedValueOnce({ ok: false, code: 'outside_refund_completed_otherwise' });
    expect(await completeClaimOutsideRefundAction(input)).toEqual({ ok: false, error: expect.stringContaining('두 번 환불') });
    mocks.serviceRpc.mockResolvedValueOnce({ data: { state: 'completed', replayed: true }, error: null });
    expect(await completeClaimOutsideRefundAction(input)).toEqual({ ok: true, message: expect.stringContaining('이미 결제사 밖 환불로 끝난 요청') });
    expect(mocks.serviceRpc).toHaveBeenCalledTimes(1);
  });

  it('로그인 세션을 증명하지 못하면 기록하지 않는다', async () => {
    mocks.caller.mockRejectedValueOnce(new Error('auth'));
    expect(await completeClaimOutsideRefundAction(input)).toEqual({ ok: false, error: expect.stringContaining('다시 로그인') });
    expect(mocks.serviceRpc).not.toHaveBeenCalled();
  });
});
