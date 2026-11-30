import { normalizeClaimTypeAgreement, type ConvertibleClaimType } from '@/lib/orders/claim-type-conversion';
import { ORDER_CLAIM_TYPE_LABELS, type OrderClaimStage, type OrderClaimType } from '@/lib/orders/claims';
import { automatedCancelProviderLabel, paymentProviderValueLabel, providerCancelsAutomatically } from '@/lib/payments/provider-capabilities';
import { isUuid } from '@/lib/uuid';
import { CLAIM_CHANGE_BACK_LABEL } from './claim-change-copy';
import type { AdminConfirmRequest } from './confirm';
import type { ClaimDefectiveItem } from './defective-stock';
import { ADMIN_CLAIM_MEMO_TOO_LONG, ADMIN_CLAIM_MEMO_UNREADABLE, normalizeAdminClaimReceivedOn } from './claims';

/**
 * 클레임 일괄 처리(10/27 회의 R8 · 결정 D8).
 *
 * 새 배열 RPC를 만들지 않는다. 선택한 건마다 기존 단건 경로(`admin_decide_order_claim`,
 * 승인이 처리중이 되면 결제사 취소 오케스트레이터)를 그대로 한 건씩 태운다 — 규칙이 한 벌로
 * 남아야 단건 처리와 일괄 처리의 결과가 갈라지지 않는다.
 *
 * 토스 취소 API는 결제(paymentKey) 단건이고 일괄 API가 없다. 같은 결제의 취소를 동시에 보내면
 * 안 되므로 앞 건이 끝난 뒤에 다음 건을 시작한다(전체 직렬 = 주문·결제별 직렬). 한 건에 사전
 * 조회·취소·사후 조회가 최악 8초씩 걸릴 수 있어, 시작한 건이 목록 maxDuration(60초) 안에 끝날 수
 * 없으면 남은 건은 시작하지 않고 '미처리'로 돌려준다. 같은 건을 다시 실행해도 단건 경로의 멱등
 * 처리가 그대로 적용된다.
 */

export const ADMIN_CLAIM_BULK_LIMIT = 50;
/** 다음 건을 시작할 수 있는 마지막 시점(액션 진입부터). 지나면 남은 건은 '미처리'다. */
export const ADMIN_CLAIM_BULK_TIME_BUDGET_MS = 45_000;
/**
 * 시작한 건이 끝나야 하는 시점(액션 진입부터) — 목록 페이지 maxDuration 60초에서 결과 직렬화·
 * 화면 갱신 여유 5초를 뺐다. 함수가 잘리면 서버 액션이 실패해 결과표를 받지 못한다.
 */
export const ADMIN_CLAIM_BULK_DEADLINE_MS = 55_000;
/**
 * 결제사 취소까지 가는 한 건(취소 승인)의 최악 시간: 토스 사전 조회·취소·사후 조회 각 8초 +
 * 결정·정합화 DB. 다음 건은 '경과 + 이 값 ≤ 마감'일 때만 시작한다.
 */
export const ADMIN_CLAIM_BULK_PROVIDER_ITEM_RESERVE_MS = 30_000;
/** DB 결정만 하는 한 건(검토중·거부·반품·교환 승인)의 최악 시간(문장 제한 시간 8초 + 왕복). */
export const ADMIN_CLAIM_BULK_DB_ITEM_RESERVE_MS = 10_000;
/** 반품↔교환 전환 한 건의 최악 시간. 최신 요청 읽기와 전환 저장, DB 호출이 둘이다. */
export const ADMIN_CLAIM_BULK_CONVERT_ITEM_RESERVE_MS = ADMIN_CLAIM_BULK_DB_ITEM_RESERVE_MS * 2;

/** 목록 일괄 전환을 일괄 결정과 구분하는 값. 화면이 어느 서버 액션을 부를지 이 값으로 고른다. */
export const ADMIN_CLAIM_BULK_CONVERT = 'convert';

export const ADMIN_CLAIM_BULK_DECISIONS = ['approve', 'reject', 'review'] as const;
export type AdminClaimBulkDecision = (typeof ADMIN_CLAIM_BULK_DECISIONS)[number];

/* 처리 막대의 버튼 이름. 몇 건을 처리하는지는 막대 머리의 'N건 선택'이 말하므로 '선택 건'은 붙이지 않는다. */
export const ADMIN_CLAIM_BULK_ACTION_LABELS: Record<AdminClaimBulkDecision, string> = {
  approve: '승인',
  reject: '거부',
  review: '검토중으로 표시',
};

/**
 * 건별 결과. 'skipped'는 시간이 모자라 아직 시작하지 않은 건(다시 실행), 'excluded'는 지금 단계에서 할 수 없어
 * 건너뛴 건(무통장·가상계좌·회수 미완료 등 — 결과표에 이유)이다.
 */
export type AdminClaimBulkOutcome = 'done' | 'failed' | 'skipped' | 'excluded';

export const ADMIN_CLAIM_BULK_OUTCOME_LABELS: Record<AdminClaimBulkOutcome, string> = {
  done: '처리됨',
  failed: '실패',
  skipped: '아직 안 함',
  excluded: '건너뜀',
};

export interface AdminClaimBulkResult {
  claimId: string;
  /** 요청번호(C00012). 요청을 찾지 못했으면 null이다. */
  reference: string | null;
  /** 한 요청 안의 처리 단위(재출고는 출고지 이름). 없으면 요청 전체다. */
  scope?: string | null;
  outcome: AdminClaimBulkOutcome;
  message: string;
}

export interface AdminClaimBulkState {
  error?: string;
  summary?: string;
  results?: AdminClaimBulkResult[];
}

const BULK_FAILED = '클레임을 처리하지 못했습니다. 최신 상태를 확인해주세요.';
const BULK_SKIPPED = '처리 시간이 길어 처리하지 않았습니다. 다시 실행하세요.';

/**
 * 일괄 선택을 열어 둘 단계. 버튼 셋(승인·거부·검토중) 중 하나라도 될 수 있는 단계다.
 *
 * 건별 가능 여부는 여기서 정하지 않는다 — 보류 건의 거부 가능 여부(held_from)처럼 목록 행에
 * 없는 값이 있어서다. DB가 단계 전제조건으로 다시 판정하고, 안 되는 건은 결과표에 사유로 남는다.
 */
export function adminClaimBulkSelectable(claimType: OrderClaimType, stage: OrderClaimStage) {
  if (stage === 'requested' || stage === 'in_review' || stage === 'on_hold') return true;
  if (claimType !== 'cancel' && (stage === 'collecting' || stage === 'collected')) return true;
  /* 환불 완료 확정(1027T-033)은 처리중·결제확인필요 건에도 쓴다. 교환에는 환불이 없다. */
  return claimType !== 'exchange' && (stage === 'processing' || stage === 'needs_review');
}

/**
 * 일괄 결정(승인·거부·검토중)으로 고른 요청 한 건. 단계는 목록 행의 값이다. 그 사이 다른 담당자가 바꿨으면 실행 때
 * DB가 다시 판정하고, 안 되는 건은 결과표의 '실패'로 남는다.
 */
export interface AdminClaimBulkPick {
  id: string;
  /** 요청번호(C00012). */
  reference: string;
  stage: OrderClaimStage;
}

/** 지금 단계에서 할 수 없어 처음부터 뺀 건. 결과표에 '건너뜀'과 이유로 남는다. */
export interface AdminClaimBulkSkip {
  claimId: string;
  reference: string;
  message: string;
}

/** 결제사에 전액 취소를 바로 요청하는 결제사 이름(이름표에서 읽는다). 확인창 문장이 같은 말을 쓴다. */
export const ADMIN_CLAIM_BULK_AUTOMATED_NAMES = `${automatedCancelProviderLabel('toss')}·${automatedCancelProviderLabel('nicepay')}`;

const DECISION_VERBS: Record<AdminClaimBulkDecision, string> = { approve: '승인할', reject: '거부할', review: '검토중으로 표시할' };

/**
 * 이 단계의 요청에 그 결정을 쓸 수 없는 이유. null이면 쓸 수 있다.
 * DB(private.decide_order_claim)의 단계 전제와 같다: 검토중 표시는 요청 단계만, 승인은 요청·검토중만, 거부는 환불에
 * 들어가기 전까지다. 보류 중인 요청의 거부는 보류 전 단계에 달려 목록 행에 없는 값이라 여기서 판정하지 않고 DB에 맡긴다.
 */
export function adminClaimBulkDecisionBlocker(decision: AdminClaimBulkDecision, stage: OrderClaimStage): string | null {
  if (stage === 'completed') return '이미 처리가 끝난 요청입니다.';
  if (stage === 'rejected' || stage === 'withdrawn') return '거부·철회로 끝난 요청입니다.';
  if (decision === 'approve') {
    if (stage === 'requested' || stage === 'in_review') return null;
    return stage === 'on_hold' ? '보류 중인 요청입니다. 보류를 푼 뒤 승인해주세요.' : '이미 승인한 요청입니다.';
  }
  if (decision === 'review') {
    if (stage === 'requested') return null;
    if (stage === 'in_review') return '이미 검토중인 요청입니다.';
    return stage === 'on_hold' ? '보류 중인 요청입니다. 보류를 푼 뒤 표시해주세요.' : '이미 승인한 요청입니다.';
  }
  return stage === 'processing' || stage === 'needs_review' ? '환불을 진행 중이라 거부할 수 없습니다.' : null;
}

/** 고른 건이 모두 그 결정을 쓸 수 없을 때 버튼 옆에 적는 이유. */
export function adminClaimBulkDecisionUnavailable(decision: AdminClaimBulkDecision) {
  return `선택한 요청은 모두 지금 단계에서 ${DECISION_VERBS[decision]} 수 없습니다.`;
}

/** 취소 승인은 결제사에 바로 취소를 요청하므로, 서버가 읽은 금액·건너뛰는 건을 먼저 보이는 확인창(ClaimBulkStepDialog)으로 연다. */
export function adminClaimBulkNeedsPreview(claimType: OrderClaimType, decision: AdminClaimBulkDecision) {
  return claimType === 'cancel' && decision === 'approve';
}

/** 확인창에 적을 건너뛰는 건. 앞의 다섯 건만 이유와 함께 적고 나머지는 건수로 줄인다 — 전부는 결과표에 남는다. */
function skippedLines(skipped: readonly AdminClaimBulkSkip[]) {
  if (skipped.length === 0) return '';
  const shown = skipped.slice(0, 5).map((entry) => `· ${entry.reference} — ${entry.message}`);
  if (skipped.length > shown.length) shown.push(`· 그 밖에 ${skipped.length - shown.length}건`);
  return `\n\n건너뛰는 ${skipped.length}건\n${shown.join('\n')}`;
}

/**
 * 일괄 결정 확인창. 몇 건을 처리하고 몇 건을 건너뛰는지, 되돌릴 수 없는 일(거부)은 구매자에게 가는 사유 원문과 함께 말한다.
 * 취소 승인의 금액은 서버가 읽어야 알 수 있어 이 확인창이 아니라 미리보기 창이 말한다(`adminClaimBulkNeedsPreview`).
 */
export function adminClaimBulkConfirmation(
  claimType: OrderClaimType,
  decision: AdminClaimBulkDecision,
  plan: { count: number; skipped?: readonly AdminClaimBulkSkip[]; note?: string; autoPickup?: boolean },
): AdminConfirmRequest {
  const skipped = plan.skipped ?? [];
  const subject = skipped.length > 0 ? `선택한 ${plan.count + skipped.length}건 중 ${plan.count}건을` : `선택한 ${plan.count}건을`;
  const tail = skippedLines(skipped);
  if (decision === 'approve') {
    return {
      title: `${plan.count}건 승인`,
      message: claimType === 'cancel'
        ? `${subject} 승인합니다. ${ADMIN_CLAIM_BULK_AUTOMATED_NAMES} 결제는 승인하는 즉시 결제사에 취소를 요청합니다.${tail}`
        : `${subject} 승인하고 회수를 시작합니다.${plan.autoPickup ? '\n회수 계약 출고지는 몇 분 안에 택배사에 회수가 접수됩니다.' : ''}${tail}`,
      confirmLabel: `${plan.count}건 승인`,
      cancelLabel: '돌아가기',
    };
  }
  if (decision === 'reject') {
    return {
      title: `${plan.count}건 거부`,
      message: `${subject} 거부합니다.\n아래 사유가 구매자에게 그대로 전달됩니다.\n"${plan.note ?? ''}"\n거부하면 되돌릴 수 없습니다.${tail}`,
      confirmLabel: `${plan.count}건 거부`,
      cancelLabel: '돌아가기',
      destructive: true,
    };
  }
  return {
    title: `${plan.count}건 ${ADMIN_CLAIM_BULK_ACTION_LABELS.review}`,
    message: `${subject} 검토중으로 표시합니다.${tail}`,
    confirmLabel: ADMIN_CLAIM_BULK_ACTION_LABELS.review,
    cancelLabel: '돌아가기',
  };
}

export function adminClaimBulkTimeoutMessage(count: number) {
  return `처리 시간이 길어 ${count}건은 처리하지 않았습니다. 다시 실행하세요.`;
}

/** 결과표 위 한 줄. 처리됨·실패·건너뜀을 나눠 센다. 시간이 모자라 시작하지 못한 건이 있으면 다시 실행하라고 덧붙인다. */
export function adminClaimBulkSummary(outcomes: AdminClaimBulkOutcome[]) {
  const count = (outcome: AdminClaimBulkOutcome) => outcomes.filter((value) => value === outcome).length;
  const labels = ADMIN_CLAIM_BULK_OUTCOME_LABELS;
  const skipped = count('skipped');
  const excluded = count('excluded');
  const base = `${labels.done} ${count('done')}건 · ${labels.failed} ${count('failed')}건${excluded > 0 ? ` · ${labels.excluded} ${excluded}건` : ''}`;
  return skipped > 0 ? `${base} · ${adminClaimBulkTimeoutMessage(skipped)}` : base;
}

function readString(formData: FormData, name: string) {
  const value = formData.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

function readClaimIds(formData: FormData): { ok: true; claimIds: string[] } | { ok: false; error: string } {
  const claimIds: string[] = [];
  for (const raw of formData.getAll('claimIds')) {
    const id = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    if (!isUuid(id)) {
      return { ok: false, error: '선택한 요청을 확인하지 못했습니다. 새로고침한 뒤 다시 선택해주세요.' };
    }
    if (!claimIds.includes(id)) claimIds.push(id);
  }
  if (claimIds.length === 0) return { ok: false, error: '처리할 요청을 선택해주세요.' };
  if (claimIds.length > ADMIN_CLAIM_BULK_LIMIT) {
    return { ok: false, error: `한 번에 ${ADMIN_CLAIM_BULK_LIMIT}건까지 처리할 수 있습니다. 선택을 줄여 다시 실행해주세요.` };
  }
  return { ok: true, claimIds };
}

export function normalizeAdminClaimBulkForm(
  formData: FormData,
):
  | { ok: true; value: { claimIds: string[]; decision: AdminClaimBulkDecision; note: string | null } }
  | { ok: false; error: string } {
  const ids = readClaimIds(formData);
  if (!ids.ok) return ids;
  const { claimIds } = ids;

  const decision = readString(formData, 'decision');
  if (!(ADMIN_CLAIM_BULK_DECISIONS as readonly string[]).includes(decision)) {
    return { ok: false, error: '처리할 작업을 선택해주세요.' };
  }

  if (decision !== 'reject') return { ok: true, value: { claimIds, decision: decision as AdminClaimBulkDecision, note: null } };

  /* DB(private.decide_order_claim)는 앞뒤 공백이 있거나 10~200자 밖이면 거절한다. */
  const note = readString(formData, 'note');
  if (note.length < 10 || note.length > 200) {
    return { ok: false, error: '거부 사유를 10자 이상 200자 이하로 입력해주세요.' };
  }
  return { ok: true, value: { claimIds, decision: 'reject', note } };
}

/* 반품↔교환 일괄 전환(10/27 회의 14:52 · MD-0032·0033). 단건 전환과 같은 RPC를 건별로 탄다. */
export function adminClaimBulkConversionTarget(fromType: ConvertibleClaimType): ConvertibleClaimType {
  return fromType === 'return' ? 'exchange' : 'return';
}

/** 처리 막대의 전환 버튼 이름. 반품 목록은 '교환으로 바꾸기', 교환 목록은 '반품으로 바꾸기'다. */
export function adminClaimBulkConversionLabel(fromType: ConvertibleClaimType) {
  return `${ORDER_CLAIM_TYPE_LABELS[adminClaimBulkConversionTarget(fromType)]}으로 바꾸기`;
}

/**
 * 일괄 전환 확인창. 단건 전환 확인창(`claimTypeConfirmMessage`)과 같은 사실을 건수 기준으로 말한다 — 고객마다 앱 알림이 가고,
 * 요청마다 배송비 청구가 취소되며(입금분은 돌려줄 금액이 된다), 저장해 둔 품목별 재고 처리 선택이 지워지고, 환불·교환품 마무리가 바뀐다.
 * 요청마다 다른 일(단계·환불계좌)은 지금 바꿀 수 없는 건을 건너뛰고 결과표에 이유를 남기므로 여기서 건별로 풀어 쓰지 않는다.
 */
export function adminClaimBulkConversionConfirmation(fromType: ConvertibleClaimType, count: number): AdminConfirmRequest {
  const from = ORDER_CLAIM_TYPE_LABELS[fromType];
  const to = ORDER_CLAIM_TYPE_LABELS[adminClaimBulkConversionTarget(fromType)];
  return {
    title: `${from} ${count}건 → ${to} 전환`,
    message: [
      `선택한 ${count}건을 고객과 합의한 대로 ${from} 요청에서 ${to} 요청으로 바꿉니다.`,
      fromType === 'return'
        ? '· 환불 대신 교환품 재출고로 마무리합니다. 주문제작 상품은 입고가 확인되면 교환품 제작이 열립니다.'
        : '· 교환품 재출고 대신 환불로 마무리합니다. 환불은 승인·회수 확인 뒤에 따로 처리하고, 열려 있던 교환품 제작은 취소됩니다.',
      '· 요청마다 배송비 청구가 있으면 취소됩니다(입금이 확인된 청구는 돌려줄 금액으로 바뀝니다). 필요하면 배송비 청구에서 다시 발행합니다.',
      `· 저장해 둔 품목별 재고 처리(반품의 불량 선택, 교환 출고지의 회수품 재고 처리)가 있으면 지워지니 ${to}에서 다시 고릅니다.`,
      '· 고객마다 앱 알림이 갑니다. 환불·재출고를 시작하기 전에는 다시 바꿀 수 있지만, 이미 간 알림과 취소된 배송비 청구는 돌아오지 않습니다.',
      '지금 바꿀 수 없는 건은 바뀌지 않고 결과표에 이유가 남습니다.',
    ].join('\n'),
    confirmLabel: `${count}건 ${to}으로 바꾸기`,
    cancelLabel: CLAIM_CHANGE_BACK_LABEL,
  };
}

/**
 * 일괄 전환 입력을 확인한다. 화면의 사전 확인과 서버 액션이 같은 규칙을 쓴다.
 * 고객 합의는 근거 글(2~500자)로 받는다 — '모두 합의했습니다' 체크는 어디에도 저장되지 않아 받지 않는다.
 */
export function normalizeAdminClaimBulkConversionForm(
  formData: FormData,
):
  | { ok: true; value: { claimIds: string[]; fromType: ConvertibleClaimType; agreement: string } }
  | { ok: false; error: string } {
  const fromType = readString(formData, 'claimType');
  if (fromType !== 'return' && fromType !== 'exchange') return { ok: false, error: '반품과 교환 요청만 서로 전환할 수 있습니다.' };
  const ids = readClaimIds(formData);
  if (!ids.ok) return ids;
  const agreement = normalizeClaimTypeAgreement(formData.get('agreement'));
  if (agreement === null) return { ok: false, error: '고객 합의 근거를 2자 이상 500자 이하로 입력해주세요.' };
  return { ok: true, value: { claimIds: ids.claimIds, fromType, agreement } };
}

/**
 * 선택한 건을 한 건씩 순서대로 처리한다. 앞 건이 끝나기 전에 다음 건을 시작하지 않는다.
 *
 * 시간은 다음 건을 **시작하기 전**에 본다. 이미 시작한 건은 끝까지 기다린다 — 결제사 취소를
 * 중간에 버리면 결과를 모르는 취소가 남는다. 그래서 시작 조건에 그 건의 최악 시간을 넣는다:
 * 경과 < 예산(45초)이고 경과 + 최악 시간 ≤ 마감(55초)일 때만 시작한다. 시계는 `startedAt`(액션
 * 진입 시점)부터 잰다 — 인증·폼 확인·요청 조회도 같은 함수 시간 안에서 쓴다. 한 건이 미처리가
 * 되면 남은 건도 시작하지 않는다(선택 순서를 건너뛰어 처리하지 않는다).
 */
export async function runAdminClaimBulkSequentially<T>(
  items: readonly T[],
  /** excluded는 그 단계를 쓸 수 없어 손대지 않은 건이다(결과표에 '제외'와 사유). */
  worker: (item: T) => Promise<{ ok: boolean; message: string; excluded?: boolean }>,
  options: {
    budgetMs?: number;
    deadlineMs?: number;
    /** 한 건의 최악 시간. 생략하면 결제사 취소까지 가는 건(가장 긴 경우)으로 본다. */
    reserveMs?: number | ((item: T) => number);
    /** 액션 진입 시점(clock 기준). 생략하면 지금부터 잰다. */
    startedAt?: number;
    clock?: () => number;
  } = {},
): Promise<{ item: T; outcome: AdminClaimBulkOutcome; message: string }[]> {
  const clock = options.clock ?? Date.now;
  const budget = options.budgetMs ?? ADMIN_CLAIM_BULK_TIME_BUDGET_MS;
  const deadline = options.deadlineMs ?? ADMIN_CLAIM_BULK_DEADLINE_MS;
  const reserve = options.reserveMs ?? ADMIN_CLAIM_BULK_PROVIDER_ITEM_RESERVE_MS;
  const reserveOf = typeof reserve === 'function' ? reserve : () => reserve;
  const started = options.startedAt ?? clock();
  const results: { item: T; outcome: AdminClaimBulkOutcome; message: string }[] = [];
  let exhausted = false;

  for (const item of items) {
    if (!exhausted) {
      const elapsed = clock() - started;
      exhausted = elapsed >= budget || elapsed + reserveOf(item) > deadline;
    }
    if (exhausted) {
      results.push({ item, outcome: 'skipped', message: BULK_SKIPPED });
      continue;
    }
    try {
      const result = await worker(item);
      results.push({ item, outcome: result.excluded ? 'excluded' : result.ok ? 'done' : 'failed', message: result.message });
    } catch {
      results.push({ item, outcome: 'failed', message: BULK_FAILED });
    }
  }
  return results;
}

/**
 * 일괄 버튼을 눌렀을 때 보낼지 정한다(화면 쪽 사전 확인). 서버가 같은 규칙으로 다시 검사한다.
 * 지금 단계에서 그 결정을 쓸 수 없는 건은 누른 뒤 거절하지 않고 여기서 미리 뺀다 — 확인창이 몇 건을 처리하고 몇 건을
 * 건너뛰는지 이유와 함께 말하고, 보내는 것은 처리할 건뿐이다. 확인창은 누른 작업의 것 한 번만 띄운다.
 */
export async function planAdminClaimBulkSubmit(
  input: { claimType: OrderClaimType; picks: readonly AdminClaimBulkPick[]; decision: string | null; note: string; autoPickup?: boolean },
  confirm: (request: AdminConfirmRequest) => boolean | Promise<boolean>,
): Promise<
  | { kind: 'invalid'; error: string }
  | { kind: 'dismissed' }
  | { kind: 'submit'; decision: AdminClaimBulkDecision; claimIds: string[]; skipped: AdminClaimBulkSkip[] }
> {
  if (input.picks.length <= 0) return { kind: 'invalid', error: '처리할 요청을 선택해주세요.' };
  if (input.picks.length > ADMIN_CLAIM_BULK_LIMIT) {
    return { kind: 'invalid', error: `한 번에 ${ADMIN_CLAIM_BULK_LIMIT}건까지 처리할 수 있습니다. 선택을 줄여 다시 실행해주세요.` };
  }
  if (!input.decision || !(ADMIN_CLAIM_BULK_DECISIONS as readonly string[]).includes(input.decision)) {
    return { kind: 'invalid', error: '처리할 작업을 선택해주세요.' };
  }
  const decision = input.decision as AdminClaimBulkDecision;
  const note = input.note.trim();
  if (decision === 'reject' && (note.length < 10 || note.length > 200)) {
    return { kind: 'invalid', error: '거부 사유를 10자 이상 200자 이하로 입력해주세요.' };
  }
  const ready: AdminClaimBulkPick[] = [];
  const skipped: AdminClaimBulkSkip[] = [];
  for (const pick of input.picks) {
    const blocker = adminClaimBulkDecisionBlocker(decision, pick.stage);
    if (blocker) skipped.push({ claimId: pick.id, reference: pick.reference, message: blocker });
    else ready.push(pick);
  }
  if (ready.length === 0) return { kind: 'invalid', error: adminClaimBulkDecisionUnavailable(decision) };
  const request = adminClaimBulkConfirmation(input.claimType, decision, { count: ready.length, skipped, note, autoPickup: input.autoPickup });
  return (await confirm(request))
    ? { kind: 'submit', decision, claimIds: ready.map((pick) => pick.id), skipped }
    : { kind: 'dismissed' };
}

/* ===========================================================================
 * 단계 일괄 처리 — 회수 확인·환불 완료 확정·재출고(1027T-033·SHEET-049·SHEET-052)
 *
 * 2026-11-11 사용자 결정(원문): "회수·환불·재출고 일괄 (Recommended)" — "선택 건에 회수 확인·환불 완료 확정(건별
 * 순차 결제 취소)·교환 재출고(행별 택배사·송장) 일괄, 확인창에 건수·환불 합계, 무통장·가상계좌는 제외 사유 표시."
 *
 * 승인·거부와 같은 원칙이다. 쓰기 RPC를 새로 만들지 않고 건마다 단건 경로를 그대로 태운다. 회수 확인은 출고지별
 * 회수 확인(실제 입고일), 환불 완료 확정은 단건 [환불 접수]·[환불 완료 확정] 액션(결제사 취소 오케스트레이터 →
 * finalizer), 재출고는 배송 건 단위 service RPC(최종 주소 10분 결속)다. 확인창의 건수·환불 합계와 제외 사유는
 * 서버가 읽기 RPC(admin_order_claim_bulk_context)로 계산하고, 실행 직전에 건마다 다시 읽어 확인한 금액과 다르면
 * 처리하지 않는다. 결제사 취소는 되돌릴 수 없으므로 일부가 실패해도 나머지를 되돌리지 않고 건별 결과로 보인다.
 * ======================================================================== */

export const ADMIN_CLAIM_BULK_STEPS = ['collect', 'refund', 'reship'] as const;
export type AdminClaimBulkStep = (typeof ADMIN_CLAIM_BULK_STEPS)[number];

export const ADMIN_CLAIM_BULK_STEP_LABELS: Record<AdminClaimBulkStep, string> = {
  collect: '회수 확인',
  refund: '환불 완료 확정',
  reship: '재출고',
};

/** 목록마다 쓰는 단계. 취소에는 회수가, 교환에는 환불이 없다. */
export function adminClaimBulkSteps(claimType: OrderClaimType): readonly AdminClaimBulkStep[] {
  if (claimType === 'cancel') return ['refund'];
  if (claimType === 'return') return ['collect', 'refund'];
  return ['collect', 'reship'];
}

export function isAdminClaimBulkStep(value: unknown): value is AdminClaimBulkStep {
  return typeof value === 'string' && (ADMIN_CLAIM_BULK_STEPS as readonly string[]).includes(value);
}

/** 재출고 일괄은 여러 고객의 최종 주소를 한 화면에 연다. 노출 범위와 10분 확인 시간을 줄이려 20건으로 묶는다. */
export const ADMIN_CLAIM_BULK_RESHIP_LIMIT = 20;
/** 환불 완료 확정 한 건의 최악 시간: 환불 접수(DB) + 결제사 사전 조회·취소·사후 조회 + 정합화·원장. */
export const ADMIN_CLAIM_BULK_REFUND_ITEM_RESERVE_MS = ADMIN_CLAIM_BULK_PROVIDER_ITEM_RESERVE_MS + ADMIN_CLAIM_BULK_DB_ITEM_RESERVE_MS;

/** 서버가 읽은 출고지(배송 건) 회수 사실. */
export interface AdminClaimBulkCollection {
  shipmentId: string;
  originName: string;
  collectedAt: string | null;
  receivedOn: string | null;
  /** 회수 생략(ADR-0041)으로 이미 재출고한 배송 건. */
  waived: boolean;
  returnAddressReady: boolean;
  /** 회수 묶음(배송 건 × 반품지, S36-040). 둘 이상이면 일괄 회수 확인도 묶음마다 한다. 없으면 묶음 하나(배송 건 키)다. */
  bundles?: AdminClaimBulkCollectionBundle[];
}

/** 서버가 읽은 회수 묶음 하나. returnName이 비면 출고지 반품 주소를 쓰는 묶음이다. */
export interface AdminClaimBulkCollectionBundle {
  bundleId: string;
  returnName: string;
  collectedAt: string | null;
  returnAddressReady: boolean;
}

/** 단계 일괄 처리가 읽는 한 요청의 사실(admin_order_claim_bulk_context). */
export interface AdminClaimBulkContext {
  claimId: string;
  reference: number;
  orderId: string;
  claimType: OrderClaimType;
  stage: OrderClaimStage;
  collectionPolicy: 'origin' | 'legacy' | null;
  collectionRequired: boolean;
  collections: AdminClaimBulkCollection[];
  paymentProvider: string | null;
  /** 결제사에 취소를 발행할 금액(환불 원장 금액, 원장이 없으면 결제 금액 − 반품배송비 차감 판정). 결제가 없으면 null이다. */
  refundAmount: number | null;
  /** 반품배송비 차감액(ADR-0031). 차감하지 않으면 null — 확인창은 지금 그대로다. */
  refundDeductionAmount?: number | null;
  /** 고른 상품만 돌려주는 부분 반품(ADR-0047). 환불 금액은 남은 결제 금액이 아니라 고른 몫(차감 뒤)이다(CLM-136). */
  partialReturn?: boolean;
  /** 환불 일괄에서 뺄 사유 코드. null이면 결제사 취소로 확정할 수 있다. */
  refundBlocker: string | null;
}

const CLAIM_TYPES = new Set<string>(['cancel', 'return', 'exchange']);
const CLAIM_STAGES = new Set<string>(['requested', 'in_review', 'collecting', 'collected', 'on_hold', 'processing', 'needs_review', 'completed', 'rejected', 'withdrawn']);

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function nullableText(value: unknown): string | null | undefined {
  return value === null || value === undefined ? null : typeof value === 'string' ? value : undefined;
}

/** RPC 응답을 좁힌다. 모양이 하나라도 어긋나면 null — 확인창에 지어낸 값을 보이지 않는다. */
export function parseAdminClaimBulkContexts(value: unknown): AdminClaimBulkContext[] | null {
  if (!Array.isArray(value)) return null;
  const contexts: AdminClaimBulkContext[] = [];
  for (const row of value) {
    if (!record(row) || typeof row.claimId !== 'string' || !isUuid(row.claimId)
      || typeof row.orderId !== 'string' || !isUuid(row.orderId)
      || typeof row.claimType !== 'string' || !CLAIM_TYPES.has(row.claimType)
      || typeof row.stage !== 'string' || !CLAIM_STAGES.has(row.stage)
      || !Array.isArray(row.collections)) return null;
    const reference = Number(row.reference);
    const refundAmount = row.refundAmount === null || row.refundAmount === undefined ? null : Number(row.refundAmount);
    const paymentProvider = nullableText(row.paymentProvider);
    const refundBlocker = nullableText(row.refundBlocker);
    if (!Number.isSafeInteger(reference) || reference <= 0 || paymentProvider === undefined || refundBlocker === undefined
      || (refundAmount !== null && (!Number.isSafeInteger(refundAmount) || refundAmount < 0))) return null;
    const collections: AdminClaimBulkCollection[] = [];
    for (const collection of row.collections) {
      const collectedAt = record(collection) ? nullableText(collection.collectedAt) : undefined;
      const receivedOn = record(collection) ? nullableText(collection.receivedOn) : undefined;
      if (!record(collection) || typeof collection.shipmentId !== 'string' || !isUuid(collection.shipmentId)
        || typeof collection.originName !== 'string' || collectedAt === undefined || receivedOn === undefined) return null;
      /* 묶음 키가 없는 응답(이 기능 전 DB)은 묶음 하나로 본다 — 배송 건 키로 확인한다. */
      const bundles: AdminClaimBulkCollectionBundle[] = [];
      for (const bundle of Array.isArray(collection.bundles) ? collection.bundles : []) {
        const bundleCollectedAt = record(bundle) ? nullableText(bundle.collectedAt) : undefined;
        if (!record(bundle) || typeof bundle.bundleId !== 'string' || !isUuid(bundle.bundleId) || bundleCollectedAt === undefined
          || (bundle.returnName !== undefined && typeof bundle.returnName !== 'string')) return null;
        bundles.push({ bundleId: bundle.bundleId, returnName: typeof bundle.returnName === 'string' ? bundle.returnName : '',
          collectedAt: bundleCollectedAt, returnAddressReady: bundle.returnAddressReady === true });
      }
      collections.push({
        shipmentId: collection.shipmentId, originName: collection.originName, collectedAt, receivedOn,
        waived: collection.waived === true, returnAddressReady: collection.returnAddressReady === true, bundles,
      });
    }
    const deduction = record(row.refundDeduction) && row.refundDeduction.applicable === true
      && typeof row.refundDeduction.deductionAmount === 'number' && Number.isSafeInteger(row.refundDeduction.deductionAmount)
      && row.refundDeduction.deductionAmount > 0
      ? row.refundDeduction.deductionAmount
      : null;
    contexts.push({
      ...(deduction !== null ? { refundDeductionAmount: deduction } : {}),
      ...(row.partialReturn === true ? { partialReturn: true } : {}),
      claimId: row.claimId,
      reference,
      orderId: row.orderId,
      claimType: row.claimType as OrderClaimType,
      stage: row.stage as OrderClaimStage,
      collectionPolicy: row.collectionPolicy === 'origin' || row.collectionPolicy === 'legacy' ? row.collectionPolicy : null,
      collectionRequired: row.collectionRequired === true,
      collections,
      paymentProvider,
      refundAmount,
      refundBlocker,
    });
  }
  return contexts;
}

/* ---- 회수 확인 ------------------------------------------------------------- */

/**
 * 이번에 회수 확인할 출고지 하나. 레거시 회수(출고지별 회수 이전 요청)는 shipmentId가 null인 요청 전체다.
 * 반품지가 갈린 배송 건(S36-040)은 회수 묶음마다 한 줄이고 bundleId가 있다. 묶음이 하나면 bundleId는 null(배송 건 키)이다.
 */
export interface AdminClaimBulkCollectTarget {
  shipmentId: string | null;
  originName: string | null;
  bundleId?: string | null;
  /** 묶음의 반품지 이름. 빈 문자열이면 출고지 반품 주소다. */
  returnName?: string | null;
}

export interface AdminClaimBulkCollectPlan {
  targets: AdminClaimBulkCollectTarget[];
  /** 남은 출고지 가운데 일괄에서 뺀 것과 그 사유. */
  skipped: { originName: string; reason: string }[];
  /** 요청 전체를 뺄 사유. null이면 targets를 처리한다. */
  blocker: string | null;
}

/* 출고지별 회수 확인 RPC가 받는 단계와 같다(admin_record_order_claim_origin_collection). */
const ORIGIN_COLLECTABLE_STAGES = new Set<OrderClaimStage>(['collecting', 'collected', 'processing', 'needs_review']);
export const ADMIN_CLAIM_BULK_WAIVED_ORIGIN_REASON = '회수 생략으로 결정한 출고지입니다. 늦게 도착했으면 요청이 열려 있는 동안 상세에서 입고를 확인해주세요(재고는 바뀌지 않습니다).';
export const ADMIN_CLAIM_BULK_RETURN_ADDRESS_REASON = '회수 주소가 없습니다. 상품의 반품/교환지나 출고지 설정의 반품 주소를 등록한 뒤 확인해주세요.';

function collectBlocked(reason: string): AdminClaimBulkCollectPlan {
  return { targets: [], skipped: [], blocker: reason };
}

/** 한 요청에서 일괄 회수 확인할 출고지. 서버가 실행 직전에 같은 판정을 다시 하고, 최종 판정은 RPC다. */
export function adminClaimBulkCollectPlan(context: AdminClaimBulkContext): AdminClaimBulkCollectPlan {
  if (context.claimType === 'cancel') return collectBlocked('취소 요청에는 회수 확인이 없습니다.');
  if (context.stage === 'on_hold') return collectBlocked('보류 중인 요청입니다. 보류를 해제한 뒤 회수를 확인해주세요.');
  if (context.stage === 'requested' || context.stage === 'in_review') return collectBlocked('승인 전 요청입니다. 승인한 뒤 회수를 확인해주세요.');
  if (context.stage === 'completed' || context.stage === 'rejected' || context.stage === 'withdrawn') return collectBlocked('종결된 요청입니다.');
  if (context.collectionPolicy === 'legacy') {
    return context.stage === 'collecting'
      ? { targets: [{ shipmentId: null, originName: null }], skipped: [], blocker: null }
      : collectBlocked('회수 확인이 이미 끝났습니다.');
  }
  if (context.collectionPolicy !== 'origin') return collectBlocked('회수 정보를 읽지 못했습니다. 상세에서 확인해주세요.');
  if (!context.collectionRequired) return collectBlocked('회수가 필요하지 않은 요청입니다.');
  if (!ORIGIN_COLLECTABLE_STAGES.has(context.stage)) return collectBlocked('회수를 확인할 수 있는 단계가 아닙니다.');
  const targets: AdminClaimBulkCollectTarget[] = [];
  const skipped: AdminClaimBulkCollectPlan['skipped'] = [];
  for (const collection of context.collections) {
    if (collection.collectedAt !== null) continue;
    if (collection.waived) skipped.push({ originName: collection.originName, reason: ADMIN_CLAIM_BULK_WAIVED_ORIGIN_REASON });
    else if ((collection.bundles?.length ?? 0) > 1) {
      /* 반품지가 갈린 배송 건: 묶음마다 다른 창고에 도착하므로 묶음 단위로 고르고 확인한다. */
      for (const bundle of collection.bundles ?? []) {
        if (bundle.collectedAt !== null) continue;
        const target = { shipmentId: collection.shipmentId, originName: collection.originName, bundleId: bundle.bundleId, returnName: bundle.returnName };
        if (!bundle.returnAddressReady) skipped.push({ originName: adminClaimBulkCollectTargetLabel(target), reason: ADMIN_CLAIM_BULK_RETURN_ADDRESS_REASON });
        else targets.push(target);
      }
    }
    else if (!collection.returnAddressReady) skipped.push({ originName: collection.originName, reason: ADMIN_CLAIM_BULK_RETURN_ADDRESS_REASON });
    else targets.push({ shipmentId: collection.shipmentId, originName: collection.originName });
  }
  if (targets.length > 0) return { targets, skipped, blocker: null };
  return { targets, skipped, blocker: skipped.length > 0 ? skipped.map((entry) => `${entry.originName}: ${entry.reason}`).join(' ') : '모든 출고지의 회수 확인이 이미 끝났습니다.' };
}

export function adminClaimBulkCollectTargetLabel(target: AdminClaimBulkCollectTarget) {
  const origin = target.originName ?? '주문 전체';
  return target.bundleId ? `${origin} · ${target.returnName || '출고지 반품 주소'}` : origin;
}

/** 확인창 체크 키. 회수 묶음이면 묶음, 아니면 배송 건(레거시는 주문 전체) 단위다. */
export function adminClaimBulkCollectTargetKey(claimId: string, target: AdminClaimBulkCollectTarget) {
  return `${claimId}:${target.bundleId ?? target.shipmentId ?? 'order'}`;
}

/* ---- 환불 완료 확정 -------------------------------------------------------- */

/** 환불 일괄에서 뺀 사유 코드(admin_order_claim_bulk_context.refundBlocker) → 운영자 문구. */
export const ADMIN_CLAIM_BULK_REFUND_BLOCKERS: Record<string, string> = {
  exchange_has_no_refund: '교환에는 환불이 없습니다.',
  claim_on_hold: '보류 중인 요청입니다. 보류를 해제한 뒤 처리해주세요.',
  claim_not_approved: '승인 전 요청입니다. 승인과 회수 확인 뒤에 환불을 확정합니다.',
  claim_closed: '거부·철회로 종결된 요청입니다.',
  refund_completed: '이미 환불 완료가 기록된 요청입니다.',
  refund_record_only: '이미 종결된 요청입니다. 환불 완료 기록만 남았으면 상세에서 기록해주세요.',
  claim_collections_incomplete: '모든 출고지의 회수 확인이 끝나지 않았습니다. 회수를 먼저 확인해주세요.',
  payment_missing: '결제 내역이 없는 주문입니다. 주문 통합검색에서 처리 상태를 확인해주세요.',
  bank_transfer: '무통장 입금 결제는 결제사 취소가 없습니다. 상세의 무통장 환불 처리와 환불 송금 대기에서 계좌 송금으로 처리합니다.',
  virtual_account: '가상계좌 결제는 환불계좌가 필요해 결제사 취소를 한꺼번에 요청하지 않습니다. 상세에서 처리해주세요.',
  korpay: '코페이 결제는 결제사 취소를 자동으로 요청할 수 없습니다. 상세의 결제사 취소 접수 양식으로 이메일 접수한 뒤 확정해주세요.',
  provider_unsupported: '자동 취소를 지원하지 않는 결제입니다. 상세에서 확인해주세요.',
  refund_method_bank_transfer: '계좌 송금으로 접수된 환불이라 결제사 취소를 요청하지 않습니다. 상세에서 처리해주세요.',
  refund_ledger_missing: '환불 기록이 없는 요청입니다. 상세에서 결제 내역을 확인해주세요.',
  claim_not_refundable: '환불을 확정할 수 있는 단계가 아닙니다.',
  partial_return_in_progress: '이미 환불 접수한 부분 반품입니다. 상세의 환불 단계에서 [환불 완료 확정]을 눌러 처리해주세요. 결제사가 부분 취소를 받지 않은 요청도 상세의 "부분 반품" 칸에서 처리합니다.',
  partial_return_plan_unavailable: '부분 반품 환불 금액을 계산하지 못했습니다. 상세의 "부분 반품" 칸에서 막힌 이유(결제 수단·상품 상태)를 확인한 뒤 처리해주세요.',
};

export function adminClaimBulkRefundBlockerMessage(code: string) {
  return ADMIN_CLAIM_BULK_REFUND_BLOCKERS[code] ?? '환불을 확정할 수 없는 요청입니다. 상세에서 확인해주세요.';
}

/** 확인창·결과표·주문 상세 타임라인의 결제 칸 이름(결제사 이름표 한 곳에서 온다). 모르는 값은 영문 코드를 그대로 보이지 않고 '그 밖의 결제'라 부른다. */
export function adminClaimBulkProviderLabel(provider: string | null) {
  return provider ? paymentProviderValueLabel(provider) ?? '그 밖의 결제' : '결제 없음';
}

/** 확인창의 환불 행. 금액은 서버가 읽은 값이다. */
export interface AdminClaimBulkRefundRow {
  claimId: string;
  reference: string;
  providerLabel: string;
  amount: number | null;
  /** 반품배송비 차감액(ADR-0031). 금액(amount)은 이미 뺀 값이다. */
  deductionAmount?: number | null;
  /** 부분 반품(ADR-0047) — 금액은 고른 상품 몫이고 결제사에는 그 금액만 부분 취소한다. */
  partialReturn?: boolean;
  /** 반품 품목과 재고 처리 선택(QNA-035). 반품이고 처리할 행일 때만 싣는다 — 없으면 확인창은 선택 칸 없이 지금처럼 전부 복원한다. */
  items?: ClaimDefectiveItem[];
  /** null이면 처리, 아니면 결과표에 남길 제외 사유. */
  blocker: string | null;
}

/** 확인창이 실행에 보내는 불량 품목. 화면에 보이는 값(`고른 값 ?? 저장된 선택`)과 같아야 한다 — 저장된 불량이 조용히 복원으로 바뀌지 않게. */
export function adminClaimBulkDefectiveItemIds(items: readonly ClaimDefectiveItem[], chosen: Readonly<Record<string, boolean>>) {
  return items.filter((item) => chosen[item.orderItemId] ?? item.defective).map((item) => item.orderItemId);
}

export interface AdminClaimBulkRefundTotals {
  count: number;
  amount: number;
  byProvider: { label: string; count: number; amount: number }[];
}

/** 처리할 행의 건수·합계(결제사별). 서버 액션이 계산해 확인창에 넘긴다. */
export function adminClaimBulkRefundTotals(rows: readonly AdminClaimBulkRefundRow[]): AdminClaimBulkRefundTotals {
  const byProvider = new Map<string, { label: string; count: number; amount: number }>();
  let count = 0;
  let amount = 0;
  for (const row of rows) {
    if (row.blocker !== null || row.amount === null) continue;
    count += 1;
    amount += row.amount;
    const entry = byProvider.get(row.providerLabel) ?? { label: row.providerLabel, count: 0, amount: 0 };
    entry.count += 1;
    entry.amount += row.amount;
    byProvider.set(row.providerLabel, entry);
  }
  return { count, amount, byProvider: [...byProvider.values()] };
}

/* ---- 취소 일괄 승인 -------------------------------------------------------- */

/*
 * 취소 승인 뒤에 일어나는 일은 결제 방식에 따라 셋으로 갈린다(`issueApprovedClaimCancellation`). 확인창은 환불 확정 창과 같은 방식으로
 * 건수·금액·건너뛰는 건과 이유를 서버가 읽어 먼저 보이되, 결제사로 나가는 돈과 나가지 않는 돈을 한데 더하지 않고 나눠 보인다.
 * 금액은 환불 확정 창과 같은 읽기 값이다(admin_order_claim_bulk_context의 refundAmount — 환불 기록이 없을 때는 결제 금액에서
 * 이미 부분 취소한 금액을 뺀 남은 금액). 실행은 지금 그대로 `bulkDecideOrderClaimsAction`(승인)이 건마다 단건 경로를 탄다.
 */

/**
 * 승인 뒤에 일어나는 일의 종류.
 * - provider: 토스·나이스페이. 승인하는 즉시 결제사에 전액 취소를 요청하고, 결제사 조회로 확인되면 주문 취소·재고 복원까지 끝난다.
 * - order: 결제 전 주문(결제 없음). 결제사 취소 없이 승인 직후 주문 취소·재고 복원까지 끝난다.
 * - manual: 무통장 입금·코페이 등. 승인만 하고 환불은 따로 진행한다(계좌 송금·결제사 접수 양식). 이 금액은 결제사로 나가지 않는다.
 */
export type AdminClaimBulkApproveKind = 'provider' | 'manual' | 'order';

/** 승인 확인창의 행. */
export interface AdminClaimBulkApproveRow {
  claimId: string;
  reference: string;
  providerLabel: string;
  /** 환불할 금액(남은 결제 금액). 결제가 없는 주문이면 null이다. kind가 manual이면 이 금액은 결제사로 나가지 않는다. */
  amount: number | null;
  kind: AdminClaimBulkApproveKind;
  /** 승인 뒤에 이어지는 일 한 줄(확인창 표의 '처리' 칸). */
  effect: string;
  /** null이면 승인하고, 아니면 건너뛰는 이유. */
  blocker: string | null;
}

/** 결제 방식에 따라 승인 뒤에 일어나는 일. 코드가 가르는 그대로다(`issueApprovedClaimCancellation`). */
export function adminClaimBulkApproveEffect(provider: string | null): { kind: AdminClaimBulkApproveKind; effect: string } {
  if (provider === null) return { kind: 'order', effect: '승인하고 주문을 바로 취소합니다(결제 전 주문이라 결제사 취소는 없습니다)' };
  if (providerCancelsAutomatically(provider)) return { kind: 'provider', effect: `승인하고 ${automatedCancelProviderLabel(provider)} 전액 취소를 요청합니다` };
  if (provider === 'bank_transfer') return { kind: 'manual', effect: '승인만 합니다(환불은 계좌 송금으로 따로 진행합니다)' };
  if (provider === 'korpay') return { kind: 'manual', effect: '승인만 합니다(결제사 취소는 접수 양식으로 따로 진행합니다)' };
  return { kind: 'manual', effect: '승인합니다(결제 처리는 결과표에서 확인합니다)' };
}

/** 확인창 합계의 묶음 이름. 어느 묶음이 결제사로 나가는 돈인지가 이름에서 갈린다. */
export const ADMIN_CLAIM_BULK_APPROVE_GROUP_LABELS: Record<AdminClaimBulkApproveKind, string> = {
  provider: '결제사로 바로 취소',
  manual: '승인만 하고 환불은 따로 진행',
  order: '주문이 바로 취소되는 결제 전 주문',
};

export interface AdminClaimBulkApproveGroup {
  kind: AdminClaimBulkApproveKind;
  count: number;
  /** 그 묶음의 환불 금액 합. 결제 전 주문(order)은 금액이 없어 0이다. */
  amount: number;
  byProvider: { label: string; count: number; amount: number }[];
}

export interface AdminClaimBulkApproveTotals {
  /** 승인하는 건 전체. */
  count: number;
  /** 결제사에 바로 취소를 요청하는 건(provider)의 금액 합 — 확인창의 취소 금액과 승인 버튼의 금액이다. 승인만 하는 건의 환불 금액은 결제사로 나가지 않아 넣지 않는다. */
  amount: number;
  /** 건이 있는 묶음만, 결제사 취소 → 승인만 → 결제 전 주문 순서. */
  groups: AdminClaimBulkApproveGroup[];
}

const APPROVE_GROUP_ORDER: readonly AdminClaimBulkApproveKind[] = ['provider', 'manual', 'order'];

/** 승인할 행의 건수와 금액 합계를 결제 방식(묶음)별로 낸다. 건너뛰는 행은 세지 않고, 결제가 없는 주문은 건수만 센다. */
export function adminClaimBulkApproveTotals(rows: readonly AdminClaimBulkApproveRow[]): AdminClaimBulkApproveTotals {
  const groups = new Map<AdminClaimBulkApproveKind, { group: AdminClaimBulkApproveGroup; byProvider: Map<string, AdminClaimBulkApproveGroup['byProvider'][number]> }>();
  let count = 0;
  for (const row of rows) {
    if (row.blocker !== null) continue;
    count += 1;
    const amount = row.kind === 'order' ? 0 : row.amount ?? 0;
    const bucket = groups.get(row.kind) ?? { group: { kind: row.kind, count: 0, amount: 0, byProvider: [] }, byProvider: new Map() };
    bucket.group.count += 1;
    bucket.group.amount += amount;
    const entry = bucket.byProvider.get(row.providerLabel) ?? { label: row.providerLabel, count: 0, amount: 0 };
    entry.count += 1;
    entry.amount += amount;
    bucket.byProvider.set(row.providerLabel, entry);
    groups.set(row.kind, bucket);
  }
  const ordered = APPROVE_GROUP_ORDER.flatMap((kind) => {
    const bucket = groups.get(kind);
    return bucket ? [{ ...bucket.group, byProvider: [...bucket.byProvider.values()] }] : [];
  });
  return { count, amount: ordered.find((group) => group.kind === 'provider')?.amount ?? 0, groups: ordered };
}

/* ---- 화면과 서버 사이의 계약 ---------------------------------------------- */

export interface AdminClaimBulkCollectRow {
  claimId: string;
  reference: string;
  targets: AdminClaimBulkCollectTarget[];
  skipped: { originName: string; reason: string }[];
  blocker: string | null;
}

export type AdminClaimBulkStepPreview =
  | { step: 'collect'; rows: AdminClaimBulkCollectRow[] }
  | { step: 'refund'; rows: AdminClaimBulkRefundRow[]; totals: AdminClaimBulkRefundTotals }
  | { step: 'approve'; rows: AdminClaimBulkApproveRow[]; totals: AdminClaimBulkApproveTotals };

export type AdminClaimBulkStepPreviewState = { preview: AdminClaimBulkStepPreview; error?: undefined } | { error: string; preview?: undefined };

function readIds(value: unknown, limit: number): { ok: true; claimIds: string[] } | { ok: false; error: string } {
  if (!Array.isArray(value)) return { ok: false, error: '처리할 요청을 선택해주세요.' };
  const claimIds: string[] = [];
  for (const raw of value) {
    const id = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    if (!isUuid(id)) return { ok: false, error: '선택한 요청을 확인하지 못했습니다. 새로고침한 뒤 다시 선택해주세요.' };
    if (!claimIds.includes(id)) claimIds.push(id);
  }
  if (claimIds.length === 0) return { ok: false, error: '처리할 요청을 선택해주세요.' };
  if (claimIds.length > limit) return { ok: false, error: `한 번에 ${limit}건까지 처리할 수 있습니다. 선택을 줄여 다시 실행해주세요.` };
  return { ok: true, claimIds };
}

function readClaimTypeValue(value: unknown): OrderClaimType | null {
  return value === 'cancel' || value === 'return' || value === 'exchange' ? value : null;
}

/** 확인창 열기 요청. 단계가 그 목록에서 쓸 수 있는지까지 본다. */
export function normalizeAdminClaimBulkStepPreviewInput(input: unknown):
  | { ok: true; value: { claimType: OrderClaimType; step: AdminClaimBulkStep; claimIds: string[] } }
  | { ok: false; error: string } {
  if (!record(input)) return { ok: false, error: '처리할 작업을 선택해주세요.' };
  const claimType = readClaimTypeValue(input.claimType);
  if (!claimType) return { ok: false, error: '목록을 새로고침한 뒤 다시 실행해주세요.' };
  if (!isAdminClaimBulkStep(input.step) || !adminClaimBulkSteps(claimType).includes(input.step)) return { ok: false, error: '처리할 작업을 선택해주세요.' };
  const ids = readIds(input.claimIds, input.step === 'reship' ? ADMIN_CLAIM_BULK_RESHIP_LIMIT : ADMIN_CLAIM_BULK_LIMIT);
  if (!ids.ok) return ids;
  return { ok: true, value: { claimType, step: input.step, claimIds: ids.claimIds } };
}

/** 취소 승인 확인창 열기 요청. 취소 목록만 쓴다. */
export function normalizeAdminClaimBulkApprovePreviewInput(input: unknown):
  | { ok: true; value: { claimType: 'cancel'; claimIds: string[] } }
  | { ok: false; error: string } {
  if (!record(input)) return { ok: false, error: '처리할 작업을 선택해주세요.' };
  if (readClaimTypeValue(input.claimType) !== 'cancel') return { ok: false, error: '목록을 새로고침한 뒤 다시 실행해주세요.' };
  const ids = readIds(input.claimIds, ADMIN_CLAIM_BULK_LIMIT);
  if (!ids.ok) return ids;
  return { ok: true, value: { claimType: 'cancel', claimIds: ids.claimIds } };
}

/* 단건 회수 확인 메모(normalizeAdminClaimEvidenceForm)와 같은 규칙이다. 줄바꿈·탭 밖의 제어 문자는 받지 않는다. */
function hasControlCharacter(value: string) {
  return Array.from(value).some((character) => {
    const code = character.charCodeAt(0);
    return (code < 32 && ![9, 10, 13].includes(code)) || code === 127;
  });
}

/**
 * 일괄 회수 확인 실행. 고른 요청마다 확인창에서 본 출고지(shipmentIds, 레거시는 빈 배열)와 반품지가 갈린 배송 건의
 * 회수 묶음(bundleIds, 선택), 공통 입고일·메모를 받는다. 메모(evidence)는 선택이고 단건 회수 확인과 같은 규칙(500자 안, 표시할 수 없는 문자 거절)이다.
 * 비우면 빈 글로 보낸다 — 고른 출고지마다 단건 경로가 빈 글로 남긴다.
 */
export function normalizeAdminClaimBulkCollectInput(input: unknown, now: Date = new Date()):
  | { ok: true; value: { claimType: OrderClaimType; receivedOn: string; evidence: string; items: { claimId: string; shipmentIds: string[]; bundleIds: string[] }[] } }
  | { ok: false; error: string } {
  if (!record(input) || !Array.isArray(input.items)) return { ok: false, error: '처리할 요청을 선택해주세요.' };
  const claimType = readClaimTypeValue(input.claimType);
  if (claimType !== 'return' && claimType !== 'exchange') return { ok: false, error: '반품과 교환 요청만 회수를 확인합니다.' };
  /* 일괄은 입고일을 비워 둘 수 없다 — 확인창에 보인 날짜가 그대로 기산점이 된다. */
  const receivedOn = normalizeAdminClaimReceivedOn(input.receivedOn, now);
  if (!receivedOn.ok || receivedOn.value === null) return { ok: false, error: '실제 입고일은 오늘이나 그 이전 날짜로 입력해주세요.' };
  const evidence = typeof input.evidence === 'string' ? input.evidence.trim() : '';
  if (evidence.length > 500) return { ok: false, error: ADMIN_CLAIM_MEMO_TOO_LONG };
  if (hasControlCharacter(evidence)) return { ok: false, error: ADMIN_CLAIM_MEMO_UNREADABLE };
  const ids = readIds(input.items.map((item) => (record(item) ? item.claimId : null)), ADMIN_CLAIM_BULK_LIMIT);
  if (!ids.ok) return ids;
  if (ids.claimIds.length !== input.items.length) return { ok: false, error: '같은 요청이 두 번 선택됐습니다. 새로고침한 뒤 다시 선택해주세요.' };
  const items: { claimId: string; shipmentIds: string[]; bundleIds: string[] }[] = [];
  const readKeys = (value: unknown): string[] | null => {
    if (!Array.isArray(value)) return null;
    const keys: string[] = [];
    for (const raw of value) {
      const id = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
      if (!isUuid(id) || keys.includes(id)) return null;
      keys.push(id);
    }
    return keys;
  };
  for (const [index, raw] of (input.items as Record<string, unknown>[]).entries()) {
    const shipmentIds = readKeys(raw.shipmentIds);
    const bundleIds = raw.bundleIds === undefined ? [] : readKeys(raw.bundleIds);
    if (!shipmentIds || !bundleIds) return { ok: false, error: '회수 확인할 출고지를 다시 골라주세요.' };
    items.push({ claimId: ids.claimIds[index], shipmentIds, bundleIds });
  }
  return { ok: true, value: { claimType, receivedOn: receivedOn.value, evidence, items } };
}

/** 일괄 환불 완료 확정 실행. 요청마다 확인창에서 본 금액을 함께 받아, 실행 직전 금액과 다르면 처리하지 않는다. */
export function normalizeAdminClaimBulkRefundInput(input: unknown):
  | { ok: true; value: { claimType: OrderClaimType; items: { claimId: string; expectedAmount: number; defectiveItemIds?: string[] }[] } }
  | { ok: false; error: string } {
  if (!record(input) || !Array.isArray(input.items)) return { ok: false, error: '처리할 요청을 선택해주세요.' };
  const claimType = readClaimTypeValue(input.claimType);
  if (claimType !== 'cancel' && claimType !== 'return') return { ok: false, error: '취소와 반품 요청만 환불을 확정합니다.' };
  const ids = readIds(input.items.map((item) => (record(item) ? item.claimId : null)), ADMIN_CLAIM_BULK_LIMIT);
  if (!ids.ok) return ids;
  if (ids.claimIds.length !== input.items.length) return { ok: false, error: '같은 요청이 두 번 선택됐습니다. 새로고침한 뒤 다시 선택해주세요.' };
  const items: { claimId: string; expectedAmount: number; defectiveItemIds?: string[] }[] = [];
  for (const [index, raw] of (input.items as Record<string, unknown>[]).entries()) {
    const expectedAmount = typeof raw.expectedAmount === 'number' ? raw.expectedAmount : Number.NaN;
    if (!Number.isSafeInteger(expectedAmount) || expectedAmount < 0) return { ok: false, error: '확인한 환불 금액을 읽지 못했습니다. 확인창을 다시 열어주세요.' };
    /* 품목별 재고 처리(QNA-035): 배열이 있으면 '선택했다'는 뜻이다(빈 배열 = 전부 판매 재고 복원). 없으면 지금처럼 선택 없이 처리한다. */
    if (raw.defectiveItemIds === undefined) { items.push({ claimId: ids.claimIds[index], expectedAmount }); continue; }
    const defective = Array.isArray(raw.defectiveItemIds) && raw.defectiveItemIds.length <= 200
      ? raw.defectiveItemIds.map((id) => (typeof id === 'string' && isUuid(id) ? id.toLowerCase() : null))
      : null;
    if (!defective || defective.some((id) => id === null) || new Set(defective).size !== defective.length) {
      return { ok: false, error: '불량으로 고른 품목을 읽지 못했습니다. 확인창을 다시 열어주세요.' };
    }
    items.push({ claimId: ids.claimIds[index], expectedAmount, defectiveItemIds: defective as string[] });
  }
  return { ok: true, value: { claimType, items } };
}

/** 미처리(시간 예산) 건을 이어서 보낼지. 한 번에 한 건도 처리하지 못했으면 멈춘다(무한 반복 방지). */
export function adminClaimBulkContinuation<T extends { outcome: AdminClaimBulkOutcome }>(results: readonly T[]) {
  const skipped = results.filter((result) => result.outcome === 'skipped');
  const progressed = results.some((result) => result.outcome !== 'skipped');
  return { skipped, continue: skipped.length > 0 && progressed };
}

/* ---- 재출고 ---------------------------------------------------------------- */

/*
 * 재출고 일괄(SHEET-052)은 (요청 × 배송 건) 한 줄마다 택배사·운송장·재출고 옵션을 받아 배송 건 단위 재출고
 * service RPC를 순서대로 부른다(ADR-0041). 같은 요청의 다음 배송 건은 앞 재출고로 요청 버전이 바뀌므로 최종 주소
 * 확인을 다시 받아(주소가 처음 확인한 것과 같을 때만) 이어서 보낸다. 회수 생략(하자·오배송, 사진 필요)은 상세에서만 한다.
 * 이 목록은 주소를 싣지 않는다 — 주소는 확인창에서 연락처 경로(최종 주소 확인, 10분)로만 연다.
 */
export interface AdminClaimBulkReshipOption {
  id: string;
  label: string;
}

export interface AdminClaimBulkReshipItem {
  orderItemId: string;
  name: string;
  variantName: string | null;
  qty: number;
  /** 기본으로 고를 재출고 옵션(지금 주문 품목의 옵션). */
  currentVariantId: string;
  options: AdminClaimBulkReshipOption[];
  /** 상세의 회수품 재고 처리에서 불량으로 고른 품목(CLM-046). 재출고 때 판매 재고로 되돌리지 않고 불량 재고에 기록된다. */
  defective?: boolean;
}

export interface AdminClaimBulkReshipRow {
  /** 배송 건(출고지). null이면 배송 건 없는 옛 주문 전체다. */
  shipmentId: string | null;
  originName: string | null;
  /** 회수 생략을 이미 결정한 배송 건. 재출고는 그 결정대로 회수품 재고를 복원하지 않는다(요청에 사유·사진을 다시 싣지 않는다). */
  waived: boolean;
  items: AdminClaimBulkReshipItem[];
}

export interface AdminClaimBulkReshipClaim {
  claimId: string;
  orderId: string;
  reference: string;
  rows: AdminClaimBulkReshipRow[];
  /** 일괄에서 뺀 배송 건과 사유(회수 확인 전 — 회수 생략은 상세에서). */
  skipped: { originName: string; reason: string }[];
}

export type AdminClaimBulkReshipLoad =
  | {
    actorId: string;
    carriers: { code: string; label: string }[];
    claims: AdminClaimBulkReshipClaim[];
    excluded: { claimId: string; reference: string | null; reason: string }[];
    error?: undefined;
  }
  | { error: string; actorId?: undefined };

export const ADMIN_CLAIM_BULK_RESHIP_WAIVER_REASON = '회수 확인 전 출고지입니다. 하자·오배송의 회수 없이 재출고는 근거 사진이 필요해 상세에서 처리합니다.';
export const ADMIN_CLAIM_BULK_RESHIP_DECISION_REASON = '주문제작 상품이 있는 회수 확인 전 출고지입니다. 상세에서 회수 생략을 먼저 결정해 교환품 제작을 시작합니다.';
export const ADMIN_CLAIM_BULK_RESHIP_PRODUCTION_REASON = '교환품 제작이 끝나지 않은 출고지입니다. 주문제작 처리에서 제작을 마친 뒤 재출고합니다.';
export const ADMIN_CLAIM_BULK_RESHIP_COLLECTION_REASON = '회수 확인 전 출고지입니다. 회수를 확인한 뒤 재출고합니다.';
export const ADMIN_CLAIM_BULK_RESHIP_PARTIAL_REASON = '일부 반품지만 입고된 출고지입니다. 남은 반품지의 입고를 확인한 뒤 재출고합니다.';
/* 하자·오배송 교환의 회수 상품은 결정 없이 판매 재고로 되돌리지 않는다(CLM-046). 검수 결과를 보고 고르는 일이라 일괄에서 대신 정하지 않는다. */
export const ADMIN_CLAIM_BULK_RESHIP_STOCK_DECISION_REASON = '하자·오배송 교환의 회수 상품입니다. 상세에서 회수품 재고 처리(불량 분리 또는 정상 재고 복원)를 먼저 저장한 뒤 재출고합니다.';

/** 한 줄의 재출고 입력. 화면이 보내기 전에 확인하고, 형식은 DB가 다시 본다. */
export function adminClaimBulkReshipRowError(input: { carrier: string; trackingNumber: string; items: readonly { variantId: string }[] }) {
  if (!input.carrier) return '택배사를 골라주세요.';
  if (!/^[A-Z0-9]{8,30}$/.test(input.trackingNumber.trim().toUpperCase())) return '운송장번호는 영문과 숫자 8~30자로 입력해주세요.';
  if (input.items.some((item) => !isUuid(item.variantId))) return '재출고할 상품을 골라주세요.';
  return null;
}
