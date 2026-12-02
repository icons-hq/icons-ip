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
--   · 보류(stage on_hold) 요청은 대상이 아니다(함수가 거절한다).
--   · 닫으면 고객에게 만료 정리와 같은 '주문이 취소됐어요' 알림을 남긴다(private.notify_order_claim — 같은 하위 트랜잭션).
--   · 한 건이 실패해도 다음 건을 계속하고(건별 하위 트랜잭션), 실패는 만료 정리처럼 시스템 상태 실패 기록
--     (private.record_system_job_failure, sqlstate)으로 남겨 운영 알림에 뜨게 한다.
--   · 판매 중에도 잠금을 오래 쥐지 않게 1분에 20건까지만 본다.
--   · 실패한 요청은 실패 시각을 따로 적어(private.prepared_cancellation_sweep_failures) 다음 실행부터 뒤로 보낸다 —
--     영구 실패가 쌓여도 새로 생긴 정상 요청이 앞줄에서 막히지 않는다. 닫힌 요청의 기록은 그때 지운다.
begin;

create table private.prepared_cancellation_sweep_failures (
  request_id uuid primary key,
  failed_at timestamptz not null,
  failures integer not null default 1 check (failures > 0)
);
alter table private.prepared_cancellation_sweep_failures enable row level security;
revoke all on private.prepared_cancellation_sweep_failures from public, anon, authenticated, service_role;

create function private.reconcile_expired_prepared_cancellations(p_limit integer default 50)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  r record;
  v_result text;
  v_completed integer := 0;
  v_waiting integer := 0;
  v_skipped integer := 0;
  v_failed integer := 0;
  v_failed_refs uuid[] := '{}';
  v_failed_state text;
  v_state text;
begin
  if p_limit is null or p_limit not between 1 and 500 then
    raise invalid_parameter_value using message = 'prepared_cancellation_sweep_limit_invalid';
  end if;

  for r in
    select request.id
      from public.order_cancellation_requests as request
      join public.orders as order_record on order_record.id = request.order_id
      left join private.prepared_cancellation_sweep_failures as failure on failure.request_id = request.id
     where request.status = 'processing'
       and request.claim_type = 'cancel'
       and coalesce(request.stage, '') <> 'on_hold'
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
     order by failure.failed_at nulls first, request.updated_at, request.id
     limit p_limit
  loop
    begin
      v_result := public.reconcile_expired_prepared_goods_cancellation(r.id, null);
      if v_result = 'completed' then
        perform private.notify_order_claim(
          r.id,
          'completed',
          '주문이 취소됐어요',
          '결제 기한까지 결제가 완료되지 않아 결제 없이 주문을 취소했습니다.'
        );
        delete from private.prepared_cancellation_sweep_failures where request_id = r.id;
        v_completed := v_completed + 1;
      elsif v_result = 'in_progress' then
        v_waiting := v_waiting + 1;
      else
        v_skipped := v_skipped + 1;
      end if;
    exception when others then
      get stacked diagnostics v_state = returned_sqlstate;
      v_failed := v_failed + 1;
      v_failed_state := coalesce(v_failed_state, v_state);
      if cardinality(v_failed_refs) < 5 then v_failed_refs := v_failed_refs || r.id; end if;
      insert into private.prepared_cancellation_sweep_failures as failure(request_id, failed_at)
        values (r.id, pg_catalog.clock_timestamp())
        on conflict (request_id) do update set failed_at = excluded.failed_at, failures = failure.failures + 1;
    end;
  end loop;

  if v_failed > 0 then
    begin
      perform private.record_system_job_failure('reconcile-expired-prepared-cancellations', 'pg_cron',
        '결제 전 주문 취소 자동 마무리', null, null,
        'sqlstate_' || coalesce(v_failed_state, 'unknown'),
        pg_catalog.jsonb_build_object('skipped', v_failed, 'targets', pg_catalog.to_jsonb(v_failed_refs)));
    exception when others then
      raise warning 'reconcile_expired_prepared_cancellations failed % request(s): %; failure record unavailable', v_failed, v_failed_refs;
    end;
  end if;
  return pg_catalog.jsonb_build_object('completed', v_completed, 'waiting', v_waiting, 'skipped', v_skipped,
    'failed', v_failed, 'failedRefs', pg_catalog.to_jsonb(v_failed_refs));
end $$;
revoke all on function private.reconcile_expired_prepared_cancellations(integer) from public, anon, authenticated, service_role;
comment on function private.reconcile_expired_prepared_cancellations(integer) is
  'pg_cron every minute: closes processing customer cancel requests whose only evidence is an expired prepared attempt, via public.reconcile_expired_prepared_goods_cancellation(request, null).';

select cron.schedule('reconcile-expired-prepared-cancellations', '* * * * *',
  'select private.reconcile_expired_prepared_cancellations(20)');

commit;
