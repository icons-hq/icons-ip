import { readFileSync, readdirSync, statSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { inspectAdminArtworkImage } from './admin/artwork-image.server';
import { readPhoto } from './identity/overseas-evidence.server';
import { inspectInquiryFile } from './inquiry-file-inspection.server';
import sharp from './sharp.server';

/*
 * 서버가 sharp로 여는 형식은 JPEG·PNG·WebP(+문의 첨부의 GIF)뿐이다. libvips는 선언한 형식이 아니라 내용으로 디코더를 고르므로,
 * 받지 않는 형식(SVG→librsvg, AVIF/HEIC→libheif, TIFF→libtiff)은 형식 검사 전에 디코더가 열리지 못하게 막아 둔다.
 */
const canvas = { create: { width: 400, height: 400, channels: 3 as const, background: '#2387dd' } };
const accepted = {
  jpeg: () => sharp(canvas).jpeg().toBuffer(),
  png: () => sharp(canvas).png().toBuffer(),
  webp: () => sharp(canvas).webp().toBuffer(),
  gif: () => sharp(canvas).gif().toBuffer(),
};
const refused = {
  avif: () => sharp(canvas).avif({ effort: 0 }).toBuffer(),
  tiff: () => sharp(canvas).tiff().toBuffer(),
  svg: async () => Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"><rect width="400" height="400" fill="#2387dd"/></svg>'),
};
const UNSUPPORTED = /unsupported image format/i;

describe('sharp 입력 형식 제한', () => {
  it.each(Object.keys(accepted) as (keyof typeof accepted)[])('받는 형식 %s는 열고 끝까지 디코딩한다', async (format) => {
    const bytes = await accepted[format]();
    await expect(sharp(bytes, { failOn: 'error' }).metadata()).resolves.toMatchObject({ format, width: 400, height: 400 });
    const pixel = await sharp(bytes, { failOn: 'error' }).resize({ width: 1, height: 1, fit: 'inside' }).raw().toBuffer();
    expect(pixel.length).toBeGreaterThan(0);
  });

  it.each(Object.keys(refused) as (keyof typeof refused)[])('받지 않는 형식 %s는 디코더가 열리지 않는다', async (format) => {
    await expect(sharp(await refused[format]()).metadata()).rejects.toThrow(UNSUPPORTED);
  });

  it('입력이 아닌 기능(새 이미지 만들기·원시 화소·합성·다른 형식으로 저장)은 막지 않는다', async () => {
    const raw = await sharp(Buffer.alloc(4 * 4 * 3, 128), { raw: { width: 4, height: 4, channels: 3 } }).png().toBuffer();
    expect((await sharp(raw).metadata()).format).toBe('png');
    const merged = await sharp(canvas).composite([{ input: await accepted.png(), top: 0, left: 0 }]).jpeg().toBuffer();
    expect((await sharp(merged).metadata()).format).toBe('jpeg');
    await expect(refused.avif()).resolves.toBeInstanceOf(Buffer);
  });
});

describe('업로드 경로의 형식 제한', () => {
  const request = (body: Uint8Array) => new Request('http://localhost/test', { method: 'POST', body: new Uint8Array(body) });

  it('해외 신분증 사진: JPEG·PNG·WebP만 받고 SVG·AVIF·TIFF 내용은 거절한다', async () => {
    for (const format of ['jpeg', 'png', 'webp'] as const) {
      const photo = await readPhoto(request(await accepted[format]()));
      expect((await sharp(photo).metadata()).format).toBe('jpeg');
    }
    for (const format of Object.keys(refused) as (keyof typeof refused)[]) {
      await expect(readPhoto(request(await refused[format]())), format).rejects.toThrow(UNSUPPORTED);
    }
    // GIF는 디코더가 열려도 형식 검사에서 거절한다.
    await expect(readPhoto(request(await accepted.gif()))).rejects.toThrow('invalid_photo');
  });

  it('작품 이미지: 선언한 형식과 상관없이 받지 않는 형식의 내용은 읽지 못한 이미지로 거절한다', async () => {
    for (const [format, mimeType] of [['jpeg', 'image/jpeg'], ['png', 'image/png'], ['webp', 'image/webp']] as const) {
      expect(await inspectAdminArtworkImage(await accepted[format](), mimeType, 'ip')).toMatchObject({ ok: true });
    }
    for (const format of Object.keys(refused) as (keyof typeof refused)[]) {
      for (const mimeType of ['image/jpeg', 'image/png', 'image/webp'] as const) {
        const result = await inspectAdminArtworkImage(await refused[format](), mimeType, 'ip');
        expect(result, `${format} → ${mimeType}`).toMatchObject({ ok: false, reason: 'decode_failed' });
      }
    }
  });

  it('1:1 문의 첨부: JPEG·PNG·WebP·GIF를 받고 SVG·AVIF·TIFF 내용은 어떤 형식으로 선언해도 거절한다', async () => {
    const mimeTypes = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' } as const;
    for (const format of Object.keys(accepted) as (keyof typeof accepted)[]) {
      expect(await inspectInquiryFile(await accepted[format](), mimeTypes[format]), format).toMatch(/^[a-f0-9]{64}$/);
    }
    for (const format of Object.keys(refused) as (keyof typeof refused)[]) {
      for (const mimeType of Object.values(mimeTypes)) {
        expect(await inspectInquiryFile(await refused[format](), mimeType), `${format} → ${mimeType}`).toBeNull();
      }
    }
  });
});

describe('sharp 차단 계약', () => {
  const SOURCES = ['app', 'components', 'lib'];
  const SHARED_MODULE = 'lib/sharp.server.ts';
  function runtimeSources(path: string): string[] {
    if (!statSync(path).isDirectory()) return [path];
    return readdirSync(path, { withFileTypes: true }).flatMap((entry) => entry.isDirectory()
      ? runtimeSources(`${path}/${entry.name}`)
      : /\.(?:ts|tsx|js|jsx|mjs|cjs)$/.test(entry.name) && !/\.test(?:-support)?\./.test(entry.name) ? [`${path}/${entry.name}`] : []);
  }

  it('서버 코드는 sharp를 직접 가져오지 않고 차단을 건 공용 모듈 하나만 쓴다', () => {
    const files = SOURCES.flatMap(runtimeSources).map((file) => ({ file, text: readFileSync(file, 'utf8') }));
    const importers = files.filter(({ text }) => /(?:from\s*|import\s*\(\s*|require\s*\(\s*|import\s+)['"]sharp['"]/.test(text));
    expect(importers.map(({ file }) => file)).toEqual([SHARED_MODULE]);
    // 차단은 프로세스 전역이라 한 곳에서 모듈 최상위로 한 번만 건다.
    const blockers = files.filter(({ text }) => /\bsharp\.(?:un)?block\(/.test(text));
    expect(blockers.map(({ file }) => file)).toEqual([SHARED_MODULE]);
    expect(blockers[0]?.text.match(/\bsharp\.block\(/g)).toHaveLength(1);
  });
});
