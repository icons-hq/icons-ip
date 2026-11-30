-- 읽기 조회 세 곳을 운영자가 쓰는 번호로 맞춘다(PR #760 후속). 돈·재고·상태는 바뀌지 않는다 — 모두 읽기 전용 함수다.
--
--   1) 요청번호 검색: 검색어가 화면에 보이는 요청번호('C' + 숫자, 대소문자·앞의 0 무관 — 예: C00021)이면 그 번호의 요청만 찾는다.
--      앱은 'C00021'을 '21'로 바꿔 보냈고, DB는 '21'을 주문 내부 번호·주문번호(20자리 숫자)·요청번호 어디든 부분 일치로 찾아
--      주문번호에 21이 든 다른 요청이 줄줄이 나왔다. 이제 요청번호 꼴은 reference와 정확히 같은 요청 하나만 본다.
--        - '전체'와 '주문·요청번호' 검색에서만 그렇게 본다(요청번호를 찾는 검색 항목이 그 둘이다). 구매자·이메일·수령인·상품주문번호·상품 검색은 그대로다.
--        - 숫자만 온 검색어('21')와 다른 글은 지금과 똑같이 부분 일치로 찾는다(옛 앱이 보내던 값도 그대로 통과한다).
--        - 이 함수를 부르는 곳은 목록(admin_search_order_claims_console → private.admin_search_order_claims_console_before_numbers)과
--          단계별 건수(admin_order_claim_stage_counts_console) 둘뿐이다. 목록 엑셀도 같은 목록 조회를 지나므로 셋이 같은 검색을 쓴다. 두 함수의 본문은 바꾸지 않는다.
--   2) 선물 내역: 선물 한 줄(private.gift_console_row)에 연결 주문의 주문번호(orderNumber)를 더한다. 주문이 없으면 null이다.
--      선물 목록(admin_list_gifts)과 엑셀 준비(admin_prepare_gift_export)가 이 줄을 그대로 싣는다. 둘 다 sales.read로 열리고,
--      주문번호는 같은 권한으로 주문 목록에서 이미 보는 값이다. 키가 하나 늘 뿐 있던 키의 값·모양은 같다.
--   3) 정기구매 회차: 회차 한 줄(private.subscription_cycle_page)에 주문번호(orderNumber)를 더한다. 주문이 없으면 null이다.
--      운영자 상세(admin_get_goods_subscription)와 고객 회차 목록(get_my_goods_subscription_cycles)이 같은 함수를 쓴다.
--      고객 파서(parseSubscriptionCycle)는 아는 키만 읽어 더해진 키를 무시하고, 주문은 정기구매 주인의 주문이라 고객 화면은 달라지지 않는다.
--
-- 시그니처·실행 권한은 그대로다(세 함수 모두 봉인돼 있어 postgres만 부른다). 본문의 지문이 바뀌므로 끝에서 운영자 내부 계약을 다시 등록한다.
-- 재정의 원문은 이 migration을 쓰기 직전 DB의 pg_get_functiondef다(옛 migration 파일이 아니다).

-- 1) 요청번호 검색. 바뀐 곳은 p_query 조건 한 덩어리뿐이다: 요청번호 꼴이면 reference 정확 일치, 아니면 예전 조건 그대로.
--    정규식은 18자리까지만 받아 bigint로 바꿀 때 넘치지 않는다(더 긴 숫자는 요청번호가 될 수 없어 예전처럼 부분 일치로 간다).
create or replace function private.admin_sales_claim_matches(
 p_claim public.order_cancellation_requests,p_reason_type text,p_from date,p_to date,
 p_query text,p_field text,p_date_field text
) returns boolean language sql stable security invoker set search_path='' as $$
 select (p_reason_type is null or (p_reason_type not like 'staff:%' and (p_claim).reason_type=p_reason_type)
  or(p_reason_type like 'staff:%' and (p_claim).reason_type='staff' and (p_claim).staff_reason_code=substr(p_reason_type,7)))
  and (p_from is null or private.admin_sales_claim_date(p_claim,p_date_field)>=(p_from::timestamp at time zone 'Asia/Seoul'))
  and (p_to is null or private.admin_sales_claim_date(p_claim,p_date_field)<((p_to+1)::timestamp at time zone 'Asia/Seoul'))
  and (p_query is null
   -- 요청번호 꼴('C00021')은 그 번호의 요청만 찾는다. 주문번호·구매자·상품 글에 우연히 들어 있는 글자로 번지지 않는다.
   or case when p_field in ('all','order') and p_query ~ '^[Cc]0*[1-9][0-9]{0,17}$'
    then (p_claim).reference=substring(p_query from '^[Cc]0*([1-9][0-9]{0,17})$')::bigint
    -- 숫자만 온 검색어와 다른 글: 아래는 예전 조건 그대로다.
    else (p_field in ('all','order') and ((position(lower(p_query) in lower((p_claim).order_id::text))>0 or exists(select 1 from public.orders numbered where numbered.id=(p_claim).order_id and position(p_query in numbered.order_number)>0))
     or position(lower(p_query) in (p_claim).reference::text)>0))
   or exists(select 1 from public.orders o join public.profiles p on p.id=o.user_id where o.id=(p_claim).order_id
    and ((p_field in ('all','buyer') and position(lower(p_query) in lower(coalesce(p.nickname,'')))>0)
      or (p_field in ('all','email') and position(lower(p_query) in lower(coalesce(p.email,'')))>0)
      or (p_field in ('all','recipient') and position(lower(p_query) in lower(coalesce(private.operational_order_address(o.id)->>'recipientName','')))>0)))
   -- IDs use literal, case-insensitive contains like the existing order/item list.
   -- A matching item selects its whole claim; multiple matches never duplicate it.
   or exists(select 1 from public.order_items i where i.order_id=(p_claim).order_id
    and ((p_field in ('all','item') and (position(lower(p_query) in lower(i.id::text))>0 or position(p_query in i.product_order_number)>0))
      or (p_field in ('all','product') and position(lower(p_query) in lower(i.good_id))>0))) end);
$$;

-- 2) 선물 한 줄에 연결 주문의 주문번호를 더한다. 바뀐 곳은 끝의 'orderNumber' 한 키뿐이다.
create or replace function private.gift_console_row(p_id uuid) returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('id',g.id,'state',private.gift_console_state(g),'senderName',left(g.sender_label,200),
  'recipientName',left(g.recipient_label,200),'goodsLabel',coalesce((select string_agg(
   left(coalesce(i.item_display->>'name','상품'),200)||case when nullif(i.item_display->>'variantName','') is null then ''
    else ' / '||left(i.item_display->>'variantName',200) end||' × '||i.qty::text,E'\n' order by i.position)
   from private.gift_items i where i.gift_id=g.id),''),'quantity',(select coalesce(sum(i.qty),0) from private.gift_items i where i.gift_id=g.id),
  'createdAt',g.created_at,'expiresAt',g.expires_at,'acceptedAt',g.accepted_at,'orderId',g.order_id,
  'orderNumber',(select o.order_number from public.orders o where o.id=g.order_id))
 from private.gift_intents g where g.id=p_id;
$$;

-- 3) 정기구매 회차 한 줄에 주문번호를 더한다. 바뀐 곳은 'orderId' 다음의 'orderNumber' 한 키뿐이다(주문은 이미 left join으로 읽고 있다).
create or replace function private.subscription_cycle_page(p_plan_id uuid,p_before_number integer,p_limit integer) returns jsonb language sql stable security invoker set search_path='' as $$
 with page as(select * from private.goods_subscription_cycles where plan_id=p_plan_id and (p_before_number is null or cycle_number<p_before_number) order by cycle_number desc limit p_limit+1),
 shown as(select * from page order by cycle_number desc limit p_limit)
 select jsonb_build_object('rows',coalesce((select jsonb_agg(jsonb_build_object('id',c.id,'number',c.cycle_number,'state',c.state,'scheduledAt',c.scheduled_at,
  'orderId',c.order_id,'orderNumber',o.order_number,'orderStatus',o.status,'amount',o.total,'settledAt',c.settled_at,'reason',c.safe_reason) order by c.cycle_number desc)
  from shown c left join public.orders o on o.id=c.order_id),'[]'::jsonb),'total',(select count(*) from private.goods_subscription_cycles where plan_id=p_plan_id),
  'hasMore',(select count(*)>p_limit from page),'nextBeforeNumber',case when (select count(*)>p_limit from page) then (select min(cycle_number) from shown) end);
$$;

-- 세 함수는 앱 롤이 직접 부르지 못한다(부르는 운영자 함수가 postgres 권한으로 읽는다). 같은 시그니처라 권한은 그대로지만 봉인을 한 번 더 적어 둔다.
revoke all on function private.admin_sales_claim_matches(public.order_cancellation_requests,text,date,date,text,text,text),
 private.gift_console_row(uuid),private.subscription_cycle_page(uuid,integer,integer) from public,anon,authenticated,service_role;
grant execute on function private.admin_sales_claim_matches(public.order_cancellation_requests,text,date,date,text,text,text),
 private.gift_console_row(uuid),private.subscription_cycle_page(uuid,integer,integer) to postgres;

-- 다시 정의한 세 함수의 본문 지문을 운영자 내부 계약에 재등록한다(봉인한 뒤에 한다 — 지문에 실행 권한이 들어간다).
select private.register_operator_internal_contract('private.admin_sales_claim_matches(public.order_cancellation_requests,text,date,date,text,text,text)'::regprocedure);
select private.register_operator_internal_contract('private.gift_console_row(uuid)'::regprocedure);
select private.register_operator_internal_contract('private.subscription_cycle_page(uuid,integer,integer)'::regprocedure);
