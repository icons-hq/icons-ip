import { commerceReferenceLabel } from '@/lib/commerce-number';
import { GoodsCustomInputsSummary } from '@/components/shop/GoodsCustomInputs';
import {FULFILLMENT_METHODS,FULFILLMENT_METHOD_LABELS} from '@/lib/goods-fulfillment';
import Link from 'next/link';
import {ConsolePagination,type ConsoleGridColumn} from '@/components/admin/console';
import {AdminNotice,AdminStatusBadge} from '@/components/admin/console/AdminKit';
import {AdminCountCard} from '@/components/admin/console/AdminCountCard';
import {buttonVariants} from '@/components/admin/kit/ui/button';
import {statusTone} from '@/lib/admin/status-tone';
import {ADMIN_VOCABULARY} from '@/lib/admin/vocabulary';
import {SHIPMENT_CONSOLE_TABS,SHIPMENT_SEARCH_FIELDS,isParcelShipment,shipmentConsoleHref,shipmentConsoleNonParcelBatch,shipmentConsoleRowSelectable,shipmentConsoleSelectable,type ShipmentConsoleData} from '@/lib/admin/shipment-dispatch';
import {ShipmentConsoleRowTracking} from './ShipmentConsoleRowTracking';
import {ShipmentConsoleMethodButton} from './ShipmentConsoleMethodButton';
import {OrderPreviewLink,OrderPreviewNewTabLink} from './OrderPreview';
import {adminOrderPreviewHref} from '@/lib/admin/order-preview';
import {ADMIN_PAYMENT_METHOD_OPTIONS,adminOrderDetailHrefFromBack} from '@/lib/admin/orders';
import {formatOrderDateTime,orderReferenceLabel} from '@/lib/orders';
import {orderShipment} from '@/lib/orders/shipment';
import {DELIVERY_METHOD_LABELS} from '@/lib/shipment-delivery';
import {adminDeliveryStatusLabel,adminShipmentStatusLabel} from '@/lib/admin/shipment-status-labels';
import {AdminHelpTip} from '@/components/admin/console/AdminHelpTip';
import {SALES_DISPATCH_HELP} from '@/lib/admin/help/sales-dispatch';
import {ShipmentConsoleGrid,type ShipmentExportStockShortage} from './ShipmentConsoleGrid';
import {ShipmentCollectNote} from './ShipmentCollectNote';
import {krw} from '@/lib/format';
import {DispatchTrackingImportPanel} from './DispatchTrackingImportPanel';
import {DispatchDelayNoteForm} from './DispatchDelayNoteForm';
import {AdminListExportButton} from '@/components/admin/AdminListExportButton';
import {adminListExportHref} from '@/lib/admin/list-export';
import {SALES_DATE_FIELDS,SALES_SORT_OPTIONS,SHIPMENT_PAGE_SIZES} from '@/lib/admin/sales-list';
import {DispatchDeliveryRecordButton} from '@/components/admin/DispatchDeliveryRecordPanel';
import {SalesFilterField,SalesFilterPanel,SalesGuide,SalesResultsHeader,SalesSelect,SalesStatusSummary,kstDayDiff} from '@/components/admin/sales/SalesConsole';
import {SHIPMENT_DELAY_NOTICE_OPTIONS,shipmentDelayNoticeLabel} from '@/lib/admin/shipment-delay-notice';
import {ORDER_DELAY_STATUS_LABELS} from '@/lib/admin/order-delay-notices';
import {ShipmentExtraTrackingsButton} from '@/components/admin/ShipmentExtraTrackingsPanel';
import {ShipmentStatusRevertButton} from '@/components/admin/ShipmentStatusRevertButton';
import {SHIPMENT_REVERT_EMAIL_SENDING,shipmentRevertKind} from '@/lib/admin/shipment-revert';
import {SHIPMENT_DELIVERED_BY_LABELS,SHIPMENT_TRACKING_ATTENTION_LABELS,trackingProgressLabel,type ShipmentTrackingSummary} from '@/lib/admin/shipment-tracking';
import {ChevronDown,Info,PackageCheck,TimerOff,Truck} from 'lucide-react';
import type {ReactNode} from 'react';
/* 발주확인·발송관리와 배송현황 — 템플릿 룩(ADR-0028). 조회 조건·처리 단계·열 구성·처리 순서는 그대로이고 셀 보조 줄은 유틸리티다.
   이름은 하나씩만 쓴다(화면 규칙 4): 배송 건 상태는 '발송 대기·배송중·배송완료', 고객에게 전하는 길은 '배송 방식', 창고에 보냈는지는 '출고지시 보냄 / 보내기 전'. */
const CELL_STACK='flex flex-col items-start gap-0.5';
const CELL_NOTE='text-xs text-muted-foreground';
const CELL_LINK='underline underline-offset-4';
/* 이름·출고지는 한 줄로 자르고 전체 값은 title에 둔다 — 긴 닉네임 하나로 줄 높이가 튀지 않게 한다. 자동 폭 표라 칸마다 최대 폭을 함께 준다. */
const CELL_ONE_LINE='block truncate';
/* 이 날수를 넘겨 배송 중인 건은 표에서 눈에 띄게 적는다. 상태를 바꾸는 판정이 아니라 눈으로 찾기 위한 표시다. */
const LONG_TRANSIT_DAYS=5;
/* 신규주문이 이 날수 넘게 남아 있으면 글자만 진하게 적는다. 색은 위 카드의 발송 지연과 같은 판정인 줄에만 쓴다 — 전 행이 노란색이면 어느 줄이 지연인지 알 수 없다. */
const LONG_WAIT_DAYS=3;
const DAY_MS=86_400_000;
/** 그 시각부터 한국 달력으로 며칠 지났는가. */
const daysSince=(iso:string,now:Date)=>Math.max(0,kstDayDiff(Date.parse(iso),now.getTime()));
/**
 * 위 '발송 지연' 카드와 같은 판정(admin_search_shipments_notice_console의 is_delayed)을 표시용으로 다시 계산해 며칠째인지 돌려준다. 지연이 아니면 null이다.
 * 예약 판매 건은 약속한 발송일을 넘긴 만큼 세고, 일반 건은 발주확인한 날부터 센다.
 */
function dispatchDelayDays(row:ShipmentConsoleData['rows'][number],now:Date):number|null{
 if(row.status!=='ready'||!row.confirmedAt)return null;
 if(row.originalExpectedShipDate){
  if(!row.expectedShipDate)return null;
  const overdue=kstDayDiff(Date.parse(`${row.expectedShipDate}T00:00:00+09:00`),now.getTime());
  return overdue>0?overdue:null;
 }
 return Date.parse(row.confirmedAt)<now.getTime()-3*DAY_MS?daysSince(row.confirmedAt,now):null;
}
/**
 * 배송현황의 추가 운송장(QNA-019)과 택배 추적 표시(QNA-028). 추적 표시는 DB 스위치가 켜진 때만 그린다 — 꺼져 있으면(기본)
 * 이 칸은 대표 운송장과 상태만 그리던 그대로이고, 추가 운송장이 있는 배송 건에만 그 번호가 더해진다.
 */
function TrackingExtras({summary,carriers,autoDelivery}:{summary:ShipmentTrackingSummary;carriers:ShipmentConsoleData['carriers'];autoDelivery:boolean}){
 const progress=autoDelivery?summary.tracking:null;
 return <>
  {summary.extraTrackings.map(extra=>{const shown=orderShipment(carriers,extra.carrier,extra.trackingNumber);const label=`추가 ${shown?.carrierLabel??extra.carrier} ${extra.trackingNumber}`;
   return shown?<a key={extra.id} className={`${CELL_LINK} text-xs tabular-nums whitespace-nowrap`} href={shown.trackingUrl} target="_blank" rel="noreferrer noopener">{label}</a>:<span key={extra.id} className={`${CELL_NOTE} tabular-nums whitespace-nowrap`}>{label}</span>;})}
  {autoDelivery&&summary.deliveredBy?<AdminStatusBadge tone={statusTone('shipmentDeliveredBy',summary.deliveredBy)}>{SHIPMENT_DELIVERED_BY_LABELS[summary.deliveredBy]}</AdminStatusBadge>:null}
  {progress?.attention?<AdminStatusBadge tone={statusTone('trackingAttention',progress.attention)}>{SHIPMENT_TRACKING_ATTENTION_LABELS[progress.attention]}</AdminStatusBadge>:null}
  {progress?<small className={`${CELL_NOTE} tabular-nums`} data-tracking-progress="">{trackingProgressLabel(progress)}</small>:null}
  {progress?.latestEventAt&&(progress.latestLocation||progress.latestDescription)?<small className={`${CELL_NOTE} tabular-nums`} data-tracking-latest="">{formatOrderDateTime(progress.latestEventAt)} {[progress.latestLocation,progress.latestDescription].filter(Boolean).join(' · ')}</small>:null}
  {progress?.held?<AdminStatusBadge tone="warning">자동 배송완료 보류</AdminStatusBadge>:null}
 </>;
}
export function ShipmentConsoleScreen({data,registeredCount,registeredExtraCount,actorId,summaryAside,now=new Date(),canManageSales=true,canReadOrders=true,stockShortage=null}:{data:ShipmentConsoleData;registeredCount?:number|null;registeredExtraCount?:number|null;actorId?:string;
 /** 단계 이름 줄 오른쪽에 둘 상태 표시(자동 발주확인 켜짐·꺼짐). */
 summaryAside?:ReactNode;
 /** 판매 관리 권한. 없으면(물류 출고 권한) 발주확인·합포장 관리·고객 지연 안내(결과 열·이력 포함)·지연 메모 열·목록 엑셀을 숨긴다. 출고·운송장·발송·배송완료는 그대로다. */
 canManageSales?:boolean;
 /**
  * 주문 조회 권한(sales.read). 없으면 출고 전용 운영자(1014-084 "수령인 정보만")다 — 구매자 열·구매자 검색·결제수단 거르기·결제일 기준·금액순 정렬과
  * 주문 상세로 가는 링크·목록 위 상세 팝업(S36-075)을 두지 않고, 택배 외 배송은 이 화면의 팝업에서 인계·수령을 기록한다. DB도 같은 값을 비워 보낸다.
  */
 canReadOrders?:boolean;
 /** 배송 경과일 기준 시각. 테스트 주입용. */
 now?:Date;
 /** 창고 재고보다 출고할 주문이 많은 옵션(1007-011). 출고지시 내려받기 확인 단계에서 다시 알린다(QA 라운드 1 m9). */
 stockShortage?:ShipmentExportStockShortage|null}){
 const {surface,filters,rows,origins,carriers}=data;const isDispatch=surface==='dispatch';
 const currentHref=shipmentConsoleHref(surface,filters);
 /* 1440 화면(표 폭 약 1,090px)에 주요 열이 가로 스크롤 없이 들어오게 나눈다(QA 라운드 1 M1-a). 상품·옵션은 폭을 비워 남는 자리를 모두 받고,
    거의 '택배'인 배송 방식은 뒤로 보낸다. 구매자는 수령인 칸 아래 줄에 두고, 발송 대기·지연 탭의 운송장 입력은 발송 상태 칸 아래에 둔다.
    지연 안내 결과는 지연 탭이나 그 조건으로 찾을 때만 기본으로 보인다(조회항목 설정에서 언제든 켤 수 있다). */
 const showDelayNotice=isDispatch&&(filters.tab==='delayed'||Boolean(filters.delayNotice));
 /* 고객 지연 안내 결과·지연 메모는 판매 관리(고객 응대) 일이다. */
 const delayNoticeColumn=isDispatch&&canManageSales,delayNoteColumn=filters.tab==='delayed'&&canManageSales;
 /* S36-072: 발송 대기·지연 탭은 줄마다 택배사·운송장 칸을 두어 그 자리에서 발송처리한다. 배송 방식은 발주·발송 화면 전체에서 줄의 [방식 바꾸기]로 바꾼다. */
 const rowTracking=isDispatch&&(filters.tab==='ready'||filters.tab==='delayed');
 const activeCarriers=carriers.filter(carrier=>carrier.active).map(({code,label})=>({code,label}));
 const columns:ConsoleGridColumn[]=[{key:'reference',label:'배송건번호 / 주문번호',width:'184px'},{key:'items',label:'상품 · 옵션'},
  {key:'origin',label:'출고지',width:'72px'},
  {key:'recipient',label:canReadOrders?'수령인 / 구매자':'수령인',width:'96px'},{key:'time',label:isDispatch?'주문 / 발주확인':'발송 / 배송완료',width:'156px'},
  {key:'tracking',label:rowTracking?'발송 · 운송장':isDispatch?'발송·인계':'배송·수령 확인',width:rowTracking?'200px':isDispatch?'132px':'206px'},
  ...(delayNoticeColumn?[{key:'notice',label:'지연 안내 결과',width:'128px',required:showDelayNotice,defaultVisible:showDelayNotice}]:[]),...(delayNoteColumn?[{key:'delay',label:'지연 메모',width:'260px'}]:[]),
  {key:'method',label:'배송 방식',width:isDispatch?'96px':'84px',...(isDispatch?{}:{defaultVisible:false})}];
 /* S36-X04: 택배가 섞인 발송 대기 목록에서는 출고지시 전체 선택을 지키려고 택배 외 행에 체크칸을 두지 않는다. 작업 막대에서 방법별 필터로 모아 고르게 안내한다. */
 const nonParcelReady=isDispatch&&filters.tab==='ready'&&!shipmentConsoleNonParcelBatch('ready',filters.method)
  ?rows.filter(row=>row.status==='ready'&&row.delivery&&['quick','pickup','direct','freight'].includes(row.delivery.method)):[];
 const nonParcelMethods=[...new Set(nonParcelReady.map(row=>row.delivery!.method))];
 /* 처리 막대 끝의 작은 회색 글자는 지나치기 쉬웠다(QA 라운드 1 m5). 막대 한 줄을 차지하는 본문 크기 안내와 버튼 모양 필터 링크로 둔다. */
 const workbarNote=nonParcelReady.length?<span className="flex basis-full flex-wrap items-center gap-x-2 gap-y-1.5 text-sm text-foreground" data-non-parcel-hint="">
  <Info aria-hidden="true" className="size-4 shrink-0 text-info"/>
  택배 외 배송 건 {nonParcelReady.length}건은 여기서 고를 수 없습니다. 배송 방식별로 모아 [택배 외 발송처리]로 처리합니다:
  {nonParcelMethods.map(method=><Link className={buttonVariants({variant:'outline',size:'xs'})} data-slot="button" href={shipmentConsoleHref('dispatch',filters,{method,page:1})} key={method}>{DELIVERY_METHOD_LABELS[method]} {nonParcelReady.filter(row=>row.delivery!.method===method).length}건만 보기</Link>)}
 </span>:isDispatch&&filters.tab==='new'&&!canManageSales?<span className="flex basis-full items-center gap-x-2 text-sm text-foreground" data-receipt-hint="">
  <Info aria-hidden="true" className="size-4 shrink-0 text-info"/>
  발주확인은 계정 주매니저가 합니다. 물류 계정은 발송 대기부터 처리합니다.
 </span>:null;
 /* 택배 외 수령 확인을 어디서 기록하는지. 출고 전용 운영자(1014-084)는 주문 상세를 열 수 없어 행의 인계·수령 확인 팝업을 가리킨다(QA 라운드 1 m7). */
 const receiptPlace=canReadOrders?'주문 상세':"줄의 '인계·수령 확인'";
 const gridRows=rows.map(row=>{
  const parcel=isParcelShipment(row);const tracking=parcel?orderShipment(carriers,row.carrier,row.trackingNumber):null;
  const methodLabel=row.delivery?DELIVERY_METHOD_LABELS[row.delivery.method]:parcel?'택배':'확인 필요';
  const detailHref=adminOrderDetailHrefFromBack(row.orderId,shipmentConsoleHref(surface,filters));
  const transitDays=!isDispatch&&row.status==='shipping'&&row.shippedAt?daysSince(row.shippedAt,now):0;
  /* 며칠 묵은 주문이 표에서 바로 보이게 한다. 신규주문은 주문한 날부터 센다. */
  const waitingDays=isDispatch&&row.status==='ready'?daysSince(row.confirmedAt??row.createdAt,now):0;
  const delayDays=isDispatch?dispatchDelayDays(row,now):null;
  const reference=commerceReferenceLabel(row.id, row.shipmentNumber);
  const revertKind=isDispatch?null:shipmentRevertKind(row.status,parcel);
  /* 운송장 입력은 지금 발송할 수 있는 택배 건(예약 재고 할당·제작 완료)에만 발송 상태 아래에 둔다. 막힌 건은 위 배지가 이유를 말한다.
     택배 외 건은 이 칸의 인계·수령 확인으로 처리하므로 따로 안내하지 않는다(QA 라운드 1 m7). */
  const trackingInput=!rowTracking||!parcel?null:row.status==='ready'&&shipmentConsoleSelectable(row,'ready')
   ?<ShipmentConsoleRowTracking carriers={activeCarriers} defaultCarrier={origins.find(origin=>origin.id===row.originId)?.defaultCarrier??null} reference={reference} shipmentId={row.id}/>
   :<span className={CELL_NOTE}>{row.fulfillmentHold?'출고 보류 중이라 운송장을 입력할 수 없습니다. 주문 상세에서 보류를 확인해주세요.':row.partialCancelInProgress?'운송장은 부분 취소 처리가 끝난 뒤 입력합니다.':'운송장은 예약 입고 확인·제작 완료 뒤 입력합니다.'}</span>;
  /* 발송처리 화면이나 주문 상세에서 고객이 고른 방식과 다르게 바꾼 건을 표시한다(QA 라운드 1 m3). */
  const customerMethod=row.delivery?.customerMethod;
  const methodNote=customerMethod&&row.delivery&&customerMethod!==row.delivery.method?<small className={CELL_NOTE} data-method-changed="">고객 선택 {DELIVERY_METHOD_LABELS[customerMethod]}에서 변경</small>:null;
  /* 출고지시 보내기 전인 발송 대기 건만 방식을 바꿀 수 있다(배송없음·디지털은 구매 때 정한 방식). 정확한 판정은 팝업이 서버에서 읽는다. */
  const methodChangeable=isDispatch&&row.status==='ready'&&!row.exportedAt&&!row.trackingNumber&&row.delivery?.method!=='none'&&row.delivery?.method!=='digital';
  return {id:row.id,selectable:shipmentConsoleRowSelectable(row,filters.tab,filters.method),selectLabel:`배송 건 ${reference} 선택`,cells:[
   /* S36-075: 배송건번호·주문번호를 누르면 같은 목록 위에 주문 상세 팝업을 연다(닫으면 목록·선택·스크롤 그대로). 새 탭 열기는 옆 아이콘(보조)이다. */
   /* 새 탭 아이콘은 배송건번호 줄에 둔다 — 20자리 주문번호 줄이 칸 폭(1440 화면)을 넘지 않게 한다. */
   <div key="id" className={CELL_STACK}><span className="flex items-center gap-1">{canReadOrders?<OrderPreviewLink
    href={adminOrderPreviewHref(currentHref,row.orderId)}
    label={`배송 건 ${reference}의 주문 상세 팝업 열기`}
   >{reference}</OrderPreviewLink>:<span className="font-medium tabular-nums">{reference}</span>}
    {canReadOrders?<OrderPreviewNewTabLink href={detailHref} label={`주문 ${orderReferenceLabel(row.orderId, row.orderNumber)} 상세 열기 (새 탭)`}/>:null}</span>{canReadOrders?<OrderPreviewLink
    tabStop={false}
    className={`${CELL_NOTE} tabular-nums whitespace-nowrap underline-offset-4 hover:underline`}
    href={adminOrderPreviewHref(currentHref,row.orderId)}
    label={`주문 ${orderReferenceLabel(row.orderId, row.orderNumber)} 상세 팝업 열기`}
   >주문 {orderReferenceLabel(row.orderId, row.orderNumber)}</OrderPreviewLink>:<small className={`${CELL_NOTE} tabular-nums whitespace-nowrap`}>주문 {orderReferenceLabel(row.orderId, row.orderNumber)}</small>}{row.pack?<AdminStatusBadge tone="neutral">합포장 {row.pack.count}건</AdminStatusBadge>:null}
    {/* 착불은 읽기 전용으로 모든 출고 담당에게 보인다(2026-11-12 "착불 금액은 보이게"). 합포장 만들기·해제는 판매 관리 권한의 합포장 관리에서 한다. */}
    {row.pack?.collectFee?<small className={`${CELL_NOTE} tabular-nums`}>합포장 착불 합계 {krw(row.pack.collectFee)}</small>:null}
    {row.collect?<ShipmentCollectNote collect={row.collect}/>:null}</div>,
   /* 출고 전 대조에 쓰는 칸이라 품목·옵션·수량을 줄이지 않는다(10/14 회의 요청). 긴 이름은 잘지 않고 줄을 바꾸며, 수량은 첫 줄 오른쪽에 둔다. */
   <ul key="items" className="flex min-w-44 flex-col gap-1">{row.items.map(item=><li key={item.id}><span className="flex min-w-0 items-baseline gap-1"><span className="min-w-0 flex-1 wrap-anywhere">{item.name}{item.variantName?` · ${item.variantName}`:''}</span><span className="shrink-0 whitespace-nowrap">× {item.qty}</span></span><GoodsCustomInputsSummary selection={item.customInputs} /></li>)}</ul>,
   <span key="origin" className={`${CELL_ONE_LINE} max-w-12`} title={row.originName}>{row.originName}</span>,
   <span key="recipient" className={CELL_STACK}><span className={`${CELL_ONE_LINE} max-w-18`} title={row.recipientName||undefined}>{row.recipientName||'수령인 없음'}</span>
    {canReadOrders?<small aria-label={`구매자 ${row.buyerName}`} className={`${CELL_ONE_LINE} max-w-18 ${CELL_NOTE}`} title={row.buyerName}>{row.buyerName}</small>:null}</span>,
   <div key="time" className={`${CELL_STACK} tabular-nums whitespace-nowrap`}>{formatOrderDateTime(isDispatch?row.createdAt:row.shippedAt??row.createdAt)}{isDispatch&&!row.confirmedAt?<AdminStatusBadge tone="warning">발주확인 전</AdminStatusBadge>:<small className={CELL_NOTE}>{(isDispatch?row.confirmedAt:row.deliveredAt)?formatOrderDateTime((isDispatch?row.confirmedAt:row.deliveredAt)!):'배송완료 전'}</small>}</div>,
   !parcel?<div key="method-action" className={CELL_STACK}>{row.delivery?<AdminStatusBadge tone={statusTone('shipment',row.status)}>{adminDeliveryStatusLabel(row.delivery.method,row.status)}</AdminStatusBadge>:<AdminStatusBadge tone="warning">배송 방식 확인 필요</AdminStatusBadge>}
    {/* 주문 조회 권한이 있으면 주문 상세에서 처리한다. 출고 전용 운영자(1014-084)는 택배 외 실물 배송의 인계·수령을 이 화면의 팝업에서 기록하고,
        구매자 내려받기로 끝나는 디지털 파일이나 방식을 아직 알 수 없는 건은 주문 상세를 열 권한이 없으니 글자로만 둔다. */}
    {canReadOrders?<Link className={CELL_LINK} href={detailHref} target="_blank" rel="noopener noreferrer">{row.delivery?.method==='digital'?'디지털 파일 제공 이력':`${methodLabel} 인계·수령 확인`}</Link>
     :row.delivery&&row.delivery.method!=='digital'?<DispatchDeliveryRecordButton shipmentId={row.id} shipmentNumber={row.shipmentNumber} label={`${methodLabel} 인계·수령 확인`}/>
     :<span className={CELL_NOTE}>{row.delivery?.method==='digital'?'디지털 파일 제공 이력':`${methodLabel} 인계·수령 확인`}은 주문 상세에서 합니다.</span>}</div>:
    isDispatch?<div key="export" className={CELL_STACK}>{delayDays!==null?<AdminStatusBadge tone="danger">발송 지연 · {delayDays}일째</AdminStatusBadge>:null}
      {filters.tab==='new'?<span className={waitingDays>=LONG_WAIT_DAYS?'text-xs font-semibold text-warning tabular-nums':CELL_NOTE}>{waitingDays?`${waitingDays}일째 대기`:'오늘 주문'}</span>:<AdminStatusBadge tone={row.exportedAt?'success':'neutral'}>{row.exportedAt?'출고지시 보냄':'출고지시 보내기 전'}</AdminStatusBadge>}
      {row.preorderReady===false?<AdminStatusBadge tone="warning">예약 입고 확인 필요</AdminStatusBadge>:null}{row.fulfillmentHold?row.status==='ready'?<AdminStatusBadge tone={statusTone('fulfillmentHold','blocked')} data-fulfillment-hold="">출고 보류 · 출고 불가</AdminStatusBadge>:<AdminStatusBadge tone={statusTone('fulfillmentHold','shipped')} data-fulfillment-hold="">출고 보류·결제 확인 필요</AdminStatusBadge>:null}{row.partialCancelInProgress?<AdminStatusBadge tone="warning">부분 취소 진행 중 · 출고 불가</AdminStatusBadge>:null}{row.production&&row.production.count>0?<p>{canReadOrders?<Link className={CELL_LINK} href={detailHref}>주문제작 {row.production.completed}/{row.production.count}건 완료{row.production.ready?'':' · 제작 완료 전 발송 불가'}</Link>:<span>주문제작 {row.production.completed}/{row.production.count}건 완료{row.production.ready?'':' · 제작 완료 전 발송 불가'}</span>}</p>:null}
      {trackingInput}</div>:
    <div key="tracking" className={CELL_STACK}>{transitDays>=LONG_TRANSIT_DAYS?<AdminStatusBadge tone="warning">{transitDays}일째 배송중</AdminStatusBadge>:<AdminStatusBadge tone={statusTone('shipment',row.status)}>{adminShipmentStatusLabel(row.status)}</AdminStatusBadge>}{tracking?<a className={`${CELL_LINK} tabular-nums whitespace-nowrap`} href={tracking.trackingUrl} target="_blank" rel="noreferrer noopener">{tracking.carrierLabel} {tracking.trackingNumber}</a>
      /* H-03: 무엇이 없고 어디서 넣는지 말한다. 번호는 있는데 조회 링크를 만들 수 없으면(등록 목록에 없는 택배사 등) 번호를 그대로 보인다. */
      :row.trackingNumber?<span className={`${CELL_NOTE} tabular-nums`} data-tracking-unlinked="">{row.trackingNumber} · 조회 링크 없음</span>
      :<><AdminStatusBadge tone="warning">운송장 없음</AdminStatusBadge>{canReadOrders?<small className={CELL_NOTE}>넣으려면 {ADMIN_VOCABULARY.orderSearch}의 [운송장 수정]</small>:null}</>}
     {row.fulfillmentHold?<AdminStatusBadge tone={statusTone('fulfillmentHold','shipped')} data-fulfillment-hold="">출고 보류·결제 확인 필요</AdminStatusBadge>:null}
     {row.trackingSummary?<TrackingExtras summary={row.trackingSummary} carriers={carriers} autoDelivery={data.autoDelivery===true}/>:null}
     {row.trackingSummary&&tracking&&(row.status==='shipping'||row.status==='delivered')?<ShipmentExtraTrackingsButton shipmentId={row.id} reference={reference} carriers={carriers} defaultCarrier={row.carrier} extras={row.trackingSummary.extraTrackings}/>:null}
     {/* 배송 상태 정정(ADR-0045): 판매 관리 권한만. 배송 중은 발송 대기로, 배송완료는 배송 중으로 한 단계 되돌린다. */}
     {canManageSales&&revertKind?<ShipmentStatusRevertButton shipmentId={row.id} reference={reference} kind={revertKind} expected={revertKind==='delivery'?row.deliveredAt:row.trackingNumber}
      packCount={row.pack?.count??null} trackingLabel={tracking?`${tracking.carrierLabel} ${tracking.trackingNumber}`:row.trackingNumber}
      blockedReason={revertKind==='dispatch'&&row.emailSending?SHIPMENT_REVERT_EMAIL_SENDING:null}/>:null}</div>,
   ...(delayNoticeColumn?[<div key="notice" className={CELL_STACK}><AdminStatusBadge tone={row.delayNotice?statusTone('delayNotice',row.delayNotice.status):'warning'}>{shipmentDelayNoticeLabel(row.delayNotice?.status)}</AdminStatusBadge>
    {row.delayNotice?.requestedAt?<><small className={CELL_NOTE}>앱 {ORDER_DELAY_STATUS_LABELS[row.delayNotice.inAppStatus??'prepared']} · 이메일 {ORDER_DELAY_STATUS_LABELS[row.delayNotice.emailStatus??'unknown']}</small><small className={`${CELL_NOTE} tabular-nums`}>{formatOrderDateTime(row.delayNotice.requestedAt)}</small></>:null}</div>]:[]),
   ...(delayNoteColumn?[<DispatchDelayNoteForm key="delay" orderId={row.orderId} reference={orderReferenceLabel(row.orderId, row.orderNumber)} note={row.delayReason?{reason:row.delayReason,expectedShipDate:row.expectedShipDate,updatedAt:row.updatedAt}:null}/>]:[]),
   methodChangeable?<div key="method" className={CELL_STACK}><span>{methodLabel}</span>{methodNote}<ShipmentConsoleMethodButton reference={reference} shipmentId={row.id}/></div>
    :<div key="method" className={CELL_STACK}><span>{methodLabel}</span>{methodNote}</div>,
  ]};
 });
 /* 운송장 올리기(창고 회신)는 발송 대기·지연·배송중 탭의 매일 일이다. 그 탭에서는 목록 머리의 버튼으로 두어 표를 밀지 않고, 신규주문·배송완료 탭에서는 표 아래로 비킨다. 표가 100줄까지 길어져 어느 탭이든 표 위·아래 한쪽에만 고정하지 않는다.
    위치는 CSS order로만 바꾼다. React 트리의 자리가 탭마다 달라지면 패널이 다시 마운트돼 붙여넣은 내용·고른 파일·실패 보고가 사라진다. */
 const importFirst=filters.tab==='ready'||filters.tab==='delayed'||filters.tab==='transit';
 const importPanel=<DispatchTrackingImportPanel carriers={carriers} originId={filters.originId} shippingHref={shipmentConsoleHref('shipping',filters,{tab:'transit',page:1})}/>;
 const trackingImport=<div className={importFirst?'min-w-0 has-[details[open]]:basis-full':'order-last min-w-0 basis-full'} data-shipment-import-slot=""><details className={importFirst?'group':'group rounded-lg border'} data-shipment-import="">
   <summary className={importFirst?`${buttonVariants({variant:'outline'})} cursor-pointer list-none [&::-webkit-details-marker]:hidden`:'flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2.5 font-medium [&::-webkit-details-marker]:hidden'} data-slot={importFirst?'button':undefined}>운송장 올리기<ChevronDown aria-hidden="true" className={importFirst?'transition-transform group-open:rotate-180':'size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180'}/></summary>
   <div className={importFirst?'mt-2 rounded-lg border':undefined}>{importPanel}</div>
  </details></div>;
 /* 오래 배송 중인 건수는 지금 읽어 온 줄로 센다(기본 정렬이 오래된 순이라 위 페이지에 모인다). 새 집계를 만들지 않으므로 다음 쪽이 있으면 이 페이지 기준이라고 밝힌다. */
 const longTransit=!isDispatch&&filters.tab==='transit'?rows.filter(row=>row.status==='shipping'&&row.shippedAt&&daysSince(row.shippedAt,now)>=LONG_TRANSIT_DAYS).length:null;
 return <section className="flex min-w-0 flex-col gap-4 text-sm" data-shipment-console={surface}>
  {/* S-07: 처리 순서는 탭 순서(신규주문 → 발송 대기 → 발송 지연)가 말한다. 화면에 보이지 않는 것만 한 줄씩 남긴다. */}
  <SalesGuide title={isDispatch?'신규주문 확인부터 출고지별 발송까지 처리할 수 있습니다.':'발송한 배송 건과 실제 배송완료 상태를 확인할 수 있습니다.'}>
   <p>{isDispatch?`퀵·직접배송·화물배송은 배송 방식별로 모아 [택배 외 발송처리]로 인계를 한 번에 기록합니다. 방문수령·배송없음의 수령 완료는 ${receiptPlace}에서 확인합니다.`:`택배 외 배송 건의 수령 완료는 ${receiptPlace}에서 확인합니다.`}</p>
   {!isDispatch&&data.autoDelivery?<p>택배 추적이 켜져 있습니다. 대표·추가 운송장이 모두 도착한 택배 건은 가장 늦은 도착 시각으로 자동 배송완료됩니다. &lsquo;자동 배송완료 보류&rsquo;로 표시된 건은 골라서 배송완료합니다.</p>:null}
  </SalesGuide>
  <SalesStatusSummary aside={summaryAside} label="배송 처리 단계 · 배송 건 기준" items={SHIPMENT_CONSOLE_TABS[surface].map(tab=>({active:tab.id===filters.tab,label:tab.label,count:data.counts[tab.id],urgent:tab.id==='delayed'&&data.counts.delayed>0,tone:tab.id==='new'?'warning' as const:undefined,icon:tab.id==='transit'?Truck:tab.id==='delivered'?PackageCheck:undefined,href:shipmentConsoleHref(surface,filters,{tab:tab.id,page:1})}))}
   extra={longTransit===null?undefined:<AdminCountCard count={longTransit} icon={TimerOff} label={`${LONG_TRANSIT_DAYS}일 이상 배송`} tone="warning" unit={data.total>rows.length?'건 (이 페이지)':'건'}/>}/>
  {!isDispatch&&registeredCount?<AdminNotice role="status" tone="success">운송장 {registeredCount.toLocaleString('ko-KR')}건을 등록했습니다.{registeredExtraCount?` 분리배송 추가 운송장 ${registeredExtraCount.toLocaleString('ko-KR')}개를 함께 저장했습니다.`:''} 배송 안내 메일은 잠시 뒤 차례로 발송됩니다.</AdminNotice>:null}
  <SalesFilterPanel currentHref={currentHref} id={`sales-${surface}`}
   hiddenFieldExclusions={['delayNotice']}
   date={{from:filters.from,to:filters.to,field:filters.dateField??'ordered',options:SALES_DATE_FIELDS.filter(option=>option.value!=='settled'&&(canReadOrders||option.value!=='paid'))}}
   search={{value:filters.query,field:filters.field??'all',options:canReadOrders?SHIPMENT_SEARCH_FIELDS:SHIPMENT_SEARCH_FIELDS.filter(option=>option.value!=='buyer'),placeholder:canReadOrders?'배송건번호 · 주문번호 · 구매자':'배송건번호 · 주문번호 · 수령인'}}
   resetHref={`/admin/sales/${surface}?tab=${filters.tab}`}
   moreActive={Boolean(filters.method||filters.originId||(canReadOrders&&filters.paymentMethod)||filters.delayNotice)}
   more={<>
   {/* S-08: 처리상태는 위 건수 카드(탭)가 고른다 — 같은 값을 조건에 한 번 더 두지 않는다. 검색해도 지금 탭에 머물도록 값만 싣는다(주소 계약 그대로). */}
   <input type="hidden" name="tab" value={filters.tab}/>
   <SalesFilterField label="배송 방식" htmlFor="sales-shipment-method"><SalesSelect id="sales-shipment-method" name="method" value={filters.method??''}
    options={[{value:'',label:'전체'},...FULFILLMENT_METHODS.map(method=>({value:method,label:FULFILLMENT_METHOD_LABELS[method]}))]}/></SalesFilterField>
   <SalesFilterField label="출고지" htmlFor="sales-shipment-origin"><SalesSelect id="sales-shipment-origin" name="originId" value={filters.originId??''}
    options={[{value:'',label:'전체 출고지'},...origins.map(origin=>({value:origin.id,label:origin.name}))]}/></SalesFilterField>
   {canReadOrders?<SalesFilterField label="결제수단" htmlFor="sales-shipment-payment"><SalesSelect id="sales-shipment-payment" name="paymentMethod" value={filters.paymentMethod??''}
    options={ADMIN_PAYMENT_METHOD_OPTIONS}/></SalesFilterField>:null}
   {/* 열 이름과 같은 이름을 쓴다(화면 규칙 4). '발송 처리'가 고객이 받았다는 뜻이 아니라는 설명은 "?" 한 곳에 둔다(규칙 3). */}
   {delayNoticeColumn?<SalesFilterField label="지연 안내 결과" htmlFor="sales-shipment-delay-notice"><SalesSelect id="sales-shipment-delay-notice" name="delayNotice" value={filters.delayNotice??''} options={SHIPMENT_DELAY_NOTICE_OPTIONS}/><AdminHelpTip help={SALES_DISPATCH_HELP.delayNoticeResult} label="지연 안내 결과"/></SalesFilterField>:null}
   </>}/>
  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-3 rounded-xl border bg-card p-4 text-card-foreground" data-sales-results="">
  <div className="min-w-0 flex-1 basis-96">
  <SalesResultsHeader currentHref={currentHref} total={data.total} pageSize={data.pageSize} pageSizes={SHIPMENT_PAGE_SIZES} sort={filters.sort??'oldest'} unit="개 배송 건"
   sortOptions={canReadOrders?SALES_SORT_OPTIONS:SALES_SORT_OPTIONS.filter(option=>option.value!=='amount_high'&&option.value!=='amount_low')}>
   {canManageSales?<AdminListExportButton href={adminListExportHref(surface,currentHref)} total={data.total}/>:null}
  </SalesResultsHeader>
  </div>
  {trackingImport}
  <div className="flex min-w-0 basis-full flex-col gap-3">
  <ShipmentConsoleGrid actorId={actorId} rows={rows} columns={columns} gridRows={gridRows} tab={filters.tab} origins={isDispatch?origins:[]} originId={filters.originId}
   currentHref={shipmentConsoleHref(surface,filters)} readyHref={shipmentConsoleHref('dispatch',filters,{tab:'ready',page:1})} methodFilter={filters.method??null} dispatchActions={isDispatch} canManageSales={canManageSales} canReadOrders={canReadOrders} workbarNote={workbarNote}
   stockShortage={isDispatch?stockShortage:null}/>
  <ConsolePagination label="배송 건 페이지" page={filters.page} pageSize={data.pageSize} total={data.total} hrefForPage={page=>shipmentConsoleHref(surface,filters,{page})}/>
  </div>
  </div>
 </section>;
}
