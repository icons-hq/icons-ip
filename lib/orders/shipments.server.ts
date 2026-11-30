import 'server-only';
import type { createClient } from '@/lib/supabase/server';
import type { createServiceClient } from '@/lib/supabase/service';
import type { ShippingCarrierRegistry } from './shipment';
import { SHIPMENT_SELECT, SHIPMENT_TRACKING_SELECT, shipmentRecord, type ShipmentRow, type ShipmentRecord } from './shipments';

type ShipmentClient = Awaited<ReturnType<typeof createClient>> | ReturnType<typeof createServiceClient>;
/** Batched, caller-authenticated read: customer and staff are both subject to shipment RLS. */
export async function loadOrderShipments(client: ShipmentClient, orderIds: readonly string[], carriers: ShippingCarrierRegistry,
  options: { tracking?: boolean } = {}): Promise<ShipmentRecord[]> {
  if (!orderIds.length) return [];
  /* 배송건번호는 주문 생성 때 출고지·배송 방식 순으로 발급돼 견적·요약의 '배송 묶음 N' 순서와 같다.
     같은 트랜잭션에서 만든 배송 건은 created_at이 같아 그것만으로는 순서가 정해지지 않는다. */
  const read = (select: string) => client.from('order_shipments').select(select).in('order_id', [...orderIds])
    .order('shipment_number').order('created_at').order('id');
  /* 택배 추적 진행은 주문 한 건의 상세 화면만 읽는다(운송장마다 이벤트를 모은다). 진행 칸을 읽지 못하면(배포 사이 DB가 아직 모름 등)
     진행 없이 다시 읽는다 — 진행 표시 때문에 배송 정보 전체가 비지 않게 한다. */
  let result = await read(options.tracking ? SHIPMENT_TRACKING_SELECT : SHIPMENT_SELECT);
  if (result.error && options.tracking) result = await read(SHIPMENT_SELECT);
  if (result.error) throw new Error('배송 정보를 불러오지 못했습니다.');
  return ((result.data ?? []) as unknown as ShipmentRow[]).map(row => shipmentRecord(row, carriers));
}
