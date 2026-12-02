import { unstable_rethrow } from 'next/navigation';
import { requireAdminScreenAccess } from '@/lib/admin/guard.server';
import {
  ADMIN_LIST_EXPORT_BUTTON_LABEL,
  ADMIN_LIST_EXPORT_SCREENS,
  AdminListExportLimitError,
  adminListExportContentDisposition,
  adminListExportFileNames,
  adminListExportNeedsPassword,
  isAdminListExportScreenId,
  kstFileStamp,
} from '@/lib/admin/list-export';
import { buildAdminListExportWorkbook } from '@/lib/admin/list-export.server';
import {
  AdminListExportAuditError,
  AdminListExportChangedError,
  loadAdminListExportSheet,
} from '@/lib/admin/list-export-data.server';
import { SHIPMENT_CONSOLE_TABS } from '@/lib/admin/shipment-dispatch';
import { encryptAdminWorkbook, plainAdminWorkbook } from '@/lib/admin/encrypted-workbook.server';
import { recordEncryptedListExport } from '@/lib/admin/encrypted-export-audit.server';
import { ExportRequestError, readExportPassword, readExportRequest } from '@/lib/admin/export-request.server';
import { PiiAccessLogError, recordPiiAccess } from '@/lib/admin/pii-access-log.server';
import type { PiiAccessSubjectKind } from '@/lib/admin/pii-access-log';
import type { AdminListExportScreenId } from '@/lib/admin/list-export';

/** 목록 엑셀 한 건이 무엇을 세는지(화면 기준 건수). */
const LIST_EXPORT_SUBJECTS: Record<AdminListExportScreenId, PiiAccessSubjectKind> = {
  orders: 'order', unpaid: 'order', dispatch: 'shipment', shipping: 'shipment',
  'claims-cancels': 'claim', 'claims-returns': 'claim', 'claims-exchanges': 'claim', 'refund-transfers': 'claim',
};

export const runtime = 'nodejs';
/* 상한(10,000행)까지 여러 페이지를 읽는다. 플랫폼 기본 시한에 맡기지 않는다. */
export const maxDuration = 60;

const QUERY_KEYS = ['screen', 'page', 'view', 'field', 'query', 'status', 'state', 'tab', 'from', 'to', 'dateField', 'paymentMethod', 'sort', 'originId', 'method', 'delayNotice', 'stage', 'reasonType'];

const NO_STORE = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };

function errorResponse(message: string, status: number) {
  return Response.json({ error: message }, { status, headers: NO_STORE });
}

/**
 * 주문·배송·취소·반품·교환·환불 송금 대기 화면의 목록 엑셀 다운로드.
 *
 * `?screen=<화면 id>&<화면 검색 파라미터>`를 받아 화면과 같은 조건의 전체 결과를 .xlsx로
 * 돌려준다. 권한은 해당 화면 경로로 확인하고, 다운로드 감사 기록이 남아야 파일을 응답한다.
 * 계좌번호가 담기는 환불 송금 대기만 비밀번호로 암호화하고 나머지 화면은 비밀번호 없이 준다(2026-12-02 사용자 결정,
 * `adminListExportNeedsPassword`). 어느 화면이든 같은 출처 JSON POST로만 주고, 파일을 주는 GET은 없다.
 */
export async function GET() {
  return Response.json({ error: `관리자 목록 화면의 [${ADMIN_LIST_EXPORT_BUTTON_LABEL}]로 내려받아 주세요.` }, { status: 405, headers: { ...NO_STORE, Allow: 'POST' } });
}

export async function POST(request: Request) {
  const params = new URL(request.url).searchParams;
  const screen = params.get('screen');
  const definition = isAdminListExportScreenId(screen) ? ADMIN_LIST_EXPORT_SCREENS[screen] : null;
  /* 발주·발송과 배송현황 목록 엑셀은 화면을 여는 출고 전용 권한(1014-084)이 아니라 예전처럼 sales.manage로 받는다. */
  const auth = definition?.id === 'dispatch' || definition?.id === 'shipping'
    ? await requireAdminScreenAccess(definition.href, { capability: 'sales.manage' })
    : await requireAdminScreenAccess(definition?.href ?? '/admin');
  if (!definition) return errorResponse('내려받을 화면을 확인해주세요.', 400);

  try {
    const protect = adminListExportNeedsPassword(definition.id);
    const password = protect ? await readExportPassword(request, QUERY_KEYS) : null;
    if (!protect) await readExportRequest(request, QUERY_KEYS);
    const now = new Date();
    // 요청을 확인한 뒤에만 조회한다. 환불 송금 대기의 계좌 열람(감사 기록)도 비밀번호를 확인한 이 뒤에서만 일어난다.
    const sheet = await loadAdminListExportSheet(definition.id, Object.fromEntries(params), now, auth.user.id);
    // 계좌를 실은 시트(accountExportId)는 비밀번호 없이 내보내지 않는다 — 비밀번호 기준이 잘못 바뀌어도 평문 계좌 파일이 나가지 않게 한 번 더 막는다.
    if (password === null && sheet.filters.accountExportId) throw new Error('계좌가 담긴 파일은 비밀번호를 정해 내려받아야 합니다. 화면을 새로고침한 뒤 다시 내려받아 주세요.');
    const plain = await buildAdminListExportWorkbook(sheet, now);
    let file;
    if (password === null) file = plainAdminWorkbook(plain);
    else {
      try { file = encryptAdminWorkbook(plain, password); }
      finally { plain.fill(0); }
    }
    const { bytes, sha256 } = file;
    // DB가 화면으로 암호화 여부를 함께 적는다(환불 송금 대기만 암호화, adminListExportNeedsPassword와 같은 기준).
    const auditId = await recordEncryptedListExport(auth.user.id, sheet, sha256);
    // 개인정보 접속기록(내려받기). 조건·파일 해시는 위 감사 기록에 있고, 여기에는 화면·건수와 그 감사 번호를 남긴다.
    await recordPiiAccess({ actorId: auth.user.id, action: 'export', surface: 'export.list', path: '/api/admin/list-export',
      subjectKind: LIST_EXPORT_SUBJECTS[definition.id], subjectCount: sheet.recordCount,
      detail: { screen: definition.id, rowCount: sheet.rows.length, auditId } });
    const tab = definition.id === 'dispatch' || definition.id === 'shipping'
      ? SHIPMENT_CONSOLE_TABS[definition.id].find((item) => item.id === sheet.filters.tab)?.label
      : undefined;
    /* 주문통합검색의 상품주문별 보기는 주문별 파일과 구분되는 이름으로 내려준다. */
    const stamp = kstFileStamp(now);
    const { fileName, asciiFileName } = definition.id === 'orders' && sheet.filters.view === 'items'
      ? { fileName: `xsquare-상품주문별조회-${stamp}.xlsx`, asciiFileName: `xsquare-order-items-${stamp}.xlsx` }
      : adminListExportFileNames(definition.id, now, tab);
    return new Response(new Uint8Array(bytes), {
      headers: {
        ...NO_STORE,
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': adminListExportContentDisposition(fileName, asciiFileName),
        'X-ICONS-Export-Audit': auditId,
        'X-ICONS-Export-Rows': String(sheet.rows.length),
        'X-ICONS-Export-Records': String(sheet.recordCount),
        'X-ICONS-Export-Encryption': protect ? 'ECMA-376-Agile' : 'none',
      },
    });
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ExportRequestError) return errorResponse(error.message, error.status);
    if (error instanceof AdminListExportLimitError) return errorResponse(error.message, 400);
    if (error instanceof AdminListExportChangedError) return errorResponse(error.message, 409);
    if (error instanceof AdminListExportAuditError || error instanceof PiiAccessLogError) return errorResponse(error.message, 500);
    return errorResponse(
      error instanceof Error && /[가-힣]/.test(error.message)
        ? error.message
        : '목록을 불러오지 못해 파일을 만들지 않았습니다. 잠시 후 다시 내려받아 주세요.',
      500,
    );
  }
}
