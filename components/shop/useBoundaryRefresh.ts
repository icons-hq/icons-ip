'use client';
import { useEffect, useRef, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { joinBoundaryRefresh, type BoundaryRefreshHandle, type BoundaryRefreshSpread } from '@/lib/boundary-refresh';

export interface BoundaryRefreshOptions {
  /** 흩뿌리는 폭. 구매를 기다리는 상세 본문만 'purchase'(좁게), 나머지는 'browse'. */
  spread?: BoundaryRefreshSpread;
  /** 같은 경계가 그대로 돌아오면 다시 확인할지. 서버 속성이 아닌 값(클라이언트가 따로 읽은 결과)의 경계는 새로고침으로 바뀌지 않으니 끈다. */
  recheck?: boolean;
  /** 서버 속성 대신 클라이언트가 읽은 목록을 다시 읽는다. 끝남을 알 수 없어 한 번만 실행한다. */
  onRefresh?: () => void;
}

/**
 * 경계 시각(다음 전환 시각)이 지나면 화면을 새로 읽는다 — 방문자마다 무작위로 늦추고, 같은 경계가 그대로 돌아오면 잠깐씩 다시 확인한다.
 * 서버 속성을 읽는 부품은 한 화면에 여럿이어도 같은 경계에 `router.refresh()`를 한 번만 부른다(lib/boundary-refresh).
 * 새로고침이 진행되는 동안 이 훅을 쓴 부품이 다시 그려지므로, 아무것도 그리지 않는 잎 부품(ProductDetailRefresh·ScheduledHomeRefresh)에서만 쓴다.
 */
export function useBoundaryRefresh(at: string | number | null | undefined, { spread = 'browse', recheck = true, onRefresh }: BoundaryRefreshOptions = {}) {
  const router = useRouter();
  /* router.refresh()를 전환으로 감싸면 새 응답이 화면에 반영될 때까지 pending 이다 — 그 끝을 일정에 알린다. */
  const [pending, startTransition] = useTransition();
  const handle = useRef<BoundaryRefreshHandle | null>(null);
  const boundary = typeof at === 'number' ? at : at ? Date.parse(at) : NaN;
  useEffect(() => {
    if (!Number.isFinite(boundary)) return;
    const joined = joinBoundaryRefresh(onRefresh
      ? { boundary, spread, run: onRefresh }
      : { boundary, spread, recheck, channel: 'router', run: () => startTransition(() => router.refresh()) });
    handle.current = joined;
    return () => { handle.current = null; joined.leave(); };
  }, [boundary, onRefresh, recheck, router, spread, startTransition]);
  useEffect(() => { if (!pending) handle.current?.settled(); }, [pending]);
}
