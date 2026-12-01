import { describe, expect, it, vi } from 'vitest';
import {
  PHOTO_KEEP_AS_IS_BYTES,
  PHOTO_REDUCE_STEPS,
  browserPhotoCodec,
  preparePhotos,
  reducedPhotoName,
  shouldReducePhoto,
  type PhotoCodec,
  type PhotoReduceStep,
} from './photo-upload.client';
import { PHOTO_UPLOAD_TOTAL_MAX_BYTES } from './photo-upload';

const MB = 1024 * 1024;

function fakeFile(name: string, type: string, size: number) {
  /* 실제 바이트를 만들면 시험이 느리다. 크기만 가진 File 이면 충분하다. */
  const file = new File(['x'], name, { type, lastModified: 1_700_000_000_000 });
  Object.defineProperty(file, 'size', { value: size });
  return file;
}

/** 단계별로 정해 둔 크기의 JPEG 를 돌려주는 코덱. sizes 에 없는 파일은 디코딩 불가(null). */
function codecWith(sizes: Record<string, number[]>) {
  const calls: Array<{ name: string; step: PhotoReduceStep }> = [];
  const codec: PhotoCodec = {
    async reencode(file, step) {
      calls.push({ name: file.name, step });
      const bySize = sizes[file.name];
      if (!bySize) return null;
      const index = PHOTO_REDUCE_STEPS.findIndex((candidate) => candidate.maxEdge === step.maxEdge);
      const size = bySize[Math.min(index, bySize.length - 1)];
      return new Blob([new Uint8Array(size)], { type: 'image/jpeg' });
    },
  };
  return { codec, calls };
}

describe('줄일지 판단', () => {
  it('작은 JPEG·PNG·WebP 는 그대로 두고 큰 것은 줄인다', () => {
    for (const type of ['image/jpeg', 'image/png', 'image/webp']) {
      expect(shouldReducePhoto({ type, size: PHOTO_KEEP_AS_IS_BYTES })).toBe(false);
      expect(shouldReducePhoto({ type, size: PHOTO_KEEP_AS_IS_BYTES + 1 })).toBe(true);
    }
  });

  it('움직이는 그림(GIF)은 크기와 관계없이 줄이지 않는다', () => {
    expect(shouldReducePhoto({ type: 'image/gif', size: 20 * MB })).toBe(false);
  });

  it('허용 형식 밖(HEIC 등)은 크기와 관계없이 줄여 본다 — 브라우저가 읽으면 JPEG 가 된다', () => {
    expect(shouldReducePhoto({ type: 'image/heic', size: 100 })).toBe(true);
    expect(shouldReducePhoto({ type: '', size: 100 })).toBe(true);
  });

  it('줄인 사진 이름은 확장자만 .jpg 로 바꾼다', () => {
    expect(reducedPhotoName('IMG_0001.HEIC')).toBe('IMG_0001.jpg');
    expect(reducedPhotoName('여행 사진.v2.png')).toBe('여행 사진.v2.jpg');
    expect(reducedPhotoName('noext')).toBe('noext.jpg');
    expect(reducedPhotoName('.png')).toBe('photo.jpg');
    expect(reducedPhotoName('')).toBe('photo.jpg');
  });
});

describe('preparePhotos', () => {
  it('큰 사진은 JPEG 로 줄이고 이름·종류·수정 시각을 이어 받는다', async () => {
    const { codec, calls } = codecWith({ 'a.png': [400 * 1024] });
    const original = fakeFile('a.png', 'image/png', 6 * MB);

    const result = await preparePhotos([original], codec);

    expect(result.files).toHaveLength(1);
    expect(result.files[0]).not.toBe(original);
    expect(result.files[0].name).toBe('a.jpg');
    expect(result.files[0].type).toBe('image/jpeg');
    expect(result.files[0].lastModified).toBe(original.lastModified);
    expect(result.files[0].size).toBe(400 * 1024);
    expect(result.reduced).toBe(1);
    expect(calls).toEqual([{ name: 'a.png', step: PHOTO_REDUCE_STEPS[0] }]);
    expect(PHOTO_REDUCE_STEPS[0]).toEqual({ maxEdge: 1600, quality: 0.8 });
  });

  it('이미 작은 사진과 GIF 는 코덱을 부르지 않고 원본 그대로 돌려준다', async () => {
    const { codec, calls } = codecWith({});
    const small = fakeFile('small.jpg', 'image/jpeg', 300 * 1024);
    const gif = fakeFile('move.gif', 'image/gif', 2 * MB);

    const result = await preparePhotos([small, gif], codec);

    expect(result.files).toEqual([small, gif]);
    expect(result.files[0]).toBe(small);
    expect(result.reduced).toBe(0);
    expect(calls).toEqual([]);
    expect(result.totalBytes).toBe(300 * 1024 + 2 * MB);
    expect(result.fits).toBe(true);
  });

  it('사진 순서를 지킨다(작은 것·큰 것·GIF 가 섞여도)', async () => {
    const { codec } = codecWith({ 'big.jpg': [500 * 1024] });
    const small = fakeFile('small.jpg', 'image/jpeg', 100 * 1024);
    const big = fakeFile('big.jpg', 'image/jpeg', 5 * MB);
    const gif = fakeFile('move.gif', 'image/gif', 100 * 1024);

    const result = await preparePhotos([small, big, gif], codec);

    expect(result.files.map((file) => file.name)).toEqual(['small.jpg', 'big.jpg', 'move.gif']);
    expect(result.files[0]).toBe(small);
    expect(result.files[1]).not.toBe(big);
    expect(result.files[2]).toBe(gif);
  });

  it('다시 만든 쪽이 더 크면 원본을 쓴다', async () => {
    const { codec } = codecWith({ 'tight.jpg': [900 * 1024] });
    const original = fakeFile('tight.jpg', 'image/jpeg', 700 * 1024);

    const result = await preparePhotos([original], codec);

    expect(result.files[0]).toBe(original);
    expect(result.reduced).toBe(0);
  });

  it('합계가 안전선을 넘으면 더 작은 단계로 원본에서 다시 줄이고, 들어오면 멈춘다', async () => {
    /* 5장: 첫 단계에서 한 장 0.8MB(합 4MB), 둘째 단계에서 0.45MB(합 2.25MB). */
    const names = ['1', '2', '3', '4', '5'].map((n) => `p${n}.jpg`);
    const { codec, calls } = codecWith(Object.fromEntries(names.map((name) => [name, [0.8 * MB, 0.45 * MB, 0.3 * MB]])));
    const originals = names.map((name) => fakeFile(name, 'image/jpeg', 4 * MB));

    const result = await preparePhotos(originals, codec);

    expect(calls.filter((call) => call.step.maxEdge === 1600)).toHaveLength(5);
    expect(calls.filter((call) => call.step.maxEdge === 1280)).toHaveLength(5);
    expect(calls.filter((call) => call.step.maxEdge === 1024)).toHaveLength(0);
    /* 둘째 단계도 원본에서 시작한다. 이미 줄인 사진을 또 줄이면 화질만 깎인다. */
    expect(calls.every((call) => originals.some((file) => file.name === call.name))).toBe(true);
    expect(result.fits).toBe(true);
    expect(result.reduced).toBe(5);
    expect(result.totalBytes).toBeLessThanOrEqual(PHOTO_UPLOAD_TOTAL_MAX_BYTES);
  });

  it('가장 작은 단계로도 합계를 못 맞추면 fits=false 로 알린다', async () => {
    const { codec, calls } = codecWith({ 'big.jpg': [3 * MB, 3 * MB, 3 * MB] });
    const original = fakeFile('big.jpg', 'image/jpeg', 6 * MB);

    const result = await preparePhotos([original], codec);

    expect(calls.map((call) => call.step.maxEdge)).toEqual(PHOTO_REDUCE_STEPS.map((step) => step.maxEdge));
    expect(result.fits).toBe(false);
  });

  it('디코딩하지 못하는 파일은 원본 그대로 두고 다음 단계에서 다시 시도하지 않는다', async () => {
    const { codec, calls } = codecWith({});
    const heic = fakeFile('IMG_1.heic', 'image/heic', 4 * MB);

    const result = await preparePhotos([heic], codec);

    expect(result.files[0]).toBe(heic);
    expect(result.reduced).toBe(0);
    expect(result.fits).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it('코덱이 예외를 던져도 원본을 두고 계속한다', async () => {
    const codec: PhotoCodec = { reencode: vi.fn().mockRejectedValue(new Error('canvas 실패')) };
    const original = fakeFile('x.jpg', 'image/jpeg', 2 * MB);

    const result = await preparePhotos([original], codec);

    expect(result.files[0]).toBe(original);
    expect(result.fits).toBe(true);
  });

  it('사진이 없으면 아무것도 하지 않는다', async () => {
    const { codec, calls } = codecWith({});
    const result = await preparePhotos([], codec);
    expect(result).toEqual({ files: [], totalBytes: 0, fits: true, reduced: 0 });
    expect(calls).toEqual([]);
  });
});

describe('browserPhotoCodec', () => {
  it('브라우저가 아닌 곳(document 없음)에서는 줄이지 못한다고 답한다', async () => {
    await expect(browserPhotoCodec.reencode(fakeFile('a.jpg', 'image/jpeg', 2 * MB), PHOTO_REDUCE_STEPS[0])).resolves.toBeNull();
  });
});
