'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { adminListExportFileNameFromDisposition } from '@/lib/admin/list-export';
import { EXPORT_PASSWORD_HINT, EXPORT_PASSWORD_MAX_LENGTH, EXPORT_PASSWORD_MIN_LENGTH, exportPasswordError } from '@/lib/admin/export-password';
import { CustomerServiceDialog } from './screens/CustomerServiceDialog';
import { Download } from 'lucide-react';
import { Button } from '@/components/admin/kit/ui/button';
import { Input } from '@/components/admin/kit/ui/input';

const SESSION_MESSAGE = '로그인이 만료되었거나 권한이 없습니다. 화면을 새로고침한 뒤 다시 시도해주세요.';
const FALLBACK_MESSAGE = '파일을 만들지 못했습니다. 잠시 후 다시 내려받아 주세요.';
/** Optional UI lifetime only; the server still authenticates every request. */
export interface WorkbookRequestScope { capture(): (() => boolean) | null }
export async function adminListExportResponseError(response: Response) {
  try {
    const body: unknown = await response.json();
    if (body && typeof body === 'object' && typeof (body as { error?: unknown }).error === 'string') {
      const message = (body as { error: string }).error.trim();
      if (message) return message;
    }
  } catch { /* A sign-in redirect can return HTML. */ }
  if (response.redirected || [401, 403, 404].includes(response.status)) return SESSION_MESSAGE;
  return FALLBACK_MESSAGE;
}

/**
 * 관리자 엑셀 다운로드 버튼. 2026-12-02 사용자 결정 "계좌 파일만 유지": 계좌번호가 담기는 파일(`password`)만
 * 파일을 열 비밀번호를 정하는 창을 띄우고, 나머지는 누르면 바로 내려받는다.
 * 어느 쪽이든 같은 출처 JSON POST이고, 비밀번호는 비제어 입력과 그 POST 본문에만 있다.
 */
export function WorkbookDownloadButton({ href, label, disabled = false, describedBy, password = false, requestScope }: {
  href: string; label: string; disabled?: boolean; describedBy?: string; password?: boolean; requestScope?: WorkbookRequestScope;
}) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const hintId = useId();
  const alive = useRef(true), busy = useRef(false), generation = useRef(0), activeRequest = useRef<AbortController | null>(null);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; activeRequest.current?.abort(); };
  }, []);
  async function requestFile(body: Record<string, unknown>) {
    const scopeValid = requestScope?.capture();
    if (requestScope && !scopeValid) return;
    const currentGeneration = ++generation.current, controller = requestScope ? new AbortController() : null;
    const current = () => !requestScope || alive.current && generation.current === currentGeneration && Boolean(scopeValid?.());
    busy.current = true; activeRequest.current = controller;
    setPending(true); setError(''); setMessage('');
    try {
      const response = await fetch(href, {
        method: 'POST', cache: 'no-store', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (!current()) return;
      if (!response.ok || response.redirected || response.headers.get('x-icons-export-encryption') !== (password ? 'ECMA-376-Agile' : 'none')
        || !(response.headers.get('content-type') ?? '').includes('spreadsheetml.sheet')) {
        const message = await adminListExportResponseError(response);
        if (current()) setError(message);
        return;
      }
      const blob = await response.blob();
      if (!current()) return;
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a'); anchor.href = url;
      anchor.download = adminListExportFileNameFromDisposition(response.headers.get('content-disposition'), 'xsquare.xlsx');
      document.body.append(anchor); anchor.click(); anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      const count = response.headers.get('x-icons-export-rows');
      const rows = count === null ? null : Number(count);
      const kind = password ? '암호화 엑셀' : '엑셀';
      setMessage(rows !== null && Number.isSafeInteger(rows) && rows >= 0
        ? `${kind} ${rows.toLocaleString('ko-KR')}행을 내려받았습니다.` : `${kind} 파일을 내려받았습니다.`);
      setOpen(false);
    } catch {
      if (current()) setError(password ? '연결이 끊겨 파일을 받지 못했습니다. 비밀번호를 다시 입력해 내려받아 주세요.' : '연결이 끊겨 파일을 받지 못했습니다. 다시 내려받아 주세요.');
    } finally {
      busy.current = false;
      if (activeRequest.current === controller) activeRequest.current = null;
      if (current()) setPending(false);
    }
  }
  function start() {
    if (pending || requestScope && busy.current) return;
    setMessage(''); setError('');
    if (password) setOpen(true);
    else void requestFile({});
  }
  async function submitPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || requestScope && busy.current) return;
    const form = event.currentTarget;
    const input = new FormData(form);
    const value = input.get('password');
    const confirmation = input.get('passwordConfirmation');
    // Clear before awaiting any work, including validation failure or network failure.
    form.reset();
    input.delete('password'); input.delete('passwordConfirmation');
    const invalid = exportPasswordError(value, confirmation);
    if (invalid) { setError(invalid); return; }
    await requestFile({ password: value, passwordConfirmation: confirmation });
  }
  return <>
    <Button aria-describedby={describedBy} disabled={disabled || pending} onClick={start} size="sm" type="button" variant="outline">
      <Download aria-hidden="true" />{pending && !password ? '파일 만드는 중…' : label}
    </Button>
    {message ? <span className="text-xs text-muted-foreground" role="status">{message}</span> : null}
    {error && !open ? <span className="text-xs text-destructive" role="alert">{error}</span> : null}
    {open ? <CustomerServiceDialog title="엑셀 비밀번호 설정" busy={pending}
      onClose={() => { setOpen(false); setError(''); }}>
      <form autoComplete="off" className="flex flex-col gap-4" data-admin-encrypted-export="" onSubmit={submitPassword}>
        <p>현재 검색 조건의 최신 목록을 내려받습니다. 계좌번호가 담긴 파일이라 열 때 쓸 비밀번호를 정해주세요.</p>
        <p className="text-muted-foreground" id={hintId}>{EXPORT_PASSWORD_HINT}</p>
        <label className="flex flex-col gap-1.5 font-medium">비밀번호<Input aria-describedby={hintId} autoComplete="new-password" autoFocus data-dialog-autofocus="" disabled={pending}
          maxLength={EXPORT_PASSWORD_MAX_LENGTH} minLength={EXPORT_PASSWORD_MIN_LENGTH} name="password" required spellCheck={false} type="password" /></label>
        <label className="flex flex-col gap-1.5 font-medium">비밀번호 확인<Input aria-describedby={hintId} autoComplete="new-password" disabled={pending}
          maxLength={EXPORT_PASSWORD_MAX_LENGTH} minLength={EXPORT_PASSWORD_MIN_LENGTH} name="passwordConfirmation" required spellCheck={false} type="password" /></label>
        <p className="text-xs text-muted-foreground">비밀번호는 저장하지 않습니다. 잊어버리면 새 비밀번호로 다시 내려받아 주세요. 개인정보가 담긴 파일은 업무에 필요한 기간만 보관해주세요.</p>
        {error ? <p className="text-sm text-destructive" role="alert">{error}</p> : null}
        <div className="flex justify-end gap-2">
          <Button disabled={pending} onClick={() => { setOpen(false); setError(''); }} type="button" variant="outline">취소</Button>
          <Button disabled={pending} type="submit">{pending ? '암호화 파일 만드는 중…' : '암호화 엑셀 다운로드'}</Button>
        </div>
      </form>
    </CustomerServiceDialog> : null}
  </>;
}
