import 'server-only';

import { NHN_ALIMTALK_ENDPOINT, type KakaoAlimtalkConfig } from './nhn.server';
import { ORDER_UPDATE_TEMPLATES } from './templates';

const PAGE_SIZE = 1000;
const CACHE_MS = 5 * 60_000;
let last: { sender: string; app: string; until: number; approved: Set<string> } | undefined;

/** 활성 목록을 비우는 것은 승인 철회가 확인된 경우뿐이다. 조회 장애는 다음 작업에서 재시도한다. */
export async function approvedOrderUpdates(config: KakaoAlimtalkConfig) {
  const wanted = ORDER_UPDATE_TEMPLATES.filter(name => config.templateCodes[name]);
  if (!wanted.length) return [];
  if (!last || last.sender !== config.senderKey || last.app !== config.appKey || last.until <= Date.now()) {
    const url = new URL(`${NHN_ALIMTALK_ENDPOINT}/${encodeURIComponent(config.appKey)}/senders/${encodeURIComponent(config.senderKey)}/templates`);
    url.searchParams.set('templateStatus', 'TSC03');
    url.searchParams.set('pageSize', String(PAGE_SIZE));
    const approved = new Set<string>();
    try {
      for (let page = 1; ; page++) {
        url.searchParams.set('pageNum', String(page));
        const response = await fetch(url.toString(), {
          headers: { 'X-Secret-Key': config.secretKey, 'Content-Type': 'application/json;charset=UTF-8' },
          cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(3_000),
        });
        if (!response.ok) throw new Error();
        const data = await response.json();
        const list = data?.templateListResponse;
        if (data?.header?.isSuccessful !== true || data.header.resultCode !== 0 ||
          !Array.isArray(list?.templates) || !Number.isSafeInteger(list.totalCount) || list.totalCount < 0) throw new Error();
        for (const row of list.templates) {
          if (typeof row?.templateCode !== 'string' || typeof row.status !== 'string' || typeof row.senderKey !== 'string') throw new Error();
          if (row.senderKey === config.senderKey && row.status === 'TSC03' && !row.block && !row.dormant) approved.add(row.templateCode);
        }
        if (page * PAGE_SIZE >= list.totalCount) break;
        if (list.templates.length !== PAGE_SIZE) throw new Error();
      }
    } catch {
      throw new Error('kakao_template_review_unavailable');
    }
    last = { sender: config.senderKey, app: config.appKey, approved, until: Date.now() + CACHE_MS };
  }
  const { approved } = last;
  return wanted.filter(name => approved.has(config.templateCodes[name]!));
}
