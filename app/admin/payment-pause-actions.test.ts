import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ access: vi.fn(), rpc: vi.fn(), revalidatePath: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/admin/action-access.server', () => ({ requireAdminActionAccess: mocks.access }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ rpc: mocks.rpc }) }));
import { setPaymentPauseAction } from './payment-pause-actions';

const paused = { paused: true, reason: '판매가 오입력', changedAt: '2026-12-02T02:10:00.000Z', changedBy: '운영 관리자' };
const open = { paused: false, reason: null, changedAt: '2026-12-02T02:20:00.000Z', changedBy: '운영 관리자' };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.access.mockResolvedValue({ user: { id: 'admin' } });
});

describe('setPaymentPauseAction', () => {
  it('관리자 전용 접근을 확인한 뒤 켜고, 사유를 다듬어 넘기고, 화면을 다시 그린다', async () => {
    mocks.rpc.mockResolvedValue({ data: paused, error: null });
    await expect(setPaymentPauseAction(true, '  판매가 오입력  ')).resolves.toEqual({ state: paused });
    expect(mocks.access).toHaveBeenCalledWith('/admin/settings/features', { adminOnly: true, capability: 'platform.manage' });
    expect(mocks.rpc).toHaveBeenCalledWith('admin_set_payment_pause', { p_paused: true, p_reason: '판매가 오입력' });
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/admin/settings/features');
  });

  it('사유 없이도 바로 켤 수 있고, 끌 때는 사유를 보내지 않는다', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: { ...paused, reason: null }, error: null });
    await expect(setPaymentPauseAction(true, '   ')).resolves.toMatchObject({ state: { paused: true } });
    expect(mocks.rpc).toHaveBeenLastCalledWith('admin_set_payment_pause', { p_paused: true, p_reason: null });
    mocks.rpc.mockResolvedValueOnce({ data: open, error: null });
    await expect(setPaymentPauseAction(false, '남은 글')).resolves.toEqual({ state: open });
    expect(mocks.rpc).toHaveBeenLastCalledWith('admin_set_payment_pause', { p_paused: false, p_reason: null });
  });

  it('권한이 없으면 DB를 부르지 않는다', async () => {
    mocks.access.mockResolvedValue(null);
    await expect(setPaymentPauseAction(true, null)).resolves.toEqual({ error: expect.stringContaining('권한이 없습니다') });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('DB가 권한을 거절하면 권한 안내를 돌려준다', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: '42501', message: 'operator_capability_required' } });
    await expect(setPaymentPauseAction(true, null)).resolves.toEqual({ error: expect.stringContaining('권한이 없습니다') });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('형식이 틀린 요청과 너무 긴 사유는 DB를 부르지 않는다', async () => {
    await expect(setPaymentPauseAction('true', null)).resolves.toHaveProperty('error');
    await expect(setPaymentPauseAction(true, 3)).resolves.toHaveProperty('error');
    await expect(setPaymentPauseAction(true, '가'.repeat(201))).resolves.toEqual({ error: '사유는 200자 안으로 적어주세요.' });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('저장 결과가 요청과 다르거나 읽히지 않으면 성공으로 말하지 않고 지금 상태를 확인하라고 안내한다', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: open, error: null });
    await expect(setPaymentPauseAction(true, null)).resolves.toEqual({ error: expect.stringContaining('지금 상태를 확인') });
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: 'XX000', message: 'boom' } });
    await expect(setPaymentPauseAction(true, null)).resolves.toEqual({ error: expect.stringContaining('지금 상태를 확인') });
    mocks.rpc.mockRejectedValueOnce(new Error('network'));
    await expect(setPaymentPauseAction(false, null)).resolves.toEqual({ error: expect.stringContaining('지금 상태를 확인') });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});
