'use server';

import { revalidatePath } from 'next/cache';
import { requireAdminActionAccess } from '@/lib/admin/action-access.server';
import { ADMIN_DISPATCH_ACCESS_DENIED } from '@/lib/admin/vocabulary';
import { trackingAdapterFromEnvironment } from '@/lib/fulfillment/tracking/adapter.server';
import { deliveryTrackingRepository } from '@/lib/fulfillment/tracking/repository.server';
import { refreshDeliveryTracking } from '@/lib/fulfillment/tracking/run';
import { createClient } from '@/lib/supabase/server';
import { isUuid } from '@/lib/uuid';

/*
 * 운영자의 [택배사 기록 다시 확인] — 배송 건 하나의 대표·추가 운송장을 지금 추적 서비스에 다시 조회해 기록하고, 모두 도착했으면 다음
 * 회차를 기다리지 않고 배송완료로 판정한다(고객 문의 "받았는데 배송 중으로 보여요" 대응). 대상은 DB가 출고 권한(sales.dispatch)으로
 * 고른다 — 추적이 꺼져 있거나 배송 중 택배가 아니면 비어 있고, 1분 안에 조회한 운송장은 빼서 반복 누름이 외부 조회 한도를 쓰지 않는다.
 * 기록·판정은 자동 회차와 같은 service_role RPC(스위치·서비스 이름을 DB가 다시 본다)이고, 상태 전이는 DB만 한다.
 */
export type ShipmentTrackingRefreshResult = { ok: true; message: string } | { ok: false; error: string };

const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

export async function refreshShipmentTrackingAction(shipmentId: string): Promise<ShipmentTrackingRefreshResult> {
  if (!await requireAdminActionAccess('/admin/sales/shipping', { capability: 'sales.dispatch' })) return { ok: false, error: ADMIN_DISPATCH_ACCESS_DENIED };
  if (!isUuid(shipmentId)) return { ok: false, error: '배송 건을 다시 선택해주세요.' };
  const client = await createClient();
  const { data, error } = await client.rpc('admin_shipment_tracking_refresh_targets', { p_shipment_id: shipmentId });
  if (error || !record(data) || typeof data.enabled !== 'boolean' || !Array.isArray(data.targets)) {
    return { ok: false, error: '조회할 운송장을 읽지 못했습니다. 잠시 뒤 다시 눌러주세요.' };
  }
  if (!data.enabled || typeof data.provider !== 'string') return { ok: false, error: '택배 추적이 꺼져 있어 다시 확인할 수 없습니다. 택배사 화면의 배송조회로 확인해주세요.' };
  const targets = data.targets.flatMap(entry => record(entry) && typeof entry.carrier === 'string' && typeof entry.trackingNumber === 'string'
    ? [{ carrier: entry.carrier, trackingNumber: entry.trackingNumber }] : []);
  if (!targets.length) return { ok: true, message: '방금 확인한 기록이 최신입니다. 1분 뒤에 다시 확인할 수 있습니다.' };
  const choice = trackingAdapterFromEnvironment(data.provider);
  if (!choice.configured) return { ok: false, error: '이 서버에 택배 추적 서비스 연결 값이 없어 다시 확인하지 못했습니다. 개발 담당자에게 알려주세요.' };
  try {
    const result = await refreshDeliveryTracking({ repository: deliveryTrackingRepository(), adapter: choice.adapter, provider: data.provider, targets });
    for (const path of ['/admin/sales/shipping', '/admin/sales/orders', '/orders']) revalidatePath(path);
    revalidatePath('/orders/[orderId]', 'page'); revalidatePath('/admin/sales/orders/[orderId]', 'page');
    if (result.unsupported === result.polled) return { ok: false, error: '이 택배사는 아직 택배 추적 서비스에 연결되지 않아 다시 확인할 수 없습니다. 택배사 화면의 배송조회로 확인해주세요.' };
    if (result.failed + result.unsupported === result.polled) return { ok: false, error: '택배사 기록을 받지 못했습니다. 잠시 뒤 다시 눌러주세요.' };
    /* 배송완료 판정(service_complete_tracked_deliveries)은 이 배송 건만이 아니라 대상 전체를 한 묶음(최대 20건)씩 본다 — 판정 건수로는
       이 배송 건이 바뀌었는지 알 수 없다. 운영자 읽기로 이 배송 건의 상태를 다시 읽어 말한다. 판정 묶음 밖이면 다음 자동 회차에 바뀐다. */
    const { data: shipment } = await client.from('order_shipments').select('status').eq('id', shipmentId).maybeSingle<{ status: string }>();
    if (shipment?.status === 'delivered') return { ok: true, message: '택배사 기록을 확인했고, 모든 운송장이 도착해 배송완료로 바꿨습니다.' };
    return { ok: true, message: result.recorded ? `택배사 기록 ${result.recorded}건을 새로 받았습니다.` : '택배사 기록을 확인했습니다. 새로 바뀐 기록은 없습니다.' };
  } catch {
    return { ok: false, error: '택배사 기록을 저장하지 못했습니다. 잠시 뒤 다시 눌러주세요.' };
  }
}
