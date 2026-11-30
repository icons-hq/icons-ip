import { shipmentFixture } from '@/lib/orders/shipments.fixture';
import { shipmentDeliveryFixture } from '@/lib/shipment-delivery.fixture';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type {
  AdminOrderCancellationRequestRecord,
  AdminOrderConsoleData,
  AdminOrderRecord,
} from '@/lib/admin/orders';
import { adminClaimStageLabel } from '@/lib/admin/claims';
import { withAdminSupportCode } from '@/lib/admin/payment-cancel-error';
import { shipmentMutationError } from '@/lib/admin/shipment-dispatch';
import { OrdersSection } from './Orders';

const orderActions = vi.hoisted(() => ({
  bulkConfirmAdminOrdersAction: vi.fn(),
  approveAdminOrderCancellationAction: vi.fn(),
  recoverAdminGoodsPaymentAction: vi.fn(),
  reconcileAdminOrderCancellationAction: vi.fn(),
  rejectAdminOrderCancellationAction: vi.fn(),
  startAdminOrderCancellationAction: vi.fn(),
  updateAdminOrderStatusAction: vi.fn(),
  updateAdminOrderTrackingAction: vi.fn(),
}));

vi.mock('@/app/admin/order-actions', () => orderActions);
/* 취소 승인·전액 취소 확인창은 누르는 시점에 금액을 읽는다. 서버 렌더에는 읽기가 없어 이름만 둔다. */
vi.mock('@/app/admin/claim-actions', () => ({ readOrderClaimApprovalAmountAction: vi.fn() }));
vi.mock('@/app/admin/order-cancel-amount-actions', () => ({ readOrderFullCancelAmountAction: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/app/admin/virtual-account-refund-actions', () => ({ resolveVirtualAccountRefundAction: vi.fn() }));
vi.mock('@/app/admin/shipment-tracking-actions', () => ({ addShipmentExtraTrackingAction: vi.fn(), removeShipmentExtraTrackingAction: vi.fn(), swapShipmentTrackingAction: vi.fn(), registerDuplicateShipmentTrackingAction: vi.fn() }));
vi.mock('@/app/admin/shipment-tracking-lookup-actions', () => ({ searchTrackingSwapCandidatesAction: vi.fn() }));

const ORDER_ID = '11111111-1111-4111-8111-111111111111';
const SHIPMENT_ID = '00000000-0000-4000-8000-000000044701';

/* 택배사 드롭다운은 DB 레지스트리에서 온다(#251). 상수 목록이 없으므로 콘솔이
   목록 응답에 실려 온 값을 그대로 쓰는지 함께 고정한다. */
const CARRIERS = [
  {
    code: 'hanjin',
    label: '한진택배',
    active: true,
    trackingUrlTemplate: 'https://example.test/track?no={trackingNumber}',
  },
  {
    code: 'retired_courier',
    label: '계약종료 택배',
    active: false,
    trackingUrlTemplate: 'https://example.test/old?no={trackingNumber}',
  },
];

function cancellationRequest(
  overrides: Partial<AdminOrderCancellationRequestRecord> = {},
): AdminOrderCancellationRequestRecord {
  return {
    id: '33333333-3333-4333-8333-333333333333',
    status: 'requested',
    claimType: 'cancel',
    stage: 'requested',
    reasonType: 'change_of_mind',
    staffReasonCode: null,
    requestedAt: '2026-07-14T07:00:00.000Z',
    decidedAt: null,
    decisionNote: null,
    lastErrorCode: null,
    ...overrides,
  };
}

function orderData(overrides: Partial<AdminOrderRecord> = {}): AdminOrderConsoleData {
  return {
    carriers: CARRIERS,
    filters: {
      field: 'all',
      from: null,
      orderId: ORDER_ID,
      page: 1,
      query: '',
      status: 'all',
      to: null,
    },
    items: [{
      id: ORDER_ID,
      userId: '22222222-2222-4222-8222-222222222222',
      buyerName: 'maple_fan',
      buyerEmail: 'fan@example.test',
      status: 'paid',
      total: 32000,
      address: {
        recipientName: '김팬',
        phone: '01012345678',
        postalCode: '04799',
        address1: '서울 성동구 성수이로 1',
        address2: '101호',
        deliveryNote: '문 앞에 놓아주세요',
      },
      createdAt: '2026-07-14T06:00:00.000Z',
      updatedAt: '2026-07-14T06:01:00.000Z',
      items: [{
        id: 'item-1',
        variantId: '00000000-0000-4000-8000-000000000001',
        name: '화산강림 아크릴 스탠드',
        qty: 1,
        unitPrice: 32000,
      }],
      payments: [{
        id: 'payment-1',
        provider: 'toss',
        amount: 32000,
        status: 'paid',
        createdAt: '2026-07-14T06:01:00.000Z',
        paymentKey: 'must-not-render',
        raw: { cardNumber: 'must-not-render' },
      } as never],
      refunds: [],
      cancellationRequest: null,
      manualRecoveryAttempt: null,
      shipments: ['shipping','delivered','done'].includes(overrides.status ?? 'paid')
        ? [shipmentFixture({orderId:ORDER_ID,status:overrides.status==='shipping'?'shipping':'delivered'})] : [],
      ...overrides,
    }],
    pageSize: 20,
    total: 1,
  };
}

/*
 * 상태 버튼 라벨(`발주확인`·`배송완료`)은 상태 필터 드롭다운 문구와 글자가 같아
 * 화면 어디에나 존재한다(#250). 어떤 전이 폼이 실제로 떴는지는 hidden input의
 * 값으로만 정확히 가려낼 수 있다.
 */
const STATUS_ACTION_MARKERS: Record<string, string> = {
  발주확인: 'name="status" value="confirmed"',
  발송처리: 'name="status" value="shipping"',
  배송완료: 'name="status" value="delivered"',
};

function actionMarker(label: string) {
  return STATUS_ACTION_MARKERS[label] ?? label;
}

/** 서버 렌더에 찍힌 data-confirm(확인창 본문)을 풀어 읽는다. 줄바꿈은 `&#10;`로 나온다. */
function dataConfirms(html: string) {
  return [...html.matchAll(/data-confirm="([^"]*)"/g)].map((match) => match[1].replaceAll('&#10;', '\n').replaceAll('&amp;', '&').replaceAll('&#x27;', "'"));
}

describe('OrdersSection', () => {
  // ADR-0018: 발송 전 주문만 운영자 전액 취소를 시작할 수 있다. 출고지시가 나간
  // 배송 건이 있으면 확인란 대신 창고 회신 기록 상태와 기록 링크를 보인다(ADR-0046).
  describe('운영자 전액 취소', () => {
    const readyShipment = (exportedAt: string | null) => shipmentFixture({
      orderId: ORDER_ID, status: 'ready', carrier: null, carrierLabel: null, trackingNumber: null,
      trackingUrl: null, shippedAt: null, exportedAt,
    });

    it('발송 전 paid 주문에 사유 선택과 함께 그리고 창고 확인은 묻지 않는다', () => {
      const html = renderToStaticMarkup(<OrdersSection data={orderData({ shipments: [readyShipment(null)] })} />);
      expect(html).toContain('aria-label="운영자 전액 취소"');
      expect(html).toContain('<option value="test_payment_cleanup">테스트 결제 정리</option>');
      expect(html).toContain('<option value="out_of_stock">품절·출고 불가</option>');
      expect(html).not.toContain('name="warehouseStopConfirmed"');
      expect(html).toContain('전액 취소 실행');
      /* kit Button은 type이 없으면 button이 된다 — 처리 양식의 버튼은 모두 제출 버튼이어야 한다. */
      expect(html).toMatch(/<button[^>]*type="submit"[^>]*>전액 취소 실행</);
      expect(html).toMatch(/<button[^>]*type="submit"[^>]*>발주확인</);
      expect(html).toMatch(/<button[^>]*type="submit"[^>]*>선택 주문 발주확인</);
      /* 확인창이 어느 주문인지(번호·구매자)와 금액을 말한다. */
      const who = `주문 ${ORDER_ID.replaceAll('-', '').slice(-8).toUpperCase()} · maple_fan · ₩32,000`;
      expect(dataConfirms(html)).toContain(`${who}\n발주확인 뒤에는 고객이 직접 취소할 수 없습니다.`);
      /* 전액 취소의 금액은 화면에 내려와 있던 결제 금액이 아니라 누르는 시점에 읽는다 — 서버 렌더에는 금액이 적힌 확인창이 없고, 양식이 그 사실을 말한다. */
      expect(dataConfirms(html).join('\n')).not.toContain('전액 취소합니다');
      expect(html).toContain('발송 전 주문의 남은 결제 금액을 바로 취소합니다. 취소 금액은 누르면 확인창에 보입니다.');
    });

    /* 앞서 재고 부족 부분 취소가 있었던 주문(40,000 결제 · 9,500 부분 취소)은 30,500만 취소한다 — 확인창이 그 금액과 결제 금액을 함께 말한다. */
    it('전액 취소 확인창은 누르는 시점에 읽은 취소 금액으로 만든다', async () => {
      const { orderFullCancelConfirmation } = await import('./Orders');
      const order = orderData({ total: 40000, payments: [{ id: 'p1', provider: 'toss', amount: 40000, status: 'paid', createdAt: '2026-07-14T06:01:00.000Z' }] }).items[0];
      const read = vi.fn(async () => ({ ok: true as const, amount: 30500, paidAmount: 40000 }));
      const who = `주문 ${ORDER_ID.replaceAll('-', '').slice(-8).toUpperCase()} · maple_fan`;

      expect(await orderFullCancelConfirmation(order, read)).toMatchObject({
        title: '이 주문을 전액 취소할까요?', confirmLabel: '전액 취소', cancelLabel: '돌아가기', destructive: true,
        message: `${who} · ₩30,500\n토스 결제에서 이미 취소한 금액을 뺀 남은 결제 금액 ₩30,500을 취소합니다(결제 금액 ₩40,000). 되돌릴 수 없고, 재고·쿠폰·적립금이 돌아가며 구매자에게 취소 알림이 갑니다.`,
      });
      expect(read).toHaveBeenCalledExactlyOnceWith(ORDER_ID);
    });

    it.each([
      ['읽기 실패', async () => ({ ok: false as const })],
      ['읽는 중 오류', async () => { throw new Error('network'); }],
    ])('전액 취소 금액을 읽지 못하면(%s) 금액을 지어내지 않고 읽지 못했다고 말한 뒤 묻는다', async (_label, read) => {
      const { orderFullCancelConfirmation } = await import('./Orders');
      const request = await orderFullCancelConfirmation(orderData().items[0], read as never);

      expect(request).toMatchObject({ confirmLabel: '금액 확인 없이 전액 취소', cancelLabel: '돌아가기', destructive: true });
      expect((request as { message: string }).message).toBe([
        `주문 ${ORDER_ID.replaceAll('-', '').slice(-8).toUpperCase()} · maple_fan`,
        '지금 취소 금액을 읽지 못했습니다. 그대로 진행하면 토스 결제에 남아 있는 금액을 모두 취소합니다. 되돌릴 수 없고, 재고·쿠폰·적립금이 돌아가며 구매자에게 취소 알림이 갑니다.',
        '금액을 확인하려면 돌아가서 새로고침한 뒤 다시 눌러주세요.',
      ].join('\n'));
      expect((request as { message: string }).message).not.toContain('₩');
    });

    it('메모 칸 이름은 선택 여부를 말하고, 기타를 고르면 필수 표시가 바뀐다', () => {
      const html = renderToStaticMarkup(<OrdersSection data={orderData({ shipments: [readyShipment(null)] })} />);
      expect(html).toContain('메모 (선택 · 구매자에게 보이지 않습니다)');
      expect(html).not.toContain('기타는 필수');
      expect(html).not.toContain('라이브 전환 전');
    });

    it('출고지시가 나간 발주확인 주문은 확인란 대신 창고 회신 기록으로 잇는다', () => {
      const html = renderToStaticMarkup(<OrdersSection data={orderData({
        status: 'confirmed', shipments: [readyShipment('2026-10-12T01:00:00Z')],
      })} />);
      /* 운영자 진술(확인란)은 근거가 아니다 — 창고 회신 기록이 근거이고 DB가 실행 때 판정한다. */
      expect(html).not.toContain('name="warehouseStopConfirmed"');
      expect(html).toContain('data-warehouse-stop-requirement="loading"');
      expect(html).toContain('창고의 출고 중단 회신 기록이 있어야 취소됩니다.');
      expect(html).toContain(`/admin/sales/orders/${ORDER_ID}`);
      expect(html).toContain('#warehouse-stop');
      /* 회신 상태를 읽는 동안에는 [전액 취소 실행]을 잠근다 — 회신이 필요한데 버튼을 열어 두고 확인창을 지난 뒤에 거절하지 않는다. */
      expect(html).toMatch(/<button[^>]*disabled=""[^>]*>전액 취소 실행</);
      expect(html).toContain('<span class="text-xs text-muted-foreground" data-order-staff-cancel-lock="">창고 회신 기록을 확인하는 중입니다.</span>');
      /* 출고지시가 나가지 않은 주문은 잠그지 않는다. */
      const open = renderToStaticMarkup(<OrdersSection data={orderData({ shipments: [readyShipment(null)] })} />);
      expect(open).not.toContain('data-order-staff-cancel-lock');
      expect(open).not.toMatch(/<button[^>]*disabled=""[^>]*>전액 취소 실행</);
    });

    /* '창고 회신 기록 필요'·'이미 출고 회신'·'다른 취소에 쓴 회신'이 보이는 동안은 누를 수 없다. 회신이 있거나 상태를 읽지 못했으면 연다(판정은 DB). */
    it('창고 회신 상태에 따라 전액 취소를 미리 잠그고 이유를 말한다', async () => {
      const { staffCancelWarehouseLock } = await import('./Orders');
      expect(staffCancelWarehouseLock('ready')).toBeNull();
      expect(staffCancelWarehouseLock('unknown')).toBeNull();
      expect(staffCancelWarehouseLock('loading')).toBe('창고 회신 기록을 확인하는 중입니다.');
      expect(staffCancelWarehouseLock('required')).toBe('창고의 출고 중단 회신을 기록해야 누를 수 있습니다.');
      expect(staffCancelWarehouseLock('used')).toBe('창고의 출고 중단 회신을 기록해야 누를 수 있습니다.');
      expect(staffCancelWarehouseLock('already_shipped')).toBe('창고가 이미 출고했다고 회신한 주문이라 전액 취소할 수 없습니다. 발송 처리 뒤 고객 반품으로 접수해주세요.');
    });

    it('발송된 배송 건이 있거나 진행 중인 요청이 있으면 그리지 않는다', () => {
      const shipped = renderToStaticMarkup(<OrdersSection data={orderData({
        status: 'confirmed', shipments: [shipmentFixture({ orderId: ORDER_ID, status: 'shipping' })],
      })} />);
      expect(shipped).not.toContain('aria-label="운영자 전액 취소"');
      const pending = renderToStaticMarkup(<OrdersSection data={orderData({
        shipments: [readyShipment(null)], cancellationRequest: cancellationRequest(),
      })} />);
      expect(pending).not.toContain('aria-label="운영자 전액 취소"');
      const unpaid = renderToStaticMarkup(<OrdersSection data={orderData({ status: 'pending', shipments: [] })} />);
      expect(unpaid).not.toContain('aria-label="운영자 전액 취소"');
    });

    /* 원장 #15: 일부만 발송된 주문은 전액 취소 대신 발송 전 몫(재고 부족 부분 취소)·발송된 몫(반품)의 경로를 알린다. */
    it('일부만 발송된 주문은 전액 취소 대신 부분 취소·반품 경로를 알린다', () => {
      const mixed = renderToStaticMarkup(<OrdersSection data={orderData({
        status: 'shipping', shipments: [shipmentFixture({ orderId: ORDER_ID, status: 'shipping' }), { ...readyShipment(null), id: 'shipment-ready', orderItemIds: ['item-ready'] }],
      })} />);
      expect(mixed).not.toContain('aria-label="운영자 전액 취소"');
      expect(mixed).toContain('아직 발송 전인 배송 건 몫은 주문 상세의 재고 부족 부분 취소(설정이 켜져 있을 때)로 취소·환불하고, 발송된 몫은 반품으로 처리해주세요.');
      const allShipped = renderToStaticMarkup(<OrdersSection data={orderData({
        status: 'shipping', shipments: [shipmentFixture({ orderId: ORDER_ID, status: 'shipping' })],
      })} />);
      expect(allShipped).not.toContain('재고 부족 부분 취소(설정이 켜져 있을 때)');
    });

    // DB staff_cancellation_toss_only와 같은 조건 — 누르면 항상 거절되는 버튼을 그리지 않는다.
    it('토스 결제완료가 아닌 결제가 걸린 주문에는 그리지 않는다', () => {
      const payment = (provider: string, status = 'paid') => ({
        id: `payment-${provider}-${status}`, provider, amount: 32000, status, createdAt: '2026-07-14T06:01:00.000Z',
      });
      for (const payments of [
        [payment('korpay')],
        [payment('bank_transfer')],
        [payment('toss'), payment('korpay')],
        [payment('toss', 'refunded')],
        [payment('toss', 'failed')],
        [],
      ]) {
        const html = renderToStaticMarkup(<OrdersSection data={orderData({ shipments: [readyShipment(null)], payments })} />);
        expect(html, JSON.stringify(payments)).not.toContain('aria-label="운영자 전액 취소"');
      }
      const failedThenPaid = renderToStaticMarkup(<OrdersSection data={orderData({
        shipments: [readyShipment(null)], payments: [payment('toss', 'failed'), payment('toss')],
      })} />);
      expect(failedThenPaid).toContain('aria-label="운영자 전액 취소"');
    });
  });

  it('주문 대조 금액은 0원·경계값·큰 금액을 모두 원 단위로 보여주고 paid를 신규주문으로 표시한다', () => {
    const data = orderData({
      total: 42000,
      items: [{
        id: 'item-1',
        variantId: '00000000-0000-4000-8000-000000000001',
        name: '경계 상품',
        qty: 1,
        unitPrice: 9999,
      }],
      payments: [{
        id: 'payment-1',
        provider: 'toss',
        amount: 10000,
        status: 'paid',
        createdAt: '2026-07-14T06:01:00.000Z',
      }],
      refunds: [{
        id: 'refund-1',
        amount: 0,
        status: 'completed',
        createdAt: '2026-07-14T06:02:00.000Z',
      }],
    });
    const html = renderToStaticMarkup(<OrdersSection data={data} />);

    expect(html).toContain('₩42,000');
    expect(html).toContain('₩9,999');
    expect(html).toContain('₩10,000');
    expect(html).toContain('₩0');
    expect(html).not.toContain('₩4만');
    expect(html).toMatch(/data-order-status="paid"[^>]*>신규주문/);
  });

  it('opens no replacement panel when a linked order is outside the current page', () => {
    const data = orderData();
    data.filters.orderId = '99999999-9999-4999-8999-999999999999';
    const html = renderToStaticMarkup(<OrdersSection data={data} />);
    expect(html).toContain('선택한 주문은 현재 목록에 없습니다');
    expect(html).toContain('/admin/sales/orders/99999999-9999-4999-8999-999999999999');
    expect(html).not.toContain('서울 성동구 성수이로 1');
    expect(html).not.toContain(STATUS_ACTION_MARKERS['발주확인']);
  });
  /* 택배사 드롭다운을 상수로 채우면 레지스트리와 갈라져 저장은 되는데 조회는
     안 되는 운송장이 생긴다. 비활성 택배사는 고를 수 없어야 한다(#251). */
  it('택배사 드롭다운을 레지스트리의 활성 택배사로만 채운다', () => {
    const html = renderToStaticMarkup(
      <OrdersSection data={orderData({ status: 'shipping' })} />,
    );

    expect(html).toContain('value="hanjin"');
    expect(html).toContain('한진택배</option>');
    expect(html).not.toContain('계약종료 택배');
  });

  it('처리할 신규주문 칸을 주의색으로 켜고 체크칸이 있는 줄의 이유를 알린다', () => {
    const html = renderToStaticMarkup(<OrdersSection data={{ ...orderData(), counts: { pending: 1, paid: 2, confirmed: 3, shipping: 0, delivered: 0, done: 0, canceled: 0 } }} />);
    expect(html).toMatch(/aria-label="신규주문 2건"[^>]*data-tone="warning"/);
    expect(html).toMatch(/aria-label="발주확인 3건"[^>]*data-tone="default"/);
    /* 사람 눈 판정: 처리 중인 요청이 있는 신규주문 줄에는 체크칸이 없어 '신규주문에만 있다'는 안내와 어긋났다. */
    expect(html).toContain('체크칸은 진행 중인 취소·반품·교환 요청과 출고 보류가 없는 신규주문에만 있습니다.');
  });

  /* 출고 보류(테스트 결제·결제사 취소): 행 배지·처리 패널 안내가 보이고, 발주확인 버튼과 일괄 선택 체크칸이 없다. 목록 위 묶음은 팝업으로 잇는다. */
  it('출고 보류 주문은 배지·안내를 보이고 발주확인 대상에서 빠진다', () => {
    const hold = { reason: 'test_payment' as const, placedAt: '2026-11-18T01:00:00.000Z', providerStatus: null, providerCanceledAmount: null, unexplainedAmount: null, paymentAmount: 32000, outboundBlocked: true };
    const base = orderData({ fulfillmentHolds: [hold] });
    const html = renderToStaticMarkup(<OrdersSection data={{ ...base, fulfillmentHoldList: { total: 1, items: [{ orderId: base.items[0].id, orderNumber: null, status: 'paid', holds: [hold] }] } }} />);
    expect(html).toContain('출고 보류 · 테스트 결제');
    expect(html).toContain('출고 보류 중인 주문입니다');
    expect(html).toContain('출고 보류 주문 1건');
    expect(html).toContain('사유 적고 보류 해제');
    expect(html).not.toContain('선택 주문 1건');
    const free = renderToStaticMarkup(<OrdersSection data={orderData()} />);
    expect(free).not.toContain('출고 보류 중인 주문입니다');
    expect(free).toContain(actionMarker('발주확인'));
    expect(html).not.toContain(actionMarker('발주확인'));
  });

  /* 사람 눈 판정: 품목 수에 따라 줄 높이가 4~5줄로 들쭉날쭉했고, 단계 카드가 전부 같은 동그라미라 진행·완료·취소가 구분되지 않았다. */
  it('상품 칸은 대표 상품 한 줄과 외 N건으로 줄 높이를 맞추고, 단계 카드는 모양으로 나눈다', () => {
    const items = ['첫째 상품', '둘째 상품', '셋째 상품'].map((name, index) => ({ ...orderData().items[0].items[0], id: `item-${index}`, name }));
    const html = renderToStaticMarkup(<OrdersSection data={{ ...orderData({ items }), counts: { pending: 1, paid: 2, confirmed: 3, shipping: 4, delivered: 5, done: 6, canceled: 7 } }} />);
    expect(html).toContain('>외 2건<');
    expect(html).toMatch(/title="첫째 상품&#10;둘째 상품&#10;셋째 상품"|title="첫째 상품\n둘째 상품\n셋째 상품"/);
    for (const name of ['둘째 상품', '셋째 상품']) expect(html).toMatch(new RegExp(`<ul class="sr-only">[\\s\\S]*${name}`));
    const icon = (label: string) => html.slice(html.indexOf(`aria-label="${label}`)).match(/lucide-[a-z-]+/)?.[0];
    expect(new Set(['배송중 4건', '배송완료 5건', '취소 7건', '거래확정 6건'].map(icon)).size).toBe(4);
  });

  it('renders staff-safe order detail and the paid-to-confirmed action without provider secrets', () => {
    const html = renderToStaticMarkup(<OrdersSection data={orderData()} />);

    expect(html).toContain('주문 검색');
    expect(html).toContain('maple_fan');
    expect(html).toContain('fan@example.test');
    expect(html).toContain('화산강림 아크릴 스탠드');
    expect(html).toContain('서울 성동구 성수이로 1');
    expect(html).toContain(STATUS_ACTION_MARKERS['발주확인']);
    expect(html).toContain(`/admin/sales/orders/${ORDER_ID}?back=`);
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('상세 열기 (새 탭)');
    expect(html).not.toContain('must-not-render');
  });

  it('offers the recipient and shipment tracking search targets in the filter', () => {
    const data = orderData();
    // The filter is carried by the server-rendered URL; this verifies the selected
    // option survives a refresh alongside the existing order filters.
    data.filters = { ...data.filters, field: 'tracking' };
    const html = renderToStaticMarkup(<OrdersSection data={data} />);

    expect(html).toContain('aria-label="검색 유형"');
    expect(html).toContain('name="field"');
    expect(html).toContain('<option value="recipient">수령인</option>');
    expect(html).toContain('<option value="tracking" selected="">운송장번호</option>');
    expect(html).toContain('placeholder="검색어를 입력하세요"');
  });

  it('shows the related safe Korpay reference and exact provider-ledger attestation action', () => {
    const request = cancellationRequest({ status: 'needs_review' });
    const attemptId = '44444444-4444-4444-8444-444444444444';
    const html = renderToStaticMarkup(<OrdersSection data={orderData({
      cancellationRequest: request,
      manualRecoveryAttempt: {
        attemptId,
        requestId: request.id,
        providerOrderId: 'O0123456789ABCDEF',
        state: 'confirming',
        amount: 32000,
        currency: 'KRW',
        manualRecoveryAvailable: true,
      },
    })} />);

    expect(html).toContain('코페이 원장 확인 정보');
    expect(html).toContain('O0123456789ABCDEF');
    expect(html).toContain('32,000');
    expect(html).toContain('KRW');
    expect(html).toContain(`name="attemptId" value="${attemptId}"`);
    expect(html).toContain(`name="requestId" value="${request.id}"`);
    expect(html).not.toContain('name="operation"');
    /* 내부 번호(결제 시도 ID)는 화면에 보이지 않는다. 숨은 입력으로만 서버에 간다. */
    expect(html).not.toContain('결제 시도 ID');
    expect(html).not.toMatch(new RegExp(`>[^<]*${attemptId}[^<]*<`));
    /* 확인란은 없다. 확인창이 "원장에서 직접 확인했는가"를 묻고, 통과한 제출만 숨은 확인 값과 함께 나간다. */
    expect(html).toMatch(/<input[^>]*name="operatorAttestation"[^>]*type="hidden"[^>]*value="provider_cancel_confirmed"|<input[^>]*type="hidden"[^>]*name="operatorAttestation"[^>]*value="provider_cancel_confirmed"/);
    expect(html).not.toMatch(/type="checkbox"[^>]*name="operatorAttestation"|name="operatorAttestation"[^>]*type="checkbox"/);
    expect(dataConfirms(html)).toContain(
      '코페이 주문 O0123456789ABCDEF · ₩32,000 KRW\n이 결제가 코페이 원장에서 전액 취소된 것을 직접 확인한 경우에만 반영합니다. 반영하면 확인된 결제에는 환불 원장을 남기고, 주문 취소와 재고 복원을 바로 끝냅니다.',
    );
    expect(html).toContain('코페이 전액 취소 반영');
    expect(html).toContain('data-order-action="korpay-recovery-submit"');
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*data-order-action="korpay-recovery-submit"|<button[^>]*data-order-action="korpay-recovery-submit"[^>]*type="submit"/);
    expect(html).not.toContain('상태 다시 확인');
  });

  it('shows a related active Korpay attempt without exposing the manual action before takeover is safe', () => {
    const request = cancellationRequest({ status: 'processing' });
    const html = renderToStaticMarkup(<OrdersSection data={orderData({
      cancellationRequest: request,
      manualRecoveryAttempt: {
        attemptId: '44444444-4444-4444-8444-444444444444',
        requestId: request.id,
        providerOrderId: 'O0123456789ABCDEF',
        state: 'confirming',
        amount: 32000,
        currency: 'KRW',
        manualRecoveryAvailable: false,
      },
    })} />);

    expect(html).toContain('코페이 원장 확인 정보');
    expect(html).toContain('현재 결제 처리 또는 다른 운영 확인이 진행 중입니다.');
    expect(html).not.toContain('코페이 전액 취소 반영');
    expect(html).not.toContain('처리 상태 확인');
  });

  it.each(['declined', 'canceled'] as const)(
    'keeps legacy cancellation reconciliation for a terminal Korpay %s attempt with no provider capture',
    (state) => {
      const request = cancellationRequest({ status: 'processing' });
      const html = renderToStaticMarkup(<OrdersSection data={orderData({
        cancellationRequest: request,
        manualRecoveryAttempt: {
          attemptId: '44444444-4444-4444-8444-444444444444',
          requestId: request.id,
          providerOrderId: 'O0123456789ABCDEF',
          state,
          amount: 32000,
          currency: 'KRW',
          manualRecoveryAvailable: false,
        },
      })} />);

      expect(html).toContain('처리 상태 확인');
      expect(html).not.toContain('코페이 전액 취소 반영');
      expect(html).not.toContain('현재 결제 처리 또는 다른 운영 확인이 진행 중입니다.');
    },
  );

  it('routes a prepared Korpay attempt through the expiry-aware no-capture action', () => {
    const request = cancellationRequest({ status: 'processing' });
    const html = renderToStaticMarkup(<OrdersSection data={orderData({
      cancellationRequest: request,
      manualRecoveryAttempt: {
        attemptId: '44444444-4444-4444-8444-444444444444',
        requestId: request.id,
        providerOrderId: 'O0123456789ABCDEF',
        state: 'prepared',
        amount: 32000,
        currency: 'KRW',
        manualRecoveryAvailable: false,
      },
    })} />);

    expect(html).toContain('코페이 만료·취소 처리');
    expect(dataConfirms(html)).toContain(
      '코페이 주문 O0123456789ABCDEF · ₩32,000 KRW 결제가 유효 시간을 넘겨 만료됐는지 확인할까요? 이미 만료됐다면 주문 취소와 재고 복원이 바로 끝납니다.',
    );
    expect(html).toContain(`name="requestId" value="${request.id}"`);
    expect(html).not.toContain('코페이 전액 취소 반영');
    expect(html).not.toContain('처리 상태 확인');
  });

  it.each([
    {
      name: 'requested cancellation',
      overrides: {
        cancellationRequest: cancellationRequest(),
      },
      visible: ['취소 승인', '취소 거부'],
      hidden: ['발주확인', '발송처리', '배송완료', '상태 다시 확인'],
    },
    {
      name: 'needs-review cancellation',
      overrides: {
        cancellationRequest: cancellationRequest({
          stage: 'needs_review',
          status: 'needs_review',
        }),
      },
      visible: ['상태 다시 확인'],
      hidden: ['발주확인', '발송처리', '배송완료', '취소 승인', '취소 거부'],
    },
    {
      name: 'processing cancellation',
      overrides: {
        cancellationRequest: cancellationRequest({
          stage: 'processing',
          status: 'processing',
        }),
      },
      visible: ['처리 상태 확인'],
      hidden: ['발주확인', '발송처리', '배송완료', '취소 승인', '취소 거부'],
    },
    {
      name: 'rejected cancellation on a paid order',
      overrides: {
        cancellationRequest: cancellationRequest({
          stage: 'rejected',
          status: 'rejected',
          decidedAt: '2026-07-14T08:00:00.000Z',
          decisionNote: '배송 준비가 이미 완료되었습니다.',
        }),
      },
      visible: ['발주확인', '거부'],
      hidden: ['발송처리', '배송완료', '취소 승인', '취소 거부', '상태 다시 확인', '취소·반품·교환 관리에서 처리'],
    },
    {
      name: 'withdrawn cancellation on a paid order',
      overrides: {
        cancellationRequest: cancellationRequest({ stage: 'withdrawn', status: 'rejected' }),
      },
      visible: ['발주확인', '취소철회', 'aria-label="운영자 전액 취소"'],
      hidden: ['취소 승인', '취소 거부', '상태 다시 확인', '취소·반품·교환 관리에서 처리'],
    },
    {
      name: 'withdrawn cancellation on a confirmed order',
      overrides: {
        status: 'confirmed' as const,
        cancellationRequest: cancellationRequest({ stage: 'withdrawn', status: 'rejected' }),
      },
      visible: ['배송 건별 운송장 등록', '취소철회', 'aria-label="운영자 전액 취소"'],
      hidden: ['취소 승인', '취소 거부', '상태 다시 확인', '취소·반품·교환 관리에서 처리'],
    },
    {
      name: 'withdrawn return on a shipping order',
      overrides: {
        status: 'shipping' as const,
        cancellationRequest: cancellationRequest({ claimType: 'return', stage: 'withdrawn', status: 'rejected' }),
      },
      visible: ['배송 건별 배송완료 처리', '반품철회'],
      hidden: ['취소 승인', '취소 거부', '상태 다시 확인', '취소·반품·교환 관리에서 처리', 'aria-label="운영자 전액 취소"'],
    },
    {
      name: 'completed cancellation awaiting an order refresh',
      overrides: {
        cancellationRequest: cancellationRequest({
          stage: 'completed',
          status: 'completed',
          decidedAt: '2026-07-14T08:00:00.000Z',
        }),
      },
      visible: ['취소완료'],
      hidden: [
        '발주확인', '발송처리', '배송완료', '취소 승인', '취소 거부', '상태 다시 확인',
        '취소·반품·교환 관리에서 처리',
      ],
    },
    /* 새 stage는 전부 status='requested'로 투영된다. 주문 콘솔이 그 투영으로
       판단하면 수거 중인 반품에 [취소 승인]이 뜨고, 누르면 입고 확인을
       건너뛴 채 전액 환불과 재고 복원이 끝난다(#252 F1). */
    {
      name: 'return claim being collected',
      overrides: {
        status: 'delivered' as const,
        cancellationRequest: cancellationRequest({ claimType: 'return', stage: 'collecting' }),
      },
      visible: ['취소·반품·교환 관리에서 처리', '수거중'],
      hidden: ['취소 승인', '취소 거부'],
    },
    {
      name: 'exchange claim already received',
      overrides: {
        status: 'delivered' as const,
        cancellationRequest: cancellationRequest({ claimType: 'exchange', stage: 'collected' }),
      },
      visible: ['취소·반품·교환 관리에서 처리', '교환 요청', adminClaimStageLabel('exchange', 'collected')],
      hidden: ['취소 승인', '취소 거부'],
    },
    {
      name: 'claim on hold',
      overrides: {
        status: 'delivered' as const,
        cancellationRequest: cancellationRequest({ claimType: 'return', stage: 'on_hold' }),
      },
      visible: ['취소·반품·교환 관리에서 처리', '보류'],
      hidden: ['취소 승인', '취소 거부'],
    },
    {
      name: 'cancel claim under review',
      overrides: {
        cancellationRequest: cancellationRequest({ stage: 'in_review' }),
      },
      visible: ['취소·반품·교환 관리에서 처리', '검토중'],
      hidden: ['취소 승인', '취소 거부'],
    },
    {
      name: 'confirmed order',
      overrides: { status: 'confirmed' as const },
      visible: ['배송 건별 운송장 등록'],
      hidden: ['발주확인', '배송완료', '취소 승인', '취소 거부', '상태 다시 확인'],
    },
    {
      name: 'shipping order',
      overrides: { status: 'shipping' as const },
      visible: ['배송 건별 배송완료 처리'],
      hidden: ['발주확인', '발송처리', '취소 승인', '취소 거부', '상태 다시 확인'],
    },
    /* delivered→done은 자동 거래확정 잡이 소유한다. 운영자 버튼이 생기면
       청약철회 창을 사람 손으로 조기 종료시킬 수 있다. */
    {
      name: 'delivered order awaiting automatic settlement',
      overrides: { status: 'delivered' as const },
      visible: ['운송장 수정'],
      hidden: ['발주확인', '발송처리', '배송완료', '취소 승인', '취소 거부'],
    },
  ])('exposes only the allowed action for $name', ({ overrides, visible, hidden }) => {
    const html = renderToStaticMarkup(<OrdersSection data={orderData(overrides)} />);

    for (const label of visible) expect(html).toContain(actionMarker(label));
    for (const label of hidden) expect(html).not.toContain(actionMarker(label));
  });

  it('preserves filters when selecting an order and moving through 20-row pages', () => {
    const data = orderData();
    const secondOrder = {
      ...data.items[0],
      id: '44444444-4444-4444-8444-444444444444',
      buyerName: 'second_fan',
    };
    data.items = [data.items[0], secondOrder];
    data.filters = {
      field: 'all',
      from: '2026-07-01',
      orderId: ORDER_ID,
      page: 2,
      query: 'maple fan',
      status: 'paid',
      to: '2026-07-14',
    };
    data.total = 41;

    const html = renderToStaticMarkup(<OrdersSection data={data} />);

    expect(html).toContain('action="/admin/sales/orders"');
    expect(html).not.toContain('name="section"');
    expect(html).toContain(
      'href="/admin/sales/orders?status=paid&amp;from=2026-07-01&amp;to=2026-07-14&amp;query=maple+fan&amp;page=2&amp;order=44444444-4444-4444-8444-444444444444#sales-order-detail"',
    );
    expect(html).toContain(
      'href="/admin/sales/orders?status=paid&amp;from=2026-07-01&amp;to=2026-07-14&amp;query=maple+fan&amp;page=1"',
    );
    expect(html).toContain(
      'href="/admin/sales/orders?status=paid&amp;from=2026-07-01&amp;to=2026-07-14&amp;query=maple+fan&amp;page=3"',
    );
    expect(html).toContain('2 / 3 페이지');
  });

  it.each(['shipping', 'done'] as const)('exposes the cancellation decision on a %s order', (status) => {
    const html = renderToStaticMarkup(<OrdersSection data={orderData({
      status,
      cancellationRequest: cancellationRequest(),
    })} />);

    expect(html).toContain('취소 승인');
    expect(html).toContain('취소 거부');
    /* 발송 뒤 주문에도 같은 승인 양식이다 — '반품 물건 입고' 확인은 물건이 나간 주문의 취소 요청을 승인할 수 있는 길이 없어 지웠다(디지털 상품은 해당 없음). */
    expect(html).not.toContain('반품 물건 입고');
    /* 승인 확인창은 누르는 시점에 금액·결제사를 읽어 만든다 — 서버 렌더에는 양식의 표시만 있다. */
    expect(html).toContain('data-order-cancel-approve=""');
    expect(dataConfirms(html).join('\n')).not.toContain('승인하면');
  });

  /*
   * 주문 처리 패널의 [취소 승인]은 취소·반품·교환 관리의 취소 승인과 같은 읽기로 누르는 시점의 금액·결제사를 읽는다.
   * 40,000 결제 · 9,500 부분 취소 주문은 30,500을 취소한다 — 화면에 내려와 있던 40,000을 말하지 않는다.
   */
  describe('취소 승인 확인창', () => {
    const REQUEST_ID = '33333333-3333-4333-8333-333333333333';
    const partial = () => orderData({ total: 40000, cancellationRequest: cancellationRequest(),
      payments: [{ id: 'p1', provider: 'toss', amount: 40000, status: 'paid', createdAt: '2026-07-14T06:01:00.000Z' }] }).items[0];
    const who = `주문 ${ORDER_ID.replaceAll('-', '').slice(-8).toUpperCase()} · 구매자 maple_fan`;

    it('누르는 시점에 읽은 취소 금액을 말한다', async () => {
      const { orderCancelApprovalConfirmation } = await import('./Orders');
      const read = vi.fn(async () => ({ ok: true as const, amount: 30500, paymentProvider: 'toss' }));

      expect(await orderCancelApprovalConfirmation(partial(), REQUEST_ID, read)).toEqual({
        title: '취소 승인', confirmLabel: '30,500원 취소', cancelLabel: '돌아가기', destructive: true,
        message: `${who}\n토스 결제에서 이미 취소한 금액을 뺀 남은 결제 금액 30,500원을 취소합니다(결제 금액 40,000원).\n승인하면 바로 결제사에 취소를 요청합니다. 되돌릴 수 없고, 취소가 확인되면 주문 취소·재고 복원까지 함께 끝납니다.`,
      });
      expect(read).toHaveBeenCalledExactlyOnceWith(REQUEST_ID);
    });

    it('무통장 결제는 결제 취소를 말하지 않고 환불 절차와 이 화면에서 승인하면 생기는 일을 말한다', async () => {
      const { orderCancelApprovalConfirmation } = await import('./Orders');
      const request = await orderCancelApprovalConfirmation(partial(), REQUEST_ID, async () => ({ ok: true as const, amount: 40000, paymentProvider: 'bank_transfer' }));

      expect((request as { message: string }).message).toBe(`${who}\n취소를 승인할까요? 승인 뒤 환불계좌 송금 절차로 진행합니다.\n이 화면에서 승인하면 요청이 '결제확인필요'로 바뀝니다. 승인만으로는 주문이 취소되지 않고 재고도 그대로입니다. 환불은 취소·반품·교환 관리에서 이 요청을 열어 이어서 합니다.`);
      expect(request).toMatchObject({ confirmLabel: '승인하고 환불 처리 시작' });
    });

    it.each([
      ['읽기 실패', async () => ({ ok: false as const, error: '취소할 금액을 다시 읽지 못해 승인하지 않았습니다. 새로고침한 뒤 다시 눌러주세요.' })],
      ['읽는 중 오류', async () => { throw new Error('network'); }],
    ])('금액을 읽지 못하면(%s) 금액을 지어내지 않고 읽지 못했다고 말한 뒤 묻는다', async (_label, read) => {
      const { orderCancelApprovalConfirmation } = await import('./Orders');
      const request = await orderCancelApprovalConfirmation(partial(), REQUEST_ID, read as never);

      expect((request as { message: string }).message).toBe(`${who}\n지금 취소 금액을 읽지 못했습니다. 그대로 승인하면 토스 결제는 남은 결제 금액을 모두 바로 취소하고 되돌릴 수 없습니다.\n금액을 확인하려면 돌아가서 새로고침한 뒤 다시 눌러주세요.`);
      expect(request).toMatchObject({ confirmLabel: '금액 확인 없이 승인', cancelLabel: '돌아가기', destructive: true });
    });
  });

  /* 사유는 기한(7일 vs 3개월)과 반송비 부담 주체를 가른다. 운영자가 승인·거절을
     누르는 화면에서 보여야 판단 근거가 된다(#196). */
  it('하자·오배송 요청의 사유를 목록과 상세에 함께 노출한다', () => {
    const html = renderToStaticMarkup(<OrdersSection data={orderData({
      status: 'shipping',
      cancellationRequest: cancellationRequest({ reasonType: 'defect' }),
    })} />);

    expect(html).toContain('data-order-row-reason');
    expect(html).toContain(`aria-label="처리 주문 ${ORDER_ID.slice(0, 8)} · 청약철회 상품 하자·오배송"`);
    expect(html).toContain('상품 하자·오배송');
    expect(html).toContain('data-order-reason="defect"');
    expect(html).toContain('공급받은 날부터 3개월');
    expect(html).toContain('반송비 회사 부담');
  });

  it('단순 변심 요청은 하자와 다른 사유 표시를 쓴다', () => {
    const html = renderToStaticMarkup(<OrdersSection data={orderData({
      status: 'shipping',
      cancellationRequest: cancellationRequest(),
    })} />);

    expect(html).toContain('단순 변심');
    expect(html).toContain('data-order-reason="change_of_mind"');
    expect(html).not.toContain('data-order-reason="defect"');
    expect(html).toContain('공급받은 날부터 7일');
    expect(html).toContain('반송비 이용자 부담');
  });

  /* 2026-10-12 QA-4: 운영자 전액 취소는 구매자 단순 변심이 아니다. 운영 사유를 적고
     구매자 청약철회 기한을 붙이지 않는다. */
  it('운영자 전액 취소 요청은 단순 변심 대신 운영 사유를 보여준다', () => {
    const html = renderToStaticMarkup(<OrdersSection data={orderData({
      cancellationRequest: cancellationRequest({
        status: 'needs_review',
        stage: 'needs_review',
        reasonType: 'staff',
        staffReasonCode: 'out_of_stock',
      }),
    })} />);

    expect(html).toContain('운영자 전액 취소 · 품절·출고 불가');
    expect(html).toContain('data-order-reason="staff"');
    expect(html).toContain(`aria-label="처리 주문 ${ORDER_ID.slice(0, 8)} · 운영자 전액 취소 · 품절·출고 불가"`);
    expect(html).not.toContain('단순 변심');
    expect(html).not.toContain('공급받은 날부터 7일');
    expect(html).toContain('운영자가 시작한 발송 전 전액 취소');
  });

  /* 2026-10-12 QA-10: 결제확인필요 요청의 원인 코드는 주문 패널에서도 보인다. */
  it('결제확인필요 요청의 결제사 확인 오류 코드를 취소 요청 영역에 보여준다', () => {
    const html = renderToStaticMarkup(<OrdersSection data={orderData({
      cancellationRequest: cancellationRequest({
        status: 'needs_review',
        stage: 'needs_review',
        reasonType: 'staff',
        staffReasonCode: 'out_of_stock',
        lastErrorCode: 'provider_unavailable',
      }),
    })} />);

    /* 이름 + 다음 할 일 + 문의용 코드(작게). 코드만 있고 할 일이 없던 화면을 고쳤다.
       코드별 안내가 가리키는 [환불 완료 확정]은 이 패널에 없다 — 이 패널에서 같은 일을 하는 버튼과 그 버튼이 있는 요청 상세로 가는 버튼을 화면에 적힌 이름으로 말한다. */
    expect(html).toMatch(/결제사 확인 오류 · 결제사 응답을 받지 못했습니다<\/p><p>잠시 뒤 \[환불 완료 확정\]을 다시 눌러주세요\. 이 주문 패널에서는 아래 \[상태 다시 확인\]이 같은 일을 합니다\. \[환불 완료 확정\]은 아래 \[취소·반품·교환 관리에서 처리\]로 여는 요청 상세에 있습니다\.<\/p><small[^>]*>문의할 때 알려 줄 코드: <code[^>]*>provider_unavailable<\/code><\/small>/);
    expect(html).not.toContain('코드별 조치는 어드민 가이드');
    /* 안내가 가리키는 두 버튼이 실제로 이 패널에 있다. */
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*>상태 다시 확인</);
    expect(html).toMatch(/<a[^>]*href="\/admin\/sales\/claims\/cancels\/33333333-3333-4333-8333-333333333333"[^>]*>취소·반품·교환 관리에서 처리</);
  });

  it('종결된 요청에는 지난 결제사 확인 오류 코드를 다시 띄우지 않는다', () => {
    const html = renderToStaticMarkup(<OrdersSection data={orderData({
      status: 'canceled',
      cancellationRequest: cancellationRequest({ status: 'completed', stage: 'completed', lastErrorCode: 'provider_unavailable' }),
    })} />);

    expect(html).not.toContain('provider_unavailable');
  });

  it('청약철회 요청이 없는 주문은 사유 표시를 만들지 않는다', () => {
    const html = renderToStaticMarkup(<OrdersSection data={orderData()} />);

    expect(html).not.toContain('data-order-reason');
    expect(html).not.toContain('data-order-row-reason');
  });

  /* 반송은 배송이 시작된 주문에서만 일어난다. 미출고 주문에 부담 주체를 띄우면
     존재하지 않는 사건을 판단 근거로 제시하는 셈이다. */
  it('미출고 주문에는 반송비 부담 주체를 표시하지 않는다', () => {
    const html = renderToStaticMarkup(<OrdersSection data={orderData({
      status: 'paid',
      cancellationRequest: cancellationRequest({ reasonType: 'defect' }),
    })} />);

    expect(html).toContain('상품 하자·오배송');
    expect(html).toContain('공급받은 날부터 3개월');
    expect(html).not.toContain('반송비');
  });

  /* 목록 배지는 승인 대기 건을 찾기 위한 것이다. 종료된 요청까지 남기면 처리
     완료 주문이 미처리처럼 보인다. */
  it.each(['completed', 'rejected'] as const)('처리가 끝난 %s 요청은 목록 배지를 만들지 않는다', (status) => {
    const html = renderToStaticMarkup(<OrdersSection data={orderData({
      cancellationRequest: cancellationRequest({
        status,
        stage: status,
        reasonType: 'defect',
        decidedAt: '2026-07-14T08:00:00.000Z',
      }),
    })} />);

    expect(html).not.toContain('data-order-row-reason');
    expect(html).toContain(`aria-label="처리 주문 ${ORDER_ID.slice(0, 8)}"`);
    // 상세에는 남는다 — 어떤 사유로 종결됐는지는 사후에도 필요하다.
    expect(html).toContain('data-order-reason="defect"');
  });

  it('배송 건 운송장 정정 폼에서 택배사와 운송장번호를 필수로 받는다', () => {
    const html = renderToStaticMarkup(<OrdersSection data={orderData({ status: 'shipping' })} />);

    expect(html).toContain('name="carrier"');
    expect(html).toContain('value="hanjin"');
    expect(html).toContain('한진택배');
    expect(html).toContain('name="trackingNumber"');
    expect(html).toContain(`for="admin-order-edit-${SHIPMENT_ID}-tracking-${ORDER_ID}">운송장번호`);
    expect(html).toContain('required=""');
  });

  it('운송장이 등록된 주문은 값과 수정 폼을 함께 보여준다', () => {
    const html = renderToStaticMarkup(<OrdersSection data={orderData({
      status: 'shipping',
      shipments: [shipmentFixture()],
    })} />);

    expect(html).toContain('123456789012');
    expect(html).toContain('운송장 수정');
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*>운송장 저장</);
    expect(html).toMatch(/<details[^>]*data-tracking-edit=""><summary[^>]*>운송장 수정<svg/);
    expect(dataConfirms(html)).toContain('배송 건 00044701의 운송장을 바꿉니다. 고객 주문 상세의 배송조회가 바뀐 번호로 열리고, 바꾼 내용이 감사 기록에 남습니다.');
    /* 드문 사고 처리(맞바꾸기·중복 확인 후 등록)는 평소에 보이지 않는다 — 운송장 수정이 '다른 주문이 쓰는 번호'로 거절됐을 때만 열린다. */
    expect(html).not.toContain('다른 주문과 운송장 맞바꾸기');
    expect(html).not.toContain('중복 확인 후 운송장 등록');
    expect(html).not.toContain('data-tracking-conflict');
  });

  it('운송장 수정이 다른 주문이 쓰는 번호로 거절되면 그 자리에서 맞바꾸기·중복 확인 후 등록을 연다', async () => {
    vi.resetModules();
    vi.doMock('react', async () => {
      const actual = await vi.importActual<typeof import('react')>('react');
      return {
        ...actual,
        useActionState: (fn: unknown, initial: unknown) => [
          fn === orderActions.updateAdminOrderTrackingAction
            ? { errors: { form: shipmentMutationError('tracking_number_in_use') }, trackingInUse: { carrier: 'hanjin', trackingNumber: '999888777666' } }
            : initial,
          () => {},
          false,
        ],
      };
    });
    try {
      const { OrdersSection: ConflictOrdersSection } = await import('./Orders');
      const html = renderToStaticMarkup(<ConflictOrdersSection data={orderData({ status: 'shipping', shipments: [shipmentFixture()] })} />);
      expect(html).toContain('data-tracking-conflict=""');
      expect(html).toMatch(/<summary[^>]*>다른 주문과 운송장 맞바꾸기<svg/);
      expect(html).toMatch(/<summary[^>]*>중복 확인 후 운송장 등록<svg/);
      expect(html).toContain('aria-label="배송 건 00044701 운송장 맞바꾸기"');
      expect(html).toContain('aria-label="배송 건 00044701 중복 확인 후 운송장 등록"');
      /* 폼 안에 폼을 넣지 않는다 — 두 길은 운송장 수정 양식 밖(아래)에 놓인다. */
      const edit = html.slice(html.indexOf('data-tracking-edit'));
      expect(edit.indexOf('</form>')).toBeLessThan(edit.indexOf('data-tracking-conflict'));
      /* 방금 거절된 택배사·번호가 [중복 확인 후 운송장 등록]에 채워져 넘어간다 — 운영자는 같은 번호를 다시 적지 않고 버튼만 누른다(사유 칸은 없다). */
      const duplicate = html.slice(html.indexOf('data-shipment-tracking-duplicate'));
      expect(duplicate).toContain('한진택배 999888777666은 다른 주문이 쓰는 번호입니다. 창고에 같은 상자로 확인했으면 등록합니다.');
      expect(duplicate).not.toContain('placeholder="다른 주문과 같은 상자의 운송장번호"');
      /* 다른 오류에는 열지 않는다. */
    } finally {
      vi.doUnmock('react');
      vi.resetModules();
    }
    const other = renderToStaticMarkup(<OrdersSection data={orderData({ status: 'shipping', shipments: [shipmentFixture()] })} />);
    expect(other).not.toContain('data-tracking-conflict');
  });

  /* 맞바꾸기·중복 등록은 운송장 수정 양식을 거치지 않고 끝난다. 끝나면 위의 거절 문구(빨간 글)와 두 길을 남기지 않는다. */
  it('맞바꾸기·중복 등록이 끝나면 거절 문구와 두 길을 접고, 수정이 다시 거절되면 다시 연다', async () => {
    const { trackingConflictView } = await import('./Orders');
    const rejection = { errors: { form: shipmentMutationError('tracking_number_in_use') }, trackingInUse: { carrier: 'hanjin', trackingNumber: '999888777666' } };
    expect(trackingConflictView(rejection, null)).toEqual({ settled: null, inUse: true });
    const resolved = { rejection, message: '운송장을 맞바꿨습니다.' };
    expect(trackingConflictView(rejection, resolved)).toEqual({ settled: resolved, inUse: false });
    /* 같은 번호로 다시 거절돼도 새 결과다 — 앞의 해결이 새 거절을 가리지 않는다. */
    expect(trackingConflictView({ ...rejection }, resolved)).toEqual({ settled: null, inUse: true });
    /* 옛 응답(번호 없이 문구만)도 두 길을 연다. 다른 오류·성공에는 열지 않는다. */
    expect(trackingConflictView({ errors: { form: shipmentMutationError('tracking_number_in_use') } }, null).inUse).toBe(true);
    expect(trackingConflictView({ errors: { form: '운송장을 저장하지 못했습니다.' } }, null).inUse).toBe(false);
    expect(trackingConflictView({ message: '운송장 정보를 저장했습니다.' }, null).inUse).toBe(false);
  });

  it('운송장 수정 아래에서 배송 건의 추가 운송장을 보고 고친다(QNA-019)', () => {
    const none = renderToStaticMarkup(<OrdersSection data={orderData({ status: 'shipping', shipments: [shipmentFixture()] })} />);
    expect(none).toMatch(/<details class="group rounded-lg border px-3 py-2"><summary[^>]*>추가 운송장<svg/);
    expect(none).toContain('붙은 추가 운송장이 없습니다.');
    const extra = { id: '00000000-0000-4000-8000-0000000000e1', carrier: 'hanjin', carrierLabel: '한진택배', trackingNumber: '223456789012', trackingUrl: 'https://carrier.example.test/track?no=223456789012' };
    const html = renderToStaticMarkup(<OrdersSection data={orderData({ status: 'shipping', shipments: [shipmentFixture({ extraTrackings: [extra] })] })} />);
    expect(html).toMatch(/<details class="group rounded-lg border px-3 py-2" open=""><summary[^>]*>추가 운송장 1개<svg/);
    expect(html).toContain('223456789012');
    expect(html).toContain('추가 운송장 저장');
  });

  it('배송 전 주문에는 운송장 수정 폼을 노출하지 않는다', () => {
    const html = renderToStaticMarkup(<OrdersSection data={orderData()} />);

    expect(html).not.toContain('운송장 수정');
    expect(html).not.toContain('추가 운송장');
  });
  it('퀵·방문수령은 운송장을 요구하지 않고 필터를 보존한 주문 상세 인계 확인으로 연결한다', () => {
    const html = renderToStaticMarkup(<OrdersSection data={orderData({ status: 'shipping', shipments: [shipmentFixture({
      status: 'shipping', carrier: null, carrierLabel: null, trackingNumber: null, trackingUrl: null,
      delivery: shipmentDeliveryFixture({ method: 'quick', providerName: '실제 퀵 업체' }),
    })] })} />);
    /* 배송 건 상태 이름은 발송관리·주문 상세와 같은 어드민 이름이다('퀵 배송중' — 고객 화면의 '퀵 배송 중'이 아니다). */
    expect(html).toContain('퀵 배송중'); expect(html).not.toContain('퀵 배송 중'); expect(html).toContain('퀵 인계·수령 확인');
    expect(html).toContain(`/admin/sales/orders/${ORDER_ID}?back=`);
    expect(html).not.toContain('name="carrier"'); expect(html).not.toContain('name="trackingNumber"');
    expect(html).not.toContain('운송장 수정'); expect(html).not.toContain('배송 건별 배송완료 처리');
  });
  it('택배와 퀵이 섞인 주문은 택배 배송 건의 운송장만 수정할 수 있다', () => {
    const quickId = '00000000-0000-4000-8000-000000000492';
    const html = renderToStaticMarkup(<OrdersSection data={orderData({ status: 'shipping', shipments: [shipmentFixture(),
      shipmentFixture({ id: quickId, delivery: shipmentDeliveryFixture({ method: 'quick' }) })] })} />);
    expect(html).toContain(`name="shipmentId" value="${SHIPMENT_ID}"`);
    expect(html).not.toContain(`name="shipmentId" value="${quickId}"`);
    expect(html).toContain('퀵 인계·수령 확인'); expect(html).toContain('배송 건별 배송완료 처리');
  });

  it('renders explicit confirmations and an accessible rejection reason field', () => {
    const requestId = '33333333-3333-4333-8333-333333333333';
    const html = renderToStaticMarkup(<OrdersSection data={orderData({
      cancellationRequest: cancellationRequest({
        id: requestId,
      }),
    })} />);

    const who = `주문 ${ORDER_ID.replaceAll('-', '').slice(-8).toUpperCase()} · maple_fan`;
    expect(html).toContain('data-order-cancel-approve=""');
    expect(dataConfirms(html)).toContain(`${who} · ₩32,000\n구매자의 취소 요청을 거부합니다. 입력한 사유가 구매자 화면에 그대로 보입니다.`);
    /* 거부 사유는 구매자 화면에 그대로 보이는 필수 칸이다 — 이름이 그 사실을 말한다. */
    expect(html).toContain(`for="admin-order-reject-reason-${requestId}">거부 사유 (필수 · 구매자 화면에 그대로 보입니다)`);
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*>취소 승인</);
    /* 사유가 10자에 못 미치는 동안은 [취소 거부]를 잠그고 이유를 보인다 — 확인창을 지난 뒤에 오류로 돌려보내지 않는다. */
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*type="submit"[^>]*>취소 거부<|<button[^>]*type="submit"[^>]*disabled=""[^>]*>취소 거부</);
    expect(html).toContain('<span class="text-xs text-muted-foreground" data-order-reject-lock="">거부 사유를 10자 이상 적으면 누를 수 있습니다.</span>');
    expect(html).toContain('minLength="10"');
    expect(html).toContain('maxLength="200"');
    expect(html).toContain('aria-live="polite"');
  });

  /* 오류 상태는 서버 렌더에서 재현되지 않으므로 useActionState만 대체해 확인한다. */
  it('운송장 입력 오류를 대응 필드에 aria-describedby로 연결한다', async () => {
    vi.resetModules();
    vi.doMock('react', async () => {
      const actual = await vi.importActual<typeof import('react')>('react');
      return {
        ...actual,
        useActionState: () => [
          { errors: { carrier: '택배사를 선택해주세요.', trackingNumber: '운송장번호를 입력해주세요.' } },
          () => {},
          false,
        ],
      };
    });

    try {
      const { OrdersSection: ErroredOrdersSection } = await import('./Orders');
      const html = renderToStaticMarkup(
        <ErroredOrdersSection data={orderData({ status: 'shipping' })} />,
      );

      expect(html).toContain('운송장번호를 입력해주세요.');
      expect(html).toContain(`aria-describedby="admin-order-edit-${SHIPMENT_ID}-carrier-error-${ORDER_ID}"`);
      expect(html).toContain(`id="admin-order-edit-${SHIPMENT_ID}-carrier-error-${ORDER_ID}"`);
      expect(html).toContain(`aria-describedby="admin-order-edit-${SHIPMENT_ID}-tracking-error-${ORDER_ID}"`);
      expect(html).toContain(`id="admin-order-edit-${SHIPMENT_ID}-tracking-error-${ORDER_ID}"`);
    } finally {
      vi.doUnmock('react');
      vi.resetModules();
    }
  });

  /* 확인란은 없앴다. 서버는 확인 값을 그대로 요구하므로, 확인창을 통과한 제출만 숨은 값과 함께 나간다(planOrderCancellationSubmit). */
  it('Korpay 전액 취소 반영은 확인란 없이 확인창이 원장 확인을 묻고, 숨은 확인 값으로 보낸다', () => {
    const request = cancellationRequest({ status: 'needs_review' });
    const html = renderToStaticMarkup(<OrdersSection data={orderData({
      cancellationRequest: request,
      manualRecoveryAttempt: {
        attemptId: '44444444-4444-4444-8444-444444444444',
        requestId: request.id,
        providerOrderId: 'O0123456789ABCDEF',
        state: 'unknown',
        amount: 32000,
        currency: 'KRW',
        manualRecoveryAvailable: true,
      },
    })} />);
    expect(html).not.toContain('type="checkbox"');
    expect(html).not.toContain('원장에서 확인했습니다');
    expect(html).toContain('name="operatorAttestation"');
    expect(dataConfirms(html).find(text => text.startsWith('코페이 주문'))).toContain('원장에서 전액 취소된 것을 직접 확인한 경우에만 반영합니다');
  });
});

 it('두 배송건 정정 폼은 서로 다른 shipmentId와 오류 필드 ID를 사용한다', () => {
  const second = '00000000-0000-4000-8000-000000044702';
  const html = renderToStaticMarkup(<OrdersSection data={orderData({status:'shipping',shipments:[shipmentFixture(),shipmentFixture({id:second,originName:'남양주'})]})} />);
  for (const id of [SHIPMENT_ID,second]) {
   expect(html).toContain(`name="shipmentId" value="${id}"`);
   expect(html).toContain(`id="admin-order-edit-${id}-tracking-${ORDER_ID}"`);
  }
  expect(html).not.toContain(STATUS_ACTION_MARKERS['배송완료']);
  expect(html).toContain('배송 건별 배송완료 처리');
 });

describe('주문 통합검색 목록 엑셀 다운로드', () => {
  it('적용된 검색 조건 그대로의 다운로드 주소를 필터 옆에 둔다', () => {
    const data = orderData();
    data.filters = { ...data.filters, field: 'recipient', query: '배송 수령인', status: 'paid', from: '2026-10-01', page: 3 };
    data.total = 57;
    const html = renderToStaticMarkup(<OrdersSection data={data} />);
    expect(html).toContain('목록 엑셀 다운로드');
    expect(html).toContain('data-export-href="/api/admin/list-export?screen=orders&amp;status=paid&amp;from=2026-10-01&amp;query=%EB%B0%B0%EC%86%A1+%EC%88%98%EB%A0%B9%EC%9D%B8&amp;field=recipient"');
    expect(html).toContain('전체 57건을 받습니다');
    expect(html.indexOf('data-sales-filters')).toBeGreaterThan(-1);
    expect(html.indexOf('data-sales-filters')).toBeLessThan(html.indexOf('목록 엑셀 다운로드'));
  });
});

it('query-only mode offers order search without any processing controls', () => {
  const html = renderToStaticMarkup(<OrdersSection data={orderData({ status: 'paid' })} canManage={false} />);
  expect(html).toContain('상세');
  for (const text of ['선택 주문 발주확인', '배송 건별 운송장 등록', '판매자 직접 반품·교환 접수', '결제·환불', 'href="/admin/sales/dispatch"']) expect(html).not.toContain(text);
});

/*
 * 취소 처리 결과는 결과 뒤의 화면에 남아야 한다(2차 재검토 C2-1).
 *
 * 서버 액션의 revalidatePath가 같은 응답에 새 주문 패널을 실어 온다. 운영자 전액 취소는
 * 결과와 함께 요청이 생기거나 주문이 취소돼 그 양식이 사라지고, 상태 필터로 보던 목록에서는
 * 주문 자체가 빠질 수 있다. 서버 렌더에서는 액션 결과를 재현할 수 없어 useActionState만
 * 대체한다 — 운영자 전액 취소 액션이 돌려준 상태가 그 결과 뒤의 데이터로 그려진 화면에
 * 보이는지를 본다.
 */
describe('주문 패널 취소 처리 결과', () => {
  /* 결제 취소를 확정하지 못한 문장은 끝에 '문의할 때 알려 줄 코드'가 한 번 붙는다. 화면은 문장은 그대로, 코드는 작은 글로 따로 그린다. */
  const failureText = '전액 취소를 시작했지만 결제 취소를 확정하지 못했습니다 — 결제사가 취소를 거절했습니다. 고객 환불이 끝났는지 아직 확인되지 않았고, 주문과 재고는 그대로입니다.';
  const failure = withAdminSupportCode(failureText, 'provider_cancel_rejected');
  const success = '결제 전액 취소를 확인하고 주문 취소를 마쳤습니다.';

  async function renderAfterStaffCancellation(state: Record<string, unknown>, data: AdminOrderConsoleData) {
    vi.resetModules();
    vi.doMock('react', async () => {
      const actual = await vi.importActual<typeof import('react')>('react');
      const otherActions = new Set<unknown>([
        orderActions.bulkConfirmAdminOrdersAction,
        orderActions.approveAdminOrderCancellationAction,
        orderActions.recoverAdminGoodsPaymentAction,
        orderActions.reconcileAdminOrderCancellationAction,
        orderActions.rejectAdminOrderCancellationAction,
        orderActions.updateAdminOrderStatusAction,
        orderActions.updateAdminOrderTrackingAction,
      ]);
      return {
        ...actual,
        useActionState: (fn: unknown, initial: unknown) => [otherActions.has(fn) ? initial : state, () => {}, false],
      };
    });
    try {
      const { OrdersSection: ResultOrdersSection } = await import('./Orders');
      return renderToStaticMarkup(<ResultOrdersSection data={data} />);
    } finally {
      vi.doUnmock('react');
      vi.resetModules();
    }
  }

  const occurrences = (html: string, text: string) => html.split(text).length - 1;

  it('결제확인필요로 떨어져 양식이 사라져도 실패 코드와 재시도 안내가 주문 패널에 남는다', async () => {
    const html = await renderAfterStaffCancellation(
      { intent: 'staffCancel', orderId: ORDER_ID, errors: { form: failure } },
      orderData({ cancellationRequest: cancellationRequest({ status: 'needs_review', stage: 'needs_review' }) }),
    );

    expect(html).not.toContain('aria-label="운영자 전액 취소"');
    expect(html).toContain(failureText);
    expect(occurrences(html, failureText)).toBe(1);
    expect(html).toMatch(/<small[^>]*>문의할 때 알려 줄 코드: <code[^>]*>provider_cancel_rejected<\/code><\/small>/);
    expect(html).not.toContain(failure);
    expect(html).toContain('상태 다시 확인');
  });

  it('토스 전액 취소로 주문이 취소돼도 성공 결과가 남는다', async () => {
    const html = await renderAfterStaffCancellation(
      { intent: 'staffCancel', orderId: ORDER_ID, message: success },
      orderData({
        status: 'canceled',
        cancellationRequest: cancellationRequest({ status: 'completed', stage: 'completed' }),
      }),
    );

    expect(html).not.toContain('aria-label="운영자 전액 취소"');
    expect(html).toContain(success);
  });

  it('상태 필터 목록에서 빠진 주문의 결과는 목록 위에 주문번호와 주문 열기 링크로 남는다', async () => {
    const data = orderData();
    const otherId = '55555555-5555-4555-8555-555555555555';
    data.items = [{ ...data.items[0], id: otherId, buyerName: 'other_fan' }];
    data.filters = { ...data.filters, orderId: null, status: 'paid' };
    const html = await renderAfterStaffCancellation({ intent: 'staffCancel', orderId: ORDER_ID, message: success }, data);

    expect(html).toContain(success);
    expect(html).toContain(ORDER_ID.replaceAll('-', '').slice(-8).toUpperCase());
    /* 패널까지 한 번에 연다(order). 검색어는 화면에 보이므로 번호가 없는 옛 주문만 내부 번호다. */
    expect(html).toContain(`href="/admin/sales/orders?query=${ORDER_ID}&amp;order=${ORDER_ID}"`);
    // 보낼 때 함께 실은 16자리 주문번호가 있으면 그 번호로 적는다.
    const numbered = await renderAfterStaffCancellation({ intent: 'staffCancel', orderId: ORDER_ID, orderNumber: '2026102710000042', message: success }, data);
    expect(numbered).toContain('주문 2026102710000042 취소 처리 결과');
    expect(numbered).toContain('href="/admin/sales/orders?query=2026102710000042&amp;order=11111111-1111-4111-8111-111111111111"');
  });

  it('결제 취소가 아직 진행 중이면 서버 문구 그대로 주의 상자로, 끝났으면 완료 상자로 그린다', async () => {
    const inProgress = '결제 상태 처리가 아직 끝나지 않았습니다. 주문과 재고는 그대로 유지됩니다.';
    const pending = await renderAfterStaffCancellation({ intent: 'staffCancel', orderId: ORDER_ID, message: inProgress }, orderData({ cancellationRequest: cancellationRequest({ status: 'processing', stage: 'processing' }) }));
    expect(pending).toMatch(/data-admin-notice="warning"(?:(?!<\/section>)[\s\S])*결제 상태 처리가 아직 끝나지 않았습니다/);
    expect(pending).not.toContain('data-admin-notice="success"');
    const done = await renderAfterStaffCancellation({ intent: 'staffCancel', orderId: ORDER_ID, message: success }, orderData({ status: 'canceled', cancellationRequest: cancellationRequest({ status: 'completed', stage: 'completed' }) }));
    expect(done).toMatch(/data-admin-notice="success"(?:(?!<\/section>)[\s\S])*결제 전액 취소를 확인하고/);
  });

  it('목록에 있지만 선택하지 않은 다른 주문의 결과는 지금 패널에 그리지 않는다', async () => {
    const data = orderData();
    const otherId = '55555555-5555-4555-8555-555555555555';
    data.items = [data.items[0], { ...data.items[0], id: otherId, buyerName: 'other_fan' }];
    const html = await renderAfterStaffCancellation({ intent: 'staffCancel', orderId: otherId, message: success }, data);

    expect(html).not.toContain(success);
  });

  /* 코드 리뷰: 일괄 발주확인이 일부만 처리됐는데 초록 글자로 나왔다. 서버 문구는 그대로 두고 색만 나눈다. */
  it('일괄 발주확인이 일부만 처리되면 결과를 주의 글자로 그린다', async () => {
    vi.resetModules();
    const partial = '1건을 발주확인했습니다. 처리하지 못한 1건: 00000002 — 주문 상세에서 취소 요청 여부와 현재 상태를 확인해주세요.';
    vi.doMock('react', async () => {
      const actual = await vi.importActual<typeof import('react')>('react');
      return { ...actual, useActionState: (fn: unknown, initial: unknown) => [fn === orderActions.bulkConfirmAdminOrdersAction ? { message: partial } : initial, () => {}, false] };
    });
    try {
      const { OrdersSection: ResultOrdersSection } = await import('./Orders');
      const html = renderToStaticMarkup(<ResultOrdersSection data={orderData()} />);
      expect(html).toMatch(/<span data-unfinished="true" role="status">1건을 발주확인했습니다\. 처리하지 못한 1건/);
      expect(html).toContain('[&amp;_[role=status][data-unfinished]]:text-warning');
    } finally {
      vi.doUnmock('react');
      vi.resetModules();
    }
  });

  it('다른 액션의 필드 오류는 엉뚱한 양식에 붙이지 않는다', async () => {
    const html = await renderAfterStaffCancellation(
      { intent: 'staffCancel', orderId: ORDER_ID, errors: { reason: '거절 사유를 10자 이상 입력해주세요.' } },
      orderData({ cancellationRequest: cancellationRequest() }),
    );

    expect(html).toContain('취소 거부');
    expect(html).not.toContain('거절 사유를 10자 이상 입력해주세요.');
  });
});

describe('runOrderCancellationAction', () => {
  it('양식이 고른 취소 액션만 부르고 결과에 액션과 주문을 붙인다', async () => {
    vi.clearAllMocks();
    const { runOrderCancellationAction } = await import('./Orders');
    orderActions.startAdminOrderCancellationAction.mockResolvedValue({ message: '완료' });
    const form = new FormData();
    form.set('cancellationIntent', 'staffCancel');
    form.set('cancellationOrderId', ORDER_ID);

    await expect(runOrderCancellationAction({}, form)).resolves.toEqual({
      intent: 'staffCancel',
      message: '완료',
      orderId: ORDER_ID,
    });
    form.set('cancellationOrderNumber', '2026102710000042');
    await expect(runOrderCancellationAction({}, form)).resolves.toMatchObject({ orderNumber: '2026102710000042' });
    form.set('cancellationOrderNumber', 'not-a-number');
    expect(await runOrderCancellationAction({}, form)).not.toHaveProperty('orderNumber');
    expect(orderActions.startAdminOrderCancellationAction).toHaveBeenCalledWith({}, form);
    expect(orderActions.approveAdminOrderCancellationAction).not.toHaveBeenCalled();
  });

  it.each(['', 'toString', '__proto__', 'updateStatus'])('모르는 작업(%s)은 서버 액션을 부르지 않는다', async (intent) => {
    vi.clearAllMocks();
    const { runOrderCancellationAction } = await import('./Orders');
    const form = new FormData();
    form.set('cancellationIntent', intent);
    form.set('cancellationOrderId', ORDER_ID);

    const state = await runOrderCancellationAction({}, form);
    expect(state.errors?.form).toContain('처리할 작업을 확인하지 못했습니다');
    expect(state.orderId).toBe(ORDER_ID);
    for (const action of Object.values(orderActions)) expect(action).not.toHaveBeenCalled();
  });
});

/*
 * 운영자 전액 취소 양식 제출 순서(2026-10-12 브라우저 QA QA-5).
 *
 * 확인 창("되돌릴 수 없고 구매자에게 취소 알림이 갑니다")은 입력이 유효할 때만 뜬다.
 * 확인을 통과한 제출은 React 양식 action을 거치지 않아 서버가 거절해도 사유·메모가
 * 초기화되지 않는다 — 브라우저 상호작용은 서버 렌더 테스트로 재현할 수 없어 제출 계획과
 * 입력 검사를 따로 고정한다.
 */
describe('운영자 전액 취소 제출 순서', () => {
  const confirmation = '되돌릴 수 없습니다';

  function staffForm(fields: Record<string, string>) {
    const form = new FormData();
    form.set('orderId', ORDER_ID);
    for (const [key, value] of Object.entries(fields)) form.set(key, value);
    return form;
  }

  it('기타 사유의 짧은 메모는 확인 창을 띄우지 않고 메모 오류를 돌려준다', async () => {
    const { planOrderCancellationSubmit, staffCancellationClientErrors } = await import('./Orders');
    const confirm = vi.fn(() => true);

    const plan = await planOrderCancellationSubmit(
      staffForm({ reasonCode: 'other', note: '짧음' }),
      confirmation,
      confirm,
      staffCancellationClientErrors,
    );

    expect(plan).toEqual({ kind: 'invalid', errors: { note: '기타 사유는 메모를 5자 이상 입력해주세요.' } });
    expect(confirm).not.toHaveBeenCalled();
  });

  it('창고 출고 중단은 화면 확인란이 아니라 DB의 창고 회신 판정이 막는다', async () => {
    const { planOrderCancellationSubmit, staffCancellationClientErrors } = await import('./Orders');
    const confirm = vi.fn(() => true);

    /* 확인란을 보내지 않아도 입력 검사는 통과한다 — 회신 기록이 없으면 실행 때 DB가 warehouse_stop_reply_required로 거절한다. */
    const plan = await planOrderCancellationSubmit(
      staffForm({ reasonCode: 'out_of_stock', note: '' }),
      confirmation,
      confirm,
      staffCancellationClientErrors,
    );

    expect(plan).toEqual({ kind: 'dispatch' });
    expect(staffCancellationClientErrors(staffForm({ reasonCode: '' }))).toEqual({ reasonCode: '취소 사유를 선택해주세요.' });
  });

  it('유효한 입력만 확인 창을 거쳐 보낸다', async () => {
    const { planOrderCancellationSubmit, staffCancellationClientErrors } = await import('./Orders');
    const validate = (form: FormData) => staffCancellationClientErrors(form);
    const form = staffForm({ reasonCode: 'test_payment_cleanup' });

    const accepted = vi.fn(() => true);
    expect(await planOrderCancellationSubmit(form, confirmation, accepted, validate)).toEqual({ kind: 'dispatch' });
    expect(accepted).toHaveBeenCalledWith(confirmation);

    const declined = vi.fn(() => false);
    expect(await planOrderCancellationSubmit(form, confirmation, declined, validate)).toEqual({ kind: 'dismissed' });
  });

  it('검사기가 없는 양식은 확인 창만 거친다', async () => {
    const { planOrderCancellationSubmit } = await import('./Orders');
    const confirm = vi.fn(() => true);
    expect(await planOrderCancellationSubmit(new FormData(), confirmation, confirm)).toEqual({ kind: 'dispatch' });
    expect(confirm).toHaveBeenCalledOnce();
  });

  /* 취소 거부도 같다 — 사유가 비었거나 10자에 못 미치면 확인창("입력한 사유가 구매자 화면에 그대로 보입니다")을 띄우지 않고 칸에서 알린다. */
  it('취소 거부는 사유가 10~200자가 아니면 확인 창을 띄우지 않고 사유 오류를 돌려준다', async () => {
    const { planOrderCancellationSubmit, rejectCancellationClientErrors } = await import('./Orders');
    const rejectForm = (reason: string) => { const form = new FormData(); form.set('requestId', '33333333-3333-4333-8333-333333333333'); form.set('reason', reason); return form; };
    const confirm = vi.fn(() => true);

    for (const reason of ['', '짧은 사유', 'ㄱ'.repeat(201)]) {
      expect(await planOrderCancellationSubmit(rejectForm(reason), confirmation, confirm, rejectCancellationClientErrors))
        .toEqual({ kind: 'invalid', errors: { reason: '거부 사유를 10자 이상 200자 이하로 적어주세요.' } });
    }
    expect(confirm).not.toHaveBeenCalled();
    expect(await planOrderCancellationSubmit(rejectForm('배송 준비가 이미 끝나 취소할 수 없습니다.'), confirmation, confirm, rejectCancellationClientErrors)).toEqual({ kind: 'dispatch' });
    expect(confirm).toHaveBeenCalledOnce();
  });

  /* 결제를 취소하는 확인창은 누르는 시점에 금액을 읽어 만든다. 입력이 틀리면 읽지도 않고, 읽은 내용 그대로 확인창에 넘긴다. */
  it('금액을 읽어 만드는 확인창은 입력 검사 뒤에 읽고, 읽은 내용으로 묻는다', async () => {
    const { planOrderCancellationSubmit, staffCancellationClientErrors } = await import('./Orders');
    const resolve = vi.fn(async () => ({ title: '이 주문을 전액 취소할까요?', message: '주문 A · ₩30,500' }));
    const confirm = vi.fn(() => true);

    expect(await planOrderCancellationSubmit(staffForm({ reasonCode: 'other', note: '짧음' }), resolve, confirm, staffCancellationClientErrors))
      .toMatchObject({ kind: 'invalid' });
    expect(resolve).not.toHaveBeenCalled();

    expect(await planOrderCancellationSubmit(staffForm({ reasonCode: 'out_of_stock' }), resolve, confirm, staffCancellationClientErrors)).toEqual({ kind: 'dispatch' });
    expect(resolve).toHaveBeenCalledOnce();
    expect(confirm).toHaveBeenCalledExactlyOnceWith({ title: '이 주문을 전액 취소할까요?', message: '주문 A · ₩30,500' });
  });

  it('양식은 브라우저 기본 검사 대신 같은 화면 오류로 사유·메모를 알린다', async () => {
    vi.resetModules();
    vi.doMock('react', async () => {
      const actual = await vi.importActual<typeof import('react')>('react');
      return {
        ...actual,
        useActionState: (fn: unknown, initial: unknown) => [
          fn === orderActions.bulkConfirmAdminOrdersAction || fn === orderActions.updateAdminOrderStatusAction || fn === orderActions.updateAdminOrderTrackingAction
            ? initial
            : {
              intent: 'staffCancel',
              orderId: ORDER_ID,
              errors: { note: '기타 사유는 메모를 5자 이상 입력해주세요.' },
            },
          () => {},
          false,
        ],
      };
    });
    try {
      const { OrdersSection: ErroredOrdersSection } = await import('./Orders');
      const html = renderToStaticMarkup(<ErroredOrdersSection data={orderData({
        status: 'confirmed',
        shipments: [shipmentFixture({
          orderId: ORDER_ID, status: 'ready', carrier: null, carrierLabel: null, trackingNumber: null,
          trackingUrl: null, shippedAt: null, exportedAt: '2026-10-12T01:00:00Z',
        })],
      })} />);
      const noteId = `admin-order-staff-cancel-note-${ORDER_ID}`;

      expect(html).toMatch(/aria-label="운영자 전액 취소"[^>]*novalidate=""/i);
      expect(html).toContain(`id="${noteId}-error" role="alert"`);
      expect(html).toContain(`aria-describedby="${noteId}-error"`);
    } finally {
      vi.doUnmock('react');
      vi.resetModules();
    }
  });
});

/* 토스 가상계좌(ADR-0049): 처리 패널 '결제·환불'에 결제수단·입금 은행·계좌번호·입금 기한·상태와 에스크로 적용 여부를 보인다. */
describe('OrdersSection 가상계좌 입금 정보', () => {
  const account = { bankCode: '20', accountNumber: 'X1234567890', dueAt: '2026-11-25T01:00:00.000Z', amount: 32000, useEscrow: true, state: 'awaiting' as const, escrow: null, refund: null };

  it('입금 대기 주문의 결제·환불에 가상계좌 정보를 보이고 결제 기록 없음 문구를 쓰지 않는다', () => {
    const html = renderToStaticMarkup(<OrdersSection data={orderData({ status: 'pending', payments: [], virtualAccount: account })} />);
    const section = html.slice(html.indexOf('id="admin-order-payment-title"'));
    for (const text of ['결제수단', '무통장입금(가상계좌)', '입금 대기', '우리은행 X1234567890', '₩32,000', '입금 기한 (KST)', '2026. 11. 25. 10:00', '구매안전서비스(에스크로)', '적용(구매자가 선택)', '주문 전체로만 취소·반품']) {
      expect(section, text).toContain(text);
    }
    expect(section).toContain('data-order-virtual-account="awaiting"');
    expect(section).not.toContain('결제 기록이 없습니다.');
  });

  it('읽지 못했으면 그 사실을 적고, 가상계좌가 아닌 주문에는 아무것도 더하지 않는다', () => {
    expect(renderToStaticMarkup(<OrdersSection data={orderData({ virtualAccountUnavailable: true })} />)).toContain('가상계좌 입금 정보를 불러오지 못했습니다');
    const card = renderToStaticMarkup(<OrdersSection data={orderData({ virtualAccount: null })} />);
    expect(card).not.toContain('data-order-virtual-account');
    /* 결제수단 조회 조건의 이름에도 '가상계좌'가 있다(토스 결제에 묶여 있어서) — 결제·환불 칸만 본다. */
    expect(card.slice(card.indexOf('id="admin-order-payment-title"'))).not.toContain('가상계좌');
  });

  it('에스크로 결제는 배송 정보 등록·거래 상태를 보이고, 자동 등록이 안 됐으면 직접 등록 안내를 띄운다', () => {
    const manual = renderToStaticMarkup(<OrdersSection data={orderData({ status: 'shipping', virtualAccount: { ...account, state: 'deposited',
      escrow: { deliveryState: 'manual_required', escrowStatus: 'IN_PROGRESS', lastErrorCode: 'INVALID_COMPANY' } } })} />);
    for (const text of ['에스크로 배송 정보', '직접 등록 필요', '문의할 때 알려 줄 코드 · INVALID_COMPANY', '에스크로 거래 상태', '구매확정 대기', '배송 정보를 직접 등록해주세요']) expect(manual, text).toContain(text);
    const skipped = renderToStaticMarkup(<OrdersSection data={orderData({ virtualAccount: { ...account, useEscrow: false, escrow: { deliveryState: 'skipped', escrowStatus: null, lastErrorCode: null } } })} />);
    expect(skipped).not.toContain('에스크로 배송 정보');
    expect(skipped).toContain('적용 안 함');
  });

  it('조회 전용 권한에는 결제·환불과 함께 가상계좌 정보도 그리지 않는다', () => {
    expect(renderToStaticMarkup(<OrdersSection canManage={false} data={orderData({ virtualAccount: account })} />)).not.toContain('X1234567890');
  });

  /* 환불 뒤 은행 송금 감시(ADR-0049 결정 5 보강). */
  it('환불 송금 상태를 보이고, 실패면 확인 안내와 처리 완료 표시 버튼을 띄운다', () => {
    const refund = { state: 'failed' as const, failureCode: 'refund_overdue' as const, refundedAt: '2026-11-26T01:00:00.000Z', checkedAt: '2026-12-03T01:00:00.000Z', resolutionNote: null, completedVia: null };
    const failed = renderToStaticMarkup(<OrdersSection data={orderData({ status: 'canceled', virtualAccount: { ...account, state: 'deposited', refund } })} />);
    for (const text of ['환불 송금', '환불 송금 확인 필요', '환불 뒤 7일이 지나도 송금 완료가 확인되지 않습니다', '처리 완료로 표시']) expect(failed, text).toContain(text);
    const pending = renderToStaticMarkup(<OrdersSection data={orderData({ status: 'canceled', virtualAccount: { ...account, state: 'deposited', refund: { ...refund, state: 'pending', failureCode: null } } })} />);
    for (const text of ['은행 송금 확인 중', '은행이 고객 계좌로 송금하는 중입니다']) expect(pending, text).toContain(text);
    expect(pending).not.toContain('환불 송금 확인이 필요합니다');
    const escrow = renderToStaticMarkup(<OrdersSection data={orderData({ status: 'canceled', virtualAccount: { ...account, state: 'deposited',
      refund: { ...refund, state: 'completed', failureCode: null, completedVia: 'escrow_buyer_cancel' } } })} />);
    for (const text of ['토스 에스크로 환불로 닫힘', '토스페이먼츠가 구매자가 등록한 계좌로 환불했습니다']) expect(escrow, text).toContain(text);
    expect(escrow).not.toContain('처리 완료로 표시');
  });

  /* 계좌이체 에스크로(20261125110100). */
  it('계좌이체 주문의 에스크로 배송 등록 상태를 보이고 확인 전이면 확인 중이라고 쓴다', () => {
    const html = renderToStaticMarkup(<OrdersSection data={orderData({ virtualAccount: null, transferEscrow: { useEscrow: null,
      job: { deliveryState: 'waiting', escrowStatus: null, lastErrorCode: null } } })} />);
    const section = html.slice(html.indexOf('id="admin-order-payment-title"'));
    for (const text of ['계좌이체', '확인 중(결제사 조회 전)', '발송 전', '아직 확인 전', '대금이 출금된 계좌로 돌려줍니다']) expect(section, text).toContain(text);
    const manual = renderToStaticMarkup(<OrdersSection data={orderData({ virtualAccount: null, transferEscrow: { useEscrow: true,
      job: { deliveryState: 'manual_required', escrowStatus: 'IN_PROGRESS', lastErrorCode: 'carrier_unmapped' } } })} />);
    expect(manual).toContain('배송 정보를 직접 등록해주세요');
    expect(renderToStaticMarkup(<OrdersSection data={orderData({ virtualAccount: null, transferEscrow: { useEscrow: false,
      job: { deliveryState: 'skipped', escrowStatus: null, lastErrorCode: null } } })} />)).not.toContain('data-order-transfer-escrow');
  });
});

/*
 * 주문 처리 패널은 목록에서 주문을 골랐을 때만 그린다(2026-11-26 화면 규칙 정리). 예전에는 고르지 않아도 맨 위 주문의 패널이
 * 접힌 채 떠 있어, 펼치면 고르지 않은 주문을 처리할 수 있었다. 패널 머리는 번호·구매자·금액을 말하고, 목록은 고른 줄을 표시한다.
 */
describe('고른 주문의 처리 패널', () => {
  const SECOND_ID = '44444444-4444-4444-8444-444444444444';
  const twoOrders = (selectedId: string | null, canManage = true) => {
    const data = orderData();
    data.items = [data.items[0], { ...data.items[0], id: SECOND_ID, buyerName: 'second_fan', total: 18000 }];
    data.filters = { ...data.filters, orderId: selectedId };
    return renderToStaticMarkup(<OrdersSection canManage={canManage} data={data} />);
  };

  it('아무것도 고르지 않았으면 맨 위 주문의 처리 패널과 처리 버튼을 그리지 않는다', () => {
    const html = twoOrders(null);
    expect(html).not.toContain('id="sales-order-detail"');
    expect(html).not.toContain(actionMarker('발주확인'));
    expect(html).not.toContain('aria-label="운영자 전액 취소"');
    expect(html).not.toContain('data-order-selected');
    /* 줄마다 [처리] 입구는 그대로이고, 신규주문을 체크해 한꺼번에 발주확인하는 길도 그대로다. */
    expect(html).toContain('>처리</a>');
    expect(html).toContain('선택 주문 발주확인');
  });

  it('고른 주문은 패널 머리에 번호·구매자·금액을 말하고, 목록은 그 줄에만 표시를 단다', () => {
    const html = twoOrders(SECOND_ID);
    expect(html).toMatch(/<details id="sales-order-detail"[^>]*open=""[^>]*><summary[^>]*>.*?주문 44444444 처리.*?<span[^>]*data-order-panel-identity="">second_fan · <span class="tabular-nums">₩18,000<\/span>/s);
    /* 맨 위 주문이 아니라 고른 주문의 패널이다. */
    expect(html).toContain(`name="orderId" value="${SECOND_ID}"`);
    expect(html).not.toContain(`name="orderId" value="${ORDER_ID}"`);
    expect(html.split('data-order-selected').length - 1).toBe(1);
    expect(html).toMatch(new RegExp(`aria-current="true"[^>]*aria-label="처리 주문 44444444"`));
    expect(html).toContain('위 패널에서 처리 중');
    expect(html).toContain('배송지 수정·부분 취소·메모는 주문 상세에서 합니다.');
  });

  it('조회 전용 계정의 패널·표시는 보는 중이라고 말한다', () => {
    const html = twoOrders(SECOND_ID, false);
    expect(html).toContain('위 패널에서 보는 중');
    expect(html).toMatch(/주문 44444444 상세/);
    expect(html).not.toContain('배송지 수정·부분 취소·메모는 주문 상세에서 합니다.');
  });

  it('패널 머리에 내부 번호(UUID 끝 8자)를 따로 보이지 않고, 다른 화면으로 넘길 때 주문번호를 싣는다', () => {
    const numbered = renderToStaticMarkup(<OrdersSection data={orderData({
      orderNumber: '2026102710000042', status: 'confirmed', shipments: [shipmentFixture({ orderId: ORDER_ID, status: 'ready', carrier: null, carrierLabel: null, trackingNumber: null, trackingUrl: null, shippedAt: null })],
    })} />);
    expect(numbered).not.toContain(`title="${ORDER_ID}"`);
    expect(numbered).toContain('href="/admin/sales/dispatch?tab=ready&amp;query=2026102710000042"');
    expect(numbered).not.toContain(`query=${ORDER_ID}`);
    /* 번호가 없는 옛 주문만 내부 번호로 찾는다. */
    const legacy = renderToStaticMarkup(<OrdersSection data={orderData({ status: 'confirmed', shipments: [] })} />);
    expect(legacy).toContain(`href="/admin/sales/dispatch?tab=ready&amp;query=${ORDER_ID}"`);
  });

  it('결제수단 조건은 카드로 뭉뚱그리지 않고 사실대로 부른다', () => {
    const html = renderToStaticMarkup(<OrdersSection data={orderData()} />);
    expect(html).toContain('<option value="card">결제사 결제(카드·가상계좌·계좌이체)</option>');
    expect(html).toContain('<option value="bank_transfer">무통장 입금(직접 이체)</option>');
    expect(html).not.toContain('>카드</option>');
  });

  it('옛 형식 주소 안내는 무엇을 확인할지 말한다', () => {
    const html = renderToStaticMarkup(<OrdersSection data={orderData({ addressNeedsReview: true })} />);
    expect(html).toContain('이 주문의 주소는 옛 형식으로 저장돼 있어 저장된 그대로 보입니다. 발송 전에 우편번호와 연락처가 맞는지 확인해주세요.');
    expect(html).not.toContain('원본 기록');
  });

  it('목록 열 이름은 5-1 표의 이름을 쓴다(구매자·수령인·주문일시)', () => {
    const html = renderToStaticMarkup(<OrdersSection data={orderData()} />);
    expect(html).toContain('>구매자</th>');
    expect(html).toContain('>주문일시</th>');
    expect(html).not.toContain('>구매자명</th>');
    expect(html).toMatch(/<dt[^>]*>주문일시<\/dt>/);
    expect(html).not.toContain('주문 시각');
  });
});
