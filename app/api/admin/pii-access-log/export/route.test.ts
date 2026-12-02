import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ guard: vi.fn(), load: vi.fn(), record: vi.fn(), build: vi.fn() }));
vi.mock('@/lib/admin/guard.server', () => ({ requireAdminScreenAccess: mocks.guard }));
vi.mock('@/lib/admin/list-export.server', () => ({ buildAdminListExportWorkbook: mocks.build }));
vi.mock('@/lib/admin/pii-access-log.server', () => {
  class PiiAccessLogError extends Error { constructor() { super('개인정보 접속기록을 남기지 못해 요청을 처리하지 않았습니다. 잠시 후 다시 시도해주세요.'); } }
  class PiiAccessLogExportLimitError extends Error { constructor() { super('한 번에 내려받을 수 있는 기록은 10,000건입니다. 기간이나 조건을 좁혀주세요.'); } }
  return { PiiAccessLogError, PiiAccessLogExportLimitError, loadPiiAccessLogExport: mocks.load, recordPiiAccess: mocks.record };
});
vi.mock('next/navigation', () => ({ unstable_rethrow: vi.fn() }));
import { GET, POST, maxDuration, runtime } from './route';
import { PiiAccessLogError, PiiAccessLogExportLimitError } from '@/lib/admin/pii-access-log.server';

const ACTOR = 'a9000000-0000-4000-8000-000000000002';
const row = { id: '12', at: '2026-11-05T01:00:00Z', actorId: ACTOR, actorName: '점검 합성', actorAccess: 'owner', ip: '203.0.113.9', action: 'view', surface: 'order.detail',
  path: '/admin/sales/orders/x', subjectKind: 'order', subjectIds: [], subjectCount: 1, memberIds: [], memberCount: 0, detail: {}, flags: [] };
/** 엑셀(.xlsx)은 ZIP이다. plainAdminWorkbook이 이 머리말을 확인하므로 가짜 파일에도 붙인다. */
const WORKBOOK = Buffer.concat([Buffer.from('504b0304', 'hex'), Buffer.from('plain-workbook')]);
let plain: Buffer;
beforeEach(() => {
  vi.clearAllMocks(); mocks.guard.mockResolvedValue({ user: { id: 'inspector' } });
  mocks.load.mockResolvedValue({ from: '2026-11-01', to: '2026-11-10', total: 1, capturedAt: '2026-11-18T01:00:00Z', rows: [row] });
  plain = Buffer.from(WORKBOOK); mocks.build.mockResolvedValue(plain);
  mocks.record.mockResolvedValue('77');
});
/** 화면 버튼은 빈 JSON 객체를 보낸다. 접속기록 엑셀에는 계좌가 없어 비밀번호를 받지 않는다. `null`은 본문 없는 요청이다. */
const request = (query = `from=2026-11-01&to=2026-11-10&actor=${ACTOR}&flag=any`, origin = 'https://example.test', body: unknown = {}) => new Request(`https://example.test/api/admin/pii-access-log/export?${query}`, {
  method: 'POST', headers: { origin, 'content-type': 'application/json' }, ...(body === null ? {} : { body: JSON.stringify(body) }) });

describe('개인정보 접속기록 엑셀(비밀번호 없음)', () => {
  it('GET·다른 출처·URL 비밀번호·잘못된 조건은 읽기 전에 거절한다', async () => {
    const get = await GET(); expect(get.status).toBe(405); expect(get.headers.get('allow')).toBe('POST');
    expect(await get.json()).toEqual({ error: '개인정보 접속기록 화면의 [엑셀 다운로드]로 내려받아 주세요.' });
    expect((await POST(request(undefined, 'https://evil.test'))).status).toBe(403);
    expect((await POST(request('from=2026-11-01&to=2026-11-10&password=x'))).status).toBe(400);
    expect((await POST(request('from=2026-11-01&to=2026-11-10&flag=weird'))).status).toBe(400);
    expect(mocks.load).not.toHaveBeenCalled(); expect(mocks.record).not.toHaveBeenCalled();
  });
  it.each([
    ['비밀번호·확인', { password: 'StrongTEST123!', passwordConfirmation: 'StrongTEST123!' }],
    ['비밀번호', { password: 'StrongTEST123!' }],
    ['그 밖의 키', { debug: true }],
  ])('%s를 실은 본문은 읽기 전에 400으로 거절한다', async (_label, body) => {
    const response = await POST(request(undefined, undefined, body));
    expect(response.status).toBe(400); expect((await response.json()).error).toContain('다운로드 요청을 읽지 못했습니다');
    expect(mocks.load).not.toHaveBeenCalled(); expect(mocks.build).not.toHaveBeenCalled(); expect(mocks.record).not.toHaveBeenCalled();
  });
  it.each([['빈 JSON 객체', {}], ['본문 없음', null]])('%s 요청이면 비밀번호 없이 받는다', async (_label, body) => {
    const response = await POST(request(undefined, undefined, body));
    expect(response.status).toBe(200); expect(response.headers.get('x-icons-export-encryption')).toBe('none');
    expect(Buffer.from(await response.arrayBuffer()).equals(WORKBOOK)).toBe(true);
  });
  it('점검 권한으로 같은 조건 전체를 만들고, 내려받은 기록이 남아야 비밀번호 없는 파일을 응답한다', async () => {
    const response = await POST(request());
    expect(runtime).toBe('nodejs'); expect(maxDuration).toBe(60);
    expect(mocks.guard).toHaveBeenCalledWith('/admin/settings/access-log');
    expect(mocks.load).toHaveBeenCalledWith(expect.objectContaining({ from: '2026-11-01', to: '2026-11-10', actor: ACTOR, flag: 'any' }));
    expect(mocks.build.mock.calls[0][0]).toMatchObject({ screenLabel: '개인정보 접속기록', recordCount: 1 });
    expect(mocks.build.mock.calls[0][0].conditions).toContainEqual(['운영자', '점검 합성']);
    expect(mocks.record).toHaveBeenCalledExactlyOnceWith({ actorId: 'inspector', action: 'export', surface: 'access_log', path: '/api/admin/pii-access-log/export', subjectKind: 'none',
      detail: { from: '2026-11-01', to: '2026-11-10', records: 1, actorFiltered: true, subjectFiltered: false, action: null, surface: null, flag: 'any' } });
    // 파일을 만든 뒤, 응답 전에 접속기록이 남는다.
    expect(mocks.build.mock.invocationCallOrder[0]).toBeLessThan(mocks.record.mock.invocationCallOrder[0]);
    expect(response.status).toBe(200); expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(response.headers.get('content-type')).toContain('spreadsheetml.sheet');
    expect(response.headers.get('x-icons-export-audit')).toBe('77'); expect(response.headers.get('x-icons-export-encryption')).toBe('none');
    expect(response.headers.get('x-icons-export-rows')).toBe('1');
    expect(decodeURIComponent(response.headers.get('content-disposition')!)).toMatch(/xsquare-개인정보접속기록-\d{8}-\d{4}\.xlsx/);
    // 응답은 만든 엑셀 그대로이고 평문 버퍼를 지우지 않는다.
    const body = Buffer.from(await response.arrayBuffer());
    expect(body.equals(WORKBOOK)).toBe(true); expect(plain.equals(WORKBOOK)).toBe(true);
  });
  it('기록 실패·한도 초과는 파일 없이 오류로 끝낸다', async () => {
    mocks.record.mockRejectedValueOnce(new PiiAccessLogError());
    const failed = await POST(request()); expect(failed.status).toBe(500); expect((await failed.json()).error).toContain('개인정보 접속기록을 남기지 못해');
    mocks.load.mockRejectedValueOnce(new PiiAccessLogExportLimitError());
    const limited = await POST(request()); expect(limited.status).toBe(400); expect((await limited.json()).error).toContain('10,000건');
  });
  it('만든 바이트가 엑셀(ZIP)이 아니면 접속기록·응답 없이 500이다', async () => {
    mocks.build.mockResolvedValueOnce(Buffer.from('not-a-workbook'));
    const response = await POST(request());
    expect(response.status).toBe(500); expect(response.headers.get('content-type')).toContain('json');
    expect(mocks.record).not.toHaveBeenCalled();
  });
});
