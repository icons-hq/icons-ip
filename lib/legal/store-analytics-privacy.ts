import type { LegalArticle, LegalDocument } from './documents';

/*
 * 선택 방문 통계(analytics-v1, docs/runbooks/store-analytics-activation.md)를 켜기 위한 개인정보처리방침 개정.
 *
 * 2026-12-03 사용자 결정: 방침 제13조의 7일 사전 공지 없이 같은 날 시행한다. 방문 통계는 화면 아래 안내에서 참여에
 * 동의한 브라우저에서만 수집하므로, 동의하지 않은 이용자의 처리는 달라지지 않는다.
 * 정식 오픈(12/2 11:00) 뒤라 본문을 덮지 않고 개정 이력(이전 판·변경 요약)을 남긴다.
 * 문장은 원장(supabase/migrations/20261020085250_store_analytics_collection.sql·20261023030100_store_analytics_notice_events.sql)과
 * 동의 안내(lib/store-analytics-notice.ts)가 실제로 다루는 범위만 말한다. 안내 문구를 바꾸면 새 안내 판을 만들고 이 방침도 함께 고친다.
 */
export const STORE_ANALYTICS_PRIVACY_EFFECTIVE_DATE = '2026-12-03';

export const STORE_ANALYTICS_PRIVACY_ANCHOR = 'store-analytics';

const PRIVACY_CHANGES = [
  '공개 화면 방문 통계(선택)를 시작합니다. 화면 아래 방문 통계 안내에서 참여에 동의한 브라우저에서만 공개 화면 열람, 유입 경로 구분, 마케팅 링크, 상단 공지 노출·클릭과 같은 방문에서 만든 주문의 결제 전환을 방문 세션 단위로 기록합니다. 동의하지 않으면 기록하지 않으며 쇼핑과 구매는 그대로 이용할 수 있습니다.',
  '방문 통계에는 회원번호·이메일·이름·IP 주소·브라우저 정보·전체 주소(URL)·검색어를 저장하지 않고 외부 분석서비스로 보내지 않습니다. 원자료와 주문 연결은 최근 90일, 개인·세션·주문을 식별할 수 없는 일별 합계는 13개월 보관합니다.',
  '방문 통계 선택을 기억하는 쿠키(180일)와 방문 세션을 구분하는 쿠키를 사용하며, 화면 아래 방문 통계 설정에서 언제든 철회할 수 있습니다.',
];

const COLLECTION_ROW = [
  '방문 통계 (선택)',
  '공개 화면 유형과 상품·IP·분류 등의 식별번호, 알려진 유입 경로 구분(검색·소셜·이메일 등), 마케팅 링크 번호, 상단 공지 노출·클릭, 관측 시각, 임의로 만든 방문 세션 식별값(복원할 수 없게 변환해 저장), 같은 방문에서 만든 주문의 주문번호',
  '화면 아래 방문 통계 안내에서 참여에 동의한 브라우저로 공개 화면을 이용할 때',
];

const PURPOSE = '방문 통계에 동의한 이용자의 공개 화면 이용·유입 경로·마케팅 링크 성과와 결제 전환 분석을 통한 서비스 개선';

const ANALYTICS_ARTICLE: LegalArticle = {
  id: STORE_ANALYTICS_PRIVACY_ANCHOR,
  heading: '제2조의3 (방문 통계의 선택 수집·이용)',
  paragraphs: [
    '공개 화면의 방문 통계 참여는 선택 사항입니다. 회사는 화면 아래 방문 통계 안내에서 참여에 동의한 브라우저에서만 아래 항목을 기록하며, 장바구니·주문·결제·마이페이지·검색 화면의 이용과 로그인한 운영자의 이용은 기록하지 않습니다.',
    '공개 화면 유형과 상품·IP·분류 등의 식별번호, 알려진 유입 경로 구분, 마케팅 링크 번호, 상단 공지(공지 바·띠배너)의 노출·클릭, 관측 시각과 임의로 만든 짧은 방문 세션을 기록합니다. 같은 방문에서 만든 주문은 결제 전환을 확인하기 위해 주문번호로 연결합니다.',
    '방문 통계에는 회원번호·이메일·이름·IP 주소·브라우저 정보·전체 주소(URL)·검색어를 저장하지 않으며, 외부 분석서비스로 전송하지 않습니다. 방문 통계 참여는 마케팅 정보 수신 동의와 별개입니다.',
    '원자료와 주문 연결은 한국 날짜 기준 최근 90일, 개인·세션·주문을 식별할 수 없는 일별 합계는 13개월 보관합니다. 30분간 활동이 없거나 한국 날짜가 바뀌면 새 방문이며, 한 세션은 최대 24시간입니다. 이 브라우저의 선택은 180일 동안 유지합니다.',
    '거부해도 공개 화면과 구매를 이용할 수 있습니다. 언제든 방문 통계 설정에서 철회할 수 있으며, 철회하면 즉시 추가 수집·주문 연결을 멈추고 현재 세션의 원자료와 주문 연결을 삭제합니다. 이미 식별정보를 없앤 보존 합계는 개인별로 구분하거나 되돌리지 않습니다.',
  ],
};

const RETENTION =
  '방문 통계의 원자료(방문 세션, 공개 화면 열람, 상단 공지 노출·클릭)와 주문 연결은 한국 날짜 기준 최근 90일 동안 보관한 뒤 파기하고, 개인·세션·주문을 식별할 수 없게 만든 일별 합계만 13개월 보관합니다. 이용자가 방문 통계 참여를 철회하면 그 브라우저의 현재 방문 세션 원자료와 주문 연결을 바로 삭제하며, 주문 자체는 위 표의 거래 기록으로 따로 보관합니다.';

const COOKIE =
  '방문 통계 안내에서 참여나 거부를 고르면 그 선택을 기억하는 쿠키를 180일 동안 저장하고, 참여에 동의한 브라우저에는 방문 세션을 구분하는 쿠키를 함께 저장합니다. 방문 세션은 30분 동안 활동이 없거나 한국 날짜가 바뀌면 끝나며 최대 24시간입니다. 방문 통계는 화면 아래 방문 통계 설정에서 따로 거부하거나 철회할 수 있습니다.';

function fail(where: string): never {
  throw new Error(`store_analytics_privacy_anchor_missing: ${where}`);
}

function reviseArticles(articles: LegalArticle[]): LegalArticle[] {
  const revised: LegalArticle[] = [];
  let inserted = false;
  for (const article of articles) {
    if (article.heading.startsWith('제1조 ')) {
      const table = article.table ?? fail('제1조 table');
      revised.push({ ...article, table: { ...table, rows: [...table.rows, COLLECTION_ROW] } });
      continue;
    }
    if (article.heading.startsWith('제2조 ')) {
      const list = article.list ?? fail('제2조 list');
      const at = list.findIndex((item) => item.startsWith('동의한 이용자에 한정한 마케팅'));
      if (at < 0) fail('제2조 마케팅 목적');
      revised.push({ ...article, list: [...list.slice(0, at), PURPOSE, ...list.slice(at)] });
      continue;
    }
    if (article.heading.startsWith('제2조의2 ')) {
      revised.push(article, ANALYTICS_ARTICLE);
      inserted = true;
      continue;
    }
    if (article.heading.startsWith('제3조 ')) {
      revised.push({ ...article, closing: [...(article.closing ?? fail('제3조 closing')), RETENTION] });
      continue;
    }
    if (article.heading.startsWith('제10조 ')) {
      const paragraphs = article.paragraphs ?? fail('제10조 paragraphs');
      revised.push({ ...article, paragraphs: [...paragraphs, COOKIE] });
      continue;
    }
    revised.push(article);
  }
  if (!inserted) fail('제2조의2');
  return revised;
}

/** 시행일부터 방침에 방문 통계 개정을 얹고 직전 판을 이전 판으로 남긴다. 다른 문서·시행일 전은 그대로다. */
export function applyStoreAnalyticsPrivacyRevision(document: LegalDocument, slug: string, today: string): LegalDocument {
  if (slug !== 'privacy' || today < STORE_ANALYTICS_PRIVACY_EFFECTIVE_DATE) return document;
  const articles = reviseArticles(document.articles);
  /* 이 개정보다 뒤에 시행된 개정이 이미 얹혀 있으면 본문만 같은 규칙으로 맞추고 그 개정의 시행일·이력은 그대로 둔다. */
  if (document.effectiveDate > STORE_ANALYTICS_PRIVACY_EFFECTIVE_DATE) return { ...document, articles };
  const olderVersions = [
    ...(document.previousVersion ? [document.previousVersion] : []),
    ...(document.olderVersions ?? []),
  ];
  return {
    ...document,
    effectiveDate: STORE_ANALYTICS_PRIVACY_EFFECTIVE_DATE,
    articles,
    revisionChanges: PRIVACY_CHANGES,
    previousVersion: { effectiveDate: document.effectiveDate, articles: document.articles },
    ...(olderVersions.length ? { olderVersions } : {}),
  };
}
