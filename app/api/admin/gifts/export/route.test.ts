import { createHash } from 'node:crypto';
import { beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ guard: vi.fn(), rpc: vi.fn(), service: vi.fn(), build: vi.fn(), access: vi.fn() }));
vi.mock('@/lib/admin/guard.server', () => ({ requireAdminScreenAccess: mocks.guard }));
vi.mock('@/lib/admin/pii-access-log.server', () => ({ recordPiiAccess: mocks.access }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ rpc: mocks.rpc }) }));
vi.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({ rpc: mocks.service }) }));
vi.mock('@/lib/admin/list-export.server', () => ({ buildAdminListExportWorkbook: mocks.build }));
vi.mock('next/navigation', () => ({ unstable_rethrow: vi.fn() }));
import { GET, POST } from './route';
import { adminGiftRow, giftConsoleId as id } from '../../../../../test/fixtures/admin-gifts';
/** 엑셀(.xlsx)은 ZIP이다. plainAdminWorkbook이 이 머리말을 확인하므로 가짜 파일에도 붙인다. */
const WORKBOOK = Buffer.concat([Buffer.from('504b0304', 'hex'), Buffer.from('plain-workbook')]);
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
let plain: Buffer;
beforeEach(() => { vi.clearAllMocks(); mocks.guard.mockResolvedValue({ user: { id: id(10) } });
  mocks.rpc.mockResolvedValue({ data: { rows: [adminGiftRow], total: 1, asOf: adminGiftRow.createdAt, receiptId: id(20), fingerprint: 'a'.repeat(64) }, error: null });
  mocks.service.mockResolvedValue({ data: id(21), error: null }); plain = Buffer.from(WORKBOOK); mocks.build.mockResolvedValue(plain); });
/** 화면 버튼은 빈 JSON 객체를 보낸다. 선물 엑셀에는 계좌가 없어 비밀번호를 받지 않는다. `null`은 본문 없는 요청이다. */
function request(query = 'state=all&query=상품', body: unknown = {}) { return new Request(`https://example.test/api/admin/gifts/export?${query}`, {
  method: 'POST', headers: { origin: 'https://example.test', 'content-type': 'application/json' }, ...(body === null ? {} : { body: JSON.stringify(body) }) }); }
it('GET·다른 origin·URL비밀번호는 파일과 DB 읽기를 시작하지 않는다', async () => {
  const get = await GET(); expect(get.status).toBe(405); expect(get.headers.get('allow')).toBe('POST');
  expect(await get.json()).toEqual({ error: '관리자 화면의 [엑셀 다운로드]로 내려받아 주세요.' });
  const other = request(); other.headers.set('origin', 'https://evil.test'); expect((await POST(other)).status).toBe(403);
  expect((await POST(request('password=bad'))).status).toBe(400); expect(mocks.rpc).not.toHaveBeenCalled(); expect(mocks.build).not.toHaveBeenCalled();
});
it.each([
  ['비밀번호·확인', { password: 'StrongTEST123!', passwordConfirmation: 'StrongTEST123!' }],
  ['비밀번호', { password: 'StrongTEST123!' }],
  ['그 밖의 키', { debug: true }],
])('%s를 실은 본문은 DB 읽기 전에 400으로 거부한다', async (_label, body) => {
  const response = await POST(request('state=all', body));
  expect(response.status).toBe(400); expect((await response.json()).error).toContain('다운로드 요청을 읽지 못했습니다');
  expect(mocks.rpc).not.toHaveBeenCalled(); expect(mocks.build).not.toHaveBeenCalled(); expect(mocks.service).not.toHaveBeenCalled(); expect(mocks.access).not.toHaveBeenCalled();
});
it.each([['빈 JSON 객체', {}], ['본문 없음', null]])('%s 요청이면 비밀번호 없이 받는다', async (_label, body) => {
  const response = await POST(request('state=all', body));
  expect(response.status).toBe(200); expect(response.headers.get('x-icons-export-encryption')).toBe('none');
  expect(Buffer.from(await response.arrayBuffer()).equals(WORKBOOK)).toBe(true);
});
it('검색조건 전체 snapshot→생성→현재 권한 감사 뒤에만 비밀번호 없는 파일을 응답한다', async () => {
  const response = await POST(request()); expect(response.status).toBe(200);
  expect(mocks.guard).toHaveBeenCalledWith('/admin/sales/gifts', { capability: 'sales.read' });
  expect(mocks.rpc).toHaveBeenCalledWith('admin_prepare_gift_export', { p_expected_actor_id: id(10), p_state: null, p_search: '상품' });
  // 감사에는 실제로 내려주는 평문 파일의 SHA-256이 들어간다.
  expect(mocks.service).toHaveBeenCalledWith('service_record_gift_export', { p_actor_id: id(10), p_receipt_id: id(20), p_fingerprint: 'a'.repeat(64), p_file_sha256: sha256(WORKBOOK) });
  expect(mocks.build.mock.invocationCallOrder[0]).toBeLessThan(mocks.service.mock.invocationCallOrder[0]);
  expect(mocks.service.mock.invocationCallOrder[0]).toBeLessThan(mocks.access.mock.invocationCallOrder[0]);
  expect(response.headers.get('x-icons-export-encryption')).toBe('none'); expect(response.headers.get('x-icons-export-rows')).toBe('1');
  expect(response.headers.get('cache-control')).toBe('private, no-store'); expect(response.headers.get('content-type')).toContain('spreadsheetml.sheet');
  expect(decodeURIComponent(response.headers.get('content-disposition')!)).toMatch(/xsquare-선물내역-\d{8}-\d{4}\.xlsx/);
  // 응답은 만든 엑셀 그대로이고(평문 버퍼를 지우지 않는다), 감사에 적은 해시가 그 바이트의 해시다.
  const body = Buffer.from(await response.arrayBuffer());
  expect(body.equals(WORKBOOK)).toBe(true); expect(plain.equals(WORKBOOK)).toBe(true); expect(sha256(body)).toBe(mocks.service.mock.calls[0][1].p_file_sha256);
  expect(mocks.access).toHaveBeenCalledExactlyOnceWith({ actorId: id(10), action: 'export', surface: 'export.gifts', path: '/api/admin/gifts/export',
    subjectKind: 'gift', subjectIds: [adminGiftRow.id], subjectCount: 1, detail: { auditId: id(21) } });
  expect(JSON.stringify(mocks.access.mock.calls)).not.toContain('상품');
});
/* 선물 엑셀의 연결 주문 열은 고객에게 보이는 주문번호다. 주문 내부 번호(UUID)는 파일에 담지 않고, 주문이 없는 선물은 빈 칸이다. */
it('연결 주문 열은 주문번호이고 내부 번호는 파일에 담지 않는다', async () => {
  const orderNumber = '20261014100010000042', ordered = { ...adminGiftRow, state: 'ordered' as const, recipientName: 'TEST 받는 사람', orderId: id(30), orderNumber };
  mocks.rpc.mockResolvedValueOnce({ data: { rows: [ordered, adminGiftRow], total: 2, asOf: adminGiftRow.createdAt, receiptId: id(20), fingerprint: 'a'.repeat(64) }, error: null });
  expect((await POST(request())).status).toBe(200);
  const sheet = mocks.build.mock.calls[0][0] as { columns: { header: string; kind: string; width: number }[]; rows: unknown[][]; notes: string[] };
  expect(sheet.columns).toHaveLength(10); expect(sheet.columns[9]).toEqual({ header: '연결 주문번호', kind: 'code', width: 22 });
  expect(sheet.columns[0].header).toBe('선물 내부 번호'); expect(sheet.rows.map(row => row[9])).toEqual([orderNumber, null]);
  expect(JSON.stringify(sheet)).not.toContain(id(30)); expect(sheet.notes.join(' ')).not.toContain('내부 번호는 고객에게');
});
it.each(['workbook', 'audit', 'access-log'])('%s 실패는 감사 이후 단계로 넘어가지 않고 파일을 반환하지 않는다', async kind => {
  if (kind === 'workbook') mocks.build.mockResolvedValueOnce(Buffer.from('not-a-workbook'));
  else if (kind === 'audit') mocks.service.mockResolvedValueOnce({ error: { code: '42501' }, data: null });
  else mocks.access.mockRejectedValueOnce(new Error('pii log down'));
  const response = await POST(request()); expect(response.status).toBe(500); expect(response.headers.get('content-type')).toContain('json');
  expect(await response.text()).not.toContain('plain-workbook');
  if (kind === 'workbook') expect(mocks.service).not.toHaveBeenCalled();
  if (kind !== 'access-log') expect(mocks.access).not.toHaveBeenCalled();
});
it('권한 거절과 최대 건수 초과는 workbook을 만들지 않는다', async () => {
  mocks.guard.mockRejectedValueOnce(new Error('denied')); await expect(POST(request())).rejects.toThrow('denied'); expect(mocks.rpc).not.toHaveBeenCalled();
  mocks.rpc.mockResolvedValueOnce({ error: { code: '54000' }, data: null }); expect((await POST(request())).status).toBe(400); expect(mocks.build).not.toHaveBeenCalled();
});
