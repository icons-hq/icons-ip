import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const hooks = vi.hoisted(() => ({ values: [] as unknown[], index: 0, effects: new Map<number, { deps: unknown[]; cleanup?: () => void }>(), jobs: [] as (() => void)[] }));
const mocks = vi.hoisted(() => ({ fetch: vi.fn(), click: vi.fn(), reset: vi.fn(), append: vi.fn(), remove: vi.fn(), createUrl: vi.fn(), revokeUrl: vi.fn() }));
vi.mock('react', async () => {
  const effect = (run: () => void | (() => void), deps: unknown[]) => {
    const index = hooks.index++, previous = hooks.effects.get(index);
    if (!previous || deps.length !== previous.deps.length || deps.some((dep, position) => dep !== previous.deps[position])) {
      hooks.effects.set(index, { deps, cleanup: previous?.cleanup });
      hooks.jobs.push(() => { previous?.cleanup?.(); hooks.effects.get(index)!.cleanup = run() || undefined; });
    }
  };
  return { ...await vi.importActual<typeof import('react')>('react'), useId: () => 'workbook-export-hint',
    useState: (initial: unknown) => { const index = hooks.index++; if (!(index in hooks.values)) hooks.values[index] = typeof initial === 'function' ? initial() : initial;
      return [hooks.values[index], (value: unknown) => { hooks.values[index] = typeof value === 'function' ? value(hooks.values[index]) : value; }]; },
    useRef: (initial: unknown) => { const index = hooks.index++; return hooks.values[index] ??= { current: initial }; },
    useEffect: effect,
  };
});
import { Button } from '@/components/admin/kit/ui/button';
import { EXPORT_PASSWORD_HINT, EXPORT_PASSWORD_MAX_LENGTH, EXPORT_PASSWORD_MIN_LENGTH } from '@/lib/admin/export-password';
import { CustomerServiceDialog } from './screens/CustomerServiceDialog';
import { WorkbookDownloadButton, type WorkbookRequestScope } from './WorkbookDownloadButton';

/*
 * 2026-12-02 사용자 결정 "계좌 파일만 유지": 관리자 엑셀 다운로드는 기본이 비밀번호 없이 바로 받기이고,
 * 계좌번호가 담긴 파일(환불 송금 대기 목록 엑셀)만 `password`로 파일을 열 비밀번호를 정한다.
 * 두 모드 모두 같은 출처 JSON POST이며, 응답 헤더 `x-icons-export-encryption`이 그 모드와 맞을 때만 파일로 받는다.
 */
type Element = ReactElement<Record<string, unknown>>;
type ButtonProps = Parameters<typeof WorkbookDownloadButton>[0];
const nodes = (node: ReactNode): Element[] => Children.toArray(node).flatMap(value => isValidElement<Record<string, unknown>>(value)
  ? [value, ...nodes(value.props.children as ReactNode)] : []);
const text = (node: ReactNode): string => Children.toArray(node).map(value => isValidElement<Record<string, unknown>>(value) ? text(value.props.children as ReactNode) : String(value)).join('');
const runEffects = () => { for (const job of hooks.jobs.splice(0)) job(); };
const unmount = () => { for (const effect of hooks.effects.values()) effect.cleanup?.(); hooks.effects.clear(); };
/** setTimeout만 가짜라 setImmediate는 진짜다 — 누른 뒤 요청·blob 읽기·다운로드까지 이어지는 비동기 사슬이 끝나길 기다린다. */
const settle = async () => { for (let turn = 0; turn < 5; turn++) await new Promise<void>(resolve => setImmediate(resolve)); };
const alerts = (list: Element[]) => list.filter(node => node.props.role === 'alert').map(node => text(node));
const statuses = (list: Element[]) => list.filter(node => node.props.role === 'status').map(node => text(node));

const SPREADSHEET = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const FALLBACK_ERROR = '파일을 만들지 못했습니다. 잠시 후 다시 내려받아 주세요.';
const SESSION_ERROR = '로그인이 만료되었거나 권한이 없습니다. 화면을 새로고침한 뒤 다시 시도해주세요.';
const PLAIN_HREF = '/api/admin/gifts/export?state=all';
const PASSWORD_HREF = '/api/admin/list-export?screen=refund-transfers';
const originalFormData = FormData;
let anchors: { href: string; download: string }[] = [];
let valid = true, passwords = { password: 'SyntheticQA-26!', passwordConfirmation: 'SyntheticQA-26!' };
const scope: WorkbookRequestScope = { capture: () => valid ? () => valid : null };

/** 기본은 비밀번호 없는 파일(`none`)이다. 값이 null인 헤더는 응답에서 뺀다. */
function workbook(headers: Record<string, string | null> = {}) {
  const merged: Record<string, string | null> = { 'content-type': SPREADSHEET, 'x-icons-export-encryption': 'none', 'x-icons-export-rows': '101',
    'content-disposition': 'attachment; filename="icons-orders.xlsx"', ...headers };
  return new Response('workbook', { headers: Object.entries(merged).filter((entry): entry is [string, string] => entry[1] !== null) });
}
const encrypted = (headers: Record<string, string | null> = {}) => workbook({ 'x-icons-export-encryption': 'ECMA-376-Agile', ...headers });
function redirected(response: Response) { Object.defineProperty(response, 'redirected', { value: true }); return response; }

/** 훅 상태를 이어 가며 같은 버튼을 다시 그린다. 모의 setState는 다시 그리지 않으므로 보고 싶을 때마다 render()한다. */
function mount(extra: Partial<ButtonProps> = {}) {
  const props: ButtonProps = { href: PLAIN_HREF, label: '엑셀 다운로드', ...extra };
  const render = () => { hooks.index = 0; const result = nodes(WorkbookDownloadButton(props)); runEffects(); return result; };
  const trigger = () => render().find(node => node.type === Button && node.props.size === 'sm')!;
  const dialog = () => render().find(node => node.type === CustomerServiceDialog);
  const press = () => (trigger().props.onClick as () => void)();
  const submit = () => (render().find(node => node.type === 'form')!.props.onSubmit as (event: unknown) => Promise<void>)({ preventDefault() {}, currentTarget: { reset: mocks.reset } });
  return { render, trigger, dialog, press, submit };
}

beforeEach(() => {
  hooks.values = []; hooks.effects.clear(); hooks.jobs = []; hooks.index = 0; valid = true; anchors = [];
  vi.clearAllMocks(); vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  passwords = { password: 'SyntheticQA-26!', passwordConfirmation: 'SyntheticQA-26!' };
  mocks.fetch.mockReset(); mocks.fetch.mockImplementation(async () => workbook()); mocks.createUrl.mockReturnValue('blob:workbook');
  vi.stubGlobal('fetch', mocks.fetch);
  vi.stubGlobal('document', { body: { append: mocks.append }, createElement: () => {
    const anchor = { href: '', download: '', click: mocks.click, remove: mocks.remove }; anchors.push(anchor); return anchor;
  } });
  vi.stubGlobal('FormData', class extends originalFormData { constructor(form?: unknown) { super(); if (form) for (const [key, value] of Object.entries(passwords)) this.set(key, value); } });
  vi.spyOn(URL, 'createObjectURL').mockImplementation(mocks.createUrl); vi.spyOn(URL, 'revokeObjectURL').mockImplementation(mocks.revokeUrl);
});
afterEach(() => { unmount(); vi.runOnlyPendingTimers(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('비밀번호 없는 기본 모드 (계좌번호가 없는 파일)', () => {
  it('누르면 창 없이 바로 빈 JSON을 POST하고 검증된 파일 한 건을 내려받는다', async () => {
    const button = mount();
    expect(text(button.trigger())).toBe('엑셀 다운로드'); expect(button.dialog()).toBeUndefined();
    button.press();
    // 비밀번호 창도 입력 칸도 없이 누른 그 자리에서 요청이 나간다.
    expect(mocks.fetch).toHaveBeenCalledOnce();
    expect(mocks.fetch.mock.calls[0][0]).toBe(PLAIN_HREF);
    expect(mocks.fetch.mock.calls[0][1]).toMatchObject({ method: 'POST', cache: 'no-store', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    expect(mocks.fetch.mock.calls[0][1].signal).toBeUndefined();
    const working = button.render();
    expect(working.some(node => node.type === CustomerServiceDialog || node.type === 'form')).toBe(false);
    expect(text(button.trigger())).toBe('파일 만드는 중…'); expect(button.trigger().props.disabled).toBe(true);
    await settle();
    expect(mocks.createUrl).toHaveBeenCalledOnce(); expect(mocks.append).toHaveBeenCalledOnce(); expect(mocks.click).toHaveBeenCalledOnce(); expect(mocks.remove).toHaveBeenCalledOnce();
    expect(anchors).toHaveLength(1); expect(anchors[0]).toMatchObject({ href: 'blob:workbook', download: 'icons-orders.xlsx' });
    vi.advanceTimersByTime(999); expect(mocks.revokeUrl).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1); expect(mocks.revokeUrl).toHaveBeenCalledExactlyOnceWith('blob:workbook');
    const done = button.render();
    expect(text(button.trigger())).toBe('엑셀 다운로드'); expect(button.trigger().props.disabled).toBe(false);
    expect(statuses(done)).toEqual(['엑셀 101행을 내려받았습니다.']); expect(alerts(done)).toEqual([]);
    expect(button.dialog()).toBeUndefined();
  });
  it('disabled와 describedBy는 버튼에 그대로 전한다', () => {
    const button = mount({ disabled: true, describedBy: 'list-export-hint' });
    expect(button.trigger().props).toMatchObject({ type: 'button', disabled: true, 'aria-describedby': 'list-export-hint' });
  });
  it.each([
    ['filename*(UTF-8)를 filename보다 먼저 쓴다', 'attachment; filename="icons-orders.xlsx"; filename*=UTF-8\'\'%EC%A3%BC%EB%AC%B8%ED%86%B5%ED%95%A9.xlsx', '주문통합.xlsx'],
    ['ASCII filename만 있으면 그것을 쓴다', 'attachment; filename="icons-orders.xlsx"', 'icons-orders.xlsx'],
    ['헤더가 없으면 기본 이름을 쓴다', null, 'xsquare.xlsx'],
  ])('내려받는 파일 이름: %s', async (_name, disposition, expected) => {
    mocks.fetch.mockImplementation(async () => workbook({ 'content-disposition': disposition }));
    mount().press(); await settle();
    expect(anchors.map(anchor => anchor.download)).toEqual([expected]);
  });
  it.each([
    ['101', '엑셀 101행을 내려받았습니다.'], ['12345', '엑셀 12,345행을 내려받았습니다.'], ['0', '엑셀 0행을 내려받았습니다.'],
    [null, '엑셀 파일을 내려받았습니다.'], ['many', '엑셀 파일을 내려받았습니다.'], ['-1', '엑셀 파일을 내려받았습니다.'], ['1.5', '엑셀 파일을 내려받았습니다.'],
  ])('행 수 헤더 %s는 완료 문구에 쓰고, 읽을 수 없으면 건수 없이 알린다', async (rows, message) => {
    mocks.fetch.mockImplementation(async () => workbook({ 'x-icons-export-rows': rows }));
    const button = mount(); button.press(); await settle();
    expect(statuses(button.render())).toEqual([message]);
  });
  it.each([
    ['암호화 응답(ECMA-376-Agile)', () => encrypted(), FALLBACK_ERROR],
    ['암호화 여부 헤더가 없는 응답', () => workbook({ 'x-icons-export-encryption': null }), FALLBACK_ERROR],
    ['엑셀이 아닌 본문', () => workbook({ 'content-type': 'text/html; charset=utf-8' }), FALLBACK_ERROR],
    ['서버가 준 오류 문구', () => Response.json({ error: '한 번에 내려받을 수 있는 양을 넘었습니다. 조건을 좁혀 다시 내려받아 주세요(최대 10,000건).' }, { status: 400 }),
      '한 번에 내려받을 수 있는 양을 넘었습니다. 조건을 좁혀 다시 내려받아 주세요(최대 10,000건).'],
    ['권한 없음·로그인 만료', () => new Response('<html>sign in</html>', { status: 403 }), SESSION_ERROR],
    ['로그인 화면으로 이동한 응답', () => redirected(workbook()), SESSION_ERROR],
  ])('%s은 파일로 받지 않고 버튼 옆에 알린다', async (_name, build, message) => {
    mocks.fetch.mockImplementation(async () => build());
    const button = mount(); button.press(); await settle();
    expect(mocks.createUrl).not.toHaveBeenCalled(); expect(mocks.click).not.toHaveBeenCalled(); expect(mocks.append).not.toHaveBeenCalled();
    const list = button.render();
    expect(alerts(list)).toEqual([message]); expect(statuses(list)).toEqual([]);
    expect(list.find(node => node.props.role === 'alert')!.type).toBe('span');
    expect(text(button.trigger())).toBe('엑셀 다운로드'); expect(button.trigger().props.disabled).toBe(false);
  });
  it('연결이 끊기면 비밀번호 얘기 없이 다시 내려받아 달라고만 알린다', async () => {
    mocks.fetch.mockRejectedValue(new TypeError('network'));
    const button = mount(); button.press(); await settle();
    expect(alerts(button.render())).toEqual(['연결이 끊겨 파일을 받지 못했습니다. 다시 내려받아 주세요.']);
    expect(mocks.click).not.toHaveBeenCalled(); expect(button.trigger().props.disabled).toBe(false); expect(button.dialog()).toBeUndefined();
  });
  it('다시 누르면 지난 오류와 완료 문구를 지우고 새로 시도한다', async () => {
    mocks.fetch.mockRejectedValueOnce(new TypeError('network'));
    const button = mount(); button.press(); await settle();
    expect(alerts(button.render())).toHaveLength(1);
    button.press();
    expect(alerts(button.render())).toEqual([]);
    await settle();
    expect(statuses(button.render())).toEqual(['엑셀 101행을 내려받았습니다.']);
    button.press();
    expect(statuses(button.render())).toEqual([]);
    await settle();
    expect(mocks.fetch).toHaveBeenCalledTimes(3); expect(mocks.click).toHaveBeenCalledTimes(2);
  });
  it('요청 중에는 버튼이 막히고 다시 눌러도 요청이 늘지 않는다', async () => {
    let finish!: (value: Response) => void; mocks.fetch.mockReturnValue(new Promise(done => { finish = done; }));
    const button = mount(); button.press(); button.press();
    expect(mocks.fetch).toHaveBeenCalledOnce(); expect(button.trigger().props.disabled).toBe(true);
    finish(workbook()); await settle();
    expect(mocks.click).toHaveBeenCalledOnce(); expect(button.trigger().props.disabled).toBe(false);
  });
});

describe('password 모드 (계좌번호가 담긴 파일)', () => {
  beforeEach(() => { mocks.fetch.mockImplementation(async () => encrypted()); });
  it('누르면 요청 없이 비밀번호 창만 열고, 계좌번호 파일이라는 안내와 비밀번호 칸 둘을 보여 준다', () => {
    const button = mount({ href: PASSWORD_HREF, password: true });
    expect(button.dialog()).toBeUndefined();
    button.press();
    expect(mocks.fetch).not.toHaveBeenCalled();
    const list = button.render(), dialog = list.find(node => node.type === CustomerServiceDialog)!;
    expect(dialog.props).toMatchObject({ title: '엑셀 비밀번호 설정', busy: false });
    expect(text(dialog)).toContain('계좌번호가 담긴 파일이라 열 때 쓸 비밀번호를 정해주세요.'); expect(text(dialog)).toContain(EXPORT_PASSWORD_HINT);
    const inputs = list.filter(node => node.props.type === 'password' && node.props.name !== undefined);
    expect(inputs.map(node => node.props.name)).toEqual(['password', 'passwordConfirmation']);
    for (const input of inputs) expect(input.props).toMatchObject({ required: true, autoComplete: 'new-password', minLength: EXPORT_PASSWORD_MIN_LENGTH, maxLength: EXPORT_PASSWORD_MAX_LENGTH, disabled: false });
    expect(inputs[0].props['data-dialog-autofocus']).toBe('');
    expect(text(button.trigger())).toBe('엑셀 다운로드');
  });
  it.each(['1234', 'A'.repeat(16)])('허용 길이의 비밀번호 %s는 제출 즉시 칸을 비우고 본문으로만 보내 암호화 파일 한 건을 받는다', async password => {
    passwords = { password, passwordConfirmation: password };
    const button = mount({ href: PASSWORD_HREF, password: true }); button.press();
    const task = button.submit();
    // 칸은 요청이 나가기 전에 비운다 — 검증이나 네트워크가 실패해도 입력이 남지 않는다.
    expect(mocks.reset.mock.invocationCallOrder[0]).toBeLessThan(mocks.fetch.mock.invocationCallOrder[0]);
    await task;
    expect(mocks.fetch).toHaveBeenCalledOnce();
    expect(mocks.fetch.mock.calls[0][0]).toBe(PASSWORD_HREF); expect(mocks.fetch.mock.calls[0][0]).not.toContain(password);
    expect(mocks.fetch.mock.calls[0][1]).toMatchObject({ method: 'POST', cache: 'no-store', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' } });
    expect(mocks.fetch.mock.calls[0][1].signal).toBeUndefined();
    expect(JSON.parse(mocks.fetch.mock.calls[0][1].body)).toEqual({ password, passwordConfirmation: password });
    expect(mocks.click).toHaveBeenCalledOnce(); expect(mocks.createUrl).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1000); expect(mocks.revokeUrl).toHaveBeenCalledExactlyOnceWith('blob:workbook');
  });
  it('암호화 응답이면 창을 닫고 "암호화 엑셀" 완료 문구를 보이며, 비밀번호는 어느 상태에도 남기지 않는다', async () => {
    mocks.fetch.mockImplementation(async () => encrypted({ 'content-disposition': 'attachment; filename="icons-refund-transfers.xlsx"' }));
    const button = mount({ href: PASSWORD_HREF, password: true }); button.press(); await button.submit();
    expect(anchors.map(anchor => anchor.download)).toEqual(['icons-refund-transfers.xlsx']);
    const done = button.render();
    expect(button.dialog()).toBeUndefined(); expect(statuses(done)).toEqual(['암호화 엑셀 101행을 내려받았습니다.']); expect(alerts(done)).toEqual([]);
    expect(text(button.trigger())).toBe('엑셀 다운로드'); expect(button.trigger().props.disabled).toBe(false);
    expect(JSON.stringify(hooks.values)).not.toContain(passwords.password);
  });
  it('행 수 헤더를 읽을 수 없으면 건수 없이 암호화 파일을 받았다고 알린다', async () => {
    mocks.fetch.mockImplementation(async () => encrypted({ 'x-icons-export-rows': null }));
    const button = mount({ href: PASSWORD_HREF, password: true }); button.press(); await button.submit();
    expect(statuses(button.render())).toEqual(['암호화 엑셀 파일을 내려받았습니다.']);
  });
  it.each([
    ['너무 짧은 비밀번호', 'abc', 'abc', EXPORT_PASSWORD_HINT],
    ['너무 긴 비밀번호', 'A'.repeat(17), 'A'.repeat(17), EXPORT_PASSWORD_HINT],
    ['공백이 든 비밀번호', 'abcd efgh', 'abcd efgh', EXPORT_PASSWORD_HINT],
    ['한글이 든 비밀번호', 'abcd한글12', 'abcd한글12', EXPORT_PASSWORD_HINT],
    ['확인 칸과 다른 비밀번호', 'SyntheticQA-26!', 'DifferentQA-2026!', '비밀번호가 일치하지 않습니다. 다시 입력해주세요.'],
  ])('%s는 칸을 먼저 비우고 요청 없이 창 안에서 알린다', async (_name, password, passwordConfirmation, message) => {
    passwords = { password, passwordConfirmation };
    const button = mount({ href: PASSWORD_HREF, password: true }); button.press(); await button.submit();
    expect(mocks.reset).toHaveBeenCalledOnce(); expect(mocks.fetch).not.toHaveBeenCalled();
    const list = button.render();
    expect(alerts(list)).toEqual([message]); expect(list.find(node => node.props.role === 'alert')!.type).toBe('p');
    expect(button.dialog()).toBeDefined();
    expect(JSON.stringify(hooks.values)).not.toContain(password);
  });
  it.each([
    ['비밀번호 없는 응답(none) — 암호가 걸렸다고 믿게 하지 않는다', { 'x-icons-export-encryption': 'none' }],
    ['암호화 여부 헤더가 없는 응답', { 'x-icons-export-encryption': null }],
    ['엑셀이 아닌 본문', { 'content-type': 'application/json' }],
  ])('%s은 파일로 받지 않고 창 안에서 알린다', async (_name, headers) => {
    mocks.fetch.mockImplementation(async () => encrypted(headers));
    const button = mount({ href: PASSWORD_HREF, password: true }); button.press(); await button.submit();
    expect(mocks.createUrl).not.toHaveBeenCalled(); expect(mocks.click).not.toHaveBeenCalled();
    expect(alerts(button.render())).toEqual([FALLBACK_ERROR]); expect(button.dialog()).toBeDefined();
    expect(mocks.reset).toHaveBeenCalledOnce();
  });
  it('서버가 준 오류 문구는 창 안에 그대로 보여 준다', async () => {
    mocks.fetch.mockImplementation(async () => Response.json({ error: '비밀번호는 4~16자로 정해주세요.' }, { status: 400 }));
    const button = mount({ href: PASSWORD_HREF, password: true }); button.press(); await button.submit();
    expect(alerts(button.render())).toEqual(['비밀번호는 4~16자로 정해주세요.']); expect(button.dialog()).toBeDefined();
  });
  it('연결이 끊기면 창을 유지한 채 비밀번호를 다시 입력해 내려받아 달라고 알린다', async () => {
    mocks.fetch.mockRejectedValue(new TypeError('network'));
    const button = mount({ href: PASSWORD_HREF, password: true }); button.press(); await button.submit();
    expect(alerts(button.render())).toEqual(['연결이 끊겨 파일을 받지 못했습니다. 비밀번호를 다시 입력해 내려받아 주세요.']);
    expect(button.dialog()).toBeDefined(); expect(mocks.reset).toHaveBeenCalledOnce(); expect(mocks.click).not.toHaveBeenCalled();
    expect(JSON.stringify(hooks.values)).not.toContain(passwords.password);
  });
  it('요청 중에는 창을 닫을 수 없고 칸과 버튼이 막히며, 바깥 버튼 이름은 그대로다', async () => {
    let finish!: (value: Response) => void; mocks.fetch.mockReturnValue(new Promise(done => { finish = done; }));
    const button = mount({ href: PASSWORD_HREF, password: true }); button.press();
    const task = button.submit();
    const list = button.render(), submitButton = list.find(node => node.type === Button && node.props.type === 'submit')!, cancel = list.find(node => node.type === Button && text(node) === '취소')!;
    expect(list.find(node => node.type === CustomerServiceDialog)!.props.busy).toBe(true);
    expect(text(submitButton)).toBe('암호화 파일 만드는 중…'); expect(submitButton.props.disabled).toBe(true); expect(cancel.props.disabled).toBe(true);
    for (const input of list.filter(node => node.props.type === 'password' && node.props.name !== undefined)) expect(input.props.disabled).toBe(true);
    expect(text(button.trigger())).toBe('엑셀 다운로드'); expect(button.trigger().props.disabled).toBe(true);
    // 칸을 비운 뒤라 같은 창에서 연달아 제출해도 요청은 늘지 않는다.
    expect(mocks.fetch).toHaveBeenCalledOnce();
    finish(encrypted()); await task;
    expect(button.dialog()).toBeUndefined();
  });
  it('닫기와 취소는 창과 오류 문구를 함께 지운다', async () => {
    passwords = { password: 'abc', passwordConfirmation: 'abc' };
    const button = mount({ href: PASSWORD_HREF, password: true });
    for (const close of [(list: Element[]) => list.find(node => node.type === CustomerServiceDialog)!.props.onClose, (list: Element[]) => list.find(node => node.type === Button && text(node) === '취소')!.props.onClick]) {
      button.press(); await button.submit();
      expect(alerts(button.render())).toEqual([EXPORT_PASSWORD_HINT]);
      (close(button.render()) as () => void)();
      expect(button.dialog()).toBeUndefined(); expect(alerts(button.render())).toEqual([]);
    }
    expect(mocks.fetch).not.toHaveBeenCalled();
  });
  it('다시 열면 지난 완료 문구를 지우고 빈 입력으로 시작한다', async () => {
    const button = mount({ href: PASSWORD_HREF, password: true }); button.press(); await button.submit();
    expect(statuses(button.render())).toEqual(['암호화 엑셀 101행을 내려받았습니다.']);
    button.press();
    expect(statuses(button.render())).toEqual([]); expect(button.dialog()).toBeDefined();
  });
});

describe('password 모드 + requestScope', () => {
  beforeEach(() => { mocks.fetch.mockImplementation(async () => encrypted()); });
  it('요청 직전에만 범위를 잡는다 — 비밀번호 검증에 걸린 제출은 범위를 쓰지 않는다', async () => {
    const capture = vi.fn(() => () => true);
    const button = mount({ href: PASSWORD_HREF, password: true, requestScope: { capture } }); button.press();
    passwords = { password: 'abc', passwordConfirmation: 'abc' }; await button.submit();
    expect(capture).not.toHaveBeenCalled(); expect(mocks.fetch).not.toHaveBeenCalled();
    passwords = { password: 'SyntheticQA-26!', passwordConfirmation: 'SyntheticQA-26!' }; await button.submit();
    expect(capture).toHaveBeenCalledOnce(); expect(capture.mock.invocationCallOrder[0]).toBeLessThan(mocks.fetch.mock.invocationCallOrder[0]);
    expect(mocks.fetch.mock.calls[0][1]).toMatchObject({ signal: expect.any(AbortSignal) });
  });
  it('React 재렌더 전에 연속으로 제출해도 요청은 한 번이다', async () => {
    let finish!: (value: Response) => void; mocks.fetch.mockReturnValue(new Promise(done => { finish = done; }));
    const button = mount({ href: PASSWORD_HREF, password: true, requestScope: scope }); button.press();
    const send = button.render().find(node => node.type === 'form')!.props.onSubmit as (event: unknown) => Promise<void>;
    const event = { preventDefault() {}, currentTarget: { reset: mocks.reset } }, first = send(event), second = send(event);
    expect(mocks.fetch).toHaveBeenCalledOnce(); expect(mocks.reset).toHaveBeenCalledOnce();
    finish(encrypted()); await Promise.all([first, second]);
    expect(mocks.click).toHaveBeenCalledOnce();
  });
  it('범위를 잡지 못하면 요청하지 않는다', async () => {
    valid = false;
    const button = mount({ href: PASSWORD_HREF, password: true, requestScope: scope }); button.press(); await button.submit();
    expect(mocks.fetch).not.toHaveBeenCalled(); expect(mocks.click).not.toHaveBeenCalled(); expect(button.trigger().props.disabled).toBe(false);
  });
  it('범위가 바뀐 뒤 도착한 fetch 결과는 읽지도 않고 폐기한다', async () => {
    let finish!: (value: Response) => void; mocks.fetch.mockReturnValue(new Promise(done => { finish = done; }));
    const late = encrypted(), blob = vi.spyOn(late, 'blob');
    const button = mount({ href: PASSWORD_HREF, password: true, requestScope: scope }); button.press(); const task = button.submit();
    valid = false; finish(late); await task;
    expect(blob).not.toHaveBeenCalled(); expect(mocks.createUrl).not.toHaveBeenCalled(); expect(mocks.click).not.toHaveBeenCalled();
    expect(statuses(button.render())).toEqual([]);
  });
  it('blob 읽기 도중 범위가 바뀌어도 다운로드를 만들지 않는다', async () => {
    let finish!: (value: Blob) => void; const result = encrypted(); vi.spyOn(result, 'blob').mockReturnValue(new Promise(done => { finish = done; })); mocks.fetch.mockResolvedValue(result);
    const button = mount({ href: PASSWORD_HREF, password: true, requestScope: scope }); button.press(); const task = button.submit();
    await settle(); valid = false; finish(new Blob(['encrypted'])); await task;
    expect(mocks.createUrl).not.toHaveBeenCalled(); expect(mocks.click).not.toHaveBeenCalled();
  });
  it('언마운트는 진행 중인 요청을 중단하고 늦은 응답을 폐기한다', async () => {
    let finish!: (value: Response) => void; mocks.fetch.mockReturnValue(new Promise(done => { finish = done; }));
    const button = mount({ href: PASSWORD_HREF, password: true, requestScope: scope }); button.press(); const task = button.submit();
    const signal = mocks.fetch.mock.calls[0][1].signal as AbortSignal; expect(signal.aborted).toBe(false);
    unmount();
    expect(signal.aborted).toBe(true); finish(encrypted()); await task;
    expect(mocks.click).not.toHaveBeenCalled();
  });
});
