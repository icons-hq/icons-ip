import { describe, expect, it } from 'vitest';
import {
  claimOutsideRefundConfirm,
  claimOutsideRefundDiscardConfirm,
  claimOutsideRefundDraftProblem,
  claimOutsideRefundErrorMessage,
  CLAIM_OUTSIDE_REFUND_REJECTED,
  claimOutsideRefundMode,
  kstDateString,
} from './claim-outside-refund';

describe('결제사 밖 환불 칸', () => {
  it('계좌 사유 결제확인필요 취소는 순서만, 그 상태에서 보류한 취소는 기록 칸을 보인다', () => {
    const base = { claimType: 'cancel', lastErrorCode: 'provider_refund_account_invalid' };
    expect(claimOutsideRefundMode({ ...base, stage: 'needs_review' })).toBe('guide');
    expect(claimOutsideRefundMode({ ...base, lastErrorCode: 'provider_refund_account_required', stage: 'needs_review' })).toBe('guide');
    expect(claimOutsideRefundMode({ ...base, stage: 'on_hold', heldFrom: 'needs_review' })).toBe('form');
    // 보류 전 단계를 모르는 화면(주문 패널)은 보이고 DB가 다시 판정한다.
    expect(claimOutsideRefundMode({ ...base, stage: 'on_hold' })).toBe('form');
    expect(claimOutsideRefundMode({ ...base, stage: 'on_hold', heldFrom: 'processing' })).toBeNull();
    expect(claimOutsideRefundMode({ ...base, stage: 'needs_review', lastErrorCode: 'provider_unavailable' })).toBeNull();
    expect(claimOutsideRefundMode({ ...base, claimType: 'return', stage: 'needs_review' })).toBeNull();
    expect(claimOutsideRefundMode({ ...base, stage: 'completed' })).toBeNull();
  });

  it('한국 날짜를 오늘로 본다', () => {
    expect(kstDateString(new Date('2026-12-27T15:30:00Z'))).toBe('2026-12-28');
    expect(kstDateString(new Date('2026-12-28T14:59:00Z'))).toBe('2026-12-28');
  });

  it('수단·날짜(오늘까지)·한 줄 송금 내역(5~200자)을 확인한다', () => {
    const ok = { channel: 'wechat_pay', transferredOn: '2026-12-28', evidence: '위챗페이 1,560위안 송금' };
    expect(claimOutsideRefundDraftProblem(ok, '2026-12-28')).toBeNull();
    expect(claimOutsideRefundDraftProblem({ ...ok, channel: '' }, '2026-12-28')).toContain('수단');
    expect(claimOutsideRefundDraftProblem({ ...ok, transferredOn: '' }, '2026-12-28')).toContain('날짜');
    expect(claimOutsideRefundDraftProblem({ ...ok, transferredOn: '2026-12-29' }, '2026-12-28')).toContain('오늘이나 그 전');
    expect(claimOutsideRefundDraftProblem({ ...ok, evidence: '  송금 ' }, '2026-12-28')).toContain('5~200자');
    expect(claimOutsideRefundDraftProblem({ ...ok, evidence: '가'.repeat(201) }, '2026-12-28')).toContain('5~200자');
    expect(claimOutsideRefundDraftProblem({ ...ok, evidence: '위챗페이\t송금 기록' }, '2026-12-28')).toContain('한 줄');
    expect(claimOutsideRefundDraftProblem({ ...ok, transferredOn: '2026-12-01' }, '2026-12-28', '2026-12-02')).toContain('취소 요청일(2026-12-02)');
  });

  it('확인창은 수단·날짜·금액을 되읽고 토스 결제를 그대로 둔다고 말한다', () => {
    const request = claimOutsideRefundConfirm({ channel: 'alipay', transferredOn: '2026-12-28', refundAmount: 330500, orderReference: '20261202120210000326' });
    expect(request.destructive).toBe(true);
    expect(request.message).toContain('주문: 20261202120210000326');
    expect(request.message).toContain('환불 수단: 알리페이');
    expect(request.message).toContain('송금한 날짜: 2026-12-28');
    expect(request.message).toContain('돌려준 금액:');
    expect(request.message).toContain('토스 결제는 취소하지 않고 그대로 둡니다');
    expect(request.message).toContain('되돌릴 수 없습니다');
    expect(claimOutsideRefundConfirm({ channel: 'other', transferredOn: '2026-12-28', refundAmount: null }).message).not.toContain('돌려준 금액');
  });

  it('적던 기록을 버리는 닫기는 사라지는 칸을 말하고, 빈 양식은 묻지 않는다', () => {
    expect(claimOutsideRefundDiscardConfirm({ channel: '', transferredOn: '', evidence: '  ' })).toBeNull();
    const request = claimOutsideRefundDiscardConfirm({ channel: 'alipay', transferredOn: '', evidence: '알리페이 송금 기록' });
    expect(request?.destructive).toBe(true);
    expect(request?.message).toContain('적은 환불 수단·송금 내역이 사라집니다');
    expect(request?.message).not.toContain('송금한 날짜');
  });

  it('사유마다 고칠 방법을 말하고, 모르는 거절은 기록하지 않았다고 알린다', () => {
    expect(claimOutsideRefundErrorMessage('outside_refund_provider_moved')).toContain('[상태 다시 확인]');
    expect(claimOutsideRefundErrorMessage('outside_refund_hold_required')).toContain('[취소 보류 설정]');
    expect(claimOutsideRefundErrorMessage('outside_refund_recently_changed')).toContain('3분');
    expect(claimOutsideRefundErrorMessage('outside_refund_completed_otherwise')).toContain('두 번 환불');
    expect(claimOutsideRefundErrorMessage('order not cancelable')).toBe(CLAIM_OUTSIDE_REFUND_REJECTED);
    expect(claimOutsideRefundErrorMessage(null)).toBe(CLAIM_OUTSIDE_REFUND_REJECTED);
  });
});
