import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import type { AdultVerificationStatus } from '@/lib/identity/adult-verification-status';
import { AdultVerification } from './AdultVerification';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock('@/app/my/adult-verification/actions', () => ({ beginAdultVerificationAction: vi.fn() }));
vi.mock('@/components/wc/MypageShell', () => ({ MypageShell: ({ children }: { children: ReactNode }) => <main>{children}</main> }));

const none: AdultVerificationStatus = { status: 'none' };

function render(props: Partial<Parameters<typeof AdultVerification>[0]> = {}) {
  return renderToStaticMarkup(<AdultVerification eligibleBirthYear={2007} enabled next="/shop/hsq-0025" status={none} {...props} />);
}

describe('마이 › 성인 인증', () => {
  it('해외 회원에게는 휴대폰 본인확인과 해외 신분증 신청을 함께 보인다', () => {
    const html = render();
    expect(html).toContain('휴대폰 본인확인으로 인증하기');
    expect(html).toContain('해외 신분증으로 신청');
    expect(html).toContain(`href="/my/adult-verification/overseas?next=${encodeURIComponent('/shop/hsq-0025')}"`);
    expect(html).toContain('관리자가 확인 후 승인 예정이며');
  });

  it('국내 회원(거주 국가 한국·인증 번호 +82)에게는 해외 신분증 신청과 그 안내를 숨기고 휴대폰 본인확인만 둔다', () => {
    const html = render({ overseasAvailable: false });
    expect(html).toContain('휴대폰 본인확인으로 인증하기');
    expect(html).not.toContain('해외 신분증으로 신청');
    expect(html).not.toContain('/my/adult-verification/overseas');
    expect(html).not.toContain('관리자가 확인 후 승인 예정이며');
    expect(html).not.toContain('Overseas');
  });

  it('+82 번호를 인증한 국내 회원에게는 거주 국가 변경도 권하지 않는다', () => {
    expect(render({ overseasAvailable: false })).not.toContain('/settings#residence-country');
  });

  /* 2026-12-02: 가입 때 거주 국가를 대한민국으로 고른 해외 거주 회원이 스스로 고칠 길을 둔다. */
  it('거주 국가만으로 막힌 회원에게는 설정의 거주 국가 칸으로 가는 길을 보인다', () => {
    const html = render({ overseasAvailable: false, residenceChangeOpens: true });
    expect(html).toContain('href="/settings#residence-country"');
    expect(html).toContain('거주 국가 바꾸기');
    expect(html).toContain('거주 국가가 대한민국으로 되어 있어요.');
    expect(html).toContain('Your country of residence is set to South Korea.');
    expect(html).not.toContain('해외 신분증으로 신청 ·');
  });

  it('해외 신분증 신청이 열려 있으면 거주 국가 변경을 권하지 않는다', () => {
    expect(render({ residenceChangeOpens: true })).not.toContain('/settings#residence-country');
  });

  it('국내 휴대폰 인증을 쓸 수 없을 때도 국내 회원에게 해외 신분증 신청을 열지 않는다', () => {
    const html = render({ overseasAvailable: false, enabled: false });
    expect(html).toContain('현재 국내 휴대폰 인증을 이용할 수 없어요.');
    expect(html).not.toContain('해외 신분증으로 신청');
  });
});
