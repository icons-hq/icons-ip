import 'server-only';

/*
 * 탈퇴 처리한 회원의 카카오 로그인 '연결 끊기'(카카오 로그인 REST API, 어드민 키 방식).
 *
 * 탈퇴를 처리하면 DB가 우리 쪽 카카오 로그인 연결(auth.identities)을 지운다. 그것만으로는 회원의 카카오계정 '연결된 서비스'에
 * 엑스스퀘어가 남아 있으므로, 처리 본체가 지우기 전에 남겨 둔 카카오 회원번호로 카카오 쪽 연결도 끊는다(카카오 권장).
 * 끊으면 카카오가 SSF user-unlinked 알림을 보내지만 우리 identity는 이미 없어 `service_record_kakao_unlink`가 'no_member'로 끝난다.
 *
 * 어드민 키는 서버 env(KAKAO_ADMIN_KEY — 카카오 앱의 대표 어드민 키, 채널 연동과 같은 값)로만 받고 남기지 않는다.
 * 키가 없거나 형식이 어긋나면 'unconfigured'를 돌려주고, 호출부(cron)가 재시도 횟수를 늘리지 않고 다음에 다시 본다.
 */

const KAKAO_UNLINK_API = 'https://kapi.kakao.com/v1/user/unlink';
const KAKAO_TIMEOUT_MS = 5_000;
const ADMIN_KEY = /^[A-Za-z0-9]{16,128}$/;
const KAKAO_USER_ID = /^[1-9][0-9]{0,19}$/;
/** 카카오 오류 코드 -101: 앱에 연결되지 않은 사용자(이미 끊겼다) — 끊긴 상태가 목표라 성공으로 본다. */
const ALREADY_UNLINKED = -101;

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
type RuntimeEnvironment = Readonly<Record<string, string | undefined>>;

export type KakaoUserUnlinkResult =
  | { ok: true }
  | { ok: false; reason: 'unconfigured' | 'invalid_user' | 'http_error' | 'unexpected_response' | 'network_error'; status?: number; code?: number };

export function kakaoUnlinkAdminKey(env: RuntimeEnvironment = process.env): string | null {
  const key = env.KAKAO_ADMIN_KEY?.trim() ?? '';
  return ADMIN_KEY.test(key) ? key : null;
}

/** 카카오 회원번호 하나의 앱 연결을 끊는다. 던지지 않는다. */
export async function unlinkKakaoUser(
  kakaoUserId: string,
  deps: { adminKey?: string | null; fetch?: FetchLike } = {},
): Promise<KakaoUserUnlinkResult> {
  const adminKey = deps.adminKey === undefined ? kakaoUnlinkAdminKey() : deps.adminKey;
  if (!adminKey) return { ok: false, reason: 'unconfigured' };
  if (!KAKAO_USER_ID.test(kakaoUserId)) return { ok: false, reason: 'invalid_user' };
  const body = new URLSearchParams({ target_id_type: 'user_id', target_id: kakaoUserId });
  try {
    const response = await (deps.fetch ?? fetch)(KAKAO_UNLINK_API, {
      method: 'POST',
      headers: {
        Authorization: `KakaoAK ${adminKey}`,
        'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8',
      },
      body: body.toString(),
      cache: 'no-store',
      signal: AbortSignal.timeout(KAKAO_TIMEOUT_MS),
    });
    const payload = await response.json().catch(() => null) as { id?: unknown; code?: unknown } | null;
    if (response.ok) {
      return payload && String(payload.id) === kakaoUserId ? { ok: true } : { ok: false, reason: 'unexpected_response', status: response.status };
    }
    const code = typeof payload?.code === 'number' ? payload.code : undefined;
    if (code === ALREADY_UNLINKED) return { ok: true };
    return { ok: false, reason: 'http_error', status: response.status, ...(code !== undefined ? { code } : {}) };
  } catch {
    return { ok: false, reason: 'network_error' };
  }
}
