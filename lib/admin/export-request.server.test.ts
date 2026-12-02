import { describe, expect, it } from 'vitest';
import { EXPORT_PASSWORD_HINT } from './export-password';
import { ExportRequestError, readExportPassword, readExportRequest } from './export-request.server';

const REFRESH = '다운로드 요청을 읽지 못했습니다. 화면을 새로고침한 뒤 다시 내려받아 주세요.';
const SAME_SCREEN = '현재 관리자 화면에서 다시 내려받아 주세요.';
const QUERY_MISMATCH = '다운로드 조건이 맞지 않습니다. 목록 화면을 새로고침한 뒤 다시 내려받아 주세요.';
const ALLOWED = ['screen', 'tab'];
const PASSWORD = 'StrongTEST123!';

/** `body`가 null이면 본문 없는 요청이고, 아니면 그 문자열을 그대로 본문으로 보낸다. 화면 버튼의 기본 본문은 빈 JSON 객체다. */
function request(body: string | null = '{}', { query = 'screen=orders', headers = {} }: { query?: string; headers?: Record<string, string> } = {}) {
  return new Request(`https://example.test/api/admin/export?${query}`, { method: 'POST',
    headers: { origin: 'https://example.test', 'content-type': 'application/json', ...headers }, ...(body === null ? {} : { body }) });
}
/** 거절을 기다려 ExportRequestError를 돌려준다. 다른 오류나 성공은 시험 실패다. */
async function failure(promise: Promise<unknown>) {
  const error = await promise.then(() => null, (reason: unknown) => reason);
  expect(error).toBeInstanceOf(ExportRequestError);
  return error as ExportRequestError;
}

describe('readExportRequest: 계좌가 없는 엑셀은 비밀번호 없이 받는다', () => {
  it.each([
    ['빈 JSON 객체', '{}'],
    ['공백이 낀 빈 JSON 객체', ' \n{ }\t'],
    ['본문 없음', null],
    // 빈 문자열 본문은 null이 아니라 읽을 바이트가 없는 스트림이다(Request 동작). 본문이 없는 것과 같게 본다.
    ['0바이트 본문', ''],
  ])('%s는 받고 본문을 돌려주지 않는다', async (_label, body) => {
    await expect(readExportRequest(request(body), ALLOWED)).resolves.toBeUndefined();
  });
  it('content-type의 charset 매개변수와 허용한 조건 키는 받는다', async () => {
    await expect(readExportRequest(request('{}', { query: 'screen=orders&tab=ready', headers: { 'content-type': 'application/json; charset=utf-8' } }), ALLOWED)).resolves.toBeUndefined();
    await expect(readExportRequest(request('{}', { query: '' }), ALLOWED)).resolves.toBeUndefined();
  });
  it.each([
    ['비밀번호·확인', { password: PASSWORD, passwordConfirmation: PASSWORD }],
    ['비밀번호만', { password: PASSWORD }],
    ['확인만', { passwordConfirmation: PASSWORD }],
    ['빈 비밀번호 칸', { password: '' }],
    ['그 밖의 키', { debug: true }],
  ])('본문에 %s가 있으면 새로고침 안내와 함께 400으로 거절한다', async (_label, body) => {
    const error = await failure(readExportRequest(request(JSON.stringify(body)), ALLOWED));
    expect(error.status).toBe(400); expect(error.message).toBe(REFRESH);
    // 거절 문구에 본문(비밀번호)을 되돌려 주지 않는다.
    expect(error.message).not.toContain(PASSWORD);
  });
  // 비어 있다고 보는 것은 0바이트뿐이다. 공백만 든 본문은 JSON이 아니라서 거절한다.
  it.each(['[]', 'null', '1', '"text"', 'true', '{', 'not json', ' '])('JSON 객체가 아닌 본문 %j은 400으로 거절한다', async body => {
    const error = await failure(readExportRequest(request(body), ALLOWED));
    expect(error.status).toBe(400); expect(error.message).toBe(REFRESH);
  });
  it('본문은 4096바이트까지만 받고 넘으면 413으로 거절한다', async () => {
    await expect(readExportRequest(request(`{}${' '.repeat(4094)}`), ALLOWED)).resolves.toBeUndefined();
    for (const body of [`{}${' '.repeat(4095)}`, 'x'.repeat(10_000)]) {
      const error = await failure(readExportRequest(request(body), ALLOWED));
      expect(error.status).toBe(413); expect(error.message).toBe(REFRESH);
    }
  });
  it('같은 출처 요청만 받는다', async () => {
    const absent = request(); absent.headers.delete('origin');
    const other = request(); other.headers.set('origin', 'https://evil.test');
    const crossSite = request(); crossSite.headers.set('sec-fetch-site', 'cross-site');
    // x-forwarded-host는 믿지 않는다. Host와 Origin이 서로 다르면 거절한다.
    const forwarded = request(); forwarded.headers.set('host', 'icons-qa.localhost:4348'); forwarded.headers.set('x-forwarded-host', 'example.test');
    for (const rejected of [absent, other, crossSite, forwarded]) {
      const error = await failure(readExportRequest(rejected, ALLOWED));
      expect(error.status).toBe(403); expect(error.message).toBe(SAME_SCREEN);
    }
    // 개발 서버처럼 Request.url이 localhost로 바뀌어도 Host와 Origin이 같으면 같은 출처다.
    const dev = request(); dev.headers.set('host', 'icons-qa.localhost:4348'); dev.headers.set('origin', 'https://icons-qa.localhost:4348');
    await expect(readExportRequest(dev, ALLOWED)).resolves.toBeUndefined();
  });
  it.each(['example.test@evil.test', 'example.test,evil.test', 'example.test/path', 'example.test?query', 'example.test#fragment', 'example.test with-space', 'example.test:99999'])(
    '잘못된 Host %s는 403으로 거절한다', async host => {
      const malformed = request(); malformed.headers.set('host', host);
      const error = await failure(readExportRequest(malformed, ALLOWED));
      expect(error.status).toBe(403); expect(error.message).toBe(SAME_SCREEN);
    },
  );
  it.each(['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x'])('JSON이 아닌 content-type %s는 415로 거절한다', async contentType => {
    // 다른 사이트의 HTML 폼은 이 형식으로만 보낼 수 있다.
    const error = await failure(readExportRequest(request('{}', { headers: { 'content-type': contentType } }), ALLOWED));
    expect(error.status).toBe(415); expect(error.message).toBe(REFRESH);
  });
  it('content-type이 없으면 본문이 없어도 415로 거절한다', async () => {
    const bare = request(null); bare.headers.delete('content-type');
    expect((await failure(readExportRequest(bare, ALLOWED))).status).toBe(415);
  });
  it.each([
    ['비밀번호가 실린 주소', 'screen=orders&password=NeverInUrl'],
    ['모르는 키', 'screen=orders&debug=1'],
    ['같은 키 반복', 'screen=orders&screen=claims'],
  ])('%s는 400으로 거절한다', async (_label, query) => {
    const error = await failure(readExportRequest(request('{}', { query }), ALLOWED));
    expect(error.status).toBe(400); expect(error.message).toBe(QUERY_MISMATCH);
  });
  it('허용 키가 없는 다운로드는 주소에 어떤 조건도 올 수 없다', async () => {
    expect((await failure(readExportRequest(request('{}', { query: 'screen=orders' }), []))).status).toBe(400);
    await expect(readExportRequest(request('{}', { query: '' }), [])).resolves.toBeUndefined();
  });
});

describe('readExportPassword: 계좌가 담긴 파일만 비밀번호를 받는다', () => {
  it('readExportRequest가 받는 빈 JSON 객체·본문 없음·0바이트 본문은 비밀번호 없음으로 거절한다', async () => {
    const empty = await failure(readExportPassword(request('{}'), ALLOWED));
    expect(empty.status).toBe(400); expect(empty.message).toBe(EXPORT_PASSWORD_HINT);
    // 본문이 없거나 0바이트면 JSON 읽기 오류(새로고침 안내)가 아니라 "비밀번호를 입력해주세요"다.
    for (const body of [null, '']) {
      const absent = await failure(readExportPassword(request(body), ALLOWED));
      expect(absent.status).toBe(400); expect(absent.message).toBe('비밀번호를 입력해주세요.');
    }
  });
  it('비밀번호와 확인이 맞는 본문은 비밀번호를 돌려주고, 확인 불일치·그 밖의 키는 거절한다', async () => {
    await expect(readExportPassword(request(JSON.stringify({ password: PASSWORD, passwordConfirmation: PASSWORD })), ALLOWED)).resolves.toBe(PASSWORD);
    const mismatch = await failure(readExportPassword(request(JSON.stringify({ password: PASSWORD, passwordConfirmation: 'Other123!' })), ALLOWED));
    expect(mismatch.status).toBe(400); expect(mismatch.message).toBe('비밀번호가 일치하지 않습니다. 다시 입력해주세요.');
    const extra = await failure(readExportPassword(request(JSON.stringify({ password: PASSWORD, passwordConfirmation: PASSWORD, debug: true })), ALLOWED));
    expect(extra.status).toBe(400); expect(extra.message).toBe(REFRESH);
  });
  it.each([['readExportRequest', readExportRequest], ['readExportPassword', readExportPassword]])('%s는 같은 요청 확인(출처·주소·content-type·크기)을 거친다', async (_name, read) => {
    const other = request(); other.headers.set('origin', 'https://evil.test');
    expect((await failure(read(other, ALLOWED))).status).toBe(403);
    expect((await failure(read(request('{}', { query: 'screen=orders&password=x' }), ALLOWED))).status).toBe(400);
    expect((await failure(read(request('{}', { headers: { 'content-type': 'text/plain' } }), ALLOWED))).status).toBe(415);
    expect((await failure(read(request('x'.repeat(4097)), ALLOWED))).status).toBe(413);
  });
});
