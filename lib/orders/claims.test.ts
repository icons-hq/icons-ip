import { describe, expect, it } from 'vitest';
import {
  addBusinessDays,
  buildKorpayCancellationForm,
  canRejectOrderClaim,
  isOpenOrderClaimStage,
  normalizeOrderClaimBuyerNote,
  normalizeRefundAccount,
  ORDER_CLAIM_BUYER_NOTE_MAX,
  ORDER_CLAIM_INTAKE_NOTICES,
  ORDER_CLAIM_STAGES,
  ORDER_CLAIM_TYPES,
  orderClaimAvailability,
  orderClaimDefectInspectionNotice,
  orderClaimEffectiveStage,
  orderClaimNextStages,
  orderClaimReasonWithBuyerNote,
  orderClaimReferenceLabel,
  orderClaimSlaState,
  orderClaimTypeForSlug,
} from './claims';

const NOW = new Date('2026-08-20T06:00:00.000Z');

describe('클레임 유형과 라우트 세그먼트', () => {
  it('콘솔 세그먼트를 유형으로 되돌린다', () => {
    expect(orderClaimTypeForSlug('cancels')).toBe('cancel');
    expect(orderClaimTypeForSlug('returns')).toBe('return');
    expect(orderClaimTypeForSlug('exchanges')).toBe('exchange');
  });

  /* 모르는 세그먼트를 통과시키면 라우트가 임의 문자열로 열린다. */
  it('모르는 세그먼트는 null이다', () => {
    expect(orderClaimTypeForSlug('claims')).toBeNull();
    expect(orderClaimTypeForSlug(undefined)).toBeNull();
  });

  it('클레임번호는 전화로 부를 수 있는 짧은 값이다', () => {
    expect(orderClaimReferenceLabel(12)).toBe('C00012');
  });
});

describe('단계 전이표', () => {
  /* 교환의 종결은 재출고다. 환불 단계가 끼면 화면이 없는 버튼을 그린다. */
  it('교환에는 환불 처리 단계가 없다', () => {
    expect(orderClaimNextStages('exchange', 'collected')).toContain('completed');
    expect(orderClaimNextStages('exchange', 'collected')).not.toContain('processing');
  });

  /* 취소는 회수할 물건이 없으므로 승인이 곧 환불 처리다. */
  it('취소에는 수거 단계가 없다', () => {
    expect(orderClaimNextStages('cancel', 'requested')).toContain('processing');
    expect(orderClaimNextStages('cancel', 'requested')).not.toContain('collecting');
  });

  it('반품은 수거와 입고를 지나야 환불로 간다', () => {
    expect(orderClaimNextStages('return', 'requested')).toContain('collecting');
    expect(orderClaimNextStages('return', 'collecting')).toContain('collected');
    expect(orderClaimNextStages('return', 'collected')).toContain('processing');
  });

  /* 거부는 durable claim과 환불 intent가 열리기 전까지만 가능하다. processing·
     needs_review를 거부하면 주문이 "취소 진행 중"인 채로 얼어붙고 완료도 취소도
     되지 않는다 — DB의 claim_not_rejectable와 같은 규칙이다. */
  it('처리에 착수한 뒤에는 거부할 수 없다', () => {
    expect(canRejectOrderClaim('requested', null)).toBe(true);
    expect(canRejectOrderClaim('in_review', null)).toBe(true);
    expect(canRejectOrderClaim('collecting', null)).toBe(true);
    expect(canRejectOrderClaim('collected', null)).toBe(true);
    expect(canRejectOrderClaim('processing', null)).toBe(false);
    expect(canRejectOrderClaim('needs_review', null)).toBe(false);
    expect(canRejectOrderClaim('completed', null)).toBe(false);
    expect(canRejectOrderClaim('rejected', null)).toBe(false);
  });

  /* 보류는 단계가 아니라 그 위에 덮인 표시다. stage만 보면 processing에서 건
     보류가 "아직 착수 전"으로 보여 같은 동결을 만들 수 있다. */
  it('보류는 보류 직전 단계로 판정한다', () => {
    expect(orderClaimEffectiveStage('on_hold', 'processing')).toBe('processing');
    expect(orderClaimEffectiveStage('on_hold', null)).toBe('requested');
    expect(orderClaimEffectiveStage('collecting', 'processing')).toBe('collecting');

    expect(canRejectOrderClaim('on_hold', 'collecting')).toBe(true);
    expect(canRejectOrderClaim('on_hold', 'processing')).toBe(false);
    expect(canRejectOrderClaim('on_hold', 'needs_review')).toBe(false);
  });

  /* 한 출고지라도 교환품을 재출고했으면(재출고 1/2) 수거중·입고완료·그 보류여도 거부할 수 없다 — 나간 소포의 재고 차감과
     배송 기록이 남는다(TKT-166·ADR-0041). DB가 같은 claim_not_rejectable로 막는다. */
  it('재출고가 시작된 교환은 단계와 무관하게 거부할 수 없다', () => {
    expect(canRejectOrderClaim('collecting', null, true)).toBe(false);
    expect(canRejectOrderClaim('collected', null, true)).toBe(false);
    expect(canRejectOrderClaim('on_hold', 'collecting', true)).toBe(false);
    expect(canRejectOrderClaim('collecting', null, false)).toBe(true);
  });

  it('종결 단계에서는 더 갈 곳이 없다', () => {
    for (const claimType of ORDER_CLAIM_TYPES) {
      expect(orderClaimNextStages(claimType, 'completed')).toEqual([]);
      expect(orderClaimNextStages(claimType, 'rejected')).toEqual([]);
    }
  });

  /* on_hold는 운영 보류이고 needs_review는 provider 정합화 실패다. 둘 다 열린
     단계지만 같은 값이 아니다 — 합치면 자동 복구 큐와 사람 판단 큐가 섞인다. */
  it('보류와 정합화 실패는 서로 다른 열린 단계다', () => {
    expect(isOpenOrderClaimStage('on_hold')).toBe(true);
    expect(isOpenOrderClaimStage('needs_review')).toBe(true);
    expect(ORDER_CLAIM_STAGES).toContain('on_hold');
    expect(ORDER_CLAIM_STAGES).toContain('needs_review');
    expect(isOpenOrderClaimStage('completed')).toBe(false);
    expect(isOpenOrderClaimStage('rejected')).toBe(false);
  });
});

describe('환급 SLA', () => {
  /* 약관 제16조의 기산점은 "반환받은 날"이다. 접수일이 아니다. */
  it('입고 확인 전에는 기한을 지어내지 않는다', () => {
    expect(orderClaimSlaState(
      { claimType: 'return', stage: 'collecting', collectedAt: null, completedAt: null },
      NOW,
    )).toMatchObject({ tone: 'muted', dueAt: null, label: '입고 전' });
  });

  it('취소에는 회수가 없어 기산점이 없다', () => {
    expect(orderClaimSlaState(
      { claimType: 'cancel', stage: 'processing', collectedAt: null, completedAt: null },
      NOW,
    )).toMatchObject({ tone: 'muted', label: '회수 없음' });
  });

  it('교환은 환급이 아니라 재출고를 기다린다', () => {
    expect(orderClaimSlaState(
      {
        claimType: 'exchange',
        stage: 'collected',
        collectedAt: '2026-08-18T00:00:00.000Z',
        completedAt: null,
      },
      NOW,
    )).toMatchObject({ tone: 'muted', label: '재출고 대기' });
  });

  it('입고 확인부터 영업일 3일을 센다', () => {
    const state = orderClaimSlaState(
      {
        claimType: 'return',
        stage: 'processing',
        collectedAt: '2026-08-19T06:00:00.000Z',
        completedAt: null,
      },
      NOW,
    );
    expect(state.tone).toBe('ok');
    expect(state.dueAt).toBe('2026-08-24T06:00:00.000Z');
  });

  it('기한을 넘기면 danger로 강조한다', () => {
    expect(orderClaimSlaState(
      {
        claimType: 'return',
        stage: 'processing',
        collectedAt: '2026-08-01T06:00:00.000Z',
        completedAt: null,
      },
      NOW,
    )).toMatchObject({ tone: 'danger', label: '기한 초과' });
  });

  /* 1027T-033: 확인 버튼을 늦게 누른 시각이 아니라 운영자가 적은 실제 입고일이 기산점이다. */
  it('실제 입고일이 있으면 그 날부터 3영업일째 되는 날의 끝(KST)까지다', () => {
    // 2026-08-18(화) 입고 → 19·20·21(금) → 2026-08-21 23:59:59.999 KST. 확인은 하루 늦은 19일에 눌렀다.
    const state = orderClaimSlaState(
      { claimType: 'return', stage: 'collected', collectedAt: '2026-08-19T06:00:00.000Z', completedAt: null, collectionReceivedOn: '2026-08-18' },
      NOW,
    );
    expect(state.dueAt).toBe('2026-08-21T14:59:59.999Z');
    expect(state).toMatchObject({ tone: 'ok', label: '2일 남음' });
  });

  it('입고일 기한도 주말을 건너뛰고, 지나면 danger다', () => {
    // 2026-08-14(금) 입고 → 17(월)·18(화)·19(수) → 2026-08-19 끝. NOW(20일 15:00 KST)는 지났다.
    expect(orderClaimSlaState(
      { claimType: 'return', stage: 'processing', collectedAt: '2026-08-14T01:00:00.000Z', completedAt: null, collectionReceivedOn: '2026-08-14' },
      NOW,
    )).toMatchObject({ tone: 'danger', label: '기한 초과', dueAt: '2026-08-19T14:59:59.999Z' });
  });

  /* T11a: 회수 생략 결정이 무효가 되면 단계가 수거중으로 돌아가고 확인 시각이 빈다. 남은 회수 완료일로 기한을 세지 않는다. */
  it('입고 확인 시각이 비면 회수 완료일이 남아 있어도 입고 전이다', () => {
    expect(orderClaimSlaState(
      { claimType: 'return', stage: 'collecting', collectedAt: null, completedAt: null, collectionReceivedOn: '2026-08-18' },
      NOW,
    )).toMatchObject({ tone: 'muted', label: '입고 전', dueAt: null });
  });

  it('입고일이 형식 밖이면 옛 확인 시각으로 센다', () => {
    expect(orderClaimSlaState(
      { claimType: 'return', stage: 'processing', collectedAt: '2026-08-19T06:00:00.000Z', completedAt: null, collectionReceivedOn: '2026-02-30' },
      NOW,
    ).dueAt).toBe('2026-08-24T06:00:00.000Z');
  });

  /* 주말은 영업일이 아니다. 공휴일 달력은 앱에 없으므로 있는 척하지 않는다. */
  it('영업일 계산이 주말을 건너뛴다', () => {
    // 2026-08-21은 금요일. +3영업일 = 2026-08-26(수).
    expect(addBusinessDays(new Date('2026-08-21T00:00:00.000Z'), 3).toISOString())
      .toBe('2026-08-26T00:00:00.000Z');
  });
});

describe('환불계좌 입력', () => {
  it('비어 있으면 수집하지 않는다', () => {
    expect(normalizeRefundAccount({})).toEqual({ ok: true, value: null });
  });

  /* 반쪽 계좌는 송금에 쓸 수 없다. 저장해 두면 환급 시점에 다시 물어야 한다. */
  it('세 칸 중 하나라도 비면 거절한다', () => {
    const result = normalizeRefundAccount({ bankName: '국민은행', accountNumber: '110123456789' });
    expect(result.ok).toBe(false);
  });

  it('계좌번호는 숫자와 하이픈만 받는다', () => {
    expect(normalizeRefundAccount({
      accountHolder: '홍길동',
      accountNumber: '110-1234-567890; drop',
      bankName: '국민은행',
    }).ok).toBe(false);
  });

  it('공백을 정리해 통과시킨다', () => {
    expect(normalizeRefundAccount({
      accountHolder: ' 홍길동 ',
      accountNumber: '110-1234-567890',
      bankName: ' 국민은행 ',
    })).toEqual({
      ok: true,
      value: { bankName: '국민은행', accountNumber: '110-1234-567890', accountHolder: '홍길동' },
    });
  });
});

describe('코페이 취소 접수 양식', () => {
  const form = buildKorpayCancellationForm({
    amount: 43000,
    merchantName: '확인 필요',
    orderId: '11111111-1111-4111-8111-111111111111',
    orderReference: '81111111',
    paidAt: '2026-08-14T05:00:00.000Z',
    reason: '단순 변심 반품',
  });

  it('접수에 필요한 여섯 칸을 모두 담는다', () => {
    for (const label of ['상호명', '결제일자', '주문번호', '취소금액', '승인번호', '카드사']) {
      expect(form).toContain(label);
    }
  });

  /* 승인번호는 결제사 원장에서만 확인되는 값이다. 지어내면 잘못된 건이 취소된다. */
  it('모르는 값은 지어내지 않고 확인 필요로 남긴다', () => {
    expect(form).toContain('승인번호: 확인 필요');
    expect(form).toContain('카드사: 확인 필요');
  });

  it('전액 취소임을 금액 옆에 명시한다', () => {
    expect(form).toContain('43,000원 (전액)');
  });
});

describe('구매자 접수 가능 여부', () => {
  it('집계 상태만 배송완료여도 실제 배송 수량이 부족하면 반품을 열지 않는다', () => {
    const availability = orderClaimAvailability({
      orderStatus: 'delivered', hasActiveClaim: false,
      eligibility: { cancel: false, return: false, exchange: false },
    });
    expect(availability.find((entry) => entry.claimType === 'return')?.available).toBe(false);
  });

  it('발주확인 이력이 있는 결제완료 주문도 서버가 취소를 금지하면 닫는다', () => {
    const availability = orderClaimAvailability({
      orderStatus: 'paid', hasActiveClaim: false,
      eligibility: { cancel: false, return: false, exchange: false },
    });
    expect(availability.find((entry) => entry.claimType === 'cancel')?.available).toBe(false);
  });

  it('서버 자격 조회가 없으면 접수 가능 상태를 추정하지 않는다', () => {
    expect(orderClaimAvailability({ orderStatus: 'paid', hasActiveClaim: false, eligibility: null })
      .every((entry) => !entry.available)).toBe(true);
  });

  it('배송 중부터 서버가 전체 수량 자격을 확인한 주문만 접수한다', () => {
    const shipping = orderClaimAvailability({ orderStatus: 'shipping', hasActiveClaim: false,
      eligibility: { cancel: false, return: false, exchange: false } });
    expect(shipping.find((entry) => entry.claimType === 'return')?.available).toBe(false);
    expect(shipping.find((entry) => entry.claimType === 'exchange')?.available).toBe(false);
    expect(shipping.find((entry) => entry.claimType === 'cancel')?.available).toBe(false);

    const eligibleTransit = orderClaimAvailability({ orderStatus: 'shipping', hasActiveClaim: false, eligibility: { cancel: false, return: true, exchange: true } });
    expect(eligibleTransit.filter(entry => entry.claimType !== 'cancel').every(entry => entry.available)).toBe(true);

    const delivered = orderClaimAvailability({ orderStatus: 'delivered', hasActiveClaim: false,
      eligibility: { cancel: false, return: true, exchange: true } });
    expect(delivered.filter((entry) => entry.claimType !== 'cancel').every((entry) => entry.available)).toBe(true);
    expect(delivered.find((entry) => entry.claimType === 'cancel')?.available).toBe(false);
  });

  it.each([
    ['pending', true], ['paid', true], ['confirmed', true], ['shipping', true],
    ['delivered', true], ['done', true], ['canceled', false],
  ] as const)('DB가 판정한 제작·제공 전후 취소 가능 여부를 따른다: %s', (orderStatus, expected) => {
    const cancel = orderClaimAvailability({ orderStatus, hasActiveClaim: false,
      eligibility: { cancel: true, return: true, exchange: true } })
      .find((entry) => entry.claimType === 'cancel');
    expect(cancel?.available).toBe(expected);
  });

  /* 주문당 활성 클레임은 하나다. 버튼을 감추지 않고 이유를 적는다. */
  it('활성 클레임이 있으면 이유와 함께 막는다', () => {
    const blocked = orderClaimAvailability({ orderStatus: 'delivered', hasActiveClaim: true });
    expect(blocked.every((entry) => entry.available)).toBe(false);
    expect(blocked[0].blockedReason).toContain('처리 중인 클레임');
  });
});

/* R26: 고객 접수 안내는 '출고지'를 말하지 않는다. 반송지는 배송 묶음마다 안내된다. */
it('고객 접수 안내는 출고지 대신 배송 묶음별 반송지로 말한다', () => {
  for (const notice of Object.values(ORDER_CLAIM_INTAKE_NOTICES)) expect(notice).not.toContain('출고지');
  expect(ORDER_CLAIM_INTAKE_NOTICES.return).toContain('안내된 배송 묶음별 반송지에서');
  expect(ORDER_CLAIM_INTAKE_NOTICES.exchange).toContain('안내된 배송 묶음별 반송지에서');
});

/* 2026-12-02 MD 요청: 하자·오배송이면 무엇이 문제인지 남길 칸이 없었다. 요청 reason(1~200자, 사유 정정 RPC는 제어 문자를 받지 않는다)에 붙인다. */
describe('고객이 남기는 신청 내용', () => {
  it('공백·줄바꿈·제어 문자를 한 칸으로 모으고 비면 없음으로 본다', () => {
    expect(normalizeOrderClaimBuyerNote('  고리가\n\t부러져\u0007 왔어요 ')).toEqual({ ok: true, value: '고리가 부러져 왔어요' });
    expect(normalizeOrderClaimBuyerNote('   ')).toEqual({ ok: true, value: null });
    expect(normalizeOrderClaimBuyerNote(undefined)).toEqual({ ok: true, value: null });
    expect(normalizeOrderClaimBuyerNote(3).ok).toBe(false);
  });

  it(`${ORDER_CLAIM_BUYER_NOTE_MAX}자까지 받고, 가장 긴 사유 이름에 붙여도 요청 글 200자를 넘지 않는다`, () => {
    const longest = normalizeOrderClaimBuyerNote('가'.repeat(ORDER_CLAIM_BUYER_NOTE_MAX));
    expect(longest.ok && longest.value?.length).toBe(ORDER_CLAIM_BUYER_NOTE_MAX);
    expect(normalizeOrderClaimBuyerNote('가'.repeat(ORDER_CLAIM_BUYER_NOTE_MAX + 1)).ok).toBe(false);
    const reason = orderClaimReasonWithBuyerNote('상품 하자·오배송 반품', '가'.repeat(ORDER_CLAIM_BUYER_NOTE_MAX));
    expect(reason.length).toBeLessThanOrEqual(200);
    expect(reason).not.toMatch(/[\u0000-\u001f]/);
  });

  it('내용이 없으면 사유 이름 그대로다', () => {
    expect(orderClaimReasonWithBuyerNote('단순 변심 반품', null)).toBe('단순 변심 반품');
    expect(orderClaimReasonWithBuyerNote('상품 하자·오배송 교환', '다른 색이 왔어요')).toBe('상품 하자·오배송 교환 · 다른 색이 왔어요');
  });

  it('하자·오배송 안내는 확인 뒤 돌려보냄·왕복 배송비·연락 경로를 말한다', () => {
    for (const type of ['return', 'exchange'] as const) {
      const notice = orderClaimDefectInspectionNotice(type);
      expect(notice).toContain(type === 'return' ? '반품이 진행되지 않고' : '교환이 진행되지 않고');
      expect(notice).toContain('상품은 다시 보내드려요');
      expect(notice).toContain('왕복 배송비는 고객님 부담');
      expect(notice).toContain('1:1 문의');
    }
  });
});
