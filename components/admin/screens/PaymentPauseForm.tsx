'use client';

import { useId, useState } from 'react';
import { setPaymentPauseAction } from '@/app/admin/payment-pause-actions';
import { AdminNotice, AdminSectionCard, AdminStatusBadge } from '@/components/admin/console/AdminKit';
import { Button } from '@/components/admin/kit/ui/button';
import { Input } from '@/components/admin/kit/ui/input';
import { Label } from '@/components/admin/kit/ui/label';
import { adminConfirm } from '@/lib/admin/confirm';
import { statusTone } from '@/lib/admin/status-tone';
import { formatOrderDateTime } from '@/lib/orders';
import { PAYMENT_PAUSE_REASON_MAX, type AdminPaymentPause } from '@/lib/payments/payment-pause';

export const PAYMENT_PAUSE_CONFIRM_ON = '지금부터 모든 고객의 새 주문과 결제가 멈춥니다. 결제창을 열어 둔 고객도 결제가 되지 않습니다. 이미 들어온 가상계좌 입금, 취소·환불·반품은 그대로 처리됩니다. 다시 받으려면 이 화면에서 [결제 다시 받기]를 눌러야 합니다.';
export const PAYMENT_PAUSE_CONFIRM_OFF = '지금부터 고객이 다시 주문하고 결제할 수 있습니다. 멈춘 이유(잘못 넣은 가격·재고 등)를 고쳤는지 확인한 뒤 눌러주세요.';

/**
 * 결제 일시정지 — 가격을 잘못 넣은 채 판매가 열린 것 같은 사고 때 쓰는 비상 스위치. 켜기·끄기 모두 확인창을 거치고,
 * 확인을 받은 뒤에 저장을 시작한다(확인을 기다리는 동안 화면을 잠그지 않는다).
 */
export function PaymentPauseForm({ initial }: { initial: AdminPaymentPause }) {
  const id = useId();
  const [state, setState] = useState(initial);
  const [reason, setReason] = useState('');
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);

  async function change(paused: boolean) {
    if (pending) return;
    const ok = await adminConfirm({
      title: paused ? '결제 일시정지 켜기' : '결제 다시 받기',
      message: paused ? PAYMENT_PAUSE_CONFIRM_ON : PAYMENT_PAUSE_CONFIRM_OFF,
      confirmLabel: paused ? '결제 멈추기' : '결제 다시 받기',
      destructive: paused,
    });
    if (!ok) return;
    setPending(true); setMessage('');
    let result: Awaited<ReturnType<typeof setPaymentPauseAction>>;
    try { result = await setPaymentPauseAction(paused, paused ? reason : null); }
    catch { result = { error: '처리 결과를 확인하지 못했습니다. 새로고침해 지금 상태를 확인한 뒤, 바뀌지 않았으면 다시 눌러주세요.' }; }
    setPending(false);
    if ('error' in result) { setMessage(result.error); setFailed(true); return; }
    setState(result.state); setReason(''); setFailed(false);
    setMessage(paused ? '결제를 멈췄습니다. 누가 언제 멈췄는지 감사 기록에 남았습니다.' : '결제를 다시 받습니다. 감사 기록에 남았습니다.');
  }

  const reasonId = `${id}-reason`;
  return <AdminSectionCard title="결제 일시정지 (비상용)"
    summary="가격이나 재고를 잘못 넣은 채 판매가 열렸을 때처럼, 지금 바로 결제를 멈춰야 할 때만 씁니다. 켜는 즉시 모든 고객의 새 주문과 결제가 멈추고, 주문서에는 '지금은 결제를 잠시 멈췄어요'라고 보입니다. 이미 들어온 가상계좌 입금과 취소·환불·반품은 그대로 처리됩니다.">
    <div className="flex flex-wrap items-center gap-2">
      <AdminStatusBadge tone={statusTone('setting', state.paused ? 'inactive' : 'active')}>{state.paused ? '결제 멈춤' : '결제 받는 중'}</AdminStatusBadge>
      {state.changedAt ? <span className="text-xs text-muted-foreground">마지막 변경 {formatOrderDateTime(state.changedAt)}{state.changedBy ? ` · ${state.changedBy}` : ''}</span>
        : <span className="text-xs text-muted-foreground">아직 한 번도 멈춘 적이 없습니다.</span>}
    </div>
    {state.paused ? <AdminNotice role="alert" tone="danger" title="지금 결제를 받지 않고 있습니다">
      고객은 주문과 결제를 할 수 없습니다. 문제를 고쳤으면 [결제 다시 받기]를 눌러주세요.{state.reason ? ` 멈춘 이유: ${state.reason}` : ''}
    </AdminNotice> : null}
    <div className="flex min-w-0 flex-col items-start gap-3">
      {state.paused ? null : <div className="flex w-full max-w-xl min-w-0 flex-col gap-1.5">
        <Label htmlFor={reasonId}>멈추는 이유 (선택)</Label>
        <Input id={reasonId} value={reason} maxLength={PAYMENT_PAUSE_REASON_MAX} disabled={pending}
          placeholder="예: ○○ 상품 판매가를 잘못 넣음" onChange={(event) => setReason(event.target.value)} />
        <p className="text-xs text-muted-foreground">비워 둬도 바로 멈출 수 있습니다. 적으면 이 화면과 감사 기록에 함께 남습니다.</p>
      </div>}
      {state.paused
        ? <Button disabled={pending} onClick={() => void change(false)}>결제 다시 받기</Button>
        : <Button disabled={pending} variant="destructive" onClick={() => void change(true)}>결제 일시정지 켜기</Button>}
      <p aria-live="polite" role={failed ? 'alert' : 'status'} className={failed ? 'text-sm text-destructive' : 'text-sm text-muted-foreground'}>{pending ? '저장 중…' : message}</p>
    </div>
  </AdminSectionCard>;
}
