import Link from 'next/link';
import { WcButton } from '@/components/wc/WcButton';
import { AUTH_RECOVERY_CALLBACK_PATH } from '@/lib/auth/onboarding';

/*
 * 재설정을 요청하지 않은 브라우저(메일 앱 안 브라우저 등)에서 연 재설정 링크의 확인 화면. 메일 보안 검사기가 링크를
 * 미리 열어도 한 번뿐인 토큰이 쓰이지 않도록, 고객이 버튼을 눌러야(POST) 콜백이 토큰을 검증한다.
 */
export function RecoveryLinkConfirm({ tokenHash }: { tokenHash: string }) {
  return (
    <main className="wc-root wc-auth">
      <div className="wc-auth__panel">
        <p className="wc-auth__step-note">
          <Link href="/">X SQUARE</Link>
        </p>
        <h1 className="wc-auth__title wc-auth__title--sub">비밀번호 재설정</h1>
        <p className="wc-auth__lede">버튼을 누르면 새 비밀번호를 정하는 화면으로 넘어가요.</p>
        <form action={AUTH_RECOVERY_CALLBACK_PATH} className="wc-auth__form" method="post">
          <input name="token_hash" type="hidden" value={tokenHash} />
          <input name="type" type="hidden" value="recovery" />
          <WcButton type="submit" variant="primary">
            비밀번호 재설정 계속하기
          </WcButton>
        </form>
        <p className="wc-auth__legal">직접 요청하지 않았다면 이 화면을 닫아주세요.</p>
      </div>
    </main>
  );
}
