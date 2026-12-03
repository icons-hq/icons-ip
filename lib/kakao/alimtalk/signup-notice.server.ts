import 'server-only';

import { after } from 'next/server';
import type { createServiceClient } from '@/lib/supabase/service';
import { completeAlimtalkDelivery, parseAlimtalkClaim, sendClaimedAlimtalk } from './delivery.server';
import { createNhnAlimtalkSender, kakaoAlimtalkConfig } from './nhn.server';

/** 이메일·소셜 가입의 공통 완료 지점. 발송이 꺼져 있거나 새 RPC를 사용할 수 없으면 기존 가입 절차가 처리한다. */
export async function completeOnboardingWithSignupNotice(
  service: ReturnType<typeof createServiceClient>, userId: string, requirePhone: boolean,
) {
  const args = { p_user_id: userId, p_require_phone: requirePhone };
  const config = kakaoAlimtalkConfig();
  const code = config?.templateCodes.signup_completed;
  if (config && code) {
    try {
      const completion = await service.rpc('service_complete_member_onboarding_with_signup_notice', args);
      if (!completion.error) {
        const claim = parseAlimtalkClaim(completion.data);
        if (claim.ok) {
          after(async () => {
            const result = await sendClaimedAlimtalk({
              claim, sender: createNhnAlimtalkSender(config), templateCode: code, parameters: {},
              complete: (value, outcome) => completeAlimtalkDelivery(service, value, outcome),
              onRecordFailure: () => console.error('[alimtalk] signup delivery_record_failed'),
            });
            if (result.status !== 'sent') console.error('[alimtalk] signup not sent:', result.error);
          });
        }
        return { error: null };
      }
    } catch {
      // 응답을 잃었을 때도 기존 완료 함수는 완료 시각을 보존하고 알림톡을 다시 보내지 않는다.
    }
    // 원래 RPC가 같은 가입 조건을 다시 검사한다. 발송 권한·장부 오류가 회원가입을 막지 않는다.
    console.error('[alimtalk] signup notice unavailable');
  }
  const { error } = await service.rpc('service_complete_member_onboarding_v2', args);
  return { error };
}
