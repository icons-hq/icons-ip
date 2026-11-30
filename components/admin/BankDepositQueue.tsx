'use client';

import { useActionState, useState } from 'react';
import {
  confirmBankDepositAction,
  ignoreBankDepositAction,
  type AdminUnpaidActionState,
} from '../../app/admin/unpaid-actions';
import {
  ADMIN_UNPAID_MEMO_MAX,
  ADMIN_UNPAID_MEMO_MIN,
  BANK_DEPOSIT_MISMATCH_REASON_LABEL,
  bankDepositAmountMismatch,
  type AdminBankDepositRow,
} from '../../lib/admin/unpaid';
import { bankDepositConfirmRequest, bankDepositIgnoreRequest, bankDepositProcessedNotice } from '../../lib/admin/unpaid-copy';
import { bankDepositConfidenceLabel } from '../../lib/payments/bank-deposit-feed';
import { AdminStatusBadge } from '@/components/admin/console/AdminKit';
import { adminOrderDetailHref } from '@/lib/admin/orders';
import { krw } from '@/lib/format';
import { isUuid } from '@/lib/uuid';
import { Button } from '@/components/admin/kit/ui/button';
import { Input } from '@/components/admin/kit/ui/input';
import { UnpaidProcessedNotice } from './UnpaidSelectedOrder';
import { ignoreUnconfirmedUnpaidSubmit, reportUnpaidProcessed, submitUnpaidAfterConfirm } from './unpaid-submit';

const initialState: AdminUnpaidActionState = {};

/* 입금 내역 카드(템플릿 룩, ADR-0028). */
const FORM_CLASS = 'flex flex-col items-start gap-2';
const LABEL_CLASS = 'flex w-full min-w-0 flex-col gap-1.5 [&>span]:text-sm [&>span]:font-medium';

/** 방금 이 화면에서 주문에 연결해 확정한 입금 한 건의 결과. 확정된 입금은 목록에서 빠지므로 입금 내역 칸이 들고 있다가 보인다. */
export interface BankDepositConfirmedNotice {
  depositId: string;
  /** 결과 한 줄(`bankDepositProcessedNotice`). */
  notice: string;
  /** 연결한 주문의 주문 상세. 주문 번호 꼴이 아닌 값이면 null. */
  detailHref: string | null;
}

function ActionResult({ state }: { state: AdminUnpaidActionState }) {
  return <>
    {state.error && <p className="text-sm text-destructive" role="alert">{state.error}</p>}
    {state.message && <p className="text-sm text-success" role="status">{state.message}</p>}
  </>;
}

/**
 * 미매칭 입금 큐 (#257).
 *
 * 제안은 채워 주되 확정 버튼은 사람이 누른다. 자동 확정으로 넘어가는 판단은
 * 운영이 안정된 뒤 따로 하기로 했다(ADR-0007) — 그 전에는 잘못된 자동 확정
 * 하나가 남의 주문을 결제완료로 만든다.
 *
 * 제안이 없는 입금(미아 입금)도 큐에 남는다. 반환 절차의 근거가 이 행이므로
 * 지우지 않고 사유와 함께 내린다.
 *
 * 확정은 주문을 결제완료로 바꾸고 고객 메일이 나가며, 내리기는 목록에서 다시 올릴 길이 없다. 둘 다 확인창을 거친다 —
 * 제출 방식은 `unpaid-submit.ts` 참고.
 *
 * 입금액이 주문 금액과 같으면 확정에 메모를 받지 않는다(2026-11-27). 이 입금 줄(입금자명·금액·입금 시각)이 증빙이고,
 * DB가 그 줄로 확인 메모를 만들어 남긴다. 금액이 다르면(부분 입금·남의 입금일 수 있다) 그 줄만으로는 근거가 되지 않으므로
 * '금액이 다른 이유 (필수)' 칸이 열리고, 적지 않으면 DB도 거절한다(`bankDepositAmountMismatch` — DB와 같은 기준).
 * 내리기의 보류 사유는 돈을 돌려줄 때의 근거라 그대로 필수다.
 *
 * 확정이 끝나면 그 입금은 목록에서 빠지며 이 카드와 카드가 가진 결과 문구가 함께 사라진다. 그래서 성공한 결과는 바깥
 * (`BankDepositQueue`)에도 알려(`onConfirmed`) 입금 내역 칸에 남긴다 — 직접 입금 확인이 `UnpaidSelectedOrder`에 결과를 남기는 것과 같은 길이다.
 * 거절·확정 실패는 알리지 않는다(입금이 목록에 남아 이 카드가 오류를 보인다).
 */
export function DepositCard({ deposit, onConfirmed }: {
  deposit: AdminBankDepositRow;
  /** 확정이 성공했을 때 결과를 받는 곳. 없으면 서버 액션을 그대로 쓴다. */
  onConfirmed?: (confirmed: BankDepositConfirmedNotice) => void;
}) {
  const reportConfirmed = onConfirmed
    ? (message: string) => onConfirmed({
      depositId: deposit.id,
      notice: bankDepositProcessedNotice(deposit, message),
      detailHref: isUuid(deposit.suggestedOrderId) ? adminOrderDetailHref(deposit.suggestedOrderId) : null,
    })
    : null;
  const [confirmState, confirmAction, confirmPending] = useActionState(
    reportConfirmed ? reportUnpaidProcessed(confirmBankDepositAction, reportConfirmed) : confirmBankDepositAction,
    initialState,
  );
  const [ignoreState, ignoreAction, ignorePending] = useActionState(
    ignoreBankDepositAction,
    initialState,
  );
  const suggested = deposit.suggestedOrderId;
  /* 금액이 다른 입금만 이유를 받는다. 금액이 같으면 칸이 없다. */
  const mismatch = Boolean(suggested) && bankDepositAmountMismatch(deposit);

  return (
    <li className="flex flex-col gap-3 rounded-lg border p-3">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <strong className="text-base font-semibold tabular-nums">{krw(deposit.amount)}</strong>
        <span>{deposit.depositorName}</span>
        <span className="text-xs text-muted-foreground tabular-nums">{deposit.source} · {deposit.externalId}</span>
      </div>
      {deposit.rawReference && <p className="text-muted-foreground">{deposit.rawReference}</p>}

      {suggested ? (
        <form
          action={ignoreUnconfirmedUnpaidSubmit}
          className={FORM_CLASS}
          onSubmit={(event) => { void submitUnpaidAfterConfirm(event, bankDepositConfirmRequest(deposit), confirmAction); }}
        >
          <input name="depositId" type="hidden" value={deposit.id} />
          <input name="orderId" type="hidden" value={suggested} />
          <p className={mismatch ? 'flex flex-wrap items-center gap-1.5 text-warning' : 'flex flex-wrap items-center gap-1.5 text-muted-foreground'}>
            제안: 주문 <strong className="font-medium text-foreground tabular-nums">{deposit.suggestedOrderCode}</strong>
            <AdminStatusBadge tone={mismatch ? 'warning' : 'info'}>{bankDepositConfidenceLabel(deposit.suggestedConfidence)}</AdminStatusBadge>
            {mismatch
              && <span>금액이 다릅니다{typeof deposit.suggestedOrderTotal === 'number' ? `(주문 금액 ${krw(deposit.suggestedOrderTotal)})` : ''}. 부분 입금인지 먼저 확인해주세요.</span>}
          </p>
          {mismatch ? (
            <label className={LABEL_CLASS}>
              <span>{BANK_DEPOSIT_MISMATCH_REASON_LABEL} (필수)</span>
              <Input
                name="memo"
                minLength={ADMIN_UNPAID_MEMO_MIN}
                maxLength={ADMIN_UNPAID_MEMO_MAX}
                placeholder="예: 나머지 금액은 따로 들어온 입금으로 확인함"
                required
              />
              <small className="text-xs text-muted-foreground">{ADMIN_UNPAID_MEMO_MIN}자 이상. 감사 기록에 남습니다.</small>
            </label>
          ) : null}
          <Button disabled={confirmPending} type="submit">
            {confirmPending ? '확정하는 중' : '이 주문으로 확정'}
          </Button>
          <ActionResult state={confirmState} />
        </form>
      ) : (
        <p className="text-muted-foreground">
          제안할 미입금 주문을 찾지 못했습니다. 위 목록에서 맞는 주문을 직접 찾아 입금 확인하거나,
          맞는 주문이 없는 입금(미아 입금)이면 보류 사유를 적고 [목록에서 내리기]를 눌러주세요.
        </p>
      )}

      <form
        action={ignoreUnconfirmedUnpaidSubmit}
        className={`${FORM_CLASS} border-t pt-3`}
        onSubmit={(event) => { void submitUnpaidAfterConfirm(event, bankDepositIgnoreRequest(deposit), ignoreAction); }}
      >
        <input name="depositId" type="hidden" value={deposit.id} />
        <label className={LABEL_CLASS}>
          <span>보류 사유 (필수)</span>
          <Input
            name="reason"
            minLength={ADMIN_UNPAID_MEMO_MIN}
            maxLength={ADMIN_UNPAID_MEMO_MAX}
            placeholder="예: 주문과 대조되지 않아 반환 안내 예정"
            required
          />
        </label>
        <Button disabled={ignorePending} type="submit" variant="outline">
          {ignorePending ? '내리는 중' : '목록에서 내리기'}
        </Button>
        <ActionResult state={ignoreState} />
      </form>
    </li>
  );
}

/**
 * 입금 내역 칸의 모양. `confirmed`는 방금 이 화면에서 확정한 입금들의 결과다 — 그 입금이 목록에서 빠진 뒤에만 보인다
 * (목록에 아직 있는 동안은 그 카드가 결과를 보인다). 상태는 `BankDepositQueue`가 든다.
 */
export function BankDepositQueueView({ deposits, confirmed, onConfirmed }: {
  deposits: AdminBankDepositRow[];
  confirmed: readonly BankDepositConfirmedNotice[];
  onConfirmed?: (confirmed: BankDepositConfirmedNotice) => void;
}) {
  const done = confirmed.filter((entry) => !deposits.some((deposit) => deposit.id === entry.depositId));
  return (
    <section className="flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-4 text-sm text-card-foreground sm:p-5" aria-label="주문과 연결하지 않은 입금 내역">
      <header className="flex flex-col gap-1">
        <h3 className="text-base font-medium text-foreground">입금 내역</h3>
        <p className="text-muted-foreground">
          계좌수집 서비스가 가져온 입금 중 주문과 연결하지 않은 건입니다. 주문을 제안하지만 확정은 직접 눌러야 합니다.
        </p>
      </header>
      {done.map((entry) => <UnpaidProcessedNotice detailHref={entry.detailHref} key={entry.depositId} notice={entry.notice} />)}
      {deposits.length === 0 ? (
        <p className="py-6 text-center text-muted-foreground">
          주문과 연결할 입금이 없습니다. 계좌수집 서비스를 연결하기 전에는 늘 비어 있으니,
          위 목록에서 직접 입금 확인합니다.
        </p>
      ) : (
        <ul className="grid gap-3 lg:grid-cols-2">
          {deposits.map((deposit) => (
            <DepositCard deposit={deposit} key={deposit.id} onConfirmed={onConfirmed} />
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * 미결제 확인 화면의 입금 내역 칸. 목록이 다시 그려져 확정한 입금의 카드가 사라져도 이 부품은 남는다 —
 * 방금 확정한 결과(어느 주문에 어느 입금을 연결했는지 + 주문 상세 링크)를 들고 있다가 칸 머리 아래에 보인다.
 * 여러 건을 이어서 확정하면 가장 최근 것이 위에 온다. 화면을 떠나면 사라진다.
 */
export function BankDepositQueue({ deposits }: { deposits: AdminBankDepositRow[] }) {
  const [confirmed, setConfirmed] = useState<BankDepositConfirmedNotice[]>([]);
  return (
    <BankDepositQueueView
      confirmed={confirmed}
      deposits={deposits}
      onConfirmed={(next) => setConfirmed((list) => [next, ...list.filter((entry) => entry.depositId !== next.depositId)])}
    />
  );
}
