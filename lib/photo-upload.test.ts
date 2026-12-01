import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MAX_INQUIRY_IMAGE_BYTES } from './inquiries';
import {
  PHOTO_TOO_LARGE_MESSAGE,
  PHOTO_UPLOAD_HINT,
  PHOTO_UPLOAD_TOTAL_LABEL,
  PHOTO_UPLOAD_TOTAL_MAX_BYTES,
  SERVER_ACTION_BODY_LIMIT_BYTES,
  photoCountMessage,
  photoSelectionError,
  photosFitUploadLimit,
  totalPhotoBytes,
} from './photo-upload';
import { MAX_REVIEW_IMAGE_BYTES } from './reviews';

const MB = 1024 * 1024;
const photo = (size: number) => ({ size });

describe('사진 용량 계약', () => {
  it('합계 안전선은 서버 액션 본문 한도보다 글·폼·multipart 여유만큼 작다', () => {
    expect(PHOTO_UPLOAD_TOTAL_MAX_BYTES).toBe(2.5 * MB);
    /* 문서는 multipart 덧붙임을 10~20KB로 본다. 글(리뷰 1,000자·문의 2,000자는 한글 UTF-8로 최대 6KB 남짓)을 더해도 넉넉해야 한다. */
    expect(SERVER_ACTION_BODY_LIMIT_BYTES - PHOTO_UPLOAD_TOTAL_MAX_BYTES).toBeGreaterThanOrEqual(256 * 1024);
    expect(PHOTO_UPLOAD_TOTAL_LABEL).toBe('2.5MB');
  });

  it('next.config.ts 의 serverActions.bodySizeLimit 가 이 계약이 가정한 값이다', () => {
    const config = readFileSync(new URL('../next.config.ts', import.meta.url), 'utf8');
    const match = config.match(/bodySizeLimit:\s*'(\d+)mb'/i);
    expect(match, 'bodySizeLimit 설정을 찾지 못했다').not.toBeNull();
    /* 한도가 줄면 안전선이 본문을 넘는다. 늘리는 것은 안전하지만 그때는 이 상수와 화면 안내를 같이 고쳐야 하는지 사람이 정한다. */
    expect(Number(match?.[1]) * MB).toBe(SERVER_ACTION_BODY_LIMIT_BYTES);
  });

  it('한 장의 서버 검사 한도는 합계 안전선과 같다 — 본문 한도보다 큰 값을 약속하지 않는다', () => {
    expect(MAX_REVIEW_IMAGE_BYTES).toBe(PHOTO_UPLOAD_TOTAL_MAX_BYTES);
    expect(MAX_INQUIRY_IMAGE_BYTES).toBe(PHOTO_UPLOAD_TOTAL_MAX_BYTES);
    expect(MAX_REVIEW_IMAGE_BYTES).toBeLessThan(SERVER_ACTION_BODY_LIMIT_BYTES);
  });

  it('안내 문구는 실제로 통과하는 기준을 말하고 5MB 를 약속하지 않는다', () => {
    expect(PHOTO_UPLOAD_HINT).toContain(PHOTO_UPLOAD_TOTAL_LABEL);
    expect(PHOTO_UPLOAD_HINT).not.toMatch(/(?<![\d.])5MB/); // 옛 '장당 5MB' 안내
    expect(PHOTO_TOO_LARGE_MESSAGE).toContain('사진 수를 줄이거나 더 작은 사진');
  });
});

describe('합계 검사', () => {
  it('합계는 모든 사진 크기의 합이다', () => {
    expect(totalPhotoBytes([])).toBe(0);
    expect(totalPhotoBytes([photo(1 * MB), photo(0.5 * MB)])).toBe(1.5 * MB);
  });

  it('안전선 바로 아래·정확히 같음은 통과하고 1바이트라도 넘으면 막는다', () => {
    expect(photosFitUploadLimit([photo(PHOTO_UPLOAD_TOTAL_MAX_BYTES - 1)])).toBe(true);
    expect(photosFitUploadLimit([photo(PHOTO_UPLOAD_TOTAL_MAX_BYTES)])).toBe(true);
    expect(photosFitUploadLimit([photo(PHOTO_UPLOAD_TOTAL_MAX_BYTES + 1)])).toBe(false);
    expect(photosFitUploadLimit([photo(1.5 * MB), photo(1.5 * MB)])).toBe(false);
    expect(photosFitUploadLimit([])).toBe(true);
  });

  it('보내기 전 검사: 장수가 먼저, 그다음 합계', () => {
    expect(photoSelectionError([], 5)).toBeNull();
    expect(photoSelectionError([photo(MB), photo(MB)], 5)).toBeNull();
    expect(photoSelectionError([photo(MB), photo(MB), photo(MB)], 5)).toBe(PHOTO_TOO_LARGE_MESSAGE);
    expect(photoSelectionError([photo(1), photo(1), photo(1)], 2)).toBe(photoCountMessage(2));
    /* 장수와 용량이 모두 넘으면 장수부터 알린다. */
    expect(photoSelectionError([photo(3 * MB), photo(3 * MB), photo(3 * MB)], 2)).toBe(photoCountMessage(2));
  });

  it('수정 화면에서 기존 사진이 자리를 다 차지하면 새 사진은 올릴 수 없다고 알린다', () => {
    expect(photoCountMessage(0)).toContain('기존 사진을 먼저 빼');
    expect(photoSelectionError([photo(1)], 0)).toBe(photoCountMessage(0));
    expect(photoSelectionError([], 0)).toBeNull();
    expect(photoCountMessage(3)).toContain('3장');
  });
});
