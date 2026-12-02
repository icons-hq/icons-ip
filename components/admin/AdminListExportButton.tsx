'use client';

import { useId } from 'react';
import { ADMIN_LIST_EXPORT_BUTTON_LABEL, ADMIN_LIST_EXPORT_ROW_LIMIT, adminListExportLimitMessage, adminListExportNeedsPassword, isAdminListExportScreenId } from '@/lib/admin/list-export';
import { WorkbookDownloadButton } from './WorkbookDownloadButton';
export { adminListExportResponseError } from './WorkbookDownloadButton';

/** Applied server-normalized conditions stay in the URL; only the account file's password travels in the POST body. */
export function AdminListExportButton({ href, total }: { href: string; total: number }) {
  const hintId = useId();
  const overLimit = total > ADMIN_LIST_EXPORT_ROW_LIMIT;
  const limit = ADMIN_LIST_EXPORT_ROW_LIMIT.toLocaleString('ko-KR');
  const screen = new URLSearchParams(href.split('?')[1] ?? '').get('screen') ?? '';
  /* 미결제 확인과 환불 송금 대기는 한 줄이 주문·요청 한 건이다(상품마다 줄을 나누지 않는다). */
  const expandsLines = !['unpaid', 'refund-transfers'].includes(screen);
  /* 계좌번호가 담기는 환불 송금 대기만 비밀번호를 정한다(2026-12-02 "계좌 파일만 유지"). */
  const password = isAdminListExportScreenId(screen) && adminListExportNeedsPassword(screen);
  const fullHint = `현재 검색 조건의 전체 ${total.toLocaleString('ko-KR')}건을 받습니다(최대 ${limit}건). ${expandsLines ? `한 줄에 상품 하나씩 적으며 한 파일은 최대 ${limit}줄입니다. ` : ''}개인정보가 담긴 파일이라 내려받은 기록이 남습니다.${password ? ' 계좌 정보가 담겨 파일을 열 비밀번호를 정합니다.' : ''}`;
  /* 좁은 화면(640px 아래)에서는 왼쪽 정렬 — 여러 줄 안내문이 오른쪽 정렬이면 줄 시작이 들쭉날쭉하다. */
  return <div className="flex flex-col items-start gap-1 sm:items-end" data-admin-list-export="" data-export-href={href}>
    {/* 검색 조건(href)이 바뀌면 버튼을 새로 그려, 앞 조건의 완료·오류 문구가 새 목록 아래에 남지 않게 한다. */}
    <WorkbookDownloadButton key={href} href={href} label={ADMIN_LIST_EXPORT_BUTTON_LABEL} disabled={overLimit} describedBy={hintId} password={password} />
    {/* 매일 쓰는 목록의 머리를 밀어내지 않도록 보이는 안내는 한 줄이다. 전체 문구는 도움말(title)과 스크린리더로 읽는다. */}
    <span className="max-w-md text-left text-xs leading-snug text-pretty text-muted-foreground sm:text-right" id={hintId} title={overLimit ? undefined : fullHint}>{overLimit ? adminListExportLimitMessage() : `현재 검색 조건 전체 ${total.toLocaleString('ko-KR')}건 · 최대 ${limit}건`}<span className="sr-only">{overLimit ? null : ` ${fullHint}`}</span></span>
  </div>;
}
