import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const hooks = vi.hoisted(() => ({ state: [] as unknown[], index: 0, refs: [] as { current: unknown }[], refIndex: 0, effects: [] as (() => void | (() => void))[] }));
const mocks = vi.hoisted(() => ({ change: vi.fn(), read: vi.fn(), refresh: vi.fn(), close: vi.fn(), apply: true }));
/* useEffect는 실행하지 않고 모아 둔다(열자마자 읽는 일은 따로 시험하지 않는다 — 읽은 결과를 상태로 채워 둔다). */
vi.mock('react', async () => ({ ...await vi.importActual<typeof import('react')>('react'), useEffect: (effect: () => void | (() => void)) => { hooks.effects.push(effect); },
  useRef: (initial: unknown) => { const index = hooks.refIndex++; hooks.refs[index] ??= { current: initial }; return hooks.refs[index]; },
  useState: (initial: unknown) => { const index = hooks.index++; if (!(index in hooks.state)) hooks.state[index] = initial;
    return [hooks.state[index], (next: unknown) => { hooks.state[index] = typeof next === 'function' ? next(hooks.state[index]) : next; }]; },
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock('@/app/admin/shipment-pack-actions', () => ({ changeShipmentPackAction: mocks.change, readShipmentPacksAction: mocks.read }));
vi.mock('@/components/claim-contact/ClaimContactSession', () => ({ ClaimContactSession: function ClaimContactSession() { return null; } }));
import { ShipmentPackPanel } from './ShipmentPackPanel';
import { Button } from '@/components/admin/kit/ui/button';
import { Input } from '@/components/admin/kit/ui/input';
import { setAdminConfirmHandler, type AdminConfirmRequest } from '@/lib/admin/confirm';
import { SAVE_CHECK_LABEL, SAVE_UNKNOWN_MESSAGE } from '@/lib/admin/goods-template-save';
import type { ShipmentPackDocument, ShipmentPackRow } from '@/lib/admin/shipment-packs';

/*
 * 합포장 묶기·풀기의 이유 칸을 없앴다(2026-11-27). 그 글이 지켜 주던 자리를 확인창 한 번이 지킨다 — 이 시험은 그 순서를 못 박는다:
 * 확인창이 먼저, 취소하면 아무것도 보내지 않고, 확인하면 이유 없이 보내며, 결과를 모르는 요청의 재확인은 다시 묻지 않는다.
 */
type Element = ReactElement<{ children?: ReactNode; disabled?: boolean; type?: string; onClick?: () => void; onSubmit?: (event: unknown) => void }>;
const SHIPMENT = (n: number) => `60000000-0000-4000-8000-00000000000${n}`;
const ORDER = (n: number) => `50000000-0000-4000-8000-00000000000${n}`;
const IDS = [SHIPMENT(1), SHIPMENT(2)];
const VERSION = 'a'.repeat(64);
const identity = { actorId: '10000000-0000-4000-8000-000000000001', sessionId: '10000000-0000-4000-8000-000000000002' };
const row = (n: number, overrides: Partial<ShipmentPackRow> = {}): ShipmentPackRow => ({ id: SHIPMENT(n), orderId: ORDER(n), orderNumber: `202611121000000${n}`, shipmentNumber: `202611123000000${n}`,
  originName: '김포', buyerName: '구매자', recipientName: '수령인', status: 'ready', exportedAt: null, updatedAt: '2026-11-20T00:00:00Z', shippingFee: 3000, collectFee: 0, ready: true, pack: null, ...overrides });
const creatable: ShipmentPackDocument = { version: VERSION, canCreate: true, rows: [row(1), row(2)] };
const pack = { id: '70000000-0000-4000-8000-000000000001', revision: 1, count: 2, shipmentIds: IDS, collectFee: 0, canRelease: true };
const releasable: ShipmentPackDocument = { version: 'b'.repeat(64), canCreate: false, rows: [row(1, { pack }), row(2, { pack })] };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function all(node: ReactNode): Element[] { return Array.isArray(node) ? node.flatMap(all) : isValidElement(node) ? [node as Element, ...all((node.props as { children?: ReactNode }).children)] : []; }
function text(node: ReactNode): string { return Array.isArray(node) ? node.map(text).join('') : isValidElement(node) ? text((node.props as { children?: ReactNode }).children) : typeof node === 'string' || typeof node === 'number' ? String(node) : ''; }
/** ShipmentPackPanel → ClaimContactSession의 렌더 함수 → Panel 순으로 풀어 Panel의 요소 트리를 얻는다. */
function render() {
  hooks.index = 0; hooks.refIndex = 0; hooks.effects = [];
  const shell = ShipmentPackPanel({ actorId: identity.actorId, ids: IDS, onClose: mocks.close }) as ReactElement<{ children: (identity: unknown, scope: unknown) => ReactElement }>;
  const scope = { capture: () => ({}), canApply: () => mocks.apply };
  const panel = shell.props.children(identity, scope);
  return (panel.type as (props: unknown) => ReactElement)(panel.props);
}
const button = (label: string) => all(render()).find(element => element.type === Button && text(element) === label);
async function settle() { for (let n = 0; n < 30; n++) await Promise.resolve(); }
async function submit() { all(render()).find(element => element.type === 'form')!.props.onSubmit?.({ preventDefault: () => {} }); await settle(); }
function open(document: ShipmentPackDocument) { hooks.state[0] = document; hooks.state[1] = false; }

let requests: AdminConfirmRequest[] = [], order: string[] = [], answer: boolean | Promise<boolean> = true, restore = () => {};
beforeEach(() => {
  hooks.state = []; hooks.refs = []; hooks.effects = []; vi.clearAllMocks(); mocks.apply = true; requests = []; order = []; answer = true;
  restore = setAdminConfirmHandler(async request => { requests.push(request); order.push('confirm'); return answer; });
  mocks.change.mockImplementation(async () => { order.push('change'); return { document: { ...creatable, canCreate: false, rows: creatable.rows.map(item => ({ ...item, pack })) } }; });
});
afterEach(() => { restore(); });

it('묶기: 이유 칸이 없고 [합포장하기]를 바로 누를 수 있다', () => {
  open(creatable);
  const tree = render();
  expect(all(tree).some(element => element.type === Input)).toBe(false);
  expect(all(tree).some(element => element.type === 'fieldset')).toBe(false);
  expect(text(tree)).not.toContain('이유');
  expect(button('합포장하기')?.props.disabled).toBe(false);
});

it('묶기: 확인창이 먼저 뜨고, 확인하면 이유 없이 같은 미리보기 버전으로 보낸다', async () => {
  open(creatable);
  await submit();
  expect(order).toEqual(['confirm', 'change']);
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({ title: '배송 건 2건을 합포장할까요?', confirmLabel: '합포장하기', cancelLabel: '돌아가기' });
  expect(requests[0].message).toContain('묶을 배송 건: 2026111230000001, 2026111230000002');
  expect(mocks.change).toHaveBeenCalledOnce();
  const call = mocks.change.mock.calls[0];
  expect(call).toHaveLength(5);
  expect(call.slice(0, 3)).toEqual([IDS, 'create', VERSION]);
  expect(call[3]).toMatch(uuid); expect(call[4]).toBe(identity);
  expect(mocks.refresh).toHaveBeenCalledOnce();
  expect(text(render())).toContain('합포장했습니다.');
});

it('묶기: 확인창에서 돌아가면 아무것도 보내지 않고, 다시 누르면 다시 묻는다', async () => {
  open(creatable); answer = false;
  await submit();
  expect(requests).toHaveLength(1); expect(mocks.change).not.toHaveBeenCalled(); expect(mocks.refresh).not.toHaveBeenCalled();
  expect(button('합포장하기')?.props.disabled).toBe(false);
  await submit();
  expect(requests).toHaveLength(2); expect(mocks.change).not.toHaveBeenCalled();
});

it('풀기: 풀 배송 건과 결과를 말하는 확인창을 거쳐 이유 없이 푼다', async () => {
  open(releasable);
  expect(button('합포장 해제')?.props.disabled).toBe(false);
  await submit();
  expect(order).toEqual(['confirm', 'change']);
  expect(requests[0]).toMatchObject({ title: '합포장을 해제할까요?', confirmLabel: '합포장 해제' });
  expect(requests[0].message).toContain('풀 배송 건: 2026111230000001, 2026111230000002');
  expect(mocks.change.mock.calls[0].slice(0, 3)).toEqual([IDS, 'release', releasable.version]); expect(mocks.change.mock.calls[0]).toHaveLength(5);
});

it('결과를 모르면 [저장됐는지 확인]으로 같은 요청을 다시 보내되, 같은 일을 다시 묻지 않는다', async () => {
  open(creatable);
  mocks.change.mockReset().mockResolvedValueOnce({ error: 'response lost', uncertain: true }).mockResolvedValueOnce({ document: { ...creatable, canCreate: false, rows: creatable.rows.map(item => ({ ...item, pack })) } });
  await submit();
  expect(requests).toHaveLength(1);
  expect(text(render())).toContain(SAVE_UNKNOWN_MESSAGE);
  expect(button(SAVE_CHECK_LABEL)?.props.disabled).toBe(false);
  expect(button('닫기')?.props.disabled).toBe(true);
  await submit();
  expect(requests).toHaveLength(1);
  expect(mocks.change).toHaveBeenCalledTimes(2);
  const [first, second] = mocks.change.mock.calls;
  expect(second).toEqual(first);
  expect(text(render())).toContain('합포장했습니다.');
});

it('확인창이 떠 있는 동안 같은 버튼을 다시 눌러도 확인창과 처리가 겹치지 않는다', async () => {
  open(creatable);
  let resolve!: (value: boolean) => void; answer = new Promise<boolean>(done => { resolve = done; });
  const first = submit(); await settle();
  all(render()).find(element => element.type === 'form')!.props.onSubmit?.({ preventDefault: () => {} }); await settle();
  expect(requests).toHaveLength(1); expect(mocks.change).not.toHaveBeenCalled();
  resolve(true); await first; await settle();
  expect(mocks.change).toHaveBeenCalledOnce();
});

it('확인창이 떠 있는 사이 로그인이 바뀌었으면 보내지 않는다', async () => {
  open(creatable);
  answer = true;
  restore(); restore = setAdminConfirmHandler(async request => { requests.push(request); mocks.apply = false; return true; });
  await submit();
  expect(requests).toHaveLength(1); expect(mocks.change).not.toHaveBeenCalled();
});

it('확인창을 띄우지 못하면 보내지 않고, 버튼은 다시 누를 수 있다', async () => {
  open(creatable);
  restore(); restore = setAdminConfirmHandler(async () => { throw new Error('host failed'); });
  await submit();
  expect(mocks.change).not.toHaveBeenCalled(); expect(button('합포장하기')?.props.disabled).toBe(false);
  restore(); restore = setAdminConfirmHandler(async request => { requests.push(request); order.push('confirm'); return true; });
  await submit();
  expect(order).toEqual(['confirm', 'change']);
});

it('[닫기]는 적은 글이 없으므로 묻지 않고 바로 닫는다', async () => {
  open(creatable);
  button('닫기')?.props.onClick?.(); await settle();
  expect(mocks.close).toHaveBeenCalledOnce(); expect(requests).toHaveLength(0);
});
