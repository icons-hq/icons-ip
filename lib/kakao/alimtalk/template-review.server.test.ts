import { afterEach, expect, it, vi } from 'vitest';
import type { KakaoAlimtalkConfig } from './nhn.server';
import { approvedOrderUpdates } from './template-review.server';

const config: KakaoAlimtalkConfig = {
  appKey: 'synthetic-app', secretKey: 'synthetic-secret', senderKey: 'synthetic-sender',
  templateCodes: { order_confirmation: null, order_shipped: null, signup_completed: null,
    refund_completed: 'XSQ_REFUND_DONE', claim_closed_zero: 'XSQ_CANCEL_DONE' },
};
const registered = (templateCode: string, status: string, extra = {}) => ({ templateCode, status, senderKey: config.senderKey, ...extra });
const result = (templates: unknown[]) => Response.json({
  header: { isSuccessful: true, resultCode: 0 }, templateListResponse: { templates, totalCount: templates.length },
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('같은 발신 프로필의 승인된 코드만 열고, 이후 승인된 코드를 재배포 없이 반영한다', async () => {
  vi.useFakeTimers().setSystemTime(new Date('2026-12-11T00:00:00Z'));
  const mock = vi.fn().mockResolvedValueOnce(result([
    registered('XSQ_REFUND_DONE','TSC03'), registered('XSQ_CANCEL_DONE','TSC02'),
    registered('XSQ_CANCEL_DONE','TSC03',{ senderKey: 'another-sender' }), registered('XSQ_CANCEL_DONE','TSC03',{ block: true }),
  ])).mockResolvedValueOnce(result([registered('XSQ_REFUND_DONE','TSC03'), registered('XSQ_CANCEL_DONE','TSC03')]));
  vi.stubGlobal('fetch', mock);
  expect(await approvedOrderUpdates(config)).toEqual(['refund_completed']);
  expect(await approvedOrderUpdates(config)).toEqual(['refund_completed']);
  expect(mock).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(301_000);
  expect(await approvedOrderUpdates(config)).toEqual(['refund_completed','claim_closed_zero']);
  expect(mock).toHaveBeenLastCalledWith(expect.stringContaining('templateStatus=TSC03'), expect.objectContaining({ redirect: 'error' }));
});

it('조회 오류를 승인 철회로 해석하지 않는다', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ header: { isSuccessful: false } })));
  await expect(approvedOrderUpdates({ ...config, appKey: 'unavailable-app' })).rejects.toThrow('kakao_template_review_unavailable');
});
