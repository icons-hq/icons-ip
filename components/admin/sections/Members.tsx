'use client';

import { adminGoodsCopy } from '@/lib/admin/vocabulary';
import Link from 'next/link';
import { MemberVerificationLimitsPanel } from '@/components/admin/screens/MemberVerificationLimitsPanel';
import { Fragment, useActionState, useState, type FormEvent } from 'react';
import {
  adjustMemberLoyaltyAction,
  loadAdminMemberDetailAction,
  recalculateMemberLoyaltyAction,
  searchAdminMembersAction,
  suspendAdminMemberAction,
  unsuspendAdminMemberAction,
  type AdminMemberMutationActionState,
} from '@/app/admin/member-actions';
import {
  canModerateAdminMember,
  type AdminMemberDetail,
  type AdminMemberRole,
  type AdminMemberSummary,
} from '@/lib/admin/members';
import { Check, RefreshCw, Search, ShieldBan, User } from 'lucide-react';
import { Button } from '@/components/admin/kit/ui/button';
import { statusTone } from '@/lib/admin/status-tone';
import { Input } from '@/components/admin/kit/ui/input';
import { Table, TableBody, TableCell, TableHead, TableRow } from '@/components/admin/kit/ui/table';
import { LOYALTY_GRADES, isLoyaltyGrade, loyaltyGradeLabel } from '@/lib/loyalty';
import { loyaltyBasisSummary } from '@/lib/admin/loyalty-basis';
import { ErrorText, InlineNotice, SelectField, TextArea } from '../fields';
import { CONSOLE_FILTER_CARD_CLASS, CONSOLE_FILTER_FIELDS_CLASS, ConsoleFilterActions, ConsoleFilterField } from '../console/ConsoleFilterPanel';
import { CONSOLE_TABLE_FRAME_CLASS, ConsoleListCard, ConsoleTableHeader } from '../console/ConsoleListCard';
import { AdminNotice, AdminStatusBadge } from '../console/AdminKit';
import { ADMIN_COUNT_CARD_GRID_CLASS, AdminCountCard } from '../console/AdminCountCard';
import { ROW_DANGER_BUTTON_CLASS } from '../screens/cs-kit-classes';
import { confirmAdminSubmit } from '@/lib/admin/confirm';

const emptyMutationState: AdminMemberMutationActionState = {};
const dateFormatter = new Intl.DateTimeFormat('ko-KR', {
  dateStyle: 'medium',
  timeZone: 'Asia/Seoul',
});

function formatDate(value: string) {
  return dateFormatter.format(new Date(value));
}

export function confirmMemberSuspension(event: FormEvent<HTMLFormElement>) {
  confirmAdminSubmit(event, '이 회원을 정지하면 포스트·댓글 작성, 구매·예매, 게임 플레이를 새로 진행할 수 없습니다. 나중에 정지 해제로 풀 수 있습니다. 계속할까요?');
}

/** 권한 값(user·staff·admin)은 DB 계약이고 화면은 운영팀 말로 보인다. */
const MEMBER_ROLE_LABELS: Record<AdminMemberRole, string> = { user: '일반 회원', staff: '직원', admin: '관리자' };

function MemberRoleBadge({ role }: { role: AdminMemberRole }) {
  return <AdminStatusBadge tone={statusTone('memberRole', role)}>{MEMBER_ROLE_LABELS[role]}</AdminStatusBadge>;
}

/* 터치 화면에서는 운영 동작을 44px 이상으로 둔다(마우스에서는 kit 기본 크기). */
const TOUCH_TARGET_CLASS = 'pointer-coarse:min-h-11';

function MemberSuspensionControl({
  actor,
  member,
}: {
  actor: { id: string; role: AdminMemberRole };
  member: AdminMemberDetail;
}) {
  const [suspendState, suspendAction, suspendPending] = useActionState(
    suspendAdminMemberAction,
    emptyMutationState,
  );
  const [unsuspendState, unsuspendAction, unsuspendPending] = useActionState(
    unsuspendAdminMemberAction,
    emptyMutationState,
  );
  const canModerate = canModerateAdminMember({
    actorId: actor.id,
    memberId: member.id,
    moderation: member.moderation,
  });

  if (!canModerate) {
    return <AdminNotice tone="neutral">이 계정은 현재 권한으로 제재할 수 없습니다.</AdminNotice>;
  }

  if (suspendState.message || unsuspendState.message) {
    const state = suspendState.message ? suspendState : unsuspendState;
    return (
      <AdminNotice tone="success">
        <div className="flex flex-col gap-1.5">
          <InlineNotice state={state} />
          <span className="text-xs text-muted-foreground">
            이 회원에게 다른 작업을 이어서 하려면 회원을 다시 검색해 상세를 열어주세요.
          </span>
        </div>
      </AdminNotice>
    );
  }

  if (member.suspendedAt) {
    return (
      <div className="flex flex-col gap-3 rounded-lg border border-danger-border bg-danger-soft p-4">
        <div className="flex flex-col gap-1">
          <strong className="text-sm font-semibold text-destructive">정지된 계정</strong>
          <span className="text-xs text-muted-foreground tabular-nums">
            정지 시각 {new Date(member.suspendedAt).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' })}
          </span>
          <span className="text-sm wrap-anywhere">내부 사유: {member.suspensionReason ?? '기록 없음'}</span>
        </div>
        <form action={unsuspendAction} className="flex flex-wrap items-center gap-2">
          <input name="profileId" type="hidden" value={member.id} />
          <Button className={TOUCH_TARGET_CLASS} disabled={unsuspendPending} type="submit" variant="outline">
            <Check aria-hidden="true" /> {unsuspendPending ? '처리 중' : '정지 해제'}
          </Button>
          <InlineNotice state={unsuspendState} />
        </form>
      </div>
    );
  }

  return (
    <form
      action={suspendAction}
      className="flex flex-col gap-3 rounded-lg border p-4"
      onSubmit={confirmMemberSuspension}
    >
      <input name="profileId" type="hidden" value={member.id} />
      <TextArea
        error={suspendState.errors?.reason}
        label="내부 정지 사유"
        maxLength={200}
        name="reason"
        placeholder="운영자가 확인할 내부 사유를 입력하세요"
        required
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button className={TOUCH_TARGET_CLASS} disabled={suspendPending} type="submit" variant="destructive">
          <ShieldBan aria-hidden="true" /> {suspendPending ? '처리 중' : '회원 정지'}
        </Button>
        <InlineNotice state={suspendState} />
      </div>
    </form>
  );
}

function ConsentValue({ value }: { value: boolean }) {
  return <strong className={value ? 'font-semibold text-success' : 'font-semibold text-muted-foreground'}>{value ? '동의' : '미동의'}</strong>;
}

/*
 * 회원 등급 패널 (S7 #329). 산정의 진실원은 DB 재산정이고, 여기서는 수동
 * 보정(감사 이력 필수)과 트리거 실패 복구용 재산정만 연다. 등급명은 무료
 * Loyalty 어휘를 쓴다 — 멤버십·VIP·티어 금지(CONTEXT.md).
 */
function MemberLoyaltyPanel({ member }: { member: AdminMemberDetail }) {
  const [adjustState, adjustAction, adjustPending] = useActionState(
    adjustMemberLoyaltyAction,
    emptyMutationState,
  );
  const [recalcState, recalcAction, recalcPending] = useActionState(
    recalculateMemberLoyaltyAction,
    emptyMutationState,
  );

  const gradeLabel = isLoyaltyGrade(member.loyaltyGrade)
    ? loyaltyGradeLabel(member.loyaltyGrade)
    : member.loyaltyGrade.toUpperCase();

  return (
    <section className="flex flex-col gap-3 border-t pt-4">
      <div className="flex flex-wrap items-center gap-2">
        <strong className="text-sm font-semibold text-foreground">회원 등급</strong>
        <AdminStatusBadge>{gradeLabel}</AdminStatusBadge>
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">
        {loyaltyBasisSummary()} 보정 이력은 등급 이력·감사 기록에 남습니다.
      </p>
      <form action={adjustAction} className="flex flex-col gap-3">
        <input name="profileId" type="hidden" value={member.id} />
        <div className="max-w-xs">
          <SelectField
            defaultValue={isLoyaltyGrade(member.loyaltyGrade) ? member.loyaltyGrade : 'welcome'}
            error={adjustState.errors?.grade}
            label="보정 등급"
            name="grade"
          >
            {LOYALTY_GRADES.map((grade) => (
              <option key={grade} value={grade}>{loyaltyGradeLabel(grade)}</option>
            ))}
          </SelectField>
        </div>
        <TextArea
          error={adjustState.errors?.note}
          label="보정 사유 (오프라인 실적·분쟁 대응 등)"
          name="note"
          placeholder="예: 오프라인 팝업 구매 실적 반영"
          required
        />
        <Button className={`self-start ${TOUCH_TARGET_CLASS}`} disabled={adjustPending} type="submit">
          <Check aria-hidden="true" /> {adjustPending ? '보정 중' : '등급 보정'}
        </Button>
        <InlineNotice state={adjustState} />
      </form>
      <form action={recalcAction} className="flex flex-wrap items-center gap-2">
        <input name="profileId" type="hidden" value={member.id} />
        <Button className={TOUCH_TARGET_CLASS} disabled={recalcPending} type="submit" variant="outline">
          <RefreshCw aria-hidden="true" /> {recalcPending ? '재산정 중' : '실적으로 재산정'}
        </Button>
        <InlineNotice state={recalcState} />
      </form>
    </section>
  );
}

function MemberDetail({
  actor,
  member,
}: {
  actor: { id: string; role: AdminMemberRole };
  member: AdminMemberDetail;
}) {
  const counts = [
    [adminGoodsCopy('굿즈 주문'), member.goodsOrderCount],
    ['티켓 예매', member.ticketOrderCount],
    ['제출한 신고', member.submittedReportCount],
    ['받은 신고', member.receivedReportCount],
  ] as const;

  return (
    <article className="flex min-w-0 flex-col gap-5 rounded-xl border bg-card p-4 text-card-foreground sm:p-5">
      <div className="flex min-w-0 flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <strong className="text-base font-semibold text-foreground">@{member.nickname}</strong>
          <MemberRoleBadge role={member.role} />
          {member.suspendedAt && <AdminStatusBadge tone={statusTone('member', 'suspended')}>정지</AdminStatusBadge>}
        </div>
        <span className="text-sm tabular-nums wrap-anywhere">{member.email}</span>
        <span className="text-xs text-muted-foreground tabular-nums">
          가입 {formatDate(member.createdAt)}
        </span>
      </div>

      <section className="flex flex-col gap-2">
        <strong className="text-sm font-semibold text-foreground">현재 동의 상태</strong>
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
          <span>이용약관 <ConsentValue value={member.consents.terms} /></span>
          <span>개인정보 <ConsentValue value={member.consents.privacy} /></span>
          <span>마케팅 <ConsentValue value={member.consents.marketing} /></span>
        </div>
      </section>

      <section className="flex flex-col gap-2">
        <strong className="text-sm font-semibold text-foreground">운영 집계</strong>
        <div className={ADMIN_COUNT_CARD_GRID_CLASS}>
          {counts.map(([label, count]) => <AdminCountCard count={count} key={label} label={label} tone={label === '받은 신고' ? 'warning' : 'default'} />)}
        </div>
      </section>

      <MemberVerificationLimitsPanel key={member.id} profileId={member.id} nickname={member.nickname} initial={member.verificationLimits} />
      <MemberLoyaltyPanel key={`loyalty-${member.id}:${member.loyaltyGrade}`} member={member} />

      <MemberSuspensionControl
        actor={actor}
        key={`${member.id}:${member.suspendedAt ?? 'active'}`}
        member={member}
      />

      {/* 탈퇴는 이 펼침이 아니라 고객 상세의 '탈퇴 요청 처리'에서 한다(1:1 문의 번호로 처리, 고객 직접 신청의 예정도 거기서 본다). */}
      <section className="flex flex-col gap-2 border-t pt-4">
        <strong className="text-sm font-semibold text-foreground">회원 탈퇴</strong>
        <p className="text-sm text-muted-foreground">고객은 설정의 회원 탈퇴에서 직접 신청할 수 있어요(30일 뒤 처리). 1:1 문의로 바로 탈퇴를 요청한 고객은 고객 상세의 &apos;탈퇴 요청 처리&apos;에서 처리합니다.</p>
        <Link className="self-start text-sm font-medium text-primary underline-offset-4 hover:underline" href={`/admin/customers/${member.id}`}>고객 상세에서 탈퇴 처리</Link>
      </section>
    </article>
  );
}

/** 계정 상태 배지: 탈퇴(처리됨) > 탈퇴 예정(고객 직접 신청) > 정지 > 이용 중. 탈퇴 처리한 계정도 정지 상태라 탈퇴를 먼저 말한다. */
function MemberStatusBadge({ member }: { member: AdminMemberSummary }) {
  if (member.withdrawal === 'processed') return <AdminStatusBadge tone={statusTone('member', 'withdrawn')}>탈퇴</AdminStatusBadge>;
  if (member.withdrawal === 'scheduled') return <AdminStatusBadge tone={statusTone('member', 'withdrawal_scheduled')}>탈퇴 예정</AdminStatusBadge>;
  return <AdminStatusBadge tone={statusTone('member', member.suspendedAt ? 'suspended' : 'active')}>{member.suspendedAt ? '정지' : '이용 중'}</AdminStatusBadge>;
}

export function MembersSection({
  actor,
  initialMembers,
}: {
  actor: { id: string; role: AdminMemberRole };
  initialMembers: AdminMemberSummary[];
}) {
  const [searchState, searchAction, searchPending] = useActionState(searchAdminMembersAction, {
    members: initialMembers,
    query: '',
  });
  const [detailState, detailAction, detailPending] = useActionState(loadAdminMemberDetailAction, {
    member: null,
  });
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(
    detailState.member?.id ?? null,
  );
  const activeDetail = !searchPending
    && !detailPending
    && detailState.member?.id === selectedProfileId
    && searchState.members.some((member) => member.id === selectedProfileId)
    ? detailState.member
    : null;
  const suspendedCount = searchState.members.filter((member) => member.suspendedAt).length;
  /* 같은 검색에 맞지만 목록에 싣지 않은 회원 수. 조회가 전체 수를 주지 않으면 0이다(전체 수를 지어내지 않는다). */
  const hiddenMemberCount = Math.max(0, (searchState.members[0]?.totalCount ?? 0) - searchState.members.length);
  /* 지금 읽은 목록만 거른다(서버 재조회·URL 변경 없음). 정지 회원이 없는 검색 결과로 바뀌면 자동으로 풀린다. */
  const [suspendedOnly, setSuspendedOnly] = useState(false);
  const showingSuspended = suspendedOnly && suspendedCount > 0;
  const visibleMembers = showingSuspended ? searchState.members.filter((member) => member.suspendedAt) : searchState.members;

  return (
    <section className="flex min-w-0 flex-col gap-4" data-members-section="">
      <form
        action={searchAction}
        className={CONSOLE_FILTER_CARD_CLASS}
        onSubmit={() => setSelectedProfileId(null)}
      >
        <div className={CONSOLE_FILTER_FIELDS_CLASS}>
          <ConsoleFilterField className="min-w-[min(100%,20rem)] flex-1" htmlFor="member-query" label="회원 검색">
            <Input
              aria-describedby={searchState.errors?.query ? 'member-query-error' : undefined}
              aria-invalid={Boolean(searchState.errors?.query)}
              className={TOUCH_TARGET_CLASS}
              defaultValue={searchState.query}
              id="member-query"
              maxLength={100}
              name="query"
              placeholder="이메일 또는 닉네임"
            />
            <ErrorText id="member-query-error">{searchState.errors?.query}</ErrorText>
          </ConsoleFilterField>
        </div>
        <InlineNotice state={searchState} />
        {/* 조회 카드 바닥 줄 [초기화][검색]. 초기화는 검색어를 비우고 처음 목록을 다시 읽는다. */}
        <ConsoleFilterActions>
          <Button
            className={TOUCH_TARGET_CLASS}
            disabled={searchPending}
            onClick={(event) => {
              const form = event.currentTarget.form;
              const query = form?.elements.namedItem('query');
              if (query instanceof HTMLInputElement) query.value = '';
              form?.requestSubmit();
            }}
            type="button"
            variant="outline"
          >
            초기화
          </Button>
          <Button className={TOUCH_TARGET_CLASS} disabled={searchPending} type="submit" variant="soft">
            <Search aria-hidden="true" /> {searchPending ? '검색 중' : '검색'}
          </Button>
        </ConsoleFilterActions>
      </form>

      {/* 목록은 최근 가입순으로 앞의 일부만 싣는다. 더 있으면 전체 수와 함께 알려 "없는 회원"으로 읽히지 않게 한다. 정지 건수는 누르면 그 회원만 남기는 버튼이다. */}
      <ConsoleListCard
        actions={suspendedCount ? <Button aria-pressed={showingSuspended} className={ROW_DANGER_BUTTON_CLASS} onClick={() => setSuspendedOnly((value) => !value)} size="sm" type="button" variant="outline">{showingSuspended ? '전체 회원 보기' : `정지 ${suspendedCount.toLocaleString('ko-KR')}명만 보기`}</Button> : undefined}
        aria-label="회원 검색 결과"
        description={hiddenMemberCount > 0
          ? `최근 가입한 순서로 ${searchState.members.length.toLocaleString('ko-KR')}명만 보입니다. 나머지 ${hiddenMemberCount.toLocaleString('ko-KR')}명은 닉네임이나 이메일을 더 자세히 적어 검색하면 나옵니다. 이메일은 일부만 보이고, 전체 이메일과 운영 정보는 상세에서 확인합니다.`
          : '이메일은 일부만 보입니다. 전체 이메일과 운영 정보는 상세에서 확인합니다.'}
        title={<>회원 목록 <span className="text-sm font-normal text-muted-foreground tabular-nums">{`${hiddenMemberCount > 0 ? `전체 ${(searchState.members.length + hiddenMemberCount).toLocaleString('ko-KR')}명 중 ` : ''}${searchState.members.length.toLocaleString('ko-KR')}명 표시`}</span></>}
      >
        {searchState.members.length ? <div aria-label="회원 목록 가로 스크롤" className={`${CONSOLE_TABLE_FRAME_CLASS} [&>[data-slot=table-container]]:overflow-visible`} role="region" tabIndex={0}><Table className="min-w-[44rem]"><caption className="sr-only">회원 목록</caption>
          {/* 한 사람이 한 줄이다 — 이메일·가입일을 위아래로 나란히 훑어본다. */}
          <ConsoleTableHeader><TableRow className="hover:bg-transparent"><TableHead className="px-3">닉네임</TableHead><TableHead className="px-3">이메일</TableHead><TableHead className="px-3">가입일</TableHead><TableHead className="px-3">계정 상태</TableHead><TableHead className="px-3 text-right">운영 정보</TableHead></TableRow></ConsoleTableHeader>
          <TableBody>{visibleMembers.map((member) => (
            <Fragment key={member.id}>
              <TableRow>
                <TableCell className="px-3 whitespace-normal">
                  {/* 닉네임은 고객 상세(주문·문의 이력)로 간다. 줄 오른쪽 버튼은 이 화면에서 펼치는 회원 운영 정보 하나뿐이다. */}
                  <span className="flex flex-wrap items-center gap-2"><Link className="font-semibold underline-offset-4 hover:underline" href={`/admin/customers/${member.id}`}>@{member.nickname}</Link>{member.role !== 'user' ? <MemberRoleBadge role={member.role} /> : null}</span>
                </TableCell>
                <TableCell className="px-3 tabular-nums">{member.maskedEmail}</TableCell>
                <TableCell className="px-3 text-muted-foreground tabular-nums">{formatDate(member.createdAt)}</TableCell>
                {/* 고객 상세·매니저 관리와 같은 상태는 같은 배지다. */}
                <TableCell className="px-3"><MemberStatusBadge member={member} /></TableCell>
                <TableCell className="px-3 text-right"><form action={detailAction} onSubmit={() => setSelectedProfileId(member.id)}>
                  <input name="profileId" type="hidden" value={member.id} />
                  <Button aria-expanded={activeDetail?.id === member.id} className={TOUCH_TARGET_CLASS} disabled={detailPending} size="sm" type="submit" variant="outline">
                    <User aria-hidden="true" /> {detailPending ? '불러오는 중' : '상세'}
                  </Button>
                </form></TableCell>
              </TableRow>
              {/* 상세는 누른 줄 바로 아래에 연다 — 목록이 길어도 화면 밖에 생기지 않는다. */}
              {activeDetail?.id === member.id ? <TableRow className="hover:bg-transparent"><TableCell className="bg-muted/30 p-3 whitespace-normal" colSpan={5}><MemberDetail actor={actor} member={activeDetail} /></TableCell></TableRow> : null}
            </Fragment>
          ))}</TableBody></Table></div> : (
          <div className="py-10 text-center">
            <div className="text-sm font-semibold">검색 결과가 없습니다.</div>
            <p className="mt-1.5 text-sm text-muted-foreground">다른 이메일 또는 닉네임으로 검색해주세요.</p>
          </div>
        )}
        <InlineNotice state={detailState} />
      </ConsoleListCard>
    </section>
  );
}
