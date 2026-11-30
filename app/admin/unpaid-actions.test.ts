import { legacyOperatorAccessFixture } from '@/lib/admin/access.test-fixtures';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  confirmBankDepositAction,
  confirmBankTransferDepositAction,
  extendBankTransferDeadlineAction,
} from './unpaid-actions';

/* 무통장 입금 확정의 확인 메일 배선(#239·D8).
 * 확정 자체는 DB finalizer의 몫이므로, 여기서는 "approved가 돌아왔을 때만
 * 메일 훅이 주문 id로 불리는가"와 "메일 결과가 확정 보고를 바꾸지 않는가"를 본다. */

const ORDER_ID = '11111111-1111-4111-8111-111111111111';
const DEPOSIT_ID = '22222222-2222-4222-8222-222222222222';

const mocks = vi.hoisted(() => ({
  adminState: {
    isConfigured: true,
    user: { id: 'staff-1', email: 'staff@icons.gg' } as { id: string; email: string | null } | null,
    role: 'staff' as 'user' | 'staff' | 'admin' | null,
    isStaff: true,
  },
  rpc: vi.fn(),
  revalidatePath: vi.fn(),
  sendConfirmationEmail: vi.fn(),
}));

vi.mock('@/lib/auth/admin', () => ({
  getCurrentAdminAuthState: () => ({ ...mocks.adminState, operatorAccess: 'operatorAccess' in mocks.adminState && mocks.adminState.operatorAccess || legacyOperatorAccessFixture() }),
}));
vi.mock('@/lib/supabase/server', () => ({
  createClient: () => ({ rpc: mocks.rpc }),
}));
vi.mock('@/lib/email/transactional.server', () => ({
  sendOrderConfirmationEmail: mocks.sendConfirmationEmail,
}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('next/navigation', () => ({
  redirect: (path: string) => {
    throw new Error(`NEXT_REDIRECT:${path}`);
  },
}));

function transferForm(memo = '국민은행 830 박입금 31,000원 입금 확인') {
  const formData = new FormData();
  formData.set('orderId', ORDER_ID);
  formData.set('memo', memo);
  return formData;
}

/** 입금 내역 카드의 확정 양식. 화면에는 메모 칸이 없다 — `memo`를 주면 예전 양식처럼 메모를 함께 보낸다. */
function depositForm(memo?: string) {
  const formData = new FormData();
  formData.set('depositId', DEPOSIT_ID);
  formData.set('orderId', ORDER_ID);
  if (memo !== undefined) formData.set('memo', memo);
  return formData;
}

/** 기한 연장 양식. 화면에는 사유 칸이 없다. */
function extendForm(reason?: string) {
  const formData = new FormData();
  formData.set('orderId', ORDER_ID);
  if (reason !== undefined) formData.set('reason', reason);
  return formData;
}

describe('admin unpaid actions', () => {
  beforeEach(() => {
    mocks.adminState = {
      isConfigured: true,
      user: { id: 'staff-1', email: 'staff@icons.gg' },
      role: 'staff',
      isStaff: true,
    };
    mocks.rpc.mockReset();
    mocks.rpc.mockResolvedValue({ data: 'approved', error: null });
    mocks.revalidatePath.mockReset();
    mocks.sendConfirmationEmail.mockReset();
    mocks.sendConfirmationEmail.mockResolvedValue({ status: 'sent' });
  });

  it('입금 직접 확정이 approved면 주문 확인 메일 훅을 주문 id로 부른다', async () => {
    const result = await confirmBankTransferDepositAction({}, transferForm());

    expect(result).toEqual({ message: '입금을 확인해 주문을 결제완료로 확정했습니다.' });
    expect(mocks.rpc).toHaveBeenCalledWith('admin_confirm_bank_transfer_deposit', {
      p_order_id: ORDER_ID,
      p_memo: expect.any(String),
    });
    expect(mocks.sendConfirmationEmail).toHaveBeenCalledTimes(1);
    expect(mocks.sendConfirmationEmail).toHaveBeenCalledWith(ORDER_ID);
  });

  it('입금 내역 연결 확정이 approved면 같은 메일 훅을 부른다', async () => {
    const result = await confirmBankDepositAction({}, depositForm());

    expect(result).toEqual({ message: '입금 내역을 주문에 연결하고 결제완료로 확정했습니다.' });
    expect(mocks.sendConfirmationEmail).toHaveBeenCalledTimes(1);
    expect(mocks.sendConfirmationEmail).toHaveBeenCalledWith(ORDER_ID);
  });

  it('finalizer가 approved가 아니면 메일을 보내지 않고 결과를 그대로 보고한다', async () => {
    mocks.rpc.mockResolvedValue({ data: 'needs_review', error: null });

    const result = await confirmBankTransferDepositAction({}, transferForm());

    /* 결과는 목록의 상태 이름으로 말한다 — 영문 상태값이나 '결과 코드'를 운영자에게 내보이지 않고, 다음 할 일을 쓴다. */
    expect(result.error).toContain('주문이 결제완료로 확정되지 않았습니다(상태: 결제 확인 필요)');
    expect(result.error).toContain('주문 상세의 결제 내역을 확인하고');
    expect(result.error).not.toMatch(/needs_review|결과 코드/);
    expect(mocks.sendConfirmationEmail).not.toHaveBeenCalled();
  });

  it('입금 내역 연결 확정이 approved가 아니어도 같은 말로 알린다', async () => {
    mocks.rpc.mockResolvedValue({ data: 'unknown', error: null });
    const result = await confirmBankDepositAction({}, depositForm());
    expect(result.error).toContain('(상태: 결과 미확인)');
    expect(result.error).not.toContain('unknown');

    mocks.rpc.mockResolvedValue({ data: null, error: null });
    expect((await confirmBankDepositAction({}, depositForm())).error).toContain('(상태: 확인 필요)');
    expect(mocks.sendConfirmationEmail).not.toHaveBeenCalled();
  });

  it('이미 처리된 주문 재시도는 유실됐을 수 있는 확인 메일을 복구한다', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'order_not_unpaid' } });

    const result = await confirmBankTransferDepositAction({}, transferForm());

    // 확정 커밋 후·발송 전에 죽은 요청의 재시도 창구다 — 훅 멱등이 중복을 막는다.
    expect(result.error).toContain('이미 처리된 주문');
    expect(mocks.sendConfirmationEmail).toHaveBeenCalledTimes(1);
    expect(mocks.sendConfirmationEmail).toHaveBeenCalledWith(ORDER_ID);
  });

  it('이미 처리된 입금 재시도도 같은 복구 훅을 부른다', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'deposit_already_decided' } });

    const result = await confirmBankDepositAction({}, depositForm());

    expect(result.error).toContain('이미 처리된 입금');
    expect(mocks.sendConfirmationEmail).toHaveBeenCalledTimes(1);
    expect(mocks.sendConfirmationEmail).toHaveBeenCalledWith(ORDER_ID);
  });

  it('RPC 실패는 메일 훅에 닿지 않는다', async () => {
    mocks.rpc.mockResolvedValue({
      data: null,
      error: { message: 'bank_transfer_attempt_not_confirmable' },
    });

    const result = await confirmBankTransferDepositAction({}, transferForm());

    expect(result.error).toBeTruthy();
    expect(mocks.sendConfirmationEmail).not.toHaveBeenCalled();
  });

  it('메일 발송이 실패로 끝나도 확정 보고는 그대로다 — 훅은 부수효과다', async () => {
    mocks.sendConfirmationEmail.mockResolvedValue({
      status: 'failed',
      error: 'provider_network_error',
    });

    const result = await confirmBankTransferDepositAction({}, transferForm());

    expect(result).toEqual({ message: '입금을 확인해 주문을 결제완료로 확정했습니다.' });
  });

  it('폼 검증 실패는 RPC와 메일 훅 앞에서 멈춘다', async () => {
    const result = await confirmBankTransferDepositAction({}, transferForm('짧다'));

    expect(result.error).toBeTruthy();
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.sendConfirmationEmail).not.toHaveBeenCalled();
  });

  /* 직접 입금 확인의 '입금 근거'는 사람이 확정하는 돈 이동의 증빙이라 그대로 필수다(2026-11-27 결정). */
  it('입금 직접 확정은 근거가 비면 여전히 RPC 앞에서 멈춘다', async () => {
    const result = await confirmBankTransferDepositAction({}, transferForm('   '));

    expect(result.error).toContain('입금 근거를 5자 이상 200자 이하로');
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  /* 입금액이 주문 금액과 같은 입금은 그 입금 줄이 증빙이라 메모 없이 온다. 빈 글로 보내면 DB가 입금 내역으로 확인 메모를 만든다. */
  it('입금 내역 연결 확정은 메모 없이 빈 글로 보낸다', async () => {
    const result = await confirmBankDepositAction({}, depositForm());

    expect(result).toEqual({ message: '입금 내역을 주문에 연결하고 결제완료로 확정했습니다.' });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('admin_confirm_bank_deposit', {
      p_deposit_id: DEPOSIT_ID,
      p_order_id: ORDER_ID,
      p_memo: '',
    });
  });

  it('입금 내역 연결 확정에 메모가 함께 오면 다듬어 그대로 보내고, 200자를 넘으면 RPC 앞에서 멈춘다', async () => {
    await confirmBankDepositAction({}, depositForm('  일치 '));
    expect(mocks.rpc).toHaveBeenLastCalledWith('admin_confirm_bank_deposit', expect.objectContaining({ p_memo: '일치' }));

    mocks.rpc.mockClear();
    expect(await confirmBankDepositAction({}, depositForm('가'.repeat(201)))).toEqual({ error: '"금액이 다른 이유"는 200자 안으로 적어주세요.' });
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.sendConfirmationEmail).toHaveBeenCalledTimes(1);
  });

  /*
   * 입금액이 주문 금액과 다르면 '금액이 다른 이유'(5자 이상)가 있어야 한다. 두 금액의 대조는 DB(admin_confirm_bank_deposit)가
   * 주문·입금 줄을 잠근 채로 하고, 액션은 금액을 따로 읽어 다시 대조하지 않는다 — DB의 거절을 무엇을 적어야 하는지로 옮긴다.
   */
  it('금액이 다른 입금을 이유 없이 확정하려 하면 DB의 거절을 "금액이 다른 이유"를 적으라는 안내로 옮긴다', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: '23514', message: 'invalid deposit memo' } });

    const result = await confirmBankDepositAction({}, depositForm());

    expect(result).toEqual({ error: '입금액이 주문 금액과 달라 "금액이 다른 이유"를 5자 이상 200자 이하로 적어야 확정됩니다. 칸이 보이지 않으면 목록을 새로고침해주세요.' });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('admin_confirm_bank_deposit', { p_deposit_id: DEPOSIT_ID, p_order_id: ORDER_ID, p_memo: '' });
    expect(mocks.sendConfirmationEmail).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('금액이 다른 입금에 적은 이유는 다듬어 그대로 보낸다(이유가 있으면 전처럼 확정된다)', async () => {
    const result = await confirmBankDepositAction({}, depositForm('  나머지 금액은 따로 들어온 입금으로 확인함  '));

    expect(result).toEqual({ message: '입금 내역을 주문에 연결하고 결제완료로 확정했습니다.' });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('admin_confirm_bank_deposit', {
      p_deposit_id: DEPOSIT_ID, p_order_id: ORDER_ID, p_memo: '나머지 금액은 따로 들어온 입금으로 확인함',
    });
  });

  /* 기한 연장은 사유를 받지 않는다 — 전후 기한·처리자·시각은 DB가 남긴다. */
  it('기한 연장은 사유 없이 빈 글로 보내고 결과 문구를 돌려준다', async () => {
    mocks.rpc.mockResolvedValue({ data: '2026-11-28T05:00:00.000Z', error: null });

    const result = await extendBankTransferDeadlineAction({}, extendForm());

    expect(result).toEqual({ message: '입금 기한을 지금부터 24시간 뒤로 바꿨습니다.' });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('admin_extend_bank_transfer_deadline', { p_order_id: ORDER_ID, p_reason: '' });
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/admin/sales/unpaid');
  });

  it('기한 연장: 주문이 없으면 멈추고, 이미 연장한 주문은 한 번뿐이라고 알린다', async () => {
    expect(await extendBankTransferDeadlineAction({}, new FormData())).toEqual({ error: '주문을 찾을 수 없습니다.' });
    expect(mocks.rpc).not.toHaveBeenCalled();

    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'bank_transfer_already_extended' } });
    expect(await extendBankTransferDeadlineAction({}, extendForm())).toEqual({ error: '기한 연장은 주문당 한 번입니다. 더 기다릴 수 없다면 취소해주세요.' });
  });

  it('기한 연장에 사유가 함께 오면 그대로 보내고, 200자를 넘으면 RPC 앞에서 멈춘다', async () => {
    mocks.rpc.mockResolvedValue({ data: '2026-11-28T05:00:00.000Z', error: null });
    await extendBankTransferDeadlineAction({}, extendForm(' 밤에 입금 예정 '));
    expect(mocks.rpc).toHaveBeenLastCalledWith('admin_extend_bank_transfer_deadline', { p_order_id: ORDER_ID, p_reason: '밤에 입금 예정' });

    mocks.rpc.mockClear();
    expect(await extendBankTransferDeadlineAction({}, extendForm('가'.repeat(201)))).toEqual({ error: '연장 사유는 200자 안으로 적어주세요.' });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});
