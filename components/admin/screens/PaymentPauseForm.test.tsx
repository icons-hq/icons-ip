import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const hooks = vi.hoisted(() => ({ state: [] as unknown[], index: 0, live: false }));
vi.mock('react', async () => {
  const actual = await vi.importActual<typeof import('react')>('react');
  return { ...actual,
    useId: () => (hooks.live ? 'pause' : actual.useId()),
    useState: (initial: unknown) => {
      if (!hooks.live) return actual.useState(initial);
      const index = hooks.index++;
      if (!(index in hooks.state)) hooks.state[index] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
      return [hooks.state[index], (next: unknown) => { hooks.state[index] = typeof next === 'function' ? next(hooks.state[index]) : next; }];
    },
  };
});
const action = vi.hoisted(() => vi.fn());
vi.mock('@/app/admin/payment-pause-actions', () => ({ setPaymentPauseAction: action }));
import { stubAdminConfirm } from '@/lib/admin/confirm.test-support';
import type { AdminPaymentPause } from '@/lib/payments/payment-pause';
import { PAYMENT_PAUSE_CONFIRM_OFF, PAYMENT_PAUSE_CONFIRM_ON, PaymentPauseForm } from './PaymentPauseForm';

type Element = ReactElement<{ children?: ReactNode; id?: string; role?: string; disabled?: boolean; onChange?: (event: unknown) => void; onClick?: () => void }>;
function all(node: ReactNode): Element[] { return Array.isArray(node) ? node.flatMap(all) : isValidElement(node) ? [node as Element, ...all((node.props as { children?: ReactNode }).children)] : []; }
function text(node: ReactNode): string { return Array.isArray(node) ? node.map(text).join('') : isValidElement(node) ? text((node.props as { children?: ReactNode }).children) : typeof node === 'string' ? node : ''; }
async function settle() { for (let n = 0; n < 8; n++) await Promise.resolve(); }

const open: AdminPaymentPause = { paused: false, reason: null, changedAt: null, changedBy: null };
const paused: AdminPaymentPause = { paused: true, reason: '판매가 오입력', changedAt: '2026-12-02T02:10:00.000Z', changedBy: '운영 관리자' };

function render(initial: AdminPaymentPause) { hooks.index = 0; return PaymentPauseForm({ initial }) as Element; }
const button = (tree: Element) => all(tree).find((element) => typeof element.props.onClick === 'function')!;
const reason = (tree: Element) => all(tree).find((element) => element.props.id === 'pause-reason');
const result = (tree: Element) => all(tree).find((element) => element.type === 'p' && (element.props.role === 'status' || element.props.role === 'alert'))!;

let confirm: ReturnType<typeof stubAdminConfirm>;
beforeEach(() => { hooks.state = []; hooks.live = true; vi.clearAllMocks(); confirm = stubAdminConfirm(true); });
afterEach(() => { confirm.restore(); hooks.live = false; });

it('받는 중에는 현재 상태와 [결제 일시정지 켜기]를, 멈춘 중에는 눈에 띄는 안내와 [결제 다시 받기]를 보인다', () => {
  hooks.live = false;
  const on = renderToStaticMarkup(<PaymentPauseForm initial={open} />);
  expect(on).toContain('결제 받는 중');
  expect(on).toContain('결제 일시정지 켜기');
  expect(on).toContain('아직 한 번도 멈춘 적이 없습니다.');
  expect(on).not.toContain('data-admin-notice="danger"');
  const off = renderToStaticMarkup(<PaymentPauseForm initial={paused} />);
  expect(off).toContain('결제 멈춤');
  expect(off).toContain('data-admin-notice="danger"');
  expect(off).toContain('지금 결제를 받지 않고 있습니다');
  expect(off).toContain('멈춘 이유: 판매가 오입력');
  expect(off).toContain('운영 관리자');
  expect(off).toContain('결제 다시 받기');
  expect(off).not.toContain('결제 일시정지 켜기');
});

it('켜기는 확인창을 거친 뒤에만 저장하고, 적은 사유를 함께 보낸다', async () => {
  action.mockResolvedValue({ state: paused });
  reason(render(open))!.props.onChange?.({ target: { value: '판매가 오입력' } });
  button(render(open)).props.onClick?.(); await settle();
  expect(confirm).toHaveBeenCalledWith(PAYMENT_PAUSE_CONFIRM_ON);
  expect(action).toHaveBeenCalledWith(true, '판매가 오입력');
  const after = render(open);
  expect(text(result(after))).toContain('결제를 멈췄습니다');
  expect(text(button(after))).toBe('결제 다시 받기');
});

it('확인창에서 취소하면 아무것도 저장하지 않는다', async () => {
  confirm.restore(); confirm = stubAdminConfirm(false);
  button(render(open)).props.onClick?.(); await settle();
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(action).not.toHaveBeenCalled();
  expect(text(button(render(open)))).toBe('결제 일시정지 켜기');
});

it('끄기도 확인창을 거치고, 끄면 다시 받는 상태로 바뀐다', async () => {
  action.mockResolvedValue({ state: { ...open, changedAt: '2026-12-02T02:20:00.000Z', changedBy: '운영 관리자' } });
  expect(reason(render(paused))).toBeUndefined();
  button(render(paused)).props.onClick?.(); await settle();
  expect(confirm).toHaveBeenCalledWith(PAYMENT_PAUSE_CONFIRM_OFF);
  expect(action).toHaveBeenCalledWith(false, null);
  expect(text(button(render(paused)))).toBe('결제 일시정지 켜기');
});

it('저장에 실패하면 상태를 바꾸지 않고 안내를 보인다', async () => {
  action.mockResolvedValue({ error: '결제 일시정지를 바꿀 권한이 없습니다.' });
  button(render(open)).props.onClick?.(); await settle();
  const after = render(open);
  expect(result(after).props.role).toBe('alert');
  expect(text(result(after))).toContain('권한이 없습니다');
  expect(text(button(after))).toBe('결제 일시정지 켜기');
  action.mockRejectedValue(new Error('network'));
  button(render(open)).props.onClick?.(); await settle();
  expect(text(result(render(open)))).toContain('지금 상태를 확인');
});
