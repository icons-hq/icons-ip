-- 2026-12-02 사용자 결정 "계좌 파일만 유지"(운영 요청: 엑셀을 받을 때 비밀번호는 필요 없다):
-- 관리자 엑셀 가운데 계좌번호가 담기는 환불 송금 대기 목록만 파일 비밀번호(ECMA-376 Agile)를 건다.
-- 그 밖의 목록·거래확정·선물·정기구매·리뷰 파일은 비밀번호 없이 내려준다(앱 `adminListExportNeedsPassword`).
--
-- 발급 감사 함수들은 기록에 'encryption','ECMA-376-Agile'을 고정값으로 적는다. 그대로 두면 평문 파일을 암호화했다고 남긴다.
-- 서명은 그대로 두고 그 값만 바꾼다(다른 트랙이 같은 함수를 고칠 수 있어 원문 복사 대신 앵커 치환):
--   목록(service_record_encrypted_list_export): 환불 송금 대기만 'ECMA-376-Agile', 그 밖의 화면은 'none'.
--   거래확정·선물·정기구매·리뷰(v1·v2): 'none'.
-- 이 migration이 앱 배포보다 먼저 적용되는 몇 분 동안은 아직 암호화하던 파일이 'none'으로 적힐 수 있다(보호를 낮춰 적는 쪽).
-- 함수 이름의 encrypted는 서명·호출 호환을 위해 남긴다. 다시 비밀번호를 걸 때는 앱 기준과 이 값을 함께 바꾼다.
begin;

do $patch$
declare item record; definition text; anchor constant text:=$a$'encryption','ECMA-376-Agile'$a$;
begin
 for item in select * from (values
   ('public.service_record_encrypted_list_export(uuid,text,jsonb,integer,integer,text)',
    $r$'encryption',case when p_screen='refund-transfers' then 'ECMA-376-Agile' else 'none' end$r$),
   ('public.service_record_encrypted_settled_export(uuid,uuid,text)',$r$'encryption','none'$r$),
   ('public.service_record_gift_export(uuid,uuid,text,text)',$r$'encryption','none'$r$),
   ('public.service_record_goods_subscription_export(uuid,uuid,text,text)',$r$'encryption','none'$r$),
   ('public.service_record_review_export(uuid,uuid,jsonb,text,integer,timestamp with time zone,text)',$r$'encryption','none'$r$),
   ('public.service_record_review_export_v2(uuid,uuid,jsonb,text,integer,timestamp with time zone,text)',$r$'encryption','none'$r$)
 ) as target(signature,replacement) loop
  definition:=pg_get_functiondef(item.signature::regprocedure);
  if (length(definition)-length(replace(definition,anchor,'')))/length(anchor)<>1 then
   raise exception 'export_audit_encryption_anchor_changed: %',item.signature;
  end if;
  -- create or replace는 소유자와 실행 권한(service_role 전용)을 그대로 둔다.
  execute replace(definition,anchor,item.replacement);
 end loop;
end $patch$;

-- 본문을 바꾼 함수는 등록된 분류값 그대로 운영자 계약 지문을 다시 적는다.
do $register$
declare signature text; fn regprocedure; contract record; registered boolean;
begin
 foreach signature in array ARRAY[
  'public.service_record_encrypted_list_export(uuid,text,jsonb,integer,integer,text)',
  'public.service_record_encrypted_settled_export(uuid,uuid,text)',
  'public.service_record_gift_export(uuid,uuid,text,text)',
  'public.service_record_goods_subscription_export(uuid,uuid,text,text)',
  'public.service_record_review_export(uuid,uuid,jsonb,text,integer,timestamp with time zone,text)',
  'public.service_record_review_export_v2(uuid,uuid,jsonb,text,integer,timestamp with time zone,text)'] loop
  fn:=signature::regprocedure; registered:=false;
  select * into contract from private.operator_rpc_contracts r where to_regprocedure(r.signature)=fn;
  if found then
   perform private.register_operator_rpc_contract(fn,contract.capability,contract.guard_kind,contract.legacy_admin_only);
   registered:=true;
  end if;
  if exists(select 1 from private.operator_internal_contracts r where to_regprocedure(r.signature)=fn) then
   perform private.register_operator_internal_contract(fn);
   registered:=true;
  end if;
  if not registered then raise exception 'operational_rpc_contract_missing: %',signature; end if;
 end loop;
end $register$;

commit;
