\set ON_ERROR_STOP on
-- 관리자 홈 판매 집계(public.admin_home_insights, migration 20261201230000).
-- 보는 것:
--   1. 봉인·읽기 전용·운영자 계약 등록·색인.
--   2. 권한: 홈 요약을 보는 운영자(platform.manage + sales.manage + sales.read)만 부를 수 있다.
--   3. 옮기기 전 정의와 같은 숫자: 앱이 줄을 하나씩 읽어 더하던 방식(lib/admin/insights.server.ts의 옛 구현)을 SQL로 그대로 다시 적어
--      (pg_temp.legacy_insights) 1·7·30일 기간 모두에서 새 함수의 결과와 맞댄다. 준비물은 기간 경계(이번·직전 기간 시작의 앞뒤 1마이크로초),
--      KST 자정, 미래 시각, 집계에서 빠져야 하는 결제 상태·용도·주문 상태, 매출이 같은 IP(순서), 여섯 번째 이후 IP(잘림)를 모두 담는다.
--   4. 그 옛 방식이 읽던 줄(열람 정책을 지난 줄)이 홈 운영자에게는 표 전체와 같다 — 새 함수가 표 전체를 세어도 같은 숫자인 근거.
--   5. 돌려주는 값은 집계뿐이다(낱건·개인정보 키가 없다).
-- 준비물은 모두 합성 값이고 rollback된다.
begin;
create function pg_temp.expect_error(statement text,expected text) returns void language plpgsql as $$begin
 begin execute statement;exception when others then if position(expected in sqlerrm)>0 or sqlstate=expected then return;end if;raise;end;
 raise exception 'Expected error: %',expected;
end $$;
select set_config('request.jwt.claim.sub','',true);

-- 1: 주매니저(홈 요약을 본다), 2: 부매니저(홈 요약 없음), 3: 인플루언서 매니저(sales.read·stats.read만), 4: 운영자가 아닌 회원, 5·6: 구매자.
insert into auth.users(id,aud,role,email,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
 select ('a11d0000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'authenticated','authenticated','home-insights-'||n||'@example.test',now(),'{}','{}',now(),now()
 from generate_series(1,6) n;
update public.profiles set nickname='TEST 홈 집계 '||right(id::text,2),birth_date='2000-01-01',onboarded_at=now(),consents='{"terms":true,"privacy":true}',
 role=case when right(id::text,2) in('01','02','03') then 'staff'::public.user_role else 'user'::public.user_role end
 where id::text like 'a11d0000-0000-4000-8000-%';
insert into private.operator_memberships(profile_id,manager_role) values
 ('a11d0000-0000-4000-8000-000000000001','primary'),('a11d0000-0000-4000-8000-000000000002','deputy'),('a11d0000-0000-4000-8000-000000000003','influencer');
update private.operator_access_state set configured=true where id;
create function pg_temp.as_actor(n integer) returns void language plpgsql as $$begin
 perform set_config('request.jwt.claim.sub','a11d0000-0000-4000-8000-'||lpad(n::text,12,'0'),true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub','a11d0000-0000-4000-8000-'||lpad(n::text,12,'0'),'role','authenticated','session_id','a11d0000-0000-4000-9000-'||lpad(n::text,12,'0'))::text,true);
end $$;

-- 기간 경계. 앱과 같은 계산이다: 창 시작 = (지금 - (일수-1)일)의 KST 날짜의 KST 자정, 직전 창 시작 = 창 시작 - 일수 * 24시간.
create function pg_temp.window_start(p_days integer) returns timestamptz language sql stable as $$
 select (((now() - (p_days - 1) * interval '24 hours') at time zone 'Asia/Seoul')::date)::timestamp at time zone 'Asia/Seoul';
$$;
create function pg_temp.previous_start(p_days integer) returns timestamptz language sql stable as $$
 select pg_temp.window_start(p_days) - p_days * interval '24 hours';
$$;

-- 1. 봉인: authenticated만 실행. STABLE(쓰는 문장을 실행할 수 없다)·SECURITY DEFINER·search_path 고정. 운영자 계약은 platform.manage 읽기. 색인 둘.
select 1/case when has_function_privilege('authenticated','public.admin_home_insights(timestamptz,timestamptz)','execute')
 and not has_function_privilege('anon','public.admin_home_insights(timestamptz,timestamptz)','execute')
 and not has_function_privilege('service_role','public.admin_home_insights(timestamptz,timestamptz)','execute')
 and (select provolatile='s' and prosecdef and 'search_path=""'=any(proconfig) and pg_get_userbyid(proowner)='postgres'
   from pg_proc where oid='public.admin_home_insights(timestamptz,timestamptz)'::regprocedure)
 and exists(select 1 from private.operator_rpc_contracts c join pg_proc p on p.oid=to_regprocedure(c.signature)
   where p.oid='public.admin_home_insights(timestamptz,timestamptz)'::regprocedure and c.capability='platform.manage' and c.guard_kind='read'
     and not c.legacy_admin_only and c.body_md5=md5(p.prosrc))
 and to_regclass('public.orders_created_at_idx') is not null and to_regclass('public.payments_paid_created_at_idx') is not null
 then 1 else 0 end as assert_sealed_registered_indexed;
-- 매출에 드는 주문 상태는 통계 리포트(private.revenue_order_statuses)와 같은 목록이다. 그 목록을 바꾸면 여기서 걸려 admin_home_insights도 함께 고치게 한다
-- (아래 3번이 이 다섯 상태만 매출에 드는지 값으로 본다).
select 1/case when private.revenue_order_statuses()=array['paid','confirmed','shipping','delivered','done']::public.order_status[]
 then 1 else 0 end as assert_revenue_statuses_match_reports;

-- 준비물: IP 여섯(일곱 번째 IP는 ips에 없다 — 이름 대신 id가 나와야 한다), 상품 하나.
insert into public.ips(id,title,vertical_key,published_at)
 select 'home-insights-ip-'||c,'TEST 홈 집계 IP '||upper(c),'character',now() from unnest(array['a','b','c','d','e','f']) c;
insert into public.fulfillment_origins(id,code,name,default_carrier,base_fee,return_address,is_active)
 values('a11d0000-0000-4000-8000-000000000010','home-insights-origin','TEST 출고지','hanjin',3000,'TEST 합성 주소',true);
insert into public.goods(id,ip_id,name,price,stock,stock_qty,origin_id) values
 ('home-insights-good','home-insights-ip-a','TEST 홈 집계 상품',1000,'ok',100000,'a11d0000-0000-4000-8000-000000000010');

-- 주문 하나와 상품 줄들. lines = [{"n": 상품 줄 번호(id 끝자리), "ip": IP 끝 글자, "qty": 수량, "price": 단가}, ...]
create function pg_temp.add_order(n integer,p_status public.order_status,p_created timestamptz,lines jsonb) returns void language plpgsql as $$
declare oid uuid:=('a11d0000-0000-4001-8000-'||lpad(n::text,12,'0'))::uuid;line jsonb;
begin
 insert into public.orders(id,user_id,status,total,shipping_fee,address,created_at) values(oid,'a11d0000-0000-4000-8000-000000000005',p_status,
  (select sum((l->>'qty')::bigint*(l->>'price')::bigint) from jsonb_array_elements(lines) l),0,
  '{"recipientName":"TEST 홈 집계","phone":"01000000000","postalCode":"12345","address1":"TEST 합성 주소"}',p_created);
 for line in select * from jsonb_array_elements(lines) loop
  insert into public.order_items(id,order_id,good_id,variant_id,qty,unit_price,good_name_snapshot,good_ip_id_snapshot)
   select ('a11d0000-0000-4002-8000-'||lpad(line->>'n',12,'0'))::uuid,oid,g.id,v.id,(line->>'qty')::integer,(line->>'price')::integer,g.name,'home-insights-ip-'||(line->>'ip')
   from public.goods g join public.goods_variants v on v.good_id=g.id and v.is_default where g.id='home-insights-good';
 end loop;
 if (select created_at from public.orders where id=oid) is distinct from p_created then raise exception 'order created_at was not kept';end if;
end $$;

-- 주문: 상태 일곱 가지와 기간 경계. 매출에 드는 상태는 paid·confirmed·shipping·delivered·done.
--   상품 줄 번호(= id 순서)는 일부러 IP 이름 순서와 어긋나게 준다 — 매출이 같은 IP의 순서가 "가장 작은 상품 줄 id"로 정해지는지 본다.
select pg_temp.add_order(1,'paid',pg_temp.window_start(1),'[{"n":30,"ip":"a","qty":2,"price":1000},{"n":31,"ip":"b","qty":1,"price":500},{"n":32,"ip":"a","qty":1,"price":300}]');
select pg_temp.add_order(2,'confirmed',pg_temp.window_start(1)-interval '1 microsecond','[{"n":21,"ip":"a","qty":1,"price":1000},{"n":22,"ip":"c","qty":3,"price":700}]');
select pg_temp.add_order(3,'shipping',pg_temp.window_start(7),'[{"n":10,"ip":"d","qty":1,"price":2100}]');
select pg_temp.add_order(4,'delivered',pg_temp.window_start(7)-interval '1 microsecond','[{"n":40,"ip":"e","qty":1,"price":300}]');
select pg_temp.add_order(5,'done',pg_temp.window_start(30),'[{"n":50,"ip":"f","qty":1,"price":200}]');
select pg_temp.add_order(6,'done',pg_temp.window_start(30)-interval '1 microsecond','[{"n":51,"ip":"f","qty":1,"price":99999}]');
select pg_temp.add_order(7,'pending',pg_temp.window_start(1)+interval '1 minute','[{"n":60,"ip":"a","qty":1,"price":50000}]');
select pg_temp.add_order(8,'canceled',pg_temp.window_start(1)+interval '2 minutes','[{"n":61,"ip":"b","qty":1,"price":60000}]');
-- ips에 없는 IP(g)와, 오늘 기간에서 매출이 같은 두 IP(e 150·g 150: g의 상품 줄 id가 더 작다).
select pg_temp.add_order(9,'paid',pg_temp.window_start(1)+interval '3 minutes','[{"n":5,"ip":"g","qty":1,"price":150},{"n":70,"ip":"e","qty":1,"price":150}]');
-- 미래 시각 주문(끝을 닫지 않으므로 이번 기간에 든다).
select pg_temp.add_order(10,'paid',now()+interval '2 hours','[{"n":80,"ip":"b","qty":1,"price":40}]');
-- 7일 기간에서 c(2,100)와 d(2,100)가 같다 — d의 상품 줄(10)이 c의 상품 줄(22)보다 작아 d가 먼저다.

-- 결제: 금액을 2의 거듭제곱으로 줘서 어느 한 건이 잘못 들거나 빠지면 합계가 반드시 달라진다.
create function pg_temp.add_payment(n integer,p_purpose public.payment_purpose,p_status public.payment_status,p_created timestamptz) returns void language sql as $$
 insert into public.payments(user_id,purpose,ref_id,provider,amount,status,idempotency_key,created_at)
  values('a11d0000-0000-4000-8000-000000000006',p_purpose,null,'toss',1::bigint << n,p_status,'home-insights-payment-'||n,p_created);
$$;
select pg_temp.add_payment(0,'order','paid',pg_temp.window_start(1));
select pg_temp.add_payment(1,'ticket','paid',pg_temp.window_start(1)-interval '1 microsecond');
select pg_temp.add_payment(2,'order','paid',pg_temp.previous_start(1));
select pg_temp.add_payment(3,'order','paid',pg_temp.previous_start(1)-interval '1 microsecond');
select pg_temp.add_payment(4,'ticket','paid',pg_temp.window_start(7));
select pg_temp.add_payment(5,'order','paid',pg_temp.window_start(7)-interval '1 microsecond');
select pg_temp.add_payment(6,'order','paid',pg_temp.previous_start(7));
select pg_temp.add_payment(7,'ticket','paid',pg_temp.previous_start(7)-interval '1 microsecond');
select pg_temp.add_payment(8,'order','paid',pg_temp.window_start(30));
select pg_temp.add_payment(9,'ticket','paid',pg_temp.window_start(30)-interval '1 microsecond');
select pg_temp.add_payment(10,'order','paid',pg_temp.previous_start(30));
select pg_temp.add_payment(11,'order','paid',pg_temp.previous_start(30)-interval '1 microsecond');
-- 미래 시각(이번 기간 합계에는 들고, 그날이 표시 날짜에 없으면 일별 칸에는 들지 않는다).
select pg_temp.add_payment(12,'order','paid',now()+interval '26 hours');
-- 같은 KST 날의 상품·티켓, KST 자정 바로 앞뒤(서로 다른 날).
select pg_temp.add_payment(13,'ticket','paid',pg_temp.window_start(1)-interval '3 days'+interval '12 hours');
select pg_temp.add_payment(14,'order','paid',pg_temp.window_start(1)-interval '3 days'+interval '13 hours');
select pg_temp.add_payment(15,'order','paid',pg_temp.window_start(1)-interval '2 days'-interval '1 microsecond');
select pg_temp.add_payment(16,'order','paid',pg_temp.window_start(1)-interval '2 days');
-- 집계에서 빠져야 하는 것: 다른 용도(충전·쿠지), 결제완료가 아닌 상태.
select pg_temp.add_payment(17,'wallet','paid',pg_temp.window_start(1)+interval '1 second');
select pg_temp.add_payment(18,'prize_sale','paid',pg_temp.window_start(1)+interval '1 second');
select pg_temp.add_payment(19,'order','pending',pg_temp.window_start(1)+interval '1 second');
select pg_temp.add_payment(20,'order','refunded',pg_temp.window_start(1)+interval '1 second');
select pg_temp.add_payment(21,'order','canceled',pg_temp.window_start(1)+interval '1 second');
select pg_temp.add_payment(22,'ticket','failed',pg_temp.window_start(1)+interval '1 second');
select 1/case when (select count(*) from public.payments where idempotency_key like 'home-insights-payment-%'
  and created_at in (pg_temp.window_start(1),pg_temp.previous_start(30)))=2 then 1 else 0 end as assert_payment_created_at_kept;

-- 옮기기 전 구현을 SQL로 다시 적은 것. 앱이 하던 대로 줄을 읽어 더한다:
--   payment_summaries(status paid, purpose order·ticket, created_at >= 직전 창 시작)을 읽어 창 시작 이상이면 이번, 아니면 직전으로 더하고,
--   이번 기간 결제는 KST 날짜 칸(지금부터 거슬러 일수만큼)에 상품·티켓으로 나눠 담는다(칸이 없는 날짜는 버린다).
--   주문 상태 일곱 가지를 하나씩 센다. 상품 줄은 매출 상태·창 시작 이후 주문의 것을 id 순으로 읽어 IP별로 모으고,
--   매출 내림차순(같으면 먼저 만난 IP)으로 다섯 개를 고른 뒤 ips에서 이름을 붙인다(없으면 id).
create function pg_temp.legacy_insights(p_days integer) returns jsonb language sql stable as $$
 with bounds as (select pg_temp.window_start(p_days) as window_start, pg_temp.previous_start(p_days) as previous_start),
 day_keys as (select to_char((now() - i * interval '24 hours') at time zone 'Asia/Seoul','YYYY-MM-DD') as day_key, i
  from generate_series(p_days - 1, 0, -1) i),
 payment_rows as (select p.purpose,p.amount,p.created_at,p.created_at >= b.window_start as in_current
  from public.payment_summaries p, bounds b
  where p.status='paid' and p.purpose in ('order','ticket') and p.created_at >= b.previous_start),
 item_rows as (select i.id,i.qty,i.unit_price,i.good_ip_id_snapshot,o.id as order_id
  from public.order_items i join public.orders o on o.id=i.order_id, bounds b
  where o.status in ('paid','confirmed','shipping','delivered','done') and o.created_at >= b.window_start),
 by_ip as (select good_ip_id_snapshot as ip_id,sum(qty*unit_price)::bigint as revenue,count(distinct order_id)::bigint as order_count,
   (array_agg(id order by id))[1] as first_seen
  from item_rows group by good_ip_id_snapshot),
 ranked as (select * from by_ip order by revenue desc, first_seen limit 5)
 select jsonb_build_object(
  'revenue',jsonb_build_object(
   'current',(select coalesce(sum(amount),0) from payment_rows where in_current),
   'previous',(select coalesce(sum(amount),0) from payment_rows where not in_current)),
  'paymentCount',jsonb_build_object(
   'current',(select count(*) from payment_rows where in_current),
   'previous',(select count(*) from payment_rows where not in_current)),
  'daily',(select jsonb_agg(jsonb_build_object('date',k.day_key,
    'goods',(select coalesce(sum(amount),0) from payment_rows r where r.in_current and r.purpose<>'ticket'
      and to_char(r.created_at at time zone 'Asia/Seoul','YYYY-MM-DD')=k.day_key),
    'tickets',(select coalesce(sum(amount),0) from payment_rows r where r.in_current and r.purpose='ticket'
      and to_char(r.created_at at time zone 'Asia/Seoul','YYYY-MM-DD')=k.day_key)) order by k.i desc) from day_keys k),
  'pipeline',(select jsonb_agg(jsonb_build_object('status',s.status,'count',(select count(*) from public.orders o where o.status::text=s.status)) order by s.ordinal)
   from unnest(array['pending','paid','confirmed','shipping','delivered','done','canceled']) with ordinality s(status,ordinal)),
  'topIps',coalesce((select jsonb_agg(jsonb_build_object('ipId',r.ip_id,'title',coalesce((select ip.title from public.ips ip where ip.id=r.ip_id),r.ip_id),
    'revenue',r.revenue,'orderCount',r.order_count) order by r.revenue desc,r.first_seen) from ranked r),'[]'::jsonb));
$$;

-- 새 함수의 결과를 앱이 하는 대로 같은 모양으로 옮긴 것: 결제가 없는 날은 0으로 채우고, 표시 날짜에 없는 날은 버리고, 상태는 정해진 순서로 편다.
create function pg_temp.current_insights(p_days integer) returns jsonb language sql stable as $$
 with source as (select public.admin_home_insights(pg_temp.previous_start(p_days),pg_temp.window_start(p_days)) as doc),
 day_keys as (select to_char((now() - i * interval '24 hours') at time zone 'Asia/Seoul','YYYY-MM-DD') as day_key, i
  from generate_series(p_days - 1, 0, -1) i)
 select jsonb_build_object(
  'revenue',jsonb_build_object('current',doc#>'{payments,current,amount}','previous',doc#>'{payments,previous,amount}'),
  'paymentCount',jsonb_build_object('current',doc#>'{payments,current,count}','previous',doc#>'{payments,previous,count}'),
  'daily',(select jsonb_agg(jsonb_build_object('date',k.day_key,
    'goods',coalesce((select d->'goods' from jsonb_array_elements(doc->'daily') d where d->>'date'=k.day_key),'0'::jsonb),
    'tickets',coalesce((select d->'tickets' from jsonb_array_elements(doc->'daily') d where d->>'date'=k.day_key),'0'::jsonb)) order by k.i desc) from day_keys k),
  'pipeline',(select jsonb_agg(jsonb_build_object('status',s.status,'count',doc->'pipeline'->s.status) order by s.ordinal)
   from unnest(array['pending','paid','confirmed','shipping','delivered','done','canceled']) with ordinality s(status,ordinal)),
  'topIps',doc->'topIps')
 from source;
$$;

-- 2. 권한. 주매니저만 통과한다. 부매니저(홈 요약 없음)·인플루언서 매니저(sales.read·stats.read는 있지만 platform.manage·sales.manage 없음)·
--    운영자가 아닌 회원·로그인하지 않은 호출은 모두 거절한다.
select set_config('request.jwt.claim.sub','',true),set_config('request.jwt.claims','',true);
select pg_temp.expect_error($$select public.admin_home_insights(pg_temp.previous_start(30),pg_temp.window_start(30))$$,'operator_capability_required');
select pg_temp.as_actor(2);
select pg_temp.expect_error($$select public.admin_home_insights(pg_temp.previous_start(30),pg_temp.window_start(30))$$,'operator_capability_required');
select pg_temp.as_actor(3);
select pg_temp.expect_error($$select public.admin_home_insights(pg_temp.previous_start(30),pg_temp.window_start(30))$$,'operator_capability_required');
select pg_temp.as_actor(4);
select pg_temp.expect_error($$select public.admin_home_insights(pg_temp.previous_start(30),pg_temp.window_start(30))$$,'operator_capability_required');
select pg_temp.as_actor(1);
-- 기간 검사: 빈 값, 뒤집힌 기간, 366일을 넘는 기간, 2년보다 오래된 시작.
select pg_temp.expect_error($$select public.admin_home_insights(null,now())$$,'invalid_home_insights_window');
select pg_temp.expect_error($$select public.admin_home_insights(now(),null)$$,'invalid_home_insights_window');
select pg_temp.expect_error($$select public.admin_home_insights(now(),now())$$,'invalid_home_insights_window');
select pg_temp.expect_error($$select public.admin_home_insights(now()-interval '367 days',now())$$,'invalid_home_insights_window');
select pg_temp.expect_error($$select public.admin_home_insights(now()-interval '733 days',now()-interval '700 days')$$,'invalid_home_insights_window');

-- 3. 같은 숫자. 기간 1·7·30일에서 옛 방식과 새 함수가 한 글자도 다르지 않아야 한다.
do $$
declare days integer; legacy jsonb; current jsonb;
begin
 foreach days in array array[1,7,30] loop
  legacy := pg_temp.legacy_insights(days);
  current := pg_temp.current_insights(days);
  if legacy is distinct from current then
   raise exception E'home insights differ for % day(s)\nlegacy:  %\ncurrent: %', days, legacy, current;
  end if;
 end loop;
end $$;

-- 준비물이 실제로 경계를 가르고 있는지 값으로 못 박는다(둘이 똑같이 틀리는 경우를 막는다). 다른 시험이 남긴 주문·결제가 없는 DB 기준이다.
do $$
declare one jsonb := pg_temp.current_insights(1); seven jsonb := pg_temp.current_insights(7); thirty jsonb := pg_temp.current_insights(30);
 others boolean := exists(select 1 from public.payments where idempotency_key not like 'home-insights-payment-%')
  or exists(select 1 from public.orders where id::text not like 'a11d0000-0000-4001-8000-%');
begin
 if others then raise notice 'other orders or payments exist: skipping exact-value assertions'; return; end if;
 -- 1일: 이번 = 2^0(창 시작) + 2^12(미래), 직전 = 2^1 + 2^2. 2^3(직전 창 시작 1마이크로초 전)은 빠진다.
 if one->'revenue' <> jsonb_build_object('current',1+4096,'previous',2+4) or one->'paymentCount' <> '{"current":2,"previous":2}'::jsonb then
  raise exception 'unexpected 1-day payments: %', one; end if;
 -- 7일: 이번 = 2^0·1·2·3·4·12·13·14·15·16, 직전 = 2^5·2^6. 2^7은 빠진다.
 if seven->'revenue' <> jsonb_build_object('current',1+2+4+8+16+4096+8192+16384+32768+65536,'previous',32+64) then
  raise exception 'unexpected 7-day payments: %', seven; end if;
 -- 30일: 이번에 2^8이 더 들고, 직전 = 2^9·2^10. 2^11은 빠진다. 용도·상태가 다른 2^17~2^22는 어디에도 없다.
 if thirty->'revenue' <> jsonb_build_object('current',1+2+4+8+16+32+64+128+256+4096+8192+16384+32768+65536,'previous',512+1024)
  or thirty->'paymentCount' <> '{"current":14,"previous":2}'::jsonb then
  raise exception 'unexpected 30-day payments: %', thirty; end if;
 -- 일별: 오늘 칸은 2^0(상품)뿐이고, 미래 결제(2^12)는 표시 날짜에 없어 어느 칸에도 없다. 3일 전 칸은 티켓 2^13 + 상품 2^14 + 2^15(자정 1마이크로초 전).
 -- 2일 전 칸은 자정 정각의 2^16과 그날 마지막 1마이크로초의 2^3, 어제 칸은 상품 2^2(자정 정각)·티켓 2^1(마지막 1마이크로초), 첫 칸은 창 시작의 티켓 2^4.
 if seven->'daily'->6 <> jsonb_build_object('date',to_char(now() at time zone 'Asia/Seoul','YYYY-MM-DD'),'goods',1,'tickets',0)
  or seven->'daily'->3->'goods' <> to_jsonb(16384+32768) or seven->'daily'->3->'tickets' <> to_jsonb(8192)
  or seven->'daily'->4->'goods' <> to_jsonb(65536+8) or seven->'daily'->4->'tickets' <> to_jsonb(0)
  or seven->'daily'->5->'goods' <> to_jsonb(4) or seven->'daily'->5->'tickets' <> to_jsonb(2)
  or seven->'daily'->0->'goods' <> to_jsonb(0) or seven->'daily'->0->'tickets' <> to_jsonb(16)
  or jsonb_array_length(seven->'daily') <> 7 or jsonb_array_length(thirty->'daily') <> 30 then
  raise exception 'unexpected daily buckets: %', seven->'daily'; end if;
 -- 판매 단계: paid 3(1·9·10), confirmed 1, shipping 1, delivered 1, done 2, pending 1, canceled 1.
 if thirty->'pipeline' <> '[{"count":1,"status":"pending"},{"count":3,"status":"paid"},{"count":1,"status":"confirmed"},{"count":1,"status":"shipping"},{"count":1,"status":"delivered"},{"count":2,"status":"done"},{"count":1,"status":"canceled"}]'::jsonb then
  raise exception 'unexpected pipeline: %', thirty->'pipeline'; end if;
 -- IP별 판매(1일): a 2,300(주문 1건 — 한 주문의 두 줄), b 540(주문 2건), g 150·e 150(같은 매출 — g의 줄이 먼저라 g가 앞, g는 이름이 없어 id).
 if one->'topIps' <> jsonb_build_array(
   jsonb_build_object('ipId','home-insights-ip-a','title','TEST 홈 집계 IP A','revenue',2300,'orderCount',1),
   jsonb_build_object('ipId','home-insights-ip-b','title','TEST 홈 집계 IP B','revenue',540,'orderCount',2),
   jsonb_build_object('ipId','home-insights-ip-g','title','home-insights-ip-g','revenue',150,'orderCount',1),
   jsonb_build_object('ipId','home-insights-ip-e','title','TEST 홈 집계 IP E','revenue',150,'orderCount',1)) then
  raise exception 'unexpected 1-day top ips: %', one->'topIps'; end if;
 -- IP별 판매(7일): a 3,300, d 2,100·c 2,100(d의 줄이 먼저), b 540, 그리고 g(150) — e(150)는 여섯 번째라 잘린다. 취소·결제대기 주문의 5만·6만 원은 없다.
 if (select jsonb_agg(ip->>'ipId') from jsonb_array_elements(seven->'topIps') ip)
   <> '["home-insights-ip-a","home-insights-ip-d","home-insights-ip-c","home-insights-ip-b","home-insights-ip-g"]'::jsonb
  or seven->'topIps'->0->'revenue' <> to_jsonb(3300) or seven->'topIps'->0->'orderCount' <> to_jsonb(2) then
  raise exception 'unexpected 7-day top ips: %', seven->'topIps'; end if;
 -- IP별 판매(30일): 창 시작 1마이크로초 전 주문(f 99,999)은 들지 않는다.
 if exists(select 1 from jsonb_array_elements(thirty->'topIps') ip where (ip->>'revenue')::bigint > 3300) then
  raise exception 'unexpected 30-day top ips: %', thirty->'topIps'; end if;
end $$;

-- 4. 옛 방식이 열람 정책을 지나 읽던 줄 = 표 전체(홈 운영자 기준). 로그인 사용자 롤로 바꿔 세어 본다.
do $$
declare visible_payments bigint; visible_orders bigint; visible_items bigint;
begin
 set local role authenticated;
 select count(*) into visible_payments from public.payment_summaries;
 select count(*) into visible_orders from public.orders;
 select count(*) into visible_items from public.order_items;
 reset role;
 if visible_payments <> (select count(*) from public.payments) or visible_orders <> (select count(*) from public.orders)
  or visible_items <> (select count(*) from public.order_items) or visible_orders < 10 then
  raise exception 'home operator does not see every row: payments %, orders %, items %', visible_payments, visible_orders, visible_items;
 end if;
end $$;

-- 5. 집계만 돌려준다: 최상위 키 넷, IP 줄의 키 넷. 주문·결제·회원의 낱건이나 연락처 키가 없다.
select 1/case when (select array_agg(k order by k) from jsonb_object_keys(doc) k)=array['daily','payments','pipeline','topIps']
 and (select bool_and((select array_agg(k order by k) from jsonb_object_keys(ip) k)=array['ipId','orderCount','revenue','title']) from jsonb_array_elements(doc->'topIps') ip)
 and (select bool_and((select array_agg(k order by k) from jsonb_object_keys(d) k)=array['date','goods','tickets']) from jsonb_array_elements(doc->'daily') d)
 and doc::text !~* '(email|phone|nickname|recipient|address|user_id|a11d0000)'
 then 1 else 0 end as assert_aggregates_only
from (select public.admin_home_insights(pg_temp.previous_start(30),pg_temp.window_start(30)) as doc) result;

rollback;
