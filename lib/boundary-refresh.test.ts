import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BOUNDARY_RECHECK, BOUNDARY_REFRESH_SPREAD_MS, createBoundaryRefreshHub, type BoundaryRefreshHandle, type BoundaryRefreshRequest } from './boundary-refresh';

/* 판매 시작 12/2 11:00 KST, 화면은 그 1분 전에 열려 있다. */
const BOUNDARY = Date.parse('2026-12-02T02:00:00Z');
const OPENED_AT = BOUNDARY - 60_000;
const GRACE = 50;

let listeners: Record<string, Set<() => void>>;
let visibility: 'visible' | 'hidden';
const emit = (type: string) => listeners[type]?.forEach(listener => listener());
const setHidden = (hidden: boolean) => { visibility = hidden ? 'hidden' : 'visible'; emit('visibilitychange'); };
/** 판매 시작 기준 ms 시각까지 타이머를 흘린다. */
const advanceTo = (afterBoundaryMs: number) => vi.advanceTimersByTime(BOUNDARY + afterBoundaryMs - Date.now());
/** 처음 한 번은 지연 비율, 그 뒤는 다시 확인 간격 비율로 쓰이는 정해진 무작위. */
const randomOf = (jitter: number, recheck = 0) => { let first = true; return () => { if (first) { first = false; return jitter; } return recheck; }; };

type Hub = ReturnType<typeof createBoundaryRefreshHub>;
/** 서버 속성을 읽는 부품 하나: 새로고침 횟수를 세고, 끝남은 시험이 직접 알린다. */
function routerPart(hub: Hub, overrides: Partial<BoundaryRefreshRequest> = {}) {
  const run = vi.fn();
  const handle: BoundaryRefreshHandle = hub.join({ boundary: BOUNDARY, spread: 'browse', channel: 'router', recheck: true, run, ...overrides });
  return { run, ...handle };
}

beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(OPENED_AT); listeners = {}; visibility = 'visible';
  const target = {
    addEventListener: (type: string, listener: () => void) => { (listeners[type] ??= new Set()).add(listener); },
    removeEventListener: (type: string, listener: () => void) => { listeners[type]?.delete(listener); },
  };
  vi.stubGlobal('window', target);
  vi.stubGlobal('document', { ...target, get visibilityState() { return visibility; } });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('경계 새로고침 — 방문자마다 흩뿌린다 (T9-F03)', () => {
  it('경계 + 여유 + 지연 비율 × 폭에 한 번 실행하고, 그 전에는 실행하지 않는다', () => {
    const part = routerPart(createBoundaryRefreshHub({ random: randomOf(0.5) }));
    advanceTo(GRACE + 2_500 - 1); expect(part.run).not.toHaveBeenCalled();
    advanceTo(GRACE + 2_500); expect(part.run).toHaveBeenCalledOnce();
    advanceTo(60_000); expect(part.run).toHaveBeenCalledOnce();
    part.leave();
  });

  it('지연은 화면 종류의 폭 안에 든다: 상세 본문 0~1.5초, 그 밖의 화면 0~5초', () => {
    expect(BOUNDARY_REFRESH_SPREAD_MS).toEqual({ purchase: 1_500, browse: 5_000 });
    for (const [spread, width] of Object.entries(BOUNDARY_REFRESH_SPREAD_MS) as ['purchase' | 'browse', number][]) {
      const firedAt = [0, 0.25, 0.5, 0.75, 0.999].map((jitter) => {
        vi.setSystemTime(OPENED_AT);
        let at: number | null = null;
        const part = routerPart(createBoundaryRefreshHub({ random: randomOf(jitter) }), { spread, run: () => { at = Date.now() - BOUNDARY; } });
        advanceTo(20_000); part.leave();
        return at;
      });
      expect(firedAt).toEqual([0, 0.25, 0.5, 0.75, 0.999].map(jitter => GRACE + Math.round(jitter * width)));
      expect(Math.min(...firedAt.map(Number))).toBe(GRACE);
      expect(Math.max(...firedAt.map(Number))).toBeLessThanOrEqual(GRACE + width);
    }
  });

  it('이미 지난 경계로 화면이 뜨면 0.1초 뒤 한 번 읽는다', () => {
    vi.setSystemTime(BOUNDARY + 60_000);
    const part = routerPart(createBoundaryRefreshHub({ random: randomOf(0.9) }));
    vi.advanceTimersByTime(99); expect(part.run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1); expect(part.run).toHaveBeenCalledOnce();
    part.leave();
  });

  it('타이머 한도(약 24.8일)보다 먼 경계도 제 시각에 실행한다', () => {
    const boundary = OPENED_AT + 40 * 86_400_000;
    const part = routerPart(createBoundaryRefreshHub({ random: randomOf(0) }), { boundary });
    vi.advanceTimersByTime(40 * 86_400_000 + GRACE - 1); expect(part.run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1); expect(part.run).toHaveBeenCalledOnce();
    part.leave();
  });
});

describe('경계 새로고침 — 같은 경계가 그대로면 다시 확인한다 (T9-F11)', () => {
  it('응답이 반영되고(settled) 같은 경계가 남아 있을 때만 0.5~1초 뒤 다시 읽는다', () => {
    const part = routerPart(createBoundaryRefreshHub({ random: randomOf(0, 0.5) }));
    advanceTo(GRACE); expect(part.run).toHaveBeenCalledTimes(1);
    /* 응답이 아직 오지 않았다 — 아무리 기다려도 겹쳐 보내지 않는다. */
    advanceTo(4_000); expect(part.run).toHaveBeenCalledTimes(1);
    part.settled();
    advanceTo(4_000 + 749); expect(part.run).toHaveBeenCalledTimes(1);
    advanceTo(4_000 + 750); expect(part.run).toHaveBeenCalledTimes(2);
    part.leave();
  });

  it('간격은 0.5초에서 1초 사이다', () => {
    for (const [ratio, delay] of [[0, 500], [0.5, 750], [0.9999, 1_000]] as const) {
      vi.setSystemTime(OPENED_AT);
      const part = routerPart(createBoundaryRefreshHub({ random: randomOf(0, ratio) }));
      advanceTo(GRACE); part.settled();
      advanceTo(GRACE + delay - 1); expect(part.run).toHaveBeenCalledTimes(1);
      advanceTo(GRACE + delay); expect(part.run).toHaveBeenCalledTimes(2);
      part.leave();
    }
  });

  it('응답이 경계를 넘겼으면(부품이 떠나면) 다시 읽지 않고 타이머도 남기지 않는다', () => {
    const part = routerPart(createBoundaryRefreshHub({ random: randomOf(0) }));
    advanceTo(GRACE); part.leave(); part.settled();
    expect(vi.getTimerCount()).toBe(0);
    advanceTo(30_000); expect(part.run).toHaveBeenCalledTimes(1);
  });

  it('횟수 상한: 응답이 곧바로 와도 처음 한 번 + 다시 확인 10번에서 멈춘다', () => {
    const part = routerPart(createBoundaryRefreshHub({ random: randomOf(0, 0) }));
    part.run.mockImplementation(() => part.settled());
    advanceTo(60_000);
    expect(part.run).toHaveBeenCalledTimes(1 + BOUNDARY_RECHECK.maxCount);
    expect(vi.getTimerCount()).toBe(0);
    part.leave();
  });

  it('시간 상한: 응답이 느리면 경계 뒤 10초가 지난 뒤로는 다시 읽지 않는다', () => {
    const part = routerPart(createBoundaryRefreshHub({ random: randomOf(0, 0) }));
    /* 응답마다 3초가 걸린다: +0.05 실행 → +3.05 반영 → +3.55 실행 → +6.55 반영 → +7.05 실행 → +10.05 반영(상한 지남). */
    part.run.mockImplementation(() => { setTimeout(() => part.settled(), 3_000); });
    advanceTo(60_000);
    expect(part.run).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
    part.leave();
  });

  it('경계가 10초보다 더 지난 화면은 한 번만 읽는다(기기 시계가 많이 빠르거나 오래 둔 화면)', () => {
    vi.setSystemTime(BOUNDARY + 30_000);
    const part = routerPart(createBoundaryRefreshHub({ random: randomOf(0, 0) }));
    part.run.mockImplementation(() => part.settled());
    vi.advanceTimersByTime(60_000);
    expect(part.run).toHaveBeenCalledTimes(1);
    part.leave();
  });

  it('다시 확인하지 않는 부품은 끝남을 알려도 한 번만 실행한다', () => {
    const part = routerPart(createBoundaryRefreshHub({ random: randomOf(0, 0) }), { recheck: false });
    part.run.mockImplementation(() => part.settled());
    advanceTo(60_000); expect(part.run).toHaveBeenCalledTimes(1);
    part.leave();
  });
});

describe('경계 새로고침 — 숨겨진 탭', () => {
  it('숨겨진 동안에는 실행하지 않고, 다시 보이면 한 번 실행한다', () => {
    const part = routerPart(createBoundaryRefreshHub({ random: randomOf(0.5) }));
    setHidden(true);
    advanceTo(120_000); expect(part.run).not.toHaveBeenCalled();
    emit('focus'); expect(part.run).not.toHaveBeenCalled();
    setHidden(false); expect(part.run).toHaveBeenCalledOnce();
    emit('focus'); setHidden(true); setHidden(false);
    expect(part.run).toHaveBeenCalledOnce();
    part.leave();
  });

  it('경계 전에 다시 보이면 제 시각까지 기다린다', () => {
    const part = routerPart(createBoundaryRefreshHub({ random: randomOf(0.5) }));
    setHidden(true); advanceTo(-10_000); setHidden(false); emit('focus');
    advanceTo(GRACE + 2_500 - 1); expect(part.run).not.toHaveBeenCalled();
    advanceTo(GRACE + 2_500); expect(part.run).toHaveBeenCalledOnce();
    part.leave();
  });

  it('다시 확인할 차례에 숨겨져 있으면 다시 보일 때까지 미룬다', () => {
    const part = routerPart(createBoundaryRefreshHub({ random: randomOf(0, 0) }));
    advanceTo(GRACE); part.settled();
    setHidden(true); advanceTo(5_000); expect(part.run).toHaveBeenCalledTimes(1);
    setHidden(false); expect(part.run).toHaveBeenCalledTimes(2);
    part.leave();
  });

  it('타이머가 늦어도 창이 앞으로 오면 그때 실행하고 겹쳐 실행하지 않는다', () => {
    const part = routerPart(createBoundaryRefreshHub({ random: randomOf(0.5) }));
    vi.setSystemTime(BOUNDARY + 8_000);
    emit('focus'); expect(part.run).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(120_000); expect(part.run).toHaveBeenCalledOnce();
    part.leave();
  });

  it('다시 확인을 다 쓴 뒤에도 탭이 숨겨졌다 다시 보이면 한 번 더 읽고, 거기서 멈춘다', () => {
    const part = routerPart(createBoundaryRefreshHub({ random: randomOf(0, 0) }));
    part.run.mockImplementation(() => part.settled());
    advanceTo(60_000); const exhausted = part.run.mock.calls.length;
    emit('focus'); expect(part.run).toHaveBeenCalledTimes(exhausted);
    setHidden(true); setHidden(false); expect(part.run).toHaveBeenCalledTimes(exhausted + 1);
    setHidden(false); emit('focus'); vi.advanceTimersByTime(60_000);
    expect(part.run).toHaveBeenCalledTimes(exhausted + 1);
    part.leave();
  });
});

describe('경계 새로고침 — 한 화면의 여러 부품', () => {
  it('같은 경계의 서버 속성 부품들은 한 번만 실행한다', () => {
    const hub = createBoundaryRefreshHub({ random: randomOf(0.5, 0) });
    const parts = [routerPart(hub), routerPart(hub), routerPart(hub)];
    advanceTo(20_000);
    expect(parts.reduce((sum, part) => sum + part.run.mock.calls.length, 0)).toBe(1);
    /* 실행을 맡지 않은 부품이 끝남을 알려도 다시 확인은 시작되지 않는다. */
    const runner = parts.find(part => part.run.mock.calls.length)!;
    for (const part of parts) if (part !== runner) part.settled();
    advanceTo(25_000); expect(parts.reduce((sum, part) => sum + part.run.mock.calls.length, 0)).toBe(1);
    parts.forEach(part => part.leave());
  });

  it('경계가 다르면 각자의 경계에 실행한다', () => {
    const hub = createBoundaryRefreshHub({ random: () => 0 });
    const first = routerPart(hub); const second = routerPart(hub, { boundary: BOUNDARY + 30_000 });
    advanceTo(GRACE); expect(first.run).toHaveBeenCalledOnce(); expect(second.run).not.toHaveBeenCalled();
    advanceTo(30_000 + GRACE); expect(second.run).toHaveBeenCalledOnce(); expect(first.run).toHaveBeenCalledOnce();
    first.leave(); second.leave();
  });

  it('좁은 폭의 부품이 함께 있으면 그 폭으로 실행하고, 떠나면 남은 폭으로 돌아간다', () => {
    const hub = createBoundaryRefreshHub({ random: randomOf(0.5) });
    const list = routerPart(hub); const detail = routerPart(hub, { spread: 'purchase' });
    advanceTo(GRACE + 750 - 1); expect(list.run.mock.calls.length + detail.run.mock.calls.length).toBe(0);
    advanceTo(GRACE + 750); expect(list.run.mock.calls.length + detail.run.mock.calls.length).toBe(1);
    list.leave(); detail.leave();

    vi.setSystemTime(OPENED_AT);
    const hubAgain = createBoundaryRefreshHub({ random: randomOf(0.5) });
    const listAgain = routerPart(hubAgain); const detailAgain = routerPart(hubAgain, { spread: 'purchase' });
    detailAgain.leave();
    advanceTo(GRACE + 2_500 - 1); expect(listAgain.run).not.toHaveBeenCalled();
    advanceTo(GRACE + 2_500); expect(listAgain.run).toHaveBeenCalledOnce();
    listAgain.leave();
  });

  it('실행 직전에 같은 폭의 부품이 합류하거나 떠나도 실행 시각이 밀리지 않는다', () => {
    const hub = createBoundaryRefreshHub({ random: randomOf(0.5) });
    const first = routerPart(hub);
    advanceTo(GRACE + 2_500 - 5); const late = routerPart(hub); const gone = routerPart(hub); gone.leave();
    advanceTo(GRACE + 2_500 - 1); expect(first.run.mock.calls.length + late.run.mock.calls.length).toBe(0);
    advanceTo(GRACE + 2_500); expect(first.run.mock.calls.length + late.run.mock.calls.length).toBe(1);
    first.leave(); late.leave();
  });

  it('응답으로 경계가 넘어간 부품이 떠나면, 새로고침으로 경계가 바뀌지 않는 부품만 남아도 다시 읽지 않는다', () => {
    const hub = createBoundaryRefreshHub({ random: randomOf(0, 0) });
    const clientValue = routerPart(hub, { recheck: false }); const page = routerPart(hub);
    advanceTo(GRACE); expect(page.run).toHaveBeenCalledOnce(); expect(clientValue.run).not.toHaveBeenCalled();
    page.leave();
    advanceTo(30_000); expect(page.run).toHaveBeenCalledOnce(); expect(clientValue.run).not.toHaveBeenCalled();
    clientValue.leave(); expect(vi.getTimerCount()).toBe(0);
  });

  it('같은 응답에서 일부 부품만 경계를 넘기면 남은 부품을 위해 한 번 더 확인한다', () => {
    const hub = createBoundaryRefreshHub({ random: randomOf(0, 0) });
    const good = routerPart(hub, { spread: 'purchase' }); const recommendations = routerPart(hub);
    advanceTo(GRACE);
    const runner = good.run.mock.calls.length ? good : recommendations; const other = runner === good ? recommendations : good;
    /* 실행을 맡은 부품의 경계가 넘어가 떠났다 — 남은 부품은 아직 같은 경계다. */
    runner.leave();
    advanceTo(GRACE + 500); expect(other.run).toHaveBeenCalledOnce();
    other.leave(); expect(vi.getTimerCount()).toBe(0);
  });

  it('채널이 없는 부품(클라이언트가 읽는 목록)은 따로 한 번씩 실행한다', () => {
    const hub = createBoundaryRefreshHub({ random: () => 0 });
    const reloadA = vi.fn(); const reloadB = vi.fn();
    const a = hub.join({ boundary: BOUNDARY, spread: 'browse', run: reloadA }); const b = hub.join({ boundary: BOUNDARY, spread: 'browse', run: reloadB });
    advanceTo(60_000); a.settled(); b.settled(); advanceTo(120_000);
    expect(reloadA).toHaveBeenCalledOnce(); expect(reloadB).toHaveBeenCalledOnce();
    a.leave(); b.leave();
  });

  it('모든 부품이 떠나면 타이머와 이벤트 수신을 남기지 않는다', () => {
    const hub = createBoundaryRefreshHub({ random: () => 0.5 });
    const parts = [routerPart(hub), routerPart(hub, { boundary: BOUNDARY + 1_000 }), routerPart(hub, { channel: undefined })];
    expect(listeners.focus.size).toBe(1); expect(listeners.visibilitychange.size).toBe(1);
    parts.forEach(part => part.leave()); parts[0].leave();
    expect(vi.getTimerCount()).toBe(0); expect(listeners.focus.size).toBe(0); expect(listeners.visibilitychange.size).toBe(0);
  });
});
