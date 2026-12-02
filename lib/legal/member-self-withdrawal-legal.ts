import type { LegalArticle, LegalDocument } from './documents';

/*
 * 고객 직접 탈퇴(30일 유예·철회, ADR-0054)에 맞춘 약관 제7조·개인정보처리방침 제3조·제7조 개정.
 *
 * 2026-12-02 사용자 결정: 회원에게 불리하지 않은 변경(탈퇴 수단을 더하고 철회 기간을 주는 것)이라 사전 공지 없이 같은 날 시행한다.
 * 정식 오픈(12/2 11:00) 뒤라 최초 판처럼 본문을 덮지 않고 개정 이력(이전 판·변경 요약)을 남긴다.
 * 문장은 DB 처리(private.process_member_withdrawal·request_my_member_withdrawal)와 같은 범위를 말한다.
 */
export const MEMBER_SELF_WITHDRAWAL_LEGAL_EFFECTIVE_DATE = '2026-12-02';

const INQUIRY_ROUTE = '마이페이지의 1:1 문의(/my/inquiries)';

const TERMS_CHANGES = [
  '설정의 회원 탈퇴에서 직접 탈퇴를 신청할 수 있게 했습니다. 직접 신청한 탈퇴는 30일 뒤 처리되고 그 전까지 철회할 수 있습니다.',
  '바로 탈퇴를 원하면 1:1 문의로 요청할 수 있고, 회사는 받은 날부터 10일 안에 처리합니다.',
];

const PRIVACY_CHANGES = [
  '직접 신청한 탈퇴는 신청일부터 30일 동안 회원 정보를 보관한 뒤 처리·파기하고, 신청과 함께 광고성 정보 수신 동의를 철회합니다.',
  '탈퇴를 처리한 카카오 로그인 회원의 카카오 회원번호를 카카오 계정과의 연결을 끊을 때까지(최대 7일) 보관합니다.',
  '탈퇴 신청 사유(선택)는 회원과 연결하지 않은 통계로만 남깁니다.',
];

const SELF_WITHDRAWAL_TERMS = [
  '회원은 설정의 회원 탈퇴에서 직접 탈퇴를 신청할 수 있습니다. 직접 신청한 탈퇴는 신청일부터 30일이 지나면 처리되며, 그 전까지는 언제든 같은 화면에서 철회할 수 있습니다.',
  '탈퇴를 신청한 회원은 철회하기 전까지 새로 주문하거나 예매할 수 없지만, 이미 한 주문의 조회·취소·반품·교환과 1:1 문의는 그대로 이용할 수 있습니다. 탈퇴 신청과 함께 광고성 정보 수신 동의는 철회되며, 탈퇴를 철회해도 다시 동의하기 전에는 광고성 정보를 보내지 않습니다. 정기배송을 이용 중인 회원은 해지한 뒤 탈퇴를 신청할 수 있습니다.',
  `30일을 기다리지 않고 바로 탈퇴하기를 원하는 회원은 ${INQUIRY_ROUTE}로 요청할 수 있으며, 회사는 요청을 받은 날부터 10일 안에 처리합니다.`,
];

const ROUTE_NOTICE_PREFIX = '회원이 화면에서 직접 탈퇴를 실행하는 기능은 아직 없습니다.';

function fail(where: string): never {
  throw new Error(`member_self_withdrawal_revision_anchor_missing: ${where}`);
}

function replaceOnce(values: string[], match: (value: string) => boolean, next: (value: string) => string[], where: string): string[] {
  const index = values.findIndex(match);
  if (index < 0) fail(where);
  return [...values.slice(0, index), ...next(values[index]), ...values.slice(index + 1)];
}

function reviseTermsArticle(article: LegalArticle): LegalArticle {
  if (!article.heading.startsWith('제7조 ')) return article;
  let paragraphs = article.paragraphs ?? fail('terms 제7조 paragraphs');
  paragraphs = replaceOnce(paragraphs, (p) => p === '회원은 언제든지 회사에 탈퇴를 요청할 수 있습니다.',
    () => ['회원은 언제든지 탈퇴를 신청할 수 있습니다.'], 'terms 제7조 첫 문장');
  paragraphs = replaceOnce(paragraphs, (p) => p.startsWith(ROUTE_NOTICE_PREFIX), () => SELF_WITHDRAWAL_TERMS, 'terms 제7조 접수 경로');
  paragraphs = replaceOnce(paragraphs, (p) => p.startsWith('탈퇴를 처리하면 그 계정으로 다시 로그인할 수 없고'),
    (p) => [p.replace(
      '다만 1:1 문의로 받은 탈퇴는 처리 결과를 문의 답변으로 알리기 위해 이메일 주소를 탈퇴 처리일부터 3일 동안 보관한 뒤 파기합니다.',
      '다만 처리 결과를 알리기 위해(1:1 문의로 받은 탈퇴는 문의 답변, 직접 신청한 탈퇴는 처리 완료 안내 메일) 이메일 주소를 탈퇴 처리일부터 3일 동안 보관한 뒤 파기합니다.',
    )], 'terms 제7조 처리 결과');
  paragraphs = paragraphs.map((p) => p.replace('삭제를 원하는 리뷰·게시물은 탈퇴를 요청하기 전에 직접 삭제해야 합니다.',
    '삭제를 원하는 리뷰·게시물은 탈퇴가 처리되기 전에 직접 삭제해야 합니다.'));
  return { ...article, paragraphs };
}

function revisePrivacyArticle(article: LegalArticle): LegalArticle {
  if (article.heading.startsWith('제3조 ')) {
    let closing = article.closing ?? fail('privacy 제3조 closing');
    closing = replaceOnce(closing, (c) => c.startsWith('계정 이메일 주소는 1:1 문의로 받은 탈퇴의 처리 결과를'), () => [
      '계정 이메일 주소는 탈퇴 처리 결과를 알리기 위해(1:1 문의로 받은 탈퇴는 문의 답변, 직접 신청한 탈퇴는 처리 완료 안내 메일) 탈퇴 처리일부터 3일 동안 보관한 뒤 파기하며, 카카오계정 탈퇴 알림을 근거로 처리한 경우에는 처리할 때 바로 파기합니다.',
    ], 'privacy 제3조 이메일');
    closing = replaceOnce(closing, (c) => c.startsWith('회원 탈퇴를 처리하면 회사는 계정을 정지해'), (c) => [
      '회원이 설정의 회원 탈퇴에서 직접 탈퇴를 신청하면 회사는 신청일부터 30일 동안 회원 정보를 그대로 보관하고(이 기간에는 언제든 철회할 수 있습니다), 30일이 지나면 아래와 같이 탈퇴를 처리하고 파기합니다. 끝나지 않은 거래가 있으면 그 거래가 끝난 뒤 처리합니다. 신청과 함께 광고성 정보 수신 동의는 철회됩니다. 1:1 문의로 바로 탈퇴를 요청하면 받은 날부터 10일 안에 처리합니다.',
      c,
      '카카오 로그인 연결이 있는 회원의 탈퇴를 처리하면, 카카오 계정과 서비스의 연결을 끊기 위해 카카오 회원번호를 연결 끊기를 마칠 때까지(최대 7일) 보관한 뒤 파기합니다.',
      '탈퇴를 신청할 때 고른 사유(선택)는 회원과 연결하지 않은 통계로만 보관합니다.',
    ], 'privacy 제3조 처리');
    closing = closing.map((c) => c
      .replace('회원 탈퇴 처리 시(탈퇴 신청 기능이 열려 있으면 신청 시) 인증 이력과 함께 파기합니다.', '회원 탈퇴 처리 시 인증 이력과 함께 파기합니다.')
      .replace('삭제를 원하면 탈퇴를 요청하기 전에 직접 삭제해 주세요.', '삭제를 원하면 탈퇴가 처리되기 전에 직접 삭제해 주세요.'));
    return { ...article, closing };
  }
  if (article.heading.startsWith('제7조 ')) {
    const paragraphs = replaceOnce(article.paragraphs ?? fail('privacy 제7조 paragraphs'),
      (p) => p.startsWith('개인정보의 삭제와 처리 정지는 이용약관 제7조의 탈퇴 요청으로 요구할 수 있습니다.'),
      () => [`개인정보의 삭제와 처리 정지는 이용약관 제7조의 탈퇴로 요구할 수 있습니다. 설정의 회원 탈퇴에서 직접 신청하면 30일 뒤 처리되며 그 전까지 철회할 수 있고, 바로 처리를 원하면 ${INQUIRY_ROUTE}로 요청할 수 있습니다. 회사는 바로 처리 요청을 받은 날부터 10일 안에 처리합니다.`],
      'privacy 제7조 권리 행사');
    return { ...article, paragraphs };
  }
  return article;
}

/** 시행일부터 약관·방침에 개정을 적용하고 직전 판을 이전 판으로 남긴다. 다른 문서·시행일 전은 그대로다. */
export function applyMemberSelfWithdrawalRevision(document: LegalDocument, slug: string, today: string): LegalDocument {
  if ((slug !== 'terms' && slug !== 'privacy') || today < MEMBER_SELF_WITHDRAWAL_LEGAL_EFFECTIVE_DATE) return document;
  const articles = document.articles.map(slug === 'terms' ? reviseTermsArticle : revisePrivacyArticle);
  /* 이 개정보다 뒤에 시행된 개정이 이미 얹혀 있으면 본문만 같은 규칙으로 맞추고 그 개정의 시행일·이력은 그대로 둔다. */
  if (document.effectiveDate > MEMBER_SELF_WITHDRAWAL_LEGAL_EFFECTIVE_DATE) return { ...document, articles };
  const olderVersions = [
    ...(document.previousVersion ? [document.previousVersion] : []),
    ...(document.olderVersions ?? []),
  ];
  return {
    ...document,
    effectiveDate: MEMBER_SELF_WITHDRAWAL_LEGAL_EFFECTIVE_DATE,
    articles,
    revisionChanges: slug === 'terms' ? TERMS_CHANGES : PRIVACY_CHANGES,
    previousVersion: { effectiveDate: document.effectiveDate, articles: document.articles },
    ...(olderVersions.length ? { olderVersions } : {}),
  };
}
