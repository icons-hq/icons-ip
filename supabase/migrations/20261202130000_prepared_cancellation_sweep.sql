-- 결제창만 열고 결제하지 않은 주문의 취소가 '처리 중'에 멈춰 재고를 잡는 일을 자동으로 마무리한다(2026-12-02 판매 중 발견).
--
-- 무엇이 멈췄나: 고객이 결제 전 주문의 취소를 요청하고 운영자가 결제창 유효시간(결제 시도 expires_at) 안에 승인하면,
--   요청은 processing이 되고 public.reconcile_expired_prepared_goods_cancellation이 'in_progress'(아직 결제될 수 있음)를
--   돌려준다. 전역 만료 정리(public.expire_stale_checkouts)는 processing·needs_review 요청이 걸린 주문을 일부러 건너뛰고
--   ("dedicated staff orchestration must wait for the exact attempt TTL"), 그 TTL 뒤에 다시 부르는 자동 작업은 없었다.
--   그래서 운영자가 [처리 상태 확인]을 누를 때까지 주문이 결제 대기로 남아 재고를 잡았다(주문 20261202110710000133).
-- 이 migration: 1분마다 그런 요청을 찾아 같은 함수를 시스템 행위자(null)로 부른다. 만료 판정·잠금 순서(주문 → 요청 → 시도 →
--   결제)·고객/금액/스냅숏 대조·감사 기록은 모두 그 함수가 하던 그대로다 — 여기서는 대상만 고른다.
--   · 대상: 취소 유형, processing, 주문이 결제 대기, 고객 본인이 낸 요청(함수가 요구하는 조건), 결제 기록이 failed 말고는 없음,
--     시도가 prepared이고 유효시간이 지난 것. needs_review는 사람이 보기로 한 건이라 건드리지 않는다.
--   · 한 건이 실패해도 다음 건을 계속하고(건별 하위 트랜잭션), 실패 건수는 결과와 경고 로그로 남긴다.
begin;

create function private.reconcile_expired_prepared_cancellations(p_limit integer default 50)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  r record;
  v_result text;
  v_completed integer := 0;
  v_waiting integer := 0;
  v_failed integer := 0;
  v_failed_refs uuid[] := '{}';
begin
  if p_limit is null or p_limit not between 1 and 500 then
    raise invalid_parameter_value using message = 'prepared_cancellation_sweep_limit_invalid';
  end if;

  for r in
    select request.id
      from public.order_cancellation_requests as request
      join public.orders as order_record on order_record.id = request.order_id
     where request.status = 'processing'
       and request.claim_type = 'cancel'
       and order_record.status = 'pending'
       and request.requested_by = order_record.user_id
       and exists (
         select 1 from public.payment_attempts as attempt
          where attempt.purpose = 'order'
            and attempt.ref_id = order_record.id
            and attempt.state = 'prepared'
            and attempt.expires_at is not null
            and attempt.expires_at <= pg_catalog.clock_timestamp()
       )
       and not exists (
         select 1 from public.payments as payment
          where payment.purpose = 'order'
            and payment.ref_id = order_record.id
            and payment.status <> 'failed'
       )
     order by request.updated_at, request.id
     limit p_limit
  loop
    begin
      v_result := public.reconcile_expired_prepared_goods_cancellation(r.id, null);
      if v_result = 'completed' then
        v_completed := v_completed + 1;
      else
        v_waiting := v_waiting + 1;
      end if;
    exception when others then
      v_failed := v_failed + 1;
      v_failed_refs := v_failed_refs || r.id;
    end;
  end loop;

  if v_failed > 0 then
    raise warning 'reconcile_expired_prepared_cancellations failed % request(s): %', v_failed, v_failed_refs;
  end if;
  return pg_catalog.jsonb_build_object('completed', v_completed, 'waiting', v_waiting, 'failed', v_failed,
    'failedRefs', pg_catalog.to_jsonb(v_failed_refs));
end $$;
revoke all on function private.reconcile_expired_prepared_cancellations(integer) from public, anon, authenticated, service_role;
comment on function private.reconcile_expired_prepared_cancellations(integer) is
  'pg_cron every minute: closes processing customer cancel requests whose only evidence is an expired prepared attempt, via public.reconcile_expired_prepared_goods_cancellation(request, null).';

select cron.schedule('reconcile-expired-prepared-cancellations', '* * * * *',
  'select private.reconcile_expired_prepared_cancellations(50)');

commit;
