import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ access: vi.fn(), rpc: vi.fn(), revalidate: vi.fn(), context: vi.fn(), receipt: vi.fn() }));
vi.mock('@/lib/admin/action-access.server', () => ({ requireAdminActionAccess: mocks.access }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ rpc: mocks.rpc }) }));
vi.mock('@/lib/admin/order-address.server', () => ({ getOrderAddressContext: mocks.context, getOrderAddressReceipt: mocks.receipt }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }));
vi.mock('next/navigation', () => ({ unstable_rethrow: () => {} }));
import { changeOrderAddressAction, loadOrderAddressContextAction, readOrderAddressChangeAction } from './order-address-actions';
import { orderAddressRequestFixture as request, orderAddressReceiptFixture as receipt } from '@/lib/admin/order-address.fixture';
beforeEach(() => { vi.clearAllMocks(); mocks.access.mockResolvedValue(true); mocks.rpc.mockResolvedValue({ data: receipt, error: null }); });
describe('배송지 수정 서버 경계', () => {
  it('sales.manage를 먼저 확인하고 정확히 저장한 결과만 성공으로 돌려준다', async () => {
    expect(await changeOrderAddressAction(request)).toEqual({ receipt });
    expect(mocks.access).toHaveBeenCalledWith('/admin/sales/orders', { capability: 'sales.manage' });
    expect(mocks.rpc).toHaveBeenCalledWith('admin_change_order_address', { p_operation_id: request.id, p_order_id: request.orderId, p_expected_revision: 3, p_address: request.address, p_reason: request.reason, p_customer_agreed: true });
    expect(mocks.revalidate).toHaveBeenCalledWith(`/orders/${request.orderId}`);
    mocks.access.mockResolvedValue(false); mocks.rpc.mockClear();
    expect(await changeOrderAddressAction(request)).toHaveProperty('error'); expect(mocks.rpc).not.toHaveBeenCalled();
  });
  /* 변경 메모는 적지 않아도 된다(2026-11-27). 빈 글 그대로 보내고, DB가 빈 글로 돌려준 결과만 성공으로 본다. */
  it('변경 메모 없이도 저장하고 빈 글로 보낸다', async () => {
    const bare = { ...request, reason: '' };
    mocks.rpc.mockResolvedValue({ data: { ...receipt, reason: '' }, error: null });
    expect(await changeOrderAddressAction(bare)).toEqual({ receipt: { ...receipt, reason: '' } });
    expect(mocks.rpc).toHaveBeenCalledWith('admin_change_order_address', expect.objectContaining({ p_operation_id: request.id, p_reason: '', p_customer_agreed: true }));
    /* 보낸 메모와 다른 사유가 돌아오면 저장됐는지 모르는 것으로 본다. */
    mocks.rpc.mockResolvedValue({ data: receipt, error: null });
    expect(await changeOrderAddressAction(bare)).toMatchObject({ uncertain: true });
    /* 500자를 넘는 메모는 DB에 묻지 않는다. */
    mocks.rpc.mockClear();
    expect(await changeOrderAddressAction({ ...request, reason: 'x'.repeat(501) })).toEqual({ error: '변경 메모는 500자 안으로 적어 주세요.' });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('변경 경쟁은 입력 비교로 보내고 불확실한 전송·다른 본문 결과는 요청을 고정한다', async () => {
    mocks.rpc.mockResolvedValue({ error: { code: 'PT409' } }); expect(await changeOrderAddressAction(request)).toMatchObject({ conflict: true, uncertain: false });
    mocks.rpc.mockResolvedValue({ error: { code: '23505' } }); expect(await changeOrderAddressAction(request)).toMatchObject({ uncertain: true });
    mocks.rpc.mockRejectedValue(new Error('private connection')); expect(await changeOrderAddressAction(request)).toMatchObject({ uncertain: true });
    mocks.rpc.mockResolvedValue({ data: { ...receipt, address: { ...receipt.address, recipientName: '다른 수령자' } }, error: null });
    expect(await changeOrderAddressAction(request)).toMatchObject({ uncertain: true }); expect(mocks.revalidate).not.toHaveBeenCalled();
  });
  it('없음·읽기 실패·잘못된 식별자를 구분하고 내부 오류를 노출하지 않는다', async () => {
    mocks.receipt.mockResolvedValue(null); expect(await readOrderAddressChangeAction(request.id)).toEqual({ receipt: null });
    mocks.receipt.mockRejectedValue(new Error('private data')); expect(await readOrderAddressChangeAction(request.id)).toMatchObject({ uncertain: true });
    mocks.context.mockClear(); expect(await loadOrderAddressContextAction('invalid')).toHaveProperty('error'); expect(mocks.context).not.toHaveBeenCalled();
  });
});
