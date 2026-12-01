/* 서버 액션으로 올라가는 사진(리뷰·1:1 문의 작성·이어 쓰기)의 용량 계약.
 *
 * 사진은 폼의 FormData로 서버 액션 본문에 실려 간다. 그 본문은 next.config.ts의
 * `experimental.serverActions.bodySizeLimit`('3mb')에서 잘리고, 넘으면 서버가 요청을
 * 앱 검사에 닿기 전에 거절해 화면이 일반 오류 화면으로 바뀐다. Vercel의 요청 본문 한도(4.5MB)가
 * 따로 있어 설정값만 올려서는 해결되지 않는다.
 *
 * 그래서 사진은 브라우저에서 줄여(lib/photo-upload.client.ts) 올리고, 줄인 뒤 합계가 이 파일의
 * 안전선을 넘으면 보내기 전에 막는다. 서버 검사도 같은 값을 쓰므로 화면이 통과시킨 사진을 서버가
 * 거절하거나, 서버가 약속한 크기를 본문 한도가 거절하는 어긋남이 없다.
 *
 * 서버와 클라이언트가 함께 보는 순수 모듈이다(DB도 env도 브라우저 API도 모른다). */

/** next.config.ts 의 serverActions.bodySizeLimit 와 같은 값. 어긋나면 photo-upload.test.ts 가 잡는다. */
export const SERVER_ACTION_BODY_LIMIT_BYTES = 3 * 1024 * 1024;

/**
 * 사진 합계 안전선. 본문 한도에서 글·폼 필드·multipart 경계(문서 기준 10~20KB)와
 * 서버 액션 요청 틀의 여유를 뺀 값이다. 한 곳에서만 정하고 화면·서버 검사가 같이 쓴다.
 */
export const PHOTO_UPLOAD_TOTAL_MAX_BYTES = 2.5 * 1024 * 1024;

/** 화면 문구용 표기(예: '2.5MB'). */
export const PHOTO_UPLOAD_TOTAL_LABEL = `${PHOTO_UPLOAD_TOTAL_MAX_BYTES / (1024 * 1024)}MB`;

export const PHOTO_TOO_LARGE_MESSAGE =
  '사진 용량이 커서 올릴 수 없어요. 사진 수를 줄이거나 더 작은 사진으로 바꿔 주세요.';

/** 사진 칸 아래 안내 한 줄. 5MB 같은 한도를 약속하지 않고, 실제로 통과하는 기준을 말한다. */
export const PHOTO_UPLOAD_HINT =
  `사진은 올릴 때 자동으로 줄여요. 줄인 뒤 합계가 ${PHOTO_UPLOAD_TOTAL_LABEL}를 넘으면 올릴 수 없어요.`;

export const PHOTO_PREPARING_MESSAGE = '사진을 줄이는 중이에요. 잠시만 기다려 주세요.';

export function photoCountMessage(maxCount: number): string {
  return maxCount > 0
    ? `사진은 ${maxCount}장까지 올릴 수 있어요. 사진 수를 줄여 주세요.`
    : '새 사진을 올리려면 기존 사진을 먼저 빼 주세요.';
}

export function totalPhotoBytes(files: ReadonlyArray<{ size: number }>): number {
  return files.reduce((sum, file) => sum + file.size, 0);
}

/** 이 사진들을 한 번에 보내도 서버 액션 본문 한도 안에 드는가. */
export function photosFitUploadLimit(files: ReadonlyArray<{ size: number }>): boolean {
  return totalPhotoBytes(files) <= PHOTO_UPLOAD_TOTAL_MAX_BYTES;
}

/**
 * 보내기 전 사진 검사. 문제가 없으면 null, 있으면 고객에게 보일 문구.
 * 장수 → 합계 순이다. 장수가 넘친 쪽이 사진을 줄이는 것보다 먼저 고칠 일이기 때문이다.
 */
export function photoSelectionError(
  files: ReadonlyArray<{ size: number }>,
  maxCount: number,
): string | null {
  if (files.length > Math.max(0, maxCount)) return photoCountMessage(maxCount);
  if (!photosFitUploadLimit(files)) return PHOTO_TOO_LARGE_MESSAGE;
  return null;
}
