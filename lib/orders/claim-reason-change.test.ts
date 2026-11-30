import { expect, it } from 'vitest';
import { CLAIM_CHANGE_CONFLICT_MESSAGE, CLAIM_CHANGE_UNKNOWN_MESSAGE } from '@/lib/admin/claim-change-copy';
import { CLAIM_REASON_AGREEMENT_MAX, CLAIM_REASON_AGREEMENT_MIN, CLAIM_REASON_INPUT_ERROR, CLAIM_REASON_RETURN_REFUND_FILED_MESSAGE, CLAIM_REASON_TEXT_MAX, claimReasonBlockedMessage, claimReasonConfirmMessage, claimReasonError, claimReasonReceiptMatches, claimReasonReturnFeeNote, claimReasonSavedMessage, normalizeClaimReasonRequest, parseClaimReasonContext, parseClaimReasonHistory, parseClaimReasonReceipt } from './claim-reason-change';
import { reasonContext as context, reasonReceipt as receipt, reasonRequest as request, returnReasonContext, returnReasonReceipt } from './claim-reason-change.fixture';
it('최초 actor·행 버전·분류·고객 설명·협의·비용 확인만 받는다', () => {
  expect(normalizeClaimReasonRequest(request)).toEqual(request);
  for (const bad of [{ actorId: '' }, { revision: -1 }, { reasonType: 'seller_fault' }, { reason: '' }, { reason: 'x'.repeat(201) }, { agreement: 'x' }, { agreement: 'x'.repeat(501) }, { reason: '설명\n추가' }, { agreement: '협의\t내용' }, { confirmed: false }, { feeReviewed: null }, { amount: 1000 }]) {
    expect(normalizeClaimReasonRequest({ ...request, ...bad })).toBeNull();
  }
  expect(normalizeClaimReasonRequest({ ...request, reason: 'x'.repeat(200), agreement: 'x'.repeat(500) })).not.toBeNull();
  expect(normalizeClaimReasonRequest({ ...request, reason: ' 정정 설명 ', agreement: ' 협의 근거 ' })).toMatchObject({ reason: '정정 설명', agreement: '협의 근거' });
});
it('고객 이력에서 내부 협의와 운영자 식별자를 명시적으로 제외한다', () => {
  const parsed = parseClaimReasonHistory([receipt])!;
  expect(parsed[0]).toMatchObject({ fromReason: context.reason, toReason: request.reason, requestedAt: context.requestedAt });
  expect(parsed[0]).not.toHaveProperty('agreement'); expect(parsed[0]).not.toHaveProperty('actorId'); expect(parsed[0]).not.toHaveProperty('feeReviewed');
});
it('다른 클레임 문맥과 손상된 revision·무변경 결과를 거부한다', () => {
  expect(parseClaimReasonContext(context)).toEqual(context); expect(parseClaimReasonReceipt(receipt)).toEqual(receipt);
  expect(parseClaimReasonContext({ ...context, history: [{ ...receipt, claimId: context.orderId }] })).toBeNull();
  expect(parseClaimReasonReceipt({ ...receipt, resultRevision: receipt.revision + 2 })).toBeNull();
  expect(parseClaimReasonReceipt({ ...receipt, changed: false })).toBeNull();
  expect(parseClaimReasonReceipt({ ...receipt, fromReasonType: receipt.toReasonType, fromReason: receipt.toReason, changed: false, resultRevision: receipt.revision })).not.toBeNull();
  for (const delta of [{ actorId: context.orderId }, { agreement: '다른 내부 근거' }, { feeReviewed: true }, { toReason: '다른 설명' }, { revision: 99 }]) expect(claimReasonReceiptMatches({ ...receipt, ...delta }, request)).toBe(false);
  expect(claimReasonReceiptMatches(receipt, request)).toBe(true);
});

it('DB char_length와 같은 코드포인트로 비BMP 사유·협의의 200/500자 경계를 검사한다', () => {
  const emoji = '😀';
  const full = { ...request, reason: emoji.repeat(200), agreement: emoji.repeat(500) };
  expect(normalizeClaimReasonRequest(full)).toEqual(full);
  expect(normalizeClaimReasonRequest({ ...full, reason: emoji.repeat(201) })).toBeNull();
  expect(normalizeClaimReasonRequest({ ...full, agreement: emoji.repeat(501) })).toBeNull();
  const saved = { ...receipt, fromReason: emoji.repeat(200), toReason: emoji.repeat(199), agreement: emoji.repeat(500) };
  expect(parseClaimReasonHistory([saved])).not.toBeNull();
  expect(parseClaimReasonReceipt(saved)).not.toBeNull();
  expect(parseClaimReasonContext({ ...context, reason: emoji.repeat(200), originalReason: emoji.repeat(200), history: [saved] })).not.toBeNull();
});

/* CLM-029: 반품도 같은 정정을 쓴다. 반품배송비 차감은 사유로 다시 계산되고, 확인은 저장 순간 확인창 한 번이다. */
it('반품 문맥의 반품배송비 정보와 영수증의 차감 전후를 좁힌다', () => {
  expect(parseClaimReasonContext(returnReasonContext)).toEqual(returnReasonContext);
  expect(parseClaimReasonContext({ ...context, returnFee: undefined })).toEqual(context);
  expect(parseClaimReasonContext({ ...context, returnFee: returnReasonContext.returnFee })).toBeNull();
  expect(parseClaimReasonContext({ ...returnReasonContext, returnFee: { ...returnReasonContext.returnFee, deductionAmount: -1 } })).toBeNull();
  expect(parseClaimReasonContext({ ...returnReasonContext, returnFee: { ...returnReasonContext.returnFee, deductionAmount: null } })).not.toBeNull();
  /* 빼지 않는 이유(skipReason): 문자열이나 null을 받고, 키가 없는 옛 응답은 null로 읽는다. 그 밖의 모양은 거절한다. */
  expect(parseClaimReasonContext({ ...returnReasonContext, returnFee: { ...returnReasonContext.returnFee, deductionAmount: 0, skipReason: 'gift_order' } })?.returnFee)
    .toEqual({ ...returnReasonContext.returnFee, deductionAmount: 0, skipReason: 'gift_order' });
  const withoutSkipReason = Object.fromEntries(Object.entries(returnReasonContext.returnFee!).filter(([key]) => key !== 'skipReason'));
  expect(withoutSkipReason).not.toHaveProperty('skipReason');
  expect(parseClaimReasonContext({ ...returnReasonContext, returnFee: withoutSkipReason })).toEqual(returnReasonContext);
  for (const bad of [1, true, '', {}, 'x'.repeat(61)]) expect(parseClaimReasonContext({ ...returnReasonContext, returnFee: { ...returnReasonContext.returnFee, skipReason: bad } })).toBeNull();
  expect(parseClaimReasonReceipt(returnReasonReceipt)).toEqual(returnReasonReceipt);
  const legacy: Record<string, unknown> = { ...receipt }; delete legacy.claimType; delete legacy.fromReturnFeeDeduction; delete legacy.toReturnFeeDeduction;
  expect(parseClaimReasonReceipt(legacy)).toEqual({ ...receipt, claimType: null, fromReturnFeeDeduction: null, toReturnFeeDeduction: null });
  expect(parseClaimReasonReceipt({ ...returnReasonReceipt, claimType: 'gift' })).toBeNull();
  expect(parseClaimReasonReceipt({ ...returnReasonReceipt, toReturnFeeDeduction: -3000 })).toBeNull();
});
it('반품 확인창은 차감 변화·배송비 청구 취소·기존 비용·고객 알림을 한 번에 말한다', () => {
  const toDefect = claimReasonConfirmMessage(returnReasonContext, { reasonType: 'defect', reason: ' 받은 상품이 깨져 있었어요 ' });
  expect(toDefect).toContain('단순 변심 → 상품 하자·오배송'); expect(toDefect).toContain('고객에게 보일 설명: 받은 상품이 깨져 있었어요');
  expect(toDefect).toContain('반품배송비를 빼지 않습니다(지금 차감 예정 3,000원 → 0원).'); expect(toDefect).toContain('고객에게 앱 알림을 보냅니다');
  const toChange = claimReasonConfirmMessage({ ...returnReasonContext, reasonType: 'defect', returnFee: { ...returnReasonContext.returnFee!, deductionAmount: 0, feeInvoiceOpen: true },
    fee: { kind: 'return_shipping', amount: 3000, note: '기존 협의', confirmedAt: context.requestedAt } }, { reasonType: 'change_of_mind', reason: '정상 상품 확인' });
  expect(toChange).toContain('단순 변심 반품배송비를 환불 금액에서 뺄 수 있습니다'); expect(toChange).toContain('배송비 청구는 사유를 바꾸면 취소됩니다');
  expect(toChange).toContain('기존 운영 확인액 3,000원(기존 협의)은 바뀌지 않습니다');
  /* 교환·같은 분류·설정 꺼짐은 반품배송비 문장을 넣지 않는다. */
  expect(claimReasonConfirmMessage(context, { reasonType: 'defect', reason: '하자' })).not.toContain('반품배송비');
  expect(claimReasonConfirmMessage(returnReasonContext, { reasonType: 'change_of_mind', reason: '설명만 정정' })).not.toContain('반품배송비');
  expect(claimReasonConfirmMessage({ ...returnReasonContext, returnFee: { ...returnReasonContext.returnFee!, enabled: false } }, { reasonType: 'defect', reason: '하자' })).not.toContain('반품배송비');
});
it('반품배송비 안내와 저장 결과 문장', () => {
  expect(claimReasonReturnFeeNote(returnReasonContext)).toContain('지금 사유로는 환불 금액에서 반품배송비 3,000원을 뺍니다.');
  expect(claimReasonReturnFeeNote(returnReasonContext)).toContain('편도 3,000원, 최초 무료배송 주문은 왕복');
  expect(claimReasonReturnFeeNote({ ...returnReasonContext, returnFee: { ...returnReasonContext.returnFee!, deductionAmount: null } })).toContain('환불 접수 때 정해집니다');
  expect(claimReasonReturnFeeNote({ ...returnReasonContext, returnFee: { ...returnReasonContext.returnFee!, enabled: false } })).toContain('설정이 꺼져 있어');
  expect(claimReasonReturnFeeNote(context)).toBeNull();
  /* F-16: 지금 사유가 이미 단순 변심이면 '단순 변심으로 정정하면 뺄 수 있다'를 되풀이하지 않는다. 빼지 않는 단순 변심 반품은 정정해도 같다고 말한다. */
  const changeOfMind = claimReasonReturnFeeNote({ ...returnReasonContext, reasonType: 'change_of_mind' });
  expect(changeOfMind).toContain('하자·오배송으로 정정하면 빼지 않습니다.'); expect(changeOfMind).not.toContain('단순 변심으로 정정하면');
  const noDeduction = claimReasonReturnFeeNote({ ...returnReasonContext, reasonType: 'change_of_mind', returnFee: { ...returnReasonContext.returnFee!, deductionAmount: 0 } })!;
  expect(noDeduction).toContain('지금 사유로는 반품배송비를 빼지 않습니다.'); expect(noDeduction).toContain('단순 변심이지만 환불 금액에서 빼지 않는 반품이라');
  expect(noDeduction).not.toContain('단순 변심으로 정정하면'); expect(noDeduction).not.toContain('하자·오배송으로 정정하면 빼지 않');
  const defect = claimReasonReturnFeeNote({ ...returnReasonContext, reasonType: 'defect', returnFee: { ...returnReasonContext.returnFee!, deductionAmount: 0 } })!;
  expect(defect).toContain('지금 사유로는 반품배송비를 빼지 않습니다. 단순 변심으로 정정하면 반품배송비(편도 3,000원, 최초 무료배송 주문은 왕복)를 뺄 수 있습니다.');
  expect(defect).not.toContain('하자·오배송으로 정정하면');
  expect(claimReasonSavedMessage(returnReasonReceipt)).toBe('반품 사유를 정정하고 고객에게 앱 알림을 남겼습니다. 반품배송비 차감이 3,000원에서 0원으로 바뀌었습니다.');
  expect(claimReasonSavedMessage(receipt)).toBe('교환 사유를 정정하고 고객에게 앱 알림을 남겼습니다.');
  expect(claimReasonSavedMessage({ ...receipt, changed: false })).toContain('고객 알림을 추가하지 않았습니다');
  expect(claimReasonError(undefined, 'claim_reason_finance_started')).toContain('환불 접수');
  expect(claimReasonError(undefined, 'claim_reason_stage_unavailable')).toContain('[환불 접수] 전까지');
});
/* 사유 정정 문맥(admin_order_claim_reason_context)의 returnFee.skipReason: 단순 변심인데 빼지 않는 반품은 왜 빼지 않는지까지 말한다. */
it('단순 변심인데 반품배송비를 빼지 않는 반품은 이유를 말하고, 따로 받을 수 있으면 배송비 청구를 알린다', () => {
  const note = (skipReason: string | null) => claimReasonReturnFeeNote({ ...returnReasonContext, reasonType: 'change_of_mind', returnFee: { ...returnReasonContext.returnFee!, deductionAmount: 0, skipReason } })!;
  expect(note('gift_order')).toBe('단순 변심이지만 선물 주문이라 반품배송비를 환불 금액에서 빼지 않습니다. 하자·오배송으로 정정해도 달라지지 않습니다. 필요하면 배송비 청구로 따로 받으세요.');
  expect(note('partial_cancel_unsupported')).toContain('결제사 부분 취소를 쓸 수 없는 결제라 반품배송비를 환불 금액에서 빼지 않습니다.');
  expect(note('fee_exceeds_payment')).toContain('반품배송비가 남은 결제 금액 이상이라');
  expect(note('payment_unavailable')).toContain('결제 내역을 하나로 확인할 수 없어');
  for (const reason of ['gift_order', 'partial_cancel_unsupported', 'fee_exceeds_payment', 'payment_unavailable']) expect(note(reason), reason).toContain('필요하면 배송비 청구로 따로 받으세요.');
  /* 이미 청구가 있는 요청은 다시 받으라고 하지 않는다. 차감을 켜기 전 접수·배송 분실도 청구를 권하지 않는다. */
  expect(note('claim_fee_invoiced')).toBe('단순 변심이지만 이 요청에 배송비 청구가 이미 있어 반품배송비를 환불 금액에서 빼지 않습니다. 하자·오배송으로 정정해도 달라지지 않습니다.');
  expect(note('requested_before_enabled')).toBe('단순 변심이지만 반품배송비 차감을 켜기 전에 접수된 요청이라 반품배송비를 환불 금액에서 빼지 않습니다. 하자·오배송으로 정정해도 달라지지 않습니다.');
  expect(note('carrier_loss')).toBe('단순 변심이지만 배송 중 분실로 회수 없이 환불하는 반품이라 반품배송비를 환불 금액에서 빼지 않습니다. 하자·오배송으로 정정해도 달라지지 않습니다.');
  /* 이유를 모르면(부분 반품·옛 응답·처음 보는 값) 지금까지의 문장 그대로다. 내부 값은 화면에 나오지 않는다. */
  for (const unknown of [null, 'new_reason_code', 'constructor']) {
    expect(note(unknown), String(unknown)).toBe('지금 사유로는 반품배송비를 빼지 않습니다. 단순 변심이지만 환불 금액에서 빼지 않는 반품이라, 하자·오배송으로 정정해도 반품배송비는 달라지지 않습니다.');
  }
  for (const reason of ['gift_order', 'partial_cancel_unsupported', 'claim_fee_invoiced', 'fee_exceeds_payment', 'payment_unavailable', 'requested_before_enabled', 'carrier_loss', 'new_reason_code']) {
    expect(note(reason), reason).not.toMatch(/[a-z]+_[a-z]+/);
  }
  /* 빼는 반품·하자 반품·설정 꺼짐은 이유와 상관없이 지금 문장이다. */
  expect(claimReasonReturnFeeNote({ ...returnReasonContext, returnFee: { ...returnReasonContext.returnFee!, skipReason: 'gift_order' } })).toContain('지금 사유로는 환불 금액에서 반품배송비 3,000원을 뺍니다.');
  expect(claimReasonReturnFeeNote({ ...returnReasonContext, reasonType: 'defect', returnFee: { ...returnReasonContext.returnFee!, deductionAmount: 0, skipReason: 'gift_order' } })).toContain('단순 변심으로 정정하면');
  expect(claimReasonReturnFeeNote({ ...returnReasonContext, returnFee: { ...returnReasonContext.returnFee!, enabled: false, deductionAmount: 0, skipReason: 'gift_order' } })).toContain('설정이 꺼져 있어');
});

/* 운영 확인액의 비용 메모는 선택이다(DB에는 빈 글). 문맥은 빈 메모를 받고, 확인창은 빈 괄호를 남기지 않는다. */
it('메모 없이 적은 운영 확인액도 문맥으로 읽고, 확인창은 금액만 말한다', () => {
  const fee = { kind: 'return_shipping' as const, amount: 6000, note: '', confirmedAt: context.requestedAt };
  expect(parseClaimReasonContext({ ...context, fee })?.fee).toEqual(fee);
  expect(parseClaimReasonContext({ ...context, fee: { ...fee, note: '가'.repeat(500) } })).not.toBeNull();
  for (const bad of [null, 1, '가'.repeat(501)]) expect(parseClaimReasonContext({ ...context, fee: { ...fee, note: bad } })).toBeNull();
  const bare = claimReasonConfirmMessage({ ...context, fee }, { reasonType: 'defect', reason: '하자' });
  expect(bare).toContain('기존 운영 확인액 6,000원은 바뀌지 않습니다.');
  expect(bare).not.toContain('()');
  expect(claimReasonConfirmMessage({ ...context, fee: { ...fee, note: '왕복 택배비' } }, { reasonType: 'defect', reason: '하자' })).toContain('기존 운영 확인액 6,000원(왕복 택배비)은 바뀌지 않습니다.');
});

it('반품이 환불 접수 뒤라 막히면 다음 할 일(결제 담당 요청)을 말하고, 그 밖의 막힘은 원래 이유를 말한다', () => {
  for (const blocked of [{ stage: 'processing', blocker: 'claim_reason_stage_unavailable' }, { stage: 'needs_review', blocker: 'claim_reason_stage_unavailable' },
    { stage: 'completed', blocker: 'claim_reason_stage_unavailable' }, { stage: 'on_hold', blocker: 'claim_reason_stage_unavailable' },
    { stage: 'collected', blocker: 'claim_reason_finance_started' }] as const) {
    expect(claimReasonBlockedMessage({ claimType: 'return', ...blocked })).toBe(CLAIM_REASON_RETURN_REFUND_FILED_MESSAGE);
  }
  expect(CLAIM_REASON_RETURN_REFUND_FILED_MESSAGE).toContain('결제 담당에게 요청해주세요');
  expect(claimReasonBlockedMessage({ claimType: 'return', stage: 'rejected', blocker: 'claim_reason_stage_unavailable' })).toBe(claimReasonError(undefined, 'claim_reason_stage_unavailable'));
  expect(claimReasonBlockedMessage({ claimType: 'exchange', stage: 'processing', blocker: 'claim_reason_finance_started' })).toBe(claimReasonError(undefined, 'claim_reason_finance_started'));
  expect(claimReasonBlockedMessage({ claimType: 'exchange', stage: 'collected', blocker: 'claim_reason_reshipped' })).toContain('재출고');
});

it('입력 제한은 화면 칸과 요청 검증이 같은 값이다(고객용 설명 1~200자, 정정 사유 2~500자)', () => {
  expect([CLAIM_REASON_TEXT_MAX, CLAIM_REASON_AGREEMENT_MIN, CLAIM_REASON_AGREEMENT_MAX]).toEqual([200, 2, 500]);
  expect(normalizeClaimReasonRequest({ ...request, reason: '가'.repeat(CLAIM_REASON_TEXT_MAX), agreement: '가'.repeat(CLAIM_REASON_AGREEMENT_MAX) })).not.toBeNull();
  expect(normalizeClaimReasonRequest({ ...request, reason: '가'.repeat(CLAIM_REASON_TEXT_MAX + 1) })).toBeNull();
  expect(normalizeClaimReasonRequest({ ...request, agreement: '가'.repeat(CLAIM_REASON_AGREEMENT_MAX + 1) })).toBeNull();
  expect(normalizeClaimReasonRequest({ ...request, agreement: '가'.repeat(CLAIM_REASON_AGREEMENT_MIN - 1) })).toBeNull();
  expect(CLAIM_REASON_INPUT_ERROR).toContain('고객용 설명은 1~200자'); expect(CLAIM_REASON_INPUT_ERROR).toContain('정정 사유는 2~500자');
});
it('오류 문구는 확인 체크를 말하지 않고, 다른 사람이 먼저 바꿨다고 말하며, 환급·정합성 같은 옛 말을 쓰지 않는다', () => {
  expect(claimReasonError('PT409')).toBe(CLAIM_CHANGE_CONFLICT_MESSAGE);
  expect(claimReasonError(undefined, 'unknown_code')).toBe(CLAIM_CHANGE_UNKNOWN_MESSAGE);
  expect(claimReasonError(undefined, 'invalid_claim_reason_change')).toBe(CLAIM_REASON_INPUT_ERROR);
  for (const message of ['claim_not_found', 'invalid_claim_reason_change', 'claim_reason_type_unavailable', 'claim_reason_stage_unavailable', 'claim_reason_reshipped', 'claim_reason_finance_started',
    'claim_reason_fee_review_required', 'claim_reason_original_deadline_expired', 'claim_reason_request_conflict']) {
    expect(claimReasonError(undefined, message), message).not.toMatch(/같은 요청|환급|정합성|해당|확인 항목/);
  }
  expect(CLAIM_REASON_RETURN_REFUND_FILED_MESSAGE).not.toContain('환급');
});
