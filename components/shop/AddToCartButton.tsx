'use client';

import type { Good } from '@/lib/data';
import { useCart } from '@/components/shell/CartProvider';
import { goodsPurchaseConditionProblem, initialGoodOption, purchasableOptionQty } from '@/lib/goods-options';
import Link from 'next/link';
import { productCardUnavailableLabel } from '@/lib/product-card-chips';
import { goodDetailHref } from '@/lib/goods-display';

/*
 * 담기 버튼 (#173). 굿즈샵 목록 카드와 상세페이지가 같은 재고·수량 제약을
 * 쓰도록 한 곳에 둔다. 둘이 갈라지면 상세에서만 재고를 넘겨 담는 길이 생긴다.
 */
export function AddToCartButton({ good, variant = 'card' }: { good: Good; variant?: 'card' | 'detail' }) {
  const { add, getQuantity, pending, ready } = useCart();
  const option = initialGoodOption(good);
  const quantity = option ? getQuantity(good.id, option.id) : 0;
  const stockQty = option?.stockQty ?? 0;
  const sold = good.stock === 'soldout' || stockQty <= 0;
  /* 옵션별 주문당 최대 수량(D7②)이 재고보다 작으면 그 수량이 담기 한도다. 최종 판정은 주문 생성 트리거다. */
  const limitQty = option ? purchasableOptionQty(option) : 0;
  const atStockLimit = quantity >= limitQty;
  const detail = variant === 'detail';
  /* 판매기간·예약 상태 문구가 품절보다 앞선다 — 같은 카드의 덮개·굿즈 상세와 같은 판정이다. 접수 전 예약판매는 재고가 0으로
     읽혀도 '품절'이 아니라 '판매 예정'이고, 옵션이 여럿이어도 고를 옵션이 없으니 '옵션 선택' 대신 그 문구로 막는다.
     예약 문구는 굿즈 전체가 지금 주문할 수 없을 때만 나온다(옵션 하나라도 접수 중이면 null). */
  const saleLabel = productCardUnavailableLabel(good, good.stock === 'soldout' || good.stockQty <= 0);
  /* 이미 담은 굿즈는 장바구니 기준으로 말한다 — '담김'이 생소하다는 10/14 회의 지적(S14).
     N은 장바구니에 든 이 옵션의 수량이고, 누르면 한 개 더 담는다(aria-label이 같은 사실을 말한다). */
  const label = sold
    ? '품절'
    : !ready
      ? '준비 중'
      : quantity > 0
        ? `장바구니 · ${quantity}`
        : '담기';
  const conditionProblem = goodsPurchaseConditionProblem(good);
  const ariaLabel = sold
    ? `${good.name} 품절`
    : !ready
      ? `${good.name} 장바구니 준비 중`
      : pending
        ? `${good.name} 장바구니 저장 중`
        : atStockLimit
          ? `${good.name}, 장바구니 ${quantity}개, ${limitQty < stockQty ? '구매' : '재고'} 한도 ${limitQty}개`
          : quantity > 0
            ? `${good.name}, 장바구니 ${quantity}개, 한 개 더 담기`
            : `${good.name} 장바구니에 한 개 담기`;

  /* 상품 카드 안의 상세 링크라 ProductCard와 같이 미리 받지 않는다(T9-F04) — 켜 두면 이 링크가 같은 상세를 대신 미리 받는다. */
  if (!saleLabel && (good.customInputs?.enabled || (good.options?.length ?? 0) > 1 || (good.orderQuantityLimitEnabled && (good.minOrderQty ?? 1) > 1))) return <Link className="wc-btn shop-cart-button" href={goodDetailHref(good)} prefetch={false}>{(good.orderQuantityLimitEnabled && (good.minOrderQty ?? 1) > 1) ? '수량 선택' : '옵션 선택'}</Link>;
  return (
    <button
      aria-label={saleLabel ? `${good.name} ${saleLabel}` : conditionProblem ? `${good.name} ${conditionProblem}` : ariaLabel}
      className="shop-cart-button"
      disabled={sold || Boolean(saleLabel) || Boolean(conditionProblem) || atStockLimit || !ready || pending}
      onClick={() => { if (option) void add(good.id, option.stockQty, option.id); }}
      type="button"
      style={{
        height: detail ? 48 : 36,
        padding: detail ? '0 28px' : '0 16px',
        borderRadius: 999,
        fontWeight: 700,
        fontSize: detail ? 15 : 12.5,
        /* HM 다크 전제 인라인(--text·#110D22·흰 오버레이)의 WC 번역. 담은 상태(quantity>0)
           상태가 흰 지면에서 흰 글자로 사라지던 결함을 잉크 아웃라인 문법으로 바로잡는다
           — .wc-btn / .wc-btn.primary(wc-foundation.css)와 같은 쌍. */
        background: quantity > 0 ? 'var(--wc-surface)' : 'var(--wc-ink)',
        color: sold || atStockLimit ? 'var(--wc-ink-disabled)' : quantity > 0 ? 'var(--wc-ink)' : 'var(--wc-surface)',
        border: quantity > 0 ? '1px solid var(--wc-line-control)' : 'none',
        opacity: sold || !ready ? 0.5 : 1,
        transition: 'transform .18s ease, background .25s ease',
      }}
    >
      {saleLabel ?? (conditionProblem ? '판매 준비 중' : label)}
    </button>
  );
}
