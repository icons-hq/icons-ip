import { describe, expect, it } from 'vitest';
import { getLegalDocument, LEGAL_DOCUMENTS } from './documents';
import { applyMemberSelfWithdrawalRevision, MEMBER_SELF_WITHDRAWAL_LEGAL_EFFECTIVE_DATE } from './member-self-withdrawal-legal';

/* 2026-12-02 KST 정오 — 시행일 당일. */
const ON = new Date('2026-12-02T03:00:00Z');
const BEFORE = new Date('2026-12-01T03:00:00Z');

function body(slug: 'terms' | 'privacy', now: Date) {
  const document = getLegalDocument(slug, undefined, now)!;
  return { document, text: JSON.stringify(document.articles) };
}

describe('고객 직접 탈퇴 약관·방침 개정(ADR-0054)', () => {
  it('시행일부터 약관 제7조가 직접 신청·30일 유예·철회·바로 탈퇴(10일)를 말하고 옛 문장을 지운다', () => {
    const { document, text } = body('terms', ON);
    expect(document.effectiveDate).toBe(MEMBER_SELF_WITHDRAWAL_LEGAL_EFFECTIVE_DATE);
    expect(text).toContain('설정의 회원 탈퇴에서 직접 탈퇴를 신청할 수 있습니다');
    expect(text).toContain('신청일부터 30일이 지나면 처리되며, 그 전까지는 언제든 같은 화면에서 철회할 수 있습니다');
    expect(text).toContain('새로 주문하거나 예매할 수 없지만, 이미 한 주문의 조회·취소·반품·교환과 1:1 문의는 그대로 이용할 수 있습니다');
    expect(text).toContain('요청을 받은 날부터 10일 안에 처리합니다');
    expect(text).toContain('직접 신청한 탈퇴는 처리 완료 안내 메일');
    expect(text).not.toContain('직접 탈퇴를 실행하는 기능은 아직 없습니다');
    // 이전 판은 그대로 남는다.
    expect(document.previousVersion?.articles).toBe(LEGAL_DOCUMENTS.terms.articles);
    expect(document.revisionChanges?.length).toBeGreaterThan(0);
  });

  it('시행일부터 방침 제3조·제7조가 30일 보관·카카오 회원번호·사유 통계·바로 처리 경로를 밝힌다', () => {
    const { document, text } = body('privacy', ON);
    expect(document.effectiveDate).toBe(MEMBER_SELF_WITHDRAWAL_LEGAL_EFFECTIVE_DATE);
    expect(text).toContain('신청일부터 30일 동안 회원 정보를 그대로 보관하고');
    expect(text).toContain('카카오 회원번호를 연결 끊기를 마칠 때까지(최대 7일) 보관한 뒤 파기합니다');
    expect(text).toContain('회원과 연결하지 않은 통계로만 보관합니다');
    expect(text).toContain('직접 신청한 탈퇴는 처리 완료 안내 메일');
    expect(text).toContain('바로 처리 요청을 받은 날부터 10일 안에 처리합니다');
    expect(text).not.toContain('직접 탈퇴를 실행하는 기능은 아직 없습니다');
    expect(text).not.toContain('탈퇴 신청 기능이 열려 있으면');
    // 앞선 방침 개정(해외 신분증·중국 문자)의 이전 판도 보존된다.
    expect(document.previousVersion).toBeDefined();
    expect(document.olderVersions?.length ?? 0).toBeGreaterThan(0);
  });

  it('시행일 전과 다른 문서는 그대로다', () => {
    expect(body('terms', BEFORE).document.effectiveDate).not.toBe(MEMBER_SELF_WITHDRAWAL_LEGAL_EFFECTIVE_DATE);
    expect(body('terms', BEFORE).text).toContain('직접 탈퇴를 실행하는 기능은 아직 없습니다');
    expect(getLegalDocument('shipping', undefined, ON)).toEqual(getLegalDocument('shipping', undefined, BEFORE));
  });

  it('이 개정보다 뒤에 시행된 개정이 얹혀 있으면 본문만 맞추고 그 개정의 시행일·이력은 그대로 둔다', () => {
    const later = { ...LEGAL_DOCUMENTS.terms, effectiveDate: '2026-12-10', revisionChanges: ['뒤 개정'] };
    const revised = applyMemberSelfWithdrawalRevision(later, 'terms', '2026-12-10');
    expect(revised.effectiveDate).toBe('2026-12-10');
    expect(revised.revisionChanges).toEqual(['뒤 개정']);
    expect(JSON.stringify(revised.articles)).toContain('설정의 회원 탈퇴에서 직접 탈퇴를 신청할 수 있습니다');
  });
});
