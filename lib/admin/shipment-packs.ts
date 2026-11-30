import { isUuid } from '@/lib/uuid';
import { isCommerceNumber } from '@/lib/commerce-number';
import { transactionExactKeys, transactionInteger, transactionRecord } from '@/lib/goods-transaction-values';
import type { AdminConfirmRequest } from './confirm';
import { SAVE_UNKNOWN_MESSAGE } from './goods-template-save';
import { ADMIN_SALES_ACCESS_DENIED } from './vocabulary';
/** collectFee는 묶음 착불 배송비다. 출고 전용 운영자에게도 보인다(2026-11-12 "착불 금액은 보이게"). 비운 응답(null)도 받아 '-'로 그린다. */
export interface ShipmentPackSummary { id: string; revision: number; count: number; shipmentIds: string[]; collectFee: number | null; canRelease: boolean }
export interface ShipmentPackRow { orderNumber?: string; shipmentNumber?: string; id: string; orderId: string; originName: string; buyerName: string; recipientName: string | null; status: string; exportedAt: string | null; updatedAt: string; shippingFee: number; collectFee: number; ready: boolean; pack: ShipmentPackSummary | null }
export interface ShipmentPackDocument { version: string; canCreate: boolean; rows: ShipmentPackRow[] }
export function shipmentPackIds(value: unknown, max = 100): string[] | null {
 if (!Array.isArray(value) || value.length < 1 || value.length > max || !value.every(isUuid)) return null;
 const ids = value.map(id => id.toLowerCase()); return new Set(ids).size === ids.length ? ids.sort() : null;
}
export function parseShipmentPackSummary(value: unknown): ShipmentPackSummary | null {
 if (!transactionRecord(value) || !transactionExactKeys(value, ['id', 'revision', 'count', 'shipmentIds', 'collectFee', 'canRelease']) || !isUuid(value.id)
  || !transactionInteger(value.revision, 1) || !transactionInteger(value.count, 2, 100) || !shipmentPackIds(value.shipmentIds)
  || (value.shipmentIds as string[]).length !== value.count || (value.collectFee !== null && !transactionInteger(value.collectFee, 0)) || typeof value.canRelease !== 'boolean') return null;
 return value as unknown as ShipmentPackSummary;
}
export function parseShipmentPackDocument(value: unknown): ShipmentPackDocument | null {
 if (!transactionRecord(value) || !transactionExactKeys(value, ['version', 'canCreate', 'rows']) || typeof value.version !== 'string' || !/^[a-f0-9]{64}$/.test(value.version)
  || typeof value.canCreate !== 'boolean' || !Array.isArray(value.rows) || value.rows.length > 1000) return null;
 if (!value.rows.every(row => transactionRecord(row) && transactionExactKeys(row, ['id', 'orderId', 'originName', 'buyerName', 'recipientName', 'status', 'exportedAt', 'updatedAt', 'shippingFee', 'collectFee', 'ready', 'pack', ...(Object.hasOwn(row, 'orderNumber') ? ['orderNumber'] : []), ...(Object.hasOwn(row, 'shipmentNumber') ? ['shipmentNumber'] : [])])
  && (row.orderNumber === undefined || isCommerceNumber(row.orderNumber, 'order')) && (row.shipmentNumber === undefined || isCommerceNumber(row.shipmentNumber, 'shipment'))
  && isUuid(row.id) && isUuid(row.orderId) && typeof row.originName === 'string' && typeof row.buyerName === 'string' && (row.recipientName === null || typeof row.recipientName === 'string')
  && ['ready', 'shipping', 'delivered', 'canceled'].includes(row.status as string) && (row.exportedAt === null || typeof row.exportedAt === 'string' && Number.isFinite(Date.parse(row.exportedAt)))
  && typeof row.updatedAt === 'string' && Number.isFinite(Date.parse(row.updatedAt)) && transactionInteger(row.shippingFee, 0) && transactionInteger(row.collectFee, 0) && typeof row.ready === 'boolean'
  && (row.pack === null || parseShipmentPackSummary(row.pack)))) return null;
 if (new Set(value.rows.map(row => row.id)).size !== value.rows.length) return null;
 return value as unknown as ShipmentPackDocument;
}
export function shipmentPackError(message?: string, code?: string) {
 const errors: Record<string, string> = {
  shipment_pack_changed: '고른 뒤 배송 정보나 합포장이 바뀌었습니다. 목록을 새로고침해 다시 확인해주세요.',
  shipment_pack_conflict: '같은 처리에 다른 내용이 이미 저장돼 있습니다. 목록을 새로고침해 합포장 상태를 확인해주세요.',
  shipment_pack_ineligible: '구매자·수령인·주소·출고지가 모두 같은 발송 대기 건만 합포장할 수 있습니다. 취소 요청이 열려 있거나, 결제가 끝나지 않았거나, 예약 입고 확인 전인 건은 묶을 수 없습니다.',
  shipment_pack_release_blocked: '출고지시를 보냈거나 발송한 합포장은 해제할 수 없습니다.',
  shipment_pack_address_changed: '합포장한 뒤 수령인이나 주소가 바뀌었습니다. 출고 전에 합포장을 해제하고 다시 묶어주세요.',
  shipment_pack_selection_required: '같은 합포장의 모든 배송 건을 선택해주세요.',
  shipment_pack_tracking_conflict: '같은 합포장에 서로 다른 운송장이 있습니다. 올린 파일을 고친 뒤 다시 올려주세요.',
 };
 return errors[message ?? ''] ?? (code === '42501' ? ADMIN_SALES_ACCESS_DENIED : code === '22023' ? '배송 건을 다시 골라주세요.' : SAVE_UNKNOWN_MESSAGE);
}

/** 합포장 확인창에 배송건번호를 나열하는 최대 개수. 넘으면 '외 N건'으로 줄인다. */
const PACK_CONFIRM_LIST_MAX = 5;
/**
 * 합포장 묶기·풀기 확인창. 이유 칸을 없앤 대신(2026-11-27) 누르는 순간 어느 배송 건에 무슨 일이 일어나는지와 되돌릴 수 있는 때를 말한다.
 * 합포장은 포장만 묶는다 — 주문 금액·배송비·착불 금액은 바뀌지 않는다. `references`는 화면에 보이는 배송건번호(묶음이 이미 있으면 그 묶음의 모든 배송 건).
 */
export function adminShipmentPackRequest(input: { kind: 'create' | 'release'; references: readonly string[] }): AdminConfirmRequest {
 const count = input.references.length, shown = input.references.slice(0, PACK_CONFIRM_LIST_MAX).join(', ');
 const list = count > PACK_CONFIRM_LIST_MAX ? `${shown} 외 ${count - PACK_CONFIRM_LIST_MAX}건` : shown;
 if (input.kind === 'create') return {
  title: `배송 건 ${count}건을 합포장할까요?`,
  message: [`묶을 배송 건: ${list}`, '한 상자로 묶으며, 주문 금액·배송비·착불 금액은 바뀌지 않습니다.', '출고지시를 보낸 뒤에는 풀 수 없습니다.'].join('\n'),
  confirmLabel: '합포장하기',
  cancelLabel: '돌아가기',
 };
 return {
  title: '합포장을 해제할까요?',
  message: [`풀 배송 건: ${list}`, '합포장을 풀어 배송 건마다 따로 포장합니다. 주문 금액·배송비·착불 금액은 바뀌지 않습니다.', '푼 뒤에는 배송 건마다 운송장을 따로 등록해야 합니다.'].join('\n'),
  confirmLabel: '합포장 해제',
  cancelLabel: '돌아가기',
 };
}
