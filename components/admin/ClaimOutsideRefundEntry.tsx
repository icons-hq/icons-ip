'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState, useTransition, type FormEvent } from 'react';
import { completeClaimOutsideRefundAction, type ClaimOutsideRefundResult } from '@/app/admin/claim-outside-refund-actions';
import { AdminField } from '@/components/admin/console/AdminKit';
import { Button } from '@/components/admin/kit/ui/button';
import { Input } from '@/components/admin/kit/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/admin/kit/ui/native-select';
import { useAdminLeaveGuard } from '@/components/admin/useAdminLeaveGuard';
import { useClaimPreviewBusy } from '@/components/orders/claim-preview-busy';
import {
  CLAIM_OUTSIDE_REFUND_CHANNEL_LABELS, CLAIM_OUTSIDE_REFUND_CHANNELS, CLAIM_OUTSIDE_REFUND_EVIDENCE_EXAMPLE, CLAIM_OUTSIDE_REFUND_EVIDENCE_MAX,
  CLAIM_OUTSIDE_REFUND_SUBMIT_LABEL, CLAIM_OUTSIDE_REFUND_UNKNOWN_ERROR, claimOutsideRefundConfirm, claimOutsideRefundDiscardConfirm, claimOutsideRefundDraftProblem,
  claimOutsideRefundMode, isClaimOutsideRefundChannel, kstDateString,
} from '@/lib/admin/claim-outside-refund';
import { adminConfirm } from '@/lib/admin/confirm';
import { SAVE_CHECK_LABEL } from '@/lib/admin/goods-template-save';
import { krw } from '@/lib/format';

const BLANK = { channel: '', transferredOn: '', evidence: '' };

/**
 * 결제사 밖 환불로 취소 완료(ADR-0055, 2026-12-03). 입금된 가상계좌 주문의 고객 취소가 환불 계좌 때문에 결제확인필요로 멈췄는데 고객에게
 * 한국 은행 계좌가 없을 때(해외 거주 구매자) 쓴다. 순서는 보류 → 송금 → 기록이다. 보류 전(결제확인필요)에는 순서만 보이고, [취소 보류]를 건
 * 뒤에 기록 칸이 열린다 — 보류 중에는 고객이 계좌를 넣어도 토스 환불이 자동으로 다시 나가지 않아, 밖으로 보낸 뒤 두 번 환불되지 않는다.
 * 토스 결제는 취소하지 않는다. 대상 판정·결제사 조회·기록은 서버와 DB가 다시 한다.
 */
export function ClaimOutsideRefundEntry({ claimId, claimType, heldFrom, lastErrorCode, orderId, orderReference, refundAmount, requestedAt, stage }: {
  claimId: string;
  claimType: string;
  /** 보류 전 단계. 모르는 화면(주문 패널)은 넘기지 않는다 — DB가 다시 판정한다. */
  heldFrom?: string | null;
  lastErrorCode: string | null | undefined;
  orderId: string;
  /** 확인창이 되읽을 주문번호(선택). */
  orderReference?: string | null;
  /** 돌려줄 금액(결제 금액 전액). 화면에 이미 있는 환불 금액을 넘긴다. */
  refundAmount: number | null;
  /** 취소 요청 시각. 송금한 날짜의 하한이다. */
  requestedAt?: string | null;
  stage: string;
}) {
  const mode = claimOutsideRefundMode({ claimType, stage, lastErrorCode, ...(heldFrom === undefined ? {} : { heldFrom }) });
  if (!mode) return null;
  const earliest = requestedAt && !Number.isNaN(Date.parse(requestedAt)) ? kstDateString(new Date(requestedAt)) : null;
  return <section aria-label="결제사 밖 환불" className="flex min-w-0 flex-col gap-3 rounded-lg border p-3" data-claim-outside-refund={mode}>
    <div className="min-w-0">
      <h4 className="font-medium">국내 계좌로 환불할 수 없을 때</h4>
      <p className="text-muted-foreground">알리페이·위챗페이 등으로 먼저 돌려준 뒤 기록합니다. 토스 결제는 그대로 둡니다.</p>
    </div>
    <ol className="flex list-decimal flex-col gap-0.5 pl-5">
      <li className={mode === 'form' ? 'text-muted-foreground line-through' : 'font-medium'}>[취소 보류 설정]으로 이 요청을 보류합니다. 보류 중에는 고객이 계좌를 입력해도 토스 환불이 나가지 않습니다.</li>
      <li className={mode === 'form' ? 'font-medium' : undefined}>고객에게 돈을 보냅니다.</li>
      <li className={mode === 'form' ? 'font-medium' : undefined}>보낸 내용을 아래에 기록합니다.</li>
    </ol>
    {mode === 'form' ? <EntryForm claimId={claimId} earliest={earliest} orderId={orderId} orderReference={orderReference ?? null} refundAmount={refundAmount} /> : null}
  </section>;
}

function EntryForm({ claimId, earliest, orderId, orderReference, refundAmount }: {
  claimId: string; earliest: string | null; orderId: string; orderReference: string | null; refundAmount: number | null;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(BLANK);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  /* 기록됐는지 모르는 상태. 입력을 잠그고 같은 내용으로만 다시 확인하게 한다(끝난 요청이면 서버가 그렇게 알려 준다). */
  const [uncertain, setUncertain] = useState(false);
  const [pending, startTransition] = useTransition();
  const asking = useRef(false);
  useClaimPreviewBusy(pending);
  useAdminLeaveGuard({ dirty: Object.values(draft).some(Boolean), blocked: pending, message: '적던 결제사 밖 환불 기록은 저장되지 않고 사라집니다. 화면을 나갈까요?' });
  const idPrefix = `claim-outside-refund-${claimId}`;
  const today = kstDateString(new Date());

  function send() {
    startTransition(async () => {
      let outcome: ClaimOutsideRefundResult;
      try { outcome = await completeClaimOutsideRefundAction({ claimId, orderId, ...draft }); }
      catch { outcome = { ok: false, error: CLAIM_OUTSIDE_REFUND_UNKNOWN_ERROR, uncertain: true }; }
      if (outcome.ok) {
        setDraft(BLANK);
        setUncertain(false);
        setResult({ ok: true, text: outcome.message });
        router.refresh();
      } else {
        setUncertain(Boolean(outcome.uncertain));
        setResult({ ok: false, text: outcome.error });
      }
    });
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || asking.current) return;
    /* 기록됐는지 다시 확인할 때는 이미 확인한 같은 내용이라 다시 묻지 않는다. */
    if (uncertain) { send(); return; }
    const problem = claimOutsideRefundDraftProblem(draft, today, earliest);
    if (problem || !isClaimOutsideRefundChannel(draft.channel)) { setResult({ ok: false, text: problem ?? '환불한 수단을 골라주세요.' }); return; }
    asking.current = true;
    let confirmed = false;
    try { confirmed = await adminConfirm(claimOutsideRefundConfirm({ channel: draft.channel, transferredOn: draft.transferredOn, refundAmount, orderReference })); }
    catch { confirmed = false; }
    finally { asking.current = false; }
    if (!confirmed) return;
    send();
  }

  /* 적던 기록을 버리는 닫기는 사라지는 칸을 말하고 확인받는다(화면 규칙 7). 빈 양식은 묻지 않고 닫는다. */
  async function close() {
    if (pending || asking.current) return;
    const request = claimOutsideRefundDiscardConfirm(draft);
    if (request) {
      asking.current = true;
      let confirmed = false;
      try { confirmed = await adminConfirm(request); }
      catch { confirmed = false; }
      finally { asking.current = false; }
      if (!confirmed) return;
    }
    setOpen(false);
    setDraft(BLANK);
    setResult(null);
  }

  function change(key: keyof typeof BLANK, value: string) {
    setDraft((previous) => ({ ...previous, [key]: value }));
    setResult(null);
  }

  if (!open) {
    return <div className="flex flex-col gap-2">
      <Button className="w-fit" onClick={() => setOpen(true)} size="sm" variant="outline">결제사 밖 환불 기록하기</Button>
      {result ? <p role={result.ok ? 'status' : 'alert'}>{result.text}</p> : null}
    </div>;
  }
  return <form className="flex min-w-0 flex-col gap-3" onSubmit={(event) => { void submit(event); }}>
    <fieldset className="m-0 grid min-w-0 gap-3 border-0 p-0 sm:grid-cols-2" disabled={pending || uncertain}>
      <AdminField inputId={`${idPrefix}-channel`} label="환불 수단">
        <NativeSelect id={`${idPrefix}-channel`} onChange={(event) => change('channel', event.target.value)} required value={draft.channel}>
          <NativeSelectOption value="">수단 선택</NativeSelectOption>
          {CLAIM_OUTSIDE_REFUND_CHANNELS.map((channel) => <NativeSelectOption key={channel} value={channel}>{CLAIM_OUTSIDE_REFUND_CHANNEL_LABELS[channel]}</NativeSelectOption>)}
        </NativeSelect>
      </AdminField>
      <AdminField inputId={`${idPrefix}-date`} label="송금한 날짜">
        <Input id={`${idPrefix}-date`} max={today} {...(earliest ? { min: earliest } : {})} onChange={(event) => change('transferredOn', event.target.value)}
          required type="date" value={draft.transferredOn} />
      </AdminField>
      <div className="sm:col-span-2">
        <AdminField hint="보낸 금액(외화)과 거래번호처럼 나중에 송금을 찾을 수 있는 내용을 적습니다. 환불 기록과 감사 기록에 남습니다."
          inputId={`${idPrefix}-evidence`} label="송금 내역">
          <Input aria-describedby={`${idPrefix}-evidence-hint`} autoComplete="off" id={`${idPrefix}-evidence`} maxLength={CLAIM_OUTSIDE_REFUND_EVIDENCE_MAX}
            onChange={(event) => change('evidence', event.target.value)} placeholder={CLAIM_OUTSIDE_REFUND_EVIDENCE_EXAMPLE} required value={draft.evidence} />
        </AdminField>
      </div>
    </fieldset>
    {refundAmount !== null ? <p>돌려준 금액 <span className="font-medium tabular-nums">{krw(refundAmount)}</span> · 결제 금액 전액</p> : null}
    <div className="flex flex-wrap gap-2">
      <Button disabled={pending} size="sm" type="submit" variant="destructive">{pending ? '기록 중…' : uncertain ? SAVE_CHECK_LABEL : CLAIM_OUTSIDE_REFUND_SUBMIT_LABEL}</Button>
      {uncertain ? <Button disabled={pending} onClick={() => { setUncertain(false); setResult(null); }} size="sm" variant="outline">그만두고 다시 하기</Button>
        : <Button disabled={pending} onClick={() => { void close(); }} size="sm" variant="ghost">닫기</Button>}
    </div>
    {result ? <p role={result.ok ? 'status' : 'alert'}>{result.text}</p> : null}
  </form>;
}
