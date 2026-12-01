import type { ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { IconsPick } from '@/components/home/IconsPick';
import { ProductMosaic } from '@/components/home/ProductMosaic';
import type { Good } from '@/lib/data';
import type { HomeGoodsBand, HomeGoodsCard } from '@/lib/home-catalog';
import type { HomeMosaicBand } from '@/lib/home-mosaic';
import { AddToCartButton } from './AddToCartButton';

vi.mock('next/link', () => ({
  /* prefetch 값이 HTML에 드러나게 한다. */
  default: ({ prefetch, ...props }: ComponentProps<'a'> & { prefetch?: boolean | 'auto' | null }) => <a data-prefetch={String(prefetch)} {...props} />,
}));
vi.mock('@/components/shell/CartProvider', () => ({ useCart: () => ({ add: vi.fn(), getQuantity: () => 0, pending: false, ready: true }) }));

/* ProductCard 밖에서 상품 상세로 가는 링크들(상품 카드 안의 [옵션 선택]·홈 모자이크·홈 기획전 상품 행)도 같은 이유로 미리 받지 않는다(T9-F04).
   하나라도 켜져 있으면 화면에 보이는 상품마다 상세 미리 받기가 서버로 나간다. */
const card = (id: string): HomeGoodsCard => ({ id, name: `상품 ${id}`, brand: '메이플스토리', price: 15200, badge: null, imageBg: 'linear-gradient(#111, #222)', href: `/shop/${id}`, soldOut: false });
const detailLinks = (html: string) => (html.match(/<a\b[^>]*href="\/shop\/[^"]*"[^>]*>/g) ?? []);

describe('상품 상세로 가는 ProductCard 밖 링크의 미리 받기', () => {
  it('상품 카드 안의 [옵션 선택] 링크는 prefetch={false}다', () => {
    const option = { id: '00000000-0000-4000-8000-000000000001', name: '파랑', code: 'BLUE', price: 1000, stockQty: 2, isDefault: true, attributes: {} };
    const good: Good = { id: 'good', ip: 'ip', name: '키링', price: 1000, stockQty: 99, stock: 'ok', badge: null, img: 'none', options: [option, { ...option, id: '00000000-0000-4000-8000-000000000002', name: '빨강' }] };
    const links = detailLinks(renderToStaticMarkup(<AddToCartButton good={good} />));
    expect(links).toHaveLength(1);
    expect(links.filter((tag) => !tag.includes('data-prefetch="false"'))).toEqual([]);
  });

  it('홈 상품 모자이크의 상품 링크는 prefetch={false}다', () => {
    const band: HomeMosaicBand = { id: 'demo', title: '기획 모음', heading: '큰 이미지', subtitle: '상품을 살펴보세요', tiles: [...[1, 2, 3].map((n) => ({ good: card(`m${n}`), imageUrl: `/mosaic-${n}.webp` })), ...Array(5).fill(null)] };
    const links = detailLinks(renderToStaticMarkup(<ProductMosaic band={band} />));
    expect(links).toHaveLength(3);
    expect(links.filter((tag) => !tag.includes('data-prefetch="false"'))).toEqual([]);
  });

  it('홈 기획전(ICONS PICK)의 상품 행 링크는 prefetch={false}다', () => {
    const band: HomeGoodsBand = { id: 'b1', title: '기획전 b1', subcopy: '부제', imageUrl: 'https://cdn.example/b1.webp', href: '/events/b1', goods: [card('p1'), card('p2')] };
    const links = detailLinks(renderToStaticMarkup(<IconsPick bands={[band]} heartFor={() => null} />));
    expect(links).toHaveLength(2);
    expect(links.filter((tag) => !tag.includes('data-prefetch="false"'))).toEqual([]);
  });
});
