import { describe, expect, it } from 'vitest';
import { formatOrderDateTime } from '@/lib/orders';
import {
  UNPAID_EXTEND_BUTTON_LABEL,
  UNPAID_EXTENDED_MESSAGE,
  bankDepositConfirmRequest,
  bankDepositIgnoreRequest,
  bankDepositProcessedNotice,
  unpaidCancelRequest,
  unpaidConfirmDepositRequest,
  unpaidDeadlineText,
  unpaidExtendDeadlineRequest,
  unpaidOrderLabel,
  unpaidProcessedNotice,
} from './unpaid-copy';
import type { AdminBankDepositRow, AdminUnpaidOrderRow } from './unpaid';

/* 입금 확인·기한 연장·즉시 취소는 누르는 순간 결제 상태·재고가 바뀐다. 확인창이 어느 주문인지(번호·구매자·금액)와 결과를 말하는지 본다.
   값은 화면에 이미 내려온 줄에서만 가져온다 — 줄에 없는 값을 새로 만들어 말하지 않는다. */
const ORDER: AdminUnpaidOrderRow = {
  id: '9a3f21c0-1111-4000-8000-000000000abc',
  orderNumber: '20261126140710000001',
  buyerName: '홍길동',
  buyerId: '00000000-0000-4000-8000-000000000d01',
  recipientName: '김수령',
  total: 23000,
  createdAt: '2026-11-26T05:07:00.000Z',
  expiresAt: '2026-11-27T05:07:00.000Z',
  extendedAt: null,
  depositCode: '612345',
  itemSummary: '무통장 굿즈 × 1',
  attemptState: 'prepared',
};
const lines = (message: string) => message.split('\n');

describe('unpaidOrderLabel · unpaidDeadlineText', () => {
  it('주문번호가 있으면 주문번호로, 번호가 없는 옛 주문만 입금확인코드로 가리킨다', () => {
    expect(unpaidOrderLabel(ORDER)).toBe('주문 20261126140710000001');
    expect(unpaidOrderLabel({ ...ORDER, orderNumber: undefined })).toBe('입금확인코드 612345 주문');
  });

  it('입금 기한은 KST 표기이고, 모르면 그렇게 말한다', () => {
    expect(unpaidDeadlineText('2026-11-27T05:07:00.000Z')).toBe(formatOrderDateTime('2026-11-27T05:07:00.000Z'));
    expect(unpaidDeadlineText('2026-11-27T05:07:00.000Z')).toContain('14:07');
    expect(unpaidDeadlineText(null)).toBe('기한 정보 없음');
    expect(unpaidDeadlineText('not-a-date')).toBe('기한 정보 없음');
  });
});

describe('입금 확인 확인창', () => {
  const request = unpaidConfirmDepositRequest(ORDER);

  it('주문번호·구매자·금액과 통장에서 맞춰 볼 입금자명을 말한다', () => {
    expect(lines(request.message)[0]).toBe('주문 20261126140710000001 · 홍길동 · 23,000원');
    expect(request.message).toContain('안내된 입금자명 김수령612345');
  });

  it('결제완료가 되고 고객 메일이 나가며 이 화면에서는 되돌릴 수 없다고 말한다', () => {
    expect(request.message).toContain('입금을 확인하면 주문이 결제완료(신규주문)가 되고 고객에게 주문 확인 메일을 보냅니다.');
    expect(request.message).toContain('이 화면에서는 되돌릴 수 없습니다. 잘못 확인했다면 주문을 취소하고 환불해야 합니다.');
  });

  it('버튼은 하는 일을 말하고 취소는 돌아가기다', () => {
    expect(request).toMatchObject({ title: '입금을 확인할까요?', confirmLabel: '결제완료로 확정', cancelLabel: '돌아가기' });
  });
});

describe('기한 연장 확인창', () => {
  /* 지금 기한은 11/27 14:07 KST(주문 24시간 뒤). 11/26 20:00 UTC = 11/27 05:00 KST에 누르면 새 기한은 11/28 05:00 KST다. */
  const now = Date.parse('2026-11-26T20:00:00.000Z');
  const request = unpaidExtendDeadlineRequest(ORDER, now);

  it('지금 기한에서 새 기한으로 옮겨 가는 것을 보인다(새 기한은 누른 시각부터 24시간 뒤다)', () => {
    expect(lines(request.message)[0]).toBe('주문 20261126140710000001 · 홍길동');
    expect(request.message).toContain(`입금 기한(KST) ${formatOrderDateTime('2026-11-27T05:07:00.000Z')} → ${formatOrderDateTime('2026-11-27T20:00:00.000Z')}`);
    expect(unpaidExtendDeadlineRequest(ORDER, Date.parse('2026-11-26T08:30:00.000Z')).message)
      .toContain(`→ ${formatOrderDateTime('2026-11-27T08:30:00.000Z')}`);
  });

  it('남은 기한에 더하는 것이 아니라 누른 시각부터 24시간 뒤로 다시 정한다고 말한다', () => {
    expect(request.message).toContain('남은 기한에 24시간을 더하는 것이 아니라, 누른 시각부터 24시간 뒤로 다시 정합니다.');
    expect(request.message).toContain('주문당 한 번만 할 수 있습니다.');
    expect(request.message).toContain('재고를 계속 잡아 두고');
  });

  /* 방금 들어온 주문은 기한이 이미 24시간쯤 남아 있다 — 누르면 한 번뿐인 연장을 쓰고도 기한은 그대로다(QA-O 사소 11). */
  it('지금 누르면 기한이 1시간도 늘지 않을 때는 그 사실을 한 줄로 말한다', () => {
    const justOrdered = unpaidExtendDeadlineRequest(ORDER, Date.parse('2026-11-26T05:07:20.000Z')).message;
    expect(lines(justOrdered)[2]).toBe('지금 바꾸면 입금 기한이 늘어나지 않습니다. 주문당 한 번뿐이니 기한이 가까워졌을 때 눌러주세요.');
    expect(lines(unpaidExtendDeadlineRequest(ORDER, Date.parse('2026-11-26T05:37:00.000Z')).message)[2])
      .toBe('지금 바꾸면 입금 기한이 30분만 늘어납니다. 주문당 한 번뿐이니 기한이 가까워졌을 때 눌러주세요.');
    expect(lines(unpaidExtendDeadlineRequest(ORDER, Date.parse('2026-11-26T04:00:00.000Z')).message)[2])
      .toBe('지금 바꾸면 입금 기한이 오히려 앞당겨집니다. 주문당 한 번뿐이니 기한이 가까워졌을 때 눌러주세요.');
  });

  it('기한이 1시간 넘게 늘어나거나 지금 기한을 모르면 그 줄을 붙이지 않는다', () => {
    expect(request.message).not.toContain('지금 바꾸면');
    expect(lines(request.message)).toHaveLength(3);
    expect(unpaidExtendDeadlineRequest(ORDER, Date.parse('2026-11-26T06:07:00.000Z')).message).not.toContain('지금 바꾸면');
    expect(unpaidExtendDeadlineRequest({ ...ORDER, expiresAt: null }, now).message).not.toContain('지금 바꾸면');
  });

  it('기한을 모르는 줄도 새 기한을 말한다', () => {
    expect(unpaidExtendDeadlineRequest({ ...ORDER, expiresAt: null }, now).message).toContain('입금 기한(KST) 기한 정보 없음 → ');
  });

  /* DB는 기한을 now() + 24시간으로 놓는다. 주문 직후에 누르면 몇 시간만 늘어나므로 '24시간 연장'이라 약속하지 않고 하는 일 그대로 부른다. */
  it('제목·버튼·결과 문구는 "지금부터 24시간 뒤로"라고 하는 일 그대로 말한다(24시간 연장이라 약속하지 않는다)', () => {
    expect(request).toMatchObject({ title: '입금 기한을 지금부터 24시간 뒤로 바꿀까요?', confirmLabel: '기한을 지금부터 24시간 뒤로', cancelLabel: '돌아가기' });
    expect(UNPAID_EXTEND_BUTTON_LABEL).toBe('기한을 지금부터 24시간 뒤로');
    expect(UNPAID_EXTENDED_MESSAGE).toBe('입금 기한을 지금부터 24시간 뒤로 바꿨습니다.');
    for (const text of [request.title, request.confirmLabel, request.message, UNPAID_EXTEND_BUTTON_LABEL, UNPAID_EXTENDED_MESSAGE]) expect(text).not.toContain('24시간 연장');
  });
});

describe('즉시 취소 확인창', () => {
  const request = unpaidCancelRequest(ORDER);

  it('주문번호·구매자·금액과 재고·환불·되살릴 수 없음을 말한다', () => {
    expect(lines(request.message)[0]).toBe('주문 20261126140710000001 · 홍길동 · 23,000원');
    expect(request.message).toContain('취소하면 잡아 둔 재고가 돌아가고, 쓴 쿠폰·적립금이 있으면 고객에게 돌아갑니다.');
    expect(request.message).toContain('입금 전 주문이라 환불은 없습니다.');
    expect(request.message).toContain('취소한 주문은 되살릴 수 없습니다.');
  });

  it('위험 행동이라 확인 버튼이 위험색이고, 취소는 돌아가기다', () => {
    expect(request).toMatchObject({ title: '이 주문을 취소할까요?', confirmLabel: '주문 취소', cancelLabel: '돌아가기', destructive: true });
  });
});

describe('입금 내역 확인창', () => {
  const deposit: AdminBankDepositRow = {
    id: 'd1', source: 'fake', externalId: 'dep-001', depositedAt: '2026-11-26T05:00:00.000Z', depositorName: '김수령612345',
    amount: 23000, rawReference: null, suggestedOrderId: ORDER.id, suggestedOrderCode: '612345', suggestedConfidence: 'code_amount',
  };

  it('확정: 입금액·입금자명과 연결할 주문의 입금확인코드를 말하고 되돌릴 수 없다고 말한다', () => {
    const request = bankDepositConfirmRequest(deposit);
    expect(lines(request.message)[0]).toBe('입금 23,000원 · 입금자명 김수령612345');
    expect(request.message).toContain('연결할 주문 · 입금확인코드 612345 (주문코드·금액 일치)');
    expect(request.message).toContain('확정하면 주문이 결제완료(신규주문)가 되고 고객에게 주문 확인 메일을 보냅니다. 이 화면에서는 되돌릴 수 없습니다.');
    expect(request.message).not.toContain('금액이 다릅니다');
    expect(request).toMatchObject({ title: '입금을 이 주문으로 확정할까요?', confirmLabel: '결제완료로 확정', cancelLabel: '돌아가기' });
  });

  /* 금액이 달라도 확정하면 주문은 주문 금액 그대로 결제완료가 된다 — 눈에 안 보이는 그 결과와 두 금액을 확인창이 말한다. */
  it('금액이 다른 입금은 두 금액(입금 / 주문)과 주문 전체가 결제완료가 된다는 것을 말한다', () => {
    const request = bankDepositConfirmRequest({ ...deposit, amount: 1000, suggestedConfidence: 'code', suggestedOrderTotal: 43000 });
    expect(request.message).toContain('(주문코드 일치 · 금액 다름)');
    expect(lines(request.message)[2]).toBe('입금액이 주문 금액과 다릅니다(입금 1,000원 / 주문 43,000원). 차액과 상관없이 주문 전체가 결제완료가 되니 부분 입금인지 먼저 확인해주세요.');
    expect(lines(request.message)).toHaveLength(4);
  });

  it('주문 금액을 읽지 못한 줄은 확신도로 금액이 다른지 가리고 금액 없이 같은 말을 한다', () => {
    const request = bankDepositConfirmRequest({ ...deposit, suggestedConfidence: 'code' });
    expect(request.message).toContain('입금액이 주문 금액과 다릅니다. 차액과 상관없이 주문 전체가 결제완료가 되니 부분 입금인지 먼저 확인해주세요.');
    /* 읽은 주문 금액이 입금액과 같으면 확신도가 무엇이든 다르다고 말하지 않는다(DB가 이유를 요구하는 조건과 같다). */
    expect(bankDepositConfirmRequest({ ...deposit, suggestedConfidence: 'code', suggestedOrderTotal: 23000 }).message).not.toContain('다릅니다');
    expect(bankDepositConfirmRequest({ ...deposit, suggestedConfidence: 'amount_name', suggestedOrderTotal: 20000 }).message)
      .toContain('(입금 23,000원 / 주문 20,000원)');
  });

  it('내리기: 목록에서만 사라지고 입금 기록과 보류 사유는 남는다고 말한다', () => {
    const request = bankDepositIgnoreRequest(deposit);
    expect(lines(request.message)[0]).toBe('입금 23,000원 · 입금자명 김수령612345');
    expect(request.message).toContain('내리면 이 목록에서 사라집니다. 입금 기록과 보류 사유는 남아 돈을 돌려줄 때 근거가 됩니다.');
    expect(request).toMatchObject({ title: '입금을 목록에서 내릴까요?', confirmLabel: '목록에서 내리기', cancelLabel: '돌아가기' });
  });
});

/* 입금 내역을 연결해 확정한 뒤 남기는 결과 한 줄. 직접 입금 확인의 결과 줄(unpaidProcessedNotice)과 같은 모양·같은 낱말이다. */
describe('입금 내역 확정 결과 한 줄', () => {
  const deposit = { amount: 23000, depositorName: '김수령612345', suggestedOrderCode: '612345', suggestedOrderNumber: '20261126140710000001' };
  const message = '입금 내역을 주문에 연결하고 결제완료로 확정했습니다.';

  it('어느 주문에 어느 입금(금액·입금자명)을 연결했는지와 목록에서 빠진 이유를 말한다', () => {
    expect(bankDepositProcessedNotice(deposit, message))
      .toBe('주문 20261126140710000001 · 입금 23,000원 · 입금자명 김수령612345 · 입금 내역을 주문에 연결하고 결제완료로 확정했습니다. 처리가 끝나 이 목록에서 빠졌습니다.');
    /* 직접 입금 확인의 결과 줄과 머리(주문)·꼬리(목록에서 빠진 이유)가 같다. */
    const direct = unpaidProcessedNotice({ orderNumber: deposit.suggestedOrderNumber, depositCode: '612345' }, '입금을 확인해 주문을 결제완료로 확정했습니다.');
    for (const line of [bankDepositProcessedNotice(deposit, message), direct]) {
      expect(line.startsWith('주문 20261126140710000001 · ')).toBe(true);
      expect(line.endsWith(' 처리가 끝나 이 목록에서 빠졌습니다.')).toBe(true);
    }
  });

  it('주문번호를 읽지 못한 줄은 입금확인코드로 주문을 가리킨다(내부 번호를 내보이지 않는다)', () => {
    for (const suggestedOrderNumber of [null, undefined]) {
      expect(bankDepositProcessedNotice({ ...deposit, suggestedOrderNumber }, message))
        .toBe('입금확인코드 612345 주문 · 입금 23,000원 · 입금자명 김수령612345 · 입금 내역을 주문에 연결하고 결제완료로 확정했습니다. 처리가 끝나 이 목록에서 빠졌습니다.');
    }
  });
});

describe('확인창 문구의 말', () => {
  it('개발 용어·내부 값·번역투가 없다', () => {
    const deposit: AdminBankDepositRow = {
      id: 'd1', source: 'fake', externalId: 'dep-001', depositedAt: '2026-11-26T05:00:00.000Z', depositorName: '김수령612345',
      amount: 23000, rawReference: null, suggestedOrderId: ORDER.id, suggestedOrderCode: '612345', suggestedConfidence: 'code',
    };
    const all = [
      unpaidConfirmDepositRequest(ORDER), unpaidExtendDeadlineRequest(ORDER, 0), unpaidCancelRequest(ORDER),
      bankDepositConfirmRequest(deposit), bankDepositIgnoreRequest(deposit),
    ].flatMap((request) => [request.title ?? '', request.message, request.confirmLabel ?? '', request.cancelLabel ?? '']).join('\n');
    expect(all).not.toMatch(/\b(RPC|DB|UUID|ID)\b|9a3f21c0|needs_review|prepared|요청|경합|식별자|해당 |에 대한|을 통해|에 의해/);
    expect(all).not.toContain(ORDER.id);
  });
});
