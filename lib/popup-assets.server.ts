import 'server-only';

import { constants } from 'node:fs';
import { open, realpath, type FileHandle } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { Readable } from 'node:stream';

/* 미리 압축해 둔 표현(manifest 의 `encodings`, `__encoded/`)은 보내지 않는다. Next.js 16.4 부터 Route Handler 응답의
 * `Content-Encoding` 을 `sendResponse` 가 항상 지운다(node_modules/next/dist/server/send-response.js FORBIDDEN_HEADERS).
 * 그래서 Brotli/gzip 바이트가 압축 표시 없이 나가고, Vercel CDN 이 그 위에 다시 압축해 브라우저가 한 겹만 풀었다 —
 * 2026-12-01 Next 16.4.6 업그레이드(#775) 뒤 효산의 기억 3D 게임이 압축 바이트를 그대로 보이며 멈췄다.
 * 원본을 보내면 Vercel CDN 이 GLB·JS·HTML 을 받는 쪽 Accept-Encoding 에 맞춰 압축한다(2026-12-04 운영 실측). */
type Representation = { path: string; bytes: number; sha256: string };
export type PopupAsset = Representation & { contentType: string };
type PopupAssetSource = {
  root: string;
  files: Readonly<Record<string, PopupAsset>>;
  canView: () => Promise<boolean>;
};

function responseHeaders() {
  return new Headers({
    'Cache-Control': 'private, no-store, max-age=0',
    'Vary': 'Cookie, Accept-Encoding',
    'X-Content-Type-Options': 'nosniff',
    'X-Robots-Tag': 'noindex, nofollow',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'X-Frame-Options': 'SAMEORIGIN',
    'Content-Security-Policy': "frame-ancestors 'self'; base-uri 'none'; object-src 'none'",
  });
}

function assetFile(parts: string[], files: PopupAssetSource['files']): PopupAsset | undefined {
  if (!Array.isArray(parts) || !parts.length
    || parts.some(part => !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(part))) return;
  const name = parts.join('/');
  return Object.hasOwn(files, name) ? files[name] : undefined;
}

type ByteRange = { start: number; end: number };
function byteRange(value: string | null, size: number): ByteRange | null | 'invalid' {
  if (!value) return null;
  // Other units and multiple ranges may be ignored. This endpoint supports one byte range.
  if (!value.startsWith('bytes=') || value.includes(',')) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!match || (!match[1] && !match[2]) || size === 0) return 'invalid';
  if (!match[1]) {
    const length = Number(match[2]);
    if (!Number.isSafeInteger(length) || length <= 0) return 'invalid';
    return { start: Math.max(0, size - length), end: size - 1 };
  }
  const start = Number(match[1]);
  const end = match[2] ? Number(match[2]) : size - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)
    || start >= size || start > end) return 'invalid';
  return { start, end: Math.min(end, size - 1) };
}

/** Access, allowlist and realpath checks precede every cache validator, including HEAD. */
export async function createPopupAssetResponse(request: Request, parts: string[], source: PopupAssetSource): Promise<Response> {
  const headers = responseHeaders();
  let file: FileHandle | undefined;
  try {
    if (!(await source.canView())) return new Response(null, { status: 404, headers });
    const selected = assetFile(parts, source.files);
    if (!selected) return new Response(null, { status: 404, headers });
    const pathname = join(source.root, selected.path);
    const root = await realpath(source.root);
    const resolved = await realpath(pathname);
    if (resolved !== `${root}${sep}${selected.path}`) return new Response(null, { status: 404, headers });
    file = await open(pathname, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = await file.stat();
    if (!stat.isFile()) return new Response(null, { status: 404, headers });
    if (stat.size !== selected.bytes) return new Response(null, { status: 503, headers });

    // Vercel can recompress responses even with no-transform. Weak validation
    // proves equivalent content without promising identical transfer bytes.
    const tagValue = `"${selected.sha256}"`;
    const etag = `W/${tagValue}`;
    headers.set('Content-Type', selected.contentType);
    headers.set('Accept-Ranges', 'bytes');
    const matches = request.headers.get('if-none-match')?.split(',').some(value => {
      const tag = value.trim();
      return tag === '*' || tag.replace(/^W\//, '') === tagValue;
    });
    if (matches) {
      headers.set('Cache-Control', 'private, max-age=0, must-revalidate, no-transform');
      headers.set('ETag', etag);
      return new Response(null, { status: 304, headers });
    }
    const ifRange = request.headers.get('if-range');
    // If-Range requires a strong validator; never splice a CDN-transformed
    // cached prefix with bytes from the packaged representation.
    const range = request.method === 'HEAD' || ifRange !== null
      ? null : byteRange(request.headers.get('range'), selected.bytes);
    if (range === 'invalid') {
      headers.set('Content-Range', `bytes */${selected.bytes}`);
      return new Response(null, { status: 416, headers });
    }
    const start = range?.start ?? 0;
    const end = range?.end ?? selected.bytes - 1;
    headers.set('Cache-Control', 'private, max-age=0, must-revalidate, no-transform');
    headers.set('ETag', etag);
    headers.set('Content-Length', String(range ? end - start + 1 : selected.bytes));
    if (range) headers.set('Content-Range', `bytes ${start}-${end}/${selected.bytes}`);
    if (request.method === 'HEAD' || selected.bytes === 0) return new Response(null, { status: 200, headers });

    const stream = file.createReadStream({ start, end, autoClose: true });
    file = undefined; // The stream closes the descriptor, including on cancellation.
    const abort = () => stream.destroy();
    request.signal.addEventListener('abort', abort, { once: true });
    stream.once('close', () => request.signal.removeEventListener('abort', abort));
    if (request.signal.aborted) abort();
    return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, { status: range ? 206 : 200, headers });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return new Response(null, { status: code === 'ENOENT' || code === 'ELOOP' ? 404 : 503, headers: responseHeaders() });
  } finally {
    await file?.close();
  }
}
