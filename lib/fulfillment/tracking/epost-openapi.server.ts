import 'server-only';
import { createHash } from 'node:crypto';
import { sanitizeTrackingText } from './sanitize';
import type { TrackingEvent, TrackingEventStatus, TrackingLookup, TrackingTarget } from './types';

/**
 * 우정사업본부 공공데이터 OpenAPI "우체국 종적 조회(통합배송조회)"(data.go.kr 15035122). 무료·자동승인이고, 우체국택배(13자리 등기번호)를
 * 택배사 자신의 공식 API로 조회한다 — 이미 처리방침에 적힌 수탁자(우체국택배)에게 번호를 다시 묻는 것이라 새 수탁자가 생기지 않는다.
 * 변경 알림(웹훅)은 없어 주기 조회만 한다. 응답은 XML이고, 같은 기관의 "국내우편물 종적 조회(등기)"(15000390) 칸 이름도 함께 읽는다.
 * 기관 엔드포인트는 http만 응답한다(https는 응답 없음, 2026-11-30 확인) — 서비스키·등기번호가 평문으로 오가므로 키는 이 용도로만 발급해 쓴다.
 *
 * 응답의 보내는 분·받는 분 이름(senderName·receiveName·applcntNm·addrseNm)은 읽지 않는다. 처리 내용에 섞인 수령인 이름·휴대폰 번호는
 * `sanitizeTrackingText`로 지운다.
 */
export const EPOST_OPENAPI_ENDPOINT = 'http://openapi.epost.go.kr/trace/retrieveLongitudinalCombinedService/retrieveLongitudinalCombinedService/getLongitudinalCombinedList';

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function decode(value: string): string {
  return value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (entity, body: string) => body[0] === '#'
      ? String.fromCodePoint(body[1].toLowerCase() === 'x' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10))
      : ENTITIES[body.toLowerCase()] ?? entity)
    .replace(/\s+/g, ' ').trim();
}
/** 블록 안 첫 번째 칸 값(이름 대소문자 무시). */
function field(block: string, names: readonly string[]): string | null {
  for (const name of names) {
    const match = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, 'i').exec(block);
    if (match) { const value = decode(match[1]); if (value) return value; }
  }
  return null;
}

const DATE_TAGS = ['date', 'dlvyDate'] as const;
/**
 * 이벤트 블록을 찾는다. 날짜 칸을 감싼 반복 요소(예: `<longitudinalCombinedList>`)를 찾아 그 요소마다 한 이벤트로 읽고, 감싼 요소를 못 찾으면
 * 날짜 칸이 나올 때마다 끊어 읽는다.
 */
function eventBlocks(xml: string): string[] {
  const dates = [...xml.matchAll(new RegExp(`<(${DATE_TAGS.join('|')})>`, 'gi'))];
  if (!dates.length) return [];
  const before = xml.slice(0, dates[0].index);
  const opens = [...before.matchAll(/<([A-Za-z][\w.-]*)(?:\s[^>]*)?>/g)].map(match => match[1]).reverse();
  const container = opens.find(name => !before.slice(before.lastIndexOf(`<${name}`)).includes(`</${name}>`));
  if (container) {
    const blocks = [...xml.matchAll(new RegExp(`<${container}(?:\\s[^>]*)?>([\\s\\S]*?)</${container}>`, 'g'))].map(match => match[1]);
    if (blocks.length && blocks.every(block => DATE_TAGS.some(tag => new RegExp(`<${tag}>`, 'i').test(block)))) return blocks;
  }
  return dates.map((match, index) => xml.slice(match.index, dates[index + 1]?.index ?? xml.length));
}

/**
 * 우체국 처리 현황 글 → 정규 상태. '운송장출력'처럼 아직 우체국이 물건을 받지 않은 기록은 확인 중이다.
 * 반송 길의 기록은 '배달완료'·'배달준비'라는 글이 함께 있어도 반송이다 — 보낸 곳에 되돌아온 것을 고객 수령이나 배송 출발로 읽지 않는다.
 * 반송 사유가 상세 칸에만 적히는 응답에 대비해 상세 글도 함께 본다. 잘못 반송으로 읽힌 정상 배달은 '배송 확인 필요'로 사람이 보게 되므로,
 * 헷갈리면 반송 쪽으로 판정한다.
 */
export function epostStatus(status: string | null, detail: string | null = null): TrackingEventStatus {
  const value = status ?? '';
  if (/운송장\s*(출력|발행|등록)/.test(value)) return 'unknown';
  if (/반송|반환/.test(`${value} ${detail ?? ''}`)) return 'returned';
  if (/배달\s*완료/.test(value)) return 'delivered';
  if (/배달\s*준비|배달\s*출발|배송\s*출발/.test(value)) return 'out_for_delivery';
  if (/미배달|배달\s*불가|사고|보관/.test(value)) return 'exception';
  if (/접수|인수|집하|집화/.test(value)) return 'accepted';
  if (/발송|도착|중계|교환|이송|운송/.test(value)) return 'in_transit';
  return 'unknown';
}

function instant(date: string | null, time: string | null): string | null {
  const day = date ? /^(\d{4})[.\-/](\d{1,2})[.\-/](\d{1,2})$/.exec(date.replace(/\s/g, '')) : null;
  const clock = time ? /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(time.replace(/\s/g, '')) : null;
  if (!day || !clock) return null;
  const pad = (value: string) => value.padStart(2, '0');
  return `${day[1]}-${pad(day[2])}-${pad(day[3])}T${pad(clock[1])}:${clock[2]}:${clock[3] ?? '00'}+09:00`;
}

/** XML 응답 → 조회 결과. 오류 응답(키·한도·없는 번호)은 이벤트 없이 결과 종류만 돌려준다. */
export function epostOpenApiLookupFromXml(xml: string): TrackingLookup {
  /* 공공데이터포털 게이트웨이 오류(키·한도·서비스 오류)는 정상 응답에 없는 `returnAuthMsg`·`returnReasonCode`로 온다. 이 칸이 있으면
     어떤 값이든 조회 오류다 — '없는 번호'로 기록하면 2일 뒤 '택배사 기록 없음'으로 잘못 잡힌다. */
  const gateway = field(xml, ['returnAuthMsg']) ?? field(xml, ['returnReasonCode']);
  if (gateway && gateway !== '00' && !/^NORMAL/i.test(gateway)) {
    return { outcome: 'error', errorCode: /LIMITED/i.test(gateway) ? 'epost_openapi_quota'
      : /SERVICE_KEY|UNREGISTERED|ACCESS_DENIED|DEADLINE|^(20|30|31|32|33)$/i.test(gateway) ? 'epost_openapi_key' : 'epost_openapi_gateway' };
  }
  const events = eventBlocks(xml).flatMap((block): TrackingEvent[] => {
    const occurredAt = instant(field(block, ['date', 'dlvyDate']), field(block, ['time', 'dlvyTime']));
    if (!occurredAt) return [];
    const statusText = sanitizeTrackingText(field(block, ['statue', 'status', 'processSttus', 'trtmntSe']));
    const detail = sanitizeTrackingText(field(block, ['remark', 'detailDc']));
    const location = sanitizeTrackingText(field(block, ['location', 'nowLc']));
    const description = [statusText, detail].filter(Boolean).join(' · ') || null;
    const eventKey = createHash('sha256').update(JSON.stringify([occurredAt, statusText, location])).digest('hex').slice(0, 40);
    return [{
      eventKey, status: epostStatus(statusText, detail), occurredAt,
      ...(description ? { description } : {}), ...(location ? { location } : {}),
      raw: { source: 'epost_openapi', ...(statusText ? { status: statusText } : {}) },
    }];
  });
  if (events.length) return { outcome: 'ok', events };
  const success = field(xml, ['successYN', 'successYn']);
  const message = field(xml, ['errorMessage', 'resultMsg']) ?? '';
  if (success?.toUpperCase() === 'N' && !/없|존재하지|조회된/.test(message)) return { outcome: 'error', errorCode: 'epost_openapi_error' };
  return { outcome: 'not_found' };
}

export async function epostOpenApiLookup(serviceKey: string, target: TrackingTarget, signal: AbortSignal, fetcher: typeof fetch = fetch): Promise<TrackingLookup> {
  if (target.carrier !== 'epost') return { outcome: 'error', errorCode: 'carrier_unsupported' };
  const url = new URL(EPOST_OPENAPI_ENDPOINT);
  /* data.go.kr는 Encoding·Decoding 두 키를 준다. Encoding 키(%2B 등)를 넣어도 한 번 풀어 같은 값으로 보낸다(두 번 인코딩하면 키 오류). */
  let key = serviceKey;
  if (/%[0-9A-F]{2}/i.test(key)) { try { key = decodeURIComponent(key); } catch { /* 그대로 쓴다 */ } }
  url.searchParams.set('serviceKey', key);
  url.searchParams.set('rgist', target.trackingNumber);
  const response = await fetcher(url, { signal, cache: 'no-store', headers: { Accept: 'application/xml' } });
  if (response.status === 429) return { outcome: 'error', errorCode: 'epost_openapi_quota' };
  if (!response.ok) return { outcome: 'error', errorCode: `epost_openapi_http_${response.status}` };
  return epostOpenApiLookupFromXml(await response.text());
}
