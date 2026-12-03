import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/* 이 파일은 컴포넌트 함수를 직접 불러 요소 트리를 걷는다(렌더러 없음). 상태·ref는 호출 순서로 보관한다. */
const hooks = vi.hoisted(() => ({ state: [] as unknown[], index: 0, refs: [] as { current: unknown }[], refIndex: 0 }));
const mocks = vi.hoisted(() => ({ complete: vi.fn(), refresh: vi.fn() }));
vi.mock('react', async () => ({ ...await vi.importActual<typeof import('react')>('react'),
  useRef: (initial: unknown) => { const index = hooks.refIndex++; hooks.refs[index] ??= { current: initial }; return hooks.refs[index]; },
  useState: (initial: unknown) => { const index = hooks.index++; if (!(index in hooks.state)) hooks.state[index] = initial;
    return [hooks.state[index], (next: unknown) => { hooks.state[index] = typeof next === 'function' ? next(hooks.state[index]) : next; }]; },
  useTransition: () => [false, (work: () => unknown) => { void work(); }],
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock('@/app/admin/claim-outside-refund-actions', () => ({ completeClaimOutsideRefundAction: mocks.complete }));
vi.mock('@/components/admin/useAdminLeaveGuard', () => ({ useAdminLeaveGuard: () => ({}) }));
vi.mock('@/components/orders/claim-preview-busy', () => ({ useClaimPreviewBusy: () => {} }));
import { ClaimOutsideRefundEntry } from './ClaimOutsideRefundEntry';
import { Button } from '@/components/admin/kit/ui/button';
import { kstDateString } from '@/lib/admin/claim-outside-refund';
import { stubAdminConfirm } from '@/lib/admin/confirm.test-support';

const CLAIM_ID = '33333333-3333-4333-8333-333333333333';
const ORDER_ID = '44444444-4444-4444-8444-444444444444';
const today = kstDateString(new Date());
type Element = ReactElement<{ children?: ReactNode; id?: string; disabled?: boolean; value?: string; role?: string;
  onClick?: () => void; onSubmit?: (event: unknown) => void; onChange?: (event: unknown) => void }>;
let props: Parameters<typeof ClaimOutsideRefundEntry>[0];
let confirm = stubAdminConfirm(true);

function all(node: ReactNode): Element[] { return Array.isArray(node) ? node.flatMap(all) : isValidElement(node) ? [node as Element, ...all((node.props as { children?: ReactNode }).children)] : []; }
function text(node: ReactNode): string { return Array.isArray(node) ? node.map(text).join('') : isValidElement(node) ? text((node.props as { children?: ReactNode }).children) : typeof node === 'string' ? node : typeof node === 'number' ? String(node) : ''; }
/* 바깥(순서 안내)은 함수 호출 결과 그대로, 기록 칸(EntryForm)은 그 요소의 함수를 불러 훅 상태와 함께 걷는다. */
function EntryFormType(): unknown {
  hooks.index = 0; hooks.refIndex = 0;
  const outer = ClaimOutsideRefundEntry(props) as ReactElement<Record<string, unknown>> | null;
  return outer ? all(outer).find(element => typeof element.type === 'function' && element.type !== Button)?.type ?? null : null;
}
function render(): Element[] {
  hooks.index = 0; hooks.refIndex = 0;
  const outer = ClaimOutsideRefundEntry(props) as ReactElement<Record<string, unknown>> | null;
  if (!outer) return [];
  const form = all(outer).find(element => typeof element.type === 'function' && element.type !== Button);
  return form ? all((form.type as (input: unknown) => ReactNode)(form.props)) : [];
}
const field = (suffix: string) => { const found = render().find(element => element.props.id === `claim-outside-refund-${CLAIM_ID}-${suffix}`); if (!found) throw new Error(suffix); return found; };
const buttons = () => render().filter(element => element.type === Button).map(element => text(element));
const click = (label: string) => render().find(element => element.type === Button && text(element) === label)!.props.onClick?.();
async function settle() { for (let n = 0; n < 20; n++) await Promise.resolve(); }
async function submit() { render().find(element => element.type === 'form')!.props.onSubmit?.({ preventDefault: () => {} }); await settle(); }
function fill(values: Partial<{ channel: string; transferredOn: string; evidence: string }> = {}) {
  const next = { channel: 'alipay', transferredOn: today, evidence: '알리페이 1,560위안 송금, 거래번호 2026122800001', ...values };
  field('channel').props.onChange?.({ target: { value: next.channel } });
  field('date').props.onChange?.({ target: { value: next.transferredOn } });
  field('evidence').props.onChange?.({ target: { value: next.evidence } });
}
const shown = (role: string) => text(render().filter(element => element.type === 'p' && element.props.role === role));

beforeEach(() => {
  hooks.state = []; hooks.refs = []; vi.clearAllMocks();
  props = { claimId: CLAIM_ID, claimType: 'cancel', heldFrom: 'needs_review', lastErrorCode: 'provider_refund_account_invalid', orderId: ORDER_ID,
    orderReference: '20261202120210000326', refundAmount: 330500, requestedAt: '2026-12-02T03:40:38.717Z', stage: 'on_hold' };
  mocks.complete.mockResolvedValue({ ok: true, message: '기록 결과 안내' });
  confirm = stubAdminConfirm(true);
});
afterEach(() => { confirm.restore(); });

function renderOuter(): Element[] {
  hooks.index = 0; hooks.refIndex = 0;
  const outer = ClaimOutsideRefundEntry(props) as ReactElement<Record<string, unknown>> | null;
  return outer ? all(outer) : [];
}

it('보류 전에는 순서만 보이고, 결제확인필요에서 보류한 뒤에 기록 버튼이 열린다', () => {
  props.stage = 'needs_review'; props.heldFrom = null;
  expect(text(renderOuter())).toContain('[취소 보류 설정]으로 이 요청을 보류합니다');
  expect(renderOuter().some(element => element.type === EntryFormType())).toBe(false);
  props.stage = 'on_hold'; props.heldFrom = 'needs_review';
  expect(buttons()).toEqual(['결제사 밖 환불 기록하기']);
  expect(render().some(element => element.type === 'form')).toBe(false);
  props.heldFrom = 'processing'; expect(renderOuter()).toEqual([]);
  props.heldFrom = 'needs_review'; props.lastErrorCode = 'provider_unavailable'; expect(renderOuter()).toEqual([]);
  props.lastErrorCode = 'provider_refund_account_required'; props.claimType = 'return'; expect(renderOuter()).toEqual([]);
});

it('펼쳐 적고 누르면 수단·날짜·금액을 되읽는 확인창 뒤에만 기록한다', async () => {
  click('결제사 밖 환불 기록하기');
  expect(text(render())).toContain('₩330,500');
  fill(); await submit();
  expect(confirm).toHaveBeenCalledOnce();
  const asked = confirm.mock.calls[0][0];
  for (const part of ['환불 수단: 알리페이', `송금한 날짜: ${today}`, '돌려준 금액:', '토스 결제는 취소하지 않고 그대로 둡니다']) expect(asked, part).toContain(part);
  expect(mocks.complete).toHaveBeenCalledWith({ claimId: CLAIM_ID, orderId: ORDER_ID, channel: 'alipay', transferredOn: today,
    evidence: '알리페이 1,560위안 송금, 거래번호 2026122800001' });
  expect(shown('status')).toBe('기록 결과 안내'); expect(mocks.refresh).toHaveBeenCalledOnce();
});

it('확인창에서 돌아가거나 입력이 틀리면 기록하지 않는다', async () => {
  click('결제사 밖 환불 기록하기');
  fill({ evidence: '송금' }); await submit();
  expect(confirm).not.toHaveBeenCalled(); expect(shown('alert')).toContain('5~200자');
  confirm.restore(); confirm = stubAdminConfirm(false);
  fill(); await submit();
  expect(confirm).toHaveBeenCalledOnce(); expect(mocks.complete).not.toHaveBeenCalled();
});

it('기록됐는지 모르면 입력을 잠그고 같은 내용으로만 다시 확인한다(확인창 없이)', async () => {
  mocks.complete.mockResolvedValueOnce({ ok: false, error: '기록됐는지 확인하지 못했습니다.', uncertain: true });
  click('결제사 밖 환불 기록하기');
  fill(); await submit();
  expect(buttons()).toEqual(['저장됐는지 확인', '그만두고 다시 하기']);
  expect(render().find(element => element.type === 'fieldset')?.props.disabled).toBe(true);
  await submit();
  expect(confirm).toHaveBeenCalledOnce(); expect(mocks.complete).toHaveBeenCalledTimes(2);
  expect(mocks.complete.mock.calls[1][0]).toEqual(mocks.complete.mock.calls[0][0]);
});

it('적던 기록이 있으면 [닫기]가 확인창 뒤에만 버리고, 돌아가면 그대로 둔다', async () => {
  click('결제사 밖 환불 기록하기');
  fill();
  confirm.restore(); confirm = stubAdminConfirm(false);
  click('닫기'); await settle();
  expect(confirm).toHaveBeenCalledOnce();
  expect(confirm.mock.calls[0][0]).toContain('적은 환불 수단·송금한 날짜·송금 내역이 사라집니다');
  expect(render().some(element => element.type === 'form')).toBe(true);
  expect(field('evidence').props.value).toBe('알리페이 1,560위안 송금, 거래번호 2026122800001');
  confirm.restore(); confirm = stubAdminConfirm(true);
  click('닫기'); await settle();
  expect(render().some(element => element.type === 'form')).toBe(false);
  // 빈 양식은 묻지 않고 닫는다.
  click('결제사 밖 환불 기록하기');
  click('닫기'); await settle();
  expect(confirm).toHaveBeenCalledOnce();
  expect(render().some(element => element.type === 'form')).toBe(false);
});
