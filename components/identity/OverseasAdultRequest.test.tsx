import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { OverseasRequest } from '@/lib/identity/overseas-adult';
import { OverseasAdultRequest } from './OverseasAdultRequest';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/app/my/adult-verification/overseas/actions', () => ({
  readOwnOverseasRequest: vi.fn(), cancelOverseasRequest: vi.fn(),
}));

function render(state: OverseasRequest['state'], language: 'ko' | 'en') {
  const time = '2026-11-27T00:00:00.000Z';
  return renderToStaticMarkup(<OverseasAdultRequest
    initialStatus={{ intakeStatus: 'open', checkedAt: time, request: {
      id: 'test-request', number: 7, state, outcome: null, expiresAt: time, validUntil: null,
    } }}
    initialLanguage={language} next="/my/adult-verification"
  />);
}

describe('해외 신분증 심사 상태', () => {
  it.each([
    ['ko', '심사 대기 중이에요', '담당자가 심사 중이에요'],
    ['en', 'Waiting for review', 'Your ID is under review'],
  ] as const)('%s 화면에서 담당자의 열람 여부를 구분한다', (language, waiting, reviewing) => {
    expect(render('pending', language)).toContain(waiting);
    expect(render('reviewing', language)).toContain(reviewing);
  });

  it.each([
    ['ko', '관리자가 확인 후 승인 예정이며, 승인까지 다소 시간이 소요될 수 있습니다.'],
    ['en', 'An administrator will check your ID before approving it, so approval may take some time.'],
  ] as const)('%s 신청 전과 심사 중에 관리자 수동 승인 안내를 보인다', (language, notice) => {
    const form = renderToStaticMarkup(<OverseasAdultRequest
      initialStatus={{ intakeStatus: 'open', checkedAt: '2026-11-27T00:00:00.000Z', request: null }}
      initialLanguage={language} next="/my/adult-verification"
    />);
    expect(form).toContain(notice);
    expect(render('pending', language)).toContain(notice);
    expect(render('reviewing', language)).toContain(notice);
    expect(render('purging', language)).not.toContain(notice);
  });

  describe('국내 회원', () => {
    const time = '2026-12-01T00:00:00.000Z';
    const domestic = (language: 'ko' | 'en', request: OverseasRequest | null = null, next = '/my/adult-verification', residenceChangeOpens = false) =>
      renderToStaticMarkup(<OverseasAdultRequest
        initialStatus={{ intakeStatus: 'domestic_member', residenceChangeOpens, checkedAt: time, request }}
        initialLanguage={language} next={next}
      />);
    const pending: OverseasRequest = { id: 'domestic-request', number: 9, state: 'pending', outcome: null, expiresAt: time, validUntil: null };

    it.each([
      ['ko', '국내 회원은 휴대폰 본인확인으로 성인 인증을 해 주세요.', '휴대폰 본인확인으로 인증하기'],
      ['en', 'Members in Korea verify their age with mobile phone identity verification instead of an ID photo.', 'Verify with your mobile phone'],
    ] as const)('%s 화면은 신청 양식 대신 휴대폰 본인확인으로 안내한다', (language, message, action) => {
      const html = domestic(language);
      expect(html).toContain(message);
      expect(html).toContain(action);
      expect(html).toContain('href="/my/adult-verification"');
      expect(html).not.toContain('type="file"');
      expect(html).not.toContain('type="submit"');
    });

    it('해외 회원에게는 같은 화면에서 신청 양식을 그대로 보인다', () => {
      const html = renderToStaticMarkup(<OverseasAdultRequest
        initialStatus={{ intakeStatus: 'open', checkedAt: time, request: null }}
        initialLanguage="ko" next="/my/adult-verification"
      />);
      expect(html).toContain('type="file"');
      expect(html).toContain('동의하고 사진 제출');
      expect(html).not.toContain('국내 회원은 휴대폰 본인확인으로 성인 인증을 해 주세요.');
    });

    it.each([
      ['ko', '거주 국가가 대한민국으로 되어 있어요.', '거주 국가 바꾸기'],
      ['en', 'Your country of residence is set to South Korea.', 'Change country of residence'],
    ] as const)('%s 화면은 거주 국가만으로 막힌 회원에게 거주 국가를 바꾸는 길을 더한다', (language, message, action) => {
      const html = domestic(language, null, '/my/adult-verification', true);
      expect(html).toContain(message);
      expect(html).toContain(action);
      expect(html).toContain('href="/settings#residence-country"');
      expect(html).not.toContain('type="file"');
    });

    it('+82 번호를 인증한 국내 회원에게는 거주 국가 변경을 권하지 않는다', () => {
      const html = domestic('ko');
      expect(html).not.toContain('거주 국가 바꾸기');
      expect(html).not.toContain('/settings#residence-country');
    });

    it('이미 받은 승인이 있으면 거주 국가 변경을 권하지 않는다', () => {
      const html = domestic('ko', { ...pending, state: 'closed', outcome: 'approved', validUntil: '2027-12-01T00:00:00.000Z' }, '/my/adult-verification', true);
      expect(html).not.toContain('거주 국가 바꾸기');
    });

    it('돌아갈 상품 주소를 휴대폰 본인확인 화면에 넘긴다', () => {
      expect(domestic('ko', null, '/shop/hsq-0025')).toContain(`href="/my/adult-verification?next=${encodeURIComponent('/shop/hsq-0025')}"`);
    });

    it('이전 신청의 반려·만료 안내를 보이지 않는다', () => {
      const html = domestic('ko', { ...pending, state: 'closed', outcome: 'rejected' });
      expect(html).toContain('국내 회원은 휴대폰 본인확인으로 성인 인증을 해 주세요.');
      expect(html).not.toContain('반려됐어요');
    });

    it('차단 전에 접수된 신청은 진행 상태와 취소를 두고 휴대폰 본인확인 안내를 더한다', () => {
      const html = domestic('ko', pending);
      expect(html).toContain('심사 대기 중이에요');
      expect(html).toContain('국내 회원은 휴대폰 본인확인으로 성인 인증을 해 주세요.');
      expect(html).toContain('휴대폰 본인확인으로 인증하기');
      expect(html).toContain('신청 취소');
      expect(html).toContain('상태 확인');
    });

    it('이미 받은 승인은 그대로 완료로 보인다', () => {
      const html = domestic('ko', { ...pending, state: 'closed', outcome: 'approved', validUntil: '2027-12-01T00:00:00.000Z' });
      expect(html).toContain('성인 인증이 완료됐어요');
      expect(html).not.toContain('휴대폰 본인확인으로 인증하기');
    });
  });

  it('접수증을 처음 열면 수동 조회 완료 시각을 표시하지 않는다', () => {
    const receipt = render('pending', 'ko');
    expect(receipt).toContain('상태 확인');
    expect(receipt).not.toContain('<time');
    expect(receipt).not.toContain('확인 완료');
  });
});
