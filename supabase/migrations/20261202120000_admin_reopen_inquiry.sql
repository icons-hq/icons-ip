-- 상담 다시 열기 (2026-12-02 CS 요청).
--
-- '상담 완료'로 닫은 문의는 운영자 답변(admin_send_inquiry_chat_message·admin_answer_inquiry)과 고객 답장(append_inquiry_message)이
-- 모두 inquiry_closed로 거절돼, 완료 뒤 안내가 바뀌어도(판매 첫날 해외 카드 결제가 열린 경우) 운영자가 같은 고객에게 다시 연락할 길이
-- 없었다. 이 함수는 닫힌 문의를 '답변 완료'(고객 차례) 상태로 되돌린다. 그 뒤 운영자는 기존 상담 화면에서 메시지를 보내고,
-- 고객은 같은 문의에 답할 수 있다(고객이 답하면 append_inquiry_message가 'open'으로 돌려 대기열에 올린다).
--
--  * 권한: 상담 완료와 같은 cs.manage 쓰기.
--  * 닫혀 있지 않으면 아무것도 바꾸지 않는다(두 번 눌러도 오류로 돌아오지 않게 — 상담 완료와 같은 규칙).
--  * 상태 제약(inquiries_closed_at_check·inquiries_waiting_state_check)에 맞춰 closed_at을 비우고, 'answered'라 waiting_since는 비어 있다.
--  * 감사 기록 'admin.inquiry.reopened'(이전 상태·닫힌 시각).
begin;

create function public.admin_reopen_inquiry(target_inquiry_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := (select auth.uid());
  v_status text;
  v_closed_at timestamptz;
begin
  perform private.require_operator_capability('cs.manage', false);

  if v_actor is null or not public.has_operator_capability('cs.manage', false) then
    raise insufficient_privilege using message = 'staff_required';
  end if;

  select thread.status, thread.closed_at
  into v_status, v_closed_at
  from public.inquiries as thread
  where thread.id = target_inquiry_id
  for update;

  if not found then
    raise no_data_found using message = 'inquiry_not_found';
  end if;

  if v_status <> 'closed' then
    return;
  end if;

  update public.inquiries as thread
  set
    status = 'answered',
    closed_at = null,
    handled_by = coalesce(thread.handled_by, v_actor)
  where thread.id = target_inquiry_id;

  insert into public.audit_log (actor_id, action, target, diff)
  values (
    v_actor,
    'admin.inquiry.reopened',
    'inquiries:' || target_inquiry_id::text,
    jsonb_build_object('previousStatus', v_status, 'closedAt', v_closed_at)
  );
end;
$$;

revoke all on function public.admin_reopen_inquiry(uuid) from public, anon, authenticated, service_role;
grant execute on function public.admin_reopen_inquiry(uuid) to authenticated;

select private.register_operator_rpc_contract('public.admin_reopen_inquiry(uuid)'::regprocedure, 'cs.manage', 'write', false);

notify pgrst, 'reload schema';
commit;
