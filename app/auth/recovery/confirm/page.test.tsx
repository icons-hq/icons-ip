import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import Page, { metadata } from './page';

vi.mock('next/navigation', () => ({
  redirect: (path: string) => {
    throw new Error(`NEXT_REDIRECT:${path}`);
  },
}));

describe('/auth/recovery/confirm page', () => {
  it('posts the mail link token back to the recovery callback only after the customer presses the button', async () => {
    const html = renderToStaticMarkup(await Page({
      searchParams: Promise.resolve({ token_hash: 'abc123_-', type: 'recovery' }),
    }));

    expect(html).toContain('action="/auth/recovery/callback"');
    expect(html).toContain('method="post"');
    expect(html).toContain('name="token_hash" value="abc123_-"');
    expect(html).toContain('name="type" value="recovery"');
    expect(html).toContain('비밀번호 재설정 계속하기');
  });

  it('keeps the token out of search results and cross-site referrers', () => {
    expect(metadata.robots).toEqual({ index: false, follow: false });
    expect(metadata.referrer).toBe('same-origin');
  });

  it.each([
    [{ type: 'recovery' }, '/login?mode=reset&reset_error=missing_code'],
    [{ token_hash: 'bad token<', type: 'recovery' }, '/login?mode=reset&reset_error=missing_code'],
    [{ token_hash: 'abc123', type: 'signup' }, '/login?mode=reset&reset_error=browser_mismatch'],
  ])('sends a malformed link %j back to the reset screen', async (params, path) => {
    await expect(Page({ searchParams: Promise.resolve(params) })).rejects.toThrow(`NEXT_REDIRECT:${path}`);
  });
});
