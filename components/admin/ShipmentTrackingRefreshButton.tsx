'use client';

import { RefreshCw } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { refreshShipmentTrackingAction, type ShipmentTrackingRefreshResult } from '@/app/admin/shipment-tracking-refresh-actions';
import { Button } from '@/components/admin/kit/ui/button';

/** 운영자 주문 상세의 배송 진행 아래 [택배사 기록 다시 확인]. 배송 중 택배 배송 건에만 둔다. */
export function ShipmentTrackingRefreshButton({ shipmentId }: { shipmentId: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [result, setResult] = useState<ShipmentTrackingRefreshResult | null>(null);
  return <div className="mt-2 flex flex-wrap items-center gap-2">
    <Button size="sm" variant="outline" disabled={pending} aria-busy={pending} onClick={() => start(async () => {
      setResult(null);
      const next = await refreshShipmentTrackingAction(shipmentId).catch((): ShipmentTrackingRefreshResult => ({ ok: false, error: '택배사 기록을 받지 못했습니다. 잠시 뒤 다시 눌러주세요.' }));
      setResult(next);
      if (next.ok) router.refresh();
    })}>
      <RefreshCw aria-hidden="true" />{pending ? '확인하는 중…' : '택배사 기록 다시 확인'}
    </Button>
    <p className="m-0 text-xs text-muted-foreground" role="status" aria-live="polite">{result ? result.ok ? result.message : result.error : null}</p>
  </div>;
}
