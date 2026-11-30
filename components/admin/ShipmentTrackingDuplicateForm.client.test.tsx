import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const hooks = vi.hoisted(() => ({ state: [] as unknown[], index: 0, work: [] as Promise<void>[], pending: false }));
const mocks = vi.hoisted(() => ({ register: vi.fn(), refresh: vi.fn(), done: vi.fn() }));
vi.mock('react', async () => ({ ...await vi.importActual<typeof import('react')>('react'),
  useId: () => 'id',
  useTransition: () => [hooks.pending, (work: () => Promise<void>) => { hooks.work.push(work()); }],
  useState: (initial: unknown) => { const index = hooks.index++; if (!(index in hooks.state)) hooks.state[index] = initial;
    return [hooks.state[index], (next: unknown) => { hooks.state[index] = typeof next === 'function' ? next(hooks.state[index]) : next; }]; },
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock('@/app/admin/shipment-tracking-actions', () => ({ registerDuplicateShipmentTrackingAction: mocks.register }));
import { ShipmentTrackingDuplicateForm } from './ShipmentTrackingDuplicateForm';
import { Button } from '@/components/admin/kit/ui/button';
import { Textarea } from '@/components/admin/kit/ui/textarea';
import { setAdminConfirmHandler, type AdminConfirmRequest } from '@/lib/admin/confirm';

/*
 * 중복 확인 후 등록의 사유 칸을 없앴다(2026-11-27). 두 주문의 고객이 같은 배송조회를 보게 되므로 확인창 한 번이 남는다.
 * 사유를 적어야 눌리던 버튼이 이제 바로 눌리므로, 확인창이 먼저 뜨는지와 취소하면 보내지 않는지를 못 박는다.
 */
type Element = ReactElement<Record<string, unknown> & { children?: ReactNode; disabled?: boolean; type?: string; onSubmit?: (event: unknown) => void }>;
const carriers = [{ code: 'hanjin', label: '한진택배' }, { code: 'epost', label: '우체국택배' }];
const SHIPMENT = '60000000-0000-4000-8000-000000000001';
function all(node: ReactNode): Element[] { return Array.isArray(node) ? node.flatMap(all) : isValidElement(node) ? [node as Element, ...all((node.props as { children?: ReactNode }).children)] : []; }
function text(node: ReactNode): string { return Array.isArray(node) ? node.map(text).join('') : isValidElement(node) ? text((node.props as { children?: ReactNode }).children) : typeof node === 'string' || typeof node === 'number' ? String(node) : ''; }
function render(fixed = true) {
  hooks.index = 0;
  return ShipmentTrackingDuplicateForm({ shipmentId: SHIPMENT, reference: '2026111830000001', carriers, defaultCarrier: 'epost', onDone: mocks.done,
    ...(fixed ? { fixed: { carrier: 'hanjin', trackingNumber: '100000000001' } } : {}) }) as Element;
}
const submitButton = (fixed = true) => all(render(fixed)).find(node => node.type === Button && node.props.type === 'submit')!;
async function submit(fixed = true) { all(render(fixed)).find(node => node.type === 'form')!.props.onSubmit?.({ preventDefault: () => {} }); for (let n = 0; n < 30; n++) await Promise.resolve(); await Promise.all(hooks.work); }

let requests: AdminConfirmRequest[] = [], order: string[] = [], answer = true, restore = () => {};
beforeEach(() => {
  hooks.state = []; hooks.work = []; hooks.pending = false; vi.clearAllMocks(); requests = []; order = []; answer = true;
  restore = setAdminConfirmHandler(async request => { requests.push(request); order.push('confirm'); return answer; });
  mocks.register.mockImplementation(async () => { order.push('register'); return { ok: true, message: '중복을 확인하고 운송장 100000000001을 등록해 배송 중으로 옮겼습니다.' }; });
});
afterEach(() => { restore(); });

it('번호가 고정된 양식은 설명과 버튼만 있고 글을 받는 칸이 없다', () => {
  const tree = render();
  expect(all(tree).filter(node => node.type === Textarea)).toHaveLength(0);
  expect(text(tree)).toContain('한진택배 100000000001은 다른 주문이 쓰는 번호입니다. 창고에 같은 상자로 확인했으면 등록합니다.');
  expect(text(tree)).not.toContain('사유');
  expect(text(submitButton())).toBe('중복 확인 후 등록'); expect(submitButton().props.disabled).toBe(false);
});

it('누르면 확인창이 먼저 뜨고, 확인하면 고정한 택배사·번호만 보낸다(사유 없이)', async () => {
  await submit();
  expect(order).toEqual(['confirm', 'register']);
  expect(requests[0]).toMatchObject({ title: '다른 주문과 같은 운송장으로 등록할까요?', confirmLabel: '중복 확인 후 등록', cancelLabel: '돌아가기' });
  expect(requests[0].message.split('\n')[0]).toBe('배송 건 2026111830000001에 한진택배 100000000001을 등록합니다.');
  const form = mocks.register.mock.calls[0][0] as FormData;
  expect(Object.fromEntries(form.entries())).toEqual({ shipmentId: SHIPMENT, carrier: 'hanjin', trackingNumber: '100000000001' });
  expect(mocks.done).toHaveBeenCalledWith('중복을 확인하고 운송장 100000000001을 등록해 배송 중으로 옮겼습니다.'); expect(mocks.refresh).toHaveBeenCalledOnce();
});

it('확인창에서 돌아가면 등록하지 않는다', async () => {
  answer = false;
  await submit();
  expect(requests).toHaveLength(1); expect(mocks.register).not.toHaveBeenCalled(); expect(mocks.done).not.toHaveBeenCalled(); expect(mocks.refresh).not.toHaveBeenCalled();
});

it('등록하지 못했으면 이유를 보이고 알림·새로고침을 하지 않는다', async () => {
  mocks.register.mockReset().mockResolvedValue({ ok: false, error: '택배사의 운송장번호 형식(자릿수)과 맞지 않습니다.' });
  await submit();
  expect(text(render())).toContain('택배사의 운송장번호 형식(자릿수)과 맞지 않습니다.');
  expect(mocks.done).not.toHaveBeenCalled(); expect(mocks.refresh).not.toHaveBeenCalled();
});

it('주문 상세에서는 택배사와 번호를 고르고, 비어 있으면 확인창 전에 알린다', async () => {
  hooks.state[0] = ''; // 택배사를 고르지 않은 상태
  await submit(false);
  expect(requests).toHaveLength(0); expect(mocks.register).not.toHaveBeenCalled();
  expect(text(render(false))).toContain('택배사를 골라주세요.');
  hooks.state = []; hooks.state[1] = '100000000001';
  await submit(false);
  expect(order).toEqual(['confirm', 'register']);
  expect(Object.fromEntries((mocks.register.mock.calls[0][0] as FormData).entries())).toEqual({ shipmentId: SHIPMENT, carrier: 'epost', trackingNumber: '100000000001' });
});
