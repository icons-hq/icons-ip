import { beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ access: vi.fn(), rpc: vi.fn(), revalidate: vi.fn(), email: vi.fn() }));
vi.mock('@/lib/admin/action-access.server', () => ({ requireAdminActionAccess: mocks.access }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ rpc: mocks.rpc }) }));
vi.mock('@/lib/email/transactional.server', () => ({ sendInquiryAnsweredEmail: mocks.email }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }));
vi.mock('next/navigation', () => ({ unstable_rethrow: () => {} }));
import { startClaimInquiryAction } from './claim-inquiry-actions';
import { CLAIM_INQUIRY_BODY_MESSAGE } from '@/lib/admin/claim-inquiry';

const claimId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const operationId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const inquiryId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const messageId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const receipt = { inquiryId, messageId, recipientEmail: 'buyer@example.test', reference: 41, title: '반품 요청 C00020 안내', operationId };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.access.mockResolvedValue({ user: { id: 'operator' } });
  mocks.rpc.mockResolvedValue({ data: receipt, error: null });
  mocks.email.mockResolvedValue({ status: 'sent' });
});

it('요청 처리 권한으로 문의를 열고 같은 메시지 번호로 안내 메일을 한 번 보낸다', async () => {
  expect(await startClaimInquiryAction({ claimId, body: '  회수한 상품을 확인했어요.  ', operationId }))
    .toEqual({ sent: { inquiryId, reference: 41, emailSent: true } });
  expect(mocks.access).toHaveBeenCalledWith('/admin/sales/claims/returns', { capability: 'sales.manage' });
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('admin_start_claim_inquiry', { p_claim_id: claimId, p_body: '회수한 상품을 확인했어요.', p_operation_id: operationId });
  expect(mocks.email).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    answerBody: '회수한 상품을 확인했어요.', inquiryId, messageId, recipient: 'buyer@example.test', reference: 41, title: '반품 요청 C00020 안내', startedByStaff: true,
  }));
});

it('메일이 나가지 않아도 보낸 결과는 그대로 알린다', async () => {
  mocks.email.mockResolvedValue({ status: 'skipped', reason: 'recipient_missing' });
  expect(await startClaimInquiryAction({ claimId, body: '안내드립니다.', operationId })).toEqual({ sent: { inquiryId, reference: 41, emailSent: false } });
});

it('권한·입력이 맞지 않으면 DB에 닿지 않는다', async () => {
  mocks.access.mockResolvedValue(null);
  expect(await startClaimInquiryAction({ claimId, body: '안내드립니다.', operationId })).toHaveProperty('error');
  mocks.access.mockResolvedValue({ user: { id: 'operator' } });
  expect(await startClaimInquiryAction({ claimId, body: ' 안 ', operationId })).toEqual({ error: CLAIM_INQUIRY_BODY_MESSAGE });
  expect(await startClaimInquiryAction({ claimId: 'not-a-uuid', body: '안내드립니다.', operationId })).toHaveProperty('error');
  expect(mocks.rpc).not.toHaveBeenCalled();
  expect(mocks.email).not.toHaveBeenCalled();
});

it('충돌은 다시 확인하라고, 결과를 모르면 같은 내용으로 다시 누르라고 말하고 메일은 보내지 않는다', async () => {
  mocks.rpc.mockResolvedValue({ data: null, error: { code: 'PT409', message: 'claim_inquiry_request_conflict' } });
  expect(await startClaimInquiryAction({ claimId, body: '안내드립니다.', operationId })).toMatchObject({ error: expect.stringContaining('내용이 바뀌어') });
  mocks.rpc.mockResolvedValue({ data: null, error: { code: '23514', message: 'claim_inquiry_not_applicable' } });
  expect(await startClaimInquiryAction({ claimId, body: '안내드립니다.', operationId })).toEqual({ error: '반품·교환 요청에서만 문의를 보낼 수 있습니다.' });
  mocks.rpc.mockResolvedValue({ data: { ...receipt, operationId: claimId }, error: null });
  expect(await startClaimInquiryAction({ claimId, body: '안내드립니다.', operationId })).toMatchObject({ uncertain: true });
  mocks.rpc.mockRejectedValue(new Error('network'));
  expect(await startClaimInquiryAction({ claimId, body: '안내드립니다.', operationId })).toMatchObject({ uncertain: true });
  expect(mocks.email).not.toHaveBeenCalled();
});
