import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { PHOTO_UPLOAD_HINT } from '@/lib/photo-upload';
import type { InquiryThreadView } from '@/lib/inquiries.server';
import { InquiryComposer } from './InquiryComposer';
import { InquiryThread } from './InquiryThread';
import { WidgetInquiryConversation } from './InquiryWidget';

vi.mock('react', async () => ({ ...await vi.importActual<typeof import('react')>('react'), useActionState: () => [{}, vi.fn(), false] }));
vi.mock('@/app/my/inquiries/actions', () => ({ createInquiryAction: vi.fn(), createWidgetInquiryAction: vi.fn(), replyToInquiryAction: vi.fn() }));
vi.mock('@/components/wc/MypageShell', () => ({ MypageShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock('@/components/screens/FaqSuggestions', () => ({ FaqSuggestions: () => null }));
vi.mock('@/components/screens/InquiryLiveUpdates', () => ({ InquiryLiveUpdates: () => null }));
vi.mock('@/components/screens/InquirySatisfaction', () => ({ InquirySatisfaction: () => null }));
vi.mock('@/lib/supabase/client', () => ({ createClient: vi.fn() }));
vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ refresh: vi.fn() }) }));

const LINK = { orderId: null, orderLabel: null, goodId: null, goodName: null };
const INQUIRY: InquiryThreadView = {
  id: '11111111-1111-4111-8111-111111111111', reference: 12, category: 'order', categoryLabel: '주문/배송', title: '배송 문의',
  status: 'open', orderId: null, goodId: null, createdAt: '2026-11-18T01:00:00Z', lastMessageAt: '2026-11-18T01:00:00Z',
  answeredAt: null, closedAt: null, messages: [],
};

/* 사진은 서버 액션 본문(3MB)으로 올라가므로 브라우저에서 줄여 올린다. 세 문의 화면 모두 실제로 통과하는 기준만 말한다. */
describe('1:1 문의 사진 안내', () => {
  const NO_FIVE_MB = /(?<![\d.])5MB/;

  it('작성 화면은 사진 칸 아래에 줄여 올린다는 안내와 합계 기준을 보인다', () => {
    const html = renderToStaticMarkup(<InquiryComposer defaultCategory="order" link={LINK} />);
    expect(html).toContain(PHOTO_UPLOAD_HINT);
    expect(html).not.toMatch(NO_FIVE_MB);
    expect(html).toContain('name="images"');
  });

  it('이어 쓰기 화면도 같은 안내를 보인다', () => {
    const html = renderToStaticMarkup(<InquiryThread inquiry={INQUIRY} />);
    expect(html).toContain(PHOTO_UPLOAD_HINT);
    expect(html).not.toMatch(NO_FIVE_MB);
  });

  it('상담 위젯의 대화 화면도 같은 안내를 보인다', () => {
    const html = renderToStaticMarkup(<WidgetInquiryConversation inquiry={INQUIRY} onSaved={() => {}} />);
    expect(html).toContain(PHOTO_UPLOAD_HINT);
    expect(html).toContain('name="images"');
  });

  it('첨부를 받지 않는 제한 회원 화면에는 사진 안내가 없다', () => {
    const html = renderToStaticMarkup(<InquiryComposer defaultCategory="account" link={LINK} restricted />);
    expect(html).not.toContain(PHOTO_UPLOAD_HINT);
    expect(html).not.toContain('name="images"');
  });
});
