import type { ReactElement, ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stubAdminConfirm } from '@/lib/admin/confirm.test-support';

/* 입금 내역을 주문에 연결해 확정하면 주문이 결제완료가 되고 고객 메일이 나간다. 내리기는 이 목록에서 다시 올릴 길이 없다(U-07).
 * 둘 다 확인창을 통과해야만 서버 액션으로 간다. DOM 없이 입금 카드를 함수로 불러 양식의 onSubmit을 직접 실행한다. */
const dispatchers = vi.hoisted(() => new Map<unknown, (formData: unknown) => void>());
/* useActionState가 받은 액션을 순서대로 기억한다(카드마다 확정 · 내리기). 확정 결과를 바깥에 알리는 감싼 액션을 꺼내 볼 때 쓴다. */
const actions = vi.hoisted(() => [] as unknown[]);
vi.mock('react', async () => {
  const actual = await vi.importActual<typeof import('react')>('react');
  return { ...actual, useActionState: (action: unknown) => { actions.push(action); return [{}, dispatchers.get(action) ?? (() => undefined), false]; } };
});
vi.mock('@/app/admin/unpaid-actions', () => ({
  cancelUnpaidBankTransferOrderAction: vi.fn(),
  confirmBankDepositAction: vi.fn(),
  confirmBankTransferDepositAction: vi.fn(),
  extendBankTransferDeadlineAction: vi.fn(),
  ignoreBankDepositAction: vi.fn(),
}));
import { confirmBankDepositAction, ignoreBankDepositAction } from '@/app/admin/unpaid-actions';
import type { AdminBankDepositRow } from '@/lib/admin/unpaid';
import { bankDepositConfirmRequest, bankDepositIgnoreRequest, bankDepositProcessedNotice } from '@/lib/admin/unpaid-copy';
import { BankDepositQueue, BankDepositQueueView, DepositCard, type BankDepositConfirmedNotice } from './BankDepositQueue';
import { ignoreUnconfirmedUnpaidSubmit } from './unpaid-submit';

const DEPOSIT: AdminBankDepositRow = {
  id: 'd1',
  source: 'fake',
  externalId: 'dep-001',
  depositedAt: '2026-11-26T05:00:00.000Z',
  depositorName: '김수령612345',
  amount: 23000,
  rawReference: '기업 12345',
  suggestedOrderId: '9a3f21c0-1111-4000-8000-000000000abc',
  suggestedOrderCode: '612345',
  suggestedConfidence: 'code_amount',
};

type Node = ReactElement<{ children?: ReactNode; action?: unknown; onSubmit?: (event: unknown) => void }>;
function findForms(node: ReactNode, found: Node[] = []): Node[] {
  if (Array.isArray(node)) { node.forEach((child) => findForms(child, found)); return found; }
  if (node && typeof node === 'object' && 'props' in node) {
    const element = node as Node;
    if (element.type === 'form') found.push(element);
    findForms(element.props.children, found);
  }
  return found;
}
/** 입금액(1,000원)이 제안한 주문의 금액(43,000원)과 다른 입금. */
const MISMATCH: AdminBankDepositRow = { ...DEPOSIT, id: 'd2', amount: 1000, suggestedConfidence: 'code', suggestedOrderTotal: 43000 };

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
function findAll(node: ReactNode, match: (node: Node) => boolean, found: Node[] = []): Node[] {
  if (Array.isArray(node)) { node.forEach((child) => findAll(child, match, found)); return found; }
  if (node && typeof node === 'object' && 'props' in node) {
    const element = node as Node;
    if (match(element)) found.push(element);
    findAll(element.props.children, match, found);
  }
  return found;
}
function plainText(node: ReactNode): string {
  if (Array.isArray(node)) return node.map(plainText).join('');
  if (node && typeof node === 'object' && 'props' in node) return plainText((node as Node).props.children);
  return typeof node === 'string' || typeof node === 'number' ? String(node) : '';
}
/** 양식 안의 입력 칸 이름(hidden 포함). 렌더 전 요소 트리를 그대로 걷는다. */
function fieldNames(node: ReactNode, found: string[] = []): string[] {
  if (Array.isArray(node)) { node.forEach((child) => fieldNames(child, found)); return found; }
  if (node && typeof node === 'object' && 'props' in node) {
    const props = (node as ReactElement<{ name?: unknown; children?: ReactNode }>).props;
    if (typeof props.name === 'string') found.push(props.name);
    fieldNames(props.children, found);
  }
  return found;
}
async function submit(form: Node) {
  const target = { isConnected: true }, preventDefault = vi.fn();
  form.props.onSubmit?.({ currentTarget: target, preventDefault });
  await flush();
  return { target, preventDefault };
}

const dispatch = { confirm: vi.fn(), ignore: vi.fn() };
let confirm: ReturnType<typeof stubAdminConfirm> | null = null;
beforeEach(() => {
  dispatchers.clear();
  actions.length = 0;
  vi.mocked(confirmBankDepositAction).mockReset();
  dispatchers.set(confirmBankDepositAction, dispatch.confirm);
  dispatchers.set(ignoreBankDepositAction, dispatch.ignore);
  Object.values(dispatch).forEach((fn) => fn.mockReset());
  vi.stubGlobal('FormData', class { constructor(readonly form: unknown) {} });
});
afterEach(() => {
  confirm?.restore();
  confirm = null;
  vi.unstubAllGlobals();
});

describe('입금 내역 카드의 양식', () => {
  it('제안이 있으면 확정·내리기 양식이 있고, 양식 action 자리는 모두 비어 있다', () => {
    const forms = findForms(DepositCard({ deposit: DEPOSIT }));
    expect(forms).toHaveLength(2);
    for (const form of forms) expect(form.props.action).toBe(ignoreUnconfirmedUnpaidSubmit);
  });

  /* 입금액이 주문 금액과 같으면 확정에 메모를 받지 않는다(2026-11-27) — 이 입금 줄이 증빙이다. 내리기의 보류 사유는 반환 근거라 그대로 받는다. */
  it('금액이 같은 입금의 확정 양식에는 메모 칸이 없고 내리기 양식의 보류 사유 칸은 그대로다', () => {
    for (const deposit of [DEPOSIT, { ...DEPOSIT, suggestedOrderTotal: 23000 }, { ...DEPOSIT, suggestedConfidence: 'amount_name' as const }]) {
      const [confirmForm, ignoreForm] = findForms(DepositCard({ deposit }));
      expect(fieldNames(confirmForm!)).toEqual(['depositId', 'orderId']);
      expect(plainText(confirmForm!)).not.toContain('금액이 다');
      expect(fieldNames(ignoreForm!)).toEqual(['depositId', 'reason']);
    }
  });

  /* 금액이 다르면 그 입금 줄만으로는 근거가 되지 않는다 — '금액이 다른 이유 (필수)' 칸이 열리고, DB도 이유 없이는 거절한다. */
  it('금액이 다른 입금의 확정 양식에는 "금액이 다른 이유 (필수)" 칸이 열리고 주문 금액을 함께 말한다', () => {
    const [confirmForm] = findForms(DepositCard({ deposit: MISMATCH }));
    expect(fieldNames(confirmForm!)).toEqual(['depositId', 'orderId', 'memo']);
    const label = findAll(confirmForm!, (node) => node.type === 'label')[0]!;
    expect(plainText(label)).toBe('금액이 다른 이유 (필수)5자 이상. 감사 기록에 남습니다.');
    const input = findAll(label, (node) => (node.props as { name?: unknown }).name === 'memo')[0]!;
    expect(input.props).toMatchObject({ required: true, minLength: 5, maxLength: 200, placeholder: '예: 나머지 금액은 따로 들어온 입금으로 확인함' });
    expect(plainText(confirmForm!)).toContain('금액이 다릅니다(주문 금액 ₩43,000). 부분 입금인지 먼저 확인해주세요.');
    /* 주문 금액을 읽지 못한 줄도 확신도가 '금액 다름'이면 칸이 열린다(금액은 말하지 않는다). */
    const [unknownTotal] = findForms(DepositCard({ deposit: { ...MISMATCH, suggestedOrderTotal: null } }));
    expect(fieldNames(unknownTotal!)).toEqual(['depositId', 'orderId', 'memo']);
    expect(plainText(unknownTotal!)).toContain('금액이 다릅니다. 부분 입금인지 먼저 확인해주세요.');
  });

  it('금액이 다른 입금: 확인창이 입금액과 주문 금액을 나란히 말하고, 확인해야만 확정 액션으로 보낸다', async () => {
    confirm = stubAdminConfirm(true);
    const [confirmForm] = findForms(DepositCard({ deposit: MISMATCH }));
    const { target } = await submit(confirmForm!);

    expect(confirm.mock.calls[0]![0]).toBe(bankDepositConfirmRequest(MISMATCH).message);
    expect(confirm.mock.calls[0]![0]).toContain('입금액이 주문 금액과 다릅니다(입금 1,000원 / 주문 43,000원).');
    expect(confirm.mock.calls[0]![0]).toContain('차액과 상관없이 주문 전체가 결제완료가 되니');
    expect(dispatch.confirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ form: target }));
  });

  it('제안이 없으면 내리기 양식만 있다', () => {
    const forms = findForms(DepositCard({ deposit: { ...DEPOSIT, suggestedOrderId: null, suggestedOrderCode: null, suggestedConfidence: null } }));
    expect(forms).toHaveLength(1);
  });

  it('이 주문으로 확정: 입금액·입금자명·연결할 주문을 보이고, 확인해야만 확정 액션으로 보낸다', async () => {
    confirm = stubAdminConfirm(true);
    const [confirmForm] = findForms(DepositCard({ deposit: DEPOSIT }));
    const { target, preventDefault } = await submit(confirmForm!);

    expect(preventDefault).toHaveBeenCalledOnce();
    expect(confirm).toHaveBeenCalledOnce();
    expect(confirm.mock.calls[0]![0]).toBe(bankDepositConfirmRequest(DEPOSIT).message);
    expect(confirm.mock.calls[0]![0]).toContain('입금 23,000원 · 입금자명 김수령612345');
    expect(confirm.mock.calls[0]![0]).toContain('연결할 주문 · 입금확인코드 612345');
    expect(dispatch.confirm).toHaveBeenCalledOnce();
    expect(dispatch.confirm).toHaveBeenCalledWith(expect.objectContaining({ form: target }));
    expect(dispatch.ignore).not.toHaveBeenCalled();
  });

  it('이 주문으로 확정: 확인창에서 돌아가면 보내지 않는다', async () => {
    confirm = stubAdminConfirm(false);
    const [confirmForm] = findForms(DepositCard({ deposit: DEPOSIT }));
    await submit(confirmForm!);
    expect(confirm).toHaveBeenCalledOnce();
    expect(dispatch.confirm).not.toHaveBeenCalled();
    expect(dispatch.ignore).not.toHaveBeenCalled();
  });

  it('목록에서 내리기: 기록은 남는다고 말하고, 확인해야만 보류 액션으로 보낸다', async () => {
    confirm = stubAdminConfirm(true);
    const forms = findForms(DepositCard({ deposit: DEPOSIT }));
    const { target } = await submit(forms[1]!);

    expect(confirm.mock.calls[0]![0]).toBe(bankDepositIgnoreRequest(DEPOSIT).message);
    expect(confirm.mock.calls[0]![0]).toContain('입금 기록과 보류 사유는 남아');
    expect(dispatch.ignore).toHaveBeenCalledOnce();
    expect(dispatch.ignore).toHaveBeenCalledWith(expect.objectContaining({ form: target }));
    expect(dispatch.confirm).not.toHaveBeenCalled();
  });

  it('목록에서 내리기: 확인창에서 돌아가면 보내지 않는다', async () => {
    confirm = stubAdminConfirm(false);
    const forms = findForms(DepositCard({ deposit: DEPOSIT }));
    await submit(forms[1]!);
    expect(dispatch.ignore).not.toHaveBeenCalled();
  });
});

/*
 * QA-O 참고: [이 주문으로 확정]이 끝나면 그 입금은 목록에서 빠지며 카드와 카드가 가진 결과 문구가 함께 사라졌다.
 * 직접 입금 확인처럼, 목록이 다시 그려져도 남는 입금 내역 칸이 방금 확정한 결과(어느 주문에 어느 입금을 연결했는지 + 주문 상세)를 보인다.
 */
describe('입금 내역 확정 결과가 남는 길', () => {
  const ORDER_ID = DEPOSIT.suggestedOrderId!;
  const NUMBERED: AdminBankDepositRow = { ...DEPOSIT, suggestedOrderNumber: '20261126140710000001', suggestedOrderTotal: 23000 };
  const CONFIRMED = '입금 내역을 주문에 연결하고 결제완료로 확정했습니다.';
  const NOTICE = '주문 20261126140710000001 · 입금 23,000원 · 입금자명 김수령612345 · 입금 내역을 주문에 연결하고 결제완료로 확정했습니다. 처리가 끝나 이 목록에서 빠졌습니다.';
  const entry: BankDepositConfirmedNotice = { depositId: NUMBERED.id, notice: NOTICE, detailHref: `/admin/sales/orders/${ORDER_ID}` };
  type Wrapped = (state: object, formData: FormData) => Promise<unknown>;

  it('알릴 곳이 없으면 확정·내리기 서버 액션을 그대로 쓴다', () => {
    DepositCard({ deposit: NUMBERED });
    expect(actions).toEqual([confirmBankDepositAction, ignoreBankDepositAction]);
  });

  it('확정이 성공하면 어느 주문에 어느 입금을 연결했는지 한 줄과 주문 상세 주소를 바깥에 알린다', async () => {
    const onConfirmed = vi.fn();
    vi.mocked(confirmBankDepositAction).mockResolvedValue({ message: CONFIRMED });
    DepositCard({ deposit: NUMBERED, onConfirmed });
    const wrapped = actions[0] as Wrapped;
    expect(wrapped).not.toBe(confirmBankDepositAction);
    /* 내리기는 감싸지 않는다 — 내린 입금의 결과는 그 카드가 보이던 대로다. */
    expect(actions[1]).toBe(ignoreBankDepositAction);
    await expect(wrapped({}, {} as FormData)).resolves.toEqual({ message: CONFIRMED });
    expect(confirmBankDepositAction).toHaveBeenCalledOnce();
    expect(bankDepositProcessedNotice(NUMBERED, CONFIRMED)).toBe(NOTICE);
    expect(onConfirmed).toHaveBeenCalledExactlyOnceWith(entry);
  });

  it('거절되거나 결제완료로 확정되지 않으면 알리지 않는다 — 그 입금은 목록에 남아 카드가 오류를 보인다', async () => {
    const onConfirmed = vi.fn();
    vi.mocked(confirmBankDepositAction).mockResolvedValue({ error: '이미 처리된 입금입니다. 목록을 새로고침해주세요.' });
    DepositCard({ deposit: NUMBERED, onConfirmed });
    await (actions[0] as Wrapped)({}, {} as FormData);
    expect(onConfirmed).not.toHaveBeenCalled();
  });

  it('주문번호를 읽지 못한 줄은 입금확인코드로 주문을 가리키고, 주문 번호 꼴이 아니면 상세로 잇지 않는다', async () => {
    const onConfirmed = vi.fn();
    vi.mocked(confirmBankDepositAction).mockResolvedValue({ message: CONFIRMED });
    DepositCard({ deposit: { ...DEPOSIT, suggestedOrderId: 'not-an-order-id' }, onConfirmed });
    await (actions[0] as Wrapped)({}, {} as FormData);
    expect(onConfirmed).toHaveBeenCalledExactlyOnceWith({
      depositId: DEPOSIT.id, detailHref: null,
      notice: '입금확인코드 612345 주문 · 입금 23,000원 · 입금자명 김수령612345 · 입금 내역을 주문에 연결하고 결제완료로 확정했습니다. 처리가 끝나 이 목록에서 빠졌습니다.',
    });
  });

  it('확정한 입금이 목록에서 빠지면 입금 내역 칸에 결과 한 줄과 주문 상세 링크가 남는다(목록이 비어도)', () => {
    const html = renderToStaticMarkup(<BankDepositQueueView confirmed={[entry]} deposits={[]} />);
    expect(html).toContain('data-admin-notice="success"');
    expect(html).toContain(NOTICE);
    expect(html).toMatch(new RegExp(`<a[^>]*href="/admin/sales/orders/${ORDER_ID}"[^>]*>주문 상세</a>`));
    /* 고른 주문이 없는 자리라 [목록으로]는 없다. */
    expect(html).not.toContain('목록으로');
    expect(html).toContain('주문과 연결할 입금이 없습니다.');
    /* 다른 입금이 남아 있어도 결과는 그 위에 남는다. */
    const others = renderToStaticMarkup(<BankDepositQueueView confirmed={[entry]} deposits={[{ ...DEPOSIT, id: 'd9', externalId: 'dep-009' }]} />);
    expect(others).toContain(NOTICE);
    expect(others.indexOf(NOTICE)).toBeLessThan(others.indexOf('dep-009'));
  });

  it('그 입금이 아직 목록에 있는 동안은 칸에 결과를 겹쳐 보이지 않는다(그 카드가 결과를 보인다)', () => {
    const html = renderToStaticMarkup(<BankDepositQueueView confirmed={[entry]} deposits={[NUMBERED]} />);
    expect(html).not.toContain('data-admin-notice="success"');
    expect(html).not.toContain(NOTICE);
  });

  it('처음에는 남긴 결과가 없고, 카드마다 결과를 받을 곳을 넘긴다', () => {
    const html = renderToStaticMarkup(<BankDepositQueue deposits={[NUMBERED]} />);
    expect(html).not.toContain('data-admin-notice="success"');
    expect(html).toContain('이 주문으로 확정');
    /* 칸이 카드에 결과를 받을 곳을 넘겼으므로 확정 액션은 감싼 것이다. */
    expect(actions[0]).not.toBe(confirmBankDepositAction);
    expect(actions[1]).toBe(ignoreBankDepositAction);
  });
});
