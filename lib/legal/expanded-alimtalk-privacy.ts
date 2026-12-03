import { expandedAlimtalkPrivacySchedule } from '@/lib/auth/contact-channels';
import { kstDay } from '@/lib/admin/kst';
import type { BusinessInfo } from './business-info';
import { getLegalDocument, type LegalDocument } from './documents';

const changes = [
  '회원가입을 완료하면 본인이 인증한 국내 휴대폰 번호로 가입 완료 알림톡을 1회 보냅니다. 메시지에는 가입 완료 사실과 고객센터 주소가 담깁니다.',
  '주문한 회원에게 취소·반품 접수와 처리 결과, 환불 처리 내역, 출고 지연과 예정일 변경, 배달 출발과 배송 완료를 알립니다. 분할 배송은 해당 배송 건을 기준으로 안내합니다.',
  '엔에이치엔클라우드 주식회사와 주식회사 카카오에 인증한 휴대폰 번호와 해당 안내에 필요한 정보만 전달합니다. 취소·반품 안내에는 신청 유형을, 환불 안내에는 처리 내역과 금액을, 일정 안내에는 기존·변경 예정일 또는 다음 안내일을 포함합니다.',
];

/** 공개 문서의 최신 시행판과 그 이력을 가져온 뒤, 추가 알림톡의 공지·시행 일정을 적용한다. */
export function getPublishedLegalDocument(slug: string, businessInfo?: BusinessInfo, now = new Date()) {
  const current = getLegalDocument(slug, businessInfo, now);
  return current?.slug === 'privacy' ? expandedAlimtalkPrivacyRevision(current, kstDay(now)) : current;
}

export function expandedAlimtalkPrivacyRevision(
  current: LegalDocument, today: string, dates = expandedAlimtalkPrivacySchedule(),
): LegalDocument {
  if (!dates || today < dates.announcedDate) return current;
  if (today < dates.effectiveDate) {
    return { ...current, pendingRevision: { ...dates, heading: '회원가입 및 주문 처리 알림톡 안내', changes } };
  }
  const articles = current.articles.map(article => {
    if (article.heading.startsWith('제2조 ')) {
      const closing = article.closing?.map(line => line.startsWith('휴대폰 번호 인증으로 확인한 번호는')
        ? '휴대폰 번호 인증으로 확인한 번호는 위 목적과 회원 본인에게 가입 완료, 주문 접수, 취소·반품 접수 및 환불 처리, 상품 출고 일정과 지연, 상품 발송·배달 출발·배송 완료를 안내하는 카카오톡 알림톡 발송에만 이용합니다. 문자 메시지를 통한 알림·거래 안내와 마케팅 정보 발송에는 이용하지 않습니다.'
        : line);
      return { ...article, closing };
    }
    if (article.heading.startsWith('제5조 ') && article.table) {
      const closing = article.closing?.map(line => line.startsWith('카카오톡 알림톡 수탁자')
        ? '카카오톡 알림톡 수탁자(엔에이치엔클라우드 주식회사, 주식회사 카카오)에는 인증한 휴대폰 번호와 해당 안내에 필요한 내용만 전달됩니다. 가입 안내에는 가입 완료 사실과 고객센터 주소를 담습니다. 주문 안내에는 주문번호·상품명·주문 상세 주소와 안내 종류에 따른 결제금액, 취소·반품 유형, 환불 처리 내역·금액, 기존·변경 출고 예정일 또는 다음 안내일, 택배사·운송장번호·배송 상태를 담습니다.'
        : line);
      const rows = article.table.rows.map(row => row[0] === '엔에이치엔클라우드 주식회사'
        ? [row[0], '카카오톡 알림톡(회원가입·주문·취소·반품·환불·출고 일정·배송 안내) 발송 대행', row[2]] : row);
      return { ...article, closing, table: { ...article.table, rows } };
    }
    return article;
  });
  const olderVersions = current.previousVersion ? [current.previousVersion, ...(current.olderVersions ?? [])] : [];
  return { ...current, effectiveDate: dates.effectiveDate, articles, revisionChanges: changes,
    previousVersion: { effectiveDate: current.effectiveDate, articles: current.articles }, olderVersions };
}
