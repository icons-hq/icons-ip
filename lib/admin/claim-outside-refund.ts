import { krwAmountWords } from '@/lib/format';
import { isVirtualAccountRefundAccountReviewCode } from '@/lib/payments/virtual-account-refund-account';
import type { AdminConfirmRequest } from './confirm';

/*
 * 결제사 밖 환불로 취소 완료(ADR-0055, 2026-12-03).
 *
 * 입금된 토스 가상계좌 주문의 고객 취소가 환불 계좌 때문에 결제확인필요로 멈췄는데 고객에게 한국 은행 계좌가 없을 때(해외 거주 구매자),
 * 운영자가 알리페이·위챗페이 등으로 돌려준 환불을 기록하고 취소를 끝낸다. 토스 결제는 취소하지 않는다. 판정·기록은 서버(토스 조회)와
 * DB(service_complete_order_claim_outside_refund)가 하고, 이 모듈은 칸을 보일지·입력 확인·확인창·결과 문구만 정한다.
 */

export const CLAIM_OUTSIDE_REFUND_CHANNELS = ['alipay', 'wechat_pay', 'other'] as const;
export type ClaimOutsideRefundChannel = (typeof CLAIM_OUTSIDE_REFUND_CHANNELS)[number];

export const CLAIM_OUTSIDE_REFUND_CHANNEL_LABELS: Record<ClaimOutsideRefundChannel, string> = {
  alipay: '알리페이',
  wechat_pay: '위챗페이',
  other: '기타 해외 송금',
};

export function isClaimOutsideRefundChannel(value: unknown): value is ClaimOutsideRefundChannel {
  return typeof value === 'string' && (CLAIM_OUTSIDE_REFUND_CHANNELS as readonly string[]).includes(value);
}

export const CLAIM_OUTSIDE_REFUND_EVIDENCE_MIN = 5;
export const CLAIM_OUTSIDE_REFUND_EVIDENCE_MAX = 200;
export const CLAIM_OUTSIDE_REFUND_EVIDENCE_EXAMPLE = '예: 알리페이 1,560위안 송금, 거래번호 2026122800001';
export const CLAIM_OUTSIDE_REFUND_SUBMIT_LABEL = '결제사 밖 환불로 취소 완료';

/**
 * 칸을 보일 요청: 가상계좌 환불 계좌 사유(계좌 없음·결제사 거절)로 멈춘 고객 취소. 반품은 아직 받지 않는다(DB도 같은 판정).
 * 순서는 보류 → 송금 → 기록이다. 결제확인필요 그대로면 'guide'(먼저 보류하라는 안내만), 결제확인필요에서 보류했으면 'form'(기록 칸).
 * 보류 전 단계를 모르는 화면(주문 패널)은 heldFrom을 넘기지 않는다 — 보류된 계좌 사유 취소면 칸을 보이고 DB가 다시 판정한다.
 */
export function claimOutsideRefundMode(input: {
  claimType: string; stage: string; lastErrorCode: string | null | undefined; heldFrom?: string | null;
}): 'guide' | 'form' | null {
  if (input.claimType !== 'cancel' || !isVirtualAccountRefundAccountReviewCode(input.lastErrorCode)) return null;
  if (input.stage === 'needs_review') return 'guide';
  if (input.stage === 'on_hold' && (input.heldFrom === undefined || input.heldFrom === 'needs_review')) return 'form';
  return null;
}

/** YYYY-MM-DD 한국 날짜(오늘 판정용). */
export function kstDateString(now: Date): string {
  return new Date(now.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
// 줄바꿈·탭 같은 제어 문자는 받지 않는다(DB 검사와 같은 규칙).
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/;

export interface ClaimOutsideRefundDraft {
  channel: string;
  transferredOn: string;
  evidence: string;
}

/** 보내기 전 확인. 문제가 없으면 null. earliest는 취소 요청일(한국 날짜). 대상 판정·날짜는 DB가 다시 한다. */
export function claimOutsideRefundDraftProblem(draft: ClaimOutsideRefundDraft, today: string, earliest?: string | null): string | null {
  if (!isClaimOutsideRefundChannel(draft.channel)) return '환불한 수단을 골라주세요.';
  if (!DATE_PATTERN.test(draft.transferredOn) || Number.isNaN(Date.parse(`${draft.transferredOn}T00:00:00Z`))) {
    return '송금한 날짜를 골라주세요.';
  }
  if (draft.transferredOn > today) return '송금한 날짜는 오늘이나 그 전이어야 합니다. 송금한 뒤에 기록해주세요.';
  if (earliest && draft.transferredOn < earliest) return `송금한 날짜는 취소 요청일(${earliest})부터 고를 수 있습니다.`;
  const evidence = draft.evidence.trim();
  if ([...evidence].length < CLAIM_OUTSIDE_REFUND_EVIDENCE_MIN || [...evidence].length > CLAIM_OUTSIDE_REFUND_EVIDENCE_MAX
    || CONTROL_CHARACTER.test(evidence)) {
    return `송금 내역을 ${CLAIM_OUTSIDE_REFUND_EVIDENCE_MIN}~${CLAIM_OUTSIDE_REFUND_EVIDENCE_MAX}자로 한 줄에 적어주세요. 보낸 금액(외화)과 거래번호처럼 나중에 송금을 찾을 수 있는 내용을 적습니다.`;
  }
  return null;
}

/** 확인창: 수단·날짜·금액을 되읽고, 되돌릴 수 없음과 토스 결제를 그대로 둔다는 사실을 말한다. */
export function claimOutsideRefundConfirm(input: {
  channel: ClaimOutsideRefundChannel; transferredOn: string; refundAmount: number | null; orderReference?: string | null;
}): AdminConfirmRequest {
  const amount = typeof input.refundAmount === 'number' && Number.isSafeInteger(input.refundAmount) && input.refundAmount > 0
    ? input.refundAmount
    : null;
  const lines = [
    ...(input.orderReference ? [`주문: ${input.orderReference}`] : []),
    `환불 수단: ${CLAIM_OUTSIDE_REFUND_CHANNEL_LABELS[input.channel]}`,
    `송금한 날짜: ${input.transferredOn}`,
    ...(amount === null ? [] : [`돌려준 금액: ${krwAmountWords(amount)} (결제 금액 전액)`]),
  ].join('\n');
  return {
    title: '결제사 밖 환불로 취소를 끝낼까요?',
    confirmLabel: CLAIM_OUTSIDE_REFUND_SUBMIT_LABEL,
    cancelLabel: '돌아가기',
    destructive: true,
    message: `${lines}\n\n고객에게 이미 돈을 보낸 뒤에만 누릅니다. 누르면 주문을 취소하고 재고를 되돌리며, 고객에게 환불 완료 알림을 보냅니다. `
      + '토스 결제는 취소하지 않고 그대로 둡니다(정산도 그대로 들어옵니다). 되돌릴 수 없습니다.',
  };
}

/**
 * [닫기]로 적던 기록을 버리기 전 확인(화면 규칙 7). 적은 칸이 없으면 null — 묻지 않고 닫는다. 있으면 사라지는 칸 이름을 말한다.
 */
export function claimOutsideRefundDiscardConfirm(draft: ClaimOutsideRefundDraft): AdminConfirmRequest | null {
  const filled = [
    draft.channel ? '환불 수단' : null,
    draft.transferredOn ? '송금한 날짜' : null,
    draft.evidence.trim() ? '송금 내역' : null,
  ].filter((name): name is string => name !== null);
  if (filled.length === 0) return null;
  return {
    title: '적던 송금 기록을 버릴까요?',
    confirmLabel: '버리고 닫기',
    cancelLabel: '돌아가기',
    destructive: true,
    message: `적은 ${filled.join('·')}이 사라집니다. 아직 기록하지 않았으니 주문·환불은 그대로입니다.`,
  };
}

/** DB·서버가 돌려준 사유 → 운영자 문구(고칠 방법까지). 모르는 사유는 일반 문구. */
const ERRORS: Record<string, string> = {
  outside_refund_auth_changed: '로그인 정보가 바뀌었습니다. 다시 로그인한 뒤 눌러주세요.',
  outside_refund_permission_required: '결제 담당 권한이 있는 계정만 결제사 밖 환불을 기록할 수 있습니다. 결제 담당자에게 요청해주세요.',
  outside_refund_channel_invalid: '환불한 수단을 다시 골라주세요.',
  outside_refund_evidence_required: `송금 내역을 ${CLAIM_OUTSIDE_REFUND_EVIDENCE_MIN}~${CLAIM_OUTSIDE_REFUND_EVIDENCE_MAX}자로 한 줄에 적어주세요.`,
  outside_refund_date_invalid: '송금한 날짜는 취소 요청일부터 오늘 사이여야 합니다. 날짜를 확인해주세요.',
  outside_refund_cancel_only: '결제사 밖 환불은 고객 취소 요청에만 기록할 수 있습니다.',
  outside_refund_completed_otherwise: '이 요청은 이미 다른 방법(토스 환불 등)으로 환불이 끝났습니다. 결제사 밖 환불을 기록하지 않았습니다. 고객에게 따로 돈을 보냈다면 두 번 환불된 것이니 바로 결제 담당자에게 알려 회수 여부를 정해주세요.',
  outside_refund_claim_not_needs_review: '이 요청은 지금 결제사 밖 환불을 기록할 수 있는 상태가 아닙니다(환불 계좌 때문에 멈춘 결제확인필요에서 보류한 취소만 가능). 화면을 새로고침해 상태를 확인해주세요.',
  outside_refund_hold_required: '먼저 이 요청에 [취소 보류 설정]으로 보류를 걸어주세요. 보류하지 않으면 고객이 계좌를 입력할 때 토스 환불이 자동으로 다시 나가 두 번 환불될 수 있습니다.',
  outside_refund_recently_changed: '이 요청은 방금 상태가 바뀌었습니다(보류·결제사 환불 재시도 등). 진행 중일 수 있는 결제사 처리가 끝나도록 3분쯤 뒤 다시 눌러주세요.',
  outside_refund_payment_unsupported: '이 결제는 결제사 밖 환불을 기록할 수 없습니다(에스크로가 아닌 토스 가상계좌 입금 결제만 가능). 결제 담당자에게 문의해주세요.',
  outside_refund_deposit_reversal_open: '은행이 입금을 되돌린 결제라 돌려줄 금액이 없습니다. 주문 화면의 입금 상태를 확인해주세요.',
  outside_refund_partial_refund_exists: '이미 일부 환불·차감이 있는 결제라 전액 기록을 할 수 없습니다. 결제 담당자에게 문의해주세요.',
  outside_refund_ledger_conflict: '이 결제에는 다른 환불 기록(계좌 송금·다른 요청의 환불 등)이 있어 결제사 밖 환불을 기록하지 않았습니다. 환불 기록을 확인하고 결제 담당자에게 문의해주세요.',
  outside_refund_provider_moved: '토스에서 이 결제가 이미 일부 또는 전부 환불됐습니다. 결제사 밖 환불을 기록하지 않았습니다. 고객에게 따로 돈을 보냈다면 결제 담당자에게 알리고, 보류를 해제한 뒤 [상태 다시 확인]을 눌러주세요.',
  provider_unavailable: '토스 결제 상태를 확인하지 못했습니다. 아무것도 기록하지 않았습니다. 잠시 뒤 다시 눌러주세요.',
  provider_mismatch: '토스 결제 정보가 주문과 맞지 않아 기록하지 않았습니다. 결제 담당자에게 문의해주세요.',
  cancellation_request_not_found: '요청을 찾지 못했습니다. 화면을 새로고침해주세요.',
  cancellation_claim_missing: '취소 처리 기록이 없어 기록하지 못했습니다. 개발 담당자에게 알려주세요.',
};
/** 응답을 받지 못해 기록됐는지 모를 때(같은 내용으로만 다시 확인). */
export const CLAIM_OUTSIDE_REFUND_UNKNOWN_ERROR = '기록됐는지 확인하지 못했습니다. [저장됐는지 확인]을 누르면 같은 내용으로 다시 확인합니다(두 번 기록되지 않습니다).';
/** DB가 확실히 거절했지만 안내할 사유가 없는 경우 — 아무것도 바뀌지 않았다. */
export const CLAIM_OUTSIDE_REFUND_REJECTED = '기록하지 않았습니다(주문·재고·환불은 그대로입니다). 화면을 새로고침해 요청 상태를 확인하고, 계속되면 개발 담당자에게 알려주세요.';

/** 사유 코드 → 문구. 모르는 코드는 '기록하지 않았다'(DB 거절은 롤백이 확실하다). 응답을 못 받은 경우는 호출자가 UNKNOWN을 쓴다. */
export function claimOutsideRefundErrorMessage(code: string | null | undefined): string {
  return (code && ERRORS[code]) || CLAIM_OUTSIDE_REFUND_REJECTED;
}

export function claimOutsideRefundDoneMessage(channel: ClaimOutsideRefundChannel, replayed: boolean): string {
  return replayed
    ? '이미 결제사 밖 환불로 끝난 요청입니다. 화면을 새로고침해 환불 기록을 확인해주세요.'
    : `${CLAIM_OUTSIDE_REFUND_CHANNEL_LABELS[channel]} 환불을 기록하고 취소를 끝냈습니다. 주문을 취소하고 재고를 되돌렸으며, 고객에게 환불 완료 알림을 보냈습니다. 토스 결제는 그대로 둡니다.`;
}
