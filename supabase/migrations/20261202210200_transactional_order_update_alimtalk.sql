begin;

-- 새 알림은 승인 코드를 켠 뒤 발생한 거래만 받는다. 번호와 메시지 본문은 장부에 저장하지 않는다.
create function private.kakao_order_update_templates() returns text[]
language sql immutable set search_path = '' as $$
  select array['claim_received','refund_completed','claim_closed_zero','dispatch_delayed',
               'dispatch_rescheduled','out_for_delivery','shipment_delivered']::text[];
$$;
revoke all on function private.kakao_order_update_templates() from public, anon, authenticated, service_role;

create table private.kakao_order_update_channels (
  template text primary key check (template = any(private.kakao_order_update_templates())),
  enabled_at timestamptz not null default clock_timestamp()
);
alter table private.kakao_order_update_channels enable row level security;
revoke all on private.kakao_order_update_channels from public, anon, authenticated, service_role;

alter table private.kakao_alimtalk_deliveries
  add column event_source text,
  add column event_id uuid,
  add column retry_at timestamptz,
  drop constraint kakao_alimtalk_deliveries_template_check,
  drop constraint kakao_alimtalk_deliveries_check,
  drop constraint kakao_alimtalk_deliveries_status_check,
  drop constraint kakao_alimtalk_deliveries_attempt_count_check,
  add check (template in ('order_confirmation','order_shipped','signup_completed') or template = any(private.kakao_order_update_templates())),
  add check ((shipment_id is not null) = (template in ('order_shipped','dispatch_delayed','dispatch_rescheduled','out_for_delivery','shipment_delivered'))),
  add check (status in ('queued','skipped','pending','sent','failed','unknown')),
  add check (attempt_count between 0 and 5 and (attempt_count > 0 or status in ('queued','skipped'))),
  add check ((template = any(private.kakao_order_update_templates())) = (event_id is not null)),
  add check ((event_id is null and event_source is null and retry_at is null)
          or (event_id is not null and event_source is not null and event_source in ('claim','partial','delay','shipment') and retry_at is not null));
create index kakao_order_updates_ready_idx on private.kakao_alimtalk_deliveries(retry_at,created_at,id)
  where event_id is not null and status in ('queued','failed') and attempt_count<5;
create index kakao_order_updates_pending_idx on private.kakao_alimtalk_deliveries(claimed_at)
  where event_id is not null and status='pending';

alter table private.order_delay_notices add column next_update_date date,
  add check(next_update_date is null or (kind='dispatch_delay' and expected_ship_date is null));
-- 기존 미리보기·권한·대상 검사는 그대로 사용한다. 같은 요청으로 다음 안내일만 바꾸는 경우도 거절한다.
create function public.admin_prepare_order_delay_notice(target_notice uuid, target_shipments uuid[], customer_title text,
  customer_body text, expected_ship_date date, p_next_update_date date) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare old_date date; existing boolean; result jsonb;
begin
  perform private.require_operator_capability('sales.manage',false);
  if p_next_update_date is not null and (expected_ship_date is not null or p_next_update_date < (now() at time zone 'Asia/Seoul')::date) then
    raise invalid_parameter_value using message='invalid_delay_notice_followup';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('delay-followup:'||target_notice::text,0));
  select n.next_update_date into old_date from private.order_delay_notices n where n.id=target_notice for update;
  existing := found;
  if existing and old_date is distinct from p_next_update_date then raise check_violation using message='delay_notice_idempotency_conflict'; end if;
  result := public.admin_prepare_order_delay_notice(target_notice,target_shipments,customer_title,customer_body,expected_ship_date);
  if not existing and p_next_update_date is not null then
    update private.order_delay_notices n set next_update_date=p_next_update_date where n.id=target_notice;
  end if;
  return result || jsonb_build_object('nextUpdateDate',p_next_update_date);
end $$;
revoke all on function public.admin_prepare_order_delay_notice(uuid,uuid[],text,text,date,date) from public,anon,authenticated,service_role;
grant execute on function public.admin_prepare_order_delay_notice(uuid,uuid[],text,text,date,date) to authenticated;
do $$
declare original text:=pg_get_functiondef('public.admin_get_order_delay_notice(uuid)'::regprocedure);
  anchor text:='''expectedShipDate'',n.expected_ship_date,';
begin
  if strpos(original,anchor)=0 then raise exception 'delay_notice_read_contract_changed'; end if;
  execute replace(original,anchor,anchor||'''nextUpdateDate'',n.next_update_date,');
end $$;
select private.register_operator_rpc_contract('public.admin_prepare_order_delay_notice(uuid,uuid[],text,text,date,date)'::regprocedure,'sales.manage','write',false);
select private.register_operator_rpc_contract('public.admin_get_order_delay_notice(uuid)'::regprocedure,'sales.manage','read',false);

-- 결제사 취소·송금 확인 장부가 종결된 금액만 사용한다. 송금 대기나 부분 반품 장부를 전액 환불로 해석하지 않는다.
create function private.kakao_claim_settlement(p_claim uuid) returns table(template text,amount bigint,method text)
language sql stable set search_path = '' as $$
  with claim as (
    select c.id,c.order_id from public.order_cancellation_requests c
    where c.id=p_claim and c.claim_type in ('cancel','return') and c.stage='completed' and c.withdrawn_at is null
      and not exists(select 1 from private.order_partial_cancellations h where h.claim_id=c.id and h.state<>'rejected')
  ), amounts as (
    select c.order_id, sum(r.amount)::bigint as total,
      bool_and(r.status='done' and (r.amount=0 or (r.completed_at is not null and r.method in ('pg_cancel','bank_transfer'))
        or (r.method='bank_transfer' and exists(select 1 from private.bank_transfer_claim_refunds b
          where b.claim_id=c.id and b.payment_id=r.payment_id and b.state='completed' and b.transferred_at is not null)))) as verified,
      bool_or(r.method='pg_cancel' and r.amount>0) as pg, bool_or(r.method='bank_transfer' and r.amount>0) as bank
    from claim c left join public.refunds r on r.cancellation_request_id=c.id group by c.order_id
  )
  select case when a.total>0 then 'refund_completed' else 'claim_closed_zero' end,coalesce(a.total,0),
    case when a.pg and a.bank then '결제사 취소 및 계좌 환불 송금 완료' when a.bank then '계좌 환불 송금 완료' else '결제사 취소 확인' end
  from amounts a join public.orders o on o.id=a.order_id
  where a.verified is true or (a.total is null and (o.total=0 or (o.status='canceled' and o.confirmed_at is null))
    and not exists(select 1 from public.payments p where p.purpose='order' and p.ref_id=a.order_id and p.status<>'failed' and p.amount>0)
    and not exists(select 1 from public.payment_attempts p where p.purpose='order' and p.ref_id=a.order_id and p.amount>0
      and p.state in ('confirming','approved','unknown','needs_review')));
$$;
revoke all on function private.kakao_claim_settlement(uuid) from public,anon,authenticated,service_role;

create function private.enqueue_kakao_order_update(p_template text,p_source text,p_event uuid,p_order uuid,p_shipment uuid default null)
returns void language sql volatile security definer set search_path='' as $$
  insert into private.kakao_alimtalk_deliveries
    (dedupe_key,template,order_id,shipment_id,recipient_user_id,status,attempt_count,claim_token,event_source,event_id,retry_at,created_at)
  select concat_ws(':',p_template,p_source,p_event::text,p_shipment::text),p_template,o.id,p_shipment,o.user_id,
    'queued',0,extensions.gen_random_uuid(),p_source,p_event,clock_timestamp(),clock_timestamp()
  from private.kakao_order_update_channels a join public.orders o on o.id=p_order
  where a.template=p_template and o.user_id is not null
  on conflict(dedupe_key) do nothing;
$$;
revoke all on function private.enqueue_kakao_order_update(text,text,uuid,uuid,uuid) from public,anon,authenticated,service_role;

create function private.capture_kakao_claim_event() returns trigger language plpgsql security definer set search_path='' as $$
declare claim_id uuid; order_id uuid; kind text;
begin
  if not exists(select 1 from private.kakao_order_update_channels where template in ('claim_received','refund_completed','claim_closed_zero')) then return null; end if;
  if tg_table_name='order_cancellation_requests' then
    if new.claim_type not in ('cancel','return') or new.withdrawn_at is not null then return null; end if;
    if tg_op='INSERT' and new.stage not in ('completed','rejected') then
      perform private.enqueue_kakao_order_update('claim_received','claim',new.id,new.order_id);
    end if;
    if new.stage<>'completed' then return null; end if;
    claim_id:=new.id; order_id:=new.order_id;
  elsif tg_table_name='refunds' then
    if new.cancellation_request_id is null or new.status<>'done' then return null; end if;
    claim_id:=new.cancellation_request_id;
    select c.order_id into order_id from public.order_cancellation_requests c where c.id=claim_id;
  else
    if new.state='completed' then
      kind:=case when new.refund_amount>0 then 'refund_completed' else 'claim_closed_zero' end;
      perform private.enqueue_kakao_order_update(kind,'partial',new.id,new.order_id);
    elsif tg_op='INSERT' and new.claim_id is null and new.state<>'rejected' then
      perform private.enqueue_kakao_order_update('claim_received','partial',new.id,new.order_id);
    end if;
    return null;
  end if;
  select s.template into kind from private.kakao_claim_settlement(claim_id) s;
  if kind is not null then perform private.enqueue_kakao_order_update(kind,'claim',claim_id,order_id); end if;
  return null;
exception when others then
  raise warning 'kakao_claim_capture_failed (%)',sqlstate;
  return null;
end $$;
revoke all on function private.capture_kakao_claim_event() from public,anon,authenticated,service_role;
create trigger kakao_claim_event after insert or update of stage,status,claim_type on public.order_cancellation_requests
  for each row execute function private.capture_kakao_claim_event();
create trigger kakao_refund_event after insert or update of status,completed_at,method,cancellation_request_id on public.refunds
  for each row when(new.cancellation_request_id is not null and new.status='done') execute function private.capture_kakao_claim_event();
create trigger kakao_partial_event after insert or update of state on private.order_partial_cancellations
  for each row execute function private.capture_kakao_claim_event();

create function private.capture_kakao_shipping_event() returns trigger language plpgsql security definer set search_path='' as $$
declare notice private.order_delay_notices; ship uuid; kind text;
begin
  if tg_table_name='order_shipments' then
    if tg_op='UPDATE' and old.status='delivered' then return null; end if;
    perform private.enqueue_kakao_order_update('shipment_delivered','shipment',new.id,new.order_id,new.id);
  elsif tg_table_name='order_delay_notice_targets' then
    if old.in_app_status='sent' or new.audience<>'payer' then return null; end if;
    select * into notice from private.order_delay_notices where id=new.notice_id;
    if notice.expected_ship_date is not null then kind:='dispatch_rescheduled';
    elsif notice.next_update_date is not null then kind:='dispatch_delayed';
    else return null;
    end if;
    foreach ship in array new.shipment_ids loop
      perform private.enqueue_kakao_order_update(kind,'delay',new.id,new.order_id,ship);
    end loop;
  else
    -- 이 앱 알림은 택배사의 최신 배달 출발 이벤트를 확인한 기존 지연 트리거가 만든다.
    if new.dedupe_key !~ '^order:out_for_delivery:[0-9a-f-]{36}$' then return null; end if;
    ship:=split_part(new.dedupe_key,':',3)::uuid;
    perform private.enqueue_kakao_order_update('out_for_delivery','shipment',ship,new.source_id::uuid,ship);
  end if;
  return null;
exception when others then
  raise warning 'kakao_shipping_capture_failed (%)',sqlstate;
  return null;
end $$;
revoke all on function private.capture_kakao_shipping_event() from public,anon,authenticated,service_role;
create trigger kakao_shipment_delivered_event after insert or update of status on public.order_shipments
  for each row when(new.status='delivered' and new.delivery_method='parcel') execute function private.capture_kakao_shipping_event();
create trigger kakao_order_delay_event after update of in_app_status on private.order_delay_notice_targets
  for each row when(new.in_app_status='sent' and new.audience='payer') execute function private.capture_kakao_shipping_event();
create trigger kakao_out_for_delivery_event after insert on public.notifications
  for each row when(new.type='order_out_for_delivery' and new.source_type='order') execute function private.capture_kakao_shipping_event();

-- 한 주문만 읽고, 부분 처리·분할 배송이면 해당 품목만 고른다. 랜덤 배정 행은 고객에게 한 상품으로 보인다.
create function private.kakao_update_item_names(p_order uuid,p_ship uuid,p_claim uuid,p_partial uuid)
returns text[] language sql stable set search_path='' as $$
  with selected as (
    select i.id,i.good_name_snapshot,case when i.option_sale_mode_snapshot='random' then i.good_id else i.id::text end as item_key
    from public.order_items i where i.order_id=p_order
      and (p_ship is null or exists(select 1 from public.order_shipment_items s where s.order_id=p_order and s.shipment_id=p_ship and s.order_item_id=i.id and s.qty>0))
      and (p_partial is null or exists(select 1 from private.order_partial_cancellation_items h where h.partial_cancellation_id=p_partial and h.order_item_id=i.id and h.qty>0))
      and (p_claim is null or exists(
        select 1 from public.order_cancellation_requests c where c.id=p_claim and c.order_id=p_order and
          (exists(select 1 from public.order_claim_items ci where ci.claim_id=c.id and ci.order_item_id=i.id and ci.qty>0)
           or (not exists(select 1 from public.order_claim_items ci where ci.claim_id=c.id) and (c.order_item_id is null or c.order_item_id=i.id)))))
  ), visible as (
    select distinct on (item_key) id,good_name_snapshot from selected order by item_key,id
  ) select array_agg(good_name_snapshot order by id) from visible;
$$;
revoke all on function private.kakao_update_item_names(uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;

create function private.kakao_out_for_delivery_details(p_ship uuid)
returns jsonb language sql stable set search_path='' as $$
  select jsonb_build_object('택배사',c.label,'송장번호',t.tracking_number)
  from private.shipment_current_trackings(p_ship) t
  join public.shipping_carriers c on c.code=t.carrier
  join private.shipment_tracking_events e on e.carrier=t.carrier and e.tracking_number=t.tracking_number
  where e.status='out_for_delivery' and e.provider<>'fake'
    and e.occurred_at between greatest(t.since,now()-interval '18 hours') and now()
    and not exists(select 1 from private.shipment_tracking_events later where later.carrier=t.carrier and later.tracking_number=t.tracking_number
      and later.occurred_at >= t.since and (later.status='returned' or (later.status in ('delivered','exception') and later.occurred_at>=e.occurred_at)))
  order by e.occurred_at desc,e.id limit 1;
$$;
revoke all on function private.kakao_out_for_delivery_details(uuid) from public,anon,authenticated,service_role;

create function private.kakao_delay_details(p_event uuid,p_shipment uuid,p_template text)
returns jsonb language plpgsql stable set search_path='' as $$
declare t private.order_delay_notice_targets; n private.order_delay_notices; previous_date date; new_date date; today date:=(now() at time zone 'Asia/Seoul')::date;
begin
  select * into t from private.order_delay_notice_targets where id=p_event and audience='payer' and p_shipment=any(shipment_ids);
  if not found or t.in_app_status<>'sent' or not coalesce(private.order_delay_notice_target_current(t.id),false) then return null; end if;
  select * into n from private.order_delay_notices where id=t.notice_id and requested_at is not null;
  if not found then return null; end if;
  -- 내용이 바뀌었거나 같은 배송 건에 더 최근 고객 안내가 확정되면 오래된 약속은 보내지 않는다.
  if exists(select 1 from private.order_delay_notice_targets other join private.order_delay_notices newer on newer.id=other.notice_id
    where other.order_id=t.order_id and other.audience='payer' and p_shipment=any(other.shipment_ids)
      and (newer.requested_at,newer.id)>(n.requested_at,n.id)) then return null; end if;

  select case when prior.kind='preorder_schedule' then (s->>'expectedShipDate')::date else prior.expected_ship_date end into previous_date
  from private.order_delay_notice_targets older join private.order_delay_notices prior on prior.id=older.notice_id
  cross join lateral jsonb_array_elements(older.snapshot->'shipments') s
  where older.order_id=t.order_id and older.audience='payer' and s->>'id'=p_shipment::text and prior.expected_ship_date is not null
    and (prior.requested_at,prior.id)<(n.requested_at,n.id)
  order by prior.requested_at desc,prior.id desc limit 1;
  if previous_date is null then
    select original_expected_ship_date into previous_date from public.order_shipments where id=p_shipment;
  end if;
  if p_template='dispatch_delayed' and n.expected_ship_date is null and n.next_update_date>=today then
    return jsonb_build_object('기존일정',coalesce(to_char(previous_date,'YYYY-MM-DD'),'별도 안내 없음'),
      '다음안내일',to_char(n.next_update_date,'YYYY-MM-DD'));
  elsif p_template='dispatch_rescheduled' and n.expected_ship_date is not null then
    if n.kind='preorder_schedule' then
      select (s->>'expectedShipDate')::date into new_date from jsonb_array_elements(t.snapshot->'shipments') s where s->>'id'=p_shipment::text;
    else new_date:=n.expected_ship_date;
    end if;
    if new_date>=today then return jsonb_build_object('기존일정',coalesce(to_char(previous_date,'YYYY-MM-DD'),'별도 안내 없음'),
      '변경일정',to_char(new_date,'YYYY-MM-DD')); end if;
  end if;
  return null;
end $$;
revoke all on function private.kakao_delay_details(uuid,uuid,text) from public,anon,authenticated,service_role;

create function private.kakao_order_update_context(d private.kakao_alimtalk_deliveries)
returns jsonb language plpgsql stable set search_path='' as $$
declare
  order_number text; phone text; order_status text; c public.order_cancellation_requests; h private.order_partial_cancellations;
  shipment public.order_shipments; fields jsonb:='{}'; names text[]; scoped_claim uuid; scoped_partial uuid;
  settlement record; amount bigint; method text; action_name text;
begin
  select o.order_number,o.status,n.phone_e164 into order_number,order_status,phone from public.orders o
    join public.profiles p on p.id=o.user_id and p.suspended_at is null
    join private.member_phone_numbers n on n.user_id=p.id and n.phone_e164 ~ '^\+821[016789][0-9]{7,8}$'
    where o.id=d.order_id and o.user_id=d.recipient_user_id and not private.is_account_write_fenced(o.user_id);
  if not found then return null; end if;
  if d.shipment_id is not null then
    if order_status='canceled' or exists(select 1 from private.gift_intents where order_id=d.order_id)
      or exists(select 1 from private.order_delivery_private_snapshots where order_id=d.order_id) then return null; end if;
    select * into shipment from public.order_shipments where id=d.shipment_id and order_id=d.order_id;
    if not found then return null; end if;
  end if;

  case d.event_source
    when 'claim' then
      select * into c from public.order_cancellation_requests where id=d.event_id and order_id=d.order_id and withdrawn_at is null and claim_type in ('return','cancel');
      if not found then return null; end if;
      scoped_claim:=c.id;
      action_name:=case when c.claim_type='return' then '반품' else '취소' end;
      if d.template='claim_received' then
        if c.stage in ('completed','rejected') then return null; end if;
      else
        select * into settlement from private.kakao_claim_settlement(c.id);
        if not found or settlement.template<>d.template then return null; end if;
        amount:=settlement.amount; method:=settlement.method;
      end if;
    when 'partial' then
      select * into h from private.order_partial_cancellations where id=d.event_id and order_id=d.order_id;
      if not found then return null; end if;
      scoped_partial:=h.id;
      select case when claim_type='return' then '부분 반품' else '부분 취소' end into action_name from public.order_cancellation_requests where id=h.claim_id;
      action_name:=coalesce(action_name,'부분 취소');
      if d.template='claim_received' then
        if h.claim_id is not null or h.state in ('completed','rejected') then return null; end if;
      else
        if h.state<>'completed' or h.completed_at is null or h.applied_at is null then return null; end if;
        amount:=h.refund_amount;
        if amount>0 then
          if h.provider='bank_transfer' and h.transferred_at is not null then method:='계좌 환불 송금 완료';
          elsif h.provider='toss' and h.provider_confirmed_at is not null then method:='결제사 취소 확인';
          else return null; end if;
        end if;
      end if;
    when 'delay' then
      if shipment.status<>'ready' then return null; end if;
      fields:=private.kakao_delay_details(d.event_id,d.shipment_id,d.template);
    when 'shipment' then
      if d.event_id<>shipment.id or shipment.delivery_method<>'parcel' then return null; end if;
      if d.template='out_for_delivery' and shipment.status='shipping' then fields:=private.kakao_out_for_delivery_details(shipment.id);
      elsif d.template<>'shipment_delivered' or shipment.status<>'delivered' or shipment.delivered_at is null then return null; end if;
    else return null;
  end case;
  if fields is null then return null; end if;
  if d.template in ('claim_received','claim_closed_zero') then
    if d.template='claim_closed_zero' and amount is distinct from 0 then return null; end if;
    fields:=jsonb_build_object('신청유형',action_name);
  elsif d.template='refund_completed' then
    if amount is null or amount<=0 or method is null then return null; end if;
    fields:=jsonb_build_object('환불금액',to_char(amount,'FM999,999,999,999,999,990'),'처리내역',method);
  end if;
  names:=private.kakao_update_item_names(d.order_id,d.shipment_id,scoped_claim,scoped_partial);
  if coalesce(cardinality(names),0)=0 then return null; end if;
  return jsonb_build_object('orderId',d.order_id,'orderNumber',order_number,'itemNames',names,'fields',fields,
    'recipientNo','0'||substr(phone,4));
end $$;
revoke all on function private.kakao_order_update_context(private.kakao_alimtalk_deliveries) from public,anon,authenticated,service_role;

-- 활성 코드와 발송 시작 시점을 함께 관리한다. 끈 동안 발생한 거래나 이전 활성 기간의 대기 건은 다시 켜도 발송하지 않는다.
create function private.claim_kakao_order_updates(p_templates text[],p_limit int)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare d private.kakao_alimtalk_deliveries; ctx jsonb; batch jsonb:='[]'; token uuid; skipped integer:=0; expired integer; started timestamptz;
begin
  if p_templates is null or array_position(p_templates,null) is not null or not(p_templates<@private.kakao_order_update_templates())
    or p_limit is null or p_limit not between 1 and 100 then raise invalid_parameter_value using message='invalid_kakao_update_batch'; end if;
  insert into private.kakao_order_update_channels(template) select distinct unnest(p_templates) on conflict do nothing;
  delete from private.kakao_order_update_channels where not(template=any(p_templates));

  with stale as (select id from private.kakao_alimtalk_deliveries where event_id is not null and status='pending' and claimed_at<now()-interval '15 minutes'
    order by claimed_at,id limit p_limit for update skip locked)
  update private.kakao_alimtalk_deliveries k set status='unknown',error_code='claim_expired',completed_at=now() from stale where k.id=stale.id;
  get diagnostics expired=row_count;
  for d in select k.* from private.kakao_alimtalk_deliveries k where k.event_id is not null and k.status in ('queued','failed')
    and k.attempt_count<5 and k.retry_at<=clock_timestamp() order by k.retry_at,k.created_at,k.id limit p_limit for update skip locked
  loop
    select enabled_at into started from private.kakao_order_update_channels where template=d.template;
    if started is null or d.created_at<started then ctx:=null;
    else ctx:=private.kakao_order_update_context(d); end if;
    if ctx is null then
      update private.kakao_alimtalk_deliveries set status='skipped',error_code='ineligible_or_disabled',completed_at=clock_timestamp() where id=d.id;
      skipped:=skipped+1; continue;
    end if;
    token:=extensions.gen_random_uuid();
    update private.kakao_alimtalk_deliveries set status='pending',attempt_count=attempt_count+1,claim_token=token,
      claimed_at=clock_timestamp(),completed_at=null,error_code=null,provider_request_id=null,
      retry_at=clock_timestamp()+make_interval(mins=>1<<d.attempt_count) where id=d.id;
    batch:=batch||jsonb_build_array(ctx||jsonb_build_object('ok',true,'deliveryId',d.id,'claimToken',token,'template',d.template));
  end loop;
  return jsonb_build_object('jobs',batch,'skipped',skipped,'expired',expired);
end $$;
revoke all on function private.claim_kakao_order_updates(text[],int) from public,anon,authenticated,service_role;
grant execute on function private.claim_kakao_order_updates(text[],int) to service_role;
create function public.service_claim_kakao_order_updates(p_templates text[],p_limit int) returns jsonb
language sql volatile security invoker set search_path='' as $$ select private.claim_kakao_order_updates(p_templates,p_limit) $$;
revoke all on function public.service_claim_kakao_order_updates(text[],int) from public,anon,authenticated,service_role;
grant execute on function public.service_claim_kakao_order_updates(text[],int) to service_role;

notify pgrst,'reload schema';
commit;
