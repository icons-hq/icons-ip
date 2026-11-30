import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/app/admin/shipment-tracking-actions', () => ({ registerDuplicateShipmentTrackingAction: vi.fn() }));
import { ShipmentTrackingDuplicateForm } from './ShipmentTrackingDuplicateForm';

const carriers = [{ code: 'hanjin', label: '한진택배' }, { code: 'epost', label: '우체국택배' }];

describe('중복 확인 후 운송장 등록 양식 (SHP-030)', () => {
  it('발송 대기 행에서 거절된 번호는 고정하고 [중복 확인 후 등록] 버튼만 둔다', () => {
    const html = renderToStaticMarkup(<ShipmentTrackingDuplicateForm compact shipmentId="s" reference="2026111830000001" carriers={carriers}
      fixed={{ carrier: 'hanjin', trackingNumber: '100000000001' }} />);
    expect(html).toContain('aria-label="배송 건 2026111830000001 중복 확인 후 운송장 등록"');
    /* 숫자 끝소리로 조사를 고른다('은(는)'처럼 둘 다 적지 않는다). */
    expect(html).toContain('한진택배 100000000001은 다른 주문이 쓰는 번호입니다');
    expect(html).not.toContain('은(는)');
    expect(html).not.toContain('택배사 선택');
    /* 사유 칸을 없앴다(2026-11-27). 같은 상자로 확인했다는 뜻은 이 버튼을 누르는 일과 확인창이 전한다. */
    expect(html).toContain('창고에 같은 상자로 확인했으면 등록합니다.');
    expect(html).not.toContain('사유'); expect(html).not.toContain('<textarea');
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*>중복 확인 후 등록<\/button>/);
  });
  it('주문 상세에서는 택배사·운송장번호를 함께 받는다', () => {
    const html = renderToStaticMarkup(<ShipmentTrackingDuplicateForm shipmentId="s" reference="r" carriers={carriers} defaultCarrier="epost" />);
    expect(html).toContain('<option value="epost" selected="">우체국택배</option>');
    expect(html).toContain('창고에 같은 상자로 확인한 경우에만 씁니다');
    expect(html).toContain('>택배사</label>'); expect(html).toContain('>운송장번호</label>');
    expect(html).not.toContain('사유'); expect(html).not.toContain('<textarea');
  });
});
