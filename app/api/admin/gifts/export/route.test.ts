import { beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ guard: vi.fn(), rpc: vi.fn(), service: vi.fn(), build: vi.fn(), encrypt: vi.fn(), access: vi.fn() }));
vi.mock('@/lib/admin/guard.server', () => ({ requireAdminScreenAccess: mocks.guard }));
vi.mock('@/lib/admin/pii-access-log.server', () => ({ recordPiiAccess: mocks.access }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ rpc: mocks.rpc }) }));
vi.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({ rpc: mocks.service }) }));
vi.mock('@/lib/admin/list-export.server', () => ({ buildAdminListExportWorkbook: mocks.build }));
vi.mock('@/lib/admin/encrypted-workbook.server', () => ({ encryptAdminWorkbook: mocks.encrypt }));
vi.mock('next/navigation', () => ({ unstable_rethrow: vi.fn() }));
import { GET, POST } from './route';
import { adminGiftRow, giftConsoleId as id } from '../../../../../test/fixtures/admin-gifts';
let plain: Buffer;
beforeEach(() => { vi.clearAllMocks(); mocks.guard.mockResolvedValue({ user: { id: id(10) } });
  mocks.rpc.mockResolvedValue({ data: { rows: [adminGiftRow], total: 1, asOf: adminGiftRow.createdAt, receiptId: id(20), fingerprint: 'a'.repeat(64) }, error: null });
  mocks.service.mockResolvedValue({ data: id(21), error: null }); plain = Buffer.from('plaintext-workbook'); mocks.build.mockResolvedValue(plain);
  mocks.encrypt.mockReturnValue({ bytes: Buffer.from('encrypted-workbook'), sha256: 'b'.repeat(64) }); });
function request(query = 'state=all&query=상품') { return new Request(`https://example.test/api/admin/gifts/export?${query}`, {
  method: 'POST', headers: { origin: 'https://example.test', 'content-type': 'application/json' }, body: JSON.stringify({ password: 'StrongTEST123!', passwordConfirmation: 'StrongTEST123!' }) }); }
it('GET·다른 origin·URL비밀번호는 파일과 DB 읽기를 시작하지 않는다', async () => {
  expect((await GET()).status).toBe(405); const other = request(); other.headers.set('origin', 'https://evil.test'); expect((await POST(other)).status).toBe(403);
  expect((await POST(request('password=bad'))).status).toBe(400); expect(mocks.rpc).not.toHaveBeenCalled(); expect(mocks.build).not.toHaveBeenCalled();
});
it('검색조건 전체 snapshot→암호화→현재 권한 감사 뒤에만 파일을 응답한다', async () => {
  const response = await POST(request()); expect(response.status).toBe(200);
  expect(mocks.guard).toHaveBeenCalledWith('/admin/sales/gifts', { capability: 'sales.read' });
  expect(mocks.rpc).toHaveBeenCalledWith('admin_prepare_gift_export', { p_expected_actor_id: id(10), p_state: null, p_search: '상품' });
  expect(mocks.service).toHaveBeenCalledWith('service_record_gift_export', { p_actor_id: id(10), p_receipt_id: id(20), p_fingerprint: 'a'.repeat(64), p_file_sha256: 'b'.repeat(64) });
  expect(mocks.encrypt.mock.invocationCallOrder[0]).toBeLessThan(mocks.service.mock.invocationCallOrder[0]);
  expect(response.headers.get('x-icons-export-encryption')).toBe('ECMA-376-Agile'); expect(response.headers.get('x-icons-export-rows')).toBe('1');
  expect(decodeURIComponent(response.headers.get('content-disposition')!)).toMatch(/xsquare-선물내역-\d{8}-\d{4}\.xlsx/);
  expect(Buffer.from(await response.arrayBuffer()).toString()).toBe('encrypted-workbook'); expect(plain.every(byte => byte === 0)).toBe(true);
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
it.each(['encryption', 'audit', 'access-log'])('%s 실패는 평문을 지우고 파일을 반환하지 않는다', async kind => {
  if (kind === 'encryption') mocks.encrypt.mockImplementationOnce(() => { throw new Error('failed'); });
  else if (kind === 'audit') mocks.service.mockResolvedValueOnce({ error: { code: '42501' }, data: null });
  else mocks.access.mockRejectedValueOnce(new Error('pii log down'));
  const response = await POST(request()); expect(response.status).toBe(500); expect(response.headers.get('content-type')).toContain('json'); expect(plain.every(byte => byte === 0)).toBe(true);
});
it('권한 거절과 최대 건수 초과는 workbook을 만들지 않는다', async () => {
  mocks.guard.mockRejectedValueOnce(new Error('denied')); await expect(POST(request())).rejects.toThrow('denied'); expect(mocks.rpc).not.toHaveBeenCalled();
  mocks.rpc.mockResolvedValueOnce({ error: { code: '54000' }, data: null }); expect((await POST(request())).status).toBe(400); expect(mocks.build).not.toHaveBeenCalled();
});
