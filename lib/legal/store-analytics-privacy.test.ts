import { describe, expect, it } from 'vitest';
import { getLegalDocument, type LegalArticle } from './documents';
import { getPublishedLegalDocument } from './expanded-alimtalk-privacy';
import { MEMBER_SELF_WITHDRAWAL_LEGAL_EFFECTIVE_DATE } from './member-self-withdrawal-legal';
import { applyStoreAnalyticsPrivacyRevision, STORE_ANALYTICS_PRIVACY_ANCHOR, STORE_ANALYTICS_PRIVACY_EFFECTIVE_DATE } from './store-analytics-privacy';

/* KST 정오 기준. */
const BEFORE = new Date('2026-12-02T03:00:00Z');
const ON = new Date('2026-12-03T03:00:00Z');
const ALIMTALK_ON = new Date('2026-12-11T03:00:00Z');

const article = (articles: LegalArticle[], prefix: string) => articles.find((a) => a.heading.startsWith(prefix));

describe('방문 통계(선택) 방침 개정', () => {
  it('시행일부터 수집 항목·목적·제2조의3·보유기간·쿠키를 밝히고 직전 판을 이전 판으로 남긴다', () => {
    const previous = getLegalDocument('privacy', undefined, BEFORE)!;
    const document = getLegalDocument('privacy', undefined, ON)!;
    expect(document.effectiveDate).toBe(STORE_ANALYTICS_PRIVACY_EFFECTIVE_DATE);
    expect(document.revisionChanges?.join('')).toContain('동의하지 않으면 기록하지 않으며');
    expect(document.previousVersion).toEqual({ effectiveDate: MEMBER_SELF_WITHDRAWAL_LEGAL_EFFECTIVE_DATE, articles: previous.articles });
    expect(document.olderVersions?.[0]).toEqual(previous.previousVersion);

    expect(article(document.articles, '제1조 ')?.table?.rows.at(-1)?.[0]).toBe('방문 통계 (선택)');
    const purposes = article(document.articles, '제2조 ')?.list ?? [];
    const analytics = purposes.findIndex((p) => p.startsWith('방문 통계에 동의한 이용자의'));
    expect(analytics).toBeGreaterThan(-1);
    expect(purposes[analytics + 1]).toMatch(/^동의한 이용자에 한정한 마케팅/);

    const headings = document.articles.map((a) => a.heading);
    const at = headings.findIndex((h) => h.startsWith('제2조의3 '));
    expect(headings[at - 1]).toMatch(/^제2조의2 /);
    expect(document.articles[at].id).toBe(STORE_ANALYTICS_PRIVACY_ANCHOR);

    expect(article(document.articles, '제3조 ')?.closing?.at(-1)).toContain('최근 90일 동안 보관한 뒤 파기하고');
    expect(article(document.articles, '제10조 ')?.paragraphs?.at(-1)).toContain('180일');

    const text = JSON.stringify(document.articles);
    expect(text).toContain('외부 분석서비스로 전송하지 않습니다');
    expect(text).not.toContain('굿즈');
  });

  it('시행일 전과 다른 문서는 그대로다', () => {
    expect(JSON.stringify(getLegalDocument('privacy', undefined, BEFORE)!.articles)).not.toContain('방문 통계');
    expect(getLegalDocument('terms', undefined, ON)).toEqual(getLegalDocument('terms', undefined, BEFORE));
    expect(getLegalDocument('shipping', undefined, ON)).toEqual(getLegalDocument('shipping', undefined, BEFORE));
  });

  it('알림톡 예약 개정은 이 판 위에 사전 공지되고, 시행일에 이 판을 이전 판으로 남긴다', () => {
    const today = getPublishedLegalDocument('privacy', undefined, ON)!;
    expect(today.effectiveDate).toBe(STORE_ANALYTICS_PRIVACY_EFFECTIVE_DATE);
    expect(today.pendingRevision?.effectiveDate).toBe('2026-12-11');

    const later = getPublishedLegalDocument('privacy', undefined, ALIMTALK_ON)!;
    expect(later.effectiveDate).toBe('2026-12-11');
    expect(later.previousVersion?.effectiveDate).toBe(STORE_ANALYTICS_PRIVACY_EFFECTIVE_DATE);
    expect(later.articles.some((a) => a.heading.startsWith('제2조의3 '))).toBe(true);
  });

  it('뒤에 시행된 개정이 이미 얹힌 문서는 본문만 맞추고 시행일·이력을 바꾸지 않는다', () => {
    const base = getLegalDocument('privacy', undefined, BEFORE)!;
    const later = { ...base, effectiveDate: '2026-12-20', revisionChanges: ['later'] };
    const revised = applyStoreAnalyticsPrivacyRevision(later, 'privacy', '2026-12-20');
    expect(revised.effectiveDate).toBe('2026-12-20');
    expect(revised.revisionChanges).toEqual(['later']);
    expect(revised.previousVersion).toBe(base.previousVersion);
    expect(revised.articles.some((a) => a.heading.startsWith('제2조의3 '))).toBe(true);
  });
});
