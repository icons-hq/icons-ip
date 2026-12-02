import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ guard: vi.fn(), prepare: vi.fn(), record: vi.fn(), build: vi.fn(), access: vi.fn() }));
vi.mock('@/lib/admin/guard.server', () => ({ requireAdminScreenAccess: mocks.guard }));
vi.mock('@/lib/admin/pii-access-log.server', () => ({ recordPiiAccess: mocks.access }));
vi.mock('@/lib/admin/list-export.server', () => ({ buildAdminListExportWorkbook: mocks.build }));
vi.mock('@/lib/admin/review-export.server', () => ({ prepareReviewExport: mocks.prepare,
  ReviewExportError: class extends Error { constructor(message: string, readonly status: number) { super(message); } },
}));
import { DELETE, GET, HEAD, OPTIONS, PATCH, POST, PUT, maxDuration, runtime } from './route';
import { ReviewExportError } from '@/lib/admin/review-export.server';
import { reviewExportId as id, reviewExportSnapshotFixture } from '@/test/fixtures/review-export';
const password = 'SyntheticQA-26!', actor = id(10);
/** 엑셀(.xlsx)은 ZIP이다. plainAdminWorkbook이 이 머리말을 확인하므로 가짜 파일에도 붙인다. */
const WORKBOOK = Buffer.concat([Buffer.from('504b0304', 'hex'), Buffer.from('plain-workbook')]);
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
let plain: Buffer;
beforeEach(() => {
  vi.clearAllMocks(); mocks.guard.mockResolvedValue({ user: { id: actor } });
  mocks.prepare.mockResolvedValue({ snapshot: reviewExportSnapshotFixture(), recordFile: mocks.record });
  plain = Buffer.from(WORKBOOK); mocks.build.mockResolvedValue(plain); mocks.record.mockResolvedValue(id(30));
});
/** 화면 버튼은 빈 JSON 객체를 보낸다. 리뷰 엑셀에는 계좌가 없어 비밀번호를 받지 않는다. `null`은 본문 없는 요청이다. */
function request(query = '', body: unknown = {}) {
  return new Request(`https://example.test/api/admin/reviews/export?${query}`, { method: 'POST',
    headers: { origin: 'https://example.test', 'content-type': 'application/json' }, ...(body === null ? {} : { body: JSON.stringify(body) }) });
}
function privateResponse(response: Response) {
  expect(response.headers.get('cache-control')).toBe('private, no-store'); expect(response.headers.get('x-content-type-options')).toBe('nosniff');
}
describe('일반 리뷰 POST export(비밀번호 없음)', () => {
  it('GET/HEAD/OPTIONS 등 허용되지 않은 메서드는 DB나 파일 생성 없이 405다', async () => {
    for (const method of [GET, HEAD, PUT, PATCH, DELETE, OPTIONS]) {
      const response = method(); expect(response.status).toBe(405); expect(response.headers.get('allow')).toBe('POST'); privateResponse(response);
    }
    expect(await GET().json()).toEqual({ error: '리뷰 관리 화면의 [엑셀 다운로드]로 내려받아 주세요.' });
    expect(mocks.guard).not.toHaveBeenCalled(); expect(mocks.prepare).not.toHaveBeenCalled(); expect(mocks.build).not.toHaveBeenCalled();
  });
  it('권한 거절은 private JSON이며 데이터 읽기를 시작하지 않는다', async () => {
    mocks.guard.mockRejectedValue(new Error('NEXT_NOT_FOUND'));
    const response = await POST(request()); expect(response.status).toBe(403); privateResponse(response); expect(mocks.prepare).not.toHaveBeenCalled();
  });
  it.each(['page=3', 'query=a&query=b', 'from=2026-02-30', 'from=2026-10-15&to=2026-10-01', 'sort=invalid', 'password=NeverInURL'])('잘못된 URL %s은 400이며 전체 조회하지 않는다', async query => {
    const response = await POST(request(query)); expect(response.status).toBe(400); privateResponse(response); expect(mocks.prepare).not.toHaveBeenCalled();
  });
  it('누락 Origin·교차 origin·잘못된 Host·비밀번호를 실은 본문·과대 본문을 거절한다', async () => {
    const absent = request(); absent.headers.delete('origin'); expect((await POST(absent)).status).toBe(403);
    const cross = request(); cross.headers.set('origin', 'https://other.test'); expect((await POST(cross)).status).toBe(403);
    const badHost = request(); badHost.headers.set('host', 'example.test@other.test'); expect((await POST(badHost)).status).toBe(403);
    // 예전 화면이 보내던 본문. 파일에 비밀번호가 걸렸다고 오해하지 않도록 새로고침 안내와 함께 거절한다.
    for (const body of [{ password, passwordConfirmation: password }, { password }, { passwordConfirmation: password }, { debug: true }]) {
      const rejected = await POST(request('', body)); expect(rejected.status).toBe(400); privateResponse(rejected);
      const text = await rejected.text(); expect(text).toContain('다운로드 요청을 읽지 못했습니다'); expect(text).not.toContain(password);
    }
    const large = new Request('https://example.test/api/admin/reviews/export', { method: 'POST', headers: { origin: 'https://example.test', 'content-type': 'application/json' }, body: 'x'.repeat(4097) });
    expect((await POST(large)).status).toBe(413); expect(mocks.prepare).not.toHaveBeenCalled(); expect(mocks.build).not.toHaveBeenCalled();
  });
  it.each([['빈 JSON 객체', {}], ['본문 없음', null]])('%s 요청이면 비밀번호 없이 받는다', async (_label, body) => {
    const response = await POST(request('', body));
    expect(response.status).toBe(200); expect(response.headers.get('x-icons-export-encryption')).toBe('none');
    expect(Buffer.from(await response.arrayBuffer()).equals(WORKBOOK)).toBe(true);
  });
  it('snapshot→18열 생성→최종 감사 완료 뒤에만 비밀번호 없는 파일을 내보낸다', async () => {
    const response = await POST(request('sort=helpful_desc&photo=with&reviewId=' + id(1)));
    expect(runtime).toBe('nodejs'); expect(maxDuration).toBe(60);
    expect(mocks.guard).toHaveBeenCalledExactlyOnceWith('/admin/cs/reviews', { capability: 'cs.manage' });
    expect(mocks.prepare).toHaveBeenCalledWith(actor, expect.objectContaining({ sort: 'helpful_desc', photo: 'with', reviewId: id(1) }));
    expect(mocks.build.mock.calls[0][0].columns).toHaveLength(18);
    expect(mocks.prepare.mock.invocationCallOrder[0]).toBeLessThan(mocks.build.mock.invocationCallOrder[0]);
    expect(mocks.build.mock.invocationCallOrder[0]).toBeLessThan(mocks.record.mock.invocationCallOrder[0]);
    // 감사에는 실제로 내려주는 평문 파일의 SHA-256이 들어간다. 평문 버퍼는 응답 본문이 되므로 지우지 않는다.
    expect(mocks.record).toHaveBeenCalledExactlyOnceWith(sha256(WORKBOOK)); expect(plain.equals(WORKBOOK)).toBe(true);
    expect(response.status).toBe(200); privateResponse(response);
    expect(response.headers.get('x-icons-export-audit')).toBe(id(30)); expect(response.headers.get('x-icons-export-rows')).toBe('1');
    expect(response.headers.get('x-icons-export-records')).toBe('1'); expect(response.headers.get('x-icons-export-encryption')).toBe('none');
    expect(response.headers.get('content-type')).toContain('spreadsheetml.sheet');
    expect(response.headers.get('content-disposition')).toContain('xsquare-reviews-'); expect(response.headers.get('content-disposition')).toContain(encodeURIComponent('리뷰'));
    const body = Buffer.from(await response.arrayBuffer());
    expect(body.equals(WORKBOOK)).toBe(true); expect(sha256(body)).toBe(mocks.record.mock.calls[0][0]);
    const snapshot = reviewExportSnapshotFixture();
    expect(mocks.access).toHaveBeenCalledExactlyOnceWith({ actorId: actor, action: 'export', surface: 'export.reviews', path: '/api/admin/reviews/export',
      subjectKind: 'review', subjectIds: snapshot.rows.map(row => row.id), subjectCount: snapshot.total, detail: { auditId: id(30) } });
    expect(mocks.record.mock.invocationCallOrder[0]).toBeLessThan(mocks.access.mock.invocationCallOrder[0]);
  });
  it('개인정보 접속기록을 남기지 못하면 파일을 응답하지 않는다', async () => {
    mocks.access.mockRejectedValueOnce(new Error('pii log down'));
    const response = await POST(request()); expect(response.status).toBe(503); privateResponse(response);
    expect(response.headers.get('content-type')).toContain('application/json'); expect(await response.text()).not.toContain('workbook');
  });
  it.each([403, 409, 503])('최종 감사 %s 실패는 파일을 응답하지 않는다', async status => {
    mocks.record.mockRejectedValue(new ReviewExportError('발급을 확인하지 못했습니다.', status));
    const response = await POST(request()); expect(response.status).toBe(status); privateResponse(response);
    expect(response.headers.get('content-type')).toContain('application/json'); expect(await response.text()).not.toContain('workbook');
    expect(mocks.access).not.toHaveBeenCalled();
  });
  it('만든 바이트가 엑셀(ZIP)이 아니면 내부 메시지 없이 503이고 감사·접속기록을 남기지 않는다', async () => {
    mocks.build.mockResolvedValue(Buffer.from('not-a-workbook'));
    const response = await POST(request()); expect(response.status).toBe(503); privateResponse(response);
    expect(await response.json()).toEqual({ error: '파일을 만들지 못했습니다. 현재 권한과 연결 상태를 확인하고 다시 내려받아 주세요.' });
    expect(mocks.record).not.toHaveBeenCalled(); expect(mocks.access).not.toHaveBeenCalled();
  });
  it('10,001건 상한은 파일 생성 전 422이고, 0건은 정상 파일이다', async () => {
    mocks.prepare.mockRejectedValueOnce(new ReviewExportError('최대 10,000건입니다.', 422));
    const over = await POST(request()); expect(over.status).toBe(422); privateResponse(over); expect(mocks.build).not.toHaveBeenCalled();
    mocks.prepare.mockResolvedValueOnce({ snapshot: reviewExportSnapshotFixture({ total: 0, rows: [] }), recordFile: mocks.record });
    const zero = await POST(request()); expect(zero.status).toBe(200); expect(zero.headers.get('x-icons-export-rows')).toBe('0');
  });
});
