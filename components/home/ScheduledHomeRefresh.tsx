'use client';

import { useBoundaryRefresh } from '@/components/shop/useBoundaryRefresh';

/** Refresh a scheduled public block even when it has no currently visible rows. */
export function ScheduledHomeRefresh({ at }: { at: string }) {
  useBoundaryRefresh(at);
  return null;
}
