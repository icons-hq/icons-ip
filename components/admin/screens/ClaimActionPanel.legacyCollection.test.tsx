import type { ReactElement, ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAdminConfirmHandler, type AdminConfirmRequest } from '@/lib/admin/confirm';
import { ClaimActionPanel, type ClaimActionPanelProps } from './ClaimActionPanel';

/*
 * 옛 방식(출고지 구분이 없는) 회수 요청의 [반송 상품 입고 확인]은 환불 기한이 그 입고일부터 시작되고 고객에게 입고 알림이 가며 고칠 수 없다.
 * 출고지별 회수 확인처럼 확인창을 거쳐야만 서버 액션으로 간다. DOM 없이 패널을 함수로 불러 양식의 onSubmit을 직접 실행한다 —
 * 확인창이 전환(startTransition) 밖에서 먼저 뜨는지, 돌아가면 보내지 않는지를 본다. 전환 안에서 확인창을 부르면 창이 뜨지 않고 멈춘다.
 */
const calls = vi.hoisted(() => {
  const order: string[] = [];
  const state = { inTransition: false };
  return { order, state, dispatch: vi.fn<(formData: unknown) => void>(() => { order.push('dispatch'); }) };
});
vi.mock('react', async () => {
  const actual = await vi.importActual<typeof import('react')>('react');
  return {
    ...actual,
    startTransition: (callback: () => void) => {
      calls.order.push('transition');
      calls.state.inTransition = true;
      try { callback(); } finally { calls.state.inTransition = false; }
    },
    useActionState: (_action: unknown, initial: unknown) => [initial, calls.dispatch, false],
    useState: (initial: unknown) => [typeof initial === 'function' ? (initial as () => unknown)() : initial, () => undefined],
    useRef: (initial: unknown) => ({ current: initial }),
  };
});
vi.mock('./ClaimPreviewDialog', () => ({ useClaimPreviewBusy: () => undefined }));
vi.mock('@/app/admin/claim-actions', () => ({
  decideOrderClaimAction: vi.fn(),
  recordOrderClaimCollectionAction: vi.fn(),
  recordOrderClaimOriginCollectionAction: vi.fn(),
  recordOrderClaimRefundAction: vi.fn(),
  readOrderClaimApprovalAmountAction: vi.fn(),
  planClaimDefectiveStockAction: vi.fn(),
  planExchangeDefectiveStockAction: vi.fn(),
  retryClaimDefectiveStockAction: vi.fn(),
}));

const CLAIM_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ORDER_ID = '11111111-1111-4111-8111-111111111111';

function props(overrides: Partial<ClaimActionPanelProps> = {}): ClaimActionPanelProps {
  return {
    cancellationForm: null, claimId: CLAIM_ID, claimType: 'return', collectionComplete: false, collectionPolicy: 'legacy', collections: [],
    heldFrom: null, orderId: ORDER_ID, paymentProvider: 'toss', recordedRefundMethod: null, refundCompleted: false, refundFiled: false,
    refundLedgerOpen: false, stage: 'collecting', claimReference: 'C00203', orderReference: '20261130-000123', buyerName: '홍길동',
    ...overrides,
  };
}

type Node = ReactElement<{ children?: ReactNode; name?: unknown; action?: unknown; onSubmit?: (event: unknown) => Promise<void> }>;
/** 렌더 전 요소 트리를 걷는다. children뿐 아니라 요소를 prop으로 받는 부품(반품 작업 칸의 collection)도 따라간다. */
function walk(node: unknown, visit: (element: Node) => void) {
  if (Array.isArray(node)) { node.forEach((child) => walk(child, visit)); return; }
  if (!node || typeof node !== 'object' || !('props' in node)) return;
  const element = node as Node;
  visit(element);
  for (const value of Object.values(element.props)) walk(value, visit);
}
function hasField(root: Node, name: string) {
  let found = false;
  walk(root, (element) => { if (element.props.name === name) found = true; });
  return found;
}
/** 패널이 그리는 양식 가운데 실제 입고일 칸이 있는 것 — 옛 방식 입고 확인 양식. */
function legacyForms(overrides: Partial<ClaimActionPanelProps> = {}) {
  const forms: Node[] = [];
  walk(ClaimActionPanel(props(overrides)), (element) => { if (element.type === 'form' && hasField(element, 'receivedOn')) forms.push(element); });
  return forms;
}

const received = { value: '2026-11-27' };
let requests: AdminConfirmRequest[] = [];
let answer: () => boolean | Promise<boolean> = () => true;
let confirmedInsideTransition: boolean[] = [];
let restore: (() => void) | null = null;

beforeEach(() => {
  requests = [];
  confirmedInsideTransition = [];
  answer = () => true;
  received.value = '2026-11-27';
  calls.order.length = 0;
  calls.dispatch.mockClear();
  restore = setAdminConfirmHandler(async (request) => {
    calls.order.push('confirm');
    confirmedInsideTransition.push(calls.state.inTransition);
    requests.push(request);
    return answer();
  });
  vi.stubGlobal('FormData', class {
    constructor(readonly form: unknown, readonly submitter?: unknown) {}
    get(name: string) { return name === 'receivedOn' ? received.value : null; }
  });
});
afterEach(() => {
  restore?.();
  restore = null;
  vi.unstubAllGlobals();
});

/** onSubmit을 실행한다. 확인창을 기다리는 동안 이벤트가 비워져도 보내는 값은 누른 시점에 담겨 있어야 한다. */
function press(form: Node) {
  const target = { isConnected: true };
  const event = { currentTarget: target, nativeEvent: {}, preventDefault: vi.fn() };
  const done = form.props.onSubmit!(event);
  /* 양식의 기본 제출은 확인창을 기다리기 전에 막는다(첫 await 전). */
  const prevented = event.preventDefault.mock.calls.length;
  return { target, done, prevented };
}

describe('옛 방식 회수의 [반송 상품 입고 확인] 양식', () => {
  it('반품·교환 어느 쪽이든 양식은 하나이고, action 자리는 서버 액션이 아니라 비어 있다(하이드레이션 전 재생이 확인을 건너뛰지 못한다)', () => {
    for (const claimType of ['return', 'exchange'] as const) {
      const forms = legacyForms({ claimType });
      expect(forms, claimType).toHaveLength(1);
      const [form] = forms;
      expect(form!.props.action).not.toBe(calls.dispatch);
      expect(typeof form!.props.action).toBe('function');
      expect((form!.props.action as () => unknown)()).toBeUndefined();
      expect(typeof form!.props.onSubmit).toBe('function');
    }
    /* 취소·출고지별 회수·수거중이 아닌 단계에는 이 양식이 없다. */
    expect(legacyForms({ claimType: 'cancel' })).toHaveLength(0);
    expect(legacyForms({ collectionPolicy: 'origin' })).toHaveLength(0);
    expect(legacyForms({ stage: 'collected' })).toHaveLength(0);
  });

  it('누르면 확인창이 전환 밖에서 먼저 뜨고, 확인해야만 전환을 시작해 서버 액션으로 보낸다', async () => {
    const [form] = legacyForms();
    const { target, done, prevented } = press(form!);
    expect(prevented).toBe(1);
    /* 확인창이 뜬 동안에는 아직 아무것도 보내지 않았다. */
    expect(calls.dispatch).not.toHaveBeenCalled();
    await done;

    expect(calls.order).toEqual(['confirm', 'transition', 'dispatch']);
    expect(confirmedInsideTransition).toEqual([false]);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      title: 'C00203 반송 상품 입고를 확인할까요?', confirmLabel: '입고 확인', cancelLabel: '돌아가기',
      message: [
        '주문 20261130-000123 · 구매자 홍길동',
        '반송 상품을 2026. 11. 27. 입고로 기록합니다.',
        '환불 기한은 이 입고일부터 셉니다. 고객에게 입고 알림이 가고 환불을 처리할 수 있습니다. 재고는 환불을 확정할 때 바뀝니다.',
        '기록한 뒤에는 고치거나 되돌릴 수 없습니다.',
      ].join('\n'),
    });
    expect(calls.dispatch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ form: target }));
  });

  it('확인창에서 돌아가면 보내지 않는다(전환도 시작하지 않는다)', async () => {
    answer = () => false;
    const [form] = legacyForms();
    const { prevented, done } = press(form!);
    await done;

    expect(prevented).toBe(1);
    expect(calls.order).toEqual(['confirm']);
    expect(calls.dispatch).not.toHaveBeenCalled();
  });

  it('확인창에는 누른 시점에 양식에 적힌 입고일이 그대로 적힌다', async () => {
    received.value = '2026-11-25';
    const [form] = legacyForms();
    await press(form!).done;

    expect(requests[0]!.message).toContain('반송 상품을 2026. 11. 25. 입고로 기록합니다.');
    expect(requests[0]!.message).not.toContain('2026. 11. 27.');
    expect(calls.dispatch).toHaveBeenCalledOnce();
  });

  it('교환은 환불 대신 재출고가 다음이라고 말한다', async () => {
    const [form] = legacyForms({ claimType: 'exchange', claimReference: 'C00204' });
    await press(form!).done;

    expect(requests[0]!.title).toBe('C00204 반송 상품 입고를 확인할까요?');
    expect(requests[0]!.message).toContain('고객에게 입고 알림이 가고 교환품을 재출고할 수 있습니다.');
    expect(requests[0]!.message).not.toContain('환불');
    expect(calls.dispatch).toHaveBeenCalledOnce();
  });

  it('확인창이 떠 있는 동안 같은 버튼을 거듭 눌러도 확인창은 하나이고 보내는 것도 한 번이다', async () => {
    let release: (value: boolean) => void = () => undefined;
    answer = () => new Promise<boolean>((resolve) => { release = resolve; });
    const [form] = legacyForms();
    const first = press(form!);
    const second = press(form!);
    await second.done;
    expect(calls.dispatch).not.toHaveBeenCalled();

    release(true);
    await first.done;
    expect(requests).toHaveLength(1);
    expect(calls.dispatch).toHaveBeenCalledOnce();
  });
});
