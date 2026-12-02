import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ guard: vi.fn(), rpc: vi.fn(), builder: vi.fn(), numbers: vi.fn(), audit: vi.fn(), access: vi.fn() }));
vi.mock('@/lib/admin/guard.server', () => ({ requireAdminScreenAccess: mocks.guard }));
vi.mock('@/lib/admin/pii-access-log.server', () => {
  class PiiAccessLogError extends Error { constructor() { super('개인정보 접속기록을 남기지 못해 요청을 처리하지 않았습니다. 잠시 후 다시 시도해주세요.'); } }
  return { PiiAccessLogError, recordPiiAccess: mocks.access };
});
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ rpc: mocks.rpc }) }));
vi.mock('@/lib/admin/settled-workbook.server', () => ({ buildSettledWorkbook: mocks.builder, loadSettledExportNumbers: mocks.numbers }));
vi.mock('@/lib/admin/encrypted-export-audit.server', () => ({ recordEncryptedSettledExport: mocks.audit }));
vi.mock('next/navigation', () => ({ unstable_rethrow: vi.fn() }));
import { GET, POST } from './route';

const ID = '10000000-0000-4000-8000-000000004951';
/** 엑셀(.xlsx)은 ZIP이다. plainAdminWorkbook이 이 머리말을 확인하므로 가짜 파일에도 붙인다. */
const WORKBOOK = Buffer.concat([Buffer.from('504b0304', 'hex'), Buffer.from('xlsx-evidence')]);
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
/** 화면 버튼은 빈 JSON 객체를 보낸다. 거래확정 엑셀에는 계좌가 없어 비밀번호를 받지 않는다. `null`은 본문 없는 요청이다. */
function request(extra = '', body: unknown = {}) { return new Request(`https://example.test/api/admin/settled-workbook?id=${ID}${extra}`, {
  method: 'POST', headers: { origin: 'https://example.test', 'content-type': 'application/json' },
  ...(body === null ? {} : { body: JSON.stringify(body) }),
}); }
beforeEach(() => {
  vi.clearAllMocks(); mocks.guard.mockResolvedValue({ user: { id: 'staff' } });
  mocks.rpc.mockResolvedValue({ data: { receiptId: ID }, error: null });
  mocks.builder.mockImplementation(async () => Buffer.from(WORKBOOK));
  mocks.audit.mockResolvedValue('audit-id');
  mocks.access.mockResolvedValue('91');
});
describe('보존된 거래확정 엑셀 다운로드(비밀번호 없음)', () => {
  it('파일을 응답하기 전에 주문 ID·영수증·감사 번호로 개인정보 접속기록을 남기고, 실패하면 파일을 내보내지 않는다', async () => {
    mocks.builder.mockImplementation(async (_value: unknown, read: (snapshot: { orders: { id: string }[] }) => Promise<unknown>) => {
      await read({ orders: [{ id: 'order-1' }, { id: 'order-2' }] }); return Buffer.from(WORKBOOK);
    });
    expect((await POST(request())).status).toBe(200);
    expect(mocks.access).toHaveBeenCalledExactlyOnceWith({ actorId: 'staff', action: 'export', surface: 'export.settled', path: '/api/admin/settled-workbook',
      subjectKind: 'order', subjectIds: ['order-1', 'order-2'], subjectCount: 2, detail: { receiptId: ID, auditId: 'audit-id' } });
    const { PiiAccessLogError } = await import('@/lib/admin/pii-access-log.server');
    mocks.access.mockRejectedValue(new PiiAccessLogError());
    const failed = await POST(request());
    expect(failed.status).toBe(500);
    expect((await failed.json()).error).toContain('개인정보 접속기록');
  });
  it('권한→보존 기록→생성→감사→접속기록 순서 후 비밀번호 없는 파일을 응답한다', async () => {
    const response = await POST(request());
    expect(mocks.guard).toHaveBeenCalledWith('/admin/sales/settled');
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('admin_read_settled_export', { p_export_id: ID });
    expect(mocks.builder).toHaveBeenCalledWith({ receiptId: ID }, expect.any(Function));
    await mocks.builder.mock.calls[0][1]({ orders: [{ id: 'order-1' }, { id: 'order-2' }] });
    expect(mocks.numbers).toHaveBeenCalledWith(expect.objectContaining({ rpc: mocks.rpc }), ['order-1', 'order-2']);
    // 감사에는 실제로 내려주는 평문 파일의 SHA-256이 들어간다.
    expect(mocks.audit).toHaveBeenCalledWith('staff', ID, sha256(WORKBOOK));
    expect(mocks.builder.mock.invocationCallOrder[0]).toBeLessThan(mocks.audit.mock.invocationCallOrder[0]);
    expect(mocks.audit.mock.invocationCallOrder[0]).toBeLessThan(mocks.access.mock.invocationCallOrder[0]);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('spreadsheetml.sheet');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(response.headers.get('x-icons-export-receipt')).toBe(ID);
    expect(response.headers.get('x-icons-export-audit')).toBe('audit-id');
    expect(response.headers.get('x-icons-export-encryption')).toBe('none');
    expect(decodeURIComponent(response.headers.get('content-disposition')!)).toMatch(/xsquare-거래확정-\d{8}-\d{4}\.xlsx/);
    // 응답은 만든 엑셀 그대로이고(평문 버퍼를 지우지 않는다), 감사에 적은 해시가 그 바이트의 해시다.
    const body = Buffer.from(await response.arrayBuffer());
    expect(body.equals(WORKBOOK)).toBe(true);
    expect(sha256(body)).toBe(mocks.audit.mock.calls[0][2]);
  });
  it.each([['빈 JSON 객체', {}], ['본문 없음', null]])('%s 요청이면 비밀번호 없이 받는다', async (_label, body) => {
    const response = await POST(request('', body));
    expect(response.status).toBe(200); expect(response.headers.get('x-icons-export-encryption')).toBe('none');
    expect(mocks.audit).toHaveBeenCalledOnce();
  });
  it('기존 GET 링크는 같은 기록의 [엑셀 내려받기] 화면으로만 이동한다', async () => {
    const response = await GET(new Request(`https://example.test/api/admin/settled-workbook?id=${ID}`));
    expect(response.status).toBe(303); expect(response.headers.get('location')).toBe(`/admin/sales/settled?exportReceipt=${ID}`);
    expect(mocks.rpc).not.toHaveBeenCalled(); expect(mocks.builder).not.toHaveBeenCalled(); expect(mocks.audit).not.toHaveBeenCalled();
    expect(await response.text()).toBe('');
    // 기록 번호가 아니면 이동 없이 400이다.
    const invalid = await GET(new Request('https://example.test/api/admin/settled-workbook?id=not-an-id'));
    expect(invalid.status).toBe(400); expect(invalid.headers.get('location')).toBeNull();
  });
  it('다른 운영자의 기록과 변경된 권한은 파일로 만들지 않는다', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'settled_export_not_found' } });
    expect((await POST(request())).status).toBe(400); expect(mocks.builder).not.toHaveBeenCalled();
    mocks.guard.mockRejectedValue(new Error('NEXT_NOT_FOUND'));
    await expect(POST(request())).rejects.toThrow('NEXT_NOT_FOUND');
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });
  it('만든 바이트가 엑셀(ZIP)이 아니거나 감사에 실패하면 파일을 응답하지 않는다', async () => {
    mocks.builder.mockResolvedValueOnce(Buffer.from('not-a-workbook'));
    const broken = await POST(request());
    expect(broken.status).toBe(500); expect(mocks.audit).not.toHaveBeenCalled(); expect(mocks.access).not.toHaveBeenCalled();
    expect(await broken.json()).toEqual({ error: '거래확정 엑셀을 만들지 못했습니다. 다시 시도해주세요.' });
    mocks.audit.mockRejectedValue(new Error('revoked'));
    const response = await POST(request());
    expect(response.status).toBe(500); expect(response.headers.get('content-type')).toContain('json');
    expect(await response.text()).not.toContain('evidence');
    expect(mocks.access).not.toHaveBeenCalled();
  });
  it('URL 암호와 교차 origin은 자료를 읽기 전에 거부한다', async () => {
    expect((await POST(request('&password=NeverInUrl'))).status).toBe(400);
    const cross = request(); cross.headers.set('origin', 'https://evil.test');
    expect((await POST(cross)).status).toBe(403); expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it.each([
    ['비밀번호·확인', { password: 'StrongTEST123!', passwordConfirmation: 'StrongTEST123!' }],
    ['비밀번호', { password: 'StrongTEST123!' }],
    ['그 밖의 키', { debug: true }],
  ])('%s를 실은 본문은 자료를 읽기 전에 400으로 거부한다', async (_label, body) => {
    const response = await POST(request('', body));
    expect(response.status).toBe(400); expect((await response.json()).error).toContain('다운로드 요청을 읽지 못했습니다');
    expect(mocks.rpc).not.toHaveBeenCalled(); expect(mocks.builder).not.toHaveBeenCalled(); expect(mocks.audit).not.toHaveBeenCalled();
  });
});
