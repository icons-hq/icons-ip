'use client';

import { useActionState } from 'react';
import {
  cancelMemberWithdrawalAction,
  requestMemberWithdrawalAction,
  type MemberWithdrawalActionState,
} from '@/app/settings/actions';
import { WcButton } from '@/components/wc/WcButton';
import {
  formatMemberWithdrawalDate,
  INQUIRY_WITHDRAWAL_SCOPE,
  MEMBER_WITHDRAWAL_GRACE_DAYS,
  MEMBER_WITHDRAWAL_REASONS,
  type AccountDeletionBlocker,
  type MemberWithdrawalLosses,
  type MemberWithdrawalPresentation,
} from '@/lib/account-deletion';
import { ACCOUNT_INQUIRY_PATH } from '@/lib/auth/onboarding';

interface AccountDeletionPanelProps {
  presentation: MemberWithdrawalPresentation;
  requestKey: string;
}

const emptyState: MemberWithdrawalActionState = {};
/** 바로 탈퇴(유예 없이)를 원하거나 화면을 쓸 수 없을 때 받는 1:1 문의(유형 '계정'). 정지·온보딩 미완료 회원도 쓸 수 있다. */
export const ACCOUNT_DELETION_INQUIRY_HREF = ACCOUNT_INQUIRY_PATH;
/** 오래된 세션이면 다시 로그인한 뒤 이 화면으로 돌아온다(로그인 화면이 reauth=1이면 로그인돼 있어도 폼을 다시 보인다). */
export const ACCOUNT_DELETION_REAUTH_HREF = '/login?next=%2Fsettings%2Fdelete-account&reauth=1';

const blockerLabels: Record<AccountDeletionBlocker['code'], string> = {
  active_order: '진행 중인 상품 주문',
  active_received_gift: '받은 선물의 배송·취소 처리',
  active_shipping_collect: '착불 수납·환급 확인',
  active_claim_fee: '반품·교환 배송비 청구·반환 확인',
  subscription_active: '정기배송 해지',
  subscription_payment_pending: '정기배송 결제 확인',
  billing_registration_pending: '정기결제 카드 등록 확인',
  billing_card_cleanup: '정기결제 카드 해지',
  active_cancellation: '상품 취소·환급 처리',
  active_order_payment: '상품 결제 확인',
  active_ticket_payment: '티켓 결제 확인',
  active_payment_attempt: '결제 확인',
  active_order_refund: '상품 환불·송금 처리',
  active_ticket_refund: '티켓 환급 처리',
  active_refund: '환불·송금 확인',
  active_ticket: '이용 전 티켓',
  active_ticket_cancellation: '티켓 취소·환급 처리',
  staff_handover: '운영 권한 인계',
  not_available: '탈퇴 신청 준비',
};

function BlockerList({ blockers }: { blockers: AccountDeletionBlocker[] }) {
  return (
    <ul>
      {blockers.map((blocker) => (
        <li key={blocker.code}>
          <a href={blocker.path}>{blockerLabels[blocker.code]} {blocker.count.toLocaleString('ko-KR')}건</a>
        </li>
      ))}
    </ul>
  );
}

/** 탈퇴가 처리되면 사라지는 것. 0인 항목은 말하지 않는다. */
function lossLine(losses: MemberWithdrawalLosses): string | null {
  const parts = [
    losses.storeCredit > 0 ? `적립금 ${losses.storeCredit.toLocaleString('ko-KR')}원` : null,
    losses.coupons > 0 ? `쿠폰 ${losses.coupons.toLocaleString('ko-KR')}장` : null,
    losses.coins > 0 ? `출석 코인 ${losses.coins.toLocaleString('ko-KR')}개` : null,
  ].filter(Boolean);
  return parts.length ? `탈퇴가 처리되면 지금 가진 ${parts.join(' · ')}은 사라지고 다시 쓸 수 없어요.` : null;
}

function Feedback({ state }: { state: MemberWithdrawalActionState }) {
  if (state.error) {
    return (
      <div className="account-deletion-feedback account-deletion-feedback--error" role="alert">
        {state.error}
        {state.reauth ? <> <a href={ACCOUNT_DELETION_REAUTH_HREF}>다시 로그인하기</a></> : null}
      </div>
    );
  }
  if (state.message) {
    return <div className="account-deletion-feedback account-deletion-feedback--success" role="status">{state.message}</div>;
  }
  return null;
}

interface ActionBinding {
  state: MemberWithdrawalActionState;
  action: (formData: FormData) => void;
  pending: boolean;
}

function ScheduledView({ presentation, cancel }: {
  presentation: MemberWithdrawalPresentation;
  cancel: ActionBinding;
}) {
  const scheduledDate = presentation.scheduledFor ? formatMemberWithdrawalDate(presentation.scheduledFor) : '';
  return (
    <div className="account-deletion-guide" data-member-withdrawal="scheduled">
      <div className="account-deletion-feedback account-deletion-feedback--processing" role="status">
        {presentation.due && presentation.pendingBlockers.length > 0
          ? '탈퇴 신청 기간이 지났어요. 아래 진행 중인 거래가 끝나면 바로 탈퇴가 처리돼요.'
          : scheduledDate ? `탈퇴 신청이 접수됐어요. ${scheduledDate}에 탈퇴가 처리돼요.` : '탈퇴 신청이 접수됐어요.'}
      </div>
      <ul className="account-deletion-facts">
        <li>처리일 전까지 언제든 철회할 수 있어요. 철회하면 지금처럼 이용할 수 있어요.</li>
        <li>그동안 새로 주문할 수는 없지만, 이미 한 주문의 배송 조회·취소·반품·교환과 1:1 문의는 그대로 이용할 수 있어요.</li>
        <li>광고성 정보 수신 동의는 신청할 때 철회됐어요. 탈퇴를 철회해도 다시 동의하기 전에는 광고를 보내지 않아요.</li>
      </ul>
      {presentation.pendingBlockers.length > 0 ? (
        <div className="account-deletion-blockers">
          <p>아래 거래가 모두 끝난 뒤 탈퇴가 처리돼요.</p>
          <BlockerList blockers={presentation.pendingBlockers} />
        </div>
      ) : null}
      <form action={cancel.action} className="account-deletion-form">
        <WcButton disabled={cancel.pending} type="submit" variant="primary">{cancel.pending ? '철회 중' : '탈퇴 철회'}</WcButton>
      </form>
      {cancel.state.error ? <Feedback state={{ error: cancel.state.error }} /> : null}
    </div>
  );
}

function RequestView({ presentation, requestKey, request, feedback }: AccountDeletionPanelProps & {
  request: ActionBinding;
  /** 방금 한 철회의 결과(철회 메시지). */
  feedback: MemberWithdrawalActionState;
}) {
  const loss = lossLine(presentation.losses);
  const blocked = presentation.requestBlockers.length > 0;
  const needsReauth = !presentation.recentAuth || request.state.reauth === true;
  return (
    <div className="account-deletion-guide" data-member-withdrawal="none">
      {feedback.message ? <Feedback state={{ message: feedback.message }} /> : null}
      <ul className="account-deletion-facts">
        <li>신청하면 {MEMBER_WITHDRAWAL_GRACE_DAYS}일 뒤에 탈퇴가 처리되고, 그 전까지는 언제든 철회할 수 있어요.</li>
        <li>기다리는 동안 새로 주문할 수는 없지만, 이미 한 주문의 배송 조회·취소·반품·교환과 1:1 문의는 그대로 이용할 수 있어요. 진행 중인 주문이 있으면 모두 끝난 뒤 처리돼요.</li>
        <li>신청하면 광고성 정보 수신 동의는 바로 철회돼요.</li>
        {loss ? <li>{loss}</li> : null}
        <li>처리되면 이 계정으로 다시 로그인할 수 없고, {INQUIRY_WITHDRAWAL_SCOPE.posts}은 지워지지 않고 작성자가 &lsquo;{INQUIRY_WITHDRAWAL_SCOPE.anonymizedName}&rsquo;으로 보여요. 지우고 싶은 리뷰는 신청 전에 직접 삭제해 주세요.</li>
        <li>관련 법에 따라 {INQUIRY_WITHDRAWAL_SCOPE.transactionRecords}은 5년, {INQUIRY_WITHDRAWAL_SCOPE.inquiries}은 3년 동안 따로 보관한 뒤 파기하고, {INQUIRY_WITHDRAWAL_SCOPE.rejoin}.</li>
        <li>{MEMBER_WITHDRAWAL_GRACE_DAYS}일을 기다리지 않고 바로 탈퇴하려면 <a href={ACCOUNT_DELETION_INQUIRY_HREF}>1:1 문의</a>로 요청해 주세요.</li>
      </ul>

      {blocked ? (
        <div className="account-deletion-blockers">
          <p>탈퇴를 신청하기 전에 아래 항목을 먼저 정리해 주세요.</p>
          <BlockerList blockers={presentation.requestBlockers} />
        </div>
      ) : presentation.pendingBlockers.length > 0 ? (
        <div className="account-deletion-blockers">
          <p>진행 중인 거래는 신청 뒤에도 그대로 진행되고, 모두 끝난 뒤 탈퇴가 처리돼요.</p>
          <BlockerList blockers={presentation.pendingBlockers} />
        </div>
      ) : null}

      {blocked ? null : needsReauth ? (
        <div className="account-deletion-form">
          <p className="account-deletion-description">안전을 위해 다시 로그인한 뒤 신청할 수 있어요.</p>
          <WcButton href={ACCOUNT_DELETION_REAUTH_HREF} variant="primary">다시 로그인하고 탈퇴 신청하기</WcButton>
        </div>
      ) : (
        <form action={request.action} className="account-deletion-form">
          <input name="requestKey" type="hidden" value={requestKey} />
          <fieldset className="account-deletion-reasons">
            <legend>떠나시는 이유를 알려 주세요(선택)</legend>
            {MEMBER_WITHDRAWAL_REASONS.map((reason) => (
              <label key={reason.code}>
                <input name="reason" type="radio" value={reason.code} /> {reason.label}
              </label>
            ))}
          </fieldset>
          <label className="account-deletion-confirm">
            <input name="confirmed" required type="checkbox" value="yes" /> 위 안내를 확인했고, 30일 뒤 탈퇴가 처리될 때까지 회원 정보가 보관되는 데 동의해요
          </label>
          <button className="wc-btn account-deletion-submit" disabled={request.pending} type="submit">
            {request.pending ? '신청 중' : '탈퇴 신청'}
          </button>
        </form>
      )}
      {request.state.error ? <Feedback state={request.state} /> : null}
    </div>
  );
}

/**
 * 회원 탈퇴 패널(설정 하단·/settings/delete-account). 신청·철회 결과는 이 패널이 들고 있어, 서버가 새 상태(예정·없음)로 다시 그려
 * 아래 화면이 바뀌어도 방금 한 일의 메시지가 남는다. 어느 화면을 그릴지는 서버가 준 상태가 정한다.
 */
export function AccountDeletionPanel({ presentation, requestKey }: AccountDeletionPanelProps) {
  const [requestState, request, requesting] = useActionState(requestMemberWithdrawalAction, emptyState);
  /* 신청 결과(접수)는 예정 화면의 상태 상자가 말한다. 철회 결과는 다시 그려진 신청 화면 맨 위에 남긴다. */
  const [cancelState, cancel, cancelling] = useActionState(cancelMemberWithdrawalAction, emptyState);
  /* 신청·철회 액션은 화면 경로를 다시 검증하므로 같은 응답에 서버가 새 상태를 함께 내려준다 — 화면은 그 상태만 따른다. */
  const current = presentation;
  return (
    <section className="account-deletion-panel col">
      <h2 className="account-deletion-title">회원 탈퇴</h2>
      {!current.available ? (
        <div className="account-deletion-guide">
          <p className="account-deletion-description">
            지금은 탈퇴 신청 화면을 불러오지 못했어요. 잠시 뒤 다시 열거나, 1:1 문의(유형 &lsquo;계정&rsquo;)로 탈퇴를 요청해 주세요.
          </p>
          <WcButton href={ACCOUNT_DELETION_INQUIRY_HREF} variant="primary">1:1 문의로 탈퇴 요청하기</WcButton>
        </div>
      ) : current.state === 'scheduled' ? (
        <ScheduledView cancel={{ state: cancelState, action: cancel, pending: cancelling }} presentation={current} />
      ) : (
        <RequestView feedback={cancelState} presentation={current} request={{ state: requestState, action: request, pending: requesting }} requestKey={requestKey} />
      )}
    </section>
  );
}
