import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const hooks = vi.hoisted(() => ({ values: [] as unknown[], index: 0, effects: new Map<number, { deps: unknown[]; cleanup?: () => void }>(), jobs: [] as (() => void)[] }));
const mocks = vi.hoisted(() => ({ fetch: vi.fn(), click: vi.fn(), append: vi.fn(), remove: vi.fn(), createUrl: vi.fn(), revokeUrl: vi.fn(),
  auth: null as null | ((event: string, session: { user: { id: string }; access_token: string } | null) => void) }));
vi.mock('react', async () => {
  const effect = (run: () => void | (() => void), deps: unknown[]) => {
    const index = hooks.index++, previous = hooks.effects.get(index);
    if (!previous || deps.length !== previous.deps.length || deps.some((dep, position) => dep !== previous.deps[position])) {
      hooks.effects.set(index, { deps, cleanup: previous?.cleanup });
      hooks.jobs.push(() => { previous?.cleanup?.(); hooks.effects.get(index)!.cleanup = run() || undefined; });
    }
  };
  return { ...await vi.importActual<typeof import('react')>('react'), useId: () => 'review-export-hint',
    useState: (initial: unknown) => { const index = hooks.index++; if (!(index in hooks.values)) hooks.values[index] = typeof initial === 'function' ? initial() : initial;
      return [hooks.values[index], (value: unknown) => { hooks.values[index] = typeof value === 'function' ? value(hooks.values[index]) : value; }]; },
    useRef: (initial: unknown) => { const index = hooks.index++; return hooks.values[index] ??= { current: initial }; },
    useMemo: (create: () => unknown, deps: unknown[]) => { const index = hooks.index++, previous = hooks.values[index] as { value: unknown; deps: unknown[] } | undefined;
      if (!previous || deps.length !== previous.deps.length || deps.some((dep, position) => dep !== previous.deps[position])) hooks.values[index] = { value: create(), deps };
      return (hooks.values[index] as { value: unknown }).value; },
    useEffect: effect, useLayoutEffect: effect, useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get(),
  };
});
vi.mock('@/lib/supabase/client', () => ({ createClient: () => ({ auth: { onAuthStateChange: (callback: typeof mocks.auth) => {
  mocks.auth = callback; return { data: { subscription: { unsubscribe() {} } } };
} } }) }));
import { Button } from '@/components/admin/kit/ui/button';
import { WorkbookDownloadButton, type WorkbookRequestScope } from './WorkbookDownloadButton';
import { ReviewExportDownloadButton } from './ReviewExportDownloadButton';
import { INQUIRY_DRAFT_SIGN_OUT_EVENT } from '@/lib/admin/inquiry-draft-lifecycle';
import { reviewExportId as id } from '@/test/fixtures/review-export';

type Element = ReactElement<Record<string, unknown>>;
const nodes = (node: ReactNode): Element[] => Children.toArray(node).flatMap(value => isValidElement<Record<string, unknown>>(value)
  ? [value, ...nodes(value.props.children as ReactNode)] : []);
const text = (node: ReactNode): string => Children.toArray(node).map(value => isValidElement<Record<string, unknown>>(value) ? text(value.props.children as ReactNode) : String(value)).join('');
const runEffects = () => { for (const job of hooks.jobs.splice(0)) job(); };
const unmount = () => { for (const effect of hooks.effects.values()) effect.cleanup?.(); hooks.effects.clear(); };
/** setTimeout만 가짜라 setImmediate는 진짜다 — 누른 뒤 요청·blob 읽기·다운로드까지 이어지는 비동기 사슬이 끝나길 기다린다. */
const settle = async () => { for (let turn = 0; turn < 5; turn++) await new Promise<void>(resolve => setImmediate(resolve)); };
let valid = true;
const scope: WorkbookRequestScope = { capture: () => valid ? () => valid : null };
function renderShared(requestScope: WorkbookRequestScope | undefined = scope) {
  hooks.index = 0; const result = nodes(WorkbookDownloadButton({ href: '/api/admin/reviews/export?sort=helpful_desc', label: '엑셀 다운로드', requestScope }));
  runEffects(); return result;
}
/** 리뷰 버튼처럼 비밀번호 없이 쓰는 버튼의 누르기 핸들러(같은 렌더의 핸들러를 두 번 부르면 재렌더 전 연속 클릭이 된다). */
const handler = (requestScope: WorkbookRequestScope | undefined = scope) => renderShared(requestScope)
  .find(node => node.type === Button && node.props.size === 'sm')!.props.onClick as () => void;
function response() {
  return new Response('workbook', { headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'x-icons-export-encryption': 'none', 'x-icons-export-rows': '101', 'content-disposition': 'attachment; filename="icons-reviews.xlsx"' } });
}
beforeEach(() => {
  hooks.values = []; hooks.effects.clear(); hooks.jobs = []; hooks.index = 0; valid = true;
  vi.clearAllMocks(); vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  mocks.fetch.mockReset(); mocks.fetch.mockImplementation(async () => response()); mocks.createUrl.mockReturnValue('blob:review-export');
  vi.stubGlobal('fetch', mocks.fetch); vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('document', { body: { append: mocks.append }, createElement: () => ({ href: '', download: '', click: mocks.click, remove: mocks.remove }) });
  vi.spyOn(URL, 'createObjectURL').mockImplementation(mocks.createUrl); vi.spyOn(URL, 'revokeObjectURL').mockImplementation(mocks.revokeUrl);
});
afterEach(() => { unmount(); vi.runOnlyPendingTimers(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/* 리뷰 파일에는 계좌번호가 없다(2026-12-02 "계좌 파일만 유지") — 누르는 즉시 받고, 계정·세션·조건이 바뀌면 늦게 온 결과를 버린다. */
describe('리뷰에만 적용한 엑셀 다운로드 lifetime', () => {
  it('누르는 즉시 비밀번호 창 없이 빈 JSON을 POST하고 검증된 파일 한 건만 다운로드한다', async () => {
    handler()();
    expect(renderShared().some(node => node.type === 'form' || node.props.title === '엑셀 비밀번호 설정')).toBe(false);
    expect(mocks.fetch).toHaveBeenCalledOnce();
    expect(mocks.fetch.mock.calls[0][0]).toBe('/api/admin/reviews/export?sort=helpful_desc');
    expect(mocks.fetch.mock.calls[0][1]).toMatchObject({ method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: '{}', signal: expect.any(AbortSignal) });
    await settle();
    expect(mocks.click).toHaveBeenCalledOnce(); expect(mocks.createUrl).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1000); expect(mocks.revokeUrl).toHaveBeenCalledWith('blob:review-export');
    expect(renderShared().filter(node => node.props.role === 'status').map(node => text(node))).toEqual(['엑셀 101행을 내려받았습니다.']);
  });
  it('암호화 응답은 리뷰 파일로 받지 않는다 — 비밀번호 없는 파일만 내려받는다', async () => {
    mocks.fetch.mockImplementation(async () => new Response('encrypted', { headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'x-icons-export-encryption': 'ECMA-376-Agile' } }));
    handler()(); await settle();
    expect(mocks.createUrl).not.toHaveBeenCalled(); expect(mocks.click).not.toHaveBeenCalled();
    expect(renderShared().some(node => node.props.role === 'alert')).toBe(true);
  });
  it('React 재렌더 전에 연속으로 눌러도 요청은 한 번이다', async () => {
    let finish!: (value: Response) => void; mocks.fetch.mockReturnValue(new Promise(done => { finish = done; }));
    const press = handler(); press(); press();
    expect(mocks.fetch).toHaveBeenCalledOnce(); finish(response()); await settle(); expect(mocks.click).toHaveBeenCalledOnce();
  });
  it('범위를 잡지 못하면(계정 전환 중) 요청하지 않는다', async () => {
    valid = false; handler()(); await settle();
    expect(mocks.fetch).not.toHaveBeenCalled(); expect(mocks.click).not.toHaveBeenCalled();
    expect(renderShared().find(node => node.type === Button && node.props.size === 'sm')!.props.disabled).toBe(false);
  });
  it('계정/세션/조건 범위가 바뀐 뒤 도착한 fetch 결과는 읽지도 않고 폐기한다', async () => {
    let finish!: (value: Response) => void; mocks.fetch.mockReturnValue(new Promise(done => { finish = done; }));
    const late = response(), blob = vi.spyOn(late, 'blob');
    handler()(); valid = false; finish(late); await settle();
    expect(blob).not.toHaveBeenCalled(); expect(mocks.createUrl).not.toHaveBeenCalled(); expect(mocks.click).not.toHaveBeenCalled();
  });
  it('blob 읽기 도중 범위가 바뀌어도 다운로드를 만들지 않는다', async () => {
    let finish!: (value: Blob) => void; const result = response(); vi.spyOn(result, 'blob').mockReturnValue(new Promise(done => { finish = done; })); mocks.fetch.mockResolvedValue(result);
    handler()(); await settle(); valid = false; finish(new Blob(['workbook'])); await settle();
    expect(mocks.createUrl).not.toHaveBeenCalled(); expect(mocks.click).not.toHaveBeenCalled();
  });
  it('언마운트는 현재 AbortController를 중단하고 늦은 응답을 폐기한다', async () => {
    let finish!: (value: Response) => void; mocks.fetch.mockReturnValue(new Promise(done => { finish = done; }));
    handler()(); const signal = mocks.fetch.mock.calls[0][1].signal as AbortSignal; unmount();
    expect(signal.aborted).toBe(true); finish(response()); await settle(); expect(mocks.click).not.toHaveBeenCalled();
  });
  it('scope를 사용하지 않는 기존 버튼은 중단 신호 없이 같은 POST 계약을 유지한다', async () => {
    // Explicitly pass no scope; the review wrapper is the only opt-in caller.
    hooks.index = 0; const first = nodes(WorkbookDownloadButton({ href: '/api/admin/gifts/export', label: '엑셀 다운로드' })); runEffects();
    (first.find(node => node.type === Button && node.props.size === 'sm')!.props.onClick as () => void)(); await settle();
    expect(mocks.fetch.mock.calls[0][0]).toBe('/api/admin/gifts/export'); expect(mocks.fetch.mock.calls[0][1]).toMatchObject({ method: 'POST', body: '{}' });
    expect(mocks.fetch.mock.calls[0][1].signal).toBeUndefined(); expect(mocks.click).toHaveBeenCalledOnce();
  });
});

function renderWrapper(accountId = id(10), href = '/api/admin/reviews/export?sort=recent') {
  hooks.index = 0; const result = nodes(ReviewExportDownloadButton({ accountId, href, total: 101 })); runEffects(); return result;
}
function authenticate(actor = id(10), session = id(20)) {
  mocks.auth?.('SIGNED_IN', { user: { id: actor }, access_token: `x.${Buffer.from(JSON.stringify({ session_id: session })).toString('base64url')}.x` });
}
function downloadNode() { return renderWrapper().find(node => node.type === WorkbookDownloadButton)!; }
describe('리뷰 화면·세션 범위', () => {
  it('세션 확인 전 비활성화하고 전체101건/상한 안내를 보여준다', () => {
    const first = renderWrapper(); expect(first.find(node => node.type === WorkbookDownloadButton)!.props.disabled).toBe(true);
    expect(first.some(node => text(node).includes('전체 101건 · 최대 10,000건'))).toBe(true);
    authenticate(); expect(downloadNode().props.disabled).toBe(false);
  });
  it('리뷰 버튼은 비밀번호를 묻지 않고(password 없음) 계정·세션 범위를 요청마다 잡는다', () => {
    renderWrapper(); authenticate(); const node = downloadNode();
    expect(node.props).toMatchObject({ href: '/api/admin/reviews/export?sort=recent', label: '엑셀 다운로드', describedBy: 'review-export-hint' });
    expect(node.props.password).toBeFalsy(); expect(typeof (node.props.requestScope as WorkbookRequestScope).capture).toBe('function');
  });
  it.each(['account', 'session', 'signout'])('%s 변경은 캡처한 응답을 무효화하고 버튼을 막는다', kind => {
    renderWrapper(); authenticate(); const old = downloadNode(), check = (old.props.requestScope as WorkbookRequestScope).capture()!; expect(check()).toBe(true);
    if (kind === 'account') authenticate(id(11)); else if (kind === 'session') authenticate(id(10), id(21)); else window.dispatchEvent(new Event(INQUIRY_DRAFT_SIGN_OUT_EVENT));
    expect(check()).toBe(false); expect(downloadNode().props.disabled).toBe(true);
  });
  it('새 필터 렌더는 이전 응답 범위를 무효화하고 새 버튼으로 다시 받는다', () => {
    renderWrapper(); authenticate(); const old = downloadNode(), check = (old.props.requestScope as WorkbookRequestScope).capture()!;
    const next = renderWrapper(id(10), '/api/admin/reviews/export?sort=helpful_desc').find(node => node.type === WorkbookDownloadButton)!;
    expect(check()).toBe(false); expect(next.key).not.toBe(old.key); expect(next.props.disabled).toBe(false);
  });
});
