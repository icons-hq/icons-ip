import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
/* 실제 버튼을 그대로 그리면서, 목록 버튼이 비밀번호 모드(password)로 불렀는지 호출 인자로 본다 — 닫힌 창은 마크업에 없다. */
vi.mock('./WorkbookDownloadButton', async importActual => {
  const actual = await importActual<typeof import('./WorkbookDownloadButton')>();
  return { ...actual, WorkbookDownloadButton: vi.fn(actual.WorkbookDownloadButton) };
});
import { ADMIN_LIST_EXPORT_SCREEN_IDS } from '@/lib/admin/list-export';
import { AdminListExportButton, adminListExportResponseError } from './AdminListExportButton';
import { WorkbookDownloadButton } from './WorkbookDownloadButton';

const buttonProps = () => vi.mocked(WorkbookDownloadButton).mock.calls.at(-1)![0];
beforeEach(() => { vi.mocked(WorkbookDownloadButton).mockClear(); });

describe('목록 엑셀 다운로드 버튼', () => {
  it('적용된 조건의 다운로드 주소와 건수·상한·개인정보 안내를 보여 준다', () => {
    const html = renderToStaticMarkup(
      <AdminListExportButton href={'/api/admin/list-export?screen=orders&status=paid'} total={1234} />,
    );
    expect(html).toContain('목록 엑셀 다운로드');
    expect(html).toContain('type="button"');
    expect(html).toContain('data-export-href="/api/admin/list-export?screen=orders&amp;status=paid"');
    expect(html).toContain('현재 검색 조건의 전체 1,234건을 받습니다(최대 10,000건). 한 줄에 상품 하나씩 적으며 한 파일은 최대 10,000줄입니다.');
    expect(html).toContain('내려받은 기록이 남습니다');
    expect(html).not.toContain('disabled=""');
    expect(buttonProps()).toMatchObject({ href: '/api/admin/list-export?screen=orders&status=paid', label: '목록 엑셀 다운로드', disabled: false });
  });

  it('미입금 확인은 주문 한 건이 한 행이라 행 펼침 안내를 붙이지 않는다', () => {
    const html = renderToStaticMarkup(<AdminListExportButton href="/api/admin/list-export?screen=unpaid" total={3} />);
    expect(html).toContain('전체 3건을 받습니다(최대 10,000건). 개인정보가 담긴 파일');
    expect(html).not.toContain('상품 한 줄');
  });

  it('환불 송금 대기는 요청 한 건이 한 행이라 행 펼침 안내를 붙이지 않는다 (1007-047)', () => {
    const html = renderToStaticMarkup(<AdminListExportButton href="/api/admin/list-export?screen=refund-transfers" total={2} />);
    expect(html).toContain('전체 2건을 받습니다(최대 10,000건). 개인정보가 담긴 파일');
    expect(html).not.toContain('상품 한 줄');
  });

  it('상한을 넘는 조건은 버튼을 끄고 조건을 좁히라고 안내한다', () => {
    const html = renderToStaticMarkup(<AdminListExportButton href="/api/admin/list-export?screen=orders" total={10_001} />);
    expect(html).toContain('disabled=""');
    expect(html).toContain('조건을 좁혀 다시 내려받아 주세요(최대 10,000건).');
    expect(buttonProps().disabled).toBe(true);
  });

  it('오류 응답 본문을 그대로 보여 주고 로그인·권한 화면은 별도 안내로 바꾼다', async () => {
    await expect(adminListExportResponseError(Response.json(
      { error: '한 번에 내려받을 수 있는 양을 넘었습니다. 조건을 좁혀 다시 내려받아 주세요(최대 10,000건).' },
      { status: 400 },
    ))).resolves.toBe('한 번에 내려받을 수 있는 양을 넘었습니다. 조건을 좁혀 다시 내려받아 주세요(최대 10,000건).');
    await expect(adminListExportResponseError(new Response('<html>not found</html>', { status: 404 })))
      .resolves.toBe('로그인이 만료되었거나 권한이 없습니다. 화면을 새로고침한 뒤 다시 시도해주세요.');
    await expect(adminListExportResponseError(new Response('oops', { status: 502 })))
      .resolves.toBe('파일을 만들지 못했습니다. 잠시 후 다시 내려받아 주세요.');
    await expect(adminListExportResponseError(Response.json({ error: '  ' }, { status: 500 })))
      .resolves.toBe('파일을 만들지 못했습니다. 잠시 후 다시 내려받아 주세요.');
  });
});

/* 2026-12-02 사용자 결정 "계좌 파일만 유지": 목록 엑셀 가운데 계좌 정보가 담기는 환불 송금 대기만 파일을 열 비밀번호를 정한다. */
describe('목록 엑셀 비밀번호는 환불 송금 대기에만 건다', () => {
  const ACCOUNT_NOTICE = '개인정보가 담긴 파일이라 내려받은 기록이 남습니다. 계좌 정보가 담겨 파일을 열 비밀번호를 정합니다.';

  it.each(ADMIN_LIST_EXPORT_SCREEN_IDS)('%s 화면은 버튼 모드와 안내 문구가 같은 기준이다', screen => {
    const html = renderToStaticMarkup(<AdminListExportButton href={`/api/admin/list-export?screen=${screen}`} total={5} />);
    const protectedScreen = screen === 'refund-transfers';
    expect(buttonProps().password).toBe(protectedScreen);
    expect(html.includes(ACCOUNT_NOTICE)).toBe(protectedScreen);
    /* 비밀번호 얘기는 비밀번호를 거는 화면의 안내에만 있다 — 다른 목록의 도움말·스크린리더 문구는 기록이 남는다는 말로 끝난다. */
    expect(html.includes('비밀번호')).toBe(protectedScreen);
    expect(html).toContain('개인정보가 담긴 파일이라 내려받은 기록이 남습니다.');
  });

  it('화면 이름은 주소의 screen 값으로만 읽는다 — 다른 조건과 순서에 상관없다', () => {
    renderToStaticMarkup(<AdminListExportButton href="/api/admin/list-export?from=2026-12-01&screen=refund-transfers&query=%EA%B9%80" total={5} />);
    expect(buttonProps().password).toBe(true);
    renderToStaticMarkup(<AdminListExportButton href="/api/admin/list-export?query=refund-transfers&status=paid" total={5} />);
    expect(buttonProps().password).toBe(false);
  });

  it.each(['/api/admin/list-export', '/api/admin/list-export?screen=', '/api/admin/list-export?screen=unknown'])('화면을 알 수 없는 주소(%s)는 비밀번호 없이 받는다', href => {
    const html = renderToStaticMarkup(<AdminListExportButton href={href} total={5} />);
    expect(buttonProps().password).toBe(false);
    expect(html).not.toContain('비밀번호');
  });

  it('상한을 넘으면 환불 송금 대기도 안내가 상한 문구로 바뀌고 버튼이 꺼진다', () => {
    const html = renderToStaticMarkup(<AdminListExportButton href="/api/admin/list-export?screen=refund-transfers" total={10_001} />);
    expect(html).toContain('조건을 좁혀 다시 내려받아 주세요(최대 10,000건).');
    expect(buttonProps()).toMatchObject({ password: true, disabled: true });
  });
});
