begin;

-- 운영 배포 확인 뒤 한 번 기록한다. 구매 당시의 주문 접수와 이후 새로 발생한 출고를 각각 판정한다.
create table private.kakao_order_notice_activation (
  singleton boolean primary key default true check (singleton),
  started_at timestamptz not null default clock_timestamp()
);
alter table private.kakao_order_notice_activation enable row level security;
revoke all on private.kakao_order_notice_activation from public, anon, authenticated, service_role;

create function private.claim_new_kakao_order_notice(p_template text, p_order_id uuid, p_shipment_id uuid default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare cutoff timestamptz; eligible boolean;
begin
  select a.started_at into cutoff from private.kakao_order_notice_activation a where a.singleton;
  if p_template='order_confirmation' and p_shipment_id is null then
    -- 예약·무통장처럼 활성화 전에 주문하고 나중에 결제하면 결제 확정 트랜잭션이 만든 알림 시각을 사용한다.
    select exists (
      select 1 from public.orders o where o.id=p_order_id and o.status in ('paid','confirmed','shipping','delivered','done')
        and (o.created_at>=cutoff or exists (select 1 from public.notifications n
          where n.user_id=o.user_id and n.type='order_paid' and n.source_type='order' and n.source_id=o.id::text
            and n.dedupe_key='order:paid:'||o.id::text and n.created_at>=cutoff))
    ) into eligible;
  elsif p_template='order_shipped' and p_shipment_id is not null then
    select exists (select 1 from public.order_shipments s where s.id=p_shipment_id and s.order_id=p_order_id
      and s.status in ('shipping','delivered') and s.shipped_at>=cutoff) into eligible;
  else
    raise invalid_parameter_value using message='invalid_alimtalk_delivery_request';
  end if;
  if not eligible then return jsonb_build_object('ok',false,'reason','before_order_notice_activation'); end if;
  return public.service_claim_kakao_alimtalk_delivery(p_template,p_order_id,p_shipment_id);
end $$;
revoke all on function private.claim_new_kakao_order_notice(text,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function private.claim_new_kakao_order_notice(text,uuid,uuid) to service_role;
create function public.service_claim_new_kakao_order_notice(p_template text,p_order_id uuid,p_shipment_id uuid default null)
returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.claim_new_kakao_order_notice(p_template,p_order_id,p_shipment_id);
$$;
revoke all on function public.service_claim_new_kakao_order_notice(text,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.service_claim_new_kakao_order_notice(text,uuid,uuid) to service_role;
notify pgrst,'reload schema';
commit;
