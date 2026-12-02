import { describe, expect, it } from 'vitest';
import {
  ORDER_PARTIAL_CANCELLATION_STATE_LABELS,
  ORDER_PARTIAL_CANCELLATION_STOCK_KEPT,
  STAFF_CANCELLATION_PARTIALLY_DISPATCHED_GUIDE,
  orderHasUnsentShipmentAfterDispatch,
  orderPartialCancellationBlockerMessage,
  orderPartialCancellationConfirmCopy,
  orderPartialCancellationErrorMessage,
  orderPartialCancellationItemBlockerLabel,
  orderPartialCancellationPanelVisible,
  orderPartialCancellationReconcileMessage,
  orderPartialCancellationResolutionMessage,
  orderPartialCancellationTransferConfirm,
  orderPartialCancellationV1AllocationIssueMessage,
  orderPartialReturnRequestLabel,
} from './order-partial-cancellation';
import { orderClaimReferenceLabel } from '@/lib/orders/claims';
import { ORDER_PARTIAL_CANCELLATION_STATES } from '@/lib/orders/partial-cancellation';

describe('부분 취소 패널 노출', () => {
  it.each([
    ['스위치 OFF·기록 없음', { enabled: false, canManage: true, blockers: ['partial_cancel_disabled'], history: [] }, false],
    ['스위치 OFF·기록 있음(켰다 끈 뒤)', { enabled: false, canManage: true, blockers: ['partial_cancel_disabled'], history: [{}] }, true],
    ['켜짐·발송 전', { enabled: true, canManage: true, blockers: [], history: [] }, true],
    ['켜짐·이미 발송', { enabled: true, canManage: true, blockers: ['shipment_already_dispatched'], history: [] }, false],
    ['켜짐·취소된 주문', { enabled: true, canManage: true, blockers: ['order_not_partial_cancelable'], history: [] }, false],
    ['켜짐·부분 취소 불가 결제', { enabled: true, canManage: true, blockers: ['partial_cancel_unsupported'], history: [] }, true],
    ['켜짐·배분을 확정할 수 없는 버전 1 주문', { enabled: true, canManage: true, blockers: ['partial_cancel_v1_allocation_mismatch'], history: [] }, true],
    ['켜짐·발송 전이지만 진행 중 클레임', { enabled: true, canManage: true, blockers: ['order_claim_in_progress'], history: [] }, true],
    ['조회 권한만·기록 없음', { enabled: true, canManage: false, blockers: [], history: [] }, false],
    ['조회 권한만·기록 있음', { enabled: true, canManage: false, blockers: [], history: [{}] }, true],
  ])('%s', (_label, context, expected) => {
    expect(orderPartialCancellationPanelVisible(context)).toBe(expected);
  });
});

describe('부분 취소 운영 문구', () => {
  it('주문 상태 이름은 어드민 말(신규주문·거래확정)로 말한다 — 결제완료·구매확정이 아니다', () => {
    const message = orderPartialCancellationBlockerMessage('order_not_partial_cancelable');
    expect(message).toContain('신규주문·발주확인·배송중(일부 발송)');
    expect(message).toContain('배송완료·거래확정 주문은 반품으로');
    expect(message).not.toMatch(/결제완료|구매확정/);
  });

  it('고를 수 없는 이유는 운영자 말이고 내부 말(금액 배분·품목)을 쓰지 않는다', () => {
    expect(orderPartialCancellationItemBlockerLabel('allocation_missing')).toBe('주문 당시 금액 기록 없음');
    expect(orderPartialCancellationItemBlockerLabel('order_item_not_found')).toBe('이 주문의 상품이 아님');
    expect(orderPartialCancellationBlockerMessage('legacy_order')).not.toMatch(/배분|품목/);
    expect(orderPartialCancellationBlockerMessage('partial_cancel_v1_allocation_mismatch')).not.toContain('대조');
  });

  it('고객이 정한 내용·권한·합포장 거절은 화면에 적힌 이름으로 다음 할 일을 말한다', () => {
    expect(orderPartialCancellationErrorMessage('partial_cancel_customer_decision_required')).toContain('고객이 정한 내용');
    expect(orderPartialCancellationErrorMessage('partial_cancel_shipment_packed')).toContain('[합포장 관리]');
    expect(orderPartialCancellationErrorMessage('operator_capability_required')).toBe('판매 관리 권한이 없거나 로그인이 끝났습니다. 로그인한 계정을 확인하고, 권한이 없으면 계정 주매니저에게 요청해주세요.');
    expect(orderPartialCancellationErrorMessage('partial_cancel_operation_conflict')).not.toContain('요청 번호');
    expect(orderPartialCancellationErrorMessage('unknown_internal_code')).toContain('새로고침');
    expect(orderPartialCancellationBlockerMessage('partial_cancel_disabled')).toContain('운영 스위치');
  });

  it('송금 담당 권한 거절 문구는 그대로다(서버 액션 시험이 같은 글을 본다)', () => {
    expect(orderPartialCancellationErrorMessage('bank_refund_permission_required'))
      .toBe('송금 담당 권한이 필요합니다. 송금 권한이 있는 관리자 계정으로 로그인했는지 확인해주세요.');
  });

  /* 송금 완료 기록 화면에는 송금 근거 칸만 있다(확인 메모는 2026-11-27에 뺐다). 거절 안내는 화면에 있는 칸만 말한다. */
  it('송금 완료 기록 거절 문구는 송금 근거만 말한다', () => {
    const message = orderPartialCancellationErrorMessage('partial_cancel_transfer_evidence_required');
    expect(message).toBe('송금 근거를 2~300자로 적어주세요.');
    expect(message).not.toContain('메모');
  });

  it('모든 상태에 라벨이 있다', () => {
    expect(Object.keys(ORDER_PARTIAL_CANCELLATION_STATE_LABELS).sort()).toEqual([...ORDER_PARTIAL_CANCELLATION_STATES].sort());
  });

  it('DB 거절 코드를 운영 문구로 옮기고 원문 코드는 노출하지 않는다', () => {
    expect(orderPartialCancellationErrorMessage('warehouse_stop_confirmation_required')).toContain('출고 중단');
    expect(orderPartialCancellationErrorMessage('warehouse_stop_reply_required')).toContain('창고 회신 기록');
    expect(orderPartialCancellationErrorMessage('warehouse_already_shipped')).toContain('반품');
    expect(orderPartialCancellationErrorMessage('warehouse_stop_reply_used')).toContain('다른 취소');
    expect(orderPartialCancellationErrorMessage('partial_cancel_leaves_nothing')).toContain('운영자 전액 취소');
    expect(orderPartialCancellationErrorMessage('partial_cancel_unsupported')).toContain('전액 환불로 돌리지 않습니다');
    expect(orderPartialCancellationErrorMessage('partial_cancel_item_preorder_item')).toContain('예약 판매 상품');
    expect(orderPartialCancellationErrorMessage('unknown_internal_code')).not.toContain('unknown_internal_code');
    expect(orderPartialCancellationErrorMessage('partial_cancel_shipment_packed')).toContain('합포장을 해제');
    expect(orderPartialCancellationErrorMessage('partial_cancel_exceeds_balance')).toContain('남은 결제 금액');
    expect(orderPartialCancellationErrorMessage('partial_cancel_resolution_reason_required')).toContain('해소 사유');
    // 선물 주문은 막지 않는다(환불은 결제한 분에게) — 막힘 문구가 따로 없다.
    expect(orderPartialCancellationBlockerMessage('gift_order')).not.toContain('선물');
    expect(orderPartialCancellationItemBlockerLabel(null)).toBeNull();
    expect(orderPartialCancellationItemBlockerLabel('stock_topology_changed')).toBe('상품 통합·교환 재출고 이력 있음');
  });

  it('버전 1 주문: 배분을 확정할 수 없는 이유를 운영 문구로 옮긴다(원문 코드는 노출하지 않는다)', () => {
    expect(orderPartialCancellationErrorMessage('partial_cancel_v1_allocation_mismatch')).toContain('상품별 환불액을 확정할 수 없습니다');
    expect(orderPartialCancellationErrorMessage('partial_cancel_v1_allocation_unavailable')).toContain('운영자 전액 취소');
    expect(orderPartialCancellationBlockerMessage('partial_cancel_v1_allocation_mismatch')).not.toContain('partial_cancel');
    for (const code of ['amount_mismatch', 'shipping_snapshot_mismatch', 'coupon_amount_mismatch', 'coupon_target_mismatch', 'credit_mismatch',
      'coupon_unrecorded', 'unsupported_discount', 'items_missing']) {
      expect(orderPartialCancellationV1AllocationIssueMessage(code)).toMatch(/[가-힣]/);
    }
    expect(orderPartialCancellationV1AllocationIssueMessage('anything_else')).toBeNull();
    expect(orderPartialCancellationV1AllocationIssueMessage(null)).toBeNull();
  });

  it('결제사 확인 결과: 진행하지 않음은 돈·재고가 그대로라고 말하고, 확인 필요는 출고가 막혀 있다고 말한다', () => {
    expect(orderPartialCancellationReconcileMessage('partial_cancel_rejected')).toContain('돈은 움직이지 않았고');
    expect(orderPartialCancellationReconcileMessage('provider_unavailable')).toContain('출고되지 않습니다');
    expect(orderPartialCancellationReconcileMessage('provider_identity_mismatch')).toContain('provider_identity_mismatch');
  });

  it('모르는 결제사 확인 코드는 다음 할 일을 먼저 말하고 코드는 결제 담당자에게 알려 줄 값으로만 넣는다', () => {
    const message = orderPartialCancellationReconcileMessage('provider_identity_mismatch');
    expect(message.indexOf('[결제사 확인 다시 하기]')).toBeLessThan(message.indexOf('provider_identity_mismatch'));
    expect(message).toContain('결제 담당자에게 코드(provider_identity_mismatch)를 알려 주세요');
  });

  it('결제확인필요 해소를 하지 않은 이유는 아무것도 바꾸지 않았다고 말한다', () => {
    expect(orderPartialCancellationResolutionMessage('balance_unexplained')).toContain('해소하지 않았습니다');
    expect(orderPartialCancellationResolutionMessage('provider_unavailable')).toContain('조회하지 못했습니다');
    expect(orderPartialCancellationResolutionMessage('anything_else')).not.toContain('anything_else');
  });
});

/* 확인창은 되돌릴 수 없는 처리 앞이다. 제목은 환불액을 말하고, 결제 방식마다 확정하면 무엇이 일어나는지를 말한다. */
describe('부분 취소 확인창 문구', () => {
  it('토스 결제: 이 금액만 결제사에서 부분 취소하고, 결제사가 받지 않으면 아무것도 바꾸지 않으며, 구매자에게 알림이 간다', () => {
    const copy = orderPartialCancellationConfirmCopy({ provider: 'toss', refundAmount: 9_500 });
    expect(copy.title).toBe('이 상품만 취소하고 9,500원을 환불할까요?');
    expect(copy.description).toContain('되돌릴 수 없습니다.');
    expect(copy.description).toContain('결제사(토스)에서 이 금액만 부분 취소하고, 결제사 확인 뒤 배송 건에서 뺍니다.');
    expect(copy.description).toContain('결제사가 부분 취소를 받지 않는 결제면 아무것도 바꾸지 않습니다.');
    expect(copy.description).toContain('구매자에게 알림이 갑니다.');
    expect(copy.confirmLabel).toBe('부분 취소 확정');
  });

  it('무통장 결제: 바로 배송 건에서 빼고 환불은 송금 대기로 남는다', () => {
    const copy = orderPartialCancellationConfirmCopy({ provider: 'bank_transfer', refundAmount: 12_500 });
    expect(copy.title).toContain('12,500원을 환불할까요?');
    expect(copy.description).toContain('확정하면 바로 배송 건에서 빼고, 환불은 송금 대기로 남습니다.');
    expect(copy.description).not.toContain('결제사(토스)');
    expect(copy.confirmLabel).toBe('부분 취소 확정 (송금 대기)');
  });

  it('환불 0원(전액 할인 상품): 결제사를 부르지 않고 바로 적용하며 제목에도 0원을 적는다', () => {
    for (const provider of ['toss', 'bank_transfer'] as const) {
      const copy = orderPartialCancellationConfirmCopy({ provider, refundAmount: 0 });
      expect(copy.title).toBe('이 상품만 취소할까요? (환불 0원)');
      expect(copy.description).toContain('결제사에 취소를 요청하지 않고, 바로 배송 건에서 뺍니다.');
      expect(copy.confirmLabel).toBe('부분 취소 확정 (환불 0원)');
    }
  });
});

/* 재고 부족 부분 취소는 판매 재고(재고수량)를 되돌리지 않는다(ADR-0032 보완 2026-12-02) — 창고에 없는 수량이라 되돌리면 품절 옵션이 다시 팔린다. */
describe('부분 취소와 재고수량', () => {
  it('확인창은 모든 결제 방식에서 재고수량을 늘리지 않는다고 말하고, 재고를 되돌린다는 말은 하지 않는다', () => {
    for (const plan of [{ provider: 'toss', refundAmount: 9_500 }, { provider: 'bank_transfer', refundAmount: 12_500 }, { provider: 'toss', refundAmount: 0 }] as const) {
      const copy = orderPartialCancellationConfirmCopy(plan);
      expect(copy.description).toContain('창고에 없는 상품이라 재고수량은 늘리지 않습니다.');
      expect(copy.description).not.toContain('재고를 되돌');
    }
  });

  it('적용 뒤 결과 문장은 재고수량을 그대로 두었다고 말한다', () => {
    expect(ORDER_PARTIAL_CANCELLATION_STOCK_KEPT).toBe('창고에 없는 상품이라 재고수량은 그대로 두었습니다.');
  });
});

/* 혼합 출고지 일부 발송(원장 #15): 발송 전 배송 건 몫은 부분 취소, 발송된 몫은 반품으로 안내한다. */
describe('일부 발송 주문', () => {
  it('발송된 배송 건 품목과 모두 발송된 주문의 막힘을 운영 문구로 옮긴다', () => {
    expect(orderPartialCancellationItemBlockerLabel('shipment_dispatched')).toBe('이미 발송된 배송 건(반품으로 처리)');
    expect(orderPartialCancellationErrorMessage('partial_cancel_item_shipment_dispatched')).toBe('고를 수 없는 상품이 있습니다(이미 발송된 배송 건(반품으로 처리)). 새로고침해주세요.');
    expect(orderPartialCancellationBlockerMessage('shipment_already_dispatched')).toBe('모든 배송 건이 이미 발송돼 부분 취소할 몫이 없습니다. 발송된 상품은 반품으로 처리해주세요.');
    expect(orderPartialCancellationBlockerMessage('order_not_partial_cancelable')).toContain('배송중(일부 발송)');
  });
  it('배송중이고 품목이 남은 발송 전 배송 건이 있을 때만 전액 취소 대신 안내한다', () => {
    const ready = { status: 'ready', orderItemIds: ['i1'] }, shipped = { status: 'shipping', orderItemIds: ['i2'] };
    expect(orderHasUnsentShipmentAfterDispatch({ status: 'shipping', shipments: [shipped, ready] })).toBe(true);
    expect(orderHasUnsentShipmentAfterDispatch({ status: 'shipping', shipments: [shipped, { status: 'ready', orderItemIds: [] }] })).toBe(false);
    expect(orderHasUnsentShipmentAfterDispatch({ status: 'shipping', shipments: [shipped, { status: 'canceled', orderItemIds: [] }] })).toBe(false);
    expect(orderHasUnsentShipmentAfterDispatch({ status: 'confirmed', shipments: [ready] })).toBe(false);
    expect(STAFF_CANCELLATION_PARTIALLY_DISPATCHED_GUIDE).toContain('재고 부족 부분 취소(설정이 켜져 있을 때)');
  });
});

/* 무통장 부분 취소의 [송금 완료 기록]은 되돌릴 수 없는 돈 기록이다(QA-C F-07). 금액·받는 계좌를 되읽고, 무통장 환불 칸의 같은 버튼과 같은 말을 쓴다. */
describe('부분 취소 송금 완료 기록 확인창', () => {
  const account = { maskedAccount: '합성은행 ****1234', maskedHolder: '홍*동' };

  it('주문번호·보낸 금액·가린 받는 계좌를 되읽고, 기록만 남긴다는 것과 되돌릴 수 없음을 말한다', () => {
    const request = orderPartialCancellationTransferConfirm({ orderNumber: '2026112610000013', refundAmount: 28_000, refundAccount: account });
    expect(request).toMatchObject({ title: '송금을 마쳤다고 기록할까요?', confirmLabel: '송금 완료 기록', cancelLabel: '돌아가기', destructive: true });
    expect(request.message.split('\n')).toEqual([
      '주문 2026112610000013',
      '보낸 금액: 28,000원',
      '받는 계좌: 합성은행 ****1234 (예금주 홍*동)',
      '',
      '은행에서 송금을 마친 뒤에만 누릅니다. 이 버튼은 돈을 보내지 않고 기록만 남깁니다.',
      "기록하면 이 부분 취소 환불이 끝나고 고객에게 '부분 취소 환불을 송금했어요' 알림이 갑니다. 되돌릴 수 없습니다.",
    ]);
  });

  it('부분 반품 환불 줄은 반품 이름과 그 알림 제목으로 말한다', () => {
    const message = orderPartialCancellationTransferConfirm({ orderNumber: '2026112610000013', refundAmount: 9_500, refundAccount: account, partialReturn: true }).message;
    expect(message).toContain("기록하면 이 부분 반품 환불이 끝나고 고객에게 '반품 환불을 송금했어요' 알림이 갑니다. 되돌릴 수 없습니다.");
    expect(message).not.toContain('부분 취소 환불');
  });

  it('주문번호나 계좌를 받지 못하면 그 줄만 빠진다(내부 번호나 빈 괄호로 대신하지 않는다)', () => {
    const message = orderPartialCancellationTransferConfirm({ orderNumber: null, refundAmount: 28_000, refundAccount: null }).message;
    expect(message.split('\n')[0]).toBe('보낸 금액: 28,000원');
    expect(message).not.toContain('받는 계좌');
    expect(orderPartialCancellationTransferConfirm({ refundAmount: 1_000, refundAccount: { maskedAccount: '합성은행 ****1234', maskedHolder: '' } }).message)
      .toContain('받는 계좌: 합성은행 ****1234\n');
  });
});

/*
 * 부분 반품 줄의 '반품 요청' 글. DB가 접수할 때 `반품 클레임 #210 · 사유`로 저장해 두는 글을(고칠 수 없는 기록) 다른 화면과 같은 요청번호 꼴로 읽어 준다
 * (QA-C 2026-11-30). 취소·반품·교환 목록과 같은 요청번호 함수를 쓴다.
 */
describe('부분 반품 줄의 반품 요청 글', () => {
  it('저장된 `반품 클레임 #번호 · 사유`를 다른 화면과 같은 `반품 요청 C00210 · 사유`로 읽는다', () => {
    expect(orderPartialReturnRequestLabel('반품 클레임 #210 · 단순 변심')).toBe('반품 요청 C00210 · 단순 변심');
    expect(orderPartialReturnRequestLabel('반품 클레임 #210 · 단순 변심')).toBe(`반품 요청 ${orderClaimReferenceLabel(210)} · 단순 변심`);
    expect(orderPartialReturnRequestLabel('반품 클레임 #1 · 상품 하자·오배송')).toBe('반품 요청 C00001 · 상품 하자·오배송');
    expect(orderPartialReturnRequestLabel('반품 클레임 #123456 · 사이즈가 맞지 않음')).toBe('반품 요청 C123456 · 사이즈가 맞지 않음');
  });

  it('사유가 없는 글과 사유에 번호가 또 나오는 글도 앞의 번호만 바꾼다', () => {
    expect(orderPartialReturnRequestLabel('반품 클레임 #210')).toBe('반품 요청 C00210');
    expect(orderPartialReturnRequestLabel('반품 클레임 #210 · 이전 클레임 #7과 같은 사유\n두 번째 줄')).toBe('반품 요청 C00210 · 이전 클레임 #7과 같은 사유\n두 번째 줄');
  });

  it('그 꼴이 아니면 null이라 화면이 저장된 글을 그대로 보인다', () => {
    expect(orderPartialReturnRequestLabel('11/12 통화 — 있는 것만 받기')).toBeNull();
    expect(orderPartialReturnRequestLabel('')).toBeNull();
    /* 번호가 아니거나(문자·0·앞자리 0·자릿수 초과), 번호 뒤가 ' · '나 끝이 아니면 읽지 않는다. */
    for (const stored of ['반품 클레임 #abc · 사유', '반품 클레임 # · 사유', '반품 클레임 #0 · 사유', '반품 클레임 #0210 · 사유', '반품 클레임 #1234567890123456 · 사유',
      '반품 클레임 #210x · 사유', '반품 클레임 #210, 사유', '교환 클레임 #210 · 사유', ' 반품 클레임 #210 · 사유', '메모: 반품 클레임 #210 · 사유']) {
      expect(orderPartialReturnRequestLabel(stored), stored).toBeNull();
    }
  });

  it('바꾼 글에 클레임 번호 꼴(#)이 남지 않는다', () => {
    const label = orderPartialReturnRequestLabel('반품 클레임 #210 · 단순 변심')!;
    expect(label).not.toContain('클레임');
    expect(label).not.toContain('#');
  });
});
