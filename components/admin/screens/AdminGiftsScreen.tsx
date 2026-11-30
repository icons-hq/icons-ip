'use client';
import Link from 'next/link';
import { ConsoleGrid, ConsolePagination, type ConsoleGridColumn } from '@/components/admin/console';
import { EncryptedWorkbookDownloadButton } from '@/components/admin/EncryptedWorkbookDownloadButton';
import { SalesFilterField, SalesFilterPanel, SalesGuide, SalesResultsTitle, SalesSelect, kstDayDiff } from '@/components/admin/sales/SalesConsole';
import { AdminStatusBadge } from '@/components/admin/console/AdminKit';
import { Button } from '@/components/admin/kit/ui/button';
import { statusTone } from '@/lib/admin/status-tone';
import { ADMIN_GIFT_STATES, ADMIN_GIFT_STATE_LABELS, adminGiftsHref, adminGiftsQuery, type AdminGiftData, type AdminGiftRow, type AdminGiftState } from '@/lib/admin/gifts';
import { formatOrderDateTime } from '@/lib/orders';

/* 1440 화면(표 폭 약 1,100px)에 기한·연결 주문번호까지 들어오게 나눈다. 상품·옵션은 폭을 비워 남는 자리를 받고, 대부분 비어 있는 수락일은 맨 뒤로 보낸다.
   선물에는 운영자가 쓰는 번호가 없다(내부 번호 끝 8자는 번호가 아니다). 줄은 상태·보낸 사람·받는 사람·상품으로 알아본다.
   연결 주문번호 칸은 20자리 주문번호가 다 보이는 폭이다(배송비 청구 내역의 주문번호 칸 156px이 기준). */
const columns: ConsoleGridColumn[] = [
  { key: 'state', label: '상태', width: '100px', required: true },
  { key: 'sender', label: '보낸 사람', width: '100px' }, { key: 'recipient', label: '받는 사람', width: '100px' },
  { key: 'goods', label: '상품·옵션' }, { key: 'quantity', label: '총 수량', width: '64px', align: 'end' },
  { key: 'created', label: '선물 생성일', width: '146px' }, { key: 'expires', label: '수락·주문 기한', width: '150px' },
  { key: 'order', label: '연결 주문번호', width: '160px' }, { key: 'accepted', label: '수락일', width: '146px', defaultVisible: false },
];
/* 기한을 지키려면 받는 사람·보낸 사람이 움직여야 하는 상태. 끝난 선물에는 남은 날을 적지 않는다. */
const isOpenGift = (state: AdminGiftState) => state === 'awaiting_acceptance' || state === 'accepted';
/** 조회 시각 기준(서버 값이라 다시 그려도 같다) 한국 달력으로 며칠 남았는가. */
const daysLeft = (expiresAt: string, asOf: string) => kstDayDiff(Date.parse(asOf), Date.parse(expiresAt));
/* 오늘·내일 끝나는 건만 색을 입힌다 — 전 행이 같은 회색이라 급한 건을 찾을 수 없었다. */
function DeadlineCell({ row, asOf }: { row: AdminGiftRow; asOf: string }) {
  const left = daysLeft(row.expiresAt, asOf);
  return <div className="flex flex-col items-start gap-0.5"><span className="tabular-nums whitespace-nowrap">{formatOrderDateTime(row.expiresAt)}</span>
    {!isOpenGift(row.state) ? null : left <= 1
      ? <AdminStatusBadge tone="warning">{left < 0 ? '기한 지남' : left === 0 ? '오늘 종료' : '내일 종료'}</AdminStatusBadge>
      : <small className="text-xs text-muted-foreground">{left}일 남음</small>}
  </div>;
}
export function AdminGiftsScreen({ data }: { data: AdminGiftData }) {
  const filters = data.filters, query = adminGiftsQuery(filters, false), currentHref = adminGiftsHref(filters);
  const closing = data.rows.filter(row => isOpenGift(row.state) && daysLeft(row.expiresAt, data.asOf) <= 1).length;
  const gridRows = data.rows.map(row => ({ id: row.id, cells: [<AdminStatusBadge key="state" tone={statusTone('gift', row.state)}>{ADMIN_GIFT_STATE_LABELS[row.state]}</AdminStatusBadge>,
    <span className="block max-w-19 truncate" key="sender" title={row.senderName}>{row.senderName}</span>, <span className="block max-w-19 truncate" key="recipient" title={row.recipientName ?? undefined}>{row.recipientName ?? '수락 전'}</span>, <span className="block min-w-48" key="goods">{row.goodsLabel}</span>, row.quantity, formatOrderDateTime(row.createdAt), <DeadlineCell asOf={data.asOf} key="expires" row={row} />,
    /* 선물 조회(admin_list_gifts)가 연결 주문의 주문번호(orderNumber)를 준다 — 번호가 링크 글자이고 누르면 그 주문 상세로 간다. 번호를 못 받은 줄(번호를 싣기 전 응답)만 가는 곳을 말한다. */
    row.orderId ? <Link key="order" className="font-medium tabular-nums underline-offset-4 hover:underline" href={`/admin/sales/orders/${row.orderId}`}>{row.orderNumber ?? '주문 상세'}</Link> : '주문 전',
    row.acceptedAt ? formatOrderDateTime(row.acceptedAt) : '—'] }));
  return <section aria-label="선물 내역" className="flex min-w-0 flex-col gap-4 text-sm" data-admin-gifts="">
    <SalesGuide title="받는 사람이 수락한 뒤 보낸 사람이 결제합니다."><p>결제금액·배송지·배송 상태는 연결 주문번호를 눌러 주문 상세에서 봅니다.</p></SalesGuide>
    <SalesFilterPanel currentHref={currentHref} id="sales-gifts" search={{ value: filters.query, placeholder: '보낸 사람 · 받는 사람 · 상품' }}>
      <SalesFilterField label="선물 상태" htmlFor="sales-gifts-state"><SalesSelect id="sales-gifts-state" name="state" value={filters.state ?? 'all'}
        options={[{ value: 'all', label: '전체' }, ...ADMIN_GIFT_STATES.map(state => ({ value: state, label: ADMIN_GIFT_STATE_LABELS[state] }))]} /></SalesFilterField>
    </SalesFilterPanel>
    <div className="flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-4 text-card-foreground" data-sales-results="">
    {/* 목록 머리를 표 도구줄에 올려 조회항목 설정이 혼자 한 줄을 차지하지 않게 한다. */}
    <ConsoleGrid caption="선물 목록" preferencesKey="sales-gifts" columns={columns} emptyLabel="검색 조건에 맞는 선물이 없습니다."
      rows={gridRows}><div className="flex flex-wrap items-center gap-2" data-sales-results-heading=""><div className="mr-auto flex flex-wrap items-center gap-2"><SalesResultsTitle total={data.total} />{closing ? <AdminStatusBadge tone="warning">오늘·내일 종료 {closing}건{data.total > data.rows.length ? ' (이 페이지)' : ''}</AdminStatusBadge> : null}</div>
      <form method="get" action="/admin/sales/gifts" className="flex flex-wrap items-center gap-1.5 print:hidden" key={currentHref}>
        {[...query].map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
        <SalesSelect name="pageSize" value={String(filters.pageSize)} options={[50, 100, 200].map(size => ({ value: String(size), label: `${size}개씩 보기` }))} label="목록 수" size="sm" />
        <Button size="sm" type="submit" variant="outline">적용</Button></form>
      <EncryptedWorkbookDownloadButton href={`/api/admin/gifts/export${query.size ? `?${query}` : ''}`} label="엑셀 다운로드" disabled={data.total > 10000} />
    </div></ConsoleGrid>
    <ConsolePagination label="선물 목록 페이지" page={data.page} pageSize={data.pageSize} total={data.total} hrefForPage={page => adminGiftsHref(filters, page)} />
    <p className="text-muted-foreground">현재 검색 조건의 전체 선물을 받습니다. 최대 10,000건이며 내려받은 기록이 남습니다.</p></div>
  </section>;
}
