-- 주문·상품주문·배송건 번호의 '그날 일련번호'를 시퀀스로 뽑는다(2026-12-02, 판매 시작 대비).
--
-- 이전: (KST 날짜, 종류)별 한 줄(private.commerce_number_counters)을 주문 트랜잭션 안에서 +1 했다. 그 줄을 커밋까지 쥐고
--   있어서 서로 다른 상품의 주문도 주문 INSERT부터 커밋까지 모두 한 줄로 섰다(20261201200000 주석의 '남는 한계').
-- 이후: 종류(1 주문·2 상품주문·3 배송건) × 날짜의 10일 주기 자리(0~9)마다 시퀀스 하나(모두 30개)와
--   날짜·종류별 기준값(private.commerce_number_day_bases)을 둔다. 일련번호 = nextval(그 날짜 자리의 시퀀스) - 그날 기준값.
--   · nextval은 트랜잭션이 끝날 때까지 아무것도 잡지 않으므로 번호 때문에 줄이 서지 않는다. 같은 상품끼리의 줄(상품 행 잠금 —
--     초과 판매를 막는 장치)은 그대로다.
--   · 기준값은 그 날짜를 처음 쓸 때 한 번만 정한다(그날 첫 번호의 트랜잭션이 커밋할 때까지 같은 날짜의 첫 번호들만 기다린다 —
--     종전 카운터가 모든 번호에서 하던 대기를 하루 한 번으로 줄인 것). 기준값 = 그 순간의 시퀀스 값 - 종전 카운터에 남은 그날 값.
--     그래서 이 migration 전에 카운터로 이미 나간 번호(오늘·지난 날짜) 뒤를 이어 받고, 겹치지 않는다.
--   · 시퀀스는 되돌리지 않는다(자정 초기화 경쟁이 없다). 같은 자리를 쓰는 날짜는 10일 떨어져 있어 동시에 쓰이는 일이 거의 없고,
--     쓰이더라도(10일 지난 주문에 배송건 추가 등) 서로 다른 시퀀스 값이라 고유성은 그대로다 — 일련번호에 빈 번호가 생길 뿐이다.
--   · 실패하거나 되돌린 주문도 시퀀스 값을 쓰므로 그날 일련번호에 빈 번호가 생긴다(종전에는 되돌리면 번호도 되돌아갔다).
--     형식(16·20자리), 종류 자리, 무통장 입금코드(10일 주기 자리 + 일련번호 끝 5자리) 규칙과 그 고유성 보장은 그대로다.
--   · 하루 최대 건수(날짜·종류별 9,999,999)를 넘으면 종전처럼 잘린 번호를 만들지 않고 실패한다(같은 오류 이름).
--   · 종전 카운터 테이블은 지우지 않는다(이미 나간 번호의 기준값을 정할 때 읽는다). 새 번호는 카운터를 올리지 않고,
--     카운터에 새로 쓰는 것은 재시도 오류(40001)로 거절한다 — 이 migration이 커밋되는 순간 옛 본문으로 번호를 받던 주문이
--     카운터를 더 올려 새 번호와 겹치는 일을 막는다(그 주문은 실패하고, 앱의 주문 자동 재시도가 새 본문으로 다시 만든다).
--   · 되돌릴 때: 옛 본문으로 돌리기 전에 카운터를 날짜·종류별로 이미 나간 최대 일련번호까지 올리고 거절 트리거를 지운다
--     (docs/runbooks/order-reference-numbers.md).
begin;
set local lock_timeout = '5s';

-- 옛 본문이 카운터를 올리지 못하게 먼저 잠그고 거절 트리거를 단다. 이미 번호를 받은 옛 트랜잭션은 이 잠금이 기다려 주므로
-- 아래 기준값 계산에 그 번호가 들어간다.
lock table private.commerce_number_counters in exclusive mode;
create function private.reject_retired_commerce_number_counter()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  raise exception using errcode = '40001',
    message = 'commerce_number_counter_retired: daily serials now come from sequences (20261202100000); retry the transaction';
end $$;
revoke all on function private.reject_retired_commerce_number_counter() from public, anon, authenticated, service_role;
create trigger commerce_number_counters_retired
  before insert or update on private.commerce_number_counters
  for each row execute function private.reject_retired_commerce_number_counter();

create table private.commerce_number_day_bases (
  business_date date not null,
  kind smallint not null check (kind in (1,2,3)),
  base bigint not null,
  created_at timestamptz not null default clock_timestamp(),
  primary key (business_date, kind)
);
alter table private.commerce_number_day_bases enable row level security;
revoke all on private.commerce_number_day_bases from public, anon, authenticated, service_role;
comment on table private.commerce_number_day_bases is
  'Daily serial = nextval(private.commerce_number_seq_<kind>_<(date - 2000-01-01) mod 10>) - base. Base is fixed once per (KST date, kind) on first use: the sequence value at that moment minus the legacy counter value for that date.';

do $$
declare k integer; s integer; seq_name text;
begin
  for k in 1..3 loop
    for s in 0..9 loop
      seq_name := format('commerce_number_seq_%s_%s', k, s);
      execute format('create sequence private.%I as bigint minvalue 1 start with 1 no cycle', seq_name);
      execute format('revoke all on sequence private.%I from public, anon, authenticated, service_role', seq_name);
    end loop;
  end loop;
end $$;

-- 자리 시퀀스의 지금 값(아직 한 번도 안 뽑았으면 0).
create function private.commerce_number_seq_current(p_kind smallint, p_slot integer)
returns bigint language plpgsql security definer set search_path='' as $$
declare v bigint;
begin
  if p_kind is null or p_kind not in (1,2,3) or p_slot is null or p_slot not between 0 and 9 then
    raise invalid_parameter_value using message='invalid_commerce_number_input';
  end if;
  execute format('select case when is_called then last_value else last_value - 1 end from private.%I',
    format('commerce_number_seq_%s_%s', p_kind, p_slot)) into v;
  return v;
end $$;
revoke all on function private.commerce_number_seq_current(smallint, integer) from public, anon, authenticated, service_role;

-- p_from부터 10일(자리 0~9를 한 바퀴)의 기준값을 한 번에 정한다. 이미 정한 날짜는 그대로 둔다.
-- 기준값 = 지금 그 자리 시퀀스 값 - 종전 카운터에 남은 그날 값. 그 자리를 쓰던 날짜(10일 전)는 이미 지났으므로
-- 미리 정해 두어도 그날 첫 번호가 1부터 나간다(10일 지난 주문에 번호를 더 붙이면 그만큼 건너뛸 뿐이다).
-- 미리 정해 두면 그날 첫 번호의 대기(기준값 행을 처음 넣는 트랜잭션의 커밋 대기)가 10일에 한 번으로 준다.
create function private.prepare_commerce_number_days(p_from date, p_kind smallint)
returns void language plpgsql security definer set search_path='' as $$
begin
  if p_from is null or not isfinite(p_from) or p_from not between date '2000-01-01' and date '9999-12-31'
    or p_kind is null or p_kind not in (1,2,3) then
    raise invalid_parameter_value using message='invalid_commerce_number_input';
  end if;
  insert into private.commerce_number_day_bases(business_date, kind, base)
  select d.day, p_kind, private.commerce_number_seq_current(p_kind, (d.day - date '2000-01-01') % 10) - coalesce(c.last_value, 0)
    from (select (p_from + i) as day from generate_series(0, least(9, date '9999-12-31' - p_from)) i) d
    left join private.commerce_number_counters c on c.business_date = d.day and c.kind = p_kind
   order by d.day  -- 범위가 겹치는 두 준비가 같은 순서로 넣어 서로 기다리다 교착하지 않게
  on conflict (business_date, kind) do nothing;
end $$;
revoke all on function private.prepare_commerce_number_days(date, smallint) from public, anon, authenticated, service_role;

-- 일련번호 발급. 이름·인자·반환형·검증·오류 이름은 종전과 같다(호출하는 next_commerce_number·next_timed_order_number·
-- next_product_order_number와 트리거는 그대로 둔다).
create or replace function private.next_commerce_sequence(p_business_day date, p_kind smallint)
returns integer language plpgsql security definer set search_path='' as $$
declare
  v_seq regclass;
  v_base bigint;
  n bigint;
begin
  if p_business_day is null or not isfinite(p_business_day) or p_business_day not between date '2000-01-01' and date '9999-12-31'
    or p_kind is null or p_kind not in (1,2,3) then
    raise invalid_parameter_value using message='invalid_commerce_number_input';
  end if;
  v_seq := format('private.commerce_number_seq_%s_%s', p_kind, (p_business_day - date '2000-01-01') % 10)::regclass;

  select b.base into v_base from private.commerce_number_day_bases b
   where b.business_date = p_business_day and b.kind = p_kind;
  if not found then
    -- 그 날짜를 처음 쓴다(미리 정해 두지 않은 날짜). 그날부터 10일치를 정하고 그날 기준값을 읽는다.
    perform private.prepare_commerce_number_days(p_business_day, p_kind);
    select b.base into strict v_base from private.commerce_number_day_bases b
     where b.business_date = p_business_day and b.kind = p_kind;
  end if;

  n := nextval(v_seq) - v_base;
  if n < 1 or n > 9999999 then
    raise check_violation using message = 'commerce_number_counters_last_value_check: daily serial out of range (1..9999999)';
  end if;
  return n::integer;
end $$;
revoke all on function private.next_commerce_sequence(date, smallint) from public, anon, authenticated, service_role;

-- 오늘(KST)부터 10일치 기준값을 지금 정해 둔다. 오늘 이미 카운터로 나간 번호가 있으면 그 뒤를 잇는다
-- (카운터는 위에서 잠갔고 이제 더 오르지 않는다).
select private.prepare_commerce_number_days((now() at time zone 'Asia/Seoul')::date, k::smallint) from generate_series(1,3) k;

-- private 스키마만 바꾸므로 Data API 스키마를 다시 읽힐 필요가 없다(notify pgrst 없음).
commit;
