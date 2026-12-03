import { timingSafeEqual } from 'node:crypto';
import { processKakaoOrderUpdates } from '@/lib/kakao/alimtalk/order-updates.server';
import { startCronRun } from '@/lib/system-health/cron-run.server';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;
const headers = { 'Cache-Control': 'private, no-store, max-age=0' };

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  const expected = Buffer.from(`Bearer ${secret ?? ''}`);
  const actual = Buffer.from(request.headers.get('authorization') ?? '');
  if (!secret || expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    return Response.json({ ok: false }, { status: 401, headers });
  }
  const run = startCronRun('kakao-order-updates');
  try {
    const result = await processKakaoOrderUpdates();
    const ok = !result.failed && !result.unknown && !result.unrecorded;
    return run.finish(Response.json({ ok, ...result }, { status: ok ? 200 : 503, headers }));
  } catch (error) {
    return run.fail(error, Response.json({ ok: false }, { status: 503, headers }));
  }
}
