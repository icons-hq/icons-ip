-- 무통장 환불 3단계와 반품·교환 배송비 청구에서, 돈의 증빙이 아닌 글을 비워도 받는다(2026-11-27 결정 — 저장 = 적용, 필요 없는 브레이크를 두지 않는다).
--
-- 무엇이 바뀌나
--   1) public.admin_record_bank_transfer_refund (무통장 환불: 취소 확정 · 환불 접수 · 송금 완료)
--      - 메모(p_note)는 세 단계 모두 비워도 된다(0~300자).
--      - 근거(p_evidence)는 취소 확정·환불 접수 단계에서 비워도 된다(0~300자).
--      - **송금 완료(complete_transfer)의 송금 증빙은 그대로 2~300자 필수다.** 사람이 "돈을 보냈다"고 확정하는 유일한 기록이다.
--      - p_confirmed는 받기만 하고 검사하지 않는다(화면은 계속 true를 보낸다).
--      - 비운 글은 null이 아니라 빈 문자열('')로 저장한다. null로 받은 값도 ''로 고친 뒤 재전송 지문(request_hash)을 계산하므로
--        같은 내용을 다시 보내면 처음 영수증을 돌려주고(멱등), 내용이 다르면 전처럼 bank_refund_request_conflict다.
--        글을 채워 보내는 옛 호출의 지문은 전과 글자까지 같다(적용 전에 기록한 작업을 적용 뒤에 다시 보내도 같은 영수증).
--      - 환불 기록의 메모(refunds.settlement_note)를 적는 안쪽 함수 admin_record_order_claim_refund는 null은 받고 ''는 거절한다.
--        그래서 빈 메모는 null로 넘긴다 — 그 함수는 null이면 앞서 적힌 메모를 그대로 둔다(접수 때 적은 메모가 완료 때 지워지지 않는다).
--   2) private.change_claim_fee (배송비 청구 · 입금 확인 · 면제 · 취소 · 반환 — public.admin_change_claim_fee와 report_my_claim_fee_payment가 부른다)
--      - 면제(waive)·취소(cancel)의 사유(values.evidence)는 비워도 된다(0~1000자). 청구가 사라질 뿐 돈이 움직이지 않는다.
--      - **청구(issue)의 '고객과 합의한 내용', 입금 확인(confirm_payment)·반환(refund)의 근거는 그대로 2~1000자 필수다.**
--      - 운영자 종류의 values.confirmed는 받기만 하고 검사하지 않는다. 고객의 입금 알림(report_payment)은 전처럼 confirmed=true여야 한다.
--      - 키 집합 검사(private.transaction_json_keys)는 그대로다. evidence·confirmed 키는 있어야 하고, evidence는 문자열이어야 한다(비우면 '').
--   3) 위 글이 들어가는 열의 CHECK는 글자 수 하한만 0으로 낮춘다(식의 나머지는 그대로).
--      - private.bank_transfer_refund_operations: evidence·note 0~300
--      - private.bank_transfer_claim_refunds: confirmation_evidence·confirmation_note 0~300, transfer_note 0~300
--        (transfer_evidence 2~300은 그대로 — 송금 증빙 없이 완료된 줄은 표가 받지 않는다)
--
-- 그대로인 것: 인자 시그니처, 권한·세션 확인, 잠금 순서, 금액·상태 전이, 재고 복원, 고객 알림, 감사 기록, 실행 권한, 운영자 계약의 권한·구분.
-- 두 함수 모두 지금 DB의 정의(pg_get_functiondef)에서 시작해 아래에 표시한 줄만 고쳤다.

-- 1. CHECK: 글자 수 하한만 낮춘다 ---------------------------------------------------------------------------------------
-- 기존 줄은 모두 2자 이상이라 새 식을 만족한다.
alter table private.bank_transfer_refund_operations
 drop constraint bank_transfer_refund_operations_check,
 add constraint bank_transfer_refund_operations_check
 check((state='sealed' and request_hash is null and occurred_at is null and evidence is null and note is null)
  or(state='recorded' and request_hash is not null and occurred_at is not null
   and evidence is not null and note is not null
   and char_length(evidence) between 0 and 300 and char_length(note) between 0 and 300));

alter table private.bank_transfer_claim_refunds
 drop constraint bank_transfer_claim_refunds_confirmation_evidence_check,
 add constraint bank_transfer_claim_refunds_confirmation_evidence_check check(char_length(confirmation_evidence) between 0 and 300),
 drop constraint bank_transfer_claim_refunds_confirmation_note_check,
 add constraint bank_transfer_claim_refunds_confirmation_note_check check(char_length(confirmation_note) between 0 and 300),
 drop constraint bank_transfer_claim_refunds_check,
 add constraint bank_transfer_claim_refunds_check
 check((state='awaiting_transfer' and transfer_operation_id is null and transferred_by is null and transferred_at is null
   and transfer_evidence is null and transfer_note is null)
  or(state='completed' and amount>0 and transfer_operation_id is not null and transferred_by is not null and transferred_at is not null
   and transfer_evidence is not null and transfer_note is not null
   and char_length(transfer_evidence) between 2 and 300 and char_length(transfer_note) between 0 and 300)
  or(state='completed' and amount=0 and transfer_operation_id is null and transferred_by is null and transferred_at is null
   and transfer_evidence is null and transfer_note is null));

-- 2. 무통장 환불 기록 ---------------------------------------------------------------------------------------------------
create or replace function public.admin_record_bank_transfer_refund(p_order_id uuid, p_claim_id uuid, p_operation_id uuid, p_kind text, p_expected_revision integer, p_expected_amount integer, p_occurred_at timestamp with time zone, p_evidence text, p_note text, p_confirmed boolean, p_expected_actor_id uuid, p_expected_session_id uuid)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare purchase public.orders;claim public.order_cancellation_requests;payment public.payments;refund public.refunds;
 previous private.bank_transfer_refund_operations;lifecycle private.bank_transfer_claim_refunds;blocker text;request_hash text;
 result_revision integer;receipt jsonb;happened timestamptz;
begin
 perform private.lock_bank_transfer_refund_identity(p_order_id,p_claim_id,p_expected_actor_id,p_expected_session_id);
 -- [바뀜] 비운 글은 ''로 맞춘다(null도 ''). 아래 검사·재전송 지문·저장이 모두 이 값을 쓴다.
 p_evidence:=coalesce(p_evidence,'');p_note:=coalesce(p_note,'');
 -- [바뀜] p_confirmed 검사를 없애고, 글자 수 하한은 송금 완료의 송금 증빙(2자)에만 남긴다. 300자·앞뒤 공백·제어 문자 검사는 그대로다.
 if p_operation_id is null or p_kind is null or p_kind not in('confirm_cancellation','file_transfer','complete_transfer')
  or p_expected_revision is null or p_expected_revision<0 or p_expected_amount is null or p_expected_amount<=0
  or p_occurred_at is null or not isfinite(p_occurred_at)
  or p_evidence<>btrim(p_evidence) or char_length(p_evidence)>300 or p_evidence~'[[:cntrl:]]'
  or p_kind='complete_transfer' and char_length(p_evidence)<2
  or p_note<>btrim(p_note) or char_length(p_note)>300 or p_note~'[[:cntrl:]]'
 then raise invalid_parameter_value using message='invalid_bank_refund_operation';end if;
 perform pg_advisory_xact_lock(hashtextextended('bank-transfer-refund:'||p_operation_id::text,0));
 request_hash:=encode(extensions.digest(jsonb_build_array(p_order_id,p_claim_id,p_operation_id,p_kind,p_expected_revision,p_expected_amount,
  p_occurred_at,p_evidence,p_note,p_confirmed,p_expected_actor_id,p_expected_session_id)::text,'sha256'),'hex');
 select * into previous from private.bank_transfer_refund_operations where id=p_operation_id;
 if found then
  if previous.actor_id<>p_expected_actor_id or previous.session_id<>p_expected_session_id or previous.order_id<>p_order_id
   or previous.claim_id<>p_claim_id or previous.kind<>p_kind or previous.expected_revision<>p_expected_revision or previous.amount<>p_expected_amount then
   raise unique_violation using message='bank_refund_request_conflict';end if;
  if previous.state='sealed' then raise check_violation using message='bank_refund_request_sealed';end if;
  if previous.request_hash<>request_hash then raise unique_violation using message='bank_refund_request_conflict';end if;
  return previous.receipt;
 end if;
 select * into purchase from public.orders where id=p_order_id for update;
 perform id from public.order_shipments where order_id=p_order_id order by id for update;
 select * into claim from public.order_cancellation_requests where id=p_claim_id and order_id=p_order_id for update;
 if not found then raise sqlstate 'PT404' using message='claim_not_found';end if;
 if claim.claim_revision<>p_expected_revision or purchase.total<>p_expected_amount then raise sqlstate 'PT409' using message='claim_changed';end if;
 perform shipment_id from public.order_claim_collections where claim_id=claim.id order by shipment_id for update;
 perform id from public.payments where purpose='order' and ref_id=p_order_id order by id for update;
 perform r.id from public.refunds r join public.payments p on p.id=r.payment_id where p.purpose='order' and p.ref_id=p_order_id order by r.id for update of r;
 select * into lifecycle from private.bank_transfer_claim_refunds where claim_id=claim.id for update;
 perform claim_id from private.claim_refund_accounts where claim_id=claim.id for update;
 blocker:=private.bank_transfer_refund_blocker(claim,purchase,p_kind);
 if blocker is not null then raise check_violation using message=blocker;end if;
 select * into payment from public.payments where purpose='order' and ref_id=p_order_id;
 select * into refund from public.refunds where payment_id=payment.id;
 happened:=clock_timestamp();
 if p_occurred_at>happened or p_occurred_at<greatest(payment.created_at,claim.requested_at)
  or p_kind='complete_transfer' and p_occurred_at<greatest(refund.filed_at,lifecycle.confirmed_at) then
  raise invalid_parameter_value using message='bank_refund_occurred_at_invalid';end if;
 -- [바뀜] 아래 세 곳: 환불 기록의 메모는 빈 글이면 null로 넘긴다(안쪽 함수가 ''를 거절하고, null이면 앞서 적힌 메모를 그대로 둔다).
 if p_kind='file_transfer' then
  perform public.admin_record_order_claim_refund(claim.id,'bank_transfer','filed',nullif(p_note,''));
 elsif p_kind='confirm_cancellation' and private.bank_transfer_zero_refund_payment(purchase.id)=payment.id then
  -- 앞선 부분 취소들이 결제액을 모두 돌려줬다(남은 잔액 0원). 송금할 돈이 없으므로 송금 대기 없이 환불 0원으로 확정하고 클레임을 닫는다.
  if claim.status<>'processing' then update public.order_cancellation_requests set stage='processing',last_error_code=null where id=claim.id;end if;
  perform public.complete_order_cancellation_request(claim.id,array[payment.payment_key],p_expected_actor_id);
  perform public.admin_record_order_claim_refund(claim.id,'bank_transfer','completed',nullif(p_note,''));
  -- 송금할 돈이 없어도 취소 확정 근거는 송금 원장에 '송금 없이 완료(0원)'로 남긴다(송금 대기 목록에는 나오지 않는다).
  insert into private.bank_transfer_claim_refunds(claim_id,order_id,payment_id,payer_id,amount,state,confirmation_operation_id,
   confirmed_by,confirmed_at,confirmation_evidence,confirmation_note)
  values(claim.id,purchase.id,payment.id,purchase.user_id,0,'completed',p_operation_id,
   p_expected_actor_id,p_occurred_at,p_evidence,p_note);
 elsif p_kind='confirm_cancellation' then
  insert into private.bank_transfer_claim_refunds(claim_id,order_id,payment_id,payer_id,amount,state,confirmation_operation_id,
   confirmed_by,confirmed_at,confirmation_evidence,confirmation_note)
  values(claim.id,purchase.id,payment.id,purchase.user_id,payment.amount-private.claim_refund_active_deduction(payment.id),'awaiting_transfer',p_operation_id,
   p_expected_actor_id,p_occurred_at,p_evidence,p_note);
  perform public.finalize_order_cancellation_with_provider_evidence(purchase.id,claim.reason,array[]::text[]);
 elsif p_kind='complete_transfer' then
  update private.bank_transfer_claim_refunds set state='completed',transfer_operation_id=p_operation_id,transferred_by=p_expected_actor_id,
   transferred_at=p_occurred_at,transfer_evidence=p_evidence,transfer_note=p_note,updated_at=happened where claim_id=claim.id;
  -- The accepted transfer evidence unlocks the existing idempotent finalizer.
  -- Its bank branch changes money status; its card branch is never entered.
  if claim.status<>'processing' then update public.order_cancellation_requests set stage='processing',last_error_code=null where id=claim.id;end if;
  perform public.complete_order_cancellation_request(claim.id,array[payment.payment_key],p_expected_actor_id);
  perform public.admin_record_order_claim_refund(claim.id,'bank_transfer','completed',nullif(p_note,''));
 end if;
 if p_kind<>'complete_transfer' then
  update public.order_cancellation_requests set stage='processing',last_error_code=null,updated_at=happened where id=claim.id and status<>'completed';
 end if;
 select claim_revision into result_revision from public.order_cancellation_requests where id=claim.id;
 receipt:=jsonb_build_object('operationId',p_operation_id,'actorId',p_expected_actor_id,'orderId',purchase.id,'claimId',claim.id,
  'kind',p_kind,'revision',p_expected_revision,'resultRevision',result_revision,'amount',payment.amount,'state','recorded','createdAt',happened);
 insert into private.bank_transfer_refund_operations(id,actor_id,session_id,order_id,claim_id,kind,expected_revision,amount,state,request_hash,occurred_at,evidence,note,receipt,created_at)
 values(p_operation_id,p_expected_actor_id,p_expected_session_id,purchase.id,claim.id,p_kind,p_expected_revision,payment.amount,'recorded',request_hash,p_occurred_at,p_evidence,p_note,receipt,happened);
 insert into public.audit_log(id,actor_id,action,target,diff) values(p_operation_id,p_expected_actor_id,'admin.order.bank_refund_'||p_kind,'order:'||purchase.id,
  jsonb_build_object('claimId',claim.id,'kind',p_kind,'amount',payment.amount,'occurredAt',p_occurred_at,'revision',p_expected_revision,'resultRevision',result_revision)
  ||case when p_kind='confirm_cancellation' then jsonb_build_object('transferAmount',(select l.amount from private.bank_transfer_claim_refunds l where l.claim_id=claim.id)) else '{}'::jsonb end
  ||private.claim_refund_deduction_audit(claim.id));
 return receipt;
end $function$;

-- 3. 배송비 청구 변경 ---------------------------------------------------------------------------------------------------
create or replace function private.change_claim_fee(p_claim uuid, p_invoice uuid, p_kind text, p_values jsonb, p_revision bigint, p_claim_revision integer, p_operation uuid, p_actor uuid, p_session uuid, p_operator boolean)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare order_key uuid;parties uuid[];c public.order_cancellation_requests;l private.claim_fee_ledgers;i private.claim_fee_invoices;e private.claim_fee_events;
 policy private.claim_fee_policy;account jsonb;payer uuid;request jsonb;v_result jsonb;occurred timestamptz;begin
 order_key:=private.claim_fee_identity(p_claim,p_actor,p_session,p_operator);parties:=private.contact_parties(order_key);
 if p_operation is null or p_revision is null or p_revision<0 or p_claim_revision is null or p_claim_revision<0 or p_kind is null
  or(p_operator and p_kind not in('issue','confirm_payment','waive','cancel','refund')) or(not p_operator and p_kind<>'report_payment')
  or(p_kind='issue' and p_invoice is not null) or(p_kind<>'issue' and p_invoice is null) then raise invalid_parameter_value;end if;
 if p_kind='issue' then
  if not private.transaction_json_keys(p_values,array['amount','payerRole','customerNote','evidence','confirmed'])
   or jsonb_typeof(p_values->'amount') is distinct from 'number' or p_values->>'amount'!~'^[1-9][0-9]*$' or (p_values->>'amount')::numeric>1000000
   or coalesce(p_values->>'payerRole','') not in('buyer','requester') or jsonb_typeof(p_values->'customerNote') is distinct from 'string'
   or char_length(btrim(p_values->>'customerNote')) not between 2 and 500 or (p_values->>'customerNote')~'[[:cntrl:]]' then raise invalid_parameter_value;end if;
 elsif p_kind in('confirm_payment','refund') then
  if not private.transaction_json_keys(p_values,array['amount','occurredAt','evidence','confirmed']) or jsonb_typeof(p_values->'amount') is distinct from 'number'
   or p_values->>'amount'!~'^[1-9][0-9]*$' or (p_values->>'amount')::numeric>1000000
   or jsonb_typeof(p_values->'occurredAt') is distinct from 'string' then raise invalid_parameter_value;end if;
  begin occurred:=(p_values->>'occurredAt')::timestamptz;exception when others then raise invalid_parameter_value;end;
  if not isfinite(occurred) or occurred>clock_timestamp()+interval '1 minute' then raise invalid_parameter_value;end if;
 elsif p_kind='report_payment' then
  if not private.transaction_json_keys(p_values,array['confirmed']) then raise invalid_parameter_value;end if;
 else
  if not private.transaction_json_keys(p_values,array['evidence','confirmed']) then raise invalid_parameter_value;end if;
 end if;
 -- [바뀜] confirmed=true는 고객의 입금 알림(운영자 호출이 아닐 때)에만 요구한다. 운영자 종류는 받기만 한다(키는 위에서 요구한다).
 -- [바뀜] 운영자 근거 글의 하한 2자는 청구·입금 확인·반환에만 남긴다. 면제·취소는 비워도 된다. 문자열 타입·1000자·제어 문자 검사는 그대로다.
 if p_operator is not true and p_values->'confirmed' is distinct from 'true'::jsonb or p_operator and (jsonb_typeof(p_values->'evidence') is distinct from 'string'
  or char_length(btrim(p_values->>'evidence'))>1000 or p_kind not in('waive','cancel') and char_length(btrim(p_values->>'evidence'))<2
  or (p_values->>'evidence')~'[[:cntrl:]]') then raise invalid_parameter_value;end if;
 perform pg_advisory_xact_lock(hashtextextended('claim-fee:'||p_operation,0));
 request:=jsonb_build_object('claimId',p_claim,'invoiceId',p_invoice,'kind',p_kind,'values',p_values,'revision',p_revision,'claimRevision',p_claim_revision,'operator',p_operator);
 select * into e from private.claim_fee_events where id=p_operation;
 if found then
  if e.actor_id is distinct from p_actor or e.session_id is distinct from p_session or e.request<>request then raise sqlstate 'PT409' using message='claim_fee_conflict';end if;
  return e.result;end if;
 c:=private.contact_lock_scope(order_key,p_claim,parties);
 if c.claim_revision<>p_claim_revision then raise sqlstate 'PT409' using message='claim_fee_changed';end if;
 insert into private.claim_fee_ledgers(claim_id) values(p_claim) on conflict do nothing;
 select * into l from private.claim_fee_ledgers where claim_id=p_claim for update;
 if l.revision<>p_revision then raise sqlstate 'PT409' using message='claim_fee_changed';end if;
 if p_kind='issue' then
  select * into policy from private.claim_fee_policy where singleton for share;
  if exists(select 1 from private.account_action_fences where subject_user_id=any(parties)) or not policy.enabled or not (private.claim_fee_document(p_claim,p_actor,true)->>'canIssue')::boolean then raise sqlstate 'PT409' using message='claim_fee_issue_blocked';end if;
  select bank_transfer into account from public.store_settings where singleton for share;
  if account is null or not(account ?& array['bank','accountNumber','holder']) or exists(select 1 from jsonb_each_text(account) where value='') then raise sqlstate 'PT409' using message='claim_fee_account_missing';end if;
  select case when p_values->>'payerRole'='requester' then c.requested_by else user_id end into payer from public.orders where id=order_key;
  if payer is null or not(payer=any(parties)) then raise sqlstate 'PT409' using message='claim_fee_payer_invalid';end if;
  insert into private.claim_fee_invoices(id,claim_id,payer_id,payer_role,amount,state,claim_type,reason_type,policy_revision,bank_account,customer_note,agreement_evidence)
   values(p_operation,p_claim,payer,p_values->>'payerRole',(p_values->>'amount')::integer,'unpaid',c.claim_type,c.reason_type,policy.revision,account,btrim(p_values->>'customerNote'),btrim(p_values->>'evidence')) returning * into i;
 else
  select * into i from private.claim_fee_invoices where id=p_invoice and claim_id=p_claim for update;
  if not found or not p_operator and i.payer_id<>p_actor then raise no_data_found;end if;
  if p_kind='report_payment' and i.state<>'unpaid' or p_kind='waive' and i.state not in('unpaid','reported')
   or p_kind='cancel' and i.state not in('unpaid','reported','paid') or p_kind='confirm_payment' and i.state not in('unpaid','reported','voided','waived')
   or p_kind='refund' and i.state<>'refund_due' then raise sqlstate 'PT409' using message='claim_fee_state_blocked';end if;
  if p_kind in('confirm_payment','refund') and ((p_values->>'amount')::integer<>i.amount or occurred<i.issued_at or p_kind='refund' and occurred<i.received_at) then raise invalid_parameter_value using message='claim_fee_amount_or_time';end if;
  update private.claim_fee_invoices set state=case p_kind when 'report_payment' then 'reported' when 'waive' then 'waived'
    when 'cancel' then case when i.state='paid' then 'refund_due' else 'voided' end
    when 'confirm_payment' then case when i.state in('voided','waived') then 'refund_due' else 'paid' end when 'refund' then 'refunded' end,
   received_at=case when p_kind='confirm_payment' then occurred else received_at end,refunded_at=case when p_kind='refund' then occurred else refunded_at end,updated_at=clock_timestamp() where id=i.id;
 end if;
 update private.claim_fee_ledgers set revision=revision+1 where claim_id=p_claim;
 insert into private.claim_fee_events(id,claim_id,invoice_id,actor_id,session_id,kind,request) values(p_operation,p_claim,i.id,p_actor,p_session,p_kind,request);
 v_result:=private.claim_fee_document(p_claim,p_actor,p_operator);
 update private.claim_fee_events set result=v_result where id=p_operation;
 insert into public.audit_log(actor_id,action,target,diff) values(p_actor,case when p_operator then 'admin.order.claim_fee_' else 'order.claim_fee_' end||p_kind,p_claim::text,
  jsonb_build_object('operationId',p_operation,'invoiceId',i.id,'amount',i.amount,'revision',l.revision+1));
 return v_result;
end $function$;

-- 4. 봉인과 운영자 계약 --------------------------------------------------------------------------------------------------
-- 같은 시그니처를 다시 정의해 실행 권한은 그대로지만, 봉인을 한 번 더 적어 둔다.
-- 무통장 환불 기록은 authenticated만 부른다. 배송비 청구 변경은 안쪽 함수라 아무 롤에도 주지 않는다(공개 함수 두 개가 부른다).
revoke all on function public.admin_record_bank_transfer_refund(uuid,uuid,uuid,text,integer,integer,timestamptz,text,text,boolean,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.admin_record_bank_transfer_refund(uuid,uuid,uuid,text,integer,integer,timestamptz,text,text,boolean,uuid,uuid) to authenticated;
revoke all on function private.change_claim_fee(uuid,uuid,text,jsonb,bigint,integer,uuid,uuid,uuid,boolean) from public,anon,authenticated,service_role;

-- 다시 정의한 함수의 본문 지문을 재등록한다(권한·구분은 전과 같다: 판매 관리 쓰기, 기존 관리자 전용).
-- public.admin_change_claim_fee는 본문이 바뀌지 않아 다시 등록하지 않는다.
select private.register_operator_rpc_contract('public.admin_record_bank_transfer_refund(uuid,uuid,uuid,text,integer,integer,timestamptz,text,text,boolean,uuid,uuid)'::regprocedure,'sales.manage','write',true);
select private.register_operator_internal_contract('private.change_claim_fee(uuid,uuid,text,jsonb,bigint,integer,uuid,uuid,uuid,boolean)'::regprocedure);
