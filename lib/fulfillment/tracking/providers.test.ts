import { describe, expect, it, vi } from 'vitest';
import { deliveryTrackingWebhookUrl, routerTrackingAdapter, trackingAdapterFromEnvironment } from './adapter.server';
import { deliveryTrackerEvents, deliveryTrackerLookup, deliveryTrackerStatus, deliveryTrackerWatch, iconsCarrierFromDeliveryTracker } from './delivery-tracker.server';
import { epostOpenApiLookup, epostOpenApiLookupFromXml, epostStatus } from './epost-openapi.server';
import { runDeliveryTrackingTick, type DeliveryTrackingRepository } from './run';
import { sanitizeTrackingText } from './sanitize';
import { handleDeliveryTrackingWebhook } from './webhook.server';

const signal = new AbortController().signal;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const credentials = { clientId: 'client', clientSecret: 'secret' };

describe('택배사 처리 내용의 개인정보 지우기', () => {
  it('수령인 이름과 휴대폰 번호를 지우고 처리 내용·지점 전화는 남긴다', () => {
    expect(sanitizeTrackingText('배달완료 ( 배달 ) (수령인:김*주님 - 본인)')).toBe('배달완료 ( 배달 )');
    expect(sanitizeTrackingText('배송출발 (배송기사 010-1234-5678)')).toBe('배송출발 (배송기사 )');
    expect(sanitizeTrackingText('부천우체국 TEL : 032.310.7020')).toBe('부천우체국 TEL : 032.310.7020');
    expect(sanitizeTrackingText('(수령인: 홍*동)')).toBeNull();
    expect(sanitizeTrackingText('')).toBeNull();
    expect(sanitizeTrackingText('배송출발 (담당사원:홍길동)')).toBe('배송출발 (담당사원)');
    expect(sanitizeTrackingText('배달준비 집배원 김*수')).toBe('배달준비 집배원');
  });
});

describe('Delivery Tracker 어댑터', () => {
  const track = { data: { track: { events: { edges: [
    { node: { time: '2026-11-27T21:50:00+09:00', status: { code: 'AT_PICKUP', name: '집화' }, description: '인수완료', location: { name: '서울광진우체국' } } },
    { node: { time: '2026-11-28T07:53:00+09:00', status: { code: 'OUT_FOR_DELIVERY', name: '배송출발' }, description: '배달준비', location: { name: '부천우체국' } } },
    { node: { time: '2026-11-28T15:44:00+09:00', status: { code: 'DELIVERED', name: '배달완료' }, description: '배달완료 (수령인:김*주님 - 본인)', location: { name: '부천우체국' } } },
    { node: { time: null, status: { code: 'IN_TRANSIT' } } },
  ] } } } };

  it('GraphQL 이벤트를 정규 상태로 바꾸고 개인정보와 시각 없는 이벤트를 뺀다', () => {
    const events = deliveryTrackerEvents(track.data);
    expect(events.map(event => [event.status, event.description, event.location])).toEqual([
      ['accepted', '인수완료', '서울광진우체국'], ['out_for_delivery', '배달준비', '부천우체국'], ['delivered', '배달완료', '부천우체국'],
    ]);
    expect(new Set(events.map(event => event.eventKey)).size).toBe(3);
    expect(JSON.stringify(events)).not.toContain('김*주');
  });

  it('상태 코드: 운송장 출력은 확인 중, 배달 실패·수령 대기는 배송 이상, 설명의 반송은 반송, 모르는 코드는 확인 중', () => {
    expect(deliveryTrackerStatus('INFORMATION_RECEIVED', '운송장출력')).toBe('unknown');
    expect(deliveryTrackerStatus('ATTEMPT_FAIL', null)).toBe('exception');
    expect(deliveryTrackerStatus('AVAILABLE_FOR_PICKUP', null)).toBe('exception');
    expect(deliveryTrackerStatus('IN_TRANSIT', '반송 출발')).toBe('returned');
    expect(deliveryTrackerStatus('DELIVERED', '반송 후 배달완료')).toBe('delivered');
    expect(deliveryTrackerStatus('TELEPORTED', null)).toBe('unknown');
  });

  it('조회: 인증 헤더와 택배사 id를 보내고, NOT_FOUND·HTTP 200 안의 오류·한도 초과를 구분한다', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(track));
    expect(await deliveryTrackerLookup(credentials, { carrier: 'epost', trackingNumber: '6082252289155' }, signal, fetcher)).toMatchObject({ outcome: 'ok' });
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe('https://apis.tracker.delivery/graphql');
    expect((init?.headers as Record<string, string>).Authorization).toBe('TRACKQL-API-KEY client:secret');
    const body = JSON.parse(String(init?.body));
    expect(body.variables).toEqual({ carrierId: 'kr.epost', trackingNumber: '6082252289155' });
    expect(body.query).not.toMatch(/recipient|sender|contact/);

    const notFound = vi.fn<typeof fetch>().mockResolvedValue(json({ errors: [{ message: 'x', extensions: { code: 'NOT_FOUND' } }], data: null }));
    expect(await deliveryTrackerLookup(credentials, { carrier: 'hanjin', trackingNumber: '123456789012' }, signal, notFound)).toEqual({ outcome: 'not_found' });
    const forbidden = vi.fn<typeof fetch>().mockResolvedValue(json({ errors: [{ message: 'x', extensions: { code: 'FORBIDDEN' } }] }));
    expect(await deliveryTrackerLookup(credentials, { carrier: 'hanjin', trackingNumber: '123456789012' }, signal, forbidden)).toEqual({ outcome: 'error', errorCode: 'delivery_tracker_forbidden' });
    const limited = vi.fn<typeof fetch>().mockResolvedValue(json({}, 429));
    expect(await deliveryTrackerLookup(credentials, { carrier: 'hanjin', trackingNumber: '123456789012' }, signal, limited)).toEqual({ outcome: 'error', errorCode: 'delivery_tracker_rate_limited' });
    expect(await deliveryTrackerLookup(credentials, { carrier: 'unknown', trackingNumber: '123456789012' }, signal, limited)).toEqual({ outcome: 'error', errorCode: 'carrier_unsupported' });
  });

  it('변경 알림은 48시간 뒤 만료로 등록하고 성공 여부를 돌려준다', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json({ data: { registerTrackWebhook: true } }));
    const now = Date.parse('2026-11-30T00:00:00Z');
    expect(await deliveryTrackerWatch(credentials, { carrier: 'hanjin', trackingNumber: '123456789012' }, 'https://xsquare.kr/api/webhooks/delivery-tracking/s', signal, fetcher, now)).toBe(true);
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body)).variables.input).toEqual({
      carrierId: 'kr.hanjin', trackingNumber: '123456789012', callbackUrl: 'https://xsquare.kr/api/webhooks/delivery-tracking/s', expirationTime: '2026-12-02T00:00:00.000Z',
    });
    expect(iconsCarrierFromDeliveryTracker('kr.hanjin')).toBe('hanjin');
    expect(iconsCarrierFromDeliveryTracker('kr.unknown')).toBeNull();
    expect(iconsCarrierFromDeliveryTracker('kr.cjlogistics')).toBe('cjlogistics');
  });
});

describe('우체국 공식 OpenAPI 어댑터', () => {
  const combined = `<?xml version="1.0" encoding="UTF-8"?><response><header><requestRegiNo>6082252289155</requestRegiNo><successYN>Y</successYN></header>
  <body><regiNo>6082252289155</regiNo><senderName>보내는분</senderName><receiveName>김미주</receiveName>
  <longitudinalCombinedList><date>2026.11.26</date><location>서울광진우체국</location><sortNo>1</sortNo><statue>운송장출력</statue><time>16:30</time></longitudinalCombinedList>
  <longitudinalCombinedList><date>2026.11.27</date><location>서울광진우체국</location><sortNo>2</sortNo><statue>인수완료</statue><time>21:50</time></longitudinalCombinedList>
  <longitudinalCombinedList><date>2026.11.28</date><location>부천우체국</location><sortNo>7</sortNo><statue>배달준비</statue><time>07:53</time></longitudinalCombinedList>
  <longitudinalCombinedList><date>2026.11.28</date><location>부천우체국</location><remark>(수령인:김*주님 - 본인)</remark><sortNo>8</sortNo><statue>배달완료 ( 배달 )</statue><time>15:44</time></longitudinalCombinedList>
  </body></response>`;

  it('통합배송조회 XML을 시각(KST)·상태·지점으로 읽고 이름은 남기지 않는다', () => {
    const lookup = epostOpenApiLookupFromXml(combined);
    expect(lookup.outcome).toBe('ok');
    if (lookup.outcome !== 'ok') return;
    expect(lookup.events.map(event => [event.occurredAt, event.status, event.location, event.description])).toEqual([
      ['2026-11-26T16:30:00+09:00', 'unknown', '서울광진우체국', '운송장출력'],
      ['2026-11-27T21:50:00+09:00', 'accepted', '서울광진우체국', '인수완료'],
      ['2026-11-28T07:53:00+09:00', 'out_for_delivery', '부천우체국', '배달준비'],
      ['2026-11-28T15:44:00+09:00', 'delivered', '부천우체국', '배달완료 ( 배달 )'],
    ]);
    expect(JSON.stringify(lookup)).not.toMatch(/김미주|김\*주|보내는분/);
  });

  it('국내우편물 종적 조회(등기) 칸 이름도 읽는다', () => {
    const domestic = `<response><body><dlvyDe>2026.11.28</dlvyDe><addrseNm>김미주</addrseNm>
      <longitudinalDomesticList><dlvyDate>2026.11.28</dlvyDate><dlvyTime>06:20</dlvyTime><nowLc>부천우체국</nowLc><processSttus>도착</processSttus><detailDc></detailDc></longitudinalDomesticList>
      </body></response>`;
    expect(epostOpenApiLookupFromXml(domestic)).toMatchObject({ outcome: 'ok', events: [{ occurredAt: '2026-11-28T06:20:00+09:00', status: 'in_transit', location: '부천우체국' }] });
  });

  it('없는 번호·키 오류·한도 초과를 구분한다', () => {
    expect(epostOpenApiLookupFromXml('<response><header><successYN>N</successYN><errorMessage>조회된 정보가 없습니다.</errorMessage></header></response>')).toEqual({ outcome: 'not_found' });
    expect(epostOpenApiLookupFromXml('<response><header><successYN>N</successYN><errorMessage>어플리케이션 에러</errorMessage></header></response>')).toEqual({ outcome: 'error', errorCode: 'epost_openapi_error' });
    expect(epostOpenApiLookupFromXml('<OpenAPI_ServiceResponse><cmmMsgHeader><returnAuthMsg>SERVICE_KEY_IS_NOT_REGISTERED_ERROR</returnAuthMsg></cmmMsgHeader></OpenAPI_ServiceResponse>'))
      .toEqual({ outcome: 'error', errorCode: 'epost_openapi_key' });
    expect(epostOpenApiLookupFromXml('<x><returnAuthMsg>LIMITED_NUMBER_OF_SERVICE_REQUESTS_EXCEEDS_ERROR</returnAuthMsg></x>')).toEqual({ outcome: 'error', errorCode: 'epost_openapi_quota' });
    expect(epostOpenApiLookupFromXml('<x><returnAuthMsg>APPLICATION_ERROR</returnAuthMsg><returnReasonCode>01</returnReasonCode></x>')).toEqual({ outcome: 'error', errorCode: 'epost_openapi_gateway' });
    expect(epostOpenApiLookupFromXml('<x><returnReasonCode>30</returnReasonCode></x>')).toEqual({ outcome: 'error', errorCode: 'epost_openapi_key' });
  });

  it('처리 현황 글을 정규 상태로 바꾼다', () => {
    expect(['접수', '인수완료', '발송', '도착', '배달준비', '배달완료(배달)', '미배달', '반송', '운송장출력'].map(status => epostStatus(status)))
      .toEqual(['accepted', 'accepted', 'in_transit', 'in_transit', 'out_for_delivery', 'delivered', 'exception', 'returned', 'unknown']);
  });

  it('반송 길의 기록은 배달완료·배달준비라는 글이 함께 있어도 반송으로 읽는다', () => {
    expect(['배달완료 ( 반송 )', '배달완료(반송)', '반송 배달완료', '반송 배달준비', '반송 도착', '반환'].map(status => epostStatus(status)))
      .toEqual(['returned', 'returned', 'returned', 'returned', 'returned', 'returned']);
    // 반송 사유가 상세 칸에만 적힌 응답
    expect(epostStatus('배달완료', '수취인불명 반송')).toBe('returned');
    expect(epostStatus('배달준비', '(반송)')).toBe('returned');
    // 정상 배달의 상세 글(수령인 표시)은 그대로 배달완료다
    expect(epostStatus('배달완료 ( 배달 )', '(수령인:본인)')).toBe('delivered');
    expect(epostStatus('배달완료', null)).toBe('delivered');
  });

  it('상세 칸에만 반송이 적힌 XML 이벤트도 반송으로 남긴다', () => {
    const returned = `<response><body>
      <longitudinalCombinedList><date>2026.12.05</date><location>서울광진우체국</location><statue>미배달</statue><remark>수취인불명</remark><time>11:10</time></longitudinalCombinedList>
      <longitudinalCombinedList><date>2026.12.08</date><location>남양주우체국</location><remark>반송 (수취인불명)</remark><statue>배달완료</statue><time>14:02</time></longitudinalCombinedList>
      </body></response>`;
    const lookup = epostOpenApiLookupFromXml(returned);
    expect(lookup.outcome).toBe('ok');
    if (lookup.outcome !== 'ok') return;
    expect(lookup.events.map(event => event.status)).toEqual(['exception', 'returned']);
  });

  it('서비스키와 등기번호를 쿼리로 보낸다', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response(combined, { status: 200 }));
    await epostOpenApiLookup('key+/=', { carrier: 'epost', trackingNumber: '6082252289155' }, signal, fetcher);
    const url = new URL(String(fetcher.mock.calls[0][0]));
    expect(url.searchParams.get('serviceKey')).toBe('key+/=');
    await epostOpenApiLookup('key%2B%2F%3D', { carrier: 'epost', trackingNumber: '6082252289155' }, signal, fetcher);
    expect(new URL(String(fetcher.mock.calls[1][0])).searchParams.get('serviceKey')).toBe('key+/=');
    expect(url.searchParams.get('rgist')).toBe('6082252289155');
    expect(await epostOpenApiLookup('k', { carrier: 'hanjin', trackingNumber: '123456789012' }, signal, fetcher)).toEqual({ outcome: 'error', errorCode: 'carrier_unsupported' });
  });
});

describe('택배사별 라우터', () => {
  it('우체국은 공식 키가 있으면 공식 API, 나머지는 Delivery Tracker, 둘 다 없으면 지원하지 않음', async () => {
    const fetcher = vi.fn<typeof fetch>(async input => String(input).startsWith('http://openapi.epost.go.kr')
      ? new Response('<r><successYN>N</successYN><errorMessage>조회된 정보가 없습니다</errorMessage></r>') : json({ errors: [{ extensions: { code: 'NOT_FOUND' } }] }));
    const both = routerTrackingAdapter({ epostServiceKey: 'k', deliveryTracker: credentials, fetcher });
    await both.lookup({ carrier: 'epost', trackingNumber: '6082252289155' }, signal);
    await both.lookup({ carrier: 'hanjin', trackingNumber: '123456789012' }, signal);
    expect(fetcher.mock.calls.map(call => new URL(String(call[0])).host)).toEqual(['openapi.epost.go.kr', 'apis.tracker.delivery']);
    expect(both.watch).toBeUndefined();

    const epostOnly = routerTrackingAdapter({ epostServiceKey: 'k', fetcher });
    expect(await epostOnly.lookup({ carrier: 'hanjin', trackingNumber: '123456789012' }, signal)).toEqual({ outcome: 'error', errorCode: 'carrier_unsupported' });

    const trackerOnly = routerTrackingAdapter({ deliveryTracker: credentials, webhookUrl: 'https://xsquare.kr/hook', fetcher: vi.fn<typeof fetch>().mockResolvedValue(json({ data: { registerTrackWebhook: true } })) });
    expect(await trackerOnly.watch?.({ carrier: 'epost', trackingNumber: '6082252289155' }, signal)).toBe(true);
    expect(await routerTrackingAdapter({ epostServiceKey: 'k', deliveryTracker: credentials, webhookUrl: 'https://xsquare.kr/hook', fetcher })
      .watch?.({ carrier: 'epost', trackingNumber: '6082252289155' }, signal)).toBe(false);
  });

  it('env: 이름이 DB와 같고 키가 하나라도 있어야 만든다. 변경 알림 주소는 https 사이트와 24자 이상 비밀값이 있을 때만', () => {
    expect(trackingAdapterFromEnvironment('router', { DELIVERY_TRACKING_PROVIDER: 'router' })).toEqual({ configured: false, reason: 'credentials_missing' });
    expect(trackingAdapterFromEnvironment('router', { DELIVERY_TRACKING_PROVIDER: 'router', EPOST_OPENAPI_SERVICE_KEY: 'k' }).configured).toBe(true);
    expect(trackingAdapterFromEnvironment('router', { DELIVERY_TRACKING_PROVIDER: 'router', DELIVERY_TRACKER_CLIENT_ID: 'a' })).toEqual({ configured: false, reason: 'credentials_missing' });
    expect(trackingAdapterFromEnvironment('router', { DELIVERY_TRACKING_PROVIDER: 'fake', EPOST_OPENAPI_SERVICE_KEY: 'k' })).toEqual({ configured: false, reason: 'provider_mismatch' });
    const secret = 'x'.repeat(32);
    expect(deliveryTrackingWebhookUrl({ SITE_URL: 'https://xsquare.kr/', DELIVERY_TRACKING_WEBHOOK_SECRET: secret })).toBe(`https://xsquare.kr/api/webhooks/delivery-tracking/${secret}`);
    expect(deliveryTrackingWebhookUrl({ SITE_URL: 'http://localhost:3000', DELIVERY_TRACKING_WEBHOOK_SECRET: secret })).toBeNull();
    expect(deliveryTrackingWebhookUrl({ SITE_URL: 'https://xsquare.kr', DELIVERY_TRACKING_WEBHOOK_SECRET: 'short' })).toBeNull();
  });

  it('회차는 지원하지 않는 택배사를 실패로 세지 않고, 배달완료가 아닌 운송장만 변경 알림을 연장한다', async () => {
    const repository: DeliveryTrackingRepository = {
      targets: vi.fn().mockResolvedValue({ enabled: true, provider: 'router', targets: [
        { carrier: 'hanjin', trackingNumber: 'A00000001' }, { carrier: 'hanjin', trackingNumber: 'A00000002' }, { carrier: 'lost', trackingNumber: 'A00000003' }] }),
      record: vi.fn().mockResolvedValue({ recorded: 2, duplicates: 0, ignored: 0, invalid: 0 }),
      complete: vi.fn().mockResolvedValue({ enabled: true, completed: 1, held: 0, skipped: 0 }),
    };
    const watch = vi.fn().mockResolvedValue(true);
    const adapter = { provider: 'router', watch, lookup: vi.fn(async (target: { carrier: string; trackingNumber: string }) => target.carrier === 'lost'
      ? { outcome: 'error' as const, errorCode: 'carrier_unsupported' }
      : { outcome: 'ok' as const, events: [{ eventKey: target.trackingNumber, status: target.trackingNumber.endsWith('1') ? 'delivered' as const : 'in_transit' as const,
        occurredAt: '2026-11-28T06:00:00Z', raw: {} }] }) };
    const result = await runDeliveryTrackingTick({ repository, adapterFor: () => ({ configured: true, adapter }), now: () => Date.parse('2026-11-28T07:00:00Z') });
    expect(result).toMatchObject({ enabled: true, polled: 3, failed: 0, unsupported: 1, watched: 1 });
    expect(watch).toHaveBeenCalledTimes(1);
    expect(watch.mock.calls[0][0]).toEqual({ carrier: 'hanjin', trackingNumber: 'A00000002' });
  });
});

describe('변경 알림(웹훅) 처리', () => {
  const configuredSecret = 's'.repeat(32);
  const deps = () => ({
    due: vi.fn().mockResolvedValue({ enabled: true, provider: 'router', due: true }),
    repository: () => ({ record: vi.fn().mockResolvedValue({ recorded: 1, duplicates: 0, ignored: 0, invalid: 0 }), complete: vi.fn().mockResolvedValue({ enabled: true, completed: 1, held: 0, skipped: 0 }) }),
    adapterFor: vi.fn().mockReturnValue({ configured: true, adapter: { provider: 'router', lookup: vi.fn().mockResolvedValue({ outcome: 'ok', events: [] }) } }),
  });

  it('비밀 주소가 틀리면 404, 형식이 틀리면 400, 모르는 택배사는 조회 없이 202', () => {
    expect(handleDeliveryTrackingWebhook({ secret: 'wrong', body: '{}', configuredSecret }, deps()).status).toBe(404);
    expect(handleDeliveryTrackingWebhook({ secret: configuredSecret, body: '{}', configuredSecret: undefined }, deps()).status).toBe(404);
    expect(handleDeliveryTrackingWebhook({ secret: configuredSecret, body: 'nope', configuredSecret }, deps()).status).toBe(400);
    expect(handleDeliveryTrackingWebhook({ secret: configuredSecret, body: '{"carrierId":"kr.mars","trackingNumber":"123456789012"}', configuredSecret }, deps()))
      .toEqual({ status: 202 });
  });

  it('DB가 지금 조회할 운송장이라고 할 때만 다시 조회하고, 아니면 아무것도 하지 않는다', async () => {
    const ready = deps();
    const result = handleDeliveryTrackingWebhook({ secret: configuredSecret, body: '{"carrierId":"kr.hanjin","trackingNumber":"1234-5678-9012"}', configuredSecret }, ready);
    expect(result.status).toBe(202);
    await result.work?.();
    expect(ready.due).toHaveBeenCalledWith('hanjin', '123456789012');
    expect(ready.adapterFor).toHaveBeenCalledWith('router');

    const notDue = deps();
    notDue.due.mockResolvedValue({ enabled: true, provider: 'router', due: false });
    await handleDeliveryTrackingWebhook({ secret: configuredSecret, body: '{"carrierId":"kr.hanjin","trackingNumber":"123456789012"}', configuredSecret }, notDue).work?.();
    expect(notDue.adapterFor).not.toHaveBeenCalled();
  });
});
