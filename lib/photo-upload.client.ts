'use client';

import { useCallback, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  PHOTO_UPLOAD_TOTAL_MAX_BYTES,
  photoSelectionError,
  totalPhotoBytes,
} from './photo-upload';

/* 리뷰·1:1 문의 사진을 고르는 순간 브라우저에서 줄이고, 보내기 전에 합계를 검사한다.
 *
 * 서버 액션 본문 한도(3MB)와 Vercel 요청 본문 한도(4.5MB) 때문에 휴대폰 원본(3~8MB)은 그대로 보낼 수 없다.
 * 용량 계약과 문구는 lib/photo-upload.ts 에 있고, 이 파일은 그 계약을 브라우저에서 지키는 부분이다.
 *
 * - 줄이기: 긴 변 1,600px 안팎의 JPEG(품질 0.8)로 다시 만든다. 이미 작은 JPEG·PNG·WebP(600KB 이하)와
 *   움직이는 그림(GIF)은 그대로 둔다. 합계가 여전히 크면 더 작은 단계로 한 번씩 더 줄인다.
 * - 회전: EXIF 방향을 반영해 그린 뒤 저장하므로 화면에 보이는 모양 그대로 올라간다(EXIF는 남지 않는다).
 * - 디코딩하지 못하는 파일(HEIC 등)은 줄이지 못하고 원본 그대로 두며, 합계 검사가 막을지 정한다.
 * - 줄인 결과는 파일 입력칸의 files 를 바꿔 싣는다. 폼은 그대로 form action 으로 제출되고, 합계가 넘으면
 *   onSubmit 에서 막으므로 서버 액션이 불리지 않아 쓰던 글·별점이 그대로 남는다. */

export interface PhotoReduceStep {
  /** 긴 변 최대 픽셀. */
  maxEdge: number;
  /** JPEG 품질(0~1). */
  quality: number;
}

/** 첫 단계가 기본이고, 합계가 안전선을 넘을 때만 다음 단계로 내려간다. */
export const PHOTO_REDUCE_STEPS: readonly PhotoReduceStep[] = [
  { maxEdge: 1600, quality: 0.8 },
  { maxEdge: 1280, quality: 0.72 },
  { maxEdge: 1024, quality: 0.65 },
];

/** 이 크기 이하의 JPEG·PNG·WebP 는 다시 만들지 않는다. */
export const PHOTO_KEEP_AS_IS_BYTES = 600 * 1024;

const KEEP_AS_IS_TYPES: ReadonlySet<string> = new Set(['image/jpeg', 'image/png', 'image/webp']);

export interface PhotoCodec {
  /**
   * 사진을 디코딩해 긴 변 maxEdge 이하의 JPEG 로 다시 인코딩한다.
   * 브라우저가 읽지 못하는 파일이면 null.
   */
  reencode(file: File, step: PhotoReduceStep): Promise<Blob | null>;
}

/** 줄일 대상인가. GIF 는 움직임이 사라지므로 줄이지 않는다. */
export function shouldReducePhoto(file: { type: string; size: number }): boolean {
  if (file.type === 'image/gif') return false;
  if (KEEP_AS_IS_TYPES.has(file.type) && file.size <= PHOTO_KEEP_AS_IS_BYTES) return false;
  return true;
}

/** 줄인 파일 이름: 확장자만 .jpg 로 바꾼다. 이름이 비면 photo. */
export function reducedPhotoName(name: string): string {
  const base = name.replace(/\.[^./\\]*$/, '').trim();
  return `${base || 'photo'}.jpg`;
}

export interface PreparedPhotos {
  files: File[];
  totalBytes: number;
  /** 합계가 안전선 안인가. */
  fits: boolean;
  /** 다시 만들어진 사진 수. */
  reduced: number;
}

/**
 * 고른 사진을 올릴 수 있는 모양으로 만든다. 순서는 그대로다.
 * 코덱은 주입한다 — canvas 가 없는 시험 환경에서도 이 흐름을 그대로 시험하기 위해서다.
 */
export async function preparePhotos(
  files: readonly File[],
  codec: PhotoCodec,
  limit: number = PHOTO_UPLOAD_TOTAL_MAX_BYTES,
  steps: readonly PhotoReduceStep[] = PHOTO_REDUCE_STEPS,
): Promise<PreparedPhotos> {
  let current: File[] = [...files];
  const undecodable = new Set<number>();
  const candidates = files.flatMap((file, index) => (shouldReducePhoto(file) ? [index] : []));

  for (const step of candidates.length ? steps : []) {
    /* 단계마다 원본에서 다시 만든다. 이미 줄인 사진을 또 줄이면 화질만 깎인다. */
    const next = [...files];
    for (const index of candidates) {
      if (undecodable.has(index)) continue;
      const original = files[index];
      let blob: Blob | null = null;
      try {
        blob = await codec.reencode(original, step);
      } catch {
        blob = null;
      }
      if (!blob || blob.size === 0) {
        undecodable.add(index);
        continue;
      }
      /* 이미 잘 압축된 사진은 다시 만들면 오히려 커질 수 있다. 작은 쪽을 쓴다. */
      if (blob.size < original.size) {
        next[index] = new File([blob], reducedPhotoName(original.name), {
          type: 'image/jpeg',
          lastModified: original.lastModified,
        });
      }
    }
    current = next;
    if (totalPhotoBytes(current) <= limit) break;
  }

  const totalBytes = totalPhotoBytes(current);
  return {
    files: current,
    totalBytes,
    fits: totalBytes <= limit,
    reduced: current.filter((file, index) => file !== files[index]).length,
  };
}

/* ---------------------------------------------------------------------------
 * 브라우저 코덱
 * ------------------------------------------------------------------------- */

interface DecodedPhoto {
  source: CanvasImageSource;
  width: number;
  height: number;
  close: () => void;
}

async function decodeWithImageElement(file: File): Promise<DecodedPhoto | null> {
  /* <img> 로 읽어 그리면 EXIF 방향이 반영된다(image-orientation 기본값 from-image). 그리는 동안 주소가 살아 있게 close 에서 푼다. */
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return { source: image, width: image.naturalWidth, height: image.naturalHeight, close: () => URL.revokeObjectURL(url) };
  } catch {
    URL.revokeObjectURL(url);
    return null;
  }
}

async function decodePhoto(file: File): Promise<DecodedPhoto | null> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
    } catch (error) {
      /* 읽을 수 없는 파일(HEIC 를 못 여는 브라우저 등)은 줄이지 못하는 파일이다.
         옵션 값을 모르는 옛 엔진은 TypeError 를 던진다 — 그때는 방향을 확실히 반영하는 <img> 경로로 읽는다. */
      if (!(error instanceof TypeError)) return null;
    }
  }
  if (typeof Image === 'function' && typeof URL?.createObjectURL === 'function') return decodeWithImageElement(file);
  return null;
}

export const browserPhotoCodec: PhotoCodec = {
  async reencode(file, { maxEdge, quality }) {
    if (typeof document === 'undefined') return null;
    const decoded = await decodePhoto(file);
    if (!decoded) return null;
    try {
      const longest = Math.max(decoded.width, decoded.height);
      if (!longest) return null;
      const scale = Math.min(1, maxEdge / longest);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(decoded.width * scale));
      canvas.height = Math.max(1, Math.round(decoded.height * scale));
      const context = canvas.getContext('2d');
      if (!context) return null;
      /* 투명한 PNG 를 JPEG 로 만들면 투명한 곳이 검게 나온다. 흰 바탕에 그린다. */
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(decoded.source, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
      /* 큰 캔버스 메모리를 바로 돌려준다(Safari 는 캔버스 총량에 상한이 있다). */
      canvas.width = canvas.height = 1;
      return blob;
    } finally {
      decoded.close();
    }
  },
};

/* ---------------------------------------------------------------------------
 * 폼 연결
 * ------------------------------------------------------------------------- */

function currentFiles(input: HTMLInputElement | null): File[] {
  return Array.from(input?.files ?? []);
}

/** 파일 입력칸의 선택을 줄인 사진으로 바꾼다. 바꿀 수 없는 브라우저면 원본을 그대로 둔다. */
function replaceInputFiles(input: HTMLInputElement, files: readonly File[]) {
  const current = currentFiles(input);
  if (files.length === current.length && files.every((file, index) => file === current[index])) return;
  try {
    const transfer = new DataTransfer();
    for (const file of files) transfer.items.add(file);
    input.files = transfer.files;
  } catch {
    /* DataTransfer 를 못 쓰면 원본이 그대로 남는다. 합계 검사는 입력칸에 실제로 있는 파일을 보므로 그대로 안전하다. */
  }
}

/**
 * 사진 칸 하나를 맡는다. 파일 입력칸에 inputProps, 사진을 싣는 form 에 formProps 를 펼쳐 쓴다.
 *
 * - 사진을 고르면 줄이고(preparing), 끝나면 합계·장수를 검사해 error 로 알린다.
 * - 제출할 때 같은 검사를 다시 한다. 문제가 있으면 제출을 막아 서버 액션을 부르지 않는다.
 *   React 의 form action 은 제출 뒤 입력칸을 되돌리지만, 제출을 막으면 그 일이 일어나지 않아 쓰던 글이 남는다.
 * - maxCount 는 이번 제출로 올릴 수 있는 사진 수다(수정 화면은 남아 있는 칸 수).
 */
export function usePhotoUploadField({
  maxCount,
  codec = browserPhotoCodec,
}: {
  maxCount: number;
  codec?: PhotoCodec;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const generation = useRef(0);
  const working = useRef(false);
  const [state, setState] = useState<{ preparing: boolean; error: string | null }>({ preparing: false, error: null });

  const onChange = useCallback(async (event: ChangeEvent<HTMLInputElement>) => {
    /* await 뒤에는 event.currentTarget 이 비므로 먼저 잡아 둔다. */
    const input = event.currentTarget;
    const picked = currentFiles(input);
    const mine = ++generation.current;
    if (picked.length === 0) {
      working.current = false;
      setState({ preparing: false, error: null });
      return;
    }
    working.current = true;
    setState({ preparing: true, error: null });
    let prepared: readonly File[] = picked;
    try {
      prepared = (await preparePhotos(picked, codec)).files;
    } catch {
      /* 줄이는 중 예기치 못한 오류: 원본을 그대로 두고 합계 검사에 맡긴다. */
    }
    if (mine !== generation.current) return; // 그 사이에 다시 골랐다
    replaceInputFiles(input, prepared);
    working.current = false;
    setState({ preparing: false, error: photoSelectionError(currentFiles(input), maxCount) });
  }, [codec, maxCount]);

  const onSubmit = useCallback((event: FormEvent<HTMLFormElement>) => {
    if (working.current) {
      event.preventDefault();
      return;
    }
    const error = photoSelectionError(currentFiles(inputRef.current), maxCount);
    if (error) event.preventDefault();
    setState((previous) => (previous.error === error ? previous : { ...previous, error }));
  }, [maxCount]);

  return {
    preparing: state.preparing,
    error: state.error,
    inputProps: { ref: inputRef, onChange },
    formProps: { onSubmit },
  };
}

export type PhotoUploadField = ReturnType<typeof usePhotoUploadField>;
