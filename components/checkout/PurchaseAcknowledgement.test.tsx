import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CHECKOUT_MINOR_CANCELLATION_NOTICE } from '@/lib/checkout-acknowledgement';
import { PurchaseAcknowledgement } from './PurchaseAcknowledgement';

function render(props: Partial<Parameters<typeof PurchaseAcknowledgement>[0]> = {}) {
  return renderToStaticMarkup(
    <PurchaseAcknowledgement checked={false} hasRestrictedGoods={false} onChange={() => undefined} {...props} />,
  );
}

/* 2026-12-01 오픈 점검(T6-F03): 만 14세부터 가입할 수 있어 만 14~18세 회원도 주문한다. 법정대리인 동의 없이 주문하면
   본인 또는 법정대리인이 취소할 수 있다는 고지를 결제 동의 바로 아래에 둔다(이용약관 제10조·주문 확인 메일과 같은 문장). */
describe('PurchaseAcknowledgement 미성년자 주문 취소 고지', () => {
  it('체크박스 문구 아래 약관 링크 위에 고지가 늘 보인다', () => {
    for (const checked of [false, true]) {
      const html = render({ checked });
      expect(html).toContain(`id="checkout-acknowledgement-minor">${CHECKOUT_MINOR_CANCELLATION_NOTICE}</p>`);
      expect(html.indexOf('name="purchaseAcknowledgement"')).toBeLessThan(html.indexOf(CHECKOUT_MINOR_CANCELLATION_NOTICE));
      expect(html.indexOf(CHECKOUT_MINOR_CANCELLATION_NOTICE)).toBeLessThan(html.indexOf('id="checkout-acknowledgement-links"'));
    }
  });

  it('고지는 체크박스의 설명으로 이어져 화면 낭독기에도 함께 읽힌다', () => {
    const checkbox = render().match(/<input[^>]*name="purchaseAcknowledgement"[^>]*>/)?.[0] ?? '';
    expect(checkbox).toContain('aria-describedby="checkout-acknowledgement-minor checkout-acknowledgement-links"');
  });

  it('청약철회 제한 상품이 있거나 제한 안내를 읽지 못해도 고지는 그대로다', () => {
    expect(render({ hasRestrictedGoods: true })).toContain(CHECKOUT_MINOR_CANCELLATION_NOTICE);
    expect(render({ claimUnavailable: true })).toContain(CHECKOUT_MINOR_CANCELLATION_NOTICE);
  });
});
