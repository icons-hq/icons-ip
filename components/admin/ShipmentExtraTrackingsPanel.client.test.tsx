import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
/* 부품마다 훅 상태를 따로 둔다(패널과 지우기 버튼이 같은 번호의 훅을 쓰므로 섞이면 안 된다). */
const hooks = vi.hoisted(() => {
  const stores: Record<string, { values: unknown[]; refs: { current: unknown }[]; index: number; refIndex: number }> = {};
  const control = { current: 'panel', work: [] as Promise<void>[], pending: false };
  const store = () => (stores[control.current] ??= { values: [], refs: [], index: 0, refIndex: 0 });
  return { stores, control, store };
});
const mocks = vi.hoisted(() => ({ add: vi.fn(), remove: vi.fn(), refresh: vi.fn() }));
vi.mock('react', async () => ({ ...await vi.importActual<typeof import('react')>('react'),
  useId: () => 'id',
  useTransition: () => [hooks.control.pending, (work: () => Promise<void>) => { hooks.control.work.push(work()); }],
  useRef: (initial: unknown) => { const own = hooks.store(); const index = own.refIndex++; own.refs[index] ??= { current: initial }; return own.refs[index]; },
  useState: (initial: unknown) => { const own = hooks.store(); const index = own.index++; if (!(index in own.values)) own.values[index] = initial;
    return [own.values[index], (next: unknown) => { own.values[index] = typeof next === 'function' ? next(own.values[index]) : next; }]; },
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock('@/app/admin/shipment-tracking-actions', () => ({ addShipmentExtraTrackingAction: mocks.add, removeShipmentExtraTrackingAction: mocks.remove }));
import { ShipmentExtraTrackingsPanel } from './ShipmentExtraTrackingsPanel';
import { Button } from '@/components/admin/kit/ui/button';
import { Textarea } from '@/components/admin/kit/ui/textarea';
import { setAdminConfirmHandler, type AdminConfirmRequest } from '@/lib/admin/confirm';

/*
 * 추가 운송장 지우기의 사유 칸을 없앴다(2026-11-27). 지우면 고객 주문 상세에서도 그 번호가 빠지므로 확인창 한 번이 남는다 — 확인창이 먼저,
 * 돌아가면 아무것도 지우지 않고, 확인하면 사유 없이(글 칸 없이) 지우고, 실패해도 같은 작업 번호로 다시 보낸다.
 */
type Element = ReactElement<Record<string, unknown> & { children?: ReactNode; disabled?: boolean; onClick?: () => void }>;
const carriers = [{ code: 'epost', label: '우체국택배', active: true, trackingUrlTemplate: 'https://post.example.test/{trackingNumber}' }];
const extras = [{ id: '00000000-0000-4000-8000-000000000001', carrier: 'epost', trackingNumber: 'XT10000001' }, { id: '00000000-0000-4000-8000-000000000002', carrier: 'epost', trackingNumber: 'XT10000002' }];
const LABEL = '우체국택배 XT10000001';
function all(node: ReactNode): Element[] { return Array.isArray(node) ? node.flatMap(all) : isValidElement(node) ? [node as Element, ...all((node.props as { children?: ReactNode }).children)] : []; }
function text(node: ReactNode): string { return Array.isArray(node) ? node.map(text).join('') : isValidElement(node) ? text((node.props as { children?: ReactNode }).children) : typeof node === 'string' || typeof node === 'number' ? String(node) : ''; }
function reset(name: string) { hooks.control.current = name; const own = hooks.store(); own.index = 0; own.refIndex = 0; }
function panel() { reset('panel'); return ShipmentExtraTrackingsPanel({ shipmentId: 's', reference: '2026111230000001', carriers, defaultCarrier: 'epost', extras }) as Element; }
/** 줄마다 하나씩 있는 지우기 버튼 부품(RemoveButton)을 찾아 그 부품만 따로 그린다. */
function removeButton(index = 0) {
  const element = all(panel()).filter(node => typeof node.type === 'function' && (node.type as { name: string }).name === 'RemoveButton')[index];
  hooks.control.current = `remove-${index}`;
  const render = () => { reset(`remove-${index}`); return (element.type as (props: unknown) => ReactElement)(element.props); };
  return { render, button: () => all(render()).find(node => node.type === Button)!, alert: () => all(render()).find(node => node.props.role === 'alert') };
}
async function settle() { for (let n = 0; n < 30; n++) await Promise.resolve(); await Promise.all(hooks.control.work); }

let requests: AdminConfirmRequest[] = [], order: string[] = [], answer = true, restore = () => {};
beforeEach(() => {
  for (const key of Object.keys(hooks.stores)) delete hooks.stores[key];
  hooks.control.current = 'panel'; hooks.control.work = []; hooks.control.pending = false; vi.clearAllMocks(); requests = []; order = []; answer = true;
  restore = setAdminConfirmHandler(async request => { requests.push(request); order.push('confirm'); return answer; });
  mocks.remove.mockImplementation(async () => { order.push('remove'); return { ok: true, message: '추가 운송장을 지웠습니다. 고객 주문 상세에서도 빠졌습니다.' }; });
});
afterEach(() => { restore(); });

it('줄마다 지우기 버튼 하나가 있고, 글을 받는 칸은 어디에도 없다', () => {
  const tree = panel();
  expect(all(tree).filter(node => typeof node.type === 'function' && (node.type as { name: string }).name === 'RemoveButton')).toHaveLength(2);
  expect(all(tree).some(node => node.type === Textarea && node.props.name === 'reason')).toBe(false);
  expect(all(tree).filter(node => node.type === Textarea)).toHaveLength(0);
  const remove = removeButton();
  expect(remove.button().props['aria-label']).toBe(`추가 운송장 ${LABEL} 지우기`);
  expect(text(remove.render())).toBe('지우기');
});

it('누르면 확인창이 먼저 뜨고, 확인하면 사유 없이 그 번호만 지운다', async () => {
  const remove = removeButton();
  remove.button().props.onClick?.(); await settle();
  expect(order).toEqual(['confirm', 'remove']);
  expect(requests[0]).toMatchObject({ title: '추가 운송장을 지울까요?', confirmLabel: '추가 운송장 지우기', cancelLabel: '돌아가기', destructive: true });
  expect(requests[0].message).toContain(`배송 건 2026111230000001의 추가 운송장 ${LABEL}을 지웁니다.`);
  const form = mocks.remove.mock.calls[0][0] as FormData;
  expect(form.get('extraTrackingId')).toBe(extras[0].id);
  expect(form.get('operationId')).toMatch(/^[0-9a-f-]{36}$/);
  expect([...form.keys()].sort()).toEqual(['extraTrackingId', 'operationId']);
});

it('확인창에서 돌아가면 지우지 않고 버튼은 그대로 눌 수 있다', async () => {
  answer = false;
  const remove = removeButton();
  remove.button().props.onClick?.(); await settle();
  expect(requests).toHaveLength(1); expect(mocks.remove).not.toHaveBeenCalled(); expect(remove.alert()).toBeUndefined();
  expect(remove.button().props.disabled).toBe(false);
});

it('지우지 못했으면 그 줄에 이유를 보이고, 다시 누르면 같은 작업 번호로 보낸다', async () => {
  mocks.remove.mockReset().mockResolvedValueOnce({ ok: false, error: '이미 지워진 추가 운송장입니다. 화면을 새로고침해주세요.' }).mockResolvedValueOnce({ ok: true, message: '추가 운송장을 지웠습니다.' });
  const remove = removeButton();
  remove.button().props.onClick?.(); await settle();
  expect(text(remove.alert())).toBe('이미 지워진 추가 운송장입니다. 화면을 새로고침해주세요.');
  remove.button().props.onClick?.(); await settle();
  expect(requests).toHaveLength(2);
  const [first, second] = mocks.remove.mock.calls.map(call => (call[0] as FormData).get('operationId'));
  expect(second).toBe(first);
  expect(remove.alert()).toBeUndefined();
});

it('처리 중에는 버튼이 잠기고 이름이 바뀐다', () => {
  hooks.control.pending = true;
  const remove = removeButton();
  expect(remove.button().props.disabled).toBe(true); expect(text(remove.render())).toBe('지우는 중…');
});
