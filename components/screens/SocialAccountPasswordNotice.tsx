import Link from 'next/link';
import { SocialMark, type SocialMarkProvider } from '@/components/auth/SocialMark';
import { WcButton } from '@/components/wc/WcButton';

/* 로그인 화면의 SNS 버튼과 같은 이름·순서(Google·카카오·Apple). */
const SOCIAL_PROVIDERS: ReadonlyArray<{ provider: SocialMarkProvider; label: string }> = [
  { provider: 'google', label: 'Google' },
  { provider: 'kakao', label: '카카오' },
  { provider: 'apple', label: 'Apple' },
];

/** 계정 기록(identities)의 가입 수단 중 로그인 화면에 버튼이 있는 것만, 로그인 화면 버튼 순서로. */
export function socialSignInProviders(providers: readonly string[] | null | undefined) {
  const linked = new Set(providers ?? []);
  return SOCIAL_PROVIDERS.filter(({ provider }) => linked.has(provider));
}

/*
 * 이메일 로그인 수단(email identity)이 없는 소셜 전용 계정이 /update-password에 왔을 때 폼 대신 보이는 안내.
 * 재설정 링크로 들어왔어도 이미 로그인된 상태라, 비밀번호를 만들지 않고 원래 가던 곳으로 보낸다.
 * 고객은 어떤 SNS로 가입했는지 잊곤 한다(2026-12-01 CS: Apple 가입을 이메일 가입으로 기억하고 비밀번호를 찾았다) —
 * 실제 가입 수단과, 로그인 화면에서 누를 버튼 모양을 그대로 보여 준다.
 */
export function SocialAccountPasswordNotice({ next, providers }: { next: string; providers?: readonly string[] }) {
  const signIns = socialSignInProviders(providers);
  const names = signIns.map(({ label }) => label).join('·');

  return (
    <main className="wc-root wc-auth">
      <div className="wc-auth__panel">
        <p className="wc-auth__step-note">
          <Link href="/">X SQUARE</Link>
        </p>
        <h1 className="wc-auth__title wc-auth__title--sub">{names ? `${names}로 가입한 계정이에요` : 'SNS로 가입한 계정이에요'}</h1>
        {signIns.length > 0 ? <>
          <p className="wc-auth__lede">
            이 계정은 비밀번호가 없어요. 다음부터는 로그인 화면 아래쪽 &lsquo;SNS 계정으로 로그인&rsquo;에서 {names} 버튼을 눌러주세요.
          </p>
          <div aria-hidden className="wc-auth__social-row">
            {signIns.map(({ provider }) => (
              <span className={`wc-auth__social-btn wc-auth__social-btn--${provider} wc-auth__social-btn--sample`} key={provider}>
                <SocialMark provider={provider} />
              </span>
            ))}
          </div>
        </> : (
          <p className="wc-auth__lede">
            SNS로 가입한 계정은 비밀번호를 설정할 수 없어요. 로그인할 때는 가입한 SNS 계정(Google·카카오·Apple)을 사용해주세요.
          </p>
        )}
        <p className="wc-auth__lede">지금은 로그인된 상태예요.</p>
        <WcButton href={next} variant="primary">계속하기</WcButton>
      </div>
    </main>
  );
}
