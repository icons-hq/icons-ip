'use client';
import type { BoundaryRefreshSpread } from '@/lib/boundary-refresh';
import { useBoundaryRefresh } from './useBoundaryRefresh';

/** 다음 전환 시각이 지나면 서버 속성(또는 onRefresh의 목록)을 새로 읽는다. 지연·다시 확인·중복 방지는 useBoundaryRefresh가 맡는다. */
export function ProductDetailRefresh({ nextChangeAt, onRefresh, spread, recheck }: {
  /** 다음 전환 시각(ISO 문자열 또는 epoch ms). */
  nextChangeAt: string | number | null;
  onRefresh?: () => void;
  spread?: BoundaryRefreshSpread;
  recheck?: boolean;
}) {
  useBoundaryRefresh(nextChangeAt, { onRefresh, spread, recheck });
  return null;
}
