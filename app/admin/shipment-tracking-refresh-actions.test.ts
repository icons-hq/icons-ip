import { configuredOperatorAccessFixture } from '@/lib/admin/access.test-fixtures';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ auth: vi.fn(), rpc: vi.fn(), status: vi.fn(), revalidate: vi.fn(), refresh: vi.fn(), adapterFor: vi.fn() }));
vi.mock('@/lib/auth/admin', () => ({ getCurrentAdminAuthState: mocks.auth }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({
  rpc: mocks.rpc,
  from: () => ({ select: () => ({ eq: () => ({ maybeSingle: mocks.status }) }) }),
}) }));
vi.mock('@/lib/fulfillment/tracking/adapter.server', () => ({ trackingAdapterFromEnvironment: mocks.adapterFor }));
vi.mock('@/lib/fulfillment/tracking/repository.server', () => ({ deliveryTrackingRepository: () => ({}) }));
vi.mock('@/lib/fulfillment/tracking/run', () => ({ refreshDeliveryTracking: mocks.refresh }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }));
vi.mock('next/navigation', () => ({ unstable_rethrow: vi.fn(), redirect: (path: string) => { throw new Error(`NEXT_REDIRECT:${path}`); } }));
import { refreshShipmentTrackingAction } from './shipment-tracking-refresh-actions';

const shipmentId = '00000000-0000-4000-8000-000000000001';

beforeEach(() => {
  vi.resetAllMocks();
  mocks.auth.mockResolvedValue({ operatorAccess: configuredOperatorAccessFixture('logistics'), isConfigured: true, user: { id: 'operator' }, role: 'staff', isStaff: true });
  mocks.rpc.mockResolvedValue({ data: { enabled: true, provider: 'router', targets: [{ carrier: 'hanjin', trackingNumber: '512345678912' }] }, error: null });
  mocks.adapterFor.mockReturnValue({ configured: true, adapter: { provider: 'router', lookup: vi.fn() } });
});

describe('[택배사 기록 다시 확인]', () => {
  it('판정이 다른 배송 건만 완료했으면 이 배송 건이 완료됐다고 말하지 않는다', async () => {
    mocks.refresh.mockResolvedValue({ polled: 1, failed: 0, unsupported: 0, recorded: 2, completed: 3 });
    mocks.status.mockResolvedValue({ data: { status: 'shipping' }, error: null });
    expect(await refreshShipmentTrackingAction(shipmentId)).toEqual({ ok: true, message: '택배사 기록 2건을 새로 받았습니다.' });
  });

  it('이 배송 건을 다시 읽어 배송완료면 배송완료로 바꿨다고 말한다', async () => {
    mocks.refresh.mockResolvedValue({ polled: 1, failed: 0, unsupported: 0, recorded: 1, completed: 1 });
    mocks.status.mockResolvedValue({ data: { status: 'delivered' }, error: null });
    expect(await refreshShipmentTrackingAction(shipmentId)).toEqual({ ok: true, message: '택배사 기록을 확인했고, 모든 운송장이 도착해 배송완료로 바꿨습니다.' });
    expect(mocks.rpc).toHaveBeenCalledWith('admin_shipment_tracking_refresh_targets', { p_shipment_id: shipmentId });
  });

  it('연결되지 않은 택배사·조회 실패·꺼진 스위치는 오류로 안내한다', async () => {
    mocks.refresh.mockResolvedValue({ polled: 1, failed: 0, unsupported: 1, recorded: 0, completed: 0 });
    expect(await refreshShipmentTrackingAction(shipmentId)).toMatchObject({ ok: false, error: expect.stringContaining('아직 택배 추적 서비스에 연결되지 않아') });
    mocks.refresh.mockResolvedValue({ polled: 1, failed: 1, unsupported: 0, recorded: 0, completed: 0 });
    expect(await refreshShipmentTrackingAction(shipmentId)).toMatchObject({ ok: false, error: expect.stringContaining('받지 못했습니다') });
    mocks.rpc.mockResolvedValue({ data: { enabled: false, targets: [] }, error: null });
    expect(await refreshShipmentTrackingAction(shipmentId)).toMatchObject({ ok: false, error: expect.stringContaining('꺼져 있어') });
    expect(mocks.status).not.toHaveBeenCalled();
  });
});
