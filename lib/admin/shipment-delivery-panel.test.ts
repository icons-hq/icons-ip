import { describe, expect, it } from 'vitest';
import {
  activeDeliveryPolicy, deliveryChangeBlockReason, deliveryExcludedNote, deliveryHistoryRows, deliveryMethodChangeSummary, deliveryMethodChoices, deliveryNowLocal,
  deliveryPanelIsCompact, deliveryRecordBlockReason, deliveryRecordConfirmRequest,
} from './shipment-delivery-panel';
import { deliveryHistoryFixture, deliveryPanelShipment, deliveryPolicyFixture } from './shipment-delivery-panel.fixture';

describe('배송 방식을 바꿀 수 없는 이유', () => {
  const blocked = (overrides: Parameters<typeof deliveryPanelShipment>[0]) => deliveryChangeBlockReason(deliveryPanelShipment({ canSelect: false, ...overrides }));
  it('서버가 막는 조건을 순서대로 말한다', () => {
    expect(blocked({ summary: { method: 'digital', policy: null, providerName: null, canIssueReceipt: false } })).toBe('배송없음·디지털 상품은 주문 때 정한 방식을 바꿀 수 없습니다.');
    expect(blocked({ summary: { method: 'parcel', customerMethod: 'none', policy: null, providerName: null, canIssueReceipt: false } })).toContain('배송없음·디지털');
    expect(blocked({ status: 'canceled' })).toBe('취소된 배송 건은 방식을 바꿀 수 없습니다.');
    expect(blocked({ status: 'shipping' })).toBe('이미 발송했거나 배송이 끝난 배송 건은 방식을 바꿀 수 없습니다.');
    expect(blocked({ exportedAt: '2026-11-26T00:00:00Z' })).toBe('출고지시를 이미 보낸 배송 건은 방식을 바꿀 수 없습니다.');
    expect(blocked({ orderStatus: 'pending' })).toBe('결제가 확인된 주문만 방식을 바꿀 수 있습니다.');
    expect(blocked({})).toBe('취소·반품·교환 요청이 진행 중이거나 운송장이 이미 등록된 배송 건은 방식을 바꿀 수 없습니다.');
  });
  it('개발 용어와 옛 말(전달·방법)을 쓰지 않는다', () => {
    for (const status of ['ready', 'shipping', 'canceled'] as const) expect(blocked({ status })).not.toMatch(/전달|방법|활성|버전/);
  });
});

describe('고를 수 있는 배송 방식', () => {
  it('택배는 늘 고를 수 있고 택배 외 방식은 켜진 운영 조건이 있어야 한다', () => {
    const shipment = deliveryPanelShipment({ policies: [deliveryPolicyFixture('quick'), deliveryPolicyFixture('pickup', { state: 'draft' }), deliveryPolicyFixture('freight', { state: 'stopped' })] });
    expect(deliveryMethodChoices(shipment)).toEqual({ methods: ['parcel', 'quick'], excluded: ['pickup', 'direct', 'freight'] });
    expect(deliveryMethodChoices(deliveryPanelShipment())).toEqual({ methods: ['parcel'], excluded: ['quick', 'pickup', 'direct', 'freight'] });
  });
  it('같은 방식의 켜진 운영 조건이 여럿이면 가장 새 것을 쓰고, 없으면 null이다', () => {
    const shipment = deliveryPanelShipment({ policies: [deliveryPolicyFixture('quick', { revision: 2, id: 'old' }), deliveryPolicyFixture('quick', { revision: 5, id: 'new' }), deliveryPolicyFixture('quick', { revision: 9, id: 'draft', state: 'draft' })] });
    expect(activeDeliveryPolicy(shipment, 'quick')?.id).toBe('new');
    expect(activeDeliveryPolicy(shipment, 'direct')).toBeNull();
  });
  it('목록에서 뺀 방식을 한 줄로 알린다', () => {
    expect(deliveryExcludedNote([])).toBeNull();
    expect(deliveryExcludedNote(['quick', 'pickup'])).toBe('퀵·방문수령은 이 출고지에서 켜져 있지 않아 목록에서 뺐습니다. 배송정보 관리에서 켤 수 있습니다.');
    expect(deliveryExcludedNote(['quick', 'pickup', 'direct', 'freight'])).toContain('퀵·방문수령·직접배송·화물배송은 ');
  });
});

describe('접힌 한 줄과 펼친 카드', () => {
  const parcel = { method: 'parcel' as const, policy: null, providerName: null, canIssueReceipt: false };
  it('택배이고 이력도 기록할 일도 없으면 한 줄이다', () => {
    expect(deliveryPanelIsCompact(deliveryPanelShipment())).toBe(true);
    expect(deliveryPanelIsCompact(deliveryPanelShipment({ summary: { ...parcel, method: 'digital' } }))).toBe(true);
  });
  it('택배 외 방식·변경 이력·기록할 일이 있으면 카드다', () => {
    expect(deliveryPanelIsCompact(deliveryPanelShipment({ summary: { ...parcel, method: 'quick' } }))).toBe(false);
    expect(deliveryPanelIsCompact(deliveryPanelShipment({ history: [deliveryHistoryFixture('method_selected', {})] }))).toBe(false);
    expect(deliveryPanelIsCompact(deliveryPanelShipment({ canTransition: true, summary: { ...parcel, method: 'none' } }))).toBe(false);
  });
});

describe('인계·수령을 기록할 수 없는 이유', () => {
  const quick = { method: 'quick' as const, policy: null, providerName: null, canIssueReceipt: false };
  it('발주확인 전과 진행 중인 요청을 구분하고, 끝났거나 기록 대상이 아니면 말하지 않는다', () => {
    expect(deliveryRecordBlockReason(deliveryPanelShipment({ orderStatus: 'paid', summary: quick }))).toBe('발주확인 뒤에 인계·수령을 기록할 수 있습니다.');
    expect(deliveryRecordBlockReason(deliveryPanelShipment({ orderStatus: 'confirmed', summary: quick }))).toBe('취소·반품·교환 요청이 진행 중이어서 지금은 기록할 수 없습니다.');
    expect(deliveryRecordBlockReason(deliveryPanelShipment({ canTransition: true, summary: quick }))).toBeNull();
    expect(deliveryRecordBlockReason(deliveryPanelShipment({ status: 'delivered', summary: quick }))).toBeNull();
    expect(deliveryRecordBlockReason(deliveryPanelShipment())).toBeNull();
    expect(deliveryRecordBlockReason(deliveryPanelShipment({ status: 'shipping', summary: { ...quick, method: 'pickup' } }))).toBeNull();
  });
});

describe('발송처리·배송완료 확인창', () => {
  it('인계 기록은 발송처리이고 고객 화면의 업체와 앱 알림을 말한다', () => {
    const request = deliveryRecordConfirmRequest({ kind: 'quick_handoff', reference: '2026112600010001', originName: '김포', providerName: '라인퀵' });
    expect(request).toMatchObject({ title: '퀵 인계를 기록하고 발송처리할까요?', confirmLabel: '발송처리', cancelLabel: '돌아가기' });
    expect(request.message).toBe('김포 · 배송 건 2026112600010001\n배송중으로 바뀌고, 고객 주문 화면에 배송 업체(라인퀵)가 바로 보입니다. 주문이 처음 배송중이 되면 고객에게 앱 알림이 갑니다.');
  });
  it('수령 기록은 배송완료이고 청약철회·거래확정 기한의 시작을 말한다', () => {
    const request = deliveryRecordConfirmRequest({ kind: 'pickup_receive', reference: '2026112600010002' });
    expect(request).toMatchObject({ title: '방문수령 완료로 기록할까요?', confirmLabel: '배송완료로 기록', cancelLabel: '돌아가기' });
    expect(request.message).toContain('배송 건 2026112600010002');
    expect(request.message).toContain('청약철회·거래확정 기한은 입력한 수령 시각부터 셉니다.');
    expect(request.message).toContain('고객에게 앱 알림이 갑니다.');
    expect(deliveryRecordConfirmRequest({ kind: 'none_receive', reference: 'x' }).title).toBe('직접전달 완료로 기록할까요?');
    expect(deliveryRecordConfirmRequest({ kind: 'freight_handoff', reference: 'x' }).title).toBe('화물배송 인계를 기록하고 발송처리할까요?');
  });
});

describe('이력 표시', () => {
  it('방식 변경은 무엇이 어떻게 바뀌었고 누가 바꿨는지 보인다', () => {
    expect(deliveryMethodChangeSummary({ fromMethod: 'parcel', toMethod: 'quick', customerRequestReference: '전화' })).toBe('택배 → 퀵 · 고객 요청');
    expect(deliveryMethodChangeSummary({ fromMethod: 'quick', toMethod: 'parcel', source: 'dispatch_console', dispatchReason: '사유' })).toBe('퀵 → 택배 · 판매자가 바꿈');
    expect(deliveryMethodChangeSummary({ fromMethod: 'parcel', toMethod: 'unknown' })).toBeNull();
    expect(deliveryMethodChangeSummary({})).toBeNull();
  });
  it('인계와 수령은 같은 열을 발송관리 창과 같은 이름으로 부른다', () => {
    const handoff = deliveryHistoryRows('quick_handoff', { operatorName: '김', providerName: '업체', providerPhone: '010', handoffReference: '접수번호', occurredAt: '2026-11-26T01:00:00Z' });
    expect(handoff.map(row => row.label)).toEqual(['인계한 담당자', '배송 업체·기사', '업체 연락처', '인계 확인 내용', '인계 시각']);
    expect(handoff.at(-1)).toMatchObject({ time: true });
    const receive = deliveryHistoryRows('pickup_receive', { operatorName: '김', receiptReference: '본인', recipientKind: 'self', occurredAt: '2026-11-26T01:00:00Z' });
    expect(receive.map(row => row.label)).toEqual(['수령을 확인한 담당자', '수령 확인 내용', '수령 시각']);
    expect(deliveryHistoryRows('forced_delivered', { reason: '창고 확인', occurredAt: '2026-11-26T01:00:00Z' }).map(row => row.label)).toEqual(['강제 배송완료 사유', '강제 배송완료 시각']);
  });
  it('방식 변경 이력은 고객 요청 내용·배송비 유지 동의 내용과 바꾼 이유를 사실대로 부른다', () => {
    const rows = deliveryHistoryRows('method_selected', { customerRequestReference: '전화 요청', feeConsentReference: '동의', dispatchReason: '고객 전화' });
    expect(rows).toEqual([{ label: '고객이 요청한 내용', value: '전화 요청' }, { label: '배송비 유지 동의 내용', value: '동의' }, { label: '바꾼 이유', value: '고객 전화' }]);
  });
  it("글 없이 바꾼 방식 변경은 두 글이 ''로 남는다 — 줄은 만들지 않고 '고객 요청' 꼬리표는 그대로다", () => {
    const evidence = { fromMethod: 'parcel', toMethod: 'quick', customerRequestReference: '', feeConsentReference: '' };
    expect(deliveryHistoryRows('method_selected', evidence)).toEqual([]);
    expect(deliveryMethodChangeSummary(evidence)).toBe('택배 → 퀵 · 고객 요청');
    expect(deliveryHistoryRows('method_selected', { ...evidence, customerRequestReference: '전화 요청' })).toEqual([{ label: '고객이 요청한 내용', value: '전화 요청' }]);
  });
  it('담당자·확인 내용 없이 남긴 인계·수령 기록은 있는 값만 보인다', () => {
    expect(deliveryHistoryRows('quick_handoff', { providerName: '업체', providerPhone: '010', occurredAt: '2026-11-26T01:00:00Z' }).map(row => row.label))
      .toEqual(['배송 업체·기사', '업체 연락처', '인계 시각']);
    expect(deliveryHistoryRows('pickup_receive', { recipientKind: 'self', occurredAt: '2026-11-26T01:00:00Z' }).map(row => row.label)).toEqual(['수령 시각']);
  });
});

describe('인계·수령 기록 양식의 선택 칸', () => {
  it("담당자와 확인 내용은 이름에 '(선택)'을 달고 어디에 보이는지 한 줄로 말한다. 배송 업체·기사와 업체 연락처는 그대로 필수다", async () => {
    const { DELIVERY_RECORD_FORM_COPY, DELIVERY_RECORD_RESULT_COPY, deliveryRecordFormCopy } = await import('./shipment-delivery-panel');
    expect(deliveryRecordFormCopy('quick_handoff').operator).toBe('인계한 담당자 (선택)');
    expect(deliveryRecordFormCopy('pickup_receive').operator).toBe('수령을 확인한 담당자 (선택)');
    expect(DELIVERY_RECORD_FORM_COPY).toMatchObject({ handoffReference: '인계 확인 내용 (선택)', receiptReference: '수령 확인 내용 (선택)',
      providerName: '배송 업체·기사', providerPhone: '업체 연락처', optionalNote: '담당자와 확인 내용은 적으면 이 배송 건의 인계·수령 이력에 보입니다.' });
    expect(DELIVERY_RECORD_RESULT_COPY.invalid).not.toContain('담당자');
  });
});

it('인계·수령 시각의 처음 값은 지금(KST)이고 분 단위다', () => {
  expect(deliveryNowLocal(new Date('2026-11-26T01:23:45Z'))).toBe('2026-11-26T10:23');
  expect(deliveryNowLocal(new Date('2026-11-26T16:00:00Z'))).toBe('2026-11-27T01:00');
});

/*
 * QA-O 고칠 것 5: 인계·수령 기록의 거절을 원인별로 말하고, '지금 분'으로 적은 시각이 발주확인과 같은 분이라 거절되는 일을 푼다.
 * DB는 값·형식(22023)과 시각 범위(23514)를 같은 이름으로 돌려준다 — 오류 종류로 나눈다.
 */
describe('인계·수령 기록의 거절 문구와 지금 분', () => {
  it('시각이 범위를 벗어난 거절만 시각 거절로 본다', async () => {
    const { deliveryTimeRejected } = await import('./shipment-delivery-panel');
    expect(deliveryTimeRejected({ code: '23514', message: 'invalid_delivery_evidence' })).toBe(true);
    expect(deliveryTimeRejected({ code: '22023', message: 'invalid_delivery_evidence' })).toBe(false);
    expect(deliveryTimeRejected({ code: '23514', message: 'delivery_delegate_not_allowed' })).toBe(false);
    expect(deliveryTimeRejected(null)).toBe(false);
  });

  it('원인별로 고칠 칸을 말한다 — 방문수령에 없는 배송 업체·기사를 말하지 않는다', async () => {
    const { deliveryRecordErrorMessage } = await import('./shipment-delivery-panel');
    const time = { code: '23514', message: 'invalid_delivery_evidence' }, fields = { code: '22023', message: 'invalid_delivery_evidence' };
    expect(deliveryRecordErrorMessage('quick_handoff', time)).toBe('인계 시각이 발주확인보다 앞이거나 지금보다 뒤입니다. 발주확인 뒤부터 지금까지의 시각으로 고쳐 주세요.');
    expect(deliveryRecordErrorMessage('pickup_receive', time)).toBe('수령 시각이 발주확인보다 앞이거나 지금보다 뒤입니다. 발주확인 뒤부터 지금까지의 시각으로 고쳐 주세요.');
    expect(deliveryRecordErrorMessage('none_receive', time)).toContain('수령 시각이 발주확인보다 앞이거나');
    expect(deliveryRecordErrorMessage('quick_receive', time)).toBe('수령 시각이 인계 시각보다 앞이거나 지금보다 뒤입니다. 인계 뒤부터 지금까지의 시각으로 고쳐 주세요.');
    /* 값·형식 거절은 남은 필수 칸과 길이만 말한다 — 담당자·확인 내용은 선택이라 '적어주세요'라고 하지 않는다. */
    expect(deliveryRecordErrorMessage('pickup_receive', fields)).toBe('수령인 구분을 고르고 고객이 보여 준 확인값 12자리를 넣어주세요. 담당자 이름은 100자, 확인 내용은 2,000자까지입니다.');
    expect(deliveryRecordErrorMessage('quick_handoff', fields)).toBe('배송 업체·기사와 업체 연락처를 적어주세요. 담당자와 업체 이름은 100자, 연락처는 40자, 확인 내용은 2,000자까지입니다.');
    expect(deliveryRecordErrorMessage('pickup_receive', fields)).not.toContain('배송 업체');
    expect(deliveryRecordErrorMessage('pickup_receive', time)).not.toContain('담당자');
    /* 그 밖의 거절은 공용 문구표 그대로다. */
    expect(deliveryRecordErrorMessage('pickup_receive', { code: '23514', message: 'delivery_receipt_code_invalid' })).toBe('고객이 보여 준 확인값이 맞지 않습니다. 고객의 주문 화면에 보이는 값을 다시 확인해주세요.');
  });

  it('지금 분을 적었을 때만 초까지 채운 지금 시각을 돌려준다(1초 앞, 그 분의 시작보다 앞으로 가지 않는다)', async () => {
    const { deliveryOccurredThisMinute } = await import('./shipment-delivery-panel');
    const now = new Date('2026-11-26T07:00:55.400Z');
    expect(deliveryOccurredThisMinute('2026-11-26T07:00:00.000Z', now)).toBe('2026-11-26T07:00:54.400Z');
    expect(deliveryOccurredThisMinute('2026-11-26T07:00:00.000Z', new Date('2026-11-26T07:00:00.300Z'))).toBe('2026-11-26T07:00:00.000Z');
    expect(deliveryOccurredThisMinute('2026-11-26T06:59:00.000Z', now)).toBeNull();
    expect(deliveryOccurredThisMinute('2026-11-26T07:00:30.000Z', now)).toBeNull();
    expect(deliveryOccurredThisMinute('2026-11-26T07:01:00.000Z', now)).toBeNull();
    expect(deliveryOccurredThisMinute(undefined, now)).toBeNull();
  });
});
