import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
vi.mock('@/components/admin/WorkbookDownloadButton', async importActual => {
  const actual = await importActual<typeof import('@/components/admin/WorkbookDownloadButton')>();
  return { ...actual, WorkbookDownloadButton: vi.fn(actual.WorkbookDownloadButton) };
});
import { WorkbookDownloadButton } from '@/components/admin/WorkbookDownloadButton';
import { SettledExportForm } from '@/components/admin/screens/SettledExportForm';

const RECEIPT = '10000000-0000-4000-8000-000000004952';
it('만들어 둔 거래확정 엑셀은 비밀번호 없이 내려받고, 같은 내용을 다시 받는 주소를 안내한다', () => {
  const html = renderToStaticMarkup(<SettledExportForm filters={{ from: null, to: null, query: '' }} requestId="10000000-0000-4000-8000-000000004951" initialReceiptId={RECEIPT} />);
  expect(html).toContain(`href="/admin/sales/settled?exportReceipt=${RECEIPT}"`);
  expect(html).toContain('이 주소를 저장해 두면 만든 사람이 같은 내용을 다시 받을 수 있습니다.');
  expect(html).not.toContain('비밀번호');
  const props = vi.mocked(WorkbookDownloadButton).mock.calls[0][0];
  expect(props).toMatchObject({ href: `/api/admin/settled-workbook?id=${RECEIPT}`, label: '엑셀 내려받기' });
  expect(props.password).toBeFalsy();
});
it('영수증이 아직 없으면 내려받기 버튼과 주소 안내가 없다', () => {
  vi.mocked(WorkbookDownloadButton).mockClear();
  const html = renderToStaticMarkup(<SettledExportForm filters={{ from: null, to: null, query: '' }} requestId="10000000-0000-4000-8000-000000004951" />);
  expect(html).not.toContain('다시 받는 주소'); expect(vi.mocked(WorkbookDownloadButton)).not.toHaveBeenCalled();
});
