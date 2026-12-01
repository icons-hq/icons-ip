import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { RecoveryLinkConfirm } from '@/components/screens/RecoveryLinkConfirm';
import { passwordResetErrorLoginPath } from '@/lib/auth/onboarding';

type PageProps = {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
};

/* 주소에 메일 링크의 토큰이 실려 있다 — 검색에 싣지 않고, 다른 사이트로 나가는 요청에 주소를 넘기지 않는다.
   'no-referrer'는 같은 사이트 form POST의 Origin까지 'null'로 바꿔 콜백의 출처 확인을 흐리므로 'same-origin'으로 둔다. */
export const metadata: Metadata = {
  title: '비밀번호 재설정 — 엑스스퀘어',
  robots: { index: false, follow: false },
  referrer: 'same-origin',
};

const TOKEN_HASH_PATTERN = /^[A-Za-z0-9_-]{1,512}$/;

function firstParam(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

export default async function Page({ searchParams }: PageProps) {
  const params = (await searchParams) ?? {};
  const tokenHash = firstParam(params.token_hash);
  if (!tokenHash || !TOKEN_HASH_PATTERN.test(tokenHash)) redirect(passwordResetErrorLoginPath('missing_code'));
  if (firstParam(params.type) !== 'recovery') redirect(passwordResetErrorLoginPath('browser_mismatch'));

  return <RecoveryLinkConfirm tokenHash={tokenHash} />;
}
