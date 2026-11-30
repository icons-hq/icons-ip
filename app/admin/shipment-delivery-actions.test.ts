import { legacyOperatorAccessFixture } from '@/lib/admin/access.test-fixtures';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ auth: vi.fn(), rpc: vi.fn(), revalidate: vi.fn() }));
vi.mock('@/lib/auth/admin', () => ({ getCurrentAdminAuthState: mocks.auth }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ rpc: mocks.rpc }) }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }));
vi.mock('next/navigation', () => ({ unstable_rethrow: vi.fn() }));
import { recordShipmentDeliveryAction, saveDeliveryPolicyAction, selectShipmentDeliveryMethodAction } from './shipment-delivery-actions';
const shipmentId = '00000000-0000-4000-8000-000000000001';
const operationId = '00000000-0000-4000-8000-000000000002';
function receipt() {
  const form = new FormData();
  for (const [key, value] of Object.entries({ shipmentId, operationId, kind: 'pickup_receive', updatedAt: '2026-09-10T09:00:00.123456Z',
    operatorName: '인계 담당', occurredAt: '2026-09-10T18:30', recipientKind: 'self', receiptReference: '수령 기록 1', receiptCode: '1234-ABCD-5678' })) form.set(key, value);
  return form;
}
beforeEach(() => { vi.resetAllMocks(); mocks.auth.mockResolvedValue({ operatorAccess: legacyOperatorAccessFixture(), isConfigured: true, user: { id: 'staff' }, role: 'staff', isStaff: true }); });
describe('delivery method server actions', () => {
  it('requires admin for operating policy changes but allows staff receipt evidence', async () => {
    expect(await saveDeliveryPolicyAction(new FormData())).toMatchObject({ ok: false }); expect(mocks.rpc).not.toHaveBeenCalled();
    mocks.rpc.mockResolvedValue({ data: { ok: true, replayed: false }, error: null });
    expect(await recordShipmentDeliveryAction(receipt())).toMatchObject({ ok: true });
    expect(mocks.rpc).toHaveBeenCalledWith('admin_record_shipment_delivery', expect.objectContaining({ p_operation_id: operationId,
      p_expected_updated_at: '2026-09-10T09:00:00.123456Z', p_receipt_code: '1234ABCD5678',
      p_evidence: { operatorName: '인계 담당', occurredAt: '2026-09-10T09:30:00.000Z', recipientKind: 'self', receiptReference: '수령 기록 1' } }));
  });
  it('배송 방식은 글 없이도 바꾸고, 두 글의 자리는 빈 글로 보낸다 — 새 배송비는 보내지 않는다', async () => {
    const form = new FormData();
    for (const [key, value] of Object.entries({ shipmentId, operationId, method: 'parcel', policyId: '', updatedAt: '2026-09-10T09:00:00Z' })) form.set(key, value);
    mocks.rpc.mockResolvedValue({ data: { ok: true }, error: null });
    expect(await selectShipmentDeliveryMethodAction(form)).toEqual({ ok: true, message: '배송 방식을 바꿨습니다.' });
    /* 글 인자는 null이 아니라 ''다. DB가 두 키를 ''로 남겨야 고객 주문 화면의 '고객 요청으로 배송 방식을 변경…' 문구가 유지된다. */
    expect(mocks.rpc.mock.calls[0][1]).toMatchObject({ p_policy_id: null, p_fee_unchanged: true, p_customer_request_reference: '', p_fee_consent_reference: '' });
    expect(mocks.rpc.mock.calls[0][1]).not.toHaveProperty('shippingFee');
  });
  it('적은 고객 요청 내용은 앞뒤 공백을 떼어 보내고 이력에 남았다고 알린다. 2,000자를 넘으면 DB에 가지 않는다', async () => {
    const form = new FormData();
    for (const [key, value] of Object.entries({ shipmentId, operationId, method: 'parcel', policyId: '', updatedAt: '2026-09-10T09:00:00Z', customerRequestReference: ' 고객 요청 1 ' })) form.set(key, value);
    mocks.rpc.mockResolvedValue({ data: { ok: true }, error: null });
    expect(await selectShipmentDeliveryMethodAction(form)).toEqual({ ok: true, message: '배송 방식을 바꿨습니다. 고객이 요청한 내용은 이력에 남았습니다.' });
    expect(mocks.rpc.mock.calls[0][1]).toMatchObject({ p_customer_request_reference: '고객 요청 1', p_fee_consent_reference: '' });
    mocks.rpc.mockClear();
    form.set('customerRequestReference', '가'.repeat(2001));
    expect(await selectShipmentDeliveryMethodAction(form)).toEqual({ ok: false, error: "'고객이 요청한 내용'은 2,000자까지 적을 수 있습니다." });
    form.set('customerRequestReference', ''); form.set('method', 'quick');
    expect(await selectShipmentDeliveryMethodAction(form)).toMatchObject({ ok: false, error: expect.stringContaining('바꿀 배송 방식을 다시 골라주세요') });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('인계·수령 기록은 담당자·확인 내용 없이도 보내고, 비운 칸은 키를 싣지 않는다', async () => {
    mocks.rpc.mockResolvedValue({ data: { ok: true, replayed: false }, error: null });
    const form = receipt(); form.set('operatorName', ''); form.set('receiptReference', '  ');
    expect(await recordShipmentDeliveryAction(form)).toMatchObject({ ok: true });
    expect(mocks.rpc.mock.calls[0][1].p_evidence).toEqual({ occurredAt: '2026-09-10T09:30:00.000Z', recipientKind: 'self' });
  });
  it('treats a committed bad-code attempt as failure without reporting a completed shipment', async () => {
    mocks.rpc.mockResolvedValue({ data: { ok: false, error: 'delivery_receipt_code_invalid', remainingAttempts: 4 }, error: null });
    expect(await recordShipmentDeliveryAction(receipt())).toMatchObject({ ok: false, error: expect.stringContaining('확인값이 맞지 않습니다') });
    expect(mocks.revalidate).not.toHaveBeenCalled();
  });
  it('rejects non-staff before touching an order', async () => {
    mocks.auth.mockResolvedValue({ operatorAccess: legacyOperatorAccessFixture(), isConfigured: true, user: { id: 'customer' }, isStaff: false });
    expect(await recordShipmentDeliveryAction(receipt())).toMatchObject({ ok: false }); expect(mocks.rpc).not.toHaveBeenCalled();
  });
});
