-- 반품·교환 요청에서 고객에게 1:1 문의 보내기 (2026-12-02 MD 요청).
--
-- 하자·오배송으로 접수한 반품을 회수해 보니 하자가 아니면 상품을 돌려보내고 왕복 배송비를 받아야 하는데, 운영자가 사이트를 통해
-- 신청한 고객에게 먼저 연락할 길이 없었다(1:1 문의는 고객만 열 수 있다). 이 함수는 요청 상세에서 운영자가 쓴 글로 그 고객의
-- 1:1 문의 대화를 새로 열고 첫 메시지를 운영자 답변으로 남긴다. 고객은 알림·메일을 받고 같은 문의에 답장하며, 이후 대화는
-- 기존 상담 화면(cs.manage)에서 이어 간다.
--
--  * 받는 사람: 요청한 고객. 선물 요청은 실제로 요청한 사람(받는 분일 수 있다, gift_claim_parties.actual_requester)이다.
--    받는 분은 보낸 분의 주문을 볼 수 없으므로 문의에 주문을 잇는 것은 주문한 사람이 받을 때뿐이다.
--  * 상태는 'answered'(고객 차례)로 연다 — 고객이 답하면 기존 append_inquiry_message가 'open'으로 돌려 상담 대기열에 올린다.
--  * 같은 작업 번호로 다시 누르면 처음 결과를 돌려준다(inquiry_chat_send_receipts, 운영자 채팅 전송과 같은 영수증).
--  * 요청 이력(감사 target 'order:<주문>', action에 claim)에 남아 요청 상세 타임라인에 보이고, 문의 처리 이력에도 답변으로 남는다.
create function public.admin_start_claim_inquiry(p_claim_id uuid, p_body text, p_operation_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid;
  body text := btrim(coalesce(p_body, ''));
  request jsonb;
  receipt private.inquiry_chat_send_receipts;
  claim public.order_cancellation_requests;
  buyer uuid;
  recipient uuid;
  thread_id uuid;
  thread_reference bigint;
  thread_title text;
  message_id uuid;
  kind_label text;
begin
  actor := private.require_operator_capability('sales.manage', false);
  if p_claim_id is null or p_operation_id is null
    or char_length(body) not between 2 and 2000 or body !~ '[^[:space:]]' then
    raise invalid_parameter_value using message = 'invalid_claim_inquiry';
  end if;
  request := jsonb_build_object('claimId', p_claim_id, 'body', body, 'source', 'claim');

  perform pg_advisory_xact_lock(hashtextextended('inquiry-send:' || p_operation_id::text, 0));
  select * into receipt from private.inquiry_chat_send_receipts where operation_id = p_operation_id;
  if found then
    if receipt.actor_id is distinct from actor or receipt.request is distinct from request then
      raise sqlstate 'PT409' using message = 'claim_inquiry_request_conflict';
    end if;
    thread_id := receipt.inquiry_id;
    message_id := receipt.message_id;
  else
    select * into claim from public.order_cancellation_requests where id = p_claim_id;
    if not found then raise no_data_found using message = 'claim_not_found'; end if;
    if claim.claim_type not in ('return', 'exchange') then
      raise check_violation using message = 'claim_inquiry_not_applicable';
    end if;
    select o.user_id into buyer from public.orders o where o.id = claim.order_id;
    select parties.actual_requester into recipient from private.gift_claim_parties parties where parties.claim_id = p_claim_id;
    recipient := coalesce(recipient, claim.requested_by, buyer);
    if recipient is null or not exists (select 1 from public.profiles p where p.id = recipient) then
      raise no_data_found using message = 'claim_inquiry_recipient_missing';
    end if;

    kind_label := case claim.claim_type when 'return' then '반품' else '교환' end;
    thread_title := format('%s 요청 C%s 안내', kind_label, lpad(claim.reference::text, 5, '0'));
    insert into public.inquiries (user_id, category, title, status, order_id, handled_by, assignee_id, answered_at, last_message_at)
    values (recipient, 'claim', thread_title, 'answered', case when recipient = buyer then claim.order_id end, actor, actor, now(), now())
    returning id, reference into thread_id, thread_reference;
    insert into public.inquiry_messages (inquiry_id, author, author_id, body)
    values (thread_id, 'staff', actor, body)
    returning id into message_id;

    insert into public.notifications (user_id, type, title, body, link_path, source_type, source_id, dedupe_key)
    values (recipient, 'inquiry_answered', format('%s 요청에 대한 안내가 도착했어요', kind_label),
      left(format('문의 #%s — %s', thread_reference, thread_title), 500), '/my/inquiries/' || thread_id::text,
      'inquiry', thread_id::text, 'inquiry:answered:' || message_id::text)
    on conflict (user_id, dedupe_key) do nothing;

    insert into public.audit_log (actor_id, action, target, diff)
    values (actor, 'admin.order.claim_inquiry_started', 'order:' || claim.order_id::text,
      jsonb_build_object('claimId', p_claim_id, 'claimType', claim.claim_type, 'inquiryId', thread_id,
        'inquiryReference', thread_reference, 'messageId', message_id, 'operationId', p_operation_id));
    insert into public.audit_log (actor_id, action, target, diff)
    values (actor, 'admin.inquiry.answered', 'inquiries:' || thread_id::text,
      jsonb_build_object('messageId', message_id, 'previousStatus', null, 'attachmentCount', 0, 'operationId', p_operation_id,
        'source', 'claim', 'claimId', p_claim_id));
    insert into private.inquiry_chat_send_receipts (operation_id, actor_id, inquiry_id, request, message_id)
    values (p_operation_id, actor, thread_id, request, message_id);
  end if;

  return (
    select jsonb_build_object('inquiryId', i.id, 'messageId', message_id, 'recipientEmail', p.email,
      'reference', i.reference, 'title', i.title, 'operationId', p_operation_id)
    from public.inquiries i join public.profiles p on p.id = i.user_id
    where i.id = thread_id
  );
end $$;

revoke all on function public.admin_start_claim_inquiry(uuid, text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.admin_start_claim_inquiry(uuid, text, uuid) to authenticated;

select private.register_operator_rpc_contract('public.admin_start_claim_inquiry(uuid,text,uuid)'::regprocedure, 'sales.manage', 'write', false);
