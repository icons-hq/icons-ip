import ExcelJS from 'exceljs';
import { configuredOperatorAccessFixture, legacyOperatorAccessFixture } from '@/lib/admin/access.test-fixtures';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyDispatchDeliveryAction, completeShipmentsAction, exportPendingOriginShipmentsAction, exportShipmentsAction, originBarcodeGapsAction, readDispatchDeliveryOptionsAction, registerShipmentTrackingAction, saveShipmentExportColumnsAction, shipmentBarcodeGapsAction } from './shipment-actions';
import { DEFAULT_SHIPMENT_EXPORT_COLUMNS } from '@/lib/admin/shipment-workbook';

const ID = '00000000-0000-4000-8000-000000000001';
/* 권한이 없을 때의 안내: 무엇이 필요한지와 어디서 받는지까지 말한다. */
const NO_PERMISSION = '출고 권한이 없거나 로그인이 끝났습니다. 로그인한 계정을 확인하고, 권한이 없으면 계정 주매니저에게 요청해주세요.';
const SECOND = '00000000-0000-4000-8000-000000000002';
const STAMP = '2026-09-08T00:00:00Z';
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const XLSX_NAME = 'xsquare-출고지시-20261202-0900.xlsx';
const mocks = vi.hoisted(() => ({ auth: vi.fn(), rpc: vi.fn(), build: vi.fn(), encrypt: vi.fn(), refresh: vi.fn(), carriers: vi.fn(), enqueue: vi.fn(), access: vi.fn() }));
vi.mock('@/lib/admin/pii-access-log.server', () => ({ recordPiiAccess: mocks.access }));
vi.mock('@/lib/orders/shipment.server', () => ({ getShippingCarrierRegistry: mocks.carriers }));
vi.mock('@/lib/email/order-shipment-jobs.server', () => ({ enqueueOrderShippedEmails: mocks.enqueue }));
vi.mock('@/lib/auth/admin', () => ({ getCurrentAdminAuthState: mocks.auth }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ rpc: mocks.rpc }) }));
vi.mock('@/lib/admin/shipment-workbook.server', () => ({ buildShipmentExport: mocks.build }));
/* 2026-12-02 "계좌 파일만 유지": 출고지시 파일은 더 이상 암호화하지 않는다. 암호화 모듈을 가로채 어느 양식에서도 부르지 않음을 확인한다. */
vi.mock('@/lib/admin/encrypted-workbook.server', () => ({ encryptAdminWorkbook: mocks.encrypt }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.refresh }));
/** 진짜 XLSX(ZIP 컨테이너) 한 장. 암호화한 파일은 ZIP이 아닌 OLE 컨테이너로 시작하므로 'PK' 서명이 평문임을 가린다. */
async function plainXlsx() {
  const book = new ExcelJS.Workbook();
  book.addWorksheet('1-남양주').addRow(['수취인', '수령인']);
  return Buffer.from(await book.xlsx.writeBuffer());
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.auth.mockResolvedValue({ operatorAccess: legacyOperatorAccessFixture(), isConfigured: true, user: { id: 'staff' }, isStaff: true, role: 'staff' });
  mocks.rpc.mockImplementation(async (name: string) => ({ error: null, data: name === 'admin_shipment_export' || name === 'admin_smartstore_shipment_export'
    ? { shipments: [{ id: ID, updatedAt: STAMP }] } : name === 'admin_shipment_barcode_gaps' ? 0 : 1 }));
  mocks.build.mockResolvedValue({ bytes: Buffer.from('workbook'), mime: 'test/workbook', extension: 'xlsx', name: 'icons-출고지시-남양주-20261012-0900.xlsx' });
  mocks.encrypt.mockReturnValue({ bytes: Buffer.from('encrypted-workbook'), sha256: 'a'.repeat(64) });
  mocks.access.mockResolvedValue('11');
});

describe('출고지시 파일의 개인정보 접속기록', () => {
  it('창고 전달 표시 전에 배송 건 ID·양식으로 남기고, 실패하면 배송 상태를 바꾸지 않고 파일도 주지 않는다', async () => {
    expect(await exportShipmentsAction([ID], 'xlsx', 'warehouse')).toMatchObject({ message: '1건의 출고지시를 내려받았습니다.' });
    expect(mocks.access).toHaveBeenCalledExactlyOnceWith({ actorId: 'staff', action: 'export', surface: 'export.shipment', path: '/admin/sales/dispatch',
      subjectKind: 'shipment', subjectIds: [ID], subjectCount: 1, detail: { layout: 'warehouse', format: 'xlsx' } });
    const markAt = mocks.rpc.mock.calls.findIndex(([name]) => name === 'admin_mark_shipments_exported');
    expect(mocks.access.mock.invocationCallOrder[0]).toBeLessThan(mocks.rpc.mock.invocationCallOrder[markAt]);
    mocks.rpc.mockClear(); mocks.access.mockRejectedValueOnce(new Error('pii log down'));
    const failed = await exportShipmentsAction([ID], 'xlsx', 'warehouse');
    expect(failed).toEqual({ error: expect.stringContaining('개인정보 접속기록을 남기지 못해') });
    expect(mocks.rpc.mock.calls.map(([name]) => name)).not.toContain('admin_mark_shipments_exported');
  });
  /* 2026-12-02 "계좌 파일만 유지": 표준 양식 XLSX는 암호화 단계가 빠졌어도 파일을 만든 뒤 → 접속기록 → 전달 표시 순서와 '기록이 없으면 내보내지 않는다'는 그대로다. */
  it('엑스스퀘어 표준 양식 XLSX도 파일을 만든 뒤·전달 표시 전에 접속기록을 남기고, 기록이 실패하면 전달 표시도 파일도 없다', async () => {
    mocks.build.mockResolvedValue({ bytes: await plainXlsx(), mime: XLSX_MIME, extension: 'xlsx', name: XLSX_NAME });
    expect(await exportShipmentsAction([ID], 'xlsx', 'smartstore')).toMatchObject({ file: { name: XLSX_NAME } });
    expect(mocks.access).toHaveBeenCalledExactlyOnceWith({ actorId: 'staff', action: 'export', surface: 'export.shipment', path: '/admin/sales/dispatch',
      subjectKind: 'shipment', subjectIds: [ID], subjectCount: 1, detail: { layout: 'smartstore', format: 'xlsx' } });
    const markAt = mocks.rpc.mock.calls.findIndex(([name]) => name === 'admin_mark_shipments_exported');
    expect(mocks.build.mock.invocationCallOrder[0]).toBeLessThan(mocks.access.mock.invocationCallOrder[0]);
    expect(mocks.access.mock.invocationCallOrder[0]).toBeLessThan(mocks.rpc.mock.invocationCallOrder[markAt]);
    mocks.rpc.mockClear(); mocks.refresh.mockClear(); mocks.access.mockRejectedValueOnce(new Error('pii log down'));
    expect(await exportShipmentsAction([ID], 'xlsx', 'smartstore')).toEqual({ error: expect.stringContaining('개인정보 접속기록을 남기지 못해') });
    expect(mocks.rpc.mock.calls.map(([name]) => name)).not.toContain('admin_mark_shipments_exported');
    expect(mocks.refresh).not.toHaveBeenCalled();
  });
});

describe('shipment action boundaries', () => {
  it('부분 취소·취소 요청이 진행 중인 주문의 출고지시 거절은 그 이유를 말한다 (QA2 물류)', async () => {
    mocks.auth.mockResolvedValue({ operatorAccess: configuredOperatorAccessFixture('logistics'), isConfigured: true, user: { id: 'logistics' }, isStaff: true, role: 'staff' });
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: 'order cancellation in progress' } });
    const result = await exportShipmentsAction([ID], 'xlsx', 'warehouse');
    expect(result).toEqual({ error: expect.stringContaining('재고 부족 부분 취소') });
    expect((result as { error: string }).error).not.toContain('발송 대기 상태와 취소 요청을 확인해주세요');
  });
  it('물류출고관리는 출고지시를 내려받고 배송완료하며, 출고 권한이 없는 매니저는 RPC 전에 막는다 (1014-084)', async () => {
    mocks.auth.mockResolvedValue({ operatorAccess: configuredOperatorAccessFixture('logistics'), isConfigured: true, user: { id: 'logistics' }, isStaff: true, role: 'staff' });
    expect(await exportShipmentsAction([ID], 'xlsx', 'warehouse')).toMatchObject({ message: '1건의 출고지시를 내려받았습니다.' });
    mocks.rpc.mockResolvedValueOnce({ data: [{ id: ID, ok: true }], error: null });
    expect(await completeShipmentsAction([ID])).toEqual({ message: '1건을 배송완료로 변경했습니다.', failed: [] });
    for (const role of ['deputy', 'influencer', 'agency'] as const) {
      mocks.rpc.mockClear();
      mocks.auth.mockResolvedValue({ operatorAccess: configuredOperatorAccessFixture(role), isConfigured: true, user: { id: role }, isStaff: true, role: 'staff' });
      expect(await exportShipmentsAction([ID], 'xlsx', 'warehouse')).toEqual({ error: NO_PERMISSION });
      expect(await completeShipmentsAction([ID])).toEqual({ error: NO_PERMISSION });
      expect(await shipmentBarcodeGapsAction([ID])).toBeNull();
      expect(mocks.rpc).not.toHaveBeenCalled();
    }
  });
  /* 2026-11-12 사용자 결정 "착불 금액은 보이게": 선결제 배송비는 비우고 착불 배송비·합포장 착불 합계는 남긴다. */
  it('수령인 정보만: 출고 전용 운영자의 표준 양식은 구매자·결제·금액·선결제 배송비를 모든 줄에서 비우고 착불은 남기며 금액 배분을 읽지 않는다 (1014-084)', async () => {
    const detail = { itemId: SECOND, buyerName: '구매자', buyerId: ID, paidAt: STAMP, paymentMethod: 'card', productPrice: null, optionPrice: null,
      itemTotal: null, itemDiscount: 300, sellerDiscount: 300, regionalShippingFee: 3000, shippingDiscount: 500, orderNumber: '2026111110000001' };
    const exported = { shipments: [{ id: ID, updatedAt: STAMP, shippingFee: 3000, shippingCollectFee: 4000,
      pack: { id: SECOND, revision: 1, count: 2, shipmentIds: [ID, SECOND], collectFee: 4000, canRelease: true },
      lines: [{ orderId: ID, recipient: '수령인', smartstore: detail }, { orderId: ID, recipient: '수령인', smartstore: { ...detail, itemTotal: 1700 } }] }] };
    mocks.rpc.mockImplementation(async (name: string) => ({ error: null, data: name === 'admin_smartstore_shipment_export' ? structuredClone(exported) : 1 }));
    mocks.auth.mockResolvedValue({ operatorAccess: configuredOperatorAccessFixture('logistics'), isConfigured: true, user: { id: 'logistics' }, isStaff: true, role: 'staff' });
    expect(await exportShipmentsAction([ID], 'xlsx', 'smartstore')).toHaveProperty('file');
    expect(mocks.rpc.mock.calls.map(([name]) => name)).not.toContain('admin_order_item_allocation_inputs');
    const built = mocks.build.mock.calls[0][0] as typeof exported;
    expect(built.shipments[0]).toMatchObject({ id: ID, shippingFee: null, shippingCollectFee: 4000, pack: { collectFee: 4000, count: 2 } });
    for (const line of built.shipments[0].lines) {
      expect(line.recipient).toBe('수령인');
      expect(line.smartstore).toMatchObject({ orderNumber: '2026111110000001', buyerName: null, buyerId: null, paidAt: null, paymentMethod: null,
        itemTotal: null, itemDiscount: null, sellerDiscount: null, regionalShippingFee: null, shippingDiscount: null });
    }
    expect(mocks.rpc).toHaveBeenCalledWith('admin_mark_shipments_exported', { target_versions: [{ id: ID, updatedAt: STAMP }] });
    // 물류도 ICONS 표준 양식 바코드 경고를 같은 출고 권한으로 센다(통합: admin_smartstore_shipment_barcode_gaps도 sales.dispatch).
    expect(mocks.rpc).toHaveBeenLastCalledWith('admin_smartstore_shipment_barcode_gaps', { p_ids: [ID] });
  });
  it('주문 조회 권한이 있는 주매니저의 표준 양식 자료는 지금과 같다 (1014-084)', async () => {
    const exported = { shipments: [{ id: ID, updatedAt: STAMP, shippingFee: 3000, shippingCollectFee: 0,
      lines: [{ orderId: ID, recipient: '수령인', smartstore: { itemId: SECOND, buyerName: '구매자', paymentMethod: 'card', itemTotal: 1700, itemDiscount: 300 } }] }] };
    mocks.rpc.mockImplementation(async (name: string) => ({ error: null, data: name === 'admin_smartstore_shipment_export' ? structuredClone(exported) : 1 }));
    mocks.auth.mockResolvedValue({ operatorAccess: configuredOperatorAccessFixture('primary'), isConfigured: true, user: { id: 'primary' }, isStaff: true, role: 'staff' });
    await exportShipmentsAction([ID], 'xlsx', 'smartstore');
    expect(mocks.build).toHaveBeenCalledWith(exported, 'xlsx', 'smartstore');
  });
  /* QA 라운드 1 M2: 결정(1014-084 수령인 정보만)의 '내려받는 파일'은 창고 고유 양식도 포함한다. 단가·선결제 배송비만 비우고 수량·착불은 남긴다. */
  it('창고 고유 양식도 출고 전용 운영자에게는 줄 단가·선결제 배송비를 비워 만든다 (1014-084)', async () => {
    const exported = { shipments: [{ id: ID, updatedAt: STAMP, shippingFee: 3000, shippingCollectFee: 2500, lines: [{ orderId: ID, recipient: '수령인', qty: 2, unitPrice: 1000 }] }] };
    mocks.rpc.mockImplementation(async (name: string) => ({ error: null, data: name === 'admin_shipment_export' ? structuredClone(exported) : name === 'admin_shipment_barcode_gaps' ? 0 : 1 }));
    mocks.auth.mockResolvedValue({ operatorAccess: configuredOperatorAccessFixture('logistics'), isConfigured: true, user: { id: 'logistics' }, isStaff: true, role: 'staff' });
    await exportShipmentsAction([ID], 'xlsx', 'warehouse');
    expect(mocks.build).toHaveBeenCalledWith({ shipments: [{ ...exported.shipments[0], shippingFee: null, lines: [{ orderId: ID, recipient: '수령인', qty: 2, unitPrice: null }] }] },
      'xlsx', 'warehouse', undefined, { recipientOnly: true });
    expect(mocks.rpc.mock.calls.map(([name]) => name)).not.toContain('admin_order_item_allocation_inputs');
  });
  it('주문 조회 권한이 있는 주매니저의 창고 고유 양식 자료는 지금과 같다', async () => {
    const exported = { shipments: [{ id: ID, updatedAt: STAMP, shippingFee: 3000, lines: [{ orderId: ID, recipient: '수령인', unitPrice: 1000 }] }] };
    mocks.rpc.mockImplementation(async (name: string) => ({ error: null, data: name === 'admin_shipment_export' ? structuredClone(exported) : name === 'admin_shipment_barcode_gaps' ? 0 : 1 }));
    mocks.auth.mockResolvedValue({ operatorAccess: configuredOperatorAccessFixture('primary'), isConfigured: true, user: { id: 'primary' }, isStaff: true, role: 'staff' });
    await exportShipmentsAction([ID], 'xlsx', 'warehouse');
    expect(mocks.build).toHaveBeenCalledWith(exported, 'xlsx', 'warehouse');
  });
  it('counts all affected package members once even when only one member was selected', async () => {
    mocks.rpc.mockResolvedValue({data:[{id:ID,ok:true,affectedIds:[ID,SECOND]}],error:null});
    expect(await completeShipmentsAction([ID])).toEqual({message:'2건을 배송완료로 변경했습니다.',failed:[]});
  });
  it('requires staff before reading export data', async () => {
    mocks.auth.mockResolvedValue({ isConfigured: true, user: { id: 'buyer' }, isStaff: false });
    expect(await exportShipmentsAction([ID], 'xlsx')).toMatchObject({ error: NO_PERMISSION });
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.build).not.toHaveBeenCalled();
  });
  it('sends a signed-out caller to login before reading export data', async () => {
    mocks.auth.mockResolvedValue({ isConfigured: true, user: null, isStaff: false });
    await expect(exportShipmentsAction([ID], 'xlsx')).rejects.toMatchObject({ digest: expect.stringContaining('NEXT_REDIRECT') });
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.build).not.toHaveBeenCalled();
  });
  /* 2026-12-02 "계좌 파일만 유지": 출고지시 파일에는 계좌가 없어 표준 양식 XLSX도 비밀번호 없이 평문(ZIP) 그대로 내려준다. */
  it('엑스스퀘어 표준 양식 XLSX는 비밀번호 없이 만든 평문 파일 그대로 돌려주고, 파일을 만든 뒤에만 읽은 버전 그대로 전달 표시한다', async () => {
    const plain = await plainXlsx();
    const expectedBase64 = plain.toString('base64');
    mocks.build.mockResolvedValue({ bytes: plain, mime: XLSX_MIME, extension: 'xlsx', name: XLSX_NAME });
    const result = await exportShipmentsAction([ID, ID.toUpperCase()], 'xlsx', 'smartstore');
    // 암호화 표식(encryption·sha256) 없이 빌더가 만든 그대로이고, 만든 버퍼를 0으로 지우지도 않는다.
    expect(result.file).toStrictEqual({ base64: expectedBase64, mime: XLSX_MIME, name: XLSX_NAME });
    expect(plain.toString('base64')).toBe(expectedBase64);
    const bytes = Buffer.from(result.file!.base64, 'base64');
    expect(bytes.subarray(0, 2).toString('latin1')).toBe('PK');
    const opened = new ExcelJS.Workbook(); await opened.xlsx.load(bytes as never);
    expect(opened.worksheets).toHaveLength(1);
    expect(mocks.encrypt).not.toHaveBeenCalled();
    expect(mocks.rpc).toHaveBeenCalledWith('admin_smartstore_shipment_export', { p_ids: [ID] });
    expect(mocks.build).toHaveBeenCalledWith({ shipments: [{ id: ID, updatedAt: STAMP }] }, 'xlsx', 'smartstore');
    expect(mocks.rpc.mock.calls.map(([name]) => name)).toEqual(['admin_smartstore_shipment_export', 'admin_mark_shipments_exported', 'admin_smartstore_shipment_barcode_gaps']);
    expect(mocks.rpc).toHaveBeenCalledWith('admin_mark_shipments_exported', { target_versions: [{ id: ID, updatedAt: STAMP }] });
    expect(mocks.build.mock.invocationCallOrder[0]).toBeLessThan(mocks.rpc.mock.invocationCallOrder[1]);
  });
  it('does not record exported_at when file generation fails', async () => {
    mocks.build.mockRejectedValue(new Error('출고지시 양식 또는 상품 정보를 확인해주세요.'));
    expect(await exportShipmentsAction([ID], 'xlsx', 'smartstore')).toMatchObject({ error: '출고지시 양식 또는 상품 정보를 확인해주세요.' });
    expect(mocks.rpc.mock.calls.map(([name]) => name)).toEqual(['admin_smartstore_shipment_export']);
    expect(mocks.access).not.toHaveBeenCalled();
    expect(mocks.refresh).not.toHaveBeenCalled();
  });
  it('explains an incomplete production hold without generating or marking an export', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'production_incomplete' } });
    expect(await exportShipmentsAction([ID], 'xlsx', 'smartstore')).toEqual({ error: '제작 완료를 확인한 뒤 출고지시·발송·교환 재출고를 진행해주세요.' });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('admin_smartstore_shipment_export', { p_ids: [ID] });
    expect(mocks.build).not.toHaveBeenCalled();
    expect(mocks.refresh).not.toHaveBeenCalled();
  });
  it('withholds a generated file when a shipment changed before marking', async () => {
    mocks.rpc.mockImplementation(async (name: string) => name === 'admin_smartstore_shipment_export'
      ? { data: { shipments: [{ id: ID, updatedAt: STAMP }] }, error: null }
      : { data: null, error: { message: 'shipment_changed' } });
    expect(await exportShipmentsAction([ID], 'xlsx', 'smartstore')).toEqual({ error: '그 사이 배송 건이 바뀌었습니다. 목록을 새로고침한 뒤 다시 내려받아 주세요.' });
    expect(mocks.refresh).not.toHaveBeenCalled();
  });
  it('names the downloaded file after the built warehouse file and explains a multi-warehouse ZIP', async () => {
    expect(await exportShipmentsAction([ID], 'xlsx', 'warehouse')).toMatchObject({ file: { name: 'icons-출고지시-남양주-20261012-0900.xlsx' }, message: '1건의 출고지시를 내려받았습니다.' });
    mocks.build.mockResolvedValue({ bytes: Buffer.from('zip'), mime: 'application/zip', extension: 'zip', name: 'icons-출고지시-출고지별-20261012-0900.zip' });
    mocks.rpc.mockImplementation(async (name:string)=>({error:null,data:name==='admin_shipment_export'?{shipments:[{id:ID,updatedAt:STAMP,originId:'first'},{id:SECOND,updatedAt:STAMP,originId:'second'}]}:2}));
    expect((await exportShipmentsAction([ID,SECOND], 'xlsx', 'warehouse')).message).toContain('출고지별 파일을 ZIP으로 묶었습니다.');
  });
  it('exports every not-yet-handed-over shipment of one warehouse and reports what is left beyond 1,000', async () => {
    mocks.rpc.mockImplementation(async (name: string) => ({ error: null, data: name === 'admin_origin_pending_export_ids' ? { ids: [ID], total: 1201 }
      : name === 'admin_shipment_export' ? { shipments: [{ id: ID, updatedAt: STAMP }] } : 1 }));
    const result = await exportPendingOriginShipmentsAction(SECOND, 'xlsx', 'warehouse');
    expect(mocks.rpc.mock.calls.map(([name]) => name)).toEqual(['admin_origin_pending_export_ids', 'admin_shipment_export', 'admin_mark_shipments_exported', 'admin_shipment_barcode_gaps']);
    // 바코드 빈칸은 이번에 실제로 내보낸 묶음으로 다시 센다(리뷰 M27-SHIP-1).
    expect(mocks.rpc).toHaveBeenCalledWith('admin_shipment_barcode_gaps', { p_ids: [ID] });
    expect(result.message).toContain('바코드가 없는 옵션 1개 — 파일의 바코드 칸이 비어 있습니다.');
    expect(mocks.rpc).toHaveBeenCalledWith('admin_origin_pending_export_ids', { target_origin_id: SECOND });
    expect(mocks.rpc).toHaveBeenCalledWith('admin_shipment_export', { p_ids: [ID] });
    expect(result).toMatchObject({ file: { name: 'icons-출고지시-남양주-20261012-0900.xlsx' } });
    expect(result.message).toContain('남은 1,200건');
  });
  it('uses plain SmartStore XLSX by default for a whole origin and reads the pending IDs without asking for a password',async()=>{
    const plain=await plainXlsx();const expectedBase64=plain.toString('base64');
    mocks.build.mockResolvedValue({bytes:plain,mime:XLSX_MIME,extension:'xlsx',name:XLSX_NAME});
    mocks.rpc.mockImplementation(async (name:string)=>({error:null,data:name==='admin_origin_pending_export_ids'?{ids:[ID],total:1}:name==='admin_smartstore_shipment_export'?{shipments:[{id:ID,updatedAt:STAMP}]}:1}));
    const result=await exportPendingOriginShipmentsAction(SECOND,'xlsx');
    expect(result.error).toBeUndefined();
    // 비밀번호를 먼저 받지 않으므로 첫 호출이 곧바로 그 출고지의 발송 대기 건 읽기다.
    expect(mocks.rpc.mock.calls.map(([name])=>name)).toEqual(['admin_origin_pending_export_ids','admin_smartstore_shipment_export','admin_mark_shipments_exported','admin_smartstore_shipment_barcode_gaps']);
    expect(mocks.rpc).toHaveBeenCalledWith('admin_origin_pending_export_ids',{target_origin_id:SECOND});
    expect(mocks.rpc).toHaveBeenCalledWith('admin_smartstore_shipment_export',{p_ids:[ID]});
    expect(mocks.build).toHaveBeenCalledWith({shipments:[{id:ID,updatedAt:STAMP}]},'xlsx','smartstore');
    expect(result.file).toStrictEqual({base64:expectedBase64,mime:XLSX_MIME,name:XLSX_NAME});
    expect(Buffer.from(result.file!.base64,'base64').subarray(0,2).toString('latin1')).toBe('PK');
    expect(mocks.encrypt).not.toHaveBeenCalled();
  });
  it('does not build a file when a warehouse has nothing new to hand over', async () => {
    mocks.rpc.mockResolvedValue({ error: null, data: { ids: [], total: 0 } });
    expect((await exportPendingOriginShipmentsAction(SECOND, 'xlsx', 'warehouse')).error).toContain('아직 창고로 보내지 않은 발송 대기 배송 건이 없습니다');
    expect(await exportPendingOriginShipmentsAction('not-a-uuid', 'xlsx')).toEqual({ error: '출고지를 선택해주세요.' });
    expect(mocks.build).not.toHaveBeenCalled();
    mocks.auth.mockResolvedValue({ isConfigured: true, user: { id: 'buyer' }, isStaff: false });
    expect(await exportPendingOriginShipmentsAction(SECOND, 'xlsx', 'warehouse')).toEqual({ error: NO_PERMISSION });
  });
  it('keeps successful completions and reports failed shipment IDs', async () => {
    mocks.rpc.mockResolvedValue({ data: [{ id: ID, ok: true }, { id: SECOND, ok: false, error: 'invalid_shipment_transition' }], error: null });
    expect(await completeShipmentsAction([ID, SECOND])).toEqual({ message: '1건을 배송완료로 변경했습니다.', failed: [{ id: SECOND, reason: '지금 상태에서는 처리할 수 없는 배송 건입니다. 신규주문이면 먼저 발주확인하고, 이미 발송·배송완료·취소된 건인지 목록을 새로고침해 확인해주세요.' }] });
  });
  it('keeps the existing warehouse format available with the current RPC argument', async () => {
    expect(await exportShipmentsAction([ID], 'xlsx', 'warehouse')).toHaveProperty('file');
    expect(mocks.rpc).toHaveBeenCalledWith('admin_shipment_export', { p_ids: [ID] });
    expect(mocks.build).toHaveBeenCalledWith({ shipments: [{ id: ID, updatedAt: STAMP }] }, 'xlsx', 'warehouse');
    expect(mocks.encrypt).not.toHaveBeenCalled();
  });
  it('records the Seowon name suffixes of the exported file in the same call that marks the handover', async () => {
    const line = { shipmentId: ID, orderId: 'o', recipient: '김영생', phone: '01012345678', postalCode: '04524', address: '서울', goodCode: '', variantCode: '', goodName: '키링', optionName: '', qty: 1, unitPrice: 1000, deliveryNote: '', carrier: 'epost' };
    const seowon = (id: string, shipmentNumber: string) => ({ id, shipmentNumber, updatedAt: STAMP, originId: 'namyangju', originName: '남양주', shippingFee: 0, template: 'seowon_xlsx', columns: [], lines: [{ ...line, shipmentId: id }] });
    mocks.rpc.mockImplementation(async (name: string) => ({ error: null, data: name === 'admin_shipment_export'
      ? { shipments: [seowon(SECOND, '2026102730000002'), seowon(ID, '2026102730000001')] } : 2 }));
    expect(await exportShipmentsAction([ID, SECOND], 'xlsx', 'warehouse')).toHaveProperty('file');
    const call = mocks.rpc.mock.calls.find(([name]) => name === 'admin_mark_seowon_shipments_exported')!;
    expect(call[1]).toMatchObject({ target_versions: [{ id: SECOND, updatedAt: STAMP }, { id: ID, updatedAt: STAMP }],
      target_labels: [{ shipmentId: SECOND, suffix: '02' }, { shipmentId: ID, suffix: '01' }] });
    expect(call[1].target_batch).toMatch(/^[0-9a-f-]{36}$/);
    expect(mocks.rpc).not.toHaveBeenCalledWith('admin_mark_shipments_exported', expect.anything());
  });
  /* 2026-12-02 "계좌 파일만 유지": 형식·양식과 관계없이 비밀번호를 받지 않고 암호화도 하지 않는다. 입력은 (배송 건, 형식, 양식)뿐이다. */
  it('does not ask for a password or encrypt for any format or layout, and the default layout is SmartStore', async () => {
    for (const [format, layout] of [['xlsx', undefined], ['xlsx', 'smartstore'], ['csv', 'smartstore'], ['xlsx', 'warehouse'], ['csv', 'warehouse']] as const) {
      mocks.rpc.mockClear(); mocks.build.mockClear();
      const result = await exportShipmentsAction([ID], format, layout);
      expect(result, `${format}/${layout ?? 'default'}`).toHaveProperty('file');
      expect(result.file, `${format}/${layout ?? 'default'}`).not.toHaveProperty('encryption');
      expect(mocks.build, `${format}/${layout ?? 'default'}`).toHaveBeenCalledExactlyOnceWith({ shipments: [{ id: ID, updatedAt: STAMP }] }, format, layout ?? 'smartstore');
    }
    expect(mocks.encrypt).not.toHaveBeenCalled();
  });
  it('rejects unknown formats and layouts before reading export data, for a selection and for a whole origin', async () => {
    expect(await exportShipmentsAction([ID], 'xlsx', 'unknown' as never)).toHaveProperty('error');
    expect(await exportShipmentsAction([ID], 'pdf' as never, 'smartstore')).toHaveProperty('error');
    expect(await exportPendingOriginShipmentsAction(SECOND, 'xlsx', 'unknown' as never)).toHaveProperty('error');
    expect(await exportPendingOriginShipmentsAction(SECOND, 'pdf' as never)).toHaveProperty('error');
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.build).not.toHaveBeenCalled();
  });
  it('rejects a 1001-row selection before DB access', async () => {
    expect(await completeShipmentsAction(Array.from({ length: 1001 }, () => ID))).toHaveProperty('error');
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('limits warehouse template changes to admins', async () => {
    expect(await saveShipmentExportColumnsAction(ID, DEFAULT_SHIPMENT_EXPORT_COLUMNS, STAMP)).toEqual({ error: '관리자 권한이 필요합니다.' });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});

describe('내보내기 전 바코드 경고 조회', () => {
  it('선택한 배송 건의 바코드가 비는 옵션 수를 읽는다', async () => {
    mocks.rpc.mockResolvedValue({ error: null, data: 3 });
    expect(await shipmentBarcodeGapsAction([ID, ID.toUpperCase(), SECOND])).toBe(3);
    expect(mocks.rpc).toHaveBeenCalledWith('admin_shipment_barcode_gaps', { p_ids: [ID, SECOND] });
  });
  it('경고는 출고를 막지 않으므로 권한·입력·조회 실패는 숫자 대신 null이다', async () => {
    expect(await shipmentBarcodeGapsAction([])).toBeNull();
    expect(await shipmentBarcodeGapsAction(['not-a-uuid'])).toBeNull();
    expect(mocks.rpc).not.toHaveBeenCalled();
    mocks.rpc.mockResolvedValue({ error: { message: 'operator_capability_required' }, data: null });
    expect(await shipmentBarcodeGapsAction([ID])).toBeNull();
    mocks.rpc.mockResolvedValue({ error: null, data: -1 });
    expect(await shipmentBarcodeGapsAction([ID])).toBeNull();
    mocks.auth.mockResolvedValue({ isConfigured: true, user: { id: 'buyer' }, isStaff: false });
    mocks.rpc.mockClear();
    expect(await shipmentBarcodeGapsAction([ID])).toBeNull();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('기존 창고 양식 내보내기는 누른 시점에 실제로 내보낸 배송 건으로 다시 세어 상태 문구에 싣는다', async () => {
    // 리뷰 M27-SHIP-1: 화면의 경고는 선택이 바뀔 때만 다시 읽어, 그 사이 바코드를 고치거나 지우면 옛 개수가 남는다.
    let missing: number | null = 2;
    mocks.rpc.mockImplementation(async (name: string) => name === 'admin_shipment_barcode_gaps'
      ? (missing === null ? { error: { message: 'boom' }, data: null } : { error: null, data: missing })
      : { error: null, data: name === 'admin_shipment_export' ? { shipments: [{ id: ID, updatedAt: STAMP }, { id: SECOND, updatedAt: STAMP }] } : 2 });
    const result = await exportShipmentsAction([ID, SECOND], 'xlsx', 'warehouse');
    expect(result.file).toBeDefined();
    expect(result.message).toBe('2건의 출고지시를 내려받았습니다. 바코드가 없는 옵션 2개 — 파일의 바코드 칸이 비어 있습니다.');
    const names = mocks.rpc.mock.calls.map(([name]) => name);
    expect(names).toEqual(['admin_shipment_export', 'admin_mark_shipments_exported', 'admin_shipment_barcode_gaps']);
    expect(mocks.rpc).toHaveBeenLastCalledWith('admin_shipment_barcode_gaps', { p_ids: [ID, SECOND] });
    // 바코드를 다 채웠으면 경고를 싣지 않는다. 경고 조회가 실패해도 내려받기는 그대로 성공한다.
    missing = 0;
    expect((await exportShipmentsAction([ID, SECOND], 'xlsx', 'warehouse')).message).toBe('2건의 출고지시를 내려받았습니다.');
    missing = null;
    const failedLookup = await exportShipmentsAction([ID, SECOND], 'xlsx', 'warehouse');
    expect(failedLookup.file).toBeDefined();
    expect(failedLookup.message).toBe('2건의 출고지시를 내려받았습니다.');
  });
  /* 1027T-046 통합: ICONS 표준 양식은 출고지와 관계없이 모든 행에 바코드 칸이 있어 admin_smartstore_shipment_barcode_gaps로 센다. */
  it('엑스스퀘어 표준 양식은 표준 양식 기준으로 바코드 빈칸을 세고, 실패한 내보내기는 세지 않는다', async () => {
    mocks.rpc.mockImplementation(async (name: string) => ({ error: null, data: name === 'admin_smartstore_shipment_export' ? { shipments: [{ id: ID, updatedAt: STAMP }] }
      : name === 'admin_smartstore_shipment_barcode_gaps' ? 2 : 1 }));
    const standard = await exportShipmentsAction([ID], 'xlsx', 'smartstore');
    expect(standard.message).toContain('바코드가 없는 옵션 2개');
    expect(mocks.rpc).toHaveBeenLastCalledWith('admin_smartstore_shipment_barcode_gaps', { p_ids: [ID] });
    expect(mocks.rpc).not.toHaveBeenCalledWith('admin_shipment_barcode_gaps', expect.anything());
    mocks.rpc.mockClear();
    mocks.rpc.mockResolvedValue({ error: null, data: 4 });
    expect(await shipmentBarcodeGapsAction([ID], 'smartstore')).toBe(4);
    expect(await originBarcodeGapsAction(ID, 'smartstore')).toBe(4);
    expect(mocks.rpc.mock.calls).toEqual([['admin_smartstore_shipment_barcode_gaps', { p_ids: [ID] }], ['admin_smartstore_shipment_barcode_gaps', { p_origin_id: ID }]]);
    expect(await shipmentBarcodeGapsAction([ID], 'bogus' as never)).toBeNull();
    mocks.rpc.mockClear();
    mocks.rpc.mockImplementation(async (name: string) => name === 'admin_shipment_export'
      ? { error: null, data: { shipments: [{ id: ID, updatedAt: STAMP }] } }
      : { error: { message: 'shipment_changed' }, data: null });
    expect(await exportShipmentsAction([ID], 'xlsx', 'warehouse')).toEqual({ error: '그 사이 배송 건이 바뀌었습니다. 목록을 새로고침한 뒤 다시 내려받아 주세요.' });
    expect(mocks.rpc).not.toHaveBeenCalledWith('admin_shipment_barcode_gaps', expect.anything());
  });
  it('출고지 경고는 무거운 미전달 목록 RPC 없이 출고지 단위로 한 번에 센다', async () => {
    // 리뷰 M27-SHIP-2: 탭을 열 때마다 admin_origin_pending_export_ids(대기 3,000건에서 약 0.3~0.4초)를 부르던 경로.
    mocks.rpc.mockResolvedValue({ error: null, data: 2 });
    expect(await originBarcodeGapsAction(ID.toUpperCase())).toBe(2);
    expect(mocks.rpc.mock.calls).toEqual([['admin_shipment_barcode_gaps', { p_origin_id: ID }]]);
    expect(mocks.rpc).not.toHaveBeenCalledWith('admin_origin_pending_export_ids', expect.anything());
    mocks.rpc.mockResolvedValue({ error: { message: 'operator_capability_required' }, data: null });
    expect(await originBarcodeGapsAction(ID)).toBeNull();
    mocks.rpc.mockClear();
    expect(await originBarcodeGapsAction('gimpo')).toBeNull();
    mocks.auth.mockResolvedValue({ isConfigured: true, user: { id: 'buyer' }, isStaff: false });
    expect(await originBarcodeGapsAction(ID)).toBeNull();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});

describe('발송 대기 행 운송장·배송 방법 액션 (S36-072·S36-X04)', () => {
  const carriers = [{ code: 'hanjin', label: '한진택배', active: true, trackingUrlTemplate: 'https://example.test/{trackingNumber}' },
    { code: 'retired', label: '종료 택배', active: false, trackingUrlTemplate: 'https://example.test/{trackingNumber}' }];
  const ORDER = '00000000-0000-4000-8000-0000000000aa';
  const OPERATION = '00000000-0000-4000-8000-0000000000ff';
  beforeEach(() => { mocks.carriers.mockResolvedValue(carriers); mocks.enqueue.mockResolvedValue({ queued: 1 }); });

  /* 1014-084 통합: 행 운송장·배송 방법·택배 외 일괄 인계는 출고 권한(sales.dispatch)이다. 물류출고관리는 쓰고, 출고 권한이 없는 매니저는 RPC 전에 막는다. */
  it('물류출고관리는 행 운송장·배송 방법 액션을 쓰고, 출고 권한이 없는 매니저는 RPC 전에 막는다 (1014-084)', async () => {
    mocks.auth.mockResolvedValue({ operatorAccess: configuredOperatorAccessFixture('logistics'), isConfigured: true, user: { id: 'logistics' }, isStaff: true, role: 'staff' });
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: 'boom' } });
    expect(await readDispatchDeliveryOptionsAction([ID])).toEqual({ ok: false, error: '배송 방식 정보를 불러오지 못했습니다. 잠시 후 다시 열어주세요.' });
    expect(mocks.rpc).toHaveBeenCalledWith('admin_dispatch_delivery_options', { p_shipment_ids: [ID] });
    for (const role of ['deputy', 'influencer', 'agency'] as const) {
      mocks.rpc.mockClear();
      mocks.auth.mockResolvedValue({ operatorAccess: configuredOperatorAccessFixture(role), isConfigured: true, user: { id: role }, isStaff: true, role: 'staff' });
      expect(await registerShipmentTrackingAction([{ shipmentId: ID, carrier: 'hanjin', trackingNumber: '123456789012' }])).toEqual({ ok: false, error: NO_PERMISSION });
      expect(await readDispatchDeliveryOptionsAction([ID])).toEqual({ ok: false, error: NO_PERMISSION });
      expect(await applyDispatchDeliveryAction({ targets: [{ shipmentId: ID, updatedAt: STAMP }], method: 'quick', reason: '', handoff: null, operationId: OPERATION }))
        .toEqual({ ok: false, error: NO_PERMISSION });
      expect(mocks.rpc).not.toHaveBeenCalled();
    }
  });
  it('행 운송장은 직원만, 사용 중 택배사·형식을 확인한 뒤 파일 회신과 같은 일괄 등록 RPC로 보낸다', async () => {
    mocks.auth.mockResolvedValue({ isConfigured: true, user: { id: 'buyer' }, isStaff: false });
    expect(await registerShipmentTrackingAction([{ shipmentId: ID, carrier: 'hanjin', trackingNumber: '123456789012' }])).toEqual({ ok: false, error: NO_PERMISSION });
    mocks.auth.mockResolvedValue({ operatorAccess: legacyOperatorAccessFixture(), isConfigured: true, user: { id: 'staff' }, isStaff: true, role: 'staff' });
    expect(await registerShipmentTrackingAction([{ shipmentId: ID, carrier: 'retired', trackingNumber: '123456789012' }])).toMatchObject({ ok: false, error: expect.stringContaining('택배사') });
    expect(await registerShipmentTrackingAction([{ shipmentId: ID, carrier: 'hanjin', trackingNumber: '12-34' }])).toMatchObject({ ok: false, error: expect.stringContaining('8~30자리') });
    expect(await registerShipmentTrackingAction([{ shipmentId: 'not-a-shipment', carrier: 'hanjin', trackingNumber: '123456789012' }])).toMatchObject({ ok: false });
    expect(await registerShipmentTrackingAction([])).toMatchObject({ ok: false });
    expect(mocks.rpc).not.toHaveBeenCalled();
    mocks.rpc.mockResolvedValue({ data: [{ line: 1, reference: ID, ok: true, shipmentId: ID, orderId: ORDER, dispatched: true, packedShipments: [{ orderId: ORDER, shipmentId: ID }] }], error: null });
    const result = await registerShipmentTrackingAction([{ shipmentId: ID.toUpperCase(), carrier: 'hanjin', trackingNumber: '1234-5678-9012' }]);
    expect(mocks.rpc).toHaveBeenCalledWith('admin_import_shipment_tracking_batch', { target_rows: [{ line: 1, reference: ID, carrier: 'hanjin', trackingNumber: '123456789012' }] });
    expect(mocks.enqueue).toHaveBeenCalledWith([{ orderId: ORDER, shipmentId: ID }]);
    expect(result).toMatchObject({ ok: true, registered: [ID], unchanged: [], failed: [], queueWarning: false });
    expect(mocks.refresh).toHaveBeenCalledWith('/admin/sales/dispatch');
    expect(mocks.refresh).toHaveBeenCalledWith('/admin/sales/orders/[orderId]', 'page');
  });
  it('행 운송장 등록이 문장 시한에 걸리면 한 건도 등록하지 않았다고 말하고 나눠 등록하라고 안내한다', async () => {
    mocks.auth.mockResolvedValue({ operatorAccess: legacyOperatorAccessFixture(), isConfigured: true, user: { id: 'staff' }, isStaff: true, role: 'staff' });
    mocks.rpc.mockResolvedValue({ data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } });
    expect(await registerShipmentTrackingAction([{ shipmentId: ID, carrier: 'hanjin', trackingNumber: '123456789012' }]))
      .toEqual({ ok: false, error: '등록이 제한 시간 안에 끝나지 않아 한 건도 등록하지 않았습니다. 배송 건을 절반으로 나눠 다시 등록해주세요.' });
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });

  it('이미 다른 운송장으로 발송된 건은 덮어쓰지 않고 행 사유로 돌려주며, 메일 대기열 실패는 경고로 남긴다', async () => {
    mocks.rpc.mockResolvedValue({ data: [{ line: 1, reference: ID, ok: false, error: 'shipment_tracking_conflict' }], error: null });
    expect(await registerShipmentTrackingAction([{ shipmentId: ID, carrier: 'hanjin', trackingNumber: '123456789012' }]))
      .toMatchObject({ ok: true, registered: [], failed: [{ shipmentId: ID, reason: expect.stringContaining('덮어쓰지 않습니다') }] });
    expect(mocks.enqueue).not.toHaveBeenCalled(); expect(mocks.refresh).not.toHaveBeenCalled();
    mocks.rpc.mockResolvedValue({ data: [{ line: 1, reference: ID, ok: true, shipmentId: ID, orderId: ORDER, dispatched: true }], error: null });
    mocks.enqueue.mockRejectedValue(new Error('queue'));
    expect(await registerShipmentTrackingAction([{ shipmentId: ID, carrier: 'hanjin', trackingNumber: '123456789012' }])).toMatchObject({ ok: true, queueWarning: true });
    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'shipment_pack_incomplete' } });
    expect(await registerShipmentTrackingAction([{ shipmentId: ID, carrier: 'hanjin', trackingNumber: '123456789012' }])).toMatchObject({ ok: false });
  });

  /* SHP-030: 다른 주문의 번호로 거절된 행은 사유 코드를 함께 돌려줘 화면이 '중복 확인 후 등록'을 연다. 택배사 형식은 DB 전에 본다. */
  it('다른 주문의 번호로 거절된 행은 사유 코드를 싣고, 택배사 형식이 틀리면 DB를 부르지 않는다', async () => {
    mocks.rpc.mockResolvedValue({ data: [{ line: 1, reference: ID, ok: false, error: 'tracking_number_in_use' }], error: null });
    expect(await registerShipmentTrackingAction([{ shipmentId: ID, carrier: 'hanjin', trackingNumber: '123456789012' }]))
      .toMatchObject({ ok: true, failed: [{ shipmentId: ID, code: 'tracking_number_in_use', reason: expect.stringContaining('중복 확인 후 등록') }] });
    mocks.rpc.mockClear();
    mocks.carriers.mockResolvedValue([{ ...carriers[0], trackingNumberPattern: '^[0-9]{10,14}$', trackingNumberRule: '숫자 10~14자리' }]);
    expect(await registerShipmentTrackingAction([{ shipmentId: ID, carrier: 'hanjin', trackingNumber: '123456789012345' }]))
      .toEqual({ ok: false, error: expect.stringContaining('한진택배 운송장번호는 숫자 10~14자리') });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('배송 방법 팝업 정보는 1~100건만 읽고 응답 형식이 어긋나면 열지 않는다', async () => {
    expect(await readDispatchDeliveryOptionsAction([])).toMatchObject({ ok: false });
    expect(await readDispatchDeliveryOptionsAction(Array.from({ length: 101 }, (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`))).toMatchObject({ ok: false });
    mocks.rpc.mockResolvedValue({ data: { shipments: [], policies: [] }, error: null });
    expect(await readDispatchDeliveryOptionsAction([ID, ID])).toEqual({ ok: true, options: { shipments: [], policies: [] } });
    expect(mocks.rpc).toHaveBeenCalledWith('admin_dispatch_delivery_options', { p_shipment_ids: [ID] });
    mocks.rpc.mockResolvedValue({ data: { shipments: [{ id: ID }], policies: [] }, error: null });
    expect(await readDispatchDeliveryOptionsAction([ID])).toMatchObject({ ok: false });
  });

  it('방법 적용·인계는 형식을 확인해 같은 요청 번호로 DB에 맡기고, 다른 요청의 응답은 받지 않는다', async () => {
    const handoff = { operatorName: '출고 담당', providerName: '퀵 업체', providerPhone: '02-1234-5678', handoffReference: '인계 메모', occurredAt: '2026-11-11T01:00:00.000Z' };
    const input = { targets: [{ shipmentId: ID, updatedAt: '2026-11-11T00:00:00.123456+00:00' }], method: 'quick', reason: ' 고객 요청 ', handoff, operationId: OPERATION };
    expect(await applyDispatchDeliveryAction({ ...input, method: 'none' })).toMatchObject({ ok: false });
    expect(await applyDispatchDeliveryAction({ ...input, method: 'pickup' })).toMatchObject({ ok: false });
    expect(await applyDispatchDeliveryAction({ ...input, handoff: { ...handoff, extra: 'x' } })).toMatchObject({ ok: false });
    expect(await applyDispatchDeliveryAction({ ...input, targets: [{ shipmentId: ID, updatedAt: 'yesterday' }] })).toMatchObject({ ok: false });
    expect(await applyDispatchDeliveryAction({ ...input, reason: '가'.repeat(1001) })).toMatchObject({ ok: false });
    expect(mocks.rpc).not.toHaveBeenCalled();
    const receipt = { operationId: OPERATION, method: 'quick', results: [{ shipmentId: ID, ok: true, methodChanged: true, handedOff: true }], changed: 1, handedOff: 1, failed: 0, replayed: false };
    mocks.rpc.mockResolvedValue({ data: receipt, error: null });
    expect(await applyDispatchDeliveryAction(input)).toEqual({ ok: true, receipt });
    expect(mocks.rpc).toHaveBeenCalledWith('admin_dispatch_apply_delivery', { p_targets: input.targets, p_method: 'quick', p_reason: '고객 요청', p_handoff: handoff, p_operation_id: OPERATION });
    expect(mocks.refresh).toHaveBeenCalledWith('/orders/[orderId]', 'page');
    mocks.rpc.mockResolvedValue({ data: { ...receipt, operationId: SECOND }, error: null });
    expect(await applyDispatchDeliveryAction(input)).toMatchObject({ ok: false });
    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'operation_conflict' } });
    expect(await applyDispatchDeliveryAction(input)).toEqual({ ok: false, error: expect.stringContaining('같은 처리에 다른 내용이 이미 저장돼 있습니다') });
    mocks.rpc.mockClear();
    await applyDispatchDeliveryAction({ ...input, method: 'parcel', handoff: null, reason: '' });
    expect(mocks.rpc).toHaveBeenCalledWith('admin_dispatch_apply_delivery', expect.objectContaining({ p_method: 'parcel', p_reason: null, p_handoff: null }));
  });
  /* migration 20261128101000: 인계 기록의 인계한 담당자·인계 확인 내용은 선택이다. 없거나 빈 글이면 싣지 않고, 배송 업체·기사·업체 연락처·인계 시각은 필수다. */
  it('인계 기록은 담당자·확인 내용 없이도 보내고 비운 칸은 싣지 않는다. 배송 업체·연락처·시각이 없으면 DB에 가지 않는다', async () => {
    mocks.auth.mockResolvedValue({ operatorAccess: legacyOperatorAccessFixture(), isConfigured: true, user: { id: 'staff' }, isStaff: true, role: 'staff' });
    const required = { providerName: ' 퀵 업체 ', providerPhone: '02-1234-5678', occurredAt: '2026-11-11T01:00:00.000Z' };
    const input = { targets: [{ shipmentId: ID, updatedAt: '2026-11-11T00:00:00.123456+00:00' }], method: 'quick', reason: '고객 요청', handoff: required, operationId: OPERATION };
    for (const broken of [{ ...required, providerName: '' }, { ...required, providerPhone: '  ' }, { providerName: '퀵 업체', providerPhone: '02-1234-5678' }, { ...required, operatorName: 7 }, { ...required, handoffReference: {} }]) {
      expect(await applyDispatchDeliveryAction({ ...input, handoff: broken })).toMatchObject({ ok: false });
    }
    expect(mocks.rpc).not.toHaveBeenCalled();
    const receipt = { operationId: OPERATION, method: 'quick', results: [{ shipmentId: ID, ok: true, methodChanged: true, handedOff: true }], changed: 1, handedOff: 1, failed: 0, replayed: false };
    mocks.rpc.mockResolvedValue({ data: receipt, error: null });
    const sent = { providerName: '퀵 업체', providerPhone: '02-1234-5678', occurredAt: '2026-11-11T01:00:00.000Z' };
    /* 키가 없든, 빈 글이든, null이든 같은 모양(키 없음)으로 보낸다 — 같은 내용을 다시 보낼 때 DB의 요청 비교가 같아야 한다. */
    for (const blank of [{}, { operatorName: '', handoffReference: '   ' }, { operatorName: null, handoffReference: null }]) {
      mocks.rpc.mockClear();
      expect(await applyDispatchDeliveryAction({ ...input, handoff: { ...required, ...blank } })).toEqual({ ok: true, receipt });
      expect(mocks.rpc.mock.calls[0][1].p_handoff).toEqual(sent);
    }
    mocks.rpc.mockClear();
    expect(await applyDispatchDeliveryAction({ ...input, handoff: { ...required, operatorName: ' 출고 담당 ' } })).toEqual({ ok: true, receipt });
    expect(mocks.rpc.mock.calls[0][1].p_handoff).toEqual({ operatorName: '출고 담당', ...sent });
  });
});

describe('선택 배송완료의 택배사 배송완료 일시 (ADR-0045)', () => {
  it('일시·사유를 도착 일시 RPC로 넘기고, 처음 값(null)은 처리 시각이다', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: [{ id: ID, ok: true }], error: null });
    expect(await completeShipmentsAction([ID])).toEqual({ message: '1건을 배송완료로 변경했습니다.', failed: [] });
    expect(mocks.rpc).toHaveBeenLastCalledWith('admin_complete_shipments_at', { target_ids: [ID], p_delivered_at: null, p_reason: null });
    const arrival = new Date(Date.now() - 2 * 86_400_000).toISOString();
    mocks.rpc.mockResolvedValueOnce({ data: [{ id: ID, ok: true, affectedIds: [ID], arrivalIds: [ID] }, { id: SECOND, ok: false, error: 'delivered_at_before_shipped' }], error: null });
    expect(await completeShipmentsAction([ID, SECOND], { deliveredAt: arrival, reason: '' })).toEqual({
      message: '1건을 배송완료로 변경했습니다. 그중 1건은 입력한 택배사 배송완료 일시로 기록했습니다.',
      failed: [{ id: SECOND, reason: expect.stringContaining('발송 등록 시각보다 이릅니다') }] });
    expect(mocks.rpc).toHaveBeenLastCalledWith('admin_complete_shipments_at', { target_ids: [ID, SECOND], p_delivered_at: arrival, p_reason: null });
    // 리뷰 R6: 이미 배송완료돼 있던 건은 일시가 기록되지 않았다고 말한다(DB가 돌려준 arrivalIds만 센다).
    mocks.rpc.mockResolvedValueOnce({ data: [{ id: ID, ok: true, affectedIds: [ID, SECOND], arrivalIds: [SECOND] }], error: null });
    expect(await completeShipmentsAction([ID], { deliveredAt: arrival })).toEqual({ failed: [],
      message: '2건을 배송완료로 변경했습니다. 그중 1건은 입력한 택배사 배송완료 일시로 기록했습니다. 이미 배송완료돼 있던 1건은 기존 배송완료 일시를 그대로 두었습니다.' });
    mocks.rpc.mockResolvedValueOnce({ data: [{ id: ID, ok: true, affectedIds: [ID], arrivalIds: [] }], error: null });
    expect(await completeShipmentsAction([ID], { deliveredAt: arrival })).toEqual({ failed: [],
      message: '1건을 배송완료로 변경했습니다. 모두 이미 배송완료돼 있던 건이라 입력한 일시를 기록하지 않았습니다(기존 배송완료 일시 그대로).' });
  });
  it('물류 계정(sales.dispatch)은 7일보다 이른 일시를 사유가 있어도 넣지 못한다(리뷰 R3)', async () => {
    mocks.auth.mockResolvedValue({ operatorAccess: configuredOperatorAccessFixture('logistics'), isConfigured: true, user: { id: 'logistics' }, isStaff: true, role: 'staff' });
    mocks.rpc.mockClear();
    const late = new Date(Date.now() - 30 * 86_400_000).toISOString();
    expect(await completeShipmentsAction([ID], { deliveredAt: late, reason: '택배사확인' })).toEqual({ error: expect.stringContaining('판매 관리 권한이 있는 운영자만') });
    expect(mocks.rpc).not.toHaveBeenCalled();
    mocks.rpc.mockResolvedValueOnce({ data: [{ id: ID, ok: true, affectedIds: [ID], arrivalIds: [ID] }], error: null });
    expect(await completeShipmentsAction([ID], { deliveredAt: new Date(Date.now() - 3 * 86_400_000).toISOString() })).toHaveProperty('message');
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: 'delivered_at_late_requires_manager' } });
    expect(await completeShipmentsAction([ID], { deliveredAt: new Date(Date.now() - 6.9 * 86_400_000).toISOString() })).toEqual({ error: expect.stringContaining('판매 관리 권한이 있는 운영자만') });
  });
  it('미래 일시·사유 없는 7일보다 이른 일시·형식이 틀린 일시는 RPC 전에 막는다', async () => {
    mocks.rpc.mockClear();
    expect(await completeShipmentsAction([ID], { deliveredAt: new Date(Date.now() + 3_600_000).toISOString() })).toEqual({ error: expect.stringContaining('지금보다 뒤일 수 없습니다') });
    const late = new Date(Date.now() - 8 * 86_400_000).toISOString();
    expect(await completeShipmentsAction([ID], { deliveredAt: late, reason: ' ' })).toEqual({ error: expect.stringContaining('늦게 처리한 사유가 필요합니다') });
    expect(await completeShipmentsAction([ID], { deliveredAt: '2026-11-18 10:00' })).toEqual({ error: '택배사 배송완료 일시를 확인해주세요.' });
    expect(mocks.rpc).not.toHaveBeenCalled();
    mocks.rpc.mockResolvedValueOnce({ data: [{ id: ID, ok: true }], error: null });
    await completeShipmentsAction([ID], { deliveredAt: late, reason: ' 택배사 조회로 확인했으나 처리를 놓침 ' });
    expect(mocks.rpc).toHaveBeenLastCalledWith('admin_complete_shipments_at', { target_ids: [ID], p_delivered_at: late, p_reason: '택배사 조회로 확인했으나 처리를 놓침' });
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: 'delivered_at_late_reason_required' } });
    expect(await completeShipmentsAction([ID], { deliveredAt: late, reason: '택배사 조회 확인' })).toEqual({ error: expect.stringContaining('늦게 처리한 사유가 필요합니다') });
  });
});
