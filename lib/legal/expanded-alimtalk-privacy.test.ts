import { expect, it } from 'vitest';
import { expandedAlimtalkPrivacySchedule } from '@/lib/auth/contact-channels';
import { getLegalDocument } from './documents';
import { expandedAlimtalkPrivacyRevision, getPublishedLegalDocument } from './expanded-alimtalk-privacy';

const published = getLegalDocument('privacy', undefined, new Date('2026-12-02T02:00:00Z'))!;
const dates = { announcedDate: '2027-01-20', effectiveDate: '2027-01-27' };

it('공지 전에는 기존 방침을 유지하고 유효한 일정을 사용한다', () => {
  const day = new Date('2026-12-02T02:00:00Z');
  expect(getPublishedLegalDocument('privacy', undefined, day)).toEqual(published);
  expect(getPublishedLegalDocument('terms', undefined, day)).toEqual(getLegalDocument('terms', undefined, day));
  expect(getPublishedLegalDocument('missing', undefined, day)).toBeNull();
  expect(expandedAlimtalkPrivacySchedule()).toEqual({ announcedDate: '2026-12-03', effectiveDate: '2026-12-11' });
  expect(expandedAlimtalkPrivacyRevision(published, '2027-02-01', null)).toBe(published);
  expect(getPublishedLegalDocument('privacy', undefined, new Date('2026-12-02T15:00:00Z'))?.pendingRevision?.effectiveDate).toBe('2026-12-11');
  expect(getPublishedLegalDocument('privacy', undefined, new Date('2026-12-10T15:00:00Z'))?.effectiveDate).toBe('2026-12-11');
  expect(expandedAlimtalkPrivacySchedule({ ...dates, effectiveDate: '2027-01-26' })).toBeNull();
  expect(expandedAlimtalkPrivacySchedule({ ...dates, effectiveDate: '2027-02-30' })).toBeNull();
});

it('사전 공지 기간에는 현행 목적을 유지하고 시행일에 새 목적·위탁 문구와 이전 판을 표시한다', () => {
  const schedule = expandedAlimtalkPrivacySchedule(dates);
  expect(schedule).toEqual(dates);
  expect(expandedAlimtalkPrivacyRevision(published, '2027-01-19', schedule)).toBe(published);
  const notice = expandedAlimtalkPrivacyRevision(published, '2027-01-20', schedule);
  expect(notice.pendingRevision).toMatchObject(dates);
  expect(notice.articles).toBe(published.articles);
  const revised = expandedAlimtalkPrivacyRevision(published, '2027-01-27', schedule);
  expect(revised.effectiveDate).toBe(dates.effectiveDate);
  expect(revised.previousVersion?.articles).toBe(published.articles);
  expect(revised.olderVersions).toContainEqual(published.previousVersion);
  expect(revised.articles.find(a => a.heading.startsWith('제2조 '))?.closing?.join('')).toContain('취소·반품 접수 및 환불 처리');
  expect(revised.articles.find(a => a.heading.startsWith('제5조 '))?.table?.rows).toContainEqual(['엔에이치엔클라우드 주식회사', '카카오톡 알림톡(회원가입·주문·취소·반품·환불·출고 일정·배송 안내) 발송 대행', '위탁계약 종료 시까지']);
});
