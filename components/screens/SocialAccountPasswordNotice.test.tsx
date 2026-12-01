import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SocialAccountPasswordNotice, socialSignInProviders } from './SocialAccountPasswordNotice';

describe('SocialAccountPasswordNotice', () => {
  it('names the provider the account actually signed up with and shows that sign-in button', () => {
    const html = renderToStaticMarkup(<SocialAccountPasswordNotice next="/community?sort=hot" providers={['apple']} />);

    expect(html).toContain('Apple로 가입한 계정이에요');
    expect(html).toContain('이 계정은 비밀번호가 없어요');
    expect(html).toContain('Apple 버튼을 눌러주세요');
    expect(html).toContain('wc-auth__social-btn--apple');
    expect(html).not.toContain('wc-auth__social-btn--google');
    expect(html).toContain('지금은 로그인된 상태예요');
    expect(html).toContain('href="/community?sort=hot"');
    expect(html).not.toContain('<form');
    expect(html).not.toContain('type="password"');
  });

  it('falls back to the generic SNS notice when the provider is unknown', () => {
    const html = renderToStaticMarkup(<SocialAccountPasswordNotice next="/" />);

    expect(html).toContain('SNS로 가입한 계정이에요');
    expect(html).toContain('Google·카카오·Apple');
    expect(html).not.toContain('wc-auth__social-btn--');
  });

  it('keeps only providers with a sign-in button, in the sign-in screen order', () => {
    expect(socialSignInProviders(['apple', 'email', 'twitter', 'google']).map(({ label }) => label)).toEqual(['Google', 'Apple']);
    expect(socialSignInProviders(null)).toEqual([]);
  });
});
