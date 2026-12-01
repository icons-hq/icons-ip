/**
 * 경계 시각(판매 시작·종료, 예약한 전시 전환)에 화면을 자동으로 새로 읽는 일정.
 *
 * 화면은 서버가 실어 준 다음 전환 시각에 새로 읽는다. 같은 시각에 열리는 화면이 수천 개여도 요청이 한 점에 몰리지 않게 방문자마다
 * 무작위로 늦춰 보내고(T9-F03), 기기 시계가 서버보다 빨라 경계 전에 나간 새로고침은 같은 경계가 그대로 돌아오는 동안 잠깐씩 다시
 * 확인한다(T9-F11). 한 화면에 경계 부품이 여럿이어도 같은 경계의 같은 일(channel)은 한 번만 실행한다.
 */

/* 경계 뒤 새로고침을 흩뿌리는 폭. 구매를 기다리는 상세는 '판매 예정'이 2초 넘게 더 남지 않게 좁게, 나머지 화면은 공개 조회 캐시(10초) 안에서 넓게 둔다. */
export const BOUNDARY_REFRESH_SPREAD_MS = { purchase: 1_500, browse: 5_000 } as const;
export type BoundaryRefreshSpread = keyof typeof BOUNDARY_REFRESH_SPREAD_MS;

/* 다시 확인: 같은 경계가 그대로 돌아오면(서버 시계로는 아직 전) 0.5~1초 뒤 다시 읽는다. 기기 시계로 경계 뒤 10초, 10번을 넘기지 않는다. */
export const BOUNDARY_RECHECK = { minDelayMs: 500, maxDelayMs: 1_000, windowMs: 10_000, maxCount: 10 } as const;

/** 경계 직후 서버가 새 상태를 계산하도록 두는 여유. */
const GRACE_MS = 50;
/** 이미 지난 경계로 화면이 떴을 때 첫 새로고침까지 두는 최소 간격. */
const MIN_WAIT_MS = 100;
const MAX_TIMER_DELAY_MS = 2_147_483_647;

export interface BoundaryRefreshRequest {
  /** 경계 시각(epoch ms). */
  boundary: number;
  spread: BoundaryRefreshSpread;
  /** 새로고침을 시작한다. 응답이 화면에 반영되면 돌려받은 `settled()`를 부른다. */
  run: () => void;
  /** 같은 경계에 같은 일을 하는 부품을 한 번만 실행하도록 묶는 이름. 없으면 이 부품 혼자 실행한다. */
  channel?: string;
  /** 같은 경계가 그대로 돌아오면 다시 확인할지. 끝남을 알릴 수 있고, 새로고침 응답이 이 부품의 경계를 바꾸는 경우에만 켠다. */
  recheck?: boolean;
}

export interface BoundaryRefreshHandle {
  /** 이 부품이 시작한 새로고침의 응답이 화면에 반영됐다. */
  settled(): void;
  /** 이 부품이 사라지거나 경계가 바뀌었다. */
  leave(): void;
}

type Member = { spreadMs: number; recheck: boolean; run: () => void };
type Ticket = {
  boundary: number;
  /** 이 방문자의 지연 비율(0~1). 경계 하나에 한 번 뽑는다. */
  jitter: number;
  members: Set<Member>;
  /* waiting: 경계를 기다린다 → running: 새로고침 응답을 기다린다 → rechecking: 다시 확인할 차례를 기다린다 → done */
  phase: 'waiting' | 'running' | 'rechecking' | 'done';
  runner: Member | null;
  timer: ReturnType<typeof setTimeout> | null;
  /** 탭이 숨겨진 동안 차례가 와 미룬 실행. */
  deferred: boolean;
  /** 마지막 실행 뒤 탭이 숨겨진 적이 있는지. */
  hiddenSinceRun: boolean;
  rechecks: number;
};

/** `random`은 0 이상 1 미만의 수를 돌려준다 — 시험은 정해진 값을 넣는다. */
export function createBoundaryRefreshHub({ random = () => Math.random() }: { random?: () => number } = {}) {
  const tickets = new Map<string | symbol, Ticket>();
  const hidden = () => document.visibilityState === 'hidden';
  const dueAt = (ticket: Ticket) => ticket.boundary + GRACE_MS
    + Math.round(ticket.jitter * Math.min(...[...ticket.members].map(member => member.spreadMs)));
  const wantsRecheck = (ticket: Ticket) => [...ticket.members].some(member => member.recheck);
  const stopTimer = (ticket: Ticket) => { if (ticket.timer !== null) { clearTimeout(ticket.timer); ticket.timer = null; } };

  function run(ticket: Ticket) {
    stopTimer(ticket);
    /* 끝남을 알릴 수 있는 부품에 맡긴다. */
    const runner = [...ticket.members].find(member => member.recheck) ?? [...ticket.members][0];
    ticket.phase = 'running'; ticket.runner = runner; ticket.deferred = false; ticket.hiddenSinceRun = false;
    runner.run();
  }

  /** 차례가 왔다. 숨겨진 탭은 다시 보일 때까지 미룬다. */
  function turn(ticket: Ticket) {
    if (hidden()) { ticket.deferred = true; return; }
    run(ticket);
  }

  function wait(ticket: Ticket, minWaitMs = MIN_WAIT_MS) {
    stopTimer(ticket);
    ticket.timer = setTimeout(() => {
      ticket.timer = null;
      /* 타이머 한도보다 먼 경계이거나 시계가 조정됐으면 남은 만큼 다시 기다린다. */
      if (Date.now() < dueAt(ticket)) wait(ticket, 1); else turn(ticket);
    }, Math.min(MAX_TIMER_DELAY_MS, Math.max(minWaitMs, dueAt(ticket) - Date.now())));
  }

  /** 새로고침 응답이 반영됐는데 같은 경계가 남아 있다 — 서버 시계로는 아직 경계 전이다. */
  function settle(ticket: Ticket) {
    ticket.runner = null;
    if (!wantsRecheck(ticket) || ticket.rechecks >= BOUNDARY_RECHECK.maxCount || Date.now() >= dueAt(ticket) + BOUNDARY_RECHECK.windowMs) {
      ticket.phase = 'done';
      return;
    }
    ticket.phase = 'rechecking';
    ticket.timer = setTimeout(() => {
      ticket.timer = null;
      /* 같은 응답으로 다른 부품의 경계가 넘어갔으면 더 확인할 것이 없다. */
      if (!wantsRecheck(ticket)) { ticket.phase = 'done'; return; }
      ticket.rechecks += 1;
      turn(ticket);
    }, Math.round(BOUNDARY_RECHECK.minDelayMs + random() * (BOUNDARY_RECHECK.maxDelayMs - BOUNDARY_RECHECK.minDelayMs)));
  }

  function onVisibilityChange() {
    if (hidden()) { for (const ticket of tickets.values()) ticket.hiddenSinceRun = true; return; }
    for (const ticket of [...tickets.values()]) {
      if (ticket.phase === 'done') {
        /* 다시 확인을 다 쓴 뒤 숨겨졌다 다시 보인 탭은 한 번 더 읽는다(기기 시계가 많이 빠른 경우). */
        if (ticket.hiddenSinceRun && wantsRecheck(ticket)) run(ticket);
      } else wake(ticket);
    }
  }
  function onFocus() { if (!hidden()) for (const ticket of [...tickets.values()]) wake(ticket); }
  /** 탭이 다시 보이거나 창이 앞으로 왔다: 숨겨진 동안 미뤘거나 타이머가 늦은 차례를 지금 실행한다. */
  function wake(ticket: Ticket) {
    if (ticket.phase === 'waiting') {
      if (Date.now() >= dueAt(ticket)) run(ticket);
      else if (ticket.deferred) { ticket.deferred = false; wait(ticket); }
    } else if (ticket.phase === 'rechecking' && ticket.deferred) run(ticket);
  }

  function join({ boundary, spread, run: runMember, channel, recheck = false }: BoundaryRefreshRequest): BoundaryRefreshHandle {
    const key = channel ? `${channel}:${boundary}` : Symbol('boundary-refresh');
    const member: Member = { spreadMs: BOUNDARY_REFRESH_SPREAD_MS[spread], recheck, run: runMember };
    let ticket = tickets.get(key);
    if (!ticket) {
      if (!tickets.size) {
        window.addEventListener('focus', onFocus);
        document.addEventListener('visibilitychange', onVisibilityChange);
      }
      ticket = { boundary, jitter: Math.min(1, Math.max(0, random())), members: new Set(), phase: 'waiting', runner: null, timer: null, deferred: false, hiddenSinceRun: false, rechecks: 0 };
      tickets.set(key, ticket);
    }
    const joined = ticket;
    const armedFor = joined.timer === null ? null : dueAt(joined);
    joined.members.add(member);
    /* 새 일정이거나, 더 좁은 폭의 부품이 합류해 실행 시각이 당겨졌으면 다시 잰다. */
    if (joined.phase === 'waiting' && !joined.deferred && armedFor !== dueAt(joined)) wait(joined);
    return {
      settled() { if (joined.phase === 'running' && joined.runner === member) settle(joined); },
      leave() {
        if (!joined.members.has(member)) return;
        const armedFor = dueAt(joined);
        joined.members.delete(member);
        if (!joined.members.size) {
          stopTimer(joined); joined.phase = 'done'; joined.runner = null;
          tickets.delete(key);
          if (!tickets.size) {
            window.removeEventListener('focus', onFocus);
            document.removeEventListener('visibilitychange', onVisibilityChange);
          }
        } else if (joined.runner === member) settle(joined); /* 실행을 맡은 부품이 사라졌다 — 끝난 것으로 본다. */
        else if (joined.phase === 'waiting' && !joined.deferred && armedFor !== dueAt(joined)) wait(joined);
      },
    };
  }

  return { join };
}

const hub = createBoundaryRefreshHub();

/** 이 문서의 경계 새로고침 일정에 합류한다. 브라우저에서만 부른다(effect 안). */
export function joinBoundaryRefresh(request: BoundaryRefreshRequest): BoundaryRefreshHandle {
  return hub.join(request);
}
