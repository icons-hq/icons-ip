import 'server-only';
import { exportPasswordError } from './export-password';

export const EXPORT_NO_STORE = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
export class ExportRequestError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}
export function exportErrorResponse(message: string, status: number) {
  return Response.json({ error: message }, { status, headers: EXPORT_NO_STORE });
}

const REFRESH_MESSAGE = '다운로드 요청을 읽지 못했습니다. 화면을 새로고침한 뒤 다시 내려받아 주세요.';

/** Every workbook download is a same-origin JSON POST with only known query keys. A cross-site form cannot send it. */
function assertExportRequest(request: Request, allowedQuery: readonly string[]) {
  const url = new URL(request.url);
  // Next's dev server normalizes Request.url to localhost. Host remains the
  // browser's destination and cannot be set by cross-origin browser scripts.
  // Do not trust x-forwarded-host, which an upstream must explicitly sanitize.
  const host = request.headers.get('host');
  let expectedOrigin = url.origin;
  try {
    if (host) {
      if (/[\\/@?#,\s]/.test(host)) throw new Error('invalid host');
      expectedOrigin = new URL(`${url.protocol}//${host}`).origin;
    }
  } catch { throw new ExportRequestError('현재 관리자 화면에서 다시 내려받아 주세요.', 403); }
  if (request.headers.get('origin') !== expectedOrigin || request.headers.get('sec-fetch-site') === 'cross-site') {
    throw new ExportRequestError('현재 관리자 화면에서 다시 내려받아 주세요.', 403);
  }
  if ([...url.searchParams.keys()].some(key => !allowedQuery.includes(key) || url.searchParams.getAll(key).length !== 1)) {
    throw new ExportRequestError('다운로드 조건이 맞지 않습니다. 목록 화면을 새로고침한 뒤 다시 내려받아 주세요.');
  }
  if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') {
    throw new ExportRequestError(REFRESH_MESSAGE, 415);
  }
}

/** Reads at most 4 KiB of a JSON object body and zeroes the raw bytes; `null` when there is no body or it is empty. Never return or log the body. */
async function readExportBody(request: Request): Promise<Record<string, unknown> | null> {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 4096) { await reader.cancel(); throw new ExportRequestError(REFRESH_MESSAGE, 413); }
      chunks.push(value);
    }
    if (size === 0) return null;
    let body: unknown;
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { throw new ExportRequestError(REFRESH_MESSAGE); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ExportRequestError(REFRESH_MESSAGE);
    return body as Record<string, unknown>;
  } finally {
    for (const chunk of chunks) chunk.fill(0);
    reader.releaseLock();
  }
}

/** 계좌번호가 담기는 파일(환불 송금 대기 목록 엑셀)만 이 경로로 비밀번호를 받는다. */
export async function readExportPassword(request: Request, allowedQuery: readonly string[]): Promise<string> {
  assertExportRequest(request, allowedQuery);
  const values = await readExportBody(request);
  if (!values) throw new ExportRequestError('비밀번호를 입력해주세요.');
  if (Object.keys(values).some(key => !['password', 'passwordConfirmation'].includes(key))) throw new ExportRequestError(REFRESH_MESSAGE);
  const error = exportPasswordError(values.password, values.passwordConfirmation);
  if (error) throw new ExportRequestError(error);
  return values.password as string;
}

/**
 * 비밀번호 없이 받는 파일(2026-12-02 사용자 결정 "계좌 파일만 유지"): 본문은 비었거나 `{}`여야 한다.
 * 비밀번호를 보내는 예전 화면은 새로고침 안내로 막는다 — 파일을 열 비밀번호가 걸렸다고 오해하지 않게 한다.
 */
export async function readExportRequest(request: Request, allowedQuery: readonly string[]): Promise<void> {
  assertExportRequest(request, allowedQuery);
  const values = await readExportBody(request);
  if (values && Object.keys(values).length) throw new ExportRequestError(REFRESH_MESSAGE);
}
