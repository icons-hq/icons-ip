import type { ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/link', () => ({
  /* prefetch 값이 HTML에 드러나게 한다. */
  default: ({ prefetch, ...props }: ComponentProps<'a'> & { prefetch?: boolean | 'auto' | null }) => <a data-prefetch={String(prefetch)} {...props} />,
}));

import { ProductCard } from './ProductCard';

const card = { href: '/shop/g13', name: '아크릴 블록', price: 12000 };

describe('ProductCard 상세 링크 미리 받기', () => {
  /* 화면에 들어온 카드마다 상세를 미리 받으면, 판매 시작 순간 열려 있던 탭이 자동으로 새로 읽을 때 그 수만큼 서버 요청이 몰린다(T9-F04).
     카드의 상세 링크(이미지·이름 × 일반·가림)는 모두 끈다. 하나라도 켜져 있으면 같은 주소로 가는 다른 링크가 미리 받기를 대신 일으킨다. */
  it('일반 카드의 이미지·이름 링크는 모두 prefetch={false}다', () => {
    const anchors = renderToStaticMarkup(<ProductCard {...card} />).match(/<a\b[^>]*>/g) ?? [];
    expect(anchors).toHaveLength(2);
    expect(anchors.filter((tag) => !tag.includes('data-prefetch="false"'))).toEqual([]);
  });

  it('성인 인증 전 가림 카드의 이미지·이름 링크도 prefetch={false}다', () => {
    const anchors = renderToStaticMarkup(<ProductCard {...card} masked />).match(/<a\b[^>]*>/g) ?? [];
    expect(anchors).toHaveLength(2);
    expect(anchors.filter((tag) => !tag.includes('data-prefetch="false"'))).toEqual([]);
  });
});
