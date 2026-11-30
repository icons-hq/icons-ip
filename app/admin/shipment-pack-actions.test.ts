import { beforeEach, expect, it, vi } from 'vitest';
import { changeShipmentPackAction, readShipmentPacksAction } from './shipment-pack-actions';
const m=vi.hoisted(()=>({rpc:vi.fn(),auth:vi.fn(),revalidate:vi.fn()}));
vi.mock('@/lib/supabase/server',()=>({createClient:async()=>({rpc:m.rpc})}));
vi.mock('@/lib/admin/action-access.server',()=>({requireAdminActionAccess:m.auth}));
vi.mock('next/cache',()=>({revalidatePath:m.revalidate}));vi.mock('next/navigation',()=>({unstable_rethrow:vi.fn()}));
const id=(n:number)=>`ab160000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const identity={actorId:id(1),sessionId:id(2)},ids=[id(3),id(4)],version='a'.repeat(64),doc={version:'b'.repeat(64),canCreate:false,rows:[]};
const save=()=>changeShipmentPackAction(ids,'create',version,id(5),identity);
beforeEach(()=>{m.rpc.mockReset();m.auth.mockReset().mockResolvedValue({user:{id:id(1)}});m.revalidate.mockReset();});
it('reads current state after a frozen operation receipt',async()=>{
 m.rpc.mockResolvedValueOnce({data:{kind:'create',packId:id(5)}}).mockResolvedValueOnce({data:doc});expect(await save()).toEqual({document:doc});
 expect(m.rpc).toHaveBeenNthCalledWith(1,'admin_change_shipment_pack',expect.objectContaining({p_operation:id(5),p_version:version,p_ids:ids,p_session:id(2)}));
 expect(m.rpc).toHaveBeenNthCalledWith(2,'admin_get_shipment_packs_numbered',{p_ids:ids});
});
it('preserves an uncertain request if current readback fails',async()=>{
 m.rpc.mockResolvedValueOnce({data:{packId:id(5)}}).mockResolvedValueOnce({error:{code:'network'}});expect(await save()).toMatchObject({uncertain:true});expect(m.revalidate).not.toHaveBeenCalled();
});
it('treats a stale preview as a definite rejection',async()=>{
 m.rpc.mockResolvedValue({error:{code:'PT409',message:'shipment_pack_changed'}});expect(await save()).toMatchObject({uncertain:false});expect(m.rpc).toHaveBeenCalledTimes(1);
});
it('blocks another actor and duplicate selections before mutations',async()=>{
 m.auth.mockResolvedValue({user:{id:id(9)}});expect(await save()).toHaveProperty('error');expect(m.rpc).not.toHaveBeenCalled();
 expect(await changeShipmentPackAction([id(3),id(3)],'create',version,id(5),identity)).toHaveProperty('error');expect(m.rpc).not.toHaveBeenCalled();
});
/* 이유 칸을 없앴다(2026-11-27). DB에는 빈 글을 보내고, 묶든 풀든 같다. */
it('sends an empty reason to the database for both create and release',async()=>{
 m.rpc.mockResolvedValue({data:{packId:id(5)}}).mockResolvedValueOnce({data:{kind:'create',packId:id(5)}}).mockResolvedValueOnce({data:doc});
 expect(await save()).toEqual({document:doc});expect(m.rpc.mock.calls[0][1]).toMatchObject({p_reason:'',p_kind:'create'});
 m.rpc.mockReset().mockResolvedValueOnce({data:{kind:'release',packId:id(5)}}).mockResolvedValueOnce({data:doc});
 expect(await changeShipmentPackAction(ids,'release',version,id(6),identity)).toEqual({document:doc});expect(m.rpc.mock.calls[0][1]).toMatchObject({p_reason:'',p_kind:'release',p_operation:id(6)});
});
/* 이유를 끼워 보내던 옛 6인자 호출은 작업 번호 자리에 글이 들어가 앞에서 막힌다(DB를 부르지 않는다). */
it('rejects the old six-argument call and malformed kinds, versions and operation ids before the database',async()=>{
 const old=changeShipmentPackAction as unknown as (...args:unknown[])=>Promise<unknown>;
 expect(await old(ids,'create',version,'TEST verified recipients',id(5),identity)).toMatchObject({error:expect.any(String),uncertain:false});
 expect(await changeShipmentPackAction(ids,'merge',version,id(5),identity)).toHaveProperty('error');
 expect(await changeShipmentPackAction(ids,'create','short',id(5),identity)).toHaveProperty('error');
 expect(await changeShipmentPackAction(ids,'create',version,'',identity)).toHaveProperty('error');
 expect(m.rpc).not.toHaveBeenCalled();
});
it('tells the operator to pick the shipments again instead of asking for a reason',async()=>{
 const result=await changeShipmentPackAction([id(3),id(3)],'create',version,id(5),identity);
 expect(result).toMatchObject({error:'배송 건을 다시 골라주세요.',uncertain:false});expect(JSON.stringify(result)).not.toContain('이유');
});
it('rejects malformed current documents without rendering raw server data',async()=>{
 m.rpc.mockResolvedValue({data:{...doc,rows:[{buyerName:'unexpected'}]}});expect(await readShipmentPacksAction(ids,identity)).toHaveProperty('error');
});
