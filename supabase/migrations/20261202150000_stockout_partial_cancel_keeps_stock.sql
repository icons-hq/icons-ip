-- 재고 부족 부분 취소는 판매 재고(재고수량)를 되돌리지 않는다 — ADR-0032 보완 2026-12-02.
--
-- 맥락: 재고 부족 부분 취소는 창고에 실물이 없어 보낼 수 없는 수량을 취소한다. 지금까지는 취소한 수량을 판매 재고로 되돌려
-- (order.option_stock_partially_restored), 품절이던 옵션이 0 → 1이 되어 쇼핑몰에서 다시 팔렸다 — 창고에 없는 물건을 또 파는
-- 초과 판매다. 운영 첫 부분 취소(주문 20261202110110000054, 피크닉 옵션 재고 0) 직전에 발견했다.
-- 2026-12-02 사용자 결정(원문): 질문 "재고 부족으로 취소할 때는 재고를 되돌리지 않도록 코드를 고칠까요?"에 "네, 고쳐줘".
--
-- 바꾸는 것: private.apply_order_partial_cancellation의 재고 부족 분기(부분 반품은 앞에서 apply_order_partial_return으로 빠진다)에서
-- 수량 단위 재고 복원(restore_order_item_partial_supply)을 부르지 않고, 되돌리지 않은 수량을 감사 기록
-- 'order.option_stock_stockout_not_restored'로 남긴다(품목·옵션·수량·부분 취소). 다른 줄은 바꾸지 않는다(앵커 치환).
--
-- 그대로인 것(읽는 쪽이 이미 이 모델과 맞는다):
-- - 뒤의 주문 전체 취소 복원(restore_order_item_supply)은 부분 취소 원장의 취소 수량을 빼고 남은 수량만 되돌린다 — 실제 복원 여부가 아니라
--   원장 수량이라, 부분 취소한 수량은 그때도 되돌리지 않는다.
-- - 재고 대조(stock_reconcile_flows)의 출고 대기 수량은 살아 있는 수량이다. 되돌리지 않으면 '재고수량 + 출고 대기'가 창고 실물과 맞는다
--   (되돌리면 1개 많게 보여 대조에서 빼야 했다).
-- - 취소 뒤 출고 발견(warehouse_stop_replies)은 실제 복원 감사(order.option_stock_partially_restored)의 delta 합만 다시 뺀다 — 이 경로는
--   그 감사를 남기지 않으므로 다시 빼지 않는다(되돌린 적이 없다).
-- - 결제확인필요 해소(service_resolve_order_partial_cancellation)의 승계 재시도는 복원이 없으니 일어나지 않는다(followedSuccessor = false).
-- - 부분 반품(reason_code = 'return')의 복원(restore_order_item_returned_supply)은 실물이 돌아오므로 그대로다.
-- restore_order_item_partial_supply는 부르는 곳이 없어지지만 되돌리기(롤백 migration)를 위해 남긴다.

do $patch$
declare
  target regprocedure := 'private.apply_order_partial_cancellation(uuid,uuid,text,boolean)'::regprocedure;
  def text := pg_get_functiondef('private.apply_order_partial_cancellation(uuid,uuid,text,boolean)'::regprocedure);
  anchor text := $a$    perform private.restore_order_item_partial_supply(line.order_item_id, line.qty, p_id, '재고 부족 부분 취소', p_follow_successor);$a$;
  replacement text := $r$    -- 재고 부족 부분 취소(ADR-0032 보완 2026-12-02): 창고에 실물이 없어 취소하는 수량이라 판매 재고로 되돌리지 않는다.
    -- 되돌리면 품절 옵션이 다시 팔린다. 되돌리지 않은 수량은 감사 기록에 남긴다(재고 대조·취소 뒤 출고 발견은 이 기록을 복원으로 세지 않는다).
    insert into public.audit_log(actor_id, action, target, diff)
    select p_actor, 'order.option_stock_stockout_not_restored', 'order:' || i.order_id::text,
      jsonb_build_object('orderItemId', i.id, 'goodId', i.good_id, 'variantId', i.variant_id, 'qty', line.qty,
        'supplySource', i.supply_source, 'reason', '재고 부족 부분 취소', 'partialCancellationId', p_id)
    from public.order_items i where i.id = line.order_item_id;$r$;
  hits integer;
begin
  hits := (length(def) - length(replace(def, anchor, ''))) / length(anchor);
  if hits <> 1 then
    raise exception 'apply_order_partial_cancellation: restore anchor matched % times (expected 1)', hits;
  end if;
  execute replace(def, anchor, replacement);
  if position('restore_order_item_partial_supply' in pg_get_functiondef(target)) > 0 then
    raise exception 'apply_order_partial_cancellation still calls restore_order_item_partial_supply';
  end if;
end
$patch$;

comment on function private.restore_order_item_partial_supply(uuid, integer, uuid, text, boolean) is
  '2026-12-02부터 부르는 곳이 없다 — 재고 부족 부분 취소는 판매 재고를 되돌리지 않는다(ADR-0032 보완 2026-12-02). 되돌리기(롤백)용으로 남긴다.';
