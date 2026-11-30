'use server';
import { unstable_rethrow } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { createClient } from '@/lib/supabase/server';
import { requireAdminActionAccess } from '@/lib/admin/action-access.server';
import { parseGoodsGroupIdentity } from '@/lib/admin/goods-groups';
import { isUuid } from '@/lib/uuid';
import { parseShipmentPackDocument, shipmentPackError, shipmentPackIds } from '@/lib/admin/shipment-packs';
export async function readShipmentPacksAction(rawIds: unknown, rawIdentity: unknown) {
 const ids = shipmentPackIds(rawIds), identity = parseGoodsGroupIdentity(rawIdentity);
 if (!ids || !identity) return { error: shipmentPackError('', '22023') };
 const auth = await requireAdminActionAccess('/admin/sales/dispatch', { capability: 'sales.manage' });
 if (!auth || auth.user.id !== identity.actorId) return { error: shipmentPackError('', '42501') };
 try { const { data, error } = await (await createClient()).rpc('admin_get_shipment_packs_numbered', { p_ids: ids });
  const document = error ? null : parseShipmentPackDocument(data);
  return document ? { document } : { error: shipmentPackError(error?.message, error?.code) };
 } catch (error) { unstable_rethrow(error); return { error: shipmentPackError() }; }
}
/** 합포장을 묶고 풀 때 이유 칸은 없다(2026-11-27 — 그 글은 어디서도 다시 볼 수 없었다). DB(migration 20261128100000)는 빈 글을 받는다. 옛 DB(이유 2자 이상 필수)에서는 거절되므로 DB를 먼저 배포한다. */
const NO_REASON = '';
export async function changeShipmentPackAction(rawIds: unknown, kind: unknown, version: unknown, operationId: unknown, rawIdentity: unknown) {
 const ids = shipmentPackIds(rawIds), identity = parseGoodsGroupIdentity(rawIdentity);
 if (!ids || !identity || !['create', 'release'].includes(kind as string) || typeof version !== 'string' || !/^[a-f0-9]{64}$/.test(version) || !isUuid(operationId)) return { error: shipmentPackError('', '22023'), uncertain: false };
 const auth = await requireAdminActionAccess('/admin/sales/dispatch', { capability: 'sales.manage' });
 if (!auth || auth.user.id !== identity.actorId) return { error: shipmentPackError('', '42501'), uncertain: false };
 try { const client = await createClient(); const { data, error } = await client.rpc('admin_change_shipment_pack', { p_ids: ids, p_kind: kind, p_version: version, p_reason: NO_REASON, p_operation: operationId, p_actor: identity.actorId, p_session: identity.sessionId });
  if (error || !data) return { error: shipmentPackError(error?.message, error?.code), uncertain: !error || !['22023', '23514', '42501', 'PT409', 'P0002'].includes(error.code) };
  // The operation receipt is frozen; always display the current package state.
  const current = await client.rpc('admin_get_shipment_packs_numbered', { p_ids: ids }); const document = current.error ? null : parseShipmentPackDocument(current.data);
  if (!document) return { error: shipmentPackError(), uncertain: true };
  revalidatePath('/admin/sales/dispatch'); revalidatePath('/admin/sales/shipping'); return { document };
 } catch (error) { unstable_rethrow(error); return { error: shipmentPackError(), uncertain: true }; }
}
