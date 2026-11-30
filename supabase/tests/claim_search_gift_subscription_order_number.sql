\set ON_ERROR_STOP on
-- 읽기 조회 세 곳의 계약(PR #760 후속): 요청번호 정확 검색 / 선물 내역·정기구매 회차의 주문번호.
-- 합성 자료만 쓰고 끝에서 rollback한다. 결제사 호출·파일 쓰기 없음. 모두 읽기 전용 함수라 돈·재고·상태는 바뀌지 않는다.
begin;
create function pg_temp.on_id(kind text,n integer) returns uuid language sql immutable as $$
 select md5('claim-search-gift-subscription-order-number:'||kind||':'||n)::uuid;
$$;
create function pg_temp.on_assert(ok boolean,label text) returns integer language plpgsql as $$begin
 if ok is distinct from true then raise exception 'Order number reads: %',label;end if;return 1;
end $$;
create function pg_temp.on_error(statement text,expected text) returns integer language plpgsql as $$begin
 begin execute statement;exception when others then
  if sqlstate=expected or sqlerrm=expected then return 1;end if;raise;
 end;raise exception 'Order number reads expected rejection: %',expected;
end $$;
create function pg_temp.on_sorted(ids uuid[]) returns uuid[] language sql immutable as $$
 select coalesce(array_agg(x order by x),'{}'::uuid[]) from unnest(ids) x;
$$;
-- 요청 목록이 돌려주는 요청 id(모든 유형·단계, 최대 100건)와 단계별 건수. 둘 다 같은 검색 조건 함수를 지난다.
create function pg_temp.on_claim_ids(p_query text,p_field text default 'all') returns uuid[] language sql as $$
 select coalesce(array_agg(id order by id),'{}'::uuid[]) from public.admin_search_order_claims_console(p_query=>p_query,p_field=>p_field,p_limit=>100);
$$;
create function pg_temp.on_claim_counts(p_query text,p_field text default 'all') returns jsonb language sql as $$
 select jsonb_object_agg(stage,total) from public.admin_order_claim_stage_counts_console(p_query=>p_query,p_field=>p_field);
$$;
create function pg_temp.on_count_total(counts jsonb) returns bigint language sql immutable as $$
 select coalesce(sum(value::bigint),0) from jsonb_each_text(counts);
$$;
create temp table on_values(key text primary key,value jsonb);
grant all on on_values to authenticated,service_role;

-- 운영자 1(관리자 + 대표 매니저: 요청 조회 sales.manage, 선물·정기구매 조회 sales.read), 구매자 2·3, 운영 권한이 없는 고객 4.
insert into auth.users(id,aud,role,email,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
select pg_temp.on_id('actor',n),'authenticated','authenticated','order-number-reads-'||n||'@example.test',clock_timestamp(),'{}','{}' from generate_series(1,4)n;
update public.profiles set role=case when id=pg_temp.on_id('actor',1) then 'admin'::public.user_role else 'user'::public.user_role end,
 nickname='ORDERNO 구매자 '||right(id::text,4),birth_date='1990-01-01',onboarded_at=clock_timestamp(),consents='{"terms":true,"privacy":true}'
 where id in(select pg_temp.on_id('actor',n) from generate_series(1,4)n);
insert into private.operator_memberships(profile_id,manager_role) values(pg_temp.on_id('actor',1),'primary');
update private.operator_access_state set configured=true where id;

-- 주문 4건: 1(요청 1 + 선물), 2(요청 2), 3(요청 3, 구매자 3), 4(정기구매 2회차).
insert into public.orders(id,user_id,status,total,address,delivered_at,payment_method)
select pg_temp.on_id('order',n),pg_temp.on_id('actor',case when n=3 then 3 else 2 end),'delivered'::public.order_status,1000,
 jsonb_build_object('recipientName','ORDERNO 수령인'),clock_timestamp(),'card' from generate_series(1,4)n;
-- 같은 순간에 만든 주문은 주문번호 앞 12자리(날짜·시각)가 같다. 그 12자리를 1번 요청의 요청번호로 삼는다. 그러면 숫자만 찾는 검색은 세 요청을 모두 찾고
-- (1번은 요청번호가 같아서, 2·3번은 주문번호에 그 숫자가 들어 있어서) 'C'를 붙인 검색은 1번 하나만 찾아야 한다 — 요청번호 검색이 주문번호로 번지던 바로 그 모양이다.
insert into on_values select 'reference1',to_jsonb(substr(order_number,1,12)::bigint) from public.orders where id=pg_temp.on_id('order',2);
insert into public.order_cancellation_requests(id,reference,order_id,requested_by,reason,reason_type,claim_type,stage,requested_at)
select pg_temp.on_id('claim',1),(select (value#>>'{}')::bigint from on_values where key='reference1'),pg_temp.on_id('order',1),pg_temp.on_id('actor',2),
 '요청번호 검색 합성 요청','change_of_mind','return','requested',clock_timestamp();
-- 2·3번 요청의 요청번호는 평소처럼 번호표(identity)가 매긴다.
insert into public.order_cancellation_requests(id,order_id,requested_by,reason,reason_type,claim_type,stage,requested_at)
select pg_temp.on_id('claim',n),pg_temp.on_id('order',n),pg_temp.on_id('actor',case when n=3 then 3 else 2 end),
 '요청번호 검색 합성 요청','change_of_mind','return','requested',clock_timestamp() from generate_series(2,3)n;
insert into on_values select 'reference2',to_jsonb(reference) from public.order_cancellation_requests where id=pg_temp.on_id('claim',2);
-- 구매자 3의 닉네임에 1번 요청의 요청번호 글자를 넣는다: 구매자 검색은 그대로 이 글자를 찾고, 요청번호 검색은 여기로 번지지 않는다.
update public.profiles set nickname='ORDERNO c'||(select value#>>'{}' from on_values where key='reference1')||' 구매자' where id=pg_temp.on_id('actor',3);
insert into on_values select 'order1Number',to_jsonb(order_number) from public.orders where id=pg_temp.on_id('order',1);
insert into on_values select 'order4Number',to_jsonb(order_number) from public.orders where id=pg_temp.on_id('order',4);

-- 선물 2건: 1(주문 생성 — 주문 1에 연결), 2(수락 대기 — 주문 없음).
insert into private.gift_intents(id,sender_id,recipient_id,state,message,sender_label,recipient_label,expires_at,accepted_at,closed_at,order_id,ordered_source_revision,created_at)
values(pg_temp.on_id('gift',1),pg_temp.on_id('actor',2),pg_temp.on_id('actor',3),'ordered','ORDERNO-PRIVATE-MESSAGE','ORDERNO-GIFT 보낸 사람','ORDERNO-GIFT 받는 사람',
  clock_timestamp()+interval '1 day',clock_timestamp()-interval '1 hour',null,pg_temp.on_id('order',1),'TEST-order-number-binding',clock_timestamp()-interval '2 hours'),
 (pg_temp.on_id('gift',2),pg_temp.on_id('actor',2),null,'awaiting_acceptance','ORDERNO-PRIVATE-MESSAGE','ORDERNO-GIFT 보낸 사람',null,
  clock_timestamp()+interval '1 day',null,null,null,null,clock_timestamp()-interval '3 hours');

-- 정기구매 1건(구매자 2의 주문 4가 2회차, 1회차는 주문 없이 건너뜀).
insert into private.goods_subscription_plans(id,owner_id,creation_operation_id,creation_request_hash,state,first_cycle_id,last_cycle_number,next_slot,draft_expires_at)
values(pg_temp.on_id('plan',1),pg_temp.on_id('actor',2),pg_temp.on_id('operation',1),repeat('a',64),'active',pg_temp.on_id('cycle',1),2,2,clock_timestamp()+interval '1 day');
insert into private.goods_subscription_terms(id,plan_id,owner_id,selection,address,address_revision,schedule,delivery_choices,renewal_terms,renewal_terms_hash,policy_terms_version,first_display,renewal_display)
values(pg_temp.on_id('terms',1),pg_temp.on_id('plan',1),pg_temp.on_id('actor',2),'[{"goodId":"order-number-reads-good","variantId":"00000000-0000-4000-8000-000000000001","qty":1,"inputRevision":0,"inputValues":{}}]',
 '{}',pg_temp.on_id('address',1),'{"unit":"month","interval":1,"anchorDate":"2026-10-14","time":"09:00","monthEnd":false}','{}','{}',repeat('b',64),'goods-subscription-v1',
 '{"totals":{"onlineTotal":1000,"collectShippingTotal":0}}','{"totals":{"onlineTotal":1000,"collectShippingTotal":0}}');
update private.goods_subscription_plans set current_terms_id=pg_temp.on_id('terms',1) where id=pg_temp.on_id('plan',1);
insert into private.goods_subscription_cycles(id,plan_id,owner_id,cycle_number,schedule_slot,terms_id,scheduled_at,state,order_id,settled_at)
values(pg_temp.on_id('cycle',1),pg_temp.on_id('plan',1),pg_temp.on_id('actor',2),1,0,pg_temp.on_id('terms',1),clock_timestamp()-interval '40 days','skipped',null,null),
 (pg_temp.on_id('cycle',2),pg_temp.on_id('plan',1),pg_temp.on_id('actor',2),2,1,pg_temp.on_id('terms',1),clock_timestamp()-interval '10 days','approved',pg_temp.on_id('order',4),clock_timestamp()-interval '10 days');

-- 세 함수는 앱 롤이 직접 부르지 못한다(PUBLIC 포함). 부르는 운영자·고객 함수가 postgres 권한으로 읽는다.
do $$declare signature regprocedure;role_name text;begin
 foreach signature in array array['private.admin_sales_claim_matches(public.order_cancellation_requests,text,date,date,text,text,text)'::regprocedure,
  'private.gift_console_row(uuid)'::regprocedure,'private.subscription_cycle_page(uuid,integer,integer)'::regprocedure] loop
  if exists(select 1 from pg_proc p cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a where p.oid=signature and a.grantee=0) then
   raise exception 'Order number reads: PUBLIC privilege on %',signature;end if;
  foreach role_name in array array['anon','authenticated','service_role'] loop
   perform pg_temp.on_assert(not has_function_privilege(role_name,signature,'execute'),'private reader sealed: '||signature||' '||role_name);
  end loop;
 end loop;
end $$;

-- 선물·정기구매: 줄에 주문번호가 실린다(주문이 없으면 키는 있고 값만 null). 키는 있던 것에 orderNumber 하나만 늘었다.
select pg_temp.on_assert(private.gift_console_row(pg_temp.on_id('gift',1))->'orderNumber'=(select value from on_values where key='order1Number')
 and private.gift_console_row(pg_temp.on_id('gift',1))->>'orderId'=pg_temp.on_id('order',1)::text,'ordered gift row carries the linked order number') as gift_row_order_number;
select pg_temp.on_assert(private.gift_console_row(pg_temp.on_id('gift',2)) ? 'orderNumber' and private.gift_console_row(pg_temp.on_id('gift',2))->'orderNumber'='null'::jsonb
 and private.gift_console_row(pg_temp.on_id('gift',2))->'orderId'='null'::jsonb,'gift without an order keeps the key with null') as gift_row_without_order;
select pg_temp.on_assert(private.gift_console_row(pg_temp.on_id('gift',1))-array['id','state','senderName','recipientName','goodsLabel','quantity','createdAt','expiresAt','acceptedAt','orderId','orderNumber']='{}'::jsonb,
 'gift row has only the documented keys') as gift_row_keys;
select pg_temp.on_assert(private.subscription_cycle_page(pg_temp.on_id('plan',1),null,50)#>>'{rows,0,orderNumber}'=(select value#>>'{}' from on_values where key='order4Number')
 and private.subscription_cycle_page(pg_temp.on_id('plan',1),null,50)#>>'{rows,0,orderId}'=pg_temp.on_id('order',4)::text
 and private.subscription_cycle_page(pg_temp.on_id('plan',1),null,50)#>>'{rows,0,number}'='2','cycle 2 row carries its order number') as cycle_row_order_number;
select pg_temp.on_assert((private.subscription_cycle_page(pg_temp.on_id('plan',1),null,50)#>'{rows,1}') ? 'orderNumber'
 and private.subscription_cycle_page(pg_temp.on_id('plan',1),null,50)#>'{rows,1,orderNumber}'='null'::jsonb
 and private.subscription_cycle_page(pg_temp.on_id('plan',1),null,50)#>'{rows,1,orderStatus}'='null'::jsonb,'cycle without an order keeps the key with null') as cycle_row_without_order;
select pg_temp.on_assert(not exists(select 1 from jsonb_array_elements(private.subscription_cycle_page(pg_temp.on_id('plan',1),null,50)->'rows') r
 where r-array['id','number','state','scheduledAt','orderId','orderNumber','orderStatus','amount','settledAt','reason']<>'{}'::jsonb)
 and private.subscription_cycle_page(pg_temp.on_id('plan',1),null,50)-array['rows','total','hasMore','nextBeforeNumber']='{}'::jsonb,'cycle page keeps its other keys') as cycle_page_keys;

set local role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.on_id('actor',1)::text,true);
select set_config('request.jwt.claim.role','authenticated',true);

-- 요청번호 검색.
do $$declare ref1 bigint:=(select (value#>>'{}')::bigint from on_values where key='reference1');
 ref2 bigint:=(select (value#>>'{}')::bigint from on_values where key='reference2');
 k1 uuid:=pg_temp.on_id('claim',1);k2 uuid:=pg_temp.on_id('claim',2);k3 uuid:=pg_temp.on_id('claim',3);begin
 -- 화면에 보이는 요청번호는 그 요청 하나만 찾는다. 주문번호·구매자 글에 같은 숫자가 있어도 번지지 않는다(1번 요청의 번호가 2·3번 주문번호에도 들어 있다).
 perform pg_temp.on_assert(pg_temp.on_claim_ids('C'||ref1)=array[k1],'C + request number finds only that request');
 perform pg_temp.on_assert(pg_temp.on_claim_ids('c'||ref1)=array[k1] and pg_temp.on_claim_ids('C000'||ref1)=array[k1] and pg_temp.on_claim_ids('c0'||ref1)=array[k1],
  'lowercase c and leading zeros are accepted');
 perform pg_temp.on_assert(pg_temp.on_claim_ids('C'||ref1,'order')=array[k1],'order field also reads the request number exactly');
 -- 화면이 만드는 표시 형식(C + 5자리 0 채움)도 그대로 그 요청 하나다.
 perform pg_temp.on_assert(pg_temp.on_claim_ids('C'||lpad(ref2::text,5,'0'))=array[k2] and pg_temp.on_claim_ids('C'||ref2)=array[k2],'displayed C00021-style number finds that request');
 -- 같은 검색 조건은 단계별 건수에도 그대로 쓰인다.
 perform pg_temp.on_assert(pg_temp.on_claim_counts('C'||ref1)->>'requested'='1' and pg_temp.on_count_total(pg_temp.on_claim_counts('C'||ref1))=1,'stage counts share the exact request number match');
 perform pg_temp.on_assert(pg_temp.on_count_total(pg_temp.on_claim_counts('C'||lpad(ref2::text,5,'0')))=1,'stage counts for a displayed number');
 -- 없는 요청번호는 0건이고, 18자리까지가 요청번호다. 더 긴 숫자도 오류 없이 예전 검색으로 간다.
 perform pg_temp.on_assert(pg_temp.on_claim_ids('C'||repeat('9',18))='{}'::uuid[] and pg_temp.on_count_total(pg_temp.on_claim_counts('C'||repeat('9',18)))=0,'unknown request number finds nothing');
 perform pg_temp.on_assert(pg_temp.on_claim_ids('C'||repeat('9',19))='{}'::uuid[] and pg_temp.on_claim_ids('C'||repeat('9',40))='{}'::uuid[],'longer digit strings never overflow the number');

 -- 숫자만 온 검색어는 지금처럼 주문 내부 번호·주문번호·요청번호에서 부분 일치로 찾는다(옛 앱이 보내던 값).
 perform pg_temp.on_assert(pg_temp.on_claim_ids(ref1::text)=pg_temp.on_sorted(array[k1,k2,k3]),'digits only still contains-matches order numbers and request numbers');
 perform pg_temp.on_assert(pg_temp.on_claim_ids(ref1::text,'order')=pg_temp.on_sorted(array[k1,k2,k3]),'digits only on the order field is unchanged');
 perform pg_temp.on_assert((pg_temp.on_claim_counts(ref1::text)->>'requested')::bigint>=3,'digits only counts are unchanged');
 -- 다른 글도 그대로다: 구매자·수령인 글(전체), 요청번호 글자가 닉네임에 든 구매자(구매자 항목), C로 시작하지만 번호가 아닌 글.
 perform pg_temp.on_assert(pg_temp.on_claim_ids('ORDERNO')=pg_temp.on_sorted(array[k1,k2,k3]),'plain text search is unchanged');
 perform pg_temp.on_assert(pg_temp.on_claim_ids('C'||ref1,'buyer')=array[k3],'buyer field keeps the contains match for C-shaped text');
 perform pg_temp.on_assert(pg_temp.on_claim_ids('C'||ref1,'all')=array[k1],'all field reads C-shaped text as the request number only, not the buyer');
 perform pg_temp.on_assert(pg_temp.on_claim_ids('C'||ref1,'recipient')='{}'::uuid[] and pg_temp.on_claim_ids('C'||ref1,'email')='{}'::uuid[]
  and pg_temp.on_claim_ids('C'||ref1,'item')='{}'::uuid[] and pg_temp.on_claim_ids('C'||ref1,'product')='{}'::uuid[],'other fields do not read the request number');
 perform pg_temp.on_assert(pg_temp.on_claim_ids('CXYZ')='{}'::uuid[] and pg_temp.on_claim_ids('C'||ref1||'x')='{}'::uuid[],'C followed by non-digits is plain text');
 -- 검색어 길이·항목 검사는 그대로 앞에서 막는다.
 perform pg_temp.on_error('select * from public.admin_search_order_claims_console(p_query=>''C''||repeat(''1'',101))','claim search query too long');
 perform pg_temp.on_error('select * from public.admin_order_claim_stage_counts_console(p_query=>''C''||repeat(''1'',101))','invalid_claim_search');
 perform pg_temp.on_error('select * from public.admin_search_order_claims_console(p_query=>''C1'',p_field=>''unknown'')','invalid_claim_search');
end $$;

-- 선물 내역: 목록과 엑셀 준비 모두 같은 줄을 싣는다.
do $$declare listed jsonb;exported jsonb;n1 jsonb:=(select value from on_values where key='order1Number');begin
 listed:=public.admin_list_gifts(pg_temp.on_id('actor',1),null,'ORDERNO-GIFT',1,50);
 perform pg_temp.on_assert(listed->>'total'='2' and jsonb_array_length(listed->'rows')=2,'gift list finds both gifts');
 perform pg_temp.on_assert((select r->'orderNumber' from jsonb_array_elements(listed->'rows') r where r->>'id'=pg_temp.on_id('gift',1)::text)=n1
  and (select r->'orderNumber' from jsonb_array_elements(listed->'rows') r where r->>'id'=pg_temp.on_id('gift',2)::text)='null'::jsonb,'gift list carries the order number only for the ordered gift');
 perform pg_temp.on_assert(not exists(select 1 from jsonb_array_elements(listed->'rows') r
  where r-array['id','state','senderName','recipientName','goodsLabel','quantity','createdAt','expiresAt','acceptedAt','orderId','orderNumber']<>'{}'::jsonb)
  and listed::text!~'(ORDERNO-PRIVATE|message|senderId|recipientId)','gift list adds one key and still hides private fields');
 exported:=public.admin_prepare_gift_export(pg_temp.on_id('actor',1),null,'ORDERNO-GIFT');
 perform pg_temp.on_assert(exported->>'total'='2' and exported->'rows'=listed->'rows','gift export rows equal the listed rows including the order number');
end $$;

-- 정기구매 회차: 운영자 상세와 고객 회차 목록이 같은 줄을 쓴다(고객 파서는 아는 키만 읽는다).
do $$declare detail jsonb;order4 jsonb:=(select value from on_values where key='order4Number');begin
 detail:=public.admin_get_goods_subscription(pg_temp.on_id('actor',1),pg_temp.on_id('plan',1));
 perform pg_temp.on_assert(detail#>'{cycles,rows,0,orderNumber}'=order4 and detail#>'{cycles,rows,1,orderNumber}'='null'::jsonb
  and detail#>>'{cycles,total}'='2','operator subscription detail carries cycle order numbers');
 insert into on_values values('operatorCycles',detail->'cycles');
end $$;
select set_config('request.jwt.claim.sub',pg_temp.on_id('actor',2)::text,true);
do $$declare mine jsonb;order4 jsonb:=(select value from on_values where key='order4Number');begin
 mine:=public.get_my_goods_subscription_cycles(pg_temp.on_id('actor',2),pg_temp.on_id('plan',1));
 perform pg_temp.on_assert(mine#>'{rows,0,orderNumber}'=order4 and mine#>'{rows,0,amount}'='1000'::jsonb and mine#>>'{rows,0,orderStatus}'='delivered'
  and mine#>>'{rows,1,number}'='1' and mine#>'{rows,1,orderNumber}'='null'::jsonb,'customer cycle list carries the owner''s own order number');
 perform pg_temp.on_assert(mine=(select value from on_values where key='operatorCycles'),'operator detail and customer list read the same cycle rows');
end $$;

-- 권한 없는 고객은 요청·선물·정기구매 조회를 열지 못한다(번호가 더 새지 않는다).
select set_config('request.jwt.claim.sub',pg_temp.on_id('actor',4)::text,true);
select pg_temp.on_error('select * from public.admin_search_order_claims_console(p_query=>''C1'')','operator_capability_required') as claim_search_denied;
select pg_temp.on_error('select * from public.admin_order_claim_stage_counts_console(p_query=>''C1'')','operator_capability_required') as claim_counts_denied;
select pg_temp.on_error(format('select public.admin_list_gifts(%L)',pg_temp.on_id('actor',4)),'42501') as gift_list_denied;
select pg_temp.on_error(format('select public.admin_get_goods_subscription(%L,%L)',pg_temp.on_id('actor',4),pg_temp.on_id('plan',1)),'42501') as subscription_detail_denied;
select pg_temp.on_error(format('select public.get_my_goods_subscription_cycles(%L,%L)',pg_temp.on_id('actor',4),pg_temp.on_id('plan',1)),'42501') as other_customer_cycles_denied;
reset role;
rollback;
