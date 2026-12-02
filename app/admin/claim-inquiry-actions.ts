'use server';
import { revalidatePath } from 'next/cache';
import { unstable_rethrow } from 'next/navigation';
import { requireAdminActionAccess } from '@/lib/admin/action-access.server';
import { createClient } from '@/lib/supabase/server';
import { isUuid } from '@/lib/uuid';
import { inquiryCategoryLabel } from '@/lib/inquiries';
import { sendInquiryAnsweredEmail } from '@/lib/email/transactional.server';
import { transactionRecord } from '@/lib/goods-transaction-values';
import { CLAIM_INQUIRY_BODY_MESSAGE, claimInquiryError, normalizeClaimInquiryBody, type ClaimInquiryResult } from '@/lib/admin/claim-inquiry';

/*
 * 반품·교환 요청 상세의 [고객에게 보내기](migration 20261202110000). 권한은 요청 처리와 같은 sales.manage다 — DB가 다시 판정한다.
 * 문의·첫 메시지·알림·감사는 한 트랜잭션이고, 메일은 그 뒤 기존 문의 답변 메일 경로(같은 메시지 번호로 한 번만)로 보낸다.
 */
export async function startClaimInquiryAction(input: { claimId: unknown; body: unknown; operationId: unknown }): Promise<ClaimInquiryResult> {
  const actor = await requireAdminActionAccess('/admin/sales/claims/returns', { capability: 'sales.manage' });
  if (!actor) return claimInquiryError('42501');
  const body = normalizeClaimInquiryBody(input.body);
  if (!isUuid(input.claimId) || !isUuid(input.operationId)) return claimInquiryError(null, 'claim_not_found');
  if (!body) return { error: CLAIM_INQUIRY_BODY_MESSAGE };
  try {
    const client = await createClient();
    const { data, error } = await client.rpc('admin_start_claim_inquiry', { p_claim_id: input.claimId, p_body: body, p_operation_id: input.operationId });
    if (error || !transactionRecord(data) || !isUuid(data.inquiryId) || !isUuid(data.messageId) || data.operationId !== input.operationId) {
      return claimInquiryError(error?.code, error?.message);
    }
    const reference = Number(data.reference);
    const delivery = await sendInquiryAnsweredEmail({
      answerBody: body, categoryLabel: inquiryCategoryLabel('claim'), inquiryId: data.inquiryId, messageId: data.messageId,
      recipient: typeof data.recipientEmail === 'string' ? data.recipientEmail : null, reference, title: String(data.title), startedByStaff: true,
    });
    revalidatePath('/admin/cs/chat'); revalidatePath('/admin/cs/inquiries'); revalidatePath('/admin/sales/claims', 'layout');
    return { sent: { inquiryId: data.inquiryId, reference, emailSent: delivery.status === 'sent' } };
  } catch (error) {
    unstable_rethrow(error);
    return claimInquiryError();
  }
}
