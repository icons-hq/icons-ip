
/**
 * 탈퇴 신청 기능이 꺼져 있는 동안 1:1 문의로 받은 탈퇴를 운영자가 처리할 때(admin_process_member_withdrawal) 지우는 것과
 * 남는 것 — 고객 안내(회원 탈퇴 화면)·어드민 처리 화면이 이 목록 하나를 쓰고, 법정 문서(약관 제7조·방침 제3조)도 같은 범위를 말한다.
 * 보존 근거가 없는 정보는 처리 때 지운다(20261126104000). 이메일 원문은 처리 결과를 문의 답변 메일로 알리도록 emailRetentionDays일
 * 남겼다가 정리 잡이 지우고, 같은 이메일·소셜 계정의 재가입은 복원할 수 없게 바꾼 값으로 rejoinBlockYears년 막는다.
 * 순서·끝 글자는 고객 문장의 조사('은')에 맞춰 둔다. 범위가 바뀌면 docs/account-deletion-retention-policy.md §5와 함께 바꾼다.
 */
export const INQUIRY_WITHDRAWAL_SCOPE = {
  erased: [
    '배송지', '인증한 휴대폰 번호', '마케팅 정보 수신 동의', '성별·활동 기록', '재입고 알림 신청', '생년월일·프로필 사진', '성인 인증 기록',
    '위시리스트·장바구니', '알림함', 'IP 팔로우', '쓰지 않은 쿠폰', '출석 코인', '소셜 로그인 연결',
  ],
  /** 닉네임은 지우지 않고 이 이름(+짧은 구분 번호)으로 바꾼다 — 리뷰·커뮤니티 작성물에는 이 이름으로 표시된다. */
  anonymizedName: '탈퇴한 회원',
  /** 이메일 원문 보관 일수(처리 결과 안내). DB private.run_member_withdrawal_retention의 3일과 같다. */
  emailRetentionDays: 3,
  /** 같은 이메일·소셜 계정 재가입 차단 기간. DB private.withdrawn_signin_blocks의 1년과 같다. */
  rejoinBlockYears: 1,
  /** 전자상거래법(소비자 불만·분쟁처리 기록)에 따라 3년 보관하는 것. */
  inquiries: '1:1 문의·상품 문의 기록',
  /** 지우지 않고 작성자를 익명화한 이름으로 남기는 게시물. */
  posts: '리뷰·커뮤니티 작성물',
  transactionRecords: '주문·결제·환불·티켓 거래 기록',
  rejoin: '탈퇴 처리 뒤 1년 동안은 같은 이메일이나 같은 소셜 계정으로 다시 가입할 수 없어요',
} as const;


const blockerContracts = {
  active_order: '/orders',
  active_received_gift: '/gifts',
  active_shipping_collect: '/orders',
  active_claim_fee: '/orders',
  subscription_active: '/my/subscriptions',
  subscription_payment_pending: '/my/subscriptions',
  billing_registration_pending: '/my/subscriptions',
  billing_card_cleanup: '/my/subscriptions',
  active_cancellation: '/orders',
  active_order_payment: '/orders',
  active_ticket_payment: '/tickets',
  active_payment_attempt: '/settings',
  active_order_refund: '/orders',
  active_ticket_refund: '/tickets',
  active_refund: '/settings',
  active_ticket: '/tickets',
  active_ticket_cancellation: '/tickets',
  staff_handover: '/settings',
  not_available: '/settings',
} as const;

export type AccountDeletionBlockerCode = keyof typeof blockerContracts;

// `code in blockerContracts`는 프로토타입 체인까지 훑는다. 지금은 아래 path 대조가
// 막지만, 코드 허용 판정이 다른 필드의 방어 한 겹에만 기대지 않게 한다.
const ACCOUNT_DELETION_BLOCKER_CODES: readonly string[] = Object.keys(blockerContracts);

export interface AccountDeletionBlocker {
  code: AccountDeletionBlockerCode;
  count: number;
  path: '/orders' | '/tickets' | '/settings' | '/gifts' | '/my/subscriptions';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeBlockers(value: unknown): AccountDeletionBlocker[] | null {
  if (!Array.isArray(value)) return null;

  const blockers: AccountDeletionBlocker[] = [];
  for (const candidate of value) {
    if (!isRecord(candidate)) return null;
    const { code, count, path } = candidate;
    if (typeof code !== 'string' || !ACCOUNT_DELETION_BLOCKER_CODES.includes(code)) return null;
    const typedCode = code as AccountDeletionBlockerCode;
    const expectedPath = blockerContracts[typedCode];
    if (!Number.isSafeInteger(count) || (count as number) < 1) return null;
    if (path !== expectedPath) return null;
    blockers.push({ code: typedCode, count: count as number, path: expectedPath });
  }
  return blockers;
}

/** 진행 중 의무 목록 응답 검증. 하나라도 계약(코드·건수·해소 경로)과 다르면 null — 어드민 탈퇴 요청 처리 결과도 같은 모양이다. */
export function parseAccountDeletionBlockers(value: unknown): AccountDeletionBlocker[] | null {
  return normalizeBlockers(value);
}


/** 고객이 직접 신청한 탈퇴가 처리되기까지의 유예(일). DB `request_my_member_withdrawal`의 interval과 같다. */
export const MEMBER_WITHDRAWAL_GRACE_DAYS = 30;

/** 탈퇴 사유(선택). 자유 입력은 받지 않는다 — 개인정보가 섞이지 않게. DB check와 같은 집합·순서다. */
export const MEMBER_WITHDRAWAL_REASONS = [
  { code: 'no_products', label: '원하는 상품이 없어요' },
  { code: 'price', label: '가격·배송비가 부담돼요' },
  { code: 'delivery', label: '배송·교환·반품이 불편했어요' },
  { code: 'usability', label: '사이트 이용이 불편해요' },
  { code: 'privacy', label: '개인정보가 걱정돼요' },
  { code: 'other_account', label: '다른 계정을 쓸 거예요' },
  { code: 'not_using', label: '이용할 일이 없어요' },
  { code: 'other', label: '기타' },
] as const;
export type MemberWithdrawalReason = (typeof MEMBER_WITHDRAWAL_REASONS)[number]['code'];
export function isMemberWithdrawalReason(value: unknown): value is MemberWithdrawalReason {
  return typeof value === 'string' && MEMBER_WITHDRAWAL_REASONS.some((reason) => reason.code === value);
}

/** 신청을 막는 사유: 운영 권한과 정기배송·정기결제(유예 중 갱신 주문이 막히므로 먼저 해지한다). DB와 같은 집합이다. */
export const MEMBER_WITHDRAWAL_REQUEST_BLOCKER_CODES: readonly AccountDeletionBlockerCode[] = [
  'staff_handover', 'subscription_active', 'subscription_payment_pending', 'billing_registration_pending', 'billing_card_cleanup',
];

/** 탈퇴가 처리되면 더 쓸 수 없는 것(신청 화면이 숫자로 보인다). */
export interface MemberWithdrawalLosses {
  storeCredit: number;
  coupons: number;
  coins: number;
}

export interface MemberWithdrawalPresentation {
  /** 신청·조회를 할 수 있는가(설정이 없거나 응답이 계약과 다르면 false — 화면은 1:1 문의만 안내한다). */
  available: boolean;
  state: 'none' | 'scheduled';
  /** 현재 세션이 최근 10분 안에 로그인한 세션인가(아니면 다시 로그인해야 신청할 수 있다). */
  recentAuth: boolean;
  /** 신청을 막는 사유(운영 권한·정기배송). */
  requestBlockers: AccountDeletionBlocker[];
  /** 신청은 막지 않지만 처리를 기다리게 하는 진행 중 거래(주문·환불·티켓·선물). */
  pendingBlockers: AccountDeletionBlocker[];
  losses: MemberWithdrawalLosses;
  requestedAt: string | null;
  scheduledFor: string | null;
  /** 처리 예정일이 지났는가(DB 시각 기준). 지났는데 예정이 남아 있으면 진행 중 거래가 끝나길 기다리는 중이다. */
  due: boolean;
}

export const UNAVAILABLE_MEMBER_WITHDRAWAL_PRESENTATION: MemberWithdrawalPresentation = {
  available: false,
  state: 'none',
  recentAuth: false,
  requestBlockers: [],
  pendingBlockers: [],
  losses: { storeCredit: 0, coupons: 0, coins: 0 },
  requestedAt: null,
  scheduledFor: null,
  due: false,
};

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function instant(value: unknown): string | null | undefined {
  if (value === null) return null;
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : undefined;
}

/** `preview_my_member_withdrawal` 응답 검증. 계약과 하나라도 다르면 사용할 수 없음으로 본다(fail closed). */
export function parseMemberWithdrawalPreview(value: unknown): MemberWithdrawalPresentation {
  if (!isRecord(value) || !isRecord(value.losses)) return UNAVAILABLE_MEMBER_WITHDRAWAL_PRESENTATION;
  const requestBlockers = normalizeBlockers(value.requestBlockers);
  const pendingBlockers = normalizeBlockers(value.pendingBlockers);
  const storeCredit = count(value.losses.storeCredit);
  const coupons = count(value.losses.coupons);
  const coins = count(value.losses.coins);
  const requestedAt = instant(value.requestedAt);
  const scheduledFor = instant(value.scheduledFor);
  if (requestBlockers === null || pendingBlockers === null || storeCredit === null || coupons === null || coins === null
    || requestedAt === undefined || scheduledFor === undefined || typeof value.recentAuth !== 'boolean'
    || typeof value.due !== 'boolean' || (value.due && value.state !== 'scheduled')
    || (value.state !== 'none' && value.state !== 'scheduled')
    || requestBlockers.some((blocker) => !MEMBER_WITHDRAWAL_REQUEST_BLOCKER_CODES.includes(blocker.code))
    || (value.state === 'scheduled') !== (requestedAt !== null && scheduledFor !== null)
    || (value.state === 'none' && (requestedAt !== null || scheduledFor !== null))) {
    return UNAVAILABLE_MEMBER_WITHDRAWAL_PRESENTATION;
  }
  return {
    available: true,
    state: value.state,
    recentAuth: value.recentAuth,
    requestBlockers,
    pendingBlockers,
    losses: { storeCredit, coupons, coins },
    requestedAt,
    scheduledFor,
    due: value.due,
  };
}

/** 탈퇴 처리 예정일·처리일 표기(KST, 예: 2027년 1월 1일). */
export function formatMemberWithdrawalDate(value: string): string {
  const parts = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', year: 'numeric', month: 'numeric', day: 'numeric' })
    .formatToParts(new Date(value));
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? '';
  return `${part('year')}년 ${part('month')}월 ${part('day')}일`;
}
