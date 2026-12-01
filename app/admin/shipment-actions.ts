'use server';
import { isUuid } from '@/lib/uuid';
import {canAccessAdminScreen,hasAdminCapability} from '@/lib/admin/access';
import {revalidatePath} from 'next/cache';
import {requireAdminActionAccess} from '@/lib/admin/action-access.server';
import {createClient} from '@/lib/supabase/server';
import {buildShipmentExport} from '@/lib/admin/shipment-workbook.server';
import {withSmartStoreLegacyAllocations} from '@/lib/admin/item-allocation.server';
import {recipientOnlyShipmentExport} from '@/lib/admin/shipment-export-recipient-only';
import {seowonExportLabels} from '@/lib/admin/seowon-exchange';
import {randomUUID} from 'node:crypto';
import {shipmentMutationError,type ShipmentExportData} from '@/lib/admin/shipment-dispatch';
import {shipmentArrivalError,shipmentCompletionFailure} from '@/lib/admin/shipment-revert';
import {parseShipmentExportColumns,shipmentBarcodeGapWarning,type ShipmentExportLayout} from '@/lib/admin/shipment-workbook';
import {exportPasswordError} from '@/lib/admin/export-password';
import {encryptAdminWorkbook} from '@/lib/admin/encrypted-workbook.server';
import {recordPiiAccess} from '@/lib/admin/pii-access-log.server';
import {unstable_rethrow} from 'next/navigation';
import {carrierTrackingNumberIssue,findShippingCarrier,isTrackingNumber,normalizeTrackingNumber} from '@/lib/orders/shipment';
import {getShippingCarrierRegistry} from '@/lib/orders/shipment.server';
import {ADMIN_DISPATCH_ACCESS_DENIED} from '@/lib/admin/vocabulary';
import {isStatementTimeout,TRACKING_SELECTION_TIMEOUT_MESSAGE} from '@/lib/admin/tracking-import';
import {enqueueOrderShippedEmails} from '@/lib/email/order-shipment-jobs.server';
import {DISPATCH_HANDOFF_METHODS,DISPATCH_METHODS,DISPATCH_REASON_MAX_LENGTH,DISPATCH_TARGET_LIMIT,dispatchDeliveryError,parseDispatchDeliveryOptions,parseDispatchDeliveryReceipt,
 type DispatchDeliveryOptions,type DispatchDeliveryReceipt,type DispatchHandoffInput,type DispatchMethod} from '@/lib/admin/dispatch-delivery';
const INSTANT=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;
function selection(value:unknown):string[]|null {if(!Array.isArray(value)||!value.length||value.length>1000||!value.every(id=>typeof id==='string'&&isUuid(id)))return null;return [...new Set((value as string[]).map(id=>id.toLowerCase()))];}
/** 출고지시·배송완료는 출고 전용 권한(sales.dispatch, 1014-084)으로 한다. sales.manage도 이 권한을 포함한다. */
const SHIPMENT_PATH='/admin/sales/dispatch';
/** 권한이 없을 때의 안내. 주문·발송 화면이 같은 문장을 쓴다(lib/admin/vocabulary — 출고 = sales.dispatch, 판매 관리가 포함한다). */
const NO_PERMISSION=ADMIN_DISPATCH_ACCESS_DENIED;
async function staff(){return requireAdminActionAccess(SHIPMENT_PATH,{capability:'sales.dispatch'});}
/** 화면이 백그라운드로 부르는 읽기 전용 경고용. 세션이 끝나도 로그인으로 옮기지 않고 거절(null)만 돌려준다. */
async function backgroundStaff(){return requireAdminActionAccess(SHIPMENT_PATH,{capability:'sales.dispatch',onUnauthenticated:'error'});}
/**
 * 발송처리 화면의 행 운송장·배송 방법·택배 외 일괄 인계(S36-072·S36-X04) 액션이 요구하는 능력. 물류 출고 권한(sales.dispatch, 1014-084)이고
 * sales.manage도 이 권한을 포함한다. DB는 private.dispatch_console_capability()가 같은 값을 둔다(통합 migration 20261112200000).
 * 운영 강제 배송완료는 sales.manage 그대로다.
 */
const DISPATCH_CONSOLE_CAPABILITY='sales.dispatch' as const;
async function dispatchStaff(){return requireAdminActionAccess(SHIPMENT_PATH,{capability:DISPATCH_CONSOLE_CAPABILITY});}
function refresh(){revalidatePath('/admin/sales/dispatch');revalidatePath('/admin/sales/shipping');revalidatePath('/admin/sales/orders');revalidatePath('/orders');}
/** 발송·인계 기록은 고객 주문 화면과 주문 상세(팝업 포함)에도 바로 보여야 한다. */
function refreshDispatched(){refresh();revalidatePath('/orders/[orderId]','page');revalidatePath('/admin/sales/orders/[orderId]','page');}
type Client=Awaited<ReturnType<typeof createClient>>;
type ExportCredentials={password:string;passwordConfirmation:string};
type ExportResult={error:string;file?:undefined;message?:undefined}|{file:{base64:string;mime:string;name:string;encryption?:'ECMA-376-Agile';sha256?:string};message:string;error?:undefined};
function exportInputError(format:unknown,layout:unknown,credentials?:ExportCredentials){
 if(!['xlsx','csv'].includes(String(format))||!['smartstore','warehouse'].includes(String(layout)))return '파일 형식(XLSX·CSV)과 내려받을 양식을 다시 골라주세요.';
 return layout==='smartstore'&&format==='xlsx'?exportPasswordError(credentials?.password,credentials?.passwordConfirmation):null;
}
/** Build and encrypt successfully before recording a warehouse handover. */
async function exportShipments(actorId:string,client:Client,keys:string[],format:'xlsx'|'csv',layout:ShipmentExportLayout,credentials?:ExportCredentials,note='',readsOrderAmounts=true):Promise<ExportResult>{
 const result=await client.rpc(layout==='smartstore'?'admin_smartstore_shipment_export':'admin_shipment_export',{p_ids:keys});
 const exportError=result.error?.message??'';
 if(result.error||!result.data)return {error:exportError.startsWith('shipment_pack_')||exportError.startsWith('production_')||['shipment_item_export_mismatch','shipment_price_allocation_missing'].includes(exportError)?shipmentMutationError(exportError):exportError==='order cancellation in progress'?'재고 부족 부분 취소나 취소 요청이 진행 중인 주문이 들어 있어 출고지시를 만들지 못했습니다. 취소 처리가 끝난 뒤 다시 내려받아 주세요.':exportError==='order fulfillment hold'?'출고 보류 주문(결제 확인 필요)이 들어 있어 출고지시를 만들지 못했습니다. 그 주문을 빼거나 주문 상세에서 보류를 확인한 뒤 다시 내려받아 주세요.':'출고지시를 만들지 못했습니다. 발송 대기가 아니거나 취소 요청이 열린 배송 건이 섞였을 수 있습니다. 목록을 새로고침해 상태를 확인한 뒤 다시 내려받아 주세요.'};
 let data=result.data as ShipmentExportData;
 // 버전 1 할인 주문의 품목 금액은 거래확정 엑셀과 같은 공통 배분으로 채운다(10/14 회의 A5).
 // 1014-084 사용자 결정 "수령인 정보만": 주문 조회 권한(sales.read)이 없는 출고 전용 운영자가 받는 출고지시 파일은 어느 양식이든
 // (ICONS 표준 양식, 김포 21열의 주문금액/수량·배송비(수집), 배송 운영 안내의 선불 배송비) 구매자·결제·금액 칸을 모든 줄에서 비운다.
 // DB가 비워 보내고 여기서 한 번 더 비우므로 금액 배분도 읽지 않는다(일부 줄만 채우지 않게). 수량은 출고에 필요해 남는다.
 // 착불 배송비·합포장 착불 합계·착불 수납 정보는 남긴다(2026-11-12 "착불 금액은 보이게").
 // ShipmentExportData는 주문 조회 권한자의 계약(금액 숫자)이라 비운 사본은 cast로 넘기고, 빌더가 null 칸을 빈칸으로 그린다.
 const recipientOnly=!readsOrderAmounts;
 if(layout==='smartstore'&&readsOrderAmounts){try{data=await withSmartStoreLegacyAllocations(data,client);}catch{return {error:'주문 당시 금액 배분을 확인하지 못했습니다. 잠시 후 다시 내려받아 주세요.'};}}
 if(recipientOnly)data=recipientOnlyShipmentExport(data) as unknown as ShipmentExportData;
 try{
  let file=recipientOnly?await buildShipmentExport(data,format,layout,undefined,{recipientOnly}):await buildShipmentExport(data,format,layout);let sha256:string|undefined;
  if(layout==='smartstore'&&format==='xlsx'){
   const plain=file.bytes;
   try{const protectedFile=encryptAdminWorkbook(plain,credentials!.password);file={...file,bytes:protectedFile.bytes};sha256=protectedFile.sha256;}
   finally{plain.fill(0);}
  }
  // 개인정보 접속기록(내려받기): 수령인·연락처·배송지가 담긴 출고지시 파일이다. 창고 전달 표시 전에 남겨, 기록이 없으면
  // 배송 상태를 바꾸지 않고 파일도 내보내지 않는다(전달 표시 뒤에 실패하면 파일 없이 '전달됨'만 남는다). 배송 건 ID·양식만 남긴다.
  try{await recordPiiAccess({actorId,action:'export',surface:'export.shipment',path:'/admin/sales/dispatch',subjectKind:'shipment',subjectIds:keys,subjectCount:keys.length,detail:{layout,format}});}
  catch{return {error:'개인정보 접속기록을 남기지 못해 출고지시 파일을 만들지 않았습니다. 배송 상태는 바뀌지 않았습니다. 잠시 후 다시 내려받아 주세요.'};}
  const versions=data.shipments.map(shipment=>({id:shipment.id,updatedAt:shipment.updatedAt}));
  // 서원 원형 양식의 이름 접미사는 파일 구성으로 정해진다. 전달 표시와 같은 트랜잭션에서 배송 건별로 기록해 회신과 정확히 맞춘다.
  const labels=layout==='warehouse'?seowonExportLabels(data.shipments.map(shipment=>({id:shipment.id,shipmentNumber:shipment.shipmentNumber??null,packId:shipment.pack?.id??null,originId:shipment.originId,template:shipment.template,lines:shipment.lines}))):[];
  const mark=labels.length
   ?await client.rpc('admin_mark_seowon_shipments_exported',{target_versions:versions,target_batch:randomUUID(),target_labels:labels})
   :await client.rpc('admin_mark_shipments_exported',{target_versions:versions});
  if(mark.error||mark.data!==keys.length)return {error:'그 사이 배송 건이 바뀌었습니다. 목록을 새로고침한 뒤 다시 내려받아 주세요.'};
  const multipleOrigins=layout==='warehouse'&&new Set(data.shipments.map(shipment=>shipment.originId)).size>1;
  const operational=data.shipments.some(shipment=>shipment.isGift||(shipment.shippingCollectFee??0)>0||shipment.pack);
  const extra=operational?(file.extension==='xlsx'?' 별도 배송 운영 안내 시트에서 합포장·선물 포장·착불 조건을 함께 확인해주세요.':' ZIP에 포함된 각 출고 파일과 배송 운영 안내에서 합포장·선물 포장·착불 조건을 함께 확인해주세요.'):' ';
  refresh();
  // 화면의 바코드 경고는 내보내기 전에 읽은 값이라 그 사이 바코드가 바뀌었을 수 있다(리뷰 M27-SHIP-1).
  // 실제로 내보낸 배송 건으로 누른 시점에 그 양식 기준으로 다시 세어 상태 문구에 싣는다(ICONS 표준 양식은 출고지와 관계없이
  // 모든 행에 바코드 칸이 있다, 1027T-046). 경고라 조회 실패는 생략한다.
  const missing=await barcodeGaps(client,keys,layout);
  return {file:{base64:file.bytes.toString('base64'),mime:file.mime,name:file.name,...(sha256?{encryption:'ECMA-376-Agile' as const,sha256}:{})},
   message:`${`${keys.length}건의 출고지시를 내려받았습니다.${multipleOrigins?' 출고지별 파일을 ZIP으로 묶었습니다. 각 파일을 그 창고에 보내주세요.':''}${extra}${note}`.trim()}${missing?` ${shipmentBarcodeGapWarning(missing)}`:''}`};
 }catch(error){return {error:error instanceof Error?error.message:'출고지시 파일을 만들지 못했습니다.'};}
}
export async function exportShipmentsAction(ids:unknown,format:'xlsx'|'csv',layout:ShipmentExportLayout='smartstore',credentials?:ExportCredentials):Promise<ExportResult>{
 const auth=await staff();if(!auth)return {error:NO_PERMISSION};const keys=selection(ids);
 if(!keys)return {error:'출고지시를 내려받을 배송 건을 1~1,000개 골라주세요.'};
 const invalid=exportInputError(format,layout,credentials);if(invalid)return {error:invalid};
 return exportShipments(auth.user.id,await createClient(),keys,format,layout,credentials,'',hasAdminCapability(auth,'sales.read'));
}
/** The origin batch has the same selected layout and password contract as a selected-row export. */
export async function exportPendingOriginShipmentsAction(originId:unknown,format:'xlsx'|'csv',layout:ShipmentExportLayout='smartstore',credentials?:ExportCredentials):Promise<ExportResult>{
 const auth=await staff();if(!auth)return {error:NO_PERMISSION};
 if(typeof originId!=='string'||!isUuid(originId))return {error:'출고지를 선택해주세요.'};
 const invalid=exportInputError(format,layout,credentials);if(invalid)return {error:invalid};
 const client=await createClient();
 const pending=await client.rpc('admin_origin_pending_export_ids',{target_origin_id:originId.toLowerCase()});
 const value=pending.data as {ids?:unknown;total?:unknown}|null;
 if(pending.error||!value||!Array.isArray(value.ids)||!Number.isSafeInteger(value.total)||Number(value.total)<value.ids.length)return {error:'발송 대기 배송 건을 불러오지 못했습니다. 잠시 후 다시 시도해주세요.'};
 const keys=value.ids.length?selection(value.ids):[];
 if(!keys)return {error:'발송 대기 배송 건을 불러오지 못했습니다. 잠시 후 다시 시도해주세요.'};
 if(!keys.length)return {error:'이 출고지에 아직 창고로 보내지 않은 발송 대기 배송 건이 없습니다. 신규주문은 먼저 발주확인해야 하고, 예약 입고 확인이나 주문제작 완료 전인 건, 취소 요청이 열린 건은 대상에 들어가지 않습니다.'};
 const rest=Number(value.total)-keys.length;
 return exportShipments(auth.user.id,client,keys,format,layout,credentials,rest>0?` 남은 ${rest.toLocaleString('ko-KR')}건은 다시 눌러 이어서 받아주세요.`:'',hasAdminCapability(auth,'sales.read'));
}
/**
 * 내보내기 전 경고(10/27 회의 D10): 선택한 배송 건에서 고른 양식의 출고 파일 바코드 칸이 비는 옵션 수.
 * ICONS 표준 양식은 출고지와 관계없이 모든 행에 바코드 칸이 있어 admin_smartstore_shipment_barcode_gaps로 센다(1027T-046).
 * 경고는 출고를 막지 않으므로 권한·입력·조회 실패는 숫자 대신 null로 돌려 경고만 생략한다.
 */
export async function shipmentBarcodeGapsAction(ids:unknown,layout:ShipmentExportLayout='warehouse'):Promise<number|null>{
 if(!await backgroundStaff()||!isExportLayout(layout))return null;const keys=selection(ids);if(!keys)return null;
 return barcodeGaps(await createClient(),keys,layout);
}
/**
 * 출고지 경고: 그 출고지의 미전달 발송 대기 건 전체에서 바코드가 비는 옵션 수.
 * 탭을 열 때마다 부르므로 무거운 admin_origin_pending_export_ids(다음 파일 한 묶음 계산)를 거치지 않고 출고지 단위로 바로 센다
 * (리뷰 M27-SHIP-2). 다음 파일의 정확한 개수는 내려받을 때 실제로 내보낸 배송 건으로 다시 세어 결과 문구에 싣는다.
 */
export async function originBarcodeGapsAction(originId:unknown,layout:ShipmentExportLayout='warehouse'):Promise<number|null>{
 if(!await backgroundStaff()||!isExportLayout(layout)||typeof originId!=='string'||!isUuid(originId))return null;
 return barcodeGaps(await createClient(),{p_origin_id:originId.toLowerCase()},layout);
}
function isExportLayout(layout:unknown):layout is ShipmentExportLayout{return layout==='smartstore'||layout==='warehouse';}
async function barcodeGaps(client:Client,target:string[]|{p_origin_id:string},layout:ShipmentExportLayout):Promise<number|null>{
 try{
  const result=await client.rpc(layout==='smartstore'?'admin_smartstore_shipment_barcode_gaps':'admin_shipment_barcode_gaps',Array.isArray(target)?{p_ids:target}:target);
  return !result.error&&Number.isSafeInteger(result.data)&&Number(result.data)>=0?Number(result.data):null;
 }catch{return null;}
}
/**
 * 선택 배송완료(ADR-0045). arrival.deliveredAt은 택배사 조회의 배송완료 일시(ISO)이고 null이면 처리 시각이다. 7일보다 이른 일시는
 * 늦게 처리한 사유를 받는다. DB(admin_complete_shipments_at)가 같은 범위와 발송 등록 시각 하한을 배송 건마다 다시 본다.
 */
export async function completeShipmentsAction(ids:unknown,arrival:{deliveredAt?:unknown;reason?:unknown}|null=null){
 const auth=await staff();if(!auth)return {error:NO_PERMISSION};const keys=selection(ids);
 if(!keys)return {error:'배송완료 처리할 배송 건을 1~1,000개 선택해주세요.'};
 const deliveredAt=arrival?.deliveredAt??null;const reason=typeof arrival?.reason==='string'?arrival.reason.trim():'';
 if(deliveredAt!==null&&(typeof deliveredAt!=='string'||!INSTANT.test(deliveredAt)))return {error:'택배사 배송완료 일시를 확인해주세요.'};
 // 7일보다 이른 일시는 판매 관리 권한만(물류 계정은 7일 이내). DB가 같은 권한을 다시 본다.
 const invalid=shipmentArrivalError(deliveredAt,reason,new Date(),hasAdminCapability(auth,'sales.manage'));if(invalid)return {error:invalid};
 const client=await createClient();const result=await client.rpc('admin_complete_shipments_at',{target_ids:keys,p_delivered_at:deliveredAt,p_reason:reason||null});
 if(result.error?.message?.startsWith('delivered_at_'))return {error:shipmentCompletionFailure(result.error.message)};
 if(result.error||!Array.isArray(result.data))return {error:'배송완료를 처리하지 못했습니다. 목록을 새로고침해 배송 건 상태를 확인한 뒤 다시 처리해주세요.'};
 const rows=result.data as {id:string;ok:boolean;error?:string;affectedIds?:string[];arrivalIds?:string[]}[];refresh();
 const completed=new Set(rows.filter(row=>row.ok).flatMap(row=>row.affectedIds??[row.id]));
 // 입력한 일시는 DB가 건별로 실제 기록한 배송 건(arrivalIds)만 센다. 이미 배송완료돼 있던 건은 기존 일시를 그대로 둔다.
 const arrived=new Set(rows.filter(row=>row.ok).flatMap(row=>row.arrivalIds??[]));const kept=[...completed].filter(id=>!arrived.has(id)).length;
 const arrivalNote=deliveredAt&&completed.size?arrived.size?` 그중 ${arrived.size}건은 입력한 택배사 배송완료 일시로 기록했습니다.${kept?` 이미 배송완료돼 있던 ${kept}건은 기존 배송완료 일시를 그대로 두었습니다.`:''}`
  :' 모두 이미 배송완료돼 있던 건이라 입력한 일시를 기록하지 않았습니다(기존 배송완료 일시 그대로).':'';
 return {message:`${completed.size}건을 배송완료로 변경했습니다.${arrivalNote}`,failed:rows.filter(row=>!row.ok).map(row=>({id:row.id,reason:shipmentCompletionFailure(row.error??'')}))};
}
export async function saveShipmentExportColumnsAction(id:string,columns:unknown,updatedAt:string){
 const auth=await staff();if(!auth||!canAccessAdminScreen(auth,null,{capability:'platform.manage',adminOnly:true}))return {error:'관리자 권한이 필요합니다.'};
 const parsed=parseShipmentExportColumns(columns);
 if(!isUuid(id)||!parsed||!updatedAt)return {error:'표준 12개 항목의 머리글을 모두 채워주세요. 머리글은 항목마다 다르게, 80자 이내 한 줄로 적습니다.'};
 const client=await createClient();const result=await client.rpc('admin_save_origin_export_columns',{target_id:id,target_columns:parsed,expected_updated_at:updatedAt});
 if(result.error)return {error:'저장하지 못했습니다. 다른 사람이 이 출고지 설정을 먼저 바꿨거나 머리글 형식이 맞지 않습니다. 입력한 머리글을 따로 적어 둔 뒤 새로고침해 최신 양식을 확인하고 다시 저장해주세요.'};
 revalidatePath('/admin/settings/origins');return {message:'출고지시 양식을 저장했습니다.',updatedAt:result.data as string};
}

export type ShipmentTrackingRowInput={shipmentId:string;carrier:string;trackingNumber:string};
export type ShipmentTrackingRowResult={ok:true;message:string;registered:string[];unchanged:string[];failed:{shipmentId:string;reason:string;code?:string}[];queueWarning:boolean}|{ok:false;error:string};
type TrackingBatchRow={line:number;reference:string;ok:boolean;error?:string;shipmentId?:string;orderId?:string;dispatched?:boolean;packedShipments?:{orderId:string;shipmentId:string}[];canceledAfterExport?:boolean};
/**
 * 발송 대기 행의 택배사·운송장 칸(S36-072). 창고 회신 파일과 같은 일괄 등록 RPC에 1~100건을 그대로 넘긴다 —
 * 합포장은 묶음 전체에 적용되고, 이미 발송된 배송 건의 운송장은 덮어쓰지 않는다(같은 번호는 그대로, 다르면 실패).
 */
export async function registerShipmentTrackingAction(input:unknown):Promise<ShipmentTrackingRowResult>{
 if(!await dispatchStaff())return {ok:false,error:NO_PERMISSION};
 if(!Array.isArray(input)||!input.length||input.length>DISPATCH_TARGET_LIMIT)return {ok:false,error:'운송장을 등록할 배송 건을 확인하지 못했습니다. 목록을 새로고침한 뒤 다시 입력해주세요.'};
 const carriers=await getShippingCarrierRegistry();const rows:{line:number;reference:string;carrier:string;trackingNumber:string}[]=[];
 for(const [index,value] of input.entries()){
  const {shipmentId,carrier,trackingNumber}=(typeof value==='object'&&value!==null?value:{}) as Record<string,unknown>;
  if(typeof shipmentId!=='string'||!isUuid(shipmentId)||rows.some(row=>row.reference===shipmentId.toLowerCase()))return {ok:false,error:'운송장을 등록할 배송 건을 확인하지 못했습니다. 목록을 새로고침한 뒤 다시 입력해주세요.'};
  const selected=typeof carrier==='string'?findShippingCarrier(carriers,carrier):null;
  if(!selected?.active)return {ok:false,error:shipmentMutationError('inactive_shipping_carrier')};
  const tracking=typeof trackingNumber==='string'?normalizeTrackingNumber(trackingNumber):'';
  if(!isTrackingNumber(tracking))return {ok:false,error:'운송장번호는 하이픈을 뺀 8~30자리 영숫자여야 합니다.'};
  // 택배사별 형식(레지스트리). DB 등록 판정이 다시 본다.
  const formatIssue=carrierTrackingNumberIssue(selected,tracking);
  if(formatIssue)return {ok:false,error:formatIssue};
  rows.push({line:index+1,reference:shipmentId.toLowerCase(),carrier:selected.code,trackingNumber:tracking});
 }
 try{
  const result=await (await createClient()).rpc('admin_import_shipment_tracking_batch',{target_rows:rows});
  if(result.error?.message&&/^(shipment_pack_|inactive_shipping_carrier$|invalid_tracking_)/.test(result.error.message))return {ok:false,error:shipmentMutationError(result.error.message)};
  // 문장 시한에 걸리면 한 건도 등록되지 않았다(한 트랜잭션). 다시 눌러도 같으므로 나눠 등록하라고 안내한다.
  if(isStatementTimeout(result.error))return {ok:false,error:TRACKING_SELECTION_TIMEOUT_MESSAGE};
  if(result.error||!Array.isArray(result.data)||result.data.length!==rows.length)return {ok:false,error:'등록 결과를 확인하지 못했습니다. 목록을 새로고침해 배송 상태를 확인해주세요.'};
  const data=result.data as TrackingBatchRow[];
  const registered=data.filter(row=>row.ok&&row.dispatched!==false).map(row=>row.reference);
  const unchanged=data.filter(row=>row.ok&&row.dispatched===false&&!row.canceledAfterExport).map(row=>row.reference);
  // 사유 코드도 넘긴다 — 다른 주문의 번호로 거절된 행은 화면이 '중복 확인 후 등록'을 연다.
  // 출고지시 뒤 취소된 배송 건(ADR-0046)은 발송처리되지 않고 취소 뒤 출고 발견으로 남았다 — 등록되지 않은 행으로 알린다.
  const failed=[...data.filter(row=>!row.ok).map(row=>({shipmentId:row.reference,reason:shipmentMutationError(row.error??''),...(row.error?{code:row.error}:{})})),
   ...data.filter(row=>row.ok&&row.canceledAfterExport).map(row=>({shipmentId:row.reference,code:'canceled_after_export',
    reason:"취소한 주문의 배송 건이라 발송처리하지 않고 '취소 뒤 출고 발견'으로 기록했습니다. 주문 상세에서 고객 연락·회수를 처리해주세요."}))];
  const deliveries=data.filter(row=>row.ok&&row.dispatched!==false&&row.shipmentId&&row.orderId).flatMap(row=>row.packedShipments??[{orderId:row.orderId!,shipmentId:row.shipmentId!}]);
  let queueWarning=false;
  if(deliveries.length){try{await enqueueOrderShippedEmails([...new Map(deliveries.map(row=>[row.shipmentId,row])).values()]);}catch{queueWarning=true;}}
  if(registered.length||unchanged.length)refreshDispatched();
  const message=registered.length?`운송장 ${registered.length}건을 등록해 배송중으로 옮겼습니다.${queueWarning?' 배송 안내 메일 발송 예약을 확인하지 못했습니다. 주문 상세의 배송 메일 처리 상태에서 확인해주세요.':' 배송 안내 메일은 잠시 뒤 차례로 발송됩니다.'}`
   :unchanged.length?'같은 운송장으로 이미 발송된 배송 건입니다. 그대로 두었습니다.':'운송장을 등록하지 못했습니다.';
  return {ok:true,message,registered,unchanged,failed,queueWarning};
 }catch(error){unstable_rethrow(error);return {ok:false,error:'등록 결과를 확인하지 못했습니다. 목록을 새로고침해 배송 상태를 확인해주세요.'};}
}

/** 발송처리 화면의 배송 방법 팝업(S36-072·S36-X04)이 여는 대상 정보. 고객이 고른 방법·처리 가능 여부·켜진 운영 조건. */
export async function readDispatchDeliveryOptionsAction(ids:unknown):Promise<{ok:true;options:DispatchDeliveryOptions}|{ok:false;error:string}>{
 if(!await dispatchStaff())return {ok:false,error:NO_PERMISSION};
 const keys=selection(ids);
 if(!keys||keys.length>DISPATCH_TARGET_LIMIT)return {ok:false,error:`배송 건을 1~${DISPATCH_TARGET_LIMIT}개 선택해주세요.`};
 try{
  const {data,error}=await (await createClient()).rpc('admin_dispatch_delivery_options',{p_shipment_ids:keys});
  const options=error?null:parseDispatchDeliveryOptions(data);
  return options?{ok:true,options}:{ok:false,error:'배송 방식 정보를 불러오지 못했습니다. 잠시 후 다시 열어주세요.'};
 }catch(error){unstable_rethrow(error);return {ok:false,error:'배송 방식 정보를 불러오지 못했습니다. 잠시 후 다시 열어주세요.'};}
}

export interface DispatchDeliveryRequest{targets:{shipmentId:string;updatedAt:string}[];method:DispatchMethod;reason:string;handoff:DispatchHandoffInput|null;operationId:string}
function dispatchRequest(input:unknown):DispatchDeliveryRequest|null{
 if(typeof input!=='object'||input===null)return null;
 const {targets,method,reason,handoff,operationId}=input as Record<string,unknown>;
 if(!Array.isArray(targets)||!targets.length||targets.length>DISPATCH_TARGET_LIMIT||!DISPATCH_METHODS.includes(method as DispatchMethod)
  ||typeof reason!=='string'||reason.trim().length>DISPATCH_REASON_MAX_LENGTH||typeof operationId!=='string'||!isUuid(operationId))return null;
 const parsed:DispatchDeliveryRequest['targets']=[];
 for(const target of targets){
  const {shipmentId,updatedAt}=(typeof target==='object'&&target!==null?target:{}) as Record<string,unknown>;
  if(typeof shipmentId!=='string'||!isUuid(shipmentId)||typeof updatedAt!=='string'||!INSTANT.test(updatedAt)||parsed.some(row=>row.shipmentId===shipmentId.toLowerCase()))return null;
  parsed.push({shipmentId:shipmentId.toLowerCase(),updatedAt});
 }
 let evidence:DispatchHandoffInput|null=null;
 if(handoff!==null){
  if(typeof handoff!=='object'||!DISPATCH_HANDOFF_METHODS.includes(method as DispatchMethod))return null;
  const fields=handoff as Record<string,unknown>;const keys=['operatorName','providerName','providerPhone','handoffReference','occurredAt'] as const;
  /* 인계한 담당자·인계 확인 내용은 선택이다(migration 20261128101000). 없거나 빈 글이면 싣지 않는다. 배송 업체·기사, 업체 연락처, 인계 시각은 필수다. */
  const optional:readonly string[]=['operatorName','handoffReference'];
  const blank=(key:string)=>fields[key]==null||(typeof fields[key]==='string'&&!(fields[key] as string).trim());
  if(Object.keys(fields).some(key=>!(keys as readonly string[]).includes(key))||keys.some(key=>optional.includes(key)&&blank(key)?false:typeof fields[key]!=='string'||blank(key))||!INSTANT.test(String(fields.occurredAt)))return null;
  evidence=Object.fromEntries(keys.filter(key=>!blank(key)).map(key=>[key,(fields[key] as string).trim()])) as unknown as DispatchHandoffInput;
 }
 return {targets:parsed,method:method as DispatchMethod,reason:reason.trim(),handoff:evidence,operationId:operationId.toLowerCase()};
}
/**
 * 고른 배송 건에 방법을 적용하고, 퀵·직접배송·화물배송이면 실제 인계 기록(배송 업체·연락처·시각, 담당자·확인 내용은 선택)까지 남긴다. 배송비·결제 금액은
 * 그대로이고, 고객이 고른 방법과 다르면 사유가 필요하다. 배송 건마다 결과를 돌려준다.
 */
export async function applyDispatchDeliveryAction(input:unknown):Promise<{ok:true;receipt:DispatchDeliveryReceipt}|{ok:false;error:string}>{
 if(!await dispatchStaff())return {ok:false,error:NO_PERMISSION};
 const request=dispatchRequest(input);
 if(!request)return {ok:false,error:dispatchDeliveryError('invalid_dispatch_delivery_request')};
 try{
  const {data,error}=await (await createClient()).rpc('admin_dispatch_apply_delivery',{p_targets:request.targets,p_method:request.method,
   p_reason:request.reason||null,p_handoff:request.handoff,p_operation_id:request.operationId});
  if(error)return {ok:false,error:dispatchDeliveryError(error.message)};
  const receipt=parseDispatchDeliveryReceipt(data);
  if(!receipt||receipt.operationId!==request.operationId||receipt.results.length!==request.targets.length)return {ok:false,error:dispatchDeliveryError()};
  if(receipt.changed||receipt.handedOff)refreshDispatched();
  return {ok:true,receipt};
 }catch(error){unstable_rethrow(error);return {ok:false,error:dispatchDeliveryError()};}
}
