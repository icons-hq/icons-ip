import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ClaimActionPanel, type ClaimActionPanelProps } from './ClaimActionPanel';
vi.mock('@/app/admin/claim-actions', () => ({ decideOrderClaimAction: vi.fn(), recordOrderClaimCollectionAction: vi.fn(), recordOrderClaimOriginCollectionAction: vi.fn(), recordOrderClaimRefundAction: vi.fn(), readOrderClaimApprovalAmountAction: vi.fn(), planClaimDefectiveStockAction: vi.fn(), planExchangeDefectiveStockAction: vi.fn(), retryClaimDefectiveStockAction: vi.fn() }));
const base: ClaimActionPanelProps = { claimId: '10000000-0000-4000-8000-000000000001', claimType: 'cancel', orderId: '10000000-0000-4000-8000-000000000002', stage: 'requested', paymentProvider: null, recordedRefundMethod: null, heldFrom: null, cancellationForm: null, refundLedgerOpen: false, refundFiled: false, refundCompleted: false, collectionPolicy: 'origin', collectionComplete: true, collections: [] };
describe('claim collection guidance', () => {
  it('철회 이후에는 수거 재개 안내와 처리 폼을 보여주지 않는다', () => {
    const html = renderToStaticMarkup(<ClaimActionPanel {...base} claimType="return" stage="withdrawn" />);
    expect(html).toContain('요청 철회로 처리가 종료'); expect(html).not.toContain('수거를 승인하면'); expect(html).not.toContain('<form');
  });
  it('철회된 반품은 환불 읽기 내역을 유지하되 접수 양식·복사·환불 조작을 모두 닫는다', () => {
    const html = renderToStaticMarkup(<ClaimActionPanel {...base} claimType="return" stage="withdrawn"
      cancellationForm="폐기된 요청의 결제 취소 본문" refundLedgerOpen refundFiled
      returnRefundSummary={<p>기존 환불 원장 읽기</p>} />);
    expect(html).toContain('기존 환불 원장 읽기');
    expect(html).not.toContain('폐기된 요청의 결제 취소 본문');
    expect(html).not.toContain('양식 복사'); expect(html).not.toContain('결제사 취소 접수 양식');
    expect(html).not.toContain('<form');
  });
  /* QA2 S-T13b-03: 철회된 반품도 자동 회수 접수의 결과(수거 취소됨 · 요청 철회)를 회수 단계에 남긴다. 처리 양식은 없다. */
  it('철회된 반품은 자동 회수 접수 결과를 읽기로 보인다', () => {
    const pickup = { pickupId: '30000000-0000-4000-8000-000000000001', state: 'canceled' as const, carrier: 'hanjin', carrierLabel: '한진택배', trackingNumber: null,
      requestedAt: '2026-11-12T00:00:00.000Z', attempts: 1, autoAttempts: 1, maxAttempts: 5, lastErrorCode: null, nextAttemptAt: null, inProgress: false,
      cancelReason: 'withdrawn', canceledAt: '2026-11-12T01:00:00.000Z' };
    const collections = [{ shipmentId: '20000000-0000-4000-8000-000000000001', originId: 'o1', originName: 'TEST 김포', returnAddress: '김포 반송지', items: [],
      collectedAt: null, collectedBy: null, collectorName: null, evidence: null, bundles: [{ bundleId: '40000000-0000-4000-8000-000000000001', returnAddressId: null,
        returnName: '', returnAddress: '김포 반송지', returnPhone: '', items: [], collectedAt: null, collectorName: null, evidence: null, receivedOn: null, pickup }] }];
    const html = renderToStaticMarkup(<ClaimActionPanel {...base} claimType="return" stage="withdrawn" collections={collections} />);
    expect(html).toContain('철회된 요청의 회수 처리는 종료됐습니다.');
    expect(html).toContain('data-claim-withdrawn-pickups');
    expect(html).toMatch(/TEST 김포.*수거 취소됨.*· 요청 철회/);
    expect(html).not.toContain('<form');
    expect(html).not.toContain('회수 다시 접수');
  });
  it('does not report a physical collection for a pre-shipment cancellation', () => {
    const html = renderToStaticMarkup(<ClaimActionPanel {...base} />);
    expect(html).toContain('상품 회수가 필요하지 않은 취소');
    expect(html).not.toContain('출고지별 회수 확인');
    expect(html).not.toContain('모든 출고지의 회수를 확인했습니다');
    /* 결제 전 주문은 환불할 돈이 없다 — 승인하면 주문만 취소한다고 버튼이 말한다. */
    expect(html).toContain('승인하고 주문 취소');
  });
  it('keeps historical cancellation collection gates visible when recovery remains incomplete', () => {
    const html = renderToStaticMarkup(<ClaimActionPanel {...base} stage="processing" collectionComplete={false} />);
    expect(html).toContain('출고지별 회수 확인');
    expect(html).not.toContain('상품 회수가 필요하지 않은 취소');
  });
  /* 1027T-033·T11b 리뷰: 회수 생략을 결정한 출고지는 회수가 끝난 것으로 보지만, 요청이 열려 있는 동안 늦게 도착한 입고를
     기록할 수 있다(재고 변화 없음). 나머지 출고지를 다 확인해 전체 회수가 끝난 뒤에도 그 칸의 양식이 남는다. */
  it('회수 생략 출고지의 늦은 입고 확인 양식은 전체 회수가 끝난 뒤에도 열린 단계에서 보인다', () => {
    const collections = [
      { shipmentId: '20000000-0000-4000-8000-000000000001', originId: 'o1', originName: 'TEST 김포', returnAddress: '김포 반송지', items: [],
        collectedAt: '2026-11-11T00:00:00.000Z', collectedBy: null, collectorName: null, evidence: '김포 입고', receivedOn: '2026-11-11', collectionWaived: false },
      { shipmentId: '20000000-0000-4000-8000-000000000002', originId: 'o2', originName: 'TEST 남양주', returnAddress: '남양주 반송지', items: [],
        collectedAt: null, collectedBy: null, collectorName: null, evidence: null, receivedOn: null, collectionWaived: true },
    ];
    const open = renderToStaticMarkup(<ClaimActionPanel {...base} claimType="exchange" stage="collected" collectionComplete collections={collections} />);
    expect(open).toContain('TEST 남양주 늦은 입고 확인');
    expect(open).toContain('회수 생략으로 결정한 출고지입니다.');
    expect(open).not.toContain('TEST 김포 회수 확인</button>');
    expect(open).toContain('실제 입고일 <span class="tabular-nums">2026. 11. 11.</span>');
    const closed = renderToStaticMarkup(<ClaimActionPanel {...base} claimType="exchange" stage="completed" collectionComplete collections={collections} />);
    expect(closed).not.toContain('늦은 입고 확인');
  });

  /* S36-040: 한 배송 건 안에서 상품별 반품지가 갈리면 회수 칸이 반품지별 묶음으로 나뉘고, 묶음마다 입고를 확인한다. */
  it('반품지가 갈린 배송 건은 반품지별 묶음과 묶음 키 확인 양식을 보인다', () => {
    const bundle = { returnAddressId: null, returnName: '', returnPhone: '', collectorName: null, evidence: null, receivedOn: null };
    const collections = [{ shipmentId: '20000000-0000-4000-8000-000000000003', originId: 'o1', originName: 'TEST 김포', returnAddress: '김포 반송지 / 서울 반품로 1',
      items: [], collectedAt: null, collectedBy: null, collectorName: null, evidence: null, receivedOn: null, collectionWaived: false,
      bundles: [
        { ...bundle, bundleId: '30000000-0000-4000-8000-000000000001', returnAddress: '김포 반송지', items: [{ orderItemId: 'i2', name: '출고지 굿즈', qty: 1 }],
          collectedAt: '2026-11-12T00:00:00.000Z', collectorName: '운영자', evidence: '김포 입고', receivedOn: '2026-11-12' },
        { ...bundle, bundleId: '30000000-0000-4000-8000-000000000002', returnAddressId: 'r1', returnName: '서울 반품지', returnAddress: '서울 반품로 1', returnPhone: '02-1234-5678',
          items: [{ orderItemId: 'i1', name: '서울 굿즈', qty: 1 }], collectedAt: null },
      ] }];
    const html = renderToStaticMarkup(<ClaimActionPanel {...base} claimType="return" stage="collecting" collectionComplete={false} collections={collections} />);
    expect(html).toContain('반품지 2곳으로 나눠 회수합니다');
    expect(html).toContain('일부 입고 1/2');
    expect(html).toContain('반품지 1/2 · 출고지 반품 주소');
    expect(html).toContain('반품지 2/2 · 서울 반품지');
    expect(html).toContain('서울 반품로 1 · 02-1234-5678');
    expect(html).toContain('name="bundleId" value="30000000-0000-4000-8000-000000000002"');
    expect(html).not.toContain('value="30000000-0000-4000-8000-000000000001"');
    expect(html).toContain('서울 반품지 회수 확인</button>');
  });

  /* 옛 방식 회수는 근거 열이 없어 적은 글이 감사 기록에만 남았고 어디서도 다시 볼 수 없었다. 그래서 칸을 뺐다(2026-11-30). */
  it('레거시 회수 입고 확인은 실제 입고일만 받고 근거 칸은 두지 않는다', () => {
    const html = renderToStaticMarkup(<ClaimActionPanel {...base} claimType="return" stage="collecting" collectionPolicy="legacy" collectionComplete={false} />);
    expect(html).toMatch(/name="receivedOn"[^>]*type="date"|type="date"[^>]*name="receivedOn"/);
    expect(html).toContain('반송 상품 입고 확인');
    expect(html).not.toContain('회수 확인 근거');
    expect(html).not.toContain('감사 기록');
    expect(html).not.toMatch(/name="evidence"/);
  });

  it('does not call an empty pre-approval collection complete', () => {
    const html = renderToStaticMarkup(<ClaimActionPanel {...base} claimType="return" />);
    expect(html).not.toContain('모든 출고지의 회수를 확인했습니다');
    expect(html).toContain('수거를 승인하면 출고지별');
  });
});
