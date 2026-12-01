#!/usr/bin/env bash
set -euo pipefail
# 주문 생성 잠금 순서(migration 20261201200000_order_creation_lock_order).
#
# 결제하지 않은 주문이 있는 고객의 재주문은 이전 주문을 닫으며 상품 행을 잠근 뒤 주문 번호를 채번했고,
# 새 주문은 주문 번호를 채번한 뒤 상품 행을 잠갔다. 순서가 반대라 둘이 겹치면 교착했다(T9-F01·T3-F03).
# 이 스모크는 그 겹침을 잠금 대기로 정확히 만들어 다음을 고정한다.
#   1) 재주문과 새 주문이 겹쳐도 deadlock detected 없이 둘 다 끝난다.
#   2) 주문 생성은 '이번 주문 상품 + 이전 미결제 주문 상품'을 id 순으로 한 번에 잠근다
#      (앞 id 상품을 기다리는 동안 뒤 id 상품을 쥐지 않는다).
#   3) 상품 행을 기다리는 동안 주문 번호 채번 행을 쥐지 않는다(다른 상품 주문이 그대로 흐른다).
#   4) 이전 미결제 주문에만 있는 상품을 다른 세션이 쥐고 있어도 재주문은 실패(PT409 goods_group_retry)하지 않고 기다린다.
#   5) 바로구매·장바구니 선택 주문·장바구니 전체 주문·코어(place_order) 모두 같은 순서다.
# 선택한 로컬 시험 컨테이너를 복제한 일회용 DB에서만 돈다. postgres DB는 바꾸지 않는다.
test_container="${SUPABASE_DB_CONTAINER:?Select a CI or disposable local test container}"
test_scope="${ORDER_LOCK_ORDER_TEST_SCOPE:?Set ci or isolated-local}"
case "$test_scope" in ci|isolated-local) ;; *) echo 'Unsupported test scope' >&2; exit 1;; esac
case "$test_container" in supabase_db_*) ;; *) echo 'Expected an explicitly selected local Supabase DB container' >&2; exit 1;; esac
test_database="icons_order_lock_order_$(date +%s)_$$"
test_prefix="order-lock-order-$$"
test_dir="$(mktemp -d)"
test_script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
test_created=false

psql_db() { docker exec -i "$test_container" psql -X -U postgres -d "$test_database" -v ON_ERROR_STOP=1 "$@"; }

cleanup() {
  local result=$?
  set +e
  if "$test_created"; then
    docker exec -i "$test_container" psql -X -U postgres -d postgres -qAt \
      -c "select pg_terminate_backend(pid) from pg_stat_activity where application_name like '${test_prefix}-%' and pid <> pg_backend_pid()" >/dev/null 2>&1
    wait 2>/dev/null
    if ! docker exec "$test_container" dropdb -U postgres --force "$test_database"; then
      echo "Failed to clean disposable database: $test_database" >&2
      result=1
    fi
  fi
  rm -rf "$test_dir"
  exit "$result"
}
trap cleanup EXIT

docker exec "$test_container" pg_dump -U postgres -d postgres -Fc > "$test_dir/base.dump"
docker exec -i "$test_container" pg_restore -l < "$test_dir/base.dump" > "$test_dir/restore.list"
# pg_cron은 설정된 postgres DB에만 설치된다. 이 시험은 RPC를 직접 부르므로 매분 작업은 복제본에 들이지 않는다.
python3 - "$test_dir/restore.list" <<'PY'
from pathlib import Path
import sys
path = Path(sys.argv[1])
path.write_text('\n'.join(line for line in path.read_text().splitlines() if not any(word in line.split() for word in ('cron', 'pg_cron'))) + '\n')
PY
docker exec "$test_container" createdb -U postgres "$test_database"
test_created=true
docker cp "$test_dir/restore.list" "$test_container:/tmp/$test_database.list" >/dev/null
docker exec -i "$test_container" pg_restore -U supabase_admin -d "$test_database" --exit-on-error -L "/tmp/$test_database.list" < "$test_dir/base.dump"
docker exec "$test_container" rm "/tmp/$test_database.list"

user_reorder='10c00000-0000-4000-8000-000000000001'
user_new='10c00000-0000-4000-8000-000000000002'
user_snapshot='10c00000-0000-4000-8000-000000000003'
user_core='10c00000-0000-4000-8000-000000000004'
user_old_only='10c00000-0000-4000-8000-000000000006'
# 확인용 회원은 C만 주문한다(시험이 쥐는 A를 건드리지 않는다). 그래서 확인 주문이 서면 채번 줄 때문이다.
user_probe='10c00000-0000-4000-8000-000000000005'
good_a='lock-order-a'
good_b='lock-order-b'
good_c='lock-order-c'
address='{"recipientName":"TEST 수취인","phone":"01000000000","postalCode":"12345","address1":"TEST 합성 주소"}'

# ── 합성 세계: 회원 6명, 공개 상품 3개(id 순 a < b < c, 재고 50) ──────────────────────────────
{ cat "$test_script_dir/helpers/goods_kc_fixture.sql"; cat <<SQL; } | psql_db -q >/dev/null
insert into auth.users(id,aud,role,email,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
select id::uuid,'authenticated','authenticated','lock-order-'||right(id,1)||'@example.test',now(),'{}','{}',now(),now()
from unnest(array['${user_reorder}','${user_new}','${user_snapshot}','${user_core}','${user_probe}','${user_old_only}']) as id;
update public.profiles set email='lock-order-'||right(id::text,1)||'@example.test',nickname='lock_order_'||right(id::text,1),
  birth_date='2000-01-01',consents='{"terms":true,"privacy":true}',onboarded_at=now()
where id in ('${user_reorder}','${user_new}','${user_snapshot}','${user_core}','${user_probe}','${user_old_only}');
insert into public.verticals(key,label,color) values('lock-order','잠금 순서','#000000');
insert into public.ips(id,title,vertical_key,published_at) values('lock-order','TEST 잠금 순서','lock-order',now());
insert into public.goods(id,ip_id,name,price,stock,stock_qty,published_at) values
  ('${good_a}','lock-order','TEST 잠금 순서 A',10000,'ok',50,null),
  ('${good_b}','lock-order','TEST 잠금 순서 B',11000,'ok',50,null),
  ('${good_c}','lock-order','TEST 잠금 순서 C',12000,'ok',50,null);
-- KC 합성 검토자도 레거시 fixture 없이 운영자 멤버십으로 검토한다(helpers/goods_kc_fixture.sql의 같은 식별자).
insert into auth.users(id,aud,role,email,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
select ('47c47700'||left(md5(id),24))::uuid,'authenticated','authenticated','kc-synthetic-'||md5(id)||'@example.test',now(),'{"testFixture":"goods-kc"}','{}',now(),now()
from public.goods where ip_id='lock-order';
update public.profiles set role='staff' where id in (select ('47c47700'||left(md5(id),24))::uuid from public.goods where ip_id='lock-order');
insert into private.operator_memberships(profile_id,manager_role)
select ('47c47700'||left(md5(id),24))::uuid,'primary' from public.goods where ip_id='lock-order';
select pg_temp.publish_goods_kc_fixture(id) from public.goods where ip_id='lock-order' order by id;
SQL

variant_of() { psql_db -qAt -c "select id from public.goods_variants where good_id='$1' and is_default"; }
variant_a="$(variant_of "$good_a")"; variant_b="$(variant_of "$good_b")"; variant_c="$(variant_of "$good_c")"

# 바로구매 한 건(카드). 주문서 초안을 만들고 그 초안으로 주문한다.
direct_order_sql() { # $1 회원, $2 상품, $3 옵션
  cat <<SQL
select public.place_direct_order('$1',
  public.service_create_checkout_direct_draft('$1','$2','[{"good_id":"$2","variant_id":"$3","qty":1}]'::jsonb),
  '${address}'::jsonb, extensions.gen_random_uuid(), 'card', 0, null);
SQL
}

# 세션을 배경으로 띄운다. 호출한 셸의 자식이어야 wait로 결과를 받으므로 파이프 뒤에 두지 않는다(SQL은 here-doc·here-string으로 준다).
start_session() { # $1 app 이름, $2 로그 파일, stdin = SQL
  { printf "set application_name='%s';\nset statement_timeout='30s';\n" "$1"; cat; } | psql_db -q >"$2" 2>&1 &
}

wait_for_wait() { # $1 app, $2 기대 wait_event_type, $3 pid, $4 로그
  local observed=""
  for _ in $(seq 1 400); do
    observed="$(psql_db -qAt -c "select coalesce(wait_event_type,'') from pg_stat_activity where application_name='$1'")"
    if [[ "$observed" == "$2" ]]; then return 0; fi
    if ! kill -0 "$3" 2>/dev/null; then echo "$1 ended before waiting on $2" >&2; cat "$4" >&2; return 1; fi
    sleep 0.025
  done
  cat "$4" >&2
  echo "$1: expected wait ${2}, got ${observed}" >&2
  return 1
}

release_holder() { # $1 app, $2 pid
  psql_db -qAt -c "select pg_terminate_backend(pid) from pg_stat_activity where application_name='$1'" >/dev/null
  wait "$2" 2>/dev/null || true
}

expect_session_ok() { # $1 이름, $2 pid, $3 로그
  if ! wait "$2"; then echo "$1 failed" >&2; cat "$3" >&2; return 1; fi
  if grep -q 'deadlock detected' "$3"; then echo "$1 hit a deadlock" >&2; cat "$3" >&2; return 1; fi
}

# 상품 행을 기다리는 주문이 다른 상품 행·주문 번호 채번 행을 쥐고 있지 않은지 본다.
expect_goods_free() { # $1 상품
  if ! psql_db -q -c "begin; set local lock_timeout='2s'; select 1 from public.goods where id='$1' for update nowait; rollback;" >/dev/null 2>"$test_dir/probe.log"; then
    echo "goods row $1 is held while the order still waits for an earlier goods row" >&2; cat "$test_dir/probe.log" >&2; return 1
  fi
}
expect_numbering_free() { # $1 설명 — 다른 회원의 다른 상품 주문이 끝까지 가야 한다
  if ! { printf "set statement_timeout='5s';\n"; direct_order_sql "$user_probe" "$good_c" "$variant_c"; } | psql_db -q >/dev/null 2>"$test_dir/probe.log"; then
    echo "order numbering is held while $1 waits for a goods row" >&2; cat "$test_dir/probe.log" >&2; return 1
  fi
}

hold_goods() { # $1 app, $2 상품
  start_session "$1" "$test_dir/$1.log" <<SQL
begin;
select 1 from public.goods where id='$2' for update;
select pg_sleep(60);
SQL
  holder_pid=$!
  wait_for_wait "$1" Timeout "$holder_pid" "$test_dir/$1.log"
}

# ── 1. 재주문 ↔ 새 주문: 교착 없이 둘 다 끝난다 ────────────────────────────────────────────
# 회원 1이 B를 주문하고 결제하지 않는다.
direct_order_sql "$user_reorder" "$good_b" "$variant_b" | psql_db -q >/dev/null
# 새 주문(회원 2)을 주문 번호 채번 직후에 세운다: 코어가 채번 뒤에 잡는 회원 2의 장바구니 잠금을 시험이 쥔다.
cart_holder="${test_prefix}-cart-holder"
start_session "$cart_holder" "$test_dir/cart-holder.log" <<SQL
begin;
select pg_advisory_xact_lock(hashtextextended('cart:${user_new}',0));
select pg_sleep(60);
SQL
cart_holder_pid=$!
wait_for_wait "$cart_holder" Timeout "$cart_holder_pid" "$test_dir/cart-holder.log"
new_app="${test_prefix}-new"; reorder_app="${test_prefix}-reorder"
start_session "$new_app" "$test_dir/new.log" <<<"$(direct_order_sql "$user_new" "$good_b" "$variant_b")"
new_pid=$!
wait_for_wait "$new_app" Lock "$new_pid" "$test_dir/new.log"
# 회원 1이 같은 상품을 다시 주문한다(이전 미결제 주문을 닫고 새 주문을 만든다).
start_session "$reorder_app" "$test_dir/reorder.log" <<<"$(direct_order_sql "$user_reorder" "$good_b" "$variant_b")"
reorder_pid=$!
wait_for_wait "$reorder_app" Lock "$reorder_pid" "$test_dir/reorder.log"
release_holder "$cart_holder" "$cart_holder_pid"
expect_session_ok 'new order' "$new_pid" "$test_dir/new.log"
expect_session_ok 'reorder' "$reorder_pid" "$test_dir/reorder.log"
psql_db -q <<SQL >/dev/null
select 1/case when
  (select count(*)=1 from public.orders where user_id='${user_reorder}' and status='canceled')
  and (select count(*)=1 from public.orders where user_id='${user_reorder}' and status='pending')
  and (select count(*)=1 from public.orders where user_id='${user_new}' and status='pending')
  and (select stock_qty=48 from public.goods where id='${good_b}')
 then 1 else 0 end as assert_reorder_and_new_order_both_placed;
SQL
echo 'PASS 1 reorder and new order overlap: no deadlock, both placed'

# ── 2. 바로구매 재주문: 상품을 id 순으로 한 번에 잠그고, 기다리는 동안 채번 행을 쥐지 않는다 ───────
# 회원 1은 B 미결제 주문이 있다. 이번엔 A를 주문한다 → 잠글 상품은 A(새 주문)·B(닫을 주문)다.
goods_holder="${test_prefix}-goods-holder"
hold_goods "$goods_holder" "$good_a"
direct_app="${test_prefix}-direct"
start_session "$direct_app" "$test_dir/direct.log" <<<"$(direct_order_sql "$user_reorder" "$good_a" "$variant_a")"
direct_pid=$!
wait_for_wait "$direct_app" Lock "$direct_pid" "$test_dir/direct.log"
expect_goods_free "$good_b"
expect_numbering_free 'the direct reorder'
release_holder "$goods_holder" "$holder_pid"
expect_session_ok 'direct reorder' "$direct_pid" "$test_dir/direct.log"
echo 'PASS 2 direct reorder: goods locked in id order before order numbering'

# ── 3. 이전 미결제 주문에만 있는 상품을 다른 세션이 쥐고 있어도 재주문은 기다린다 ─────────────────────
# 회원 6이 B를 주문하고 결제하지 않은 뒤 A를 주문한다 → 잠글 상품은 A(새 주문)·B(닫을 주문)다. 다른 세션이 B를 쥔다.
# 전에는 이전 주문을 닫는 재고 복원이 B를 NOWAIT로 잡으려다 PT409 goods_group_retry로 바로 실패했다.
direct_order_sql "$user_old_only" "$good_b" "$variant_b" | psql_db -q >/dev/null
hold_goods "$goods_holder" "$good_b"
old_only_app="${test_prefix}-old-only"
start_session "$old_only_app" "$test_dir/old-only.log" <<<"$(direct_order_sql "$user_old_only" "$good_a" "$variant_a")"
old_only_pid=$!
wait_for_wait "$old_only_app" Lock "$old_only_pid" "$test_dir/old-only.log"
expect_numbering_free 'the reorder that waits for its unpaid order goods'
release_holder "$goods_holder" "$holder_pid"
expect_session_ok 'reorder with a held unpaid-order good' "$old_only_pid" "$test_dir/old-only.log"
if grep -q 'goods_group_retry' "$test_dir/old-only.log"; then echo 'reorder was rejected instead of waiting' >&2; cat "$test_dir/old-only.log" >&2; exit 1; fi
psql_db -q <<SQL >/dev/null
select 1/case when
  (select count(*)=1 from public.orders where user_id='${user_old_only}' and status='canceled')
  and (select count(*)=1 from public.orders o join public.order_items i on i.order_id=o.id
        where o.user_id='${user_old_only}' and o.status='pending' and i.good_id='${good_a}')
 then 1 else 0 end as assert_reorder_waited_then_closed_unpaid_order;
SQL
echo 'PASS 3 reorder waits for a good held only by its unpaid order (no PT409)'

# ── 4. 장바구니 선택 주문: 같은 순서 ───────────────────────────────────────────────────────
# 회원 2는 B 미결제 주문이 있다. 장바구니의 A·C를 골라 주문한다 → 잠글 상품은 A·B·C다.
psql_db -q <<SQL >/dev/null
insert into public.cart_items(user_id,good_id,variant_id,qty) values
  ('${user_new}','${good_a}','${variant_a}',1),('${user_new}','${good_c}','${variant_c}',1);
SQL
selection_draft="$(psql_db -qAt <<SQL
select public.service_create_checkout_selection_draft('${user_new}',
  (select jsonb_agg(jsonb_build_object('good_id',good_id,'variant_id',variant_id,'qty',qty,'input_revision',input_revision,'input_values',input_values)
     order by good_id,variant_id,input_key) from public.cart_items where user_id='${user_new}'));
SQL
)"
hold_goods "$goods_holder" "$good_a"
selection_app="${test_prefix}-selection"
start_session "$selection_app" "$test_dir/selection.log" <<SQL
select public.place_order_with_cart_selection('${user_new}','${selection_draft}','${address}'::jsonb,extensions.gen_random_uuid(),'card',0,null);
SQL
selection_pid=$!
wait_for_wait "$selection_app" Lock "$selection_pid" "$test_dir/selection.log"
expect_goods_free "$good_b"
expect_goods_free "$good_c"
expect_numbering_free 'the cart selection order'
release_holder "$goods_holder" "$holder_pid"
expect_session_ok 'cart selection order' "$selection_pid" "$test_dir/selection.log"
echo 'PASS 4 cart selection order: goods locked in id order before order numbering'

# ── 5. 장바구니 전체 주문(스냅샷): 같은 순서 ─────────────────────────────────────────────────
# 회원 3이 C를 주문하고 결제하지 않은 뒤, 장바구니 A·B 전체를 주문한다 → 잠글 상품은 A·B·C다.
direct_order_sql "$user_snapshot" "$good_c" "$variant_c" | psql_db -q >/dev/null
psql_db -q <<SQL >/dev/null
insert into public.cart_items(user_id,good_id,variant_id,qty) values
  ('${user_snapshot}','${good_a}','${variant_a}',1),('${user_snapshot}','${good_b}','${variant_b}',1);
SQL
hold_goods "$goods_holder" "$good_a"
snapshot_app="${test_prefix}-snapshot"
start_session "$snapshot_app" "$test_dir/snapshot.log" <<SQL
select public.place_order_with_cart_snapshot('${user_snapshot}','${address}'::jsonb,extensions.gen_random_uuid(),'card',0,null,
  (select jsonb_agg(jsonb_build_object('good_id',good_id,'variant_id',variant_id,'qty',qty,'input_revision',input_revision,'input_values',input_values))
     from public.cart_items where user_id='${user_snapshot}'));
SQL
snapshot_pid=$!
wait_for_wait "$snapshot_app" Lock "$snapshot_pid" "$test_dir/snapshot.log"
expect_goods_free "$good_b"
expect_goods_free "$good_c"
expect_numbering_free 'the cart snapshot order'
release_holder "$goods_holder" "$holder_pid"
expect_session_ok 'cart snapshot order' "$snapshot_pid" "$test_dir/snapshot.log"
echo 'PASS 5 cart snapshot order: goods locked in id order before order numbering'

# ── 6. 코어(place_order): 이전 주문을 닫지 않는 경로도 상품을 먼저 잠근다 ─────────────────────────
psql_db -q <<SQL >/dev/null
insert into public.cart_items(user_id,good_id,variant_id,qty) values('${user_core}','${good_a}','${variant_a}',1);
SQL
hold_goods "$goods_holder" "$good_a"
core_app="${test_prefix}-core"
start_session "$core_app" "$test_dir/core.log" <<SQL
select public.place_order('${user_core}','${address}'::jsonb,extensions.gen_random_uuid(),'card');
SQL
core_pid=$!
wait_for_wait "$core_app" Lock "$core_pid" "$test_dir/core.log"
expect_numbering_free 'the core order'
release_holder "$goods_holder" "$holder_pid"
expect_session_ok 'core order' "$core_pid" "$test_dir/core.log"
echo 'PASS 6 core place_order: goods locked before order numbering'

# ── 7. 정의 계약: 주문을 만드는 함수 일곱 개 모두 상품 잠금이 '이전 주문 닫기·주문 INSERT'보다 앞이다 ───
# 거래형 주문서·선물·정기배송 코어는 실행 스위치가 꺼져 있어 동작 대신 정의 위치로 고정한다.
psql_db -q <<'SQL' >/dev/null
do $$
declare problem text;
begin
  select string_agg(checked.signature, ', ' order by checked.signature) into problem
  from (values
    ('public.place_direct_order(uuid,uuid,jsonb,uuid,public.order_payment_method,bigint,uuid)', 'private.lock_order_creation_goods(', 'private.supersede_unpaid_checkout_orders('),
    ('public.place_order_with_cart_selection(uuid,uuid,jsonb,uuid,public.order_payment_method,bigint,uuid)', 'private.lock_order_creation_goods(', 'private.supersede_unpaid_cart_orders('),
    ('public.place_order_with_cart_snapshot(uuid,jsonb,uuid,public.order_payment_method,bigint,uuid,jsonb)', 'private.lock_order_creation_goods(', 'private.supersede_unpaid_cart_orders('),
    ('public.place_cart_goods_transaction(uuid,jsonb,jsonb,uuid,uuid,public.order_payment_method)', 'private.lock_order_creation_goods(', 'private.supersede_unpaid_cart_orders('),
    ('public.place_direct_goods_transaction(uuid,uuid,jsonb,uuid,uuid,public.order_payment_method)', 'private.lock_order_creation_goods(', 'private.supersede_unpaid_checkout_orders('),
    ('private.place_order_before_shipments(jsonb,uuid,public.order_payment_method)', 'order by good.id for update of good;', 'insert into public.orders ('),
    ('private.place_goods_transaction(uuid,jsonb,jsonb,jsonb,uuid,uuid,public.order_payment_method)', 'order by g.id for update;', 'insert into public.orders(')
  ) as checked(signature, lock_text, later_text)
  join pg_proc p on p.oid = checked.signature::regprocedure
  where position(checked.lock_text in p.prosrc) = 0
     or position(checked.later_text in p.prosrc) = 0
     or position(checked.lock_text in p.prosrc) > position(checked.later_text in p.prosrc);
  if problem is not null then
    raise exception 'order creation locks goods after closing unpaid orders or numbering: %', problem;
  end if;
end $$;
SQL
echo 'PASS 7 every order-creating function locks goods before closing unpaid orders and numbering'

# ── 8. 재고 대조: 재고 + 살아 있는 주문 수량 = 처음 재고 ────────────────────────────────────────
psql_db -q <<SQL >/dev/null
select 1/case when not exists (
  select 1 from public.goods g
  where g.ip_id='lock-order'
    and g.stock_qty + coalesce((select sum(i.qty) from public.order_items i join public.orders o on o.id=i.order_id
      where i.good_id=g.id and o.status<>'canceled'),0) <> 50
 ) and not exists (
  select 1 from private.cart_order_holds h join public.orders o on o.id=h.order_id
  where o.user_id::text like '10c00000-%' and ((h.state='awaiting_payment') <> (o.status='pending'))
 ) then 1 else 0 end as assert_stock_and_holds_consistent;
SQL
echo 'PASS 8 stock and unpaid-order holds stay consistent'
