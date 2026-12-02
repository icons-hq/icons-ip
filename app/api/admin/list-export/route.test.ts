import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';

const mocks = vi.hoisted(() => ({ guard: vi.fn(), load: vi.fn(), build: vi.fn(), record: vi.fn(), encrypt: vi.fn(), access: vi.fn() }));
vi.mock('@/lib/admin/guard.server', () => ({ requireAdminScreenAccess: mocks.guard }));
vi.mock('@/lib/admin/pii-access-log.server', () => {
  class PiiAccessLogError extends Error {
    constructor() { super('개인정보 접속기록을 남기지 못해 요청을 처리하지 않았습니다. 잠시 후 다시 시도해주세요.'); }
  }
  return { PiiAccessLogError, recordPiiAccess: mocks.access };
});
vi.mock('@/lib/admin/list-export.server', () => ({ buildAdminListExportWorkbook: mocks.build }));
vi.mock('@/lib/admin/list-export-data.server', async () => {
  class AdminListExportAuditError extends Error {
    constructor() { super('다운로드 기록을 남기지 못해 파일을 만들지 않았습니다. 잠시 후 다시 내려받아 주세요.'); }
  }
  class AdminListExportChangedError extends Error {
    constructor() { super('목록이 바뀌는 중이라 파일을 만들지 않았습니다. 잠시 후 다시 내려받아 주세요.'); }
  }
  return { AdminListExportAuditError, AdminListExportChangedError, loadAdminListExportSheet: mocks.load, recordAdminListExport: mocks.record };
});
/* 암호화만 가짜로 바꾼다. 비밀번호 없는 화면이 쓰는 plainAdminWorkbook(ZIP 확인·SHA-256)은 실제 구현으로 검증한다. */
vi.mock('@/lib/admin/encrypted-workbook.server', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/admin/encrypted-workbook.server')>()),
  encryptAdminWorkbook: mocks.encrypt,
}));
vi.mock('@/lib/admin/encrypted-export-audit.server', () => ({ recordEncryptedListExport: mocks.record }));
/* 비밀번호 기준(adminListExportNeedsPassword)이 잘못 바뀐 상황을 만들 수 있게 이 함수만 감싼다. 기본은 실제 구현 그대로 부른다. */
vi.mock('@/lib/admin/list-export', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/admin/list-export')>();
  return { ...actual, adminListExportNeedsPassword: vi.fn(actual.adminListExportNeedsPassword) };
});
vi.mock('next/navigation', () => ({ unstable_rethrow: vi.fn() }));

import { GET, POST, maxDuration, runtime } from './route';
import {
  ADMIN_LIST_EXPORT_SCREEN_IDS, AdminListExportLimitError, adminListExportHref, adminListExportNeedsPassword,
  type AdminListExportScreenId,
} from '@/lib/admin/list-export';
import { AdminListExportAuditError, AdminListExportChangedError } from '@/lib/admin/list-export-data.server';

const sheet = { screen: 'dispatch', rows: [['a'], ['b']], recordCount: 1, filters: { tab: 'ready' } };
/** 엑셀(.xlsx)은 ZIP이다. plainAdminWorkbook이 이 머리말을 확인하므로 가짜 파일에도 붙인다. */
const WORKBOOK = Buffer.concat([Buffer.from('504b0304', 'hex'), Buffer.from('plain-workbook-bytes')]);
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const WORKBOOK_SHA = sha256(WORKBOOK);
const AUDIT_ID = '10000000-0000-4000-8000-00000000a501';
const PASSWORD = 'StrongTEST123!';
/** 라우트가 마지막으로 받은 평문 워크북 버퍼. 암호 경로는 이 버퍼를 0으로 지우고, 평문 경로는 그대로 응답한다. */
let plain: Buffer;

beforeEach(() => {
  vi.clearAllMocks();
  // 앞 시험이 남긴 비밀번호 기준 가짜 값(mockReturnValueOnce)을 비우고 실제 구현으로 돌린다.
  vi.mocked(adminListExportNeedsPassword).mockReset();
  vi.useFakeTimers({ now: new Date('2026-10-07T06:04:00.000Z'), toFake: ['Date'] });
  mocks.guard.mockResolvedValue({ user: { id: 'staff' } });
  mocks.load.mockResolvedValue(sheet);
  mocks.build.mockImplementation(async () => (plain = Buffer.from(WORKBOOK)));
  mocks.encrypt.mockReturnValue({ bytes: Buffer.from('encrypted-xlsx'), sha256: 'a'.repeat(64) });
  mocks.record.mockResolvedValue(AUDIT_ID);
  mocks.access.mockResolvedValue('77');
});

afterEach(() => { vi.useRealTimers(); });

const HEADERS = { origin: 'https://example.test', 'content-type': 'application/json' };
/** `body`가 undefined면 본문 없는 요청이고, 아니면 그 문자열을 그대로 본문으로 보낸다(빈 문자열이면 0바이트 본문). */
function raw(query: string, body?: string) {
  return new Request(`https://example.test/api/admin/list-export?${query}`, { method: 'POST', headers: HEADERS, ...(body === undefined ? {} : { body }) });
}
/** `body`를 JSON으로 보낸다. undefined면 본문이 없다. */
const post = (query: string, body?: unknown) => raw(query, body === undefined ? undefined : JSON.stringify(body));
/** 계좌가 없는 화면의 요청. 화면 버튼은 빈 JSON 객체를 보낸다. */
const request = (query: string) => post(query, {});
/** 계좌가 담기는 환불 송금 대기 화면의 요청. 파일을 열 비밀번호를 본문에 싣는다. */
const passwordRequest = (query: string, password = PASSWORD) => post(query, { password, passwordConfirmation: password });

describe('목록 엑셀 다운로드 라우트(계좌가 없는 화면은 비밀번호 없이)', () => {
  it('비밀번호를 받는 화면은 환불 송금 대기 하나뿐이다', () => {
    expect(ADMIN_LIST_EXPORT_SCREEN_IDS.filter(adminListExportNeedsPassword)).toEqual(['refund-transfers']);
  });
  it.each(ADMIN_LIST_EXPORT_SCREEN_IDS.filter(screen => !adminListExportNeedsPassword(screen)))(
    '%s 화면은 빈 JSON 본문만으로 받고 암호화하지 않는다', async screen => {
      const response = await POST(request(`screen=${screen}`));
      expect(response.status).toBe(200);
      expect(response.headers.get('x-icons-export-encryption')).toBe('none');
      expect(mocks.encrypt).not.toHaveBeenCalled();
      // 감사에는 실제로 내려준 파일의 SHA-256이 들어가고, 응답은 만든 엑셀 그대로다.
      expect(mocks.record).toHaveBeenCalledWith('staff', sheet, WORKBOOK_SHA);
      expect(Buffer.from(await response.arrayBuffer()).equals(WORKBOOK)).toBe(true);
    },
  );
  it.each([['본문이 아예 없어도', undefined], ['0바이트 본문이어도', '']])('%s 비밀번호 없는 화면은 받는다', async (_label, body) => {
    const response = await POST(raw('screen=orders', body));
    expect(response.status).toBe(200);
    expect(response.headers.get('x-icons-export-encryption')).toBe('none');
    expect(mocks.encrypt).not.toHaveBeenCalled(); expect(mocks.record).toHaveBeenCalledOnce();
  });
  it.each([
    ['비밀번호·확인', { password: PASSWORD, passwordConfirmation: PASSWORD }],
    ['비밀번호', { password: PASSWORD }],
    ['그 밖의 키', { debug: true }],
  ])('비밀번호 없는 화면에 %s 본문을 보내면 조회·생성·기록 전에 400으로 거절한다', async (_label, body) => {
    const response = await POST(post('screen=shipping&tab=transit', body));
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain('다운로드 요청을 읽지 못했습니다');
    expect(mocks.load).not.toHaveBeenCalled(); expect(mocks.build).not.toHaveBeenCalled();
    expect(mocks.encrypt).not.toHaveBeenCalled(); expect(mocks.record).not.toHaveBeenCalled(); expect(mocks.access).not.toHaveBeenCalled();
  });
  it('GET은 파일을 주지 않고 목록 화면의 버튼으로 안내한다', async () => {
    const response = await GET(); expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('POST'); expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toEqual({ error: '관리자 목록 화면의 [목록 엑셀 다운로드]로 내려받아 주세요.' });
    expect(mocks.load).not.toHaveBeenCalled(); expect(mocks.build).not.toHaveBeenCalled();
  });
  it('다른 origin과 비밀번호 URL은 생성과 감사 전에 거부한다', async () => {
    const other = request('screen=orders'); other.headers.set('origin', 'https://evil.test');
    expect((await POST(other)).status).toBe(403);
    expect((await POST(request('screen=orders&password=NeverInUrl'))).status).toBe(400);
    expect(mocks.load).not.toHaveBeenCalled(); expect(mocks.record).not.toHaveBeenCalled();
  });
  it('만든 바이트가 엑셀(ZIP)이 아니면 감사·접속기록·응답 없이 500이다', async () => {
    mocks.build.mockResolvedValue(Buffer.from('not-a-workbook'));
    const response = await POST(request('screen=orders'));
    expect(response.status).toBe(500); expect(response.headers.get('content-type')).toContain('json');
    expect(await response.json()).toEqual({ error: '엑셀 파일을 만들지 못했습니다. 잠시 후 다시 내려받아 주세요.' });
    expect(mocks.record).not.toHaveBeenCalled(); expect(mocks.access).not.toHaveBeenCalled();
  });
  it('화면 경로로 권한을 확인하고, 기록을 남긴 뒤 비공개 xlsx로 응답한다', async () => {
    const response = await POST(request('screen=dispatch&tab=ready&query=%ED%99%8D&page=4'));
    expect(runtime).toBe('nodejs');
    expect(maxDuration).toBe(60);
    // 화면은 출고 전용 권한으로 열리지만 목록 엑셀은 예전처럼 sales.manage로 받는다(1014-084).
    expect(mocks.guard).toHaveBeenCalledWith('/admin/sales/dispatch', { capability: 'sales.manage' });
    expect(mocks.load).toHaveBeenCalledWith('dispatch', { screen: 'dispatch', tab: 'ready', query: '홍', page: '4' }, new Date('2026-10-07T06:04:00.000Z'), 'staff');
    // 감사에는 실제로 내려주는 평문 파일의 SHA-256이 들어간다. 평문 버퍼는 응답 본문이 되므로 지우지 않는다.
    expect(mocks.record).toHaveBeenCalledWith('staff', sheet, WORKBOOK_SHA);
    expect(mocks.encrypt).not.toHaveBeenCalled();
    expect(plain.equals(WORKBOOK)).toBe(true);
    expect(mocks.build.mock.invocationCallOrder[0]).toBeLessThan(mocks.record.mock.invocationCallOrder[0]);
    // 개인정보 접속기록은 감사 기록 뒤에, 응답 전에 남는다. 검색어 원문 없이 화면·건수·감사 번호만 담는다.
    expect(mocks.record.mock.invocationCallOrder[0]).toBeLessThan(mocks.access.mock.invocationCallOrder[0]);
    expect(mocks.access).toHaveBeenCalledExactlyOnceWith({ actorId: 'staff', action: 'export', surface: 'export.list', path: '/api/admin/list-export',
      subjectKind: 'shipment', subjectCount: 1, detail: { screen: 'dispatch', rowCount: 2, auditId: AUDIT_ID } });
    expect(JSON.stringify(mocks.access.mock.calls)).not.toContain('홍');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('spreadsheetml.sheet');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('content-disposition')).toBe(
      `attachment; filename="xsquare-dispatch-20261007-1504.xlsx"; filename*=UTF-8''${encodeURIComponent('xsquare-발주발송-발송대기-20261007-1504.xlsx')}`,
    );
    expect(response.headers.get('x-icons-export-audit')).toBe(AUDIT_ID);
    expect(response.headers.get('x-icons-export-rows')).toBe('2');
    expect(response.headers.get('x-icons-export-encryption')).toBe('none');
    const body = Buffer.from(await response.arrayBuffer());
    expect(body.equals(WORKBOOK)).toBe(true);
    expect(sha256(body)).toBe(mocks.record.mock.calls[0][2]);
  });

  it('클레임 화면은 유형별 화면 경로로 권한을 확인한다', async () => {
    await POST(request('screen=claims-returns&stage=open'));
    expect(mocks.guard).toHaveBeenCalledWith('/admin/sales/claims/returns');
  });

  it('주문통합검색의 상품주문별 보기는 주문별과 구분되는 파일명으로 내려준다', async () => {
    mocks.load.mockResolvedValue({ ...sheet, screen: 'orders', filters: { view: 'items' } });
    const items = await POST(request('screen=orders&view=items'));
    expect(decodeURIComponent(items.headers.get('content-disposition')!)).toContain('xsquare-상품주문별조회-20261007-1504.xlsx');
    expect(items.headers.get('content-disposition')).toContain('filename="xsquare-order-items-20261007-1504.xlsx"');
    mocks.load.mockResolvedValue({ ...sheet, screen: 'orders', filters: { status: 'all' } });
    const orders = await POST(request('screen=orders'));
    expect(decodeURIComponent(orders.headers.get('content-disposition')!)).toContain('xsquare-주문통합검색-20261007-1504.xlsx');
  });
  it.each(['orders', 'unpaid', 'dispatch', 'shipping', 'claims-returns'] as AdminListExportScreenId[])(
    '%s 목록 수를 바꿔도 전체 목록 다운로드 요청은 허용된다', async screen => {
      const href = adminListExportHref(screen, '/admin/sales/shipping?tab=transit&page=3&pageSize=50&sort=newest');
      const response = await POST(request(href.split('?')[1]));
      expect(response.status).toBe(200);
      expect(mocks.load).toHaveBeenCalledWith(screen, { screen, tab: 'transit', sort: 'newest' }, expect.any(Date), 'staff');
    },
  );

  it('권한 거절은 로더를 실행하지 않는다', async () => {
    mocks.guard.mockRejectedValue(new Error('NEXT_NOT_FOUND'));
    await expect(POST(request('screen=orders'))).rejects.toThrow('NEXT_NOT_FOUND');
    expect(mocks.load).not.toHaveBeenCalled();
    expect(mocks.record).not.toHaveBeenCalled();
  });

  it('모르는 화면은 권한 확인 뒤 400으로 거절한다', async () => {
    const response = await POST(request('screen=settled'));
    expect(mocks.guard).toHaveBeenCalledWith('/admin');
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: '내려받을 화면을 확인해주세요.' });
    expect(mocks.load).not.toHaveBeenCalled();
  });

  it('상한을 넘으면 파일과 기록 없이 조건을 좁히라는 400을 준다', async () => {
    mocks.load.mockRejectedValue(new AdminListExportLimitError(12_000));
    const response = await POST(request('screen=orders'));
    expect(response.status).toBe(400);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toEqual({ error: '한 번에 내려받을 수 있는 양을 넘었습니다. 조건을 좁혀 다시 내려받아 주세요(최대 10,000건).' });
    expect(mocks.build).not.toHaveBeenCalled();
    expect(mocks.record).not.toHaveBeenCalled();
  });

  it('상품 줄로 펼친 행이 상한을 넘으면 행 기준 안내로 400을 준다', async () => {
    mocks.load.mockRejectedValue(new AdminListExportLimitError(12_000, 10_000, 'rows'));
    const response = await POST(request('screen=orders'));
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe('상품 한 줄을 한 행으로 펼치면 한 파일에 담을 수 있는 10,000행을 넘습니다. 기간·상태를 좁혀 나누어 받아 주세요.');
  });

  it('읽는 사이 목록이 바뀌면 파일과 기록 없이 409로 다시 받도록 안내한다', async () => {
    mocks.load.mockRejectedValue(new AdminListExportChangedError());
    const response = await POST(request('screen=dispatch&tab=new'));
    expect(response.status).toBe(409);
    expect((await response.json()).error).toBe('목록이 바뀌는 중이라 파일을 만들지 않았습니다. 잠시 후 다시 내려받아 주세요.');
    expect(mocks.build).not.toHaveBeenCalled();
    expect(mocks.record).not.toHaveBeenCalled();
  });

  it('감사 기록에 실패하면 파일을 내보내지 않는다', async () => {
    mocks.record.mockRejectedValue(new AdminListExportAuditError());
    const response = await POST(request('screen=unpaid'));
    expect(response.status).toBe(500);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect((await response.json()).error).toContain('다운로드 기록을 남기지 못해');
    expect(mocks.access).not.toHaveBeenCalled();
  });

  it('개인정보 접속기록을 남기지 못하면 파일을 내보내지 않는다', async () => {
    const { PiiAccessLogError } = await import('@/lib/admin/pii-access-log.server');
    mocks.access.mockRejectedValue(new PiiAccessLogError());
    const response = await POST(request('screen=orders'));
    expect(response.status).toBe(500);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect((await response.json()).error).toContain('개인정보 접속기록을 남기지 못해');
  });

  it('영문 내부 오류는 한국어 안내로 바꾼다', async () => {
    mocks.load.mockRejectedValue(new Error('Failed to load admin orders: boom'));
    const response = await POST(request('screen=orders'));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: '목록을 불러오지 못해 파일을 만들지 않았습니다. 잠시 후 다시 내려받아 주세요.' });
  });
});

describe('환불 송금 대기 목록 엑셀(계좌 포함, 1007-047·048)', () => {
  const refundSheet = { screen: 'refund-transfers', rows: [['요청']], recordCount: 1, filters: { accountExportId: '10000000-0000-4000-8000-00000000a777' } };
  beforeEach(() => { mocks.load.mockResolvedValue(refundSheet); });
  it('화면 경로로 권한을 확인하고 운영자를 넘겨 계좌를 실은 시트를 암호화한 뒤 기록하고 응답한다', async () => {
    const response = await POST(passwordRequest(adminListExportHref('refund-transfers', '/admin/sales/claims/refund-transfers?page=2').split('?')[1]));
    expect(response.status).toBe(200);
    expect(mocks.guard).toHaveBeenCalledWith('/admin/sales/claims/refund-transfers');
    expect(mocks.load).toHaveBeenCalledWith('refund-transfers', { screen: 'refund-transfers' }, expect.any(Date), 'staff');
    // 암호화하는 것은 방금 만든 평문 워크북이고, 그 바이트는 암호화 직후 0으로 지운다.
    expect(mocks.encrypt).toHaveBeenCalledExactlyOnceWith(plain, PASSWORD);
    expect(plain.every(byte => byte === 0)).toBe(true);
    // 감사에는 암호화한 파일의 SHA-256이 들어간다(비밀번호 없는 화면과 달리 평문 해시가 아니다).
    expect(mocks.record).toHaveBeenCalledWith('staff', refundSheet, 'a'.repeat(64));
    expect(mocks.encrypt.mock.invocationCallOrder[0]).toBeLessThan(mocks.record.mock.invocationCallOrder[0]);
    expect(response.headers.get('x-icons-export-encryption')).toBe('ECMA-376-Agile');
    const body = Buffer.from(await response.arrayBuffer());
    expect(body.toString()).toBe('encrypted-xlsx');
    expect(body.includes(WORKBOOK)).toBe(false);
    expect(decodeURIComponent(response.headers.get('content-disposition')!)).toContain('xsquare-환불송금대기-20261007-1504.xlsx');
  });
  it.each(['1234', 'A'.repeat(16)])('허용 길이의 암호 %s는 암호화에 그대로 전달한다', async password => {
    const response = await POST(passwordRequest('screen=refund-transfers', password));
    expect(response.status).toBe(200);
    expect(mocks.encrypt).toHaveBeenCalledWith(expect.any(Buffer), password);
  });
  it.each(['123', 'A'.repeat(17)])('허용 길이 밖의 암호 %s는 조회·암호화·감사 전에 거부한다', async password => {
    const response = await POST(passwordRequest('screen=refund-transfers', password));
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain('4~16자');
    expect(mocks.load).not.toHaveBeenCalled(); expect(mocks.encrypt).not.toHaveBeenCalled(); expect(mocks.record).not.toHaveBeenCalled();
  });
  it.each([
    ['비밀번호 없음', {}],
    ['확인 불일치', { password: PASSWORD, passwordConfirmation: 'Other123!' }],
    ['짧은 비밀번호', { password: '123', passwordConfirmation: '123' }],
  ])('%s이면 목록 조회·계좌 열람·파일·기록 없이 거절한다', async (_label, body) => {
    const response = await POST(post('screen=refund-transfers', body));
    expect(response.status).toBe(400);
    expect(mocks.load).not.toHaveBeenCalled(); expect(mocks.build).not.toHaveBeenCalled();
    expect(mocks.encrypt).not.toHaveBeenCalled(); expect(mocks.record).not.toHaveBeenCalled(); expect(mocks.access).not.toHaveBeenCalled();
  });
  it('GET·본문 없는 요청·0바이트 본문·다른 출처로는 받을 수 없다', async () => {
    expect((await GET()).status).toBe(405);
    // 비밀번호 없는 화면이 받아 주는 "본문 없음"과 "0바이트 본문"을 계좌 화면은 비밀번호 없음으로 거절한다.
    for (const empty of [post('screen=refund-transfers'), raw('screen=refund-transfers', '')]) {
      const response = await POST(empty);
      expect(response.status).toBe(400); expect((await response.json()).error).toBe('비밀번호를 입력해주세요.');
    }
    const other = passwordRequest('screen=refund-transfers'); other.headers.set('origin', 'https://evil.test');
    expect((await POST(other)).status).toBe(403);
    expect(mocks.load).not.toHaveBeenCalled();
  });
  it('암호화에 실패하면 평문을 지우고 감사·접속기록·파일 없이 500이다', async () => {
    mocks.encrypt.mockImplementation(() => { throw new Error(`crypto failure ${PASSWORD}`); });
    const response = await POST(passwordRequest('screen=refund-transfers'));
    expect(response.status).toBe(500); expect(response.headers.get('content-type')).toContain('json');
    const text = await response.text();
    expect(text).not.toContain(PASSWORD); expect(text).not.toContain('plain-workbook-bytes');
    expect(plain.every(byte => byte === 0)).toBe(true);
    expect(mocks.record).not.toHaveBeenCalled(); expect(mocks.access).not.toHaveBeenCalled();
  });
  it.each(['audit', 'access-log'])('%s 실패는 파일을 응답하지 않고 평문은 이미 지워져 있다', async kind => {
    if (kind === 'audit') mocks.record.mockRejectedValue(new AdminListExportAuditError());
    else mocks.access.mockRejectedValue(new Error('pii log down'));
    const response = await POST(passwordRequest('screen=refund-transfers'));
    expect(response.status).toBe(500); expect(response.headers.get('content-type')).toContain('json');
    expect(await response.text()).not.toContain('encrypted-xlsx');
    expect(plain.every(byte => byte === 0)).toBe(true);
  });
});

describe('계좌를 실은 시트는 비밀번호 없이 내보내지 않는다(이중 차단)', () => {
  const ACCOUNT_EXPORT_ID = '10000000-0000-4000-8000-00000000a777';
  const MESSAGE = '계좌가 담긴 파일은 비밀번호를 정해 내려받아야 합니다. 화면을 새로고침한 뒤 다시 내려받아 주세요.';
  /** 로더까지는 갔지만(계좌 열람 감사는 로더가 남긴다) 파일을 만들기 전에 막혔다: 워크북·암호화·발급 감사·접속기록·응답 파일이 없다. */
  async function expectRefused(response: Response) {
    expect(response.status).toBe(500);
    expect(response.headers.get('content-type')).toContain('application/json'); expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toEqual({ error: MESSAGE });
    expect(mocks.load).toHaveBeenCalledOnce(); expect(mocks.build).not.toHaveBeenCalled(); expect(mocks.encrypt).not.toHaveBeenCalled();
    expect(mocks.record).not.toHaveBeenCalled(); expect(mocks.access).not.toHaveBeenCalled();
  }
  it.each(ADMIN_LIST_EXPORT_SCREEN_IDS.filter(screen => !adminListExportNeedsPassword(screen)))(
    '비밀번호 없는 %s 화면의 로더가 계좌를 실은 시트를 돌려주면 파일을 만들지 않고 500이다', async screen => {
      mocks.load.mockResolvedValue({ ...sheet, screen, filters: { accountExportId: ACCOUNT_EXPORT_ID } });
      await expectRefused(await POST(request(`screen=${screen}`)));
    },
  );
  it('비밀번호 기준이 잘못 바뀌어 환불 송금 대기가 비밀번호 없는 경로로 와도 계좌 시트는 평문으로 나가지 않는다', async () => {
    // 비밀번호 기준 함수가 환불 송금 대기를 "비밀번호 없음"이라고 답하는 상황. 화면 버튼은 이때 빈 JSON 본문을 보낸다.
    vi.mocked(adminListExportNeedsPassword).mockReturnValueOnce(false);
    mocks.load.mockResolvedValue({ screen: 'refund-transfers', rows: [['요청']], recordCount: 1, filters: { accountExportId: ACCOUNT_EXPORT_ID } });
    await expectRefused(await POST(request('screen=refund-transfers')));
    expect(adminListExportNeedsPassword).toHaveBeenCalledExactlyOnceWith('refund-transfers');
  });
});

describe('비밀번호 없이 계좌를 내려받는 경로가 없다(소스 계약)', () => {
  const sources = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory()
    ? (entry.name === 'node_modules' ? [] : sources(`${dir}/${entry.name}`))
    : /\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [`${dir}/${entry.name}`] : []);
  const files = ['app', 'lib', 'components'].flatMap(sources);
  const users = (pattern: RegExp) => files.filter(file => pattern.test(readFileSync(file, 'utf8'))).sort();
  it('계좌 일괄 열람 RPC는 목록 엑셀 로더 한 곳에서만 부르고, 그 로더는 비밀번호를 확인한 POST 라우트만 쓴다', () => {
    expect(users(/\.rpc\(\s*['"]service_export_bank_transfer_refund_accounts['"]/)).toEqual(['lib/admin/list-export-refund-transfers.server.ts']);
    expect(users(/revealRefundTransferAccounts\b/)).toEqual(['lib/admin/list-export-data.server.ts', 'lib/admin/list-export-refund-transfers.server.ts']);
    expect(users(/\bloadAdminListExportSheet\b/)).toEqual(['app/api/admin/list-export/route.ts', 'lib/admin/list-export-data.server.ts']);
  });
  it('라우트는 요청(비밀번호)을 읽은 뒤에만 조회하고, 비밀번호 화면은 암호화한 바이트만 응답한다', () => {
    const route = readFileSync('app/api/admin/list-export/route.ts', 'utf8');
    const post = route.slice(route.indexOf('export async function POST'));
    const at = (needle: string) => { const index = post.indexOf(needle); expect(index, needle).toBeGreaterThan(-1); return index; };
    expect(at('readExportPassword(')).toBeLessThan(at('loadAdminListExportSheet('));
    expect(at('readExportRequest(')).toBeLessThan(at('loadAdminListExportSheet('));
    expect(at('loadAdminListExportSheet(')).toBeLessThan(at('encryptAdminWorkbook('));
    expect(at('encryptAdminWorkbook(')).toBeLessThan(at('new Response('));
    expect(post).toContain('new Response(new Uint8Array(bytes)');
    expect(post).not.toMatch(/new Response\((plain|sheet)/);
    // 평문 경로는 하나뿐이고, 어느 화면이 거기로 가는지는 adminListExportNeedsPassword 하나가 정한다.
    expect(post.match(/plainAdminWorkbook\(/g)).toHaveLength(1);
    expect(post.match(/adminListExportNeedsPassword\(/g)).toHaveLength(1);
    // GET은 조회 없이 405다.
    const get = route.slice(route.indexOf('export async function GET'), route.indexOf('export async function POST'));
    expect(get).toContain('405'); expect(get).not.toContain('loadAdminListExportSheet');
  });
});
