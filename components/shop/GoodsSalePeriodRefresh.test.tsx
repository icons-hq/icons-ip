import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/* 훅 몇 개만 흉내 내는 작은 렌더러: 부품마다 ref·effect를 기억하고, 의존값이 바뀐 effect만 정리 후 다시 실행한다. */
type Mounted = { refs: { current: unknown }[]; effects: ({ deps?: readonly unknown[]; cleanup?: (() => void) | void } | undefined)[]; pending: boolean };
const mock = vi.hoisted(() => ({
  refresh: vi.fn(), mounted: null as Mounted | null, ref: 0, effect: 0, queue: [] as (() => void)[],
  router: null as { refresh: () => void } | null, startTransition: (action: () => void) => action(),
}));
vi.mock('react', async () => ({ ...await vi.importActual<typeof import('react')>('react'),
  useRef: (initial: unknown) => (mock.mounted!.refs[mock.ref++] ??= { current: initial }),
  useTransition: () => [mock.mounted!.pending, mock.startTransition],
  useEffect: (effect: () => (() => void) | void, deps?: readonly unknown[]) => {
    const mounted = mock.mounted!; const index = mock.effect++; const previous = mounted.effects[index];
    if (previous?.deps && deps && deps.length === previous.deps.length && deps.every((dep, i) => Object.is(dep, previous.deps![i]))) return;
    mock.queue.push(() => { previous?.cleanup?.(); mounted.effects[index] = { deps, cleanup: effect() }; });
  },
}));
vi.mock('next/navigation', () => ({ useRouter: () => (mock.router ??= { refresh: mock.refresh }) }));
import { ScheduledHomeRefresh } from '@/components/home/ScheduledHomeRefresh';
import { GoodsSalePeriodRefresh } from './GoodsSalePeriodRefresh';
import { ProductDetailRefresh } from './ProductDetailRefresh';

function render<Props>(component: (props: Props) => unknown, props: Props, mounted: Mounted = { refs: [], effects: [], pending: false }) {
  mock.mounted = mounted; mock.ref = 0; mock.effect = 0; mock.queue = [];
  component(props);
  mock.queue.forEach(run => run()); mock.mounted = null;
  return mounted;
}
/** router.refresh()를 감싼 전환이 진행 중(true)이거나 끝났음(false)을 부품에 다시 그려 알린다. */
function setPending<Props>(component: (props: Props) => unknown, props: Props, mounted: Mounted, pending: boolean) { mounted.pending = pending; render(component, props, mounted); }
const unmount = (mounted: Mounted) => mounted.effects.forEach(effect => effect?.cleanup?.());

const period = (nextChangeAt: string) => ({ state: 'scheduled' as const, startsAt: nextChangeAt, endsAt: '2026-10-16T00:00:00Z', calculatedAt: '2026-10-13T00:00:00Z', nextChangeAt });
const AT = '2026-10-13T00:00:01Z';
let listeners: Record<string, Set<() => void>>;
const emit = (type: string) => listeners[type]?.forEach(listener => listener());
beforeEach(() => { vi.clearAllMocks(); vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-13T00:00:00Z')); listeners = {};
  const target = { addEventListener: (type: string, listener: () => void) => { (listeners[type] ??= new Set()).add(listener); }, removeEventListener: (type: string, listener: () => void) => { listeners[type]?.delete(listener); } };
  vi.stubGlobal('window', target); vi.stubGlobal('document', { ...target, visibilityState: 'visible' });
  /* 지연 비율 0(경계 + 0.05초), 다시 확인 간격 0.5초. */
  vi.spyOn(Math, 'random').mockReturnValue(0);
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('sale period refresh boundaries', () => {
  it('chooses one earliest instant across a complete screen, without requiring stock options', () => {
    const tree = GoodsSalePeriodRefresh({ goods: [{ salePeriod: period('2026-10-14T10:00:00+09:00') }, {}, { salePeriod: period('2026-10-14T00:00:00Z') }] });
    expect(tree?.props.nextChangeAt).toBe('2026-10-14T00:00:00.000Z'); expect(GoodsSalePeriodRefresh({ goods: [{}] })).toBeNull();
  });
  it('refreshes server props once at the boundary and cleans the timer/listeners', () => {
    const mounted = render(ProductDetailRefresh, { nextChangeAt: AT });
    vi.advanceTimersByTime(999); expect(mock.refresh).not.toHaveBeenCalled(); vi.advanceTimersByTime(51); expect(mock.refresh).toHaveBeenCalledOnce();
    emit('focus'); emit('visibilitychange'); vi.advanceTimersByTime(60_000); expect(mock.refresh).toHaveBeenCalledOnce();
    unmount(mounted); expect(vi.getTimerCount()).toBe(0); expect(listeners.focus.size).toBe(0); expect(listeners.visibilitychange.size).toBe(0);
  });
  it('waits for visibility and can refresh a client-fetched collection instead of stale server props', () => {
    Object.assign(document, { visibilityState: 'hidden' }); const reload = vi.fn();
    const mounted = render(ProductDetailRefresh, { nextChangeAt: AT, onRefresh: reload });
    vi.advanceTimersByTime(1100); expect(reload).not.toHaveBeenCalled(); Object.assign(document, { visibilityState: 'visible' }); emit('visibilitychange'); expect(reload).toHaveBeenCalledOnce(); expect(mock.refresh).not.toHaveBeenCalled();
    /* 클라이언트가 읽는 목록은 끝남을 알 수 없어 한 번만 읽는다. */
    setPending(ProductDetailRefresh, { nextChangeAt: AT, onRefresh: reload }, mounted, true); setPending(ProductDetailRefresh, { nextChangeAt: AT, onRefresh: reload }, mounted, false);
    vi.advanceTimersByTime(60_000); expect(reload).toHaveBeenCalledOnce(); unmount(mounted);
  });
  it('흩뿌리는 폭: 기본은 5초, 상세 본문(purchase)은 1.5초', () => {
    vi.mocked(Math.random).mockReturnValue(0.5);
    const list = render(ProductDetailRefresh, { nextChangeAt: AT });
    vi.advanceTimersByTime(1000 + 50 + 2500 - 1); expect(mock.refresh).not.toHaveBeenCalled(); vi.advanceTimersByTime(1); expect(mock.refresh).toHaveBeenCalledOnce(); unmount(list);
    vi.setSystemTime(new Date('2026-10-13T00:00:00Z')); mock.refresh.mockClear();
    const detail = render(ProductDetailRefresh, { nextChangeAt: AT, spread: 'purchase' as const });
    vi.advanceTimersByTime(1000 + 50 + 750 - 1); expect(mock.refresh).not.toHaveBeenCalled(); vi.advanceTimersByTime(1); expect(mock.refresh).toHaveBeenCalledOnce(); unmount(detail);
  });
  it('새로고침이 화면에 반영된 뒤에도 같은 경계가 그대로면 다시 읽고, 경계가 바뀌면 멈춘다 (T9-F11)', () => {
    const props = { nextChangeAt: AT }; const mounted = render(ProductDetailRefresh, props);
    vi.advanceTimersByTime(1050); expect(mock.refresh).toHaveBeenCalledTimes(1);
    /* 응답을 기다리는 동안에는 겹쳐 보내지 않는다. */
    setPending(ProductDetailRefresh, props, mounted, true); vi.advanceTimersByTime(5_000); expect(mock.refresh).toHaveBeenCalledTimes(1);
    /* 응답이 반영됐는데 같은 경계다(서버 시계로는 아직 전) → 0.5초 뒤 다시. */
    setPending(ProductDetailRefresh, props, mounted, false); vi.advanceTimersByTime(499); expect(mock.refresh).toHaveBeenCalledTimes(1); vi.advanceTimersByTime(1); expect(mock.refresh).toHaveBeenCalledTimes(2);
    /* 이번 응답은 다음 경계를 실어 왔다 → 옛 경계의 다시 확인은 끝난다. */
    mounted.pending = true; render(ProductDetailRefresh, props, mounted);
    mounted.pending = false; render(ProductDetailRefresh, { nextChangeAt: '2026-10-16T00:00:00Z' }, mounted);
    vi.advanceTimersByTime(60_000); expect(mock.refresh).toHaveBeenCalledTimes(2);
    unmount(mounted); expect(vi.getTimerCount()).toBe(0);
  });
  it('recheck={false}(새로고침으로 바뀌지 않는 경계)는 응답이 반영돼도 다시 읽지 않는다', () => {
    const props = { nextChangeAt: AT, recheck: false }; const mounted = render(ProductDetailRefresh, props);
    vi.advanceTimersByTime(1050); setPending(ProductDetailRefresh, props, mounted, true); setPending(ProductDetailRefresh, props, mounted, false);
    vi.advanceTimersByTime(60_000); expect(mock.refresh).toHaveBeenCalledTimes(1); unmount(mounted);
  });
  it('한 화면의 경계 부품이 여럿이어도 같은 경계에는 한 번만 새로 읽는다', () => {
    const goods = render(ProductDetailRefresh, { nextChangeAt: AT }); const stories = render(ScheduledHomeRefresh, { at: AT });
    const savings = render(ProductDetailRefresh, { nextChangeAt: '2026-10-13T09:00:01+09:00', recheck: false });
    vi.advanceTimersByTime(60_000); expect(mock.refresh).toHaveBeenCalledTimes(1);
    [goods, stories, savings].forEach(unmount); expect(vi.getTimerCount()).toBe(0);
  });
  it('경계가 없거나 읽을 수 없으면 아무 일정도 걸지 않는다', () => {
    const none = render(ProductDetailRefresh, { nextChangeAt: null }); const broken = render(ScheduledHomeRefresh, { at: 'not-a-date' });
    expect(vi.getTimerCount()).toBe(0); expect(listeners.focus).toBeUndefined(); unmount(none); unmount(broken);
  });
});
