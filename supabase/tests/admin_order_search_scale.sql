\set ON_ERROR_STOP on
-- 주문통합검색의 조회 모양을 바꾼 migration 20261201230100이 결과를 바꾸지 않았는지 본다.
-- 보는 것:
--   1. 옮기기 전 정의(검색 조건 함수와 목록의 정렬식을 이 파일에 그대로 적어 둔 것)와 지금 목록·상태별 건수·엑셀 크기 세기가
--      조회기준일 여섯 가지 × 조회기간(없음·하루·여러 날·한쪽만·해당 없음) × 정렬 네 가지 × 상태 × 결제수단 × 검색 항목에서 같은 결과를 낸다.
--      같은 주문, 같은 순서(쪽 나눔 포함), 같은 전체 건수, 같은 상태별 건수.
--   2. 고친 검색 조건 함수(private.admin_sales_order_matches)가 모든 주문·조회기준일·기간에서 옮기기 전과 같은 답을 낸다(거래확정 엑셀이 쓴다).
--   3. 엑셀 크기 세기: 주문 수 = 목록 전체 건수, 행 수 = 주문의 상품 줄 수 합(상품 줄이 없는 주문은 1). 권한·입력 검사·봉인.
--   4. 새 내부 함수는 앱 롤이 실행할 수 없다.
-- 준비물은 모두 합성 값이고 rollback된다. 운영자는 명시적 멤버십으로 만든다(레거시 픽스처 없음).
begin;
create function pg_temp.sid(kind text,n integer) returns uuid language sql immutable as $$
 with source as(select md5('order-search-scale:'||kind||':'||n) value)
 select (substr(value,1,8)||'-'||substr(value,9,4)||'-4'||substr(value,14,3)||'-8'||substr(value,18,3)||'-'||substr(value,21,12))::uuid from source;
$$;
create function pg_temp.expect_error(statement text,expected text) returns void language plpgsql as $$begin
 begin execute statement;exception when others then if sqlstate=expected or position(expected in sqlerrm)>0 then return;end if;raise;end;
 raise exception 'Expected error: %',expected;
end $$;
select set_config('request.jwt.claim.sub','',true);

-- 1: 주매니저(sales.read), 2: 출고 전용 운영자(sales.read 없음), 3: 운영자가 아닌 회원, 4·5: 구매자.
insert into auth.users(id,aud,role,email,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
 select pg_temp.sid('actor',n),'authenticated','authenticated','order-search-scale-'||n||'@example.test',now(),'{}','{}' from generate_series(1,5)n;
update public.profiles set role='staff' where id in(pg_temp.sid('actor',1),pg_temp.sid('actor',2));
insert into private.operator_memberships(profile_id,manager_role) values(pg_temp.sid('actor',1),'primary'),(pg_temp.sid('actor',2),'logistics');
update private.operator_access_state set configured=true where id;
update public.profiles set nickname='scale_buyer_alpha',email='scale-alpha@example.test' where id=pg_temp.sid('actor',4);
update public.profiles set nickname='scale_buyer_beta',email='SCALE-Beta@example.test' where id=pg_temp.sid('actor',5);
create function pg_temp.as_actor(n integer) returns void language plpgsql as $$begin
 perform set_config('request.jwt.claim.sub',pg_temp.sid('actor',n)::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.sid('actor',n),'role','authenticated','session_id',pg_temp.sid('session',n))::text,true);
end $$;

insert into public.fulfillment_origins(id,code,name,base_fee,return_address,default_carrier)
 values(pg_temp.sid('origin',1),'order-search-scale-origin','검색 속도 합성 출고지',0,'합성 반송 주소','hanjin');
insert into public.ips(id,title,vertical_key) values('order-search-scale-ip','검색 속도 합성 IP','character');
insert into public.goods(id,ip_id,name,price,stock,stock_qty,origin_id)
 values('order-search-scale-good','order-search-scale-ip','검색 속도 합성 상품',1000,'ok',100000,pg_temp.sid('origin',1));

-- 주문 42건. 상태 일곱 가지가 고루 돌고, 시각은 KST 자정(15:00Z)과 그 앞뒤 1마이크로초에 걸치게 준다.
-- 단계 시각은 그 단계에 이른 주문에만 있고(나머지는 null), 주문금액·기준 시각이 같은 주문이 여럿 있어 정렬의 마지막 기준(주문 id)까지 쓴다.
insert into public.orders(id,user_id,status,total,address,created_at,confirmed_at,shipped_at,delivered_at,done_at,payment_method)
 select pg_temp.sid('order',n),pg_temp.sid('actor',4+n%2),
  (array['pending','paid','confirmed','shipping','delivered','done','canceled'])[1+n%7]::public.order_status,
  1000+(n%5)*1000,
  jsonb_build_object('recipientName','합성수취인'||lpad(n::text,2,'0'),'phone','0100000'||lpad(n::text,4,'0'),'postalCode','12345','address1','합성시 검증로 '||n),
  at_value,
  case when n%7 in(2,3,4,5) then at_value+interval '1 day'+(n%3-1)*interval '1 microsecond' end,
  case when n%7 in(3,4,5) then at_value+interval '2 days'+(n%2)*interval '8 hours' end,
  case when n%7 in(4,5) then at_value+interval '3 days'-(n%3)*interval '1 microsecond' end,
  case when n%7=5 then at_value+interval '4 days' end,
  case when n%3=0 then 'bank_transfer'::public.order_payment_method else 'card'::public.order_payment_method end
 from (select n,'2026-10-01T15:00:00Z'::timestamptz+((n-1)/3)*interval '8 hours'+(n%3-1)*interval '1 microsecond' as at_value from generate_series(1,42)n) source;
-- 상품 줄: 주문마다 1~3줄(40번은 상품 줄이 없다 — 엑셀에서는 1행으로 센다). 이름·옵션에 검색어가 드는 주문이 일부다.
insert into public.goods_variants(id,good_id,name,code,attributes,price,stock_qty)
 values(pg_temp.sid('variant',1),'order-search-scale-good','SCALE머그 옵션','SCALEMUG','{"색상":"합성"}',1000,100000);
insert into public.order_items(id,order_id,good_id,variant_id,good_name_snapshot,good_ip_id_snapshot,qty,unit_price)
 select pg_temp.sid('item',n*10+k),pg_temp.sid('order',n),'order-search-scale-good',
  case when (n+k)%4=0 then pg_temp.sid('variant',1) else (select id from public.goods_variants where good_id='order-search-scale-good' and is_default) end,
  case when n%6=0 then '검색 속도 SCALE키링 '||k else '검색 속도 합성 상품' end,'order-search-scale-ip',1+k,1000
 from generate_series(1,42)n cross join generate_series(1,3)k where n<>40 and k<=1+n%3;
-- 배송 건과 운송장(일부 주문).
insert into public.order_shipments(id,order_id,origin_id,origin_name_snapshot,shipping_fee,shipping_fee_snapshot,status,carrier,tracking_number,shipped_at)
 select pg_temp.sid('shipment',n),pg_temp.sid('order',n),pg_temp.sid('origin',1),'검색 속도 합성 출고지',0,'{}','shipping','hanjin','SCALETRACK'||lpad(n::text,4,'0'),'2026-10-05T00:00:00Z'
 from generate_series(1,42)n where n%7=3;
-- 결제와 결제일 근거. 결제대기(n%7=0)는 결제가 없다. 카드는 승인 시각, 무통장은 입금 확인 시각이 결제일이다.
--   n%8=0: 승인 시각이 비어 결제일이 없다. 상품 주문 하나에는 결제 시도가 하나뿐이다(payment_attempts_one_goods_order_idx).
insert into public.payments(id,user_id,purpose,ref_id,amount,status,payment_key,idempotency_key,provider,created_at)
 select pg_temp.sid('payment',n*10+k),pg_temp.sid('actor',4+n%2),'order',pg_temp.sid('order',n),1000+(n%5)*1000,'paid','order-search-scale-payment-'||n||'-'||k,'order-search-scale-idempotency-'||n||'-'||k,
  case when n%3=0 then 'bank_transfer'::public.payment_provider else 'toss'::public.payment_provider end,'2026-10-02T00:00:00Z'
 from generate_series(1,42)n cross join generate_series(1,1)k where n%7<>0;
insert into public.payment_attempts(id,provider,user_id,purpose,ref_id,amount,currency,state,idempotency_key,provider_order_id,provider_product_code,payment_id,expires_at)
 select pg_temp.sid('attempt',n*10+k),case when n%3=0 then 'bank_transfer'::public.payment_provider else 'toss'::public.payment_provider end,
  pg_temp.sid('actor',4+n%2),'order',pg_temp.sid('order',n),1000+(n%5)*1000,'KRW','approved','order-search-scale-attempt-'||n||'-'||k,
  'order-search-scale-order-'||n||'-'||k,'order-search-scale-product-'||n||'-'||k,pg_temp.sid('payment',n*10+k),now()+interval '1 day'
 from generate_series(1,42)n cross join generate_series(1,1)k where n%7<>0;
insert into private.payment_provider_evidence(payment_attempt_id,evidence_kind,provider_payment_key,provider_transaction_id,approved_at)
 select pg_temp.sid('attempt',n*10+k),'confirm_approved','order-search-scale-payment-'||n||'-'||k,'order-search-scale-transaction-'||n||'-'||k,
  -- 승인 시각은 주문 9시간 뒤다. 주문일과 결제일이 다른 KST 날짜에 걸리는 주문이 생긴다.
  case when n%8=0 then null else '2026-10-01T15:00:00Z'::timestamptz+((n-1)/3)*interval '8 hours'+(n%3-1)*interval '1 microsecond'+interval '9 hours' end
 from generate_series(1,42)n cross join generate_series(1,1)k where n%7<>0 and n%3<>0;
insert into public.bank_transfer_confirmations(order_id,attempt_id,confirmed_by,confirmed_at,memo)
 select pg_temp.sid('order',n),pg_temp.sid('attempt',n*10+1),pg_temp.sid('actor',1),'2026-10-03T14:59:59.999999Z'::timestamptz+(n%2)*interval '1 microsecond','합성 입금 확인 근거'
 from generate_series(1,42)n where n%7<>0 and n%3=0 and n%9<>0;

-- 옮기기 전 정의 그대로(20261201230100 직전 DB의 private.admin_sales_order_matches 본문). 조회기준일은 private.admin_sales_order_date가 정한다(바꾸지 않았다).
create function pg_temp.legacy_matches(p_order public.orders,p_from date,p_to date,p_query text,p_field text,p_date_field text,p_payment_method text)
returns boolean language sql stable as $$
 select (p_payment_method is null or (p_order).payment_method::text=p_payment_method)
  and (p_from is null or private.admin_sales_order_date(p_order,p_date_field)>=(p_from::timestamp at time zone 'Asia/Seoul'))
  and (p_to is null or private.admin_sales_order_date(p_order,p_date_field)<((p_to+1)::timestamp at time zone 'Asia/Seoul'))
  and (p_query is null
   or (p_field in ('all','order') and (position(lower(p_query) in lower((p_order).id::text))>0 or position(p_query in (p_order).order_number)>0))
   or (p_field in ('all','nickname') and exists(select 1 from public.profiles p where p.id=(p_order).user_id and position(lower(p_query) in lower(coalesce(p.nickname,'')))>0))
   or (p_field in ('all','email') and exists(select 1 from public.profiles p where p.id=(p_order).user_id and position(lower(p_query) in lower(coalesce(p.email,'')))>0))
   or (p_field in ('all','recipient') and position(lower(p_query) in lower(coalesce(private.operational_order_address((p_order).id)->>'recipientName','')))>0)
   or (p_field in ('all','phone') and position(nullif(regexp_replace(p_query,'[[:space:]-]','','g'),'') in regexp_replace(coalesce(private.operational_order_address((p_order).id)->>'phone',''),'[[:space:]-]','','g'))>0)
   or (p_field in ('all','tracking') and exists(select 1 from public.order_shipments s where s.order_id=(p_order).id
     and position(nullif(regexp_replace(lower(p_query),'[[:space:]-]','','g'),'') in lower(coalesce(s.tracking_number,'')))>0))
   or (p_field in ('all','tracking') and exists(select 1 from public.order_shipment_extra_trackings extra where extra.order_id=(p_order).id
     and position(nullif(regexp_replace(lower(p_query),'[[:space:]-]','','g'),'') in lower(extra.tracking_number))>0))
   or (p_field in ('all','product') and exists(select 1 from public.order_items i where i.order_id=(p_order).id
     and (position(lower(p_query) in lower(i.good_name_snapshot))>0
       or position(lower(p_query) in lower(coalesce(i.variant_name_snapshot,'')))>0
       or position(lower(p_query) in lower(coalesce(i.variant_code_snapshot,'')))>0)))
  );
$$;

-- 한 조건을 옮기기 전 방식(주문 표 전체에 조건 함수를 대고 목록의 옛 정렬식으로 줄 세우기)과 지금 함수로 각각 구해 맞댄다.
-- 목록은 세 쪽(처음 7건, 5건 건너뛴 7건, 100건)을 본다. 다르면 조건과 두 결과를 적어 멈춘다.
create function pg_temp.check_search(p_status text,p_from date,p_to date,p_query text,p_field text,p_date_field text,p_sort text,p_payment_method text)
returns void language plpgsql as $$
declare
 needle text:=nullif(btrim(coalesce(p_query,'')),'');
 label text:=format('status=%s from=%s to=%s query=%s field=%s date=%s sort=%s method=%s',p_status,p_from,p_to,p_query,p_field,p_date_field,p_sort,p_payment_method);
 expected_ids uuid[]; expected_total bigint; expected_counts jsonb; expected_rows bigint;
 page record; actual_ids uuid[]; actual_total bigint; actual jsonb;
begin
 with matched as (
  select orders.id,orders.status,row_number() over(order by
    case when p_sort='amount_high' then orders.total end desc nulls last,
    case when p_sort='amount_low' then orders.total end asc nulls last,
    case when p_sort='oldest' then private.admin_sales_order_date(orders,p_date_field) end asc nulls last,
    case when p_sort<>'oldest' then private.admin_sales_order_date(orders,p_date_field) end desc nulls last,
    case when p_sort='oldest' then orders.id end asc,
    orders.id desc) as position
  from public.orders as orders join public.profiles as profile on profile.id=orders.user_id
  where (p_status is null or orders.status::text=p_status)
   and pg_temp.legacy_matches(orders,p_from,p_to,needle,p_field,p_date_field,p_payment_method))
 select coalesce(array_agg(id order by position),'{}'),count(*),
  coalesce(sum(greatest(1,(select count(*) from public.order_items i where i.order_id=matched.id))),0)
 into expected_ids,expected_total,expected_rows from matched;
 select jsonb_object_agg(known.value,coalesce(counted.total,0)) into expected_counts
 from unnest(enum_range(null::public.order_status)) known(value)
 left join (select o.status,count(*) total from public.orders o
  where pg_temp.legacy_matches(o,p_from,p_to,needle,p_field,p_date_field,p_payment_method) group by o.status) counted on counted.status=known.value;

 for page in select * from (values(7,0),(7,5),(100,0)) as pages(size,skip) loop
  select coalesce(array_agg(listed.id order by listed.ordinality),'{}'),max(listed.total_count) into actual_ids,actual_total
  from public.admin_search_orders_console(p_status=>p_status,p_from=>p_from,p_to=>p_to,p_query=>p_query,p_limit=>page.size,p_offset=>page.skip,
   p_field=>p_field,p_date_field=>p_date_field,p_sort=>p_sort,p_payment_method=>p_payment_method) with ordinality as listed;
  if actual_ids is distinct from expected_ids[page.skip+1:page.skip+page.size] or (cardinality(actual_ids)>0 and actual_total is distinct from expected_total) then
   raise exception E'order list differs (%, limit % offset %)\nexpected % of %\nactual   % of %',label,page.size,page.skip,
    expected_ids[page.skip+1:page.skip+page.size],expected_total,actual_ids,actual_total;
  end if;
 end loop;
 if p_status is null and p_sort='newest' then
  actual:=public.admin_sales_order_counts(p_from=>p_from,p_to=>p_to,p_query=>p_query,p_field=>p_field,p_date_field=>p_date_field,p_payment_method=>p_payment_method);
  if actual is distinct from expected_counts then raise exception E'order counts differ (%)\nexpected %\nactual   %',label,expected_counts,actual;end if;
 end if;
 if p_sort='newest' then
  actual:=public.admin_sales_order_export_size(p_status=>p_status,p_from=>p_from,p_to=>p_to,p_query=>p_query,p_field=>p_field,p_date_field=>p_date_field,p_payment_method=>p_payment_method);
  if actual is distinct from jsonb_build_object('orders',expected_total,'rows',expected_rows) then
   raise exception E'export size differs (%)\nexpected orders % rows %\nactual   %',label,expected_total,expected_rows,actual;end if;
 end if;
end $$;

select pg_temp.as_actor(1);

-- 1-가) 조회기준일 여섯 × 조회기간 일곱 × 정렬 넷(상태·검색어 없음). 기간은 준비물의 날짜(10-02 ~ 10-10 KST)를 가른다.
select count(pg_temp.check_search(null,r.from_date,r.to_date,null,'all',f.field,s.sort,null)) as checked_date_fields_ranges_sorts
from unnest(array['ordered','paid','confirmed','shipped','delivered','settled']) f(field)
cross join (values(null::date,null::date),('2026-10-02','2026-10-02'),('2026-10-03','2026-10-05'),(null,'2026-10-04'),('2026-10-05',null),
 ('2026-10-06','2026-10-06'),('2026-09-01','2026-09-01')) r(from_date,to_date)
cross join unnest(array['newest','oldest','amount_high','amount_low']) s(sort);
-- 1-나) 상태 × 결제수단 × 조회기준일(기간 하나).
select count(pg_temp.check_search(st.status,'2026-10-03','2026-10-06',null,'all',f.field,'newest',m.method)) as checked_status_method
from unnest(array[null,'pending','paid','confirmed','shipping','delivered','done','canceled']) st(status)
cross join unnest(array[null,'card','bank_transfer']) m(method)
cross join unnest(array['ordered','paid','confirmed','shipped','delivered','settled']) f(field);
-- 1-다) 검색 항목마다 검색어(있는 값·없는 값) × 조회기준일 둘 × 기간 유무 × 정렬 둘.
select count(pg_temp.check_search(null,r.from_date,r.to_date,q.query,q.field,f.field,s.sort,null)) as checked_queries
from (values('all','합성수취인1'),('all','scale_buyer_alpha'),('all','SCALE머그'),('all','없는검색어'),('order',left(pg_temp.sid('order',7)::text,8)),
 ('order',(select right(order_number,6) from public.orders where id=pg_temp.sid('order',9))),('nickname','SCALE_BUYER_BETA'),('email','scale-beta@'),
 ('recipient','합성수취인2'),('phone','010-0000-0012'),('phone','0100000 003'),('tracking','scale-track0003'),('tracking','SCALETRACK'),
 ('product','scale키링'),('product','scalemug'),('product','SCALE머그 옵션'),('all','  합성수취인07  ')) q(field,query)
cross join unnest(array['ordered','paid']) f(field)
cross join (values(null::date,null::date),('2026-10-03','2026-10-06')) r(from_date,to_date)
cross join unnest(array['newest','amount_low']) s(sort);

-- 준비물이 실제로 조건을 가르는지 값으로 못 박는다(둘이 똑같이 비어 있는 경우를 막는다).
select 1/case when
 (select max(total_count) from public.admin_search_orders_console(p_limit=>1,p_query=>'합성수취인'))=42
 and (select max(total_count) from public.admin_search_orders_console(p_limit=>1,p_query=>'합성수취인',p_from=>'2026-10-02',p_to=>'2026-10-02',p_date_field=>'ordered')) between 1 and 41
 and (select max(total_count) from public.admin_search_orders_console(p_limit=>1,p_query=>'합성수취인',p_from=>'2026-10-02',p_to=>'2026-10-10',p_date_field=>'paid')) between 1 and 35
 and (select max(total_count) from public.admin_search_orders_console(p_limit=>1,p_query=>'합성수취인',p_from=>'2026-10-04',p_to=>'2026-10-20',p_date_field=>'settled'))=6
 and (select count(*) from public.admin_search_orders_console(p_limit=>100,p_query=>'합성수취인',p_from=>'2026-09-01',p_to=>'2026-09-01'))=0
 and (public.admin_sales_order_export_size(p_query=>'합성수취인')->>'orders')::integer=42
 and (public.admin_sales_order_export_size(p_query=>'합성수취인')->>'rows')::integer=(select count(*) from public.order_items where good_id='order-search-scale-good')+1
 then 1 else 0 end as assert_fixture_splits_conditions;

-- 2. 고친 검색 조건 함수가 모든 주문·조회기준일·기간·결제수단에서 옮기기 전과 같은 답을 낸다.
select 1/case when not exists(
 select 1 from public.orders o
 cross join unnest(array['ordered','paid','confirmed','shipped','delivered','settled']) f(field)
 cross join (values(null::date,null::date),('2026-10-02','2026-10-02'),('2026-10-03','2026-10-05'),(null,'2026-10-04'),('2026-10-05',null),('2026-10-06','2026-10-06')) r(from_date,to_date)
 cross join unnest(array[null,'card']) m(method)
 where o.id in(select pg_temp.sid('order',n) from generate_series(1,42)n)
  and private.admin_sales_order_matches(o,r.from_date,r.to_date,null,'all',f.field,m.method)
   is distinct from pg_temp.legacy_matches(o,r.from_date,r.to_date,null,'all',f.field,m.method))
 then 1 else 0 end as assert_patched_matches_equals_legacy;

-- 3. 엑셀 크기 세기의 권한·입력 검사·봉인. 목록과 같은 권한(sales.read)이다.
select pg_temp.expect_error($$select public.admin_sales_order_export_size(p_status=>'made_up')$$,'invalid order status filter');
select pg_temp.expect_error($$select public.admin_sales_order_export_size(p_date_field=>'made_up')$$,'invalid_sales_search');
select pg_temp.expect_error($$select public.admin_sales_order_export_size(p_from=>'2026-10-05',p_to=>'2026-10-04')$$,'invalid_sales_search');
select pg_temp.as_actor(2);
select pg_temp.expect_error($$select public.admin_sales_order_export_size()$$,'operator_capability_required');
select pg_temp.as_actor(3);
select pg_temp.expect_error($$select public.admin_sales_order_export_size()$$,'operator_capability_required');
select pg_temp.expect_error($$select public.admin_search_orders_console()$$,'42501');
select pg_temp.expect_error($$select public.admin_sales_order_counts()$$,'42501');
select set_config('request.jwt.claim.sub','',true),set_config('request.jwt.claims','',true);
select pg_temp.expect_error($$select public.admin_sales_order_export_size()$$,'operator_capability_required');
select 1/case when has_function_privilege('authenticated','public.admin_sales_order_export_size(text,date,date,text,text,text,text)','execute')
 and not has_function_privilege('anon','public.admin_sales_order_export_size(text,date,date,text,text,text,text)','execute')
 and not has_function_privilege('service_role','public.admin_sales_order_export_size(text,date,date,text,text,text,text)','execute')
 and (select provolatile='s' and prosecdef and 'search_path=""'=any(proconfig) from pg_proc
   where oid='public.admin_sales_order_export_size(text,date,date,text,text,text,text)'::regprocedure)
 and exists(select 1 from private.operator_rpc_contracts c
   where to_regprocedure(c.signature)='public.admin_sales_order_export_size(text,date,date,text,text,text,text)'::regprocedure and c.capability='sales.read' and c.guard_kind='read')
 -- 4. 새 내부 함수와 고친 내부 함수는 앱 롤이 실행할 수 없고, 고친 함수들의 실행 권한은 전과 같다.
 and not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='private' and p.proname in('admin_sales_matched_orders','admin_sales_order_matches','admin_search_orders_console_before_numbers')
    and (has_function_privilege('anon',p.oid,'execute') or has_function_privilege('authenticated',p.oid,'execute') or has_function_privilege('service_role',p.oid,'execute')))
 and has_function_privilege('authenticated','public.admin_sales_order_counts(date,date,text,text,text,text)','execute')
 and not has_function_privilege('anon','public.admin_sales_order_counts(date,date,text,text,text,text)','execute')
 and not has_function_privilege('service_role','public.admin_sales_order_counts(date,date,text,text,text,text)','execute')
 then 1 else 0 end as assert_sealed_and_registered;

rollback;
