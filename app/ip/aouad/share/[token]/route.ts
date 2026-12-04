import { NextResponse, type NextRequest } from 'next/server';
import { AOUAD_POPUP_ENABLED } from '@/lib/aouad-popup';
import { AOUAD_SHARE_COOKIE, aouadShareCookieMaxAge, findAouadShareLink } from '@/lib/aouad-share.server';
import { AOUAD_POPUP_PATH } from '@/lib/routes';

/* 지우학 시연 공유 링크(`lib/aouad-share.server.ts`). 유효한 토큰이면 출입 쿠키를 심고 시연으로 보낸다.
 * 틀리거나 만료·회수된 토큰은 쿠키 없이 같은 주소로 보낸다 — 권한이 없으니 사이트의 404 화면(중립 제목)을 보게 된다.
 * Route Handler 의 notFound() 는 빈 본문이라, 링크를 누른 사람이 흰 화면을 보지 않게 이렇게 한다.
 * 이동은 상대 주소라 apex·www·프리뷰 어느 호스트로 열어도 같은 호스트에 남는다. 응답은 공유 캐시에 남지 않게 no-store 이고,
 * 토큰이 든 주소가 Referer 로 새지 않게 no-referrer 다. */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Context = { params: Promise<{ token: string }> };

export async function GET(_request: NextRequest, { params }: Context) {
  const { token } = await params;
  const link = AOUAD_POPUP_ENABLED ? findAouadShareLink(token) : null;

  const response = new NextResponse(null, { status: 303, headers: { Location: AOUAD_POPUP_PATH } });
  if (link) {
    response.cookies.set(AOUAD_SHARE_COOKIE, token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: aouadShareCookieMaxAge(link),
    });
  }
  response.headers.set('Cache-Control', 'private, no-store, max-age=0');
  response.headers.set('Referrer-Policy', 'no-referrer');
  response.headers.set('X-Robots-Tag', 'noindex, nofollow');
  return response;
}
