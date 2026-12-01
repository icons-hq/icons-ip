import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { CartItem } from '@/lib/cart';
import type { Good } from '@/lib/data';
import type { AddressGoodsSalesQuote } from '@/lib/shipping-regions';
import { EMPTY_CHECKOUT_ADDRESS_PREFILL, type CheckoutAddressPrefill } from '@/lib/address-book';
import type { UserCouponSummary } from '@/lib/coupons';
import type { CartCouponState } from '@/lib/coupons.server';
import { Checkout, checkoutMethodAvailable, checkoutSubcopy, checkoutSubmitCaption } from './Checkout';
import type { CheckoutDraft } from '@/lib/checkout-draft';
import { CHECKOUT_MINOR_CANCELLATION_NOTICE, type CheckoutClaimRestrictions } from '@/lib/checkout-acknowledgement';

const mocks = vi.hoisted(() => ({ items: [] as CartItem[], sales: null as AddressGoodsSalesQuote | null }));

vi.mock('@/components/shop/useShippingQuote', () => ({useShippingQuote: () => ({quote:mocks.sales?.shipping ?? null,sales:mocks.sales,loading:false,error:null,refresh:vi.fn()})}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock('@/app/checkout/actions', () => ({ placeOrderAction: vi.fn() }));
vi.mock('@/app/cart/coupon-actions', () => ({ applyCouponAction: vi.fn(), applyCouponCodeAction: vi.fn(), clearCouponAction: vi.fn() }));
vi.mock('@/app/my/addresses/actions', () => ({ saveAddressBookEntryAction: vi.fn() }));
vi.mock('@/components/checkout/PostcodeField', () => ({
  PostcodeField: () => <div data-postcode-field />,
}));
vi.mock('@/components/shell/CartProvider', () => ({
  useReleaseUnpaidCartOrders: () => true,
  useCart: () => ({
    items: mocks.items,
    ready: true,
    mode: 'server' as const,
    pending: false,
    error: null,
    refresh: vi.fn(),
  }),
}));

const goods: Good[] = [
  {
    id: 'g13',
    name: '홍실 아크릴 블록',
    ip: 'hong-sil-quest',
    price: 12000,
    badge: null,
    stock: 'ok',
    stockQty: 20,
    options: [{id:'00000000-0000-4000-8000-000000000001',name:'기본 옵션',price:12000,stockQty:20,code:'G13',isDefault:true,attributes:{}}],
    img: 'none',
  },
  {
    id: 'g14',
    name: '홍실 한정 피규어',
    ip: 'hong-sil-quest',
    price: 30000,
    badge: null,
    stock: 'ok',
    stockQty: 5,
    options: [{id:'00000000-0000-4000-8000-000000000001',name:'기본 옵션',price:30000,stockQty:5,code:'G14',isDefault:true,attributes:{}}],
    img: 'none',
    allowBankTransfer: false,
  },
  /* D5② 랜덤 판매 — 카탈로그가 옵션을 기본 옵션 키 하나('랜덤')로 접은 모양. */
  {
    id: 'g15', name: '랜덤 포토카드', ip: 'hong-sil-quest', price: 5000, badge: null, stock: 'ok', stockQty: 6, optionSaleMode: 'random',
    options: [{id:'00000000-0000-4000-8000-000000000015',name:'랜덤',price:5000,stockQty:6,code:'',isDefault:true,attributes:{},orderMaxQty:null,memberMaxQty:null}],
    img: 'none',
  },
  /* 원장 재작업 후속 7: 판매기간이 끝난 굿즈(카탈로그 판정 ended). */
  {
    id: 'g17', name: '판매 끝난 스티커', ip: 'hong-sil-quest', price: 5000, badge: null, stock: 'ok', stockQty: 9,
    options: [{id:'00000000-0000-4000-8000-000000000018',name:'기본 옵션',price:5000,stockQty:9,code:'G17',isDefault:true,attributes:{}}],
    img: 'none',
    salePeriod: { startsAt: '2026-01-01T00:00:00Z', endsAt: '2026-02-01T00:00:00Z', state: 'ended', calculatedAt: '2026-03-01T00:00:00Z', nextChangeAt: null },
  },
  /* D7② 옵션별 구매 제한. */
  {
    id: 'g16', name: '아크릴 키링', ip: 'hong-sil-quest', price: 7000, badge: null, stock: 'ok', stockQty: 9,
    options: [{id:'00000000-0000-4000-8000-000000000016',name:'파랑',price:7000,stockQty:9,code:'BLUE',isDefault:true,attributes:{},orderMaxQty:2,memberMaxQty:3},
      {id:'00000000-0000-4000-8000-000000000017',name:'빨강',price:7000,stockQty:9,code:'RED',isDefault:false,attributes:{}}],
    img: 'none',
  },
];

function render({
  paymentAvailable,
  bankTransferAvailable,
  items = [{ goodId: 'g13', variantId: '00000000-0000-4000-8000-000000000001', qty: 1 }],
  resumeOrderId = null,
  paymentFailCode = null,
  quote = {},
  addressPrefill = EMPTY_CHECKOUT_ADDRESS_PREFILL,
  couponState = { selectedUserCouponId: null, coupons: [] },
  acknowledged = true,
  claimRestrictions,
  virtualAccountEnabled = false,
  paymentPaused,
}: {
  paymentPaused?: boolean;
  virtualAccountEnabled?: boolean;
  acknowledged?: boolean;
  claimRestrictions?: CheckoutClaimRestrictions | null;
  addressPrefill?: CheckoutAddressPrefill;
  couponState?: CartCouponState;
  paymentAvailable: boolean;
  bankTransferAvailable: boolean;
  items?: CartItem[];
  resumeOrderId?: string | null;
  paymentFailCode?: string | null;
  quote?: Partial<AddressGoodsSalesQuote> | null;
}) {
  mocks.items = items;
  const lines = items.map(item => ({ ...item, regularPrice: goods.find(good => good.id === item.goodId)?.price ?? 0,
    effectivePrice: goods.find(good => good.id === item.goodId)?.price ?? 0, pricePeriodId: null, startsAt: null, endsAt: null, available: true }));
  mocks.sales = quote === null ? null : {
    calculatedAt: '2026-09-10T00:00:00Z', subtotal: lines.reduce((sum, line) => sum + line.effectivePrice * line.qty, 0), lines,
    goods: items.map(item => ({ goodId: item.goodId, qty: item.qty, orderQuantityLimitEnabled: false, minOrderQty: null, maxOrderQty: null,
      memberPurchaseLimitEnabled: false, memberLifetimeQtyLimit: null, memberReservedQty: null, memberRemainingQty: null, reason: null })),
    shipping: { totalFee: 3000, groups: [], checkoutAllowed: true, finalTotalFee: 3000, destination: null, nextChangeAt: null },
    paymentMethods: { card: true, bankTransfer: !items.some(item => goods.find(good => good.id === item.goodId)?.allowBankTransfer === false) }, ...quote,
  };
  return renderToStaticMarkup(
    <Checkout
      catalog={{ goods, ips: [] }}
      addressPrefill={addressPrefill}
      paymentAvailable={paymentAvailable}
      bankTransferAvailable={bankTransferAvailable}
      resumeOrderId={resumeOrderId}
      appliedCoupon={couponState.coupons.find(held => held.id === couponState.selectedUserCouponId) ?? null}
      couponState={couponState}
      paymentFailCode={paymentFailCode}
      claimRestrictions={claimRestrictions}
      virtualAccountEnabled={virtualAccountEnabled}
      initialAcknowledged={acknowledged}
      paymentPaused={paymentPaused}
    />,
  );
}

/* React SSR은 속성 순서를 보존하지 않으므로 태그를 통째로 뽑아 검사한다. */
function methodRadio(html: string, value: 'card' | 'bank_transfer'): string {
  const tag = html.match(new RegExp(`<input[^>]*value="${value}"[^>]*>`))?.[0];
  if (!tag) throw new Error(`결제수단 라디오(${value})가 렌더되지 않았다`);
  return tag;
}

it.each(['coupon_first_purchase_reserved', 'coupon_first_purchase_pending'])('견적에서 첫구매 주문이 차단돼도 내 주문 링크를 제공한다: %s', (reason) => {
  const html = render({ paymentAvailable: true, bankTransferAvailable: true, quote: { coupon: {
    userCouponId: '00000000-0000-4000-8000-000000000099', couponCode: 'FIRST', eligibleSubtotal: 12000, discount: 0, reason,
  } } });
  /* DB가 결제 대기 주문 때문이라고 알린 쿠폰 막힘은 진행 중인 주문 목록으로 잇는다(#540, 무통장 입금 대기 포함). */
  expect(html).toContain('href="/orders?pending=1"');
  /* 결제 대기 주문 취소(ADR-0030)는 그 주문을 실제로 찾았을 때만 보인다 — 정적 렌더에서는 아직 읽지 않았다. 화면을 열기만
     해서는 다른 탭 결제를 끊지 않는다. */
  expect(html).not.toContain('결제 대기 주문 취소하고 계속');
});

function submitButton(html: string): string {
  const tag = html.match(/<button[^>]*checkout-submit[^>]*>/)?.[0];
  if (!tag) throw new Error('제출 버튼이 렌더되지 않았다');
  return tag;
}

/* submit 가드와 제출 버튼 disabled가 공유하는 판정. 여기가 어긋나면 "버튼은
   활성인데 눌러도 아무 일도 없는" 화면이 된다. */
describe('checkoutMethodAvailable', () => {
  it('카드 게이트가 닫혀도 무통장이 열려 있으면 무통장 제출을 허용한다', () => {
    const gates = { card: false, bankTransfer: true };

    expect(checkoutMethodAvailable('bank_transfer', gates)).toBe(true);
    expect(checkoutMethodAvailable('card', gates)).toBe(false);
  });

  it('무통장이 닫힌 구성에서는 카드만 허용한다', () => {
    const gates = { card: true, bankTransfer: false };

    expect(checkoutMethodAvailable('card', gates)).toBe(true);
    expect(checkoutMethodAvailable('bank_transfer', gates)).toBe(false);
  });
});

describe('Checkout 토스 가상계좌 안내(ADR-0049)', () => {
  it('가상계좌가 열려 있으면 카드 선택지가 같은 결제창의 무통장입금과 구매안전 안내를 말한다', () => {
    const html = render({ paymentAvailable: true, bankTransferAvailable: false, virtualAccountEnabled: true });
    expect(html).toContain('카드·간편결제·계좌이체·무통장입금(가상계좌)');
    expect(html).toContain('입금 기한까지 재고를 잡아 둬요');
    expect(html).toContain('구매안전(에스크로) 서비스');
  });

  it('가상계좌가 닫혀 있으면 기존 문구 그대로다', () => {
    const html = render({ paymentAvailable: true, bankTransferAvailable: false });
    expect(html).toContain('<strong>신용·체크카드</strong>');
    expect(html).toContain('재고 선점 15분');
    expect(html).not.toContain('가상계좌');
    expect(html).not.toContain('에스크로');
  });
});

describe('Checkout 결제수단 게이트', () => {
  it('주문서 줄에 상품 유형을 그리지 않고, 판매가 끝난 상품만 판매 종료를 보인다', () => {
    const html = render({ paymentAvailable: true, bankTransferAvailable: true });
    expect(html).not.toContain('아크릴</span>');
    expect(html).not.toContain('판매 종료');
    const ended = render({ paymentAvailable: true, bankTransferAvailable: true, items: [{ goodId: 'g-gone', variantId: 'v-gone', qty: 1 }], quote: null });
    expect(ended).toContain('엑스스퀘어 · 판매 종료');
  });
  it('배송비가 확정되지 않으면 확정 결제 금액을 제시하거나 주문을 허용하지 않는다', () => {
    const html = render({ paymentAvailable: true, bankTransferAvailable: true, quote: { shipping: {
      totalFee: 3000, groups: [], checkoutAllowed: false, finalTotalFee: null, destination: null, nextChangeAt: null,
    } } });
    expect(html).toContain('배송지 확인 후 확정');
    expect(html).not.toContain('₩15,000');
    expect(submitButton(html)).toContain('disabled');
  });
  it('다른 화면의 새 쿠폰을 갱신된 주문서 확인 없이 소비하지 않는다', () => {
    const html = render({ paymentAvailable: true, bankTransferAvailable: true, quote: { coupon: {
      userCouponId: '11111111-1111-4111-8111-111111111111', couponCode: 'CHANGED',
      discount: 1000, eligibleSubtotal: 12000, reason: null,
    } } });
    expect(html).toContain('다른 화면에서 선택한 쿠폰이 변경되었습니다');
    expect(submitButton(html)).toContain('disabled');
  });
  it('상품이 무통장 전용이면 카드 PG가 열려 있어도 서버 견적의 무통장을 선택한다', () => {
    const html = render({ paymentAvailable: true, bankTransferAvailable: true, quote: { paymentMethods: { card: false, bankTransfer: true } } });
    expect(methodRadio(html, 'card')).toContain('disabled');
    expect(methodRadio(html, 'bank_transfer')).toContain('checked');
    expect(submitButton(html)).not.toContain('disabled');
  });

  it('구매 한도 위반과 견적 미확인 상태에서는 주문을 제출할 수 없다', () => {
    const html = render({ paymentAvailable: true, bankTransferAvailable: true, quote: { goods: [{
      goodId: 'g13', qty: 1, orderQuantityLimitEnabled: true, minOrderQty: 2, maxOrderQty: 3,
      memberPurchaseLimitEnabled: false, memberLifetimeQtyLimit: null, memberReservedQty: null, memberRemainingQty: null, reason: 'order_quantity_below_minimum',
    }] } });
    expect(html).toContain('최소 구매 수량보다 적어요');
    expect(submitButton(html)).toContain('disabled');
    expect(submitButton(render({ paymentAvailable: true, bankTransferAvailable: true, quote: null }))).toContain('disabled');
  });
  /* DB 트리거가 1,000원 미만 결제 대기 주문을 거절한다. 제출 뒤 "잠시 후 다시 시도"로
     보이면 고객은 같은 실패를 반복한다(AMT-7). */
  it('상품 금액과 배송비 합이 최소 결제 금액 미만이면 제출 전에 사유를 안내하고 막는다', () => {
    const free = { totalFee: 0, groups: [], checkoutAllowed: true, finalTotalFee: 0, destination: null, nextChangeAt: null };
    const below = render({ paymentAvailable: true, bankTransferAvailable: true, quote: { subtotal: 900, shipping: free } });
    expect(below).toContain('최소 결제 금액(₩1,000)보다 적어');
    expect(submitButton(below)).toContain('disabled');

    const atMinimum = render({ paymentAvailable: true, bankTransferAvailable: true, quote: { subtotal: 1000, shipping: free } });
    expect(atMinimum).not.toContain('최소 결제 금액');
  });
  it('카드 OFF·무통장 ON이면 무통장이 선택된 채 제출 버튼이 살아 있다', () => {
    const html = render({ paymentAvailable: false, bankTransferAvailable: true });

    expect(methodRadio(html, 'bank_transfer')).toContain('checked');
    expect(methodRadio(html, 'bank_transfer')).not.toContain('disabled');
    expect(methodRadio(html, 'card')).toContain('disabled');
    expect(html).toContain('주문하고 입금 안내 받기');
    expect(submitButton(html)).not.toContain('disabled');
    expect(html).not.toContain('선택한 결제수단을 지금은 쓸 수 없어요');
  });

  it('카드 ON·무통장 OFF이면 카드로 시작하고 무통장 라디오만 잠근다', () => {
    const html = render({ paymentAvailable: true, bankTransferAvailable: false });

    expect(methodRadio(html, 'card')).toContain('checked');
    expect(methodRadio(html, 'card')).not.toContain('disabled');
    expect(methodRadio(html, 'bank_transfer')).toContain('disabled');
    expect(html).toContain('지금은 무통장 입금을 받지 않습니다.');
    expect(html).toContain('결제하기');
    expect(submitButton(html)).not.toContain('disabled');
  });

  it('무통장 차단 상품이 담기면 무통장 라디오와 제출을 함께 막는다', () => {
    const html = render({
      paymentAvailable: false,
      bankTransferAvailable: true,
      items: [{ goodId: 'g13', variantId: '00000000-0000-4000-8000-000000000001', qty: 1 }, { goodId: 'g14', variantId: '00000000-0000-4000-8000-000000000001', qty: 1 }],
    });

    expect(methodRadio(html, 'bank_transfer')).toContain('disabled');
    expect(html).toContain('이 주문에는 무통장을 쓸 수 없는 상품이 있어요.');
    expect(html).toContain('선택한 결제수단을 지금은 쓸 수 없어요');
    expect(submitButton(html)).toContain('disabled');
  });

  it('두 게이트가 모두 닫히면 제출 버튼도 잠긴다', () => {
    const html = render({ paymentAvailable: false, bankTransferAvailable: false });

    expect(methodRadio(html, 'card')).toContain('disabled');
    expect(methodRadio(html, 'bank_transfer')).toContain('disabled');
    expect(html).toContain('선택한 결제수단을 지금은 쓸 수 없어요');
    expect(submitButton(html)).toContain('disabled');
  });
});

describe('Checkout 결제 실패 복귀 안내', () => {
  it('failUrl 복귀 시 검증된 코드는 우리 문구로 안내한다', () => {
    const html = render({
      paymentAvailable: true,
      bankTransferAvailable: true,
      paymentFailCode: 'PAY_PROCESS_CANCELED',
    });

    expect(html).toContain('결제를 직접 취소하셨어요');
  });

  it('미지 코드는 provider 문자열 노출 없이 공통 문구로 덮는다', () => {
    const html = render({
      paymentAvailable: true,
      bankTransferAvailable: true,
      paymentFailCode: 'SOME_UNKNOWN_CODE',
    });

    expect(html).toContain('결제가 완료되지 않았어요');
    expect(html).not.toContain('SOME_UNKNOWN_CODE');
  });

  it('카트가 비어도(주문 이관 후) 재개 화면에서 같은 안내가 선다', () => {
    const html = render({
      paymentAvailable: true,
      bankTransferAvailable: true,
      items: [],
      resumeOrderId: '20000000-0000-4000-8000-000000000388',
      paymentFailCode: 'REJECT_CARD_COMPANY',
    });

    expect(html).toContain('진행 중인 주문이 있어요');
    expect(html).toContain('카드사가 결제를 거절했어요');
    expect(html).toContain('/checkout/20000000-0000-4000-8000-000000000388');
  });
});

/* 주소록(L7 · MY-11) · 배송지 미리 채우기 정정(10/14 S6a) · 국내 커머스 관행 맞추기 P1(11/24): 미리 채운 배송지는 요약 카드 +
   [변경](배송지 선택 시트)이고, 무엇으로 채웠는지 사실대로 안내한다. 주소록에 없는 배송지는 체크 하나로 저장한다(기본 꺼짐). */
describe('Checkout 배송지 미리 채우기·주소록', () => {
  const home = {
    id: '7a570000-0000-4000-8000-000000000001', label: '집', recipientName: '홍길동', phone: '01012345678',
    postalCode: '04524', address1: '서울 중구 세종대로 110', address2: '101동', isDefault: true,
  };
  const office = { ...home, id: '7a570000-0000-4000-8000-000000000002', label: '회사', address1: '서울 강남구 테헤란로 152', address2: null, isDefault: false };

  it('주소록의 기본 배송지로 채우면 요약 카드와 [변경]만 보이고 그 사실을 안내한다', () => {
    const html = render({ paymentAvailable: true, bankTransferAvailable: true, addressPrefill: {
      address: { recipientName: '홍길동', phone: '01012345678', postalCode: '04524', address1: '서울 중구 세종대로 110', address2: '101동', deliveryNote: '' },
      source: 'address_book', book: [home, office],
    } });

    expect(html).toContain('주소록의 기본 배송지를 불러왔어요. 주문 전 한 번 더 확인해주세요.');
    expect(html).not.toContain('최근 결제한 주문의 배송지를 불러왔어요');
    expect(html).toContain('<strong>홍길동</strong><span class="checkout-address-summary__label">집</span><span class="checkout-address-badge">기본 배송지</span>');
    expect(html).toContain('010-1234-5678');
    expect(html).toContain('(04524) 서울 중구 세종대로 110 101동');
    expect(html).toMatch(/<button aria-haspopup="dialog" aria-label="배송지 변경"[^>]*>변경<\/button>/);
    /* 늘 펼친 입력 칸·네이티브 select 는 없다 — 고르기는 [변경] 시트가 한다. */
    expect(html).not.toContain('id="checkout-recipientName"');
    expect(html).not.toContain('<select id="checkout-address-book"');
    /* 이미 주소록에 있는 배송지라 다시 저장하자고 하지 않는다. 배송 메모는 요약 아래에 둔다. */
    expect(html).not.toContain('이 배송지를 주소록에 저장');
    expect(html).toContain('id="checkout-deliveryNote"');
  });

  it('주소록이 비면 결제를 마친 직전 주문의 배송지를 요약으로 보이고 저장 체크(꺼짐)를 둔다', () => {
    const html = render({ paymentAvailable: true, bankTransferAvailable: true, addressPrefill: {
      address: { recipientName: '김팬', phone: '01099998888', postalCode: '06236', address1: '서울 강남구 테헤란로 152', address2: '', deliveryNote: '문 앞' },
      source: 'recent_order', book: [],
    } });

    expect(html).toContain('최근 결제한 주문의 배송지를 불러왔어요. 주문 전 한 번 더 확인해주세요.');
    expect(html).toContain('<strong>김팬</strong>');
    expect(html).toContain('이 배송지를 주소록에 저장');
    expect(html.match(/<input[^>]*id="checkout-address-save"[^>]*>/)?.[0]).not.toContain('checked');
    expect(html).toMatch(/<input[^>]*id="checkout-deliveryNote"[^>]*value="문 앞"/);
  });

  it('채울 배송지가 없으면 기존 안내와 입력 칸이고, 주소록을 읽지 못했으면 주소록 UI 가 없다', () => {
    const html = render({ paymentAvailable: true, bankTransferAvailable: true });

    expect(html).toContain('수령에 필요한 정보만 주문에 안전하게 저장합니다.');
    expect(html).not.toContain('불러왔어요');
    expect(html).not.toContain('주소록에 저장');
    expect(html).not.toContain('주소록에서 선택');
    expect(html).toContain('id="checkout-recipientName"');
    /* 주소 칸 자체(잠금·다시 검색)는 PostcodeField 시험이 본다 — 여기서는 우편번호 부품 자리만 확인한다. */
    expect(html).toContain('data-postcode-field');
  });
});

describe('Checkout 랜덤 판매·옵션별 구매 제한 품목 줄', () => {
  it('랜덤 판매 상품은 옵션명을 랜덤으로 보인다', () => {
    const html = render({ paymentAvailable: true, bankTransferAvailable: true, items: [{ goodId: 'g15', variantId: '00000000-0000-4000-8000-000000000015', qty: 2 }] });
    expect(html).toContain('<span>랜덤</span>');
  });

  it('견적이 옵션 한도 위반을 알리면 품목 줄에 확정 카피를 보이고 제출을 막는다', () => {
    const item = { goodId: 'g16', variantId: '00000000-0000-4000-8000-000000000016', qty: 3 };
    const html = render({ paymentAvailable: true, bankTransferAvailable: true, items: [item], quote: { lines: [{ ...item, regularPrice: 7000, effectivePrice: 7000,
      pricePeriodId: null, startsAt: null, endsAt: null, available: true,
      optionLimit: { orderMaxQty: 2, memberMaxQty: 3, memberReservedQty: null, memberRemainingQty: null, reason: 'option_order_limit_exceeded' } }] } });
    expect(html).toContain('&#x27;파랑&#x27;은 한 번에 2개까지 주문할 수 있습니다.');
    expect(html).toContain('한 번에 주문할 수 있는 수량이 정해진 옵션이 있어요.');
    expect(submitButton(html)).toContain('disabled');
  });
});

/* R25(D3①): 운영 주문서에서도 장바구니와 같은 선택 상태(cart_coupon_selections)로 쿠폰을 고르고 코드를 넣는다. */
describe('Checkout 쿠폰', () => {
  const fix5k: UserCouponSummary = {
    id: '11111111-1111-4111-8111-111111111111', status: 'active', issuedAt: '2026-08-30T00:00:00Z', expiresAt: null, usedAt: null,
    coupon: { code: 'CPNFIX5K', name: '5천원 할인', discountType: 'fixed', discountValue: 5000, maxDiscountAmount: null, minSubtotal: 0, endsAt: null, gradeBenefit: null },
  };

  it('쿠폰을 고르지 않아도 할인 행과 보유 쿠폰 선택·코드 입력을 보인다', () => {
    const html = render({ paymentAvailable: true, bankTransferAvailable: true, couponState: { selectedUserCouponId: null, coupons: [fix5k] } });
    expect(html).toMatch(/<dt>쿠폰 할인<\/dt><dd>−₩0<\/dd>/);
    expect(html).toContain('id="checkout-coupon-select"');
    expect(html).toContain(`<option value="${fix5k.id}">5천원 할인 · ₩5,000 할인</option>`);
    expect(html).toContain('id="checkout-coupon-code"');
    /* 주문서 전체가 주문 form 이다 — 쿠폰 칸이 form 을 중첩하지 않는다. */
    expect(html.match(/<form/g)).toHaveLength(1);
  });

  it('적용한 쿠폰은 할인 행에 이름과 서버 견적 할인액을 싣는다', () => {
    const html = render({ paymentAvailable: true, bankTransferAvailable: true, couponState: { selectedUserCouponId: fix5k.id, coupons: [fix5k] },
      quote: { coupon: { userCouponId: fix5k.id, couponCode: 'CPNFIX5K', eligibleSubtotal: 12000, discount: 5000, reason: null } } });
    expect(html).toMatch(/<dt>쿠폰 할인 \(5천원 할인\)<\/dt><dd>−₩5,000<\/dd>/);
    expect(html).toContain('적용 해제');
    expect(html).toContain('₩10,000');
  });

  it('보유 쿠폰이 없으면 안내와 코드 입력만 둔다', () => {
    const html = render({ paymentAvailable: true, bankTransferAvailable: true, couponState: { selectedUserCouponId: null, coupons: [] } });
    expect(html).toContain('사용할 수 있는 쿠폰이 없어요.');
    expect(html).toContain('id="checkout-coupon-code"');
  });

  it('보유 쿠폰을 불러오지 못했으면 없다고 하지 않고 그 사실을 알린다', () => {
    const html = render({ paymentAvailable: true, bankTransferAvailable: true, couponState: { selectedUserCouponId: null, coupons: [], unavailable: true } });
    expect(html).toContain('보유 쿠폰을 불러오지 못했습니다. 새로고침 후 다시 확인해주세요.');
    expect(html).not.toContain('사용할 수 있는 쿠폰이 없어요');
  });
});

/* R26·R27(D4①): 주문서도 배송 묶음을 택배사로 부르고, 묶음이 둘 이상이면 따로 계산되는 이유를 알린다. */
describe('Checkout 배송 묶음 이름', () => {
  const group = { originId: '00000000-0000-4000-8000-000000042201', originCode: 'gimpo', originName: '김포', policySubtotal: 12000, baseFee: 3000,
    freeThreshold: 50000, policyFee: 3000, individualFee: 0, totalFee: 3000, regionMode: 'legacy_base_only' as const, regionStatus: 'unconfigured' as const,
    regionalContractFee: null, regionalFee: 0, finalFee: 3000, policyId: null, policyVersion: null, ruleId: null, regionLabel: null,
    carrierCode: 'hanjin', carrierLabel: '한진택배', feeUnit: null, unitCount: 0, destinationPostalCode: null, matchedAddressPrefix: null };
  it('택배사가 다른 두 묶음은 각 택배사 이름과 이유 한 줄을 보인다', () => {
    const html = render({ paymentAvailable: true, bankTransferAvailable: true, quote: { shipping: { totalFee: 6000, finalTotalFee: 6000, checkoutAllowed: true,
      destination: null, nextChangeAt: null, groups: [group, { ...group, originId: '00000000-0000-4000-8000-000000042202', originCode: 'namyangju', originName: '남양주', carrierCode: 'epost', carrierLabel: '우체국택배' }] } } });
    expect(html).toContain('<h3>한진택배 배송</h3>');
    expect(html).toContain('<h3>우체국택배 배송</h3>');
    expect(html).toContain('택배사가 달라 배송비가 각각 계산됩니다.');
    expect(html).not.toContain('김포');
  });
  it('묶음이 하나면 이유 줄을 두지 않는다', () => {
    const html = render({ paymentAvailable: true, bankTransferAvailable: true, quote: { shipping: { totalFee: 3000, finalTotalFee: 3000, checkoutAllowed: true,
      destination: null, nextChangeAt: null, groups: [group] } } });
    expect(html).toContain('<h3>한진택배 배송</h3>');
    expect(html).not.toContain('배송비가 각각 계산됩니다');
  });
});

/* 주문서 초안(ADR-0030): 장바구니 선택 주문은 고른 줄만, 바로구매는 고른 굿즈만 주문서에 오른다. 장바구니 전체가 아니다. */
describe('Checkout 주문서 초안', () => {
  const VARIANT = '00000000-0000-4000-8000-000000000001';
  const draftOf = (overrides: Partial<CheckoutDraft> = {}): CheckoutDraft => ({ id: '00000000-0000-4000-8000-0000000000d1', source: 'selection',
    baseGoodId: null, expiresAt: '2026-11-12T10:00:00Z', stale: false, usedOrderId: null, lines: [{ goodId: 'g13', variantId: VARIANT, qty: 2 }], ...overrides });
  function renderDraft(draft: CheckoutDraft) {
    /* 계정 장바구니에는 고르지 않은 피규어도 있다. */
    mocks.items = [{ goodId: 'g13', variantId: VARIANT, qty: 2 }, { goodId: 'g14', variantId: VARIANT, qty: 1 }];
    const lines = draft.lines.map(item => ({ ...item, regularPrice: 12000, effectivePrice: 12000, pricePeriodId: null, startsAt: null, endsAt: null, available: true }));
    mocks.sales = { calculatedAt: '2026-09-10T00:00:00Z', subtotal: 24000, lines,
      goods: [{ goodId: 'g13', qty: 2, orderQuantityLimitEnabled: false, minOrderQty: null, maxOrderQty: null, memberPurchaseLimitEnabled: false,
        memberLifetimeQtyLimit: null, memberReservedQty: null, memberRemainingQty: null, reason: null }],
      shipping: { totalFee: 3000, groups: [], checkoutAllowed: true, finalTotalFee: 3000, destination: null, nextChangeAt: null },
      paymentMethods: { card: true, bankTransfer: true } };
    return renderToStaticMarkup(
      <Checkout catalog={{ goods, ips: [] }} addressPrefill={EMPTY_CHECKOUT_ADDRESS_PREFILL} paymentAvailable bankTransferAvailable
        resumeOrderId={null} appliedCoupon={null} couponState={{ selectedUserCouponId: null, coupons: [] }} draft={draft} initialAcknowledged />,
    );
  }

  it('선택 주문 초안이면 고른 줄만 보이고, 고르지 않은 상품은 장바구니에 남는다고 안내한다', () => {
    const html = renderDraft(draftOf());
    expect(html).toContain('홍실 아크릴 블록');
    expect(html).not.toContain('홍실 한정 피규어');
    expect(html).toContain(checkoutSubcopy('selection', 'card'));
    expect(html).toContain('<a class="checkout-back" href="/cart">← 장바구니 수정</a>');
    expect(submitButton(html)).not.toContain('disabled');
  });

  it('고른 줄이 바뀐 선택 초안은 제출을 막고 장바구니로 돌려보낸다', () => {
    const html = renderDraft(draftOf({ stale: true }));
    expect(html).toContain('장바구니에서 고른 상품의 수량이나 구성이 바뀌었어요.');
    expect(html).toContain('<a href="/cart">장바구니로 돌아가기</a>');
    expect(submitButton(html)).toContain('disabled');
  });

  it('바로구매 초안이면 장바구니 쿠폰 칸 대신 이 주문서 쿠폰 칸을 두고, 상품 상세로 돌아가게 한다', () => {
    const html = renderDraft(draftOf({ source: 'direct', baseGoodId: 'g13' }));
    expect(html).toContain(checkoutSubcopy('direct', 'card'));
    expect(html).toContain('id="direct-coupon-title"');
    expect(html).toContain('이 주문에만 쓸 쿠폰을 골라요. 장바구니에서 고른 쿠폰은 바뀌지 않아요.');
    expect(html).not.toContain('장바구니에서 고른 쿠폰이 이어져요');
    expect(html).toContain('<a class="checkout-back" href="/shop/g13">← 상품으로 돌아가기</a>');
    expect(html).not.toContain('홍실 한정 피규어');
  });

  it('장바구니 전체 주문서의 안내 문구는 그대로다', () => {
    expect(checkoutSubcopy(null, 'card')).toBe('결제하기를 누르면 바로 결제 화면이 열려요. 결제를 마치기 전까지 장바구니는 그대로예요.');
    expect(checkoutSubcopy(null, 'bank_transfer')).toBe('주문을 접수하면 입금 계좌와 기한을 안내해요. 접수한 상품은 장바구니에서 빠져요.');
    expect(checkoutSubmitCaption(null, 'card')).toBe('다음 화면에서 결제수단을 고르고 결제를 마쳐요. 결제가 끝나면 주문한 상품이 장바구니에서 빠져요.');
    expect(checkoutSubmitCaption(null, 'bank_transfer')).toBe('주문이 접수되면 입금 계좌와 기한을 안내해요. 접수한 상품은 장바구니에서 빠져요.');
    const html = render({ paymentAvailable: true, bankTransferAvailable: true });
    expect(html).toContain('<a class="checkout-back" href="/cart">← 장바구니 수정</a>');
  });
});

/* 1014-020 '너무 정보가 많아요'(결정 "주문서 안내 정리") — 국내 배송·배대지, 적립금 사용 기준, 결제수단 변경 안내만 한 줄 요약
   접기로 줄이고, 결제 전에 봐야 하는 주문 내용(품목·금액)·결제수단별 안내·결제 버튼 아래 안내·오류는 펼친 채 둔다. */
describe('Checkout 안내 정리', () => {
  const notes = (html: string) => [...html.matchAll(/<details class="checkout-note">([\s\S]*?)<\/details>/g)].map((match) => match[1]!);
  const outsideNotes = (html: string) => html.replace(/<details class="checkout-note">[\s\S]*?<\/details>/g, '');

  it('보조 설명 셋만 접힌 상태로 그리고 요약 한 줄을 보인다', () => {
    const html = render({ paymentAvailable: true, bankTransferAvailable: true });
    const folded = notes(html);
    expect(folded).toHaveLength(3);
    expect(html).not.toContain('<details class="checkout-note" open');
    expect(folded[0]).toContain('<summary>국내 배송·원화 결제만 제공해요</summary>');
    expect(folded[0]).toContain('국내 배송대행지 주소도 사용할 수 있으며, 이후 해외 운송은 고객이 별도로 진행합니다.');
    expect(folded[1]).toContain('<summary>적립금 사용 기준</summary>');
    expect(folded[1]).toContain('1원 단위로 상품 금액에 사용합니다. 배송비는 제외하며 쿠폰 적용 뒤 남은 금액에 적용됩니다.');
    expect(folded[2]).toContain('<summary>결제수단 변경 안내</summary>');
    expect(folded[2]).toContain('<p id="checkout-method-note">결제수단은 주문을 만들 때 고정됩니다. 바꾸려면 주문을 취소하고 다시 만들어야 해요.</p>');
    /* 접힌 설명도 결제수단 칸의 설명으로 읽힌다. */
    expect(html).toContain('aria-describedby="checkout-method-note"');
  });

  it('주문 내용·결제 금액·결제수단별 안내·결제 버튼 아래 안내는 접지 않는다', () => {
    const html = render({ paymentAvailable: true, bankTransferAvailable: true });
    const visible = outsideNotes(html);
    for (const text of ['주문 확인', '홍실 아크릴 블록', '상품 금액', '배송비', '결제 금액', '결제 후 바로 확정됩니다. 재고 선점 15분.',
      checkoutSubmitCaption(null, 'card'), checkoutSubcopy(null, 'card'), '쿠폰 할인', '적립금 잔액과 이 주문의 사용 조건을 확인합니다.']) {
      expect(visible, text).toContain(text);
    }
    expect(visible).toMatch(/<button[^>]*checkout-submit[^>]*>/);
  });
});

/* 결제 일시정지(관리자 비상 스위치, migration 20261201130000). */
it('결제 일시정지 중에는 안내를 보이고 결제 버튼을 잠근다 — 꺼지면 같은 화면이 다시 열린다', () => {
  const paused = render({ paymentAvailable: true, bankTransferAvailable: true, paymentPaused: true });
  expect(paused).toContain('지금은 결제를 잠시 멈췄어요. 잠시 뒤 다시 시도해 주세요.');
  expect(submitButton(paused)).toContain('disabled');
  const open = render({ paymentAvailable: true, bankTransferAvailable: true });
  expect(open).not.toContain('지금은 결제를 잠시 멈췄어요');
  expect(submitButton(open)).not.toContain('disabled');
});

/* QA1 S-D2-11: 주문서를 연 채 판매기간이 끝나면 '재고가 변경된 굿즈' 공통 안내만 두 번 보였다. */
it('판매기간이 끝난 상품은 그 상품과 이유를 한 번 말하고 주문을 잠근다', () => {
  const original = goods[0].salePeriod;
  goods[0].salePeriod = { startsAt: '2026-11-01T00:00:00.000Z', endsAt: '2026-11-11T00:00:00.000Z', state: 'ended', calculatedAt: '2026-11-12T00:00:00.000Z', nextChangeAt: null };
  try {
    const html = render({ paymentAvailable: true, bankTransferAvailable: true, quote: { lines: [{ goodId: 'g13', variantId: '00000000-0000-4000-8000-000000000001', qty: 1,
      regularPrice: 12000, effectivePrice: 12000, pricePeriodId: null, startsAt: null, endsAt: null, available: false }] } });
    expect(html).toContain('판매기간이 끝난 상품이 있어요: 홍실 아크릴 블록. 장바구니에서 이 상품을 빼고 다시 주문해주세요.');
    expect(html).not.toContain('현재 판매 상태나 재고가 변경된 상품이 있어요');
    expect(html).not.toContain('재고가 변경된 상품이 있어요. 장바구니에서 수량을 확인해주세요.');
    expect(html).toMatch(/<button class="btn btn-holo checkout-submit" disabled=""/);
  } finally {
    goods[0].salePeriod = original;
  }
});

describe('Checkout 판매기간이 끝난 상품이 섞인 주문서(원장 재작업 후속 7)', () => {
  it('결제 금액처럼 상품 금액·쿠폰·배송비 줄도 그 상품을 포함한 금액을 보이지 않는다', () => {
    const html = render({ paymentAvailable: true, bankTransferAvailable: true, items: [
      { goodId: 'g13', variantId: '00000000-0000-4000-8000-000000000001', qty: 1 },
      { goodId: 'g17', variantId: '00000000-0000-4000-8000-000000000018', qty: 1 },
    ] });
    const totals = html.match(/<dl class="checkout-totals">[\s\S]*?<\/dl>/)?.[0] ?? '';
    expect(totals).not.toBe('');
    /* 서버 견적 굿즈 금액 17,000원·배송비 3,000원은 끝난 굿즈를 포함한 값이다 — 어느 줄에도 금액으로 남지 않는다. */
    expect(totals).not.toContain('₩');
    expect(totals.match(/주문할 수 없는 상품을 뺀 뒤 표시/g)?.length).toBeGreaterThanOrEqual(1);
    expect(html).toContain('판매기간이 끝나 지금은 주문할 수 없어요');
    expect(submitButton(html)).toContain('disabled');
  });
  it('배송 묶음 안내의 배송비·무료까지 남은 금액도 그 상품을 뺀 뒤 표시한다', () => {
    const group = { originId: '00000000-0000-4000-8000-000000042201', originCode: 'gimpo', originName: '김포', policySubtotal: 17000, baseFee: 3000,
      freeThreshold: 50000, policyFee: 3000, individualFee: 0, totalFee: 3000, regionMode: 'legacy_base_only' as const, regionStatus: 'unconfigured' as const,
      regionalContractFee: null, regionalFee: 0, finalFee: 3000, policyId: null, policyVersion: null, ruleId: null, regionLabel: null,
      carrierCode: 'hanjin', carrierLabel: '한진택배', feeUnit: null, unitCount: 0, destinationPostalCode: null, matchedAddressPrefix: null };
    const shipping = { totalFee: 3000, finalTotalFee: 3000, checkoutAllowed: true, destination: null, nextChangeAt: null, groups: [group] };
    const ended = render({ paymentAvailable: true, bankTransferAvailable: true, quote: { shipping }, items: [
      { goodId: 'g13', variantId: '00000000-0000-4000-8000-000000000001', qty: 1 },
      { goodId: 'g17', variantId: '00000000-0000-4000-8000-000000000018', qty: 1 },
    ] });
    const section = ended.match(/<section class="wc-shipping-group"[\s\S]*?<\/section>/)?.[0] ?? '';
    expect(section).toContain('<h3>한진택배 배송</h3>');
    expect(section).toContain('배송비 주문할 수 없는 상품을 뺀 뒤 표시');
    expect(section).not.toContain('₩');
    expect(section).not.toContain('더 담으면');
    const open = render({ paymentAvailable: true, bankTransferAvailable: true, quote: { shipping } });
    expect(open.match(/<section class="wc-shipping-group"[\s\S]*?<\/section>/)?.[0]).toContain('배송비 ₩3,000');
  });
  it('판매 중인 상품만 있으면 지금처럼 금액을 보인다', () => {
    const totals = render({ paymentAvailable: true, bankTransferAvailable: true }).match(/<dl class="checkout-totals">[\s\S]*?<\/dl>/)?.[0] ?? '';
    expect(totals).toContain('₩12,000');
    expect(totals).toContain('₩3,000');
    expect(totals).toContain('₩15,000');
    expect(totals).not.toContain('주문할 수 없는 상품을 뺀 뒤 표시');
  });
});

/* 결제 전 주문 내용 확인·구매 조건 동의(PAY-015). */
describe('Checkout 결제 전 확인 동의', () => {
  const restrictions: CheckoutClaimRestrictions = {
    g13: { goodId: 'g13', returnAllowed: false, exchangeAllowed: false, reason: '각인 주문 제작 상품' },
  };
  const ackCheckbox = (html: string) => html.match(/<input[^>]*name="purchaseAcknowledgement"[^>]*>/)?.[0] ?? '';

  it('동의 체크박스는 결제 버튼 바로 위에 있고 체크 전에는 결제 버튼이 잠긴다(카드·무통장 모두)', () => {
    for (const paymentAvailable of [true, false]) {
      const html = render({ paymentAvailable, bankTransferAvailable: true, acknowledged: false });
      expect(ackCheckbox(html)).not.toBe('');
      expect(ackCheckbox(html)).not.toContain('checked');
      expect(html).toContain('주문 상품·수량·결제 금액·배송지를 확인했으며, 구매 조건과 결제에 동의합니다.');
      expect(html.indexOf('name="purchaseAcknowledgement"')).toBeLessThan(html.indexOf('checkout-submit'));
      expect(submitButton(html)).toContain('disabled');
    }
  });

  /* 2026-12-01 오픈 점검(T6-F03): 만 14~18세 회원도 살 수 있어 결제 전에 취소권을 알린다. 체크 여부와 무관하게 늘 보인다. */
  it('체크박스 아래 결제 버튼 위에 만 19세 미만 회원의 주문 취소 고지가 항상 보인다', () => {
    expect(CHECKOUT_MINOR_CANCELLATION_NOTICE).toBe('만 19세 미만 회원이 법정대리인의 동의 없이 주문한 경우, 본인 또는 법정대리인이 주문을 취소할 수 있습니다.');
    for (const acknowledged of [false, true]) {
      const html = render({ paymentAvailable: true, bankTransferAvailable: true, acknowledged });
      expect(html).toContain(CHECKOUT_MINOR_CANCELLATION_NOTICE);
      expect(html.indexOf('name="purchaseAcknowledgement"')).toBeLessThan(html.indexOf(CHECKOUT_MINOR_CANCELLATION_NOTICE));
      expect(html.indexOf(CHECKOUT_MINOR_CANCELLATION_NOTICE)).toBeLessThan(html.indexOf('checkout-submit'));
    }
  });

  it('체크하면 다른 막을 이유가 없는 결제 버튼이 열린다', () => {
    const html = render({ paymentAvailable: true, bankTransferAvailable: true, acknowledged: true });
    expect(ackCheckbox(html)).toContain('checked');
    expect(submitButton(html)).not.toContain('disabled');
  });

  it('체크해도 다른 사유(견적 미확인)로 막힌 버튼은 열리지 않는다', () => {
    const html = render({ paymentAvailable: true, bankTransferAvailable: true, quote: null, acknowledged: true });
    expect(submitButton(html)).toContain('disabled');
  });

  it('약관·배송·반품 정책 링크를 새 창으로 건다', () => {
    const html = render({ paymentAvailable: true, bankTransferAvailable: true, acknowledged: false });
    expect(html).toContain('href="/legal/terms"');
    expect(html).toContain('href="/legal/shipping"');
    expect(html).toContain('rel="noopener"');
  });

  it('청약철회 제한 상품이 있으면 품목 줄에 사유를 고지하고 동의 문구에 그 사실을 더한다', () => {
    const html = render({ paymentAvailable: true, bankTransferAvailable: true, acknowledged: false, claimRestrictions: restrictions });
    expect(html).toContain('청약철회·교환 제한 — 각인 주문 제작 상품');
    expect(html).toContain('청약철회 또는 교환이 제한되는 상품이 포함되어 있음을 확인하고');
    expect(html).toContain('data-restricted="true"');
  });

  it('제한 상품이 주문서 품목에 없으면 고지도 문구 변경도 없다', () => {
    const html = render({ paymentAvailable: true, bankTransferAvailable: true, acknowledged: false, claimRestrictions: { g14: { goodId: 'g14', returnAllowed: false, exchangeAllowed: null, reason: '개봉 후 반품 불가' } } });
    expect(html).not.toContain('개봉 후 반품 불가');
    expect(html).not.toContain('제한되는 상품이 포함되어');
  });

  it('반품만 제한이면 교환은 가능하다고 밝힌다', () => {
    const html = render({ paymentAvailable: true, bankTransferAvailable: true, claimRestrictions: { g13: { goodId: 'g13', returnAllowed: false, exchangeAllowed: null, reason: '개봉 후 반품 불가' } } });
    expect(html).toContain('청약철회 제한 · 교환 가능 — 개봉 후 반품 불가');
  });

  it('선택·바로구매 초안 주문서에도 같은 동의가 있다', () => {
    const draft: CheckoutDraft = { id: '00000000-0000-4000-8000-0000000000d1', source: 'direct', baseGoodId: 'g13', expiresAt: '2026-11-12T10:00:00Z', stale: false, usedOrderId: null,
      lines: [{ goodId: 'g13', variantId: '00000000-0000-4000-8000-000000000001', qty: 1 }] };
    mocks.items = [];
    mocks.sales = { calculatedAt: '2026-09-10T00:00:00Z', subtotal: 12000, lines: [{ ...draft.lines[0], regularPrice: 12000, effectivePrice: 12000, pricePeriodId: null, startsAt: null, endsAt: null, available: true }],
      goods: [{ goodId: 'g13', qty: 1, orderQuantityLimitEnabled: false, minOrderQty: null, maxOrderQty: null, memberPurchaseLimitEnabled: false, memberLifetimeQtyLimit: null, memberReservedQty: null, memberRemainingQty: null, reason: null }],
      shipping: { totalFee: 3000, groups: [], checkoutAllowed: true, finalTotalFee: 3000, destination: null, nextChangeAt: null }, paymentMethods: { card: true, bankTransfer: true } };
    const html = renderToStaticMarkup(<Checkout catalog={{ goods, ips: [] }} addressPrefill={EMPTY_CHECKOUT_ADDRESS_PREFILL} paymentAvailable bankTransferAvailable
      resumeOrderId={null} appliedCoupon={null} couponState={{ selectedUserCouponId: null, coupons: [] }} draft={draft} />);
    expect(ackCheckbox(html)).not.toBe('');
    expect(submitButton(html)).toContain('disabled');
  });
});

describe('Checkout 제한 고지를 읽지 못한 경우·교환만 제한', () => {
  it('읽지 못했으면(null) 일반 고지를 보이고 제한 문구는 보이지 않는다', () => {
    const html = render({ paymentAvailable: true, bankTransferAvailable: true, acknowledged: false, claimRestrictions: null });
    expect(html).toContain('청약철회·교환 제한 안내를 불러오지 못했어요');
    expect(html).toContain('data-claim-unavailable="true"');
    expect(html).not.toContain('제한되는 상품이 포함되어');
  });

  it('읽었으면 일반 고지는 없다', () => {
    expect(render({ paymentAvailable: true, bankTransferAvailable: true })).not.toContain('불러오지 못했어요. 주문 전에');
  });

  it('교환만 제한된 상품(b 행)도 체크박스가 청약철회 또는 교환 제한을 말한다', () => {
    const html = render({ paymentAvailable: true, bankTransferAvailable: true, acknowledged: false,
      claimRestrictions: { g13: { goodId: 'g13', returnAllowed: null, exchangeAllowed: false, reason: '교환 불가 상품' } } });
    expect(html).toContain('교환 제한 · 청약철회 가능 — 교환 불가 상품');
    expect(html).toContain('청약철회 또는 교환이 제한되는 상품이 포함되어 있음을 확인하고');
    expect(html).not.toContain('청약철회가 제한되는 상품이 포함');
  });
});
