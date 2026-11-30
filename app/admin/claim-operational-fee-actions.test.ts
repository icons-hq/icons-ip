const { legacyOperatorAccessFixture } = await vi.hoisted(() => import('@/lib/admin/access.test-fixtures'));
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { recordOrderClaimOperationalFeeAction } from './claim-actions';

const mocks = vi.hoisted(() => ({
  auth: { isConfigured: true, user: { id: 'staff' }, isStaff: true, operatorAccess: legacyOperatorAccessFixture(), role: 'staff' },
  rpc: vi.fn(), revalidatePath: vi.fn(),
}));
vi.mock('@/lib/auth/admin', () => ({ getCurrentAdminAuthState: vi.fn(async () => mocks.auth) }));
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn(async () => ({ rpc: mocks.rpc })) }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('next/navigation', () => ({ unstable_rethrow: vi.fn(), redirect: (path: string) => { throw new Error(`redirect:${path}`); } }));
vi.mock('@/lib/orders/cancellation-orchestrator.server', () => ({ reconcileOrderCancellation: vi.fn() }));
vi.mock('@/lib/payments/goods-manual-recovery.server', () => ({ recoverGoodsPaymentManually: vi.fn() }));
vi.mock('@/lib/admin/claims.server', () => ({ loadAdminClaimDetail: vi.fn() }));

function form(overrides: Record<string, string> = {}) {
  const data = new FormData();
  for (const [key, value] of Object.entries({
    claimId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', claimType: 'return',
    expectedUpdatedAt: '2026-09-10T00:00:00Z', feeKind: 'return_shipping', amount: '0',
    note: '무료 확인', evidence: '택배 회신', ...overrides,
  })) data.set(key, value);
  return data;
}

beforeEach(() => {
  mocks.auth.isStaff = true;
  mocks.rpc.mockReset().mockResolvedValue({ data: { amount: 0 }, error: null });
  mocks.revalidatePath.mockReset();
});

describe('운영 확인액 기록 액션', () => {
  it('RPC 연결 예외도 입력을 보존하고 안전한 재시도 오류를 반환한다', async () => {
    mocks.rpc.mockRejectedValue(new Error('private connection data'));
    const result = await recordOrderClaimOperationalFeeAction({}, form({ amount: '1200' }));
    expect(result.error).toBeTruthy();
    expect(result.values?.amount).toBe('1200');
    expect(JSON.stringify(result)).not.toContain('private connection data');
  });
  it('0원과 null 해제를 RPC에 그대로 전달한다', async () => {
    const saved = await recordOrderClaimOperationalFeeAction({}, form());
    expect(saved.message).toContain('기록했습니다');
    expect(mocks.rpc).toHaveBeenCalledWith('admin_record_order_claim_operational_fee', expect.objectContaining({ p_amount: 0 }));
    const cleared = await recordOrderClaimOperationalFeeAction({}, form({ amount: '', feeKind: '', note: '', evidence: '' }));
    expect(cleared.message).toContain('해제했습니다');
    expect(mocks.rpc).toHaveBeenLastCalledWith('admin_record_order_claim_operational_fee', expect.objectContaining({ p_amount: null, p_fee_kind: null }));
  });

  /* 비용 메모와 확인 근거는 선택이다. 금액과 비용 유형만 적어도 RPC를 부르고, 비운 글은 빈 글로 넘긴다(DB가 빈 글로 남긴다). */
  it('메모·근거 없이 금액과 비용 유형만으로 기록한다', async () => {
    const saved = await recordOrderClaimOperationalFeeAction({}, form({ amount: '3000', note: '', evidence: '  ' }));
    expect(saved.error).toBeUndefined();
    expect(saved.message).toBe('운영 확인액을 기록했습니다.');
    expect(mocks.rpc).toHaveBeenCalledWith('admin_record_order_claim_operational_fee', {
      p_claim_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', p_fee_kind: 'return_shipping', p_amount: 3000, p_note: '', p_evidence: '',
      p_expected_updated_at: '2026-09-10T00:00:00Z',
    });
  });
  it('남은 조건만 거른다 — 비용 유형이 없거나 글이 넘치면 RPC 없이 안내하고, DB 거절도 남은 조건만 말한다', async () => {
    expect((await recordOrderClaimOperationalFeeAction({}, form({ amount: '3000', feeKind: '', note: '', evidence: '' }))).error).toBe('운영 확인액의 비용 유형을 선택해주세요.');
    expect((await recordOrderClaimOperationalFeeAction({}, form({ amount: '3000', note: '가'.repeat(501) }))).error).toBe('비용 메모는 500자 안으로 적어주세요.');
    expect((await recordOrderClaimOperationalFeeAction({}, form({ amount: '3000', evidence: '가'.repeat(1001) }))).error).toBe('확인 근거는 1,000자 안으로 적어주세요.');
    expect(mocks.rpc).not.toHaveBeenCalled();
    mocks.rpc.mockResolvedValue({ error: { message: 'invalid_claim_operational_fee' } });
    const rejected = await recordOrderClaimOperationalFeeAction({}, form({ amount: '3000' }));
    expect(rejected.error).toBe('운영 확인액(0~1,000,000원)과 비용 유형을 확인해주세요. 비용 메모는 500자, 확인 근거는 1,000자 안으로 적습니다.');
    expect(rejected.error).not.toMatch(/1~500자|1~1,000자/);
  });

  it('충돌과 권한 오류는 입력을 보존하고 외부 원문을 숨긴다', async () => {
    mocks.rpc.mockResolvedValue({ error: { message: 'claim_operational_fee_conflict private_detail' } });
    const result = await recordOrderClaimOperationalFeeAction({}, form({ amount: '1200' }));
    expect(result.error).toContain('다른 담당자가 먼저 금액을');
    expect(result.values?.amount).toBe('1200');
    expect(JSON.stringify(result)).not.toContain('private_detail');
    mocks.auth.isStaff = false;
    expect((await recordOrderClaimOperationalFeeAction({}, form())).error).toContain('권한');
  });
});
