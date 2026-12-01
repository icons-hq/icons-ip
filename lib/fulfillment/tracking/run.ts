import { normalizeTrackingEvents, trackingErrorCode, type TrackingAdapter, type TrackingPollResult, type TrackingTarget } from './types';
import type { TrackingAdapterChoice, TrackingAdapterUnavailable } from './adapter.server';

/**
 * 택배 추적 cron 한 회차(QNA-028). 순서: DB가 고른 조회 대상 → 어댑터 조회 → 이벤트 기록 → DB가 배송완료 판정.
 * 스위치가 꺼져 있으면 DB가 대상을 고르지 않으므로 어댑터를 만들지도, 외부를 부르지도 않는다(화면·동작 불변).
 * 단계는 서로를 막지 않는다: 대상 고르기나 기록이 실패해도 이미 받은 이벤트의 배송완료 판정은 한다(판정은 DB가 스위치를 다시 본다).
 * 실패한 단계는 개인정보 없는 단계 이름(`failedStages`)으로만 남긴다. 이 함수는 상태를 바꾸지 않는다 — 배송완료 전이는
 * `service_complete_tracked_deliveries`만 한다.
 */
export interface DeliveryTrackingRepository {
  targets(limit: number): Promise<{ enabled: false } | { enabled: true; provider: string; targets: TrackingTarget[] }>;
  record(provider: string, results: TrackingPollResult[]): Promise<{ recorded: number; duplicates: number; ignored: number; invalid: number }>;
  complete(limit: number): Promise<{ enabled: boolean; completed: number; held: number; skipped: number }>;
}

/** 실패한 단계. 응답에 그대로 싣는다(운송장번호·오류 본문은 싣지 않는다). */
export type DeliveryTrackingStage = 'targets' | 'record' | 'complete';

export interface DeliveryTrackingTickResult {
  /** DB 스위치. 대상 고르기와 판정이 모두 실패해 읽지 못했으면 null이다. */
  enabled: boolean | null;
  /** 켜져 있는데 이 서버의 어댑터를 만들지 못한 이유. 이미 받은 이벤트의 배송완료 판정은 그대로 한다. */
  unavailable?: TrackingAdapterUnavailable;
  /** 실패한 단계(있을 때만). */
  failedStages?: DeliveryTrackingStage[];
  polled: number;
  failed: number;
  /** 이 서비스가 지원하지 않는 택배사의 운송장 수(조회 실패로 세지 않는다). */
  unsupported: number;
  recorded: number;
  duplicates: number;
  ignored: number;
  /** DB가 형식이 틀렸다고 본 운송장 결과 수(그 운송장만 조회 오류로 남고 나머지는 기록된다). */
  invalid: number;
  completed: number;
  held: number;
  /** 다른 처리(운영자 일괄 처리 등)가 잠금을 쥐고 있어 다음 회차로 넘긴 묶음 수. */
  skipped: number;
  /** 변경 알림을 등록·연장한 운송장 수(알림을 주는 서비스만, 있을 때만). */
  watched?: number;
}

export interface DeliveryTrackingTickOptions {
  repository: DeliveryTrackingRepository;
  adapterFor: (provider: string) => TrackingAdapterChoice;
  /** 한 회차에 조회할 운송장 수(외부 호출 상한). */
  targetLimit?: number;
  /** 한 회차에 배송완료로 판정할 배송 건 수. */
  completeLimit?: number;
  concurrency?: number;
  lookupTimeoutMs?: number;
  /** 조회를 새로 시작하지 않는 시점(cron maxDuration 안에 기록·판정까지 끝내게). */
  budgetMs?: number;
  now?: () => number;
}

const EMPTY = { polled: 0, failed: 0, unsupported: 0, recorded: 0, duplicates: 0, ignored: 0, invalid: 0, completed: 0, held: 0, skipped: 0 };

/**
 * 한 회차에 조회하는 운송장 수(외부 호출 상한). cron은 10분마다(하루 144회차) 돌므로 55개면 하루 최대 7,920회다 — 우체국 종적 조회
 * 개발계정 한도(하루 10,000회)에서 주기 조회가 8,000회를 넘지 않게 잡은 값이고, 남는 2,080회는 운영자 [택배사 기록 다시 확인]과
 * 재시도 여유다. 시간당 330개라, 배송 중 우체국 운송장이 330개를 넘으면 실제 조회 간격은 설정(60분)이 아니라
 * 운송장 수 ÷ 330시간이 된다. 한도·주기를 바꾸면 docs/runbooks/delivery-tracking.md의 계산과 시험(tracking.test.ts)을 함께 고친다.
 */
export const DELIVERY_TRACKING_TARGET_LIMIT = 55;
/** 동시에 조회하는 수. 상한을 올린 만큼 올려, 느린 조회가 겹쳐도 회차가 전과 같은 묶음 수(10묶음) 안에 끝나게 한다. */
export const DELIVERY_TRACKING_CONCURRENCY = 6;

async function lookupWithTimeout(adapter: TrackingAdapter, target: TrackingTarget, timeoutMs: number): Promise<TrackingPollResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const result = await adapter.lookup(target, controller.signal);
    // 어댑터마다 다시 다듬는다: 형식이 틀리거나 하루 넘게 미래인 이벤트는 그 이벤트만 빠지고 같은 운송장의 나머지는 남는다.
    if (result.outcome === 'ok') return { ...target, outcome: 'ok', events: normalizeTrackingEvents(result.events) };
    if (result.outcome === 'not_found') return { ...target, outcome: 'not_found' };
    return { ...target, outcome: 'error', errorCode: trackingErrorCode(result.errorCode) };
  } catch {
    return { ...target, outcome: 'error', errorCode: controller.signal.aborted ? 'lookup_timeout' : 'lookup_failed' };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 택배사가 지원하지 않는 운송장(어댑터가 그 택배사를 조회하지 못함)의 조회 오류 코드. 조회 실패가 아니라 설정 문제라 503으로 세지 않고
 * `unsupported`로 따로 센다. 조회 기록(polls)은 남긴다 — DB(`service_delivery_tracking_targets`)는 이 답을 받은 택배사의 운송장을
 * 하루 동안 대상에서 빼, 조회할 수 없는 택배사가 매시간 차례를 차지하지 않게 한다(하루 뒤 한 회차만큼 다시 물어본다).
 */
export const CARRIER_UNSUPPORTED = 'carrier_unsupported';

/**
 * 고른 운송장만 지금 조회해 기록하고 배송완료를 판정한다(운영자 [택배사 기록 다시 확인]·추적 서비스 변경 알림). 대상은 DB가 이미 고른
 * 것이어야 한다(`admin_shipment_tracking_refresh_targets`·`service_delivery_tracking_due`). 판정은 회차와 같이 DB가 다시 스위치를 본다.
 */
export async function refreshDeliveryTracking(options: {
  repository: Pick<DeliveryTrackingRepository, 'record' | 'complete'>;
  adapter: TrackingAdapter;
  provider: string;
  targets: readonly TrackingTarget[];
  lookupTimeoutMs?: number;
  completeLimit?: number;
}): Promise<{ polled: number; failed: number; unsupported: number; recorded: number; completed: number }> {
  const { repository, adapter, provider, targets, lookupTimeoutMs = 6000, completeLimit = 20 } = options;
  if (!targets.length) return { polled: 0, failed: 0, unsupported: 0, recorded: 0, completed: 0 };
  const results = await Promise.all(targets.slice(0, 20).map(target => lookupWithTimeout(adapter, target, lookupTimeoutMs)));
  const recorded = await repository.record(provider, results);
  const completion = await repository.complete(completeLimit);
  return {
    polled: results.length, failed: results.filter(result => result.outcome === 'error' && result.errorCode !== CARRIER_UNSUPPORTED).length,
    unsupported: results.filter(result => result.outcome === 'error' && result.errorCode === CARRIER_UNSUPPORTED).length,
    recorded: recorded.recorded, completed: completion.completed,
  };
}

export async function runDeliveryTrackingTick(options: DeliveryTrackingTickOptions): Promise<DeliveryTrackingTickResult> {
  const { repository, adapterFor, targetLimit = DELIVERY_TRACKING_TARGET_LIMIT, completeLimit = 100, concurrency = DELIVERY_TRACKING_CONCURRENCY,
    lookupTimeoutMs = 6000, budgetMs = 35_000, now = Date.now } = options;
  const started = now();
  const failedStages: DeliveryTrackingStage[] = [];
  let selection: Awaited<ReturnType<DeliveryTrackingRepository['targets']>> | null = null;
  try {
    selection = await repository.targets(targetLimit);
  } catch {
    failedStages.push('targets');
  }
  if (selection && !selection.enabled) return { enabled: false, ...EMPTY };

  let unavailable: TrackingAdapterUnavailable | undefined;
  let watched = 0;
  const results: TrackingPollResult[] = [];
  if (selection) {
    const choice = adapterFor(selection.provider);
    if (choice.configured) {
      const queue = [...selection.targets];
      const worker = async () => {
        for (let target = queue.shift(); target; target = queue.shift()) {
          if (now() - started > budgetMs) return;
          results.push(await lookupWithTimeout(choice.adapter, target, lookupTimeoutMs));
        }
      };
      await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, queue.length)) }, worker));
      watched = await watchUndelivered(choice.adapter, results, { concurrency, timeoutMs: lookupTimeoutMs, deadline: started + budgetMs, now });
    } else {
      unavailable = choice.reason;
    }
  }
  let recorded = { recorded: 0, duplicates: 0, ignored: 0, invalid: 0 };
  if (selection && results.length) {
    try {
      recorded = await repository.record(selection.provider, results);
    } catch {
      failedStages.push('record');
    }
  }
  let completion: Awaited<ReturnType<DeliveryTrackingRepository['complete']>> | null = null;
  try {
    completion = await repository.complete(completeLimit);
  } catch {
    failedStages.push('complete');
  }
  return {
    enabled: completion ? completion.enabled : selection ? true : null,
    ...(unavailable ? { unavailable } : {}),
    ...(failedStages.length ? { failedStages } : {}),
    polled: results.length, failed: results.filter(result => result.outcome === 'error' && result.errorCode !== CARRIER_UNSUPPORTED).length,
    unsupported: results.filter(result => result.outcome === 'error' && result.errorCode === CARRIER_UNSUPPORTED).length,
    ...recorded,
    completed: completion?.completed ?? 0, held: completion?.held ?? 0, skipped: completion?.skipped ?? 0,
    ...(watched ? { watched } : {}),
  };
}

/**
 * 아직 배달완료가 아닌 운송장의 변경 알림을 등록·연장한다(알림을 주는 서비스만). 조회할 때마다 만료를 미루므로 배송 중인 동안 알림이 이어지고,
 * 배달완료된 운송장은 연장하지 않아 저절로 끝난다. 실패는 무시한다 — 알림은 빠른 반영을 위한 것이고 주기 조회가 기준이다.
 */
async function watchUndelivered(adapter: TrackingAdapter, results: readonly TrackingPollResult[],
  options: { concurrency: number; timeoutMs: number; deadline: number; now: () => number }): Promise<number> {
  const watch = adapter.watch?.bind(adapter);
  if (!watch) return 0;
  const queue = results.filter(result => result.outcome === 'not_found'
    || (result.outcome === 'ok' && [...(result.events ?? [])].sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt))[0]?.status !== 'delivered'));
  let count = 0;
  const worker = async () => {
    for (let target = queue.shift(); target; target = queue.shift()) {
      if (options.now() > options.deadline) return;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), options.timeoutMs);
      try { if (await watch({ carrier: target.carrier, trackingNumber: target.trackingNumber }, controller.signal)) count += 1; }
      catch { /* 다음 회차에 다시 등록한다. */ }
      finally { clearTimeout(timer); }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(options.concurrency, queue.length)) }, worker));
  return count;
}
