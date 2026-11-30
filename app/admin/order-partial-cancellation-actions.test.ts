import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  auth: vi.fn(), inspect: vi.fn(), reconcile: vi.fn(), create: vi.fn(), userRpc: vi.fn(), serviceRpc: vi.fn(), caller: vi.fn(), revalidate: vi.fn(),
}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }));
/*
 * 가드 자체(미로그인 이동·권한 판정)는 action-access.server.test.ts가 검증한다. 여기서는 직원 세션과 capability 구분만 흉내 낸다:
 * 세션의 capabilities에 요청한 capability가 없으면 거절하고, sales.manage는 sales.read를 포함한다(운영자 권한 모델과 같다).
 */
vi.mock('@/lib/admin/action-access.server', () => ({
  requireAdminActionAccess: async (_path: string, options: { capability?: string } = {}) => {
    const auth = await mocks.auth();
    if (!(auth?.isConfigured && auth.user && auth.isStaff)) return null;
    const have = new Set<string>(auth.capabilities ?? ['sales.manage']);
    if (have.has('sales.manage')) have.add('sales.read');
    return !options.capability || have.has(options.capability) ? auth : null;
  },
}));
vi.mock('@/lib/orders/partial-cancellation-orchestrator.server', () => ({
  inspectOrderPartialCancellationResolution: mocks.inspect, reconcileOrderPartialCancellation: mocks.reconcile,
}));
vi.mock('@/lib/admin/list-export-refund-transfers.server', () => ({ refundTransferExportCaller: mocks.caller }));
vi.mock('@/lib/supabase/server', () => ({ createClient: mocks.create }));
vi.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({ rpc: mocks.serviceRpc }) }));
import {
  loadOrderPartialCancellationAction, recordOrderPartialCancellationTransferAction, resolveOrderPartialCancellationAction, startOrderPartialCancellationAction,
} from './order-partial-cancellation-actions';

const ids = {
  orderId: 'b1910000-0000-4000-8000-000000000001', partialCancellationId: 'b1910000-0000-4000-8000-000000000002',
  actor: 'b1910000-0000-4000-8000-000000000003', session: 'b1910000-0000-4000-8000-000000000004',
};
const input = { orderId: ids.orderId, partialCancellationId: ids.partialCancellationId, reason: '상점관리자에서 취소 거래 확인' };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.auth.mockResolvedValue({ isConfigured: true, isStaff: true, user: { id: ids.actor } });
  mocks.create.mockResolvedValue({ rpc: mocks.userRpc });
  mocks.caller.mockResolvedValue({ actorId: ids.actor, sessionId: ids.session });
  mocks.serviceRpc.mockResolvedValue({ data: {}, error: null });
});

describe('결제확인필요 해소 서버 액션', () => {
  it('결제사 조회 결과 없이는 해소하지 않는다', async () => {
    mocks.inspect.mockResolvedValue({ ok: false, code: 'provider_unavailable' });
    const result = await resolveOrderPartialCancellationAction(input);
    expect(result.ok).toBe(false);
    expect(mocks.serviceRpc).not.toHaveBeenCalled();
    expect(mocks.userRpc).not.toHaveBeenCalled();
  });

  it('조회 중 예외가 나도 해소하지 않는다', async () => {
    mocks.inspect.mockRejectedValue(new Error('network'));
    expect((await resolveOrderPartialCancellationAction(input)).ok).toBe(false);
    expect(mocks.serviceRpc).not.toHaveBeenCalled();
  });

  it('운영자 권한이 없으면 조회도 하지 않는다', async () => {
    mocks.auth.mockResolvedValue({ isConfigured: true, isStaff: false, user: { id: ids.actor } });
    expect((await resolveOrderPartialCancellationAction(input)).ok).toBe(false);
    expect(mocks.inspect).not.toHaveBeenCalled();
    expect(mocks.serviceRpc).not.toHaveBeenCalled();
  });

  it('조회 결과(방법·잔액·거래 키)와 서버가 증명한 신원만 서비스 RPC로 넘기고 브라우저 세션 RPC는 쓰지 않는다', async () => {
    mocks.inspect.mockResolvedValue({ ok: true, resolution: 'already_canceled', observedBalance: 30500, transactionKey: 'TX-KEY-1' });
    const result = await resolveOrderPartialCancellationAction({ ...input, resolution: 'not_moved', observedBalance: 1 } as typeof input);
    expect(result.ok).toBe(true);
    expect(mocks.serviceRpc).toHaveBeenCalledWith('service_resolve_order_partial_cancellation', {
      p_id: ids.partialCancellationId, p_resolution: 'already_canceled', p_reason: input.reason, p_provider_transaction_key: 'TX-KEY-1',
      p_observed_balance: 30500, p_actor_id: ids.actor, p_session_id: ids.session,
    });
    expect(mocks.userRpc).not.toHaveBeenCalled();
  });

  it('돈이 움직이지 않은 건은 거래 키 없이 진행하지 않음으로 보낸다', async () => {
    mocks.inspect.mockResolvedValue({ ok: true, resolution: 'not_moved', observedBalance: 40000 });
    expect((await resolveOrderPartialCancellationAction(input)).ok).toBe(true);
    expect(mocks.serviceRpc).toHaveBeenCalledWith('service_resolve_order_partial_cancellation',
      expect.objectContaining({ p_resolution: 'not_moved', p_provider_transaction_key: null, p_observed_balance: 40000 }));
  });

  it('세션을 증명하지 못하면 서비스 RPC를 부르지 않는다', async () => {
    mocks.inspect.mockResolvedValue({ ok: true, resolution: 'not_moved', observedBalance: 40000 });
    mocks.caller.mockRejectedValue(new Error('no session'));
    expect((await resolveOrderPartialCancellationAction(input)).ok).toBe(false);
    expect(mocks.serviceRpc).not.toHaveBeenCalled();
  });

  it('DB가 거절하면 오류를 돌려준다', async () => {
    mocks.inspect.mockResolvedValue({ ok: true, resolution: 'not_moved', observedBalance: 40000 });
    mocks.serviceRpc.mockResolvedValue({ data: null, error: { code: '42501', message: 'bank_refund_permission_required' } });
    const result = await resolveOrderPartialCancellationAction(input);
    expect(result).toEqual({ ok: false, error: '송금 담당 권한이 필요합니다. 송금 권한이 있는 관리자 계정으로 로그인했는지 확인해주세요.' });
  });

  it('조회 전용(sales.read) 사용자는 처리 액션이 거절되고 읽기만 허용된다', async () => {
    mocks.auth.mockResolvedValue({ isConfigured: true, isStaff: true, user: { id: ids.actor }, capabilities: ['sales.read'] });
    mocks.inspect.mockResolvedValue({ ok: true, resolution: 'not_moved', observedBalance: 40000 });
    expect(await resolveOrderPartialCancellationAction(input)).toEqual({ ok: false, error: '판매 관리 권한이 없거나 로그인이 끝났습니다. 로그인한 계정을 확인하고, 권한이 없으면 계정 주매니저에게 요청해주세요.' });
    expect(await startOrderPartialCancellationAction({ orderId: ids.orderId } as never)).toEqual({ ok: false, error: '판매 관리 권한이 없거나 로그인이 끝났습니다. 로그인한 계정을 확인하고, 권한이 없으면 계정 주매니저에게 요청해주세요.' });
    expect(mocks.inspect).not.toHaveBeenCalled();
    expect(mocks.serviceRpc).not.toHaveBeenCalled();
    mocks.userRpc.mockResolvedValue({ data: null, error: { message: 'x' } });
    await loadOrderPartialCancellationAction(ids.orderId);
    expect(mocks.userRpc).toHaveBeenCalledWith('admin_order_partial_cancellation_context', { p_order_id: ids.orderId });
  });

  it('capability가 없는 사용자는 읽기도 거절된다', async () => {
    mocks.auth.mockResolvedValue({ isConfigured: true, isStaff: true, user: { id: ids.actor }, capabilities: ['cs.manage'] });
    /* 기록 읽기는 주문 조회 권한(sales.read)이다 — 판매 관리가 아니라 그 권한의 이름으로 말한다. */
    expect(await loadOrderPartialCancellationAction(ids.orderId)).toEqual({ ok: false, error: '주문 조회 권한이 없거나 로그인이 끝났습니다. 로그인한 계정을 확인하고, 권한이 없으면 계정 주매니저에게 요청해주세요.' });
    expect(mocks.userRpc).not.toHaveBeenCalled();
  });
});

/* 무통장 부분 취소의 송금 완료 기록. 송금 근거는 필수(사람이 확정하는 돈 이동의 증빙), 확인 메모는 받지 않아도 된다(2026-11-27). */
describe('송금 완료 기록 서버 액션', () => {
  const transfer = { orderId: ids.orderId, partialCancellationId: ids.partialCancellationId, evidence: '11/26 15:55 이체 완료', operationId: 'b1910000-0000-4000-8000-000000000005' };
  const RECORDED = '송금 완료를 기록했습니다. 구매자에게 알렸고 저장된 계좌번호는 30일 뒤 지웁니다.';

  it('확인 메모 없이 송금 근거만으로 기록하고 메모는 빈 글로 보낸다', async () => {
    mocks.userRpc.mockResolvedValue({ data: { state: 'completed', replayed: false }, error: null });
    expect(await recordOrderPartialCancellationTransferAction(transfer)).toEqual({ ok: true, value: RECORDED });
    expect(mocks.userRpc).toHaveBeenCalledExactlyOnceWith('admin_record_order_partial_cancellation_transfer', {
      p_id: ids.partialCancellationId, p_evidence: transfer.evidence, p_note: '', p_operation_id: transfer.operationId,
    });
    expect(mocks.revalidate).toHaveBeenCalledWith(`/admin/sales/orders/${ids.orderId}`);
    mocks.userRpc.mockClear();
    expect((await recordOrderPartialCancellationTransferAction({ ...transfer, note: null })).ok).toBe(true);
    expect(mocks.userRpc).toHaveBeenCalledWith('admin_record_order_partial_cancellation_transfer', expect.objectContaining({ p_note: '' }));
  });

  it('메모가 함께 오면 그대로 보낸다(메모를 적어 보내던 호출과 같다)', async () => {
    mocks.userRpc.mockResolvedValue({ data: { state: 'completed', replayed: false }, error: null });
    expect((await recordOrderPartialCancellationTransferAction({ ...transfer, note: '은행 앱 이체 내역으로 확인' })).ok).toBe(true);
    expect(mocks.userRpc).toHaveBeenCalledWith('admin_record_order_partial_cancellation_transfer', expect.objectContaining({ p_note: '은행 앱 이체 내역으로 확인' }));
  });

  it('송금 근거가 글이 아니면 DB에 묻지 않고, DB가 근거를 거절하면 송금 근거만 다시 적으라고 알린다', async () => {
    for (const bad of [{ ...transfer, evidence: undefined }, { ...transfer, note: 3 }, { ...transfer, operationId: 'x' }]) {
      expect(await recordOrderPartialCancellationTransferAction(bad)).toEqual({ ok: false, error: '송금 근거를 입력해주세요.' });
    }
    expect(mocks.userRpc).not.toHaveBeenCalled();
    mocks.userRpc.mockResolvedValue({ data: null, error: { code: '23514', message: 'partial_cancel_transfer_evidence_required' } });
    expect(await recordOrderPartialCancellationTransferAction({ ...transfer, evidence: 'x' })).toEqual({ ok: false, error: '송금 근거를 2~300자로 적어주세요.' });
  });

  it('판매 관리 권한이 없으면 기록하지 않는다', async () => {
    mocks.auth.mockResolvedValue({ isConfigured: true, isStaff: true, user: { id: ids.actor }, capabilities: ['sales.read'] });
    expect((await recordOrderPartialCancellationTransferAction(transfer)).ok).toBe(false);
    expect(mocks.userRpc).not.toHaveBeenCalled();
  });
});
