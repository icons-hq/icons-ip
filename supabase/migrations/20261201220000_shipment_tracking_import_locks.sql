-- 운송장 회신 반입: 주문 잠금 질의가 "전체 배송 건 수 × 파일 줄 수"만큼 느려지던 것을 고친다(2026-11-30 총점검 T2-F04).
--
-- public.admin_import_shipment_tracking_batch 첫머리의 주문 잠금은 DB의 모든 배송 건마다 파일의 모든 줄을 글자로 비교했다.
-- 배송 건 12,780개에서 1,000줄 반입이 8초 문장 시한에 걸려 한 건도 등록되지 않았고, 44,854개에서는 250줄이 8초였다
-- (로컬 실측, outputs/launch-readiness-2026-11-30/evidence/T2/measure/b4-import-lock-explain.txt). 표준 양식
-- (admin_import_item_tracking_batch → 배송 건 단위로 위임)과 남양주 서원 양식(admin_import_seowon_tracking_batch → 끝에서 위임),
-- 세 칸 붙여넣기가 모두 이 함수를 지나므로 이 질의 하나가 세 경로를 함께 막았다.
--
-- 고친 뒤: 파일의 참조를 먼저 읽어 전체 UUID와 끝 8자리로 나누고, 그 값으로 배송 건을 색인에서 찾아 그 주문만 잠근다.
--
-- 그대로인 것
--   - 잠그는 주문 집합: 참조가 배송 건 id · 주문 id · 배송 건 id 끝 8자리 · 주문 id 끝 8자리 가운데 하나와 같은(앞뒤 공백 제거, 소문자),
--     배송 건이 있는 주문. 배송건번호·주문번호 참조의 주문은 전처럼 바로 앞 합포장 사전 잠금(prepare_pack_tracking_batch)이 잡는다.
--   - 잠그는 순서: 주문 id 오름차순(다른 배송 변경 함수와 같은 전역 순서), 그 뒤 배송 건·운송장 번호 잠금. 한 문장이 정렬한 뒤 잠근다.
--   - 줄별 결과와 오류 코드, 권한, 저장점, 발송처리·알림·에스크로 배송 등록 대기열로 이어지는 나머지 본문.
--   - 함수의 시그니처·소유자·security definer·search_path·실행 권한(authenticated만).
--
-- 색인 두 개를 더한다. 끝 8자리 참조(옛 세 칸 양식의 짧은 번호)를 전체 훑기 없이 찾기 위해서이고,
-- private.resolve_shipment_reference의 끝 8자리 조회(같은 식)도 이 색인을 쓴다. id·order_id는 바뀌지 않는 칸이라 HOT 갱신을 막지 않는다.
-- 운영 표는 아직 작아 색인 생성 동안의 쓰기 대기는 순간이다.
--
-- 본문은 지금 DB의 정의에서 바꿀 줄만 앵커 치환한다(앵커가 정확히 한 번 나오지 않으면 멈춘다). 끝에서 운영자 계약 지문을 다시 적는다.
begin;

create index if not exists order_shipments_id_tail_idx on public.order_shipments (right(id::text, 8));
create index if not exists order_shipments_order_id_tail_idx on public.order_shipments (right(order_id::text, 8));

create function pg_temp.fulfillment_scale_patch(p_function regprocedure, p_pairs text[]) returns void
language plpgsql set search_path = '' as $$
declare definition text := pg_get_functiondef(p_function); i integer;
begin
  if array_length(p_pairs, 1) is null or array_length(p_pairs, 1) % 2 <> 0 then raise exception 'fulfillment_scale patch pairs'; end if;
  for i in 1 .. array_length(p_pairs, 1) / 2 loop
    if (length(definition) - length(replace(definition, p_pairs[2 * i - 1], ''))) / length(p_pairs[2 * i - 1]) <> 1 then
      raise exception '% anchor % must appear once', p_function, i;
    end if;
    definition := replace(definition, p_pairs[2 * i - 1], p_pairs[2 * i]);
  end loop;
  execute definition;
end $$;

select pg_temp.fulfillment_scale_patch('public.admin_import_shipment_tracking_batch(jsonb)'::regprocedure, array[
$a$seen uuid[]:='{}'::uuid[];conflicts text[];$a$,
$a$seen uuid[]:='{}'::uuid[];conflicts text[];reference_ids uuid[];reference_tails text[];$a$,
$a$ perform o.id from public.orders o where exists(select 1 from public.order_shipments s
   where s.order_id=o.id and exists(select 1 from jsonb_array_elements(target_rows) row_value
     where lower(btrim(row_value->>'reference')) in (s.id::text,o.id::text,right(s.id::text,8),right(o.id::text,8)))) order by o.id for update;$a$,
$a$ -- 파일의 참조를 먼저 전체 UUID와 끝 8자리로 나누고, 그 값으로 배송 건을 색인에서 찾아 그 주문만 잠근다(2026-12-01).
 -- 잠그는 주문은 전과 같다: 참조가 배송 건 id·주문 id·각각의 끝 8자리 가운데 하나와 같은, 배송 건이 있는 주문.
 -- 전에는 모든 배송 건마다 파일의 모든 줄을 비교해(배송 건 수 × 줄 수) 배송 건이 쌓일수록 반입이 문장 시한에 걸렸다.
 select coalesce(array_agg(distinct case when ref ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then ref::uuid end)
    filter (where ref ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),'{}'::uuid[]),
   coalesce(array_agg(distinct ref) filter (where ref ~ '^[0-9a-f]{8}$'),'{}'::text[])
  into reference_ids,reference_tails
  from (select lower(btrim(row_value->>'reference')) ref from jsonb_array_elements(target_rows) row_value) refs;
 perform o.id from public.orders o where o.id in (
   select s.order_id from public.order_shipments s where s.id=any(reference_ids)
   union all select s.order_id from public.order_shipments s where s.order_id=any(reference_ids)
   union all select s.order_id from public.order_shipments s where right(s.id::text,8)=any(reference_tails)
   union all select s.order_id from public.order_shipments s where right(s.order_id::text,8)=any(reference_tails))
  order by o.id for update;$a$
]);

drop function pg_temp.fulfillment_scale_patch(regprocedure, text[]);

-- 같은 시그니처를 다시 정의해 실행 권한은 그대로지만, 봉인을 한 번 더 적어 둔다(authenticated만 실행).
revoke all on function public.admin_import_shipment_tracking_batch(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.admin_import_shipment_tracking_batch(jsonb) to authenticated;

-- 운영자 계약: 등록된 능력·분류는 그대로 두고 본문 지문만 다시 적는다.
do $contracts$
declare fn regprocedure := 'public.admin_import_shipment_tracking_batch(jsonb)'::regprocedure; contract record;
begin
  select * into contract from private.operator_rpc_contracts r where r.signature::regprocedure = fn;
  if not found then raise exception 'fulfillment_scale_contract_missing: %', fn; end if;
  perform private.register_operator_rpc_contract(fn, contract.capability, contract.guard_kind, contract.legacy_admin_only);
end $contracts$;

notify pgrst, 'reload schema';
commit;
