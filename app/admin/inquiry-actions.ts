'use server';

import { isUuid } from '@/lib/uuid';
import { revalidatePath } from 'next/cache';
import { requireAdminActionAccess } from '@/lib/admin/action-access.server';
import { sendInquiryAnsweredEmail } from '@/lib/email/transactional.server';
import {
  buildInquiryUploadPath,
  inquiryCategoryLabel,
  MAX_INQUIRY_BODY_LENGTH,
  normalizeInquiryReplyForm,
} from '@/lib/inquiries';
import { createClient } from '@/lib/supabase/server';

/* 어드민 문의 답변·종결(#253). 템플릿 관리는 inquiry-reply-template-actions로 분리한다.
 *
 * 답변 등록과 인앱 알림은 DB 한 트랜잭션 안에서 끝난다(admin_answer_inquiry).
 * 메일만 그 뒤에 보낸다 — HTTP는 트랜잭션에 넣을 수 없고, 메일 실패가 답변 등록을
 * 되돌리면 운영자는 "답변이 사라졌다"를 보게 된다.
 *
 * 메일 발송 결과는 삼키지 않고 문구로 알린다. 조용히 성공으로 보고하면 구매자가
 * 메일을 못 받은 사실을 아무도 모른다. */

const USER_UPLOADS_BUCKET = 'user-uploads';

export interface AdminInquiryActionState {
  errors?: { body?: string; images?: string; form?: string };
  message?: string;
  /**
   * 성공한 발송마다 새로 생기는 값.
   *
   * 화면이 "방금 보냈다"를 알아채고 작성창을 비우는 신호다. 문구만 보고 판단하면
   * 두 번째 발송의 문구가 첫 번째와 같아서 작성창이 비지 않고, 남아 있는 답변을
   * 운영자가 한 번 더 보낸다.
   */
  resultKey?: string;
  uncertain?: boolean;
}

const ANSWER_FAILED = '답변을 등록하지 못했습니다. 화면을 새로고침해 최신 상태(종결·다른 운영자 답변 등)를 확인한 뒤 다시 시도해주세요.';
const CLOSE_FAILED = '문의를 종결하지 못했습니다. 화면을 새로고침해 최신 상태를 확인한 뒤 다시 시도해주세요.';
const REOPEN_FAILED = '상담을 다시 열지 못했습니다. 화면을 새로고침해 최신 상태를 확인한 뒤 다시 눌러주세요.';
const UPLOAD_FAILED = '첨부 이미지를 업로드하지 못했습니다. 다시 시도해주세요.';

interface AnswerRow {
  message_id: string;
  recipient_id: string;
  recipient_email: string | null;
  inquiry_reference: number;
  inquiry_title: string;
}

async function requireStaffAction(): Promise<{ error?: AdminInquiryActionState; userId?: string }> {
  const auth = await requireAdminActionAccess('/admin/cs/inquiries', { capability: 'cs.manage' });
  if (!auth) return { error: { errors: { form: '관리자 권한이 필요합니다.' } } };
  return { userId: auth.user.id };
}

function rpcErrorMessage(message: string | null | undefined, fallback: string) {
  const value = (message ?? '').toLowerCase();
  if (value.includes('inquiry_closed')) {
    return '종결된 문의에는 답변할 수 없습니다. [상담 다시 열기]를 누른 뒤 답변해주세요.';
  }
  if (value.includes('inquiry_not_found')) return '문의를 찾을 수 없습니다.';
  return fallback;
}

/* 브라우저 폼은 textarea 줄바꿈을 CRLF(2자)로 보낸다. textarea maxLength는 줄바꿈을 1자로 세므로,
   trim·길이 검사·저장 전에 LF로 맞춰야 화면과 서버가 같은 글자 수를 센다(줄이 많은 2,000자 답변이
   서버에서만 거절되지 않는다). DB에도 CRLF가 남지 않는다. */
function normalizeLineBreaks(value: string) {
  return value.replace(/\r\n?/g, '\n');
}

/** 답변 폼의 문자열 칸만 줄바꿈을 맞춘 사본. 첨부 이미지는 그대로 넘긴다. */
function lineBreakNormalizedForm(formData: FormData) {
  const normalized = new FormData();
  for (const [name, value] of formData.entries()) {
    normalized.append(name, typeof value === 'string' ? normalizeLineBreaks(value) : value);
  }
  return normalized;
}

function readString(formData: FormData, name: string) {
  const value = formData.get(name);
  return typeof value === 'string' ? normalizeLineBreaks(value).trim() : '';
}

export async function answerInquiryAction(
  _state: AdminInquiryActionState,
  formData: FormData,
): Promise<AdminInquiryActionState> {
  const access = await requireStaffAction();
  if (access.error || !access.userId) return access.error ?? { errors: { form: ANSWER_FAILED } };

  const normalized = normalizeInquiryReplyForm(lineBreakNormalizedForm(formData));
  if (!normalized.ok) {
    return {
      errors: {
        body: normalized.errors.body ?? undefined,
        images: normalized.errors.images ?? undefined,
        form: normalized.errors.form ?? undefined,
      },
    };
  }

  const supabase = await createClient();
  const paths: string[] = [];
  for (const image of normalized.value.images) {
    const path = buildInquiryUploadPath({
      userId: access.userId,
      mimeType: image.type,
      nonce: crypto.randomUUID(),
    });
    const { error } = await supabase.storage
      .from(USER_UPLOADS_BUCKET)
      .upload(path, image, { contentType: image.type, upsert: false });
    if (error) return { errors: { images: UPLOAD_FAILED } };
    paths.push(path);
  }

  const { data, error } = await supabase.rpc('admin_answer_inquiry', {
    target_body: normalized.value.body,
    target_image_paths: paths,
    target_inquiry_id: normalized.value.inquiryId,
  });

  if (error) return { errors: { form: rpcErrorMessage(error.message, ANSWER_FAILED) } };

  const row = (Array.isArray(data) ? data[0] : data) as AnswerRow | null;
  if (!row) return { errors: { form: ANSWER_FAILED } };

  const delivery = await sendInquiryAnsweredEmail({
    answerBody: normalized.value.body,
    categoryLabel: inquiryCategoryLabel(readString(formData, 'category')),
    inquiryId: normalized.value.inquiryId,
    messageId: row.message_id,
    recipient: row.recipient_email,
    reference: row.inquiry_reference,
    title: row.inquiry_title,
  });

  revalidatePath('/admin/cs/inquiries');
  revalidatePath('/admin/cs/chat');
  revalidatePath(`/admin/cs/inquiries/${normalized.value.inquiryId}`);

  const resultKey = crypto.randomUUID();

  if (delivery.status === 'sent') {
    return { message: '답변을 발송했습니다. 인앱 알림과 메일이 전달됐습니다.', resultKey };
  }
  /* 답변 자체는 등록됐다. 알림은 이미 남았고 메일만 실패했다는 사실을 정확히 말한다 —
     "실패했습니다"로 뭉치면 운영자가 답변을 다시 등록해 같은 답이 두 번 간다. */
  return {
    message: '답변을 등록했고 인앱 알림을 보냈습니다. 메일 발송은 완료되지 않았습니다 — 발송 이력을 확인해주세요.',
    resultKey,
  };
}

export async function closeInquiryAction(
  _state: AdminInquiryActionState,
  formData: FormData,
): Promise<AdminInquiryActionState> {
  const access = await requireStaffAction();
  if (access.error) return access.error;

  const inquiryId = readString(formData, 'inquiryId');
  if (!inquiryId) return { errors: { form: CLOSE_FAILED } };

  const supabase = await createClient();
  const { error } = await supabase.rpc('admin_close_inquiry', {
    target_inquiry_id: inquiryId,
  });
  if (error) return { errors: { form: rpcErrorMessage(error.message, CLOSE_FAILED) } };

  revalidatePath('/admin/cs/inquiries');
  revalidatePath('/admin/cs/chat');
  revalidatePath(`/admin/cs/inquiries/${inquiryId}`);
  return { message: '문의를 종결했습니다.' };
}

/** 닫힌 상담을 다시 열어(고객 차례) 운영자가 같은 대화에 메시지를 보낼 수 있게 한다. 열려 있으면 그대로 둔다. */
export async function reopenInquiryAction(
  _state: AdminInquiryActionState,
  formData: FormData,
): Promise<AdminInquiryActionState> {
  const access = await requireStaffAction();
  if (access.error) return access.error;

  const inquiryId = readString(formData, 'inquiryId');
  if (!isUuid(inquiryId)) return { errors: { form: REOPEN_FAILED } };

  const supabase = await createClient();
  const { error } = await supabase.rpc('admin_reopen_inquiry', {
    target_inquiry_id: inquiryId,
  });
  if (error) return { errors: { form: rpcErrorMessage(error.message, REOPEN_FAILED) } };

  revalidatePath('/admin/cs/inquiries');
  revalidatePath('/admin/cs/chat');
  revalidatePath(`/admin/cs/inquiries/${inquiryId}`);
  return { message: '상담을 다시 열었습니다. 이 대화에 메시지를 보낼 수 있습니다.' };
}


export async function reassignInquiryAction(
  _state: AdminInquiryActionState,
  formData: FormData,
): Promise<AdminInquiryActionState> {
  const access = await requireStaffAction();
  if (access.error) return access.error;
  const inquiryId = readString(formData, 'inquiryId');
  const assigneeId = readString(formData, 'assigneeId');
  const reason = readString(formData, 'reason');
  if (!isUuid(inquiryId) || (assigneeId && !isUuid(assigneeId))) {
    return { errors: { form: '문의나 담당자를 찾지 못했습니다. 화면을 새로고침한 뒤 담당자를 다시 골라주세요.' } };
  }
  if (!reason || reason.length > 500) {
    return { errors: { form: '담당자 변경 사유를 500자 이내로 입력해주세요.' } };
  }
  const supabase = await createClient();
  const { error } = await supabase.rpc('admin_reassign_inquiry', {
    target_inquiry_id: inquiryId,
    target_assignee_id: assigneeId || null,
    target_reason: reason,
  });
  if (error) {
    return { errors: { form: error.message.includes('invalid_inquiry_assignee')
      ? '현재 응대 가능한 운영자를 선택해주세요.'
      : '담당자를 변경하지 못했습니다. 화면을 새로고침해 최신 상태를 확인한 뒤 다시 시도해주세요.' } };
  }
  revalidatePath('/admin/cs/inquiries');
  revalidatePath('/admin/cs/chat');
  revalidatePath(`/admin/cs/inquiries/${inquiryId}`);
  return { message: '담당자를 변경했습니다. 변경 사유가 이력에 기록됐습니다.', resultKey: crypto.randomUUID() };
}

export async function addInquiryInternalNoteAction(
  _state: AdminInquiryActionState,
  formData: FormData,
): Promise<AdminInquiryActionState> {
  const access = await requireStaffAction();
  if (access.error) return access.error;
  const inquiryId = readString(formData, 'inquiryId');
  const body = readString(formData, 'body');
  if (!isUuid(inquiryId)) return { errors: { form: '문의를 찾을 수 없습니다.' } };
  if (!body || body.length > MAX_INQUIRY_BODY_LENGTH) {
    return { errors: { body: `내부 메모를 ${MAX_INQUIRY_BODY_LENGTH}자 이내로 입력해주세요.` } };
  }
  const supabase = await createClient();
  const { error } = await supabase.rpc('admin_add_inquiry_internal_note', {
    target_inquiry_id: inquiryId,
    target_body: body,
  });
  if (error) return { errors: { form: '내부 메모를 저장하지 못했습니다. 다시 시도해주세요.' } };
  revalidatePath('/admin/cs/chat');
  revalidatePath(`/admin/cs/inquiries/${inquiryId}`);
  return { message: '내부 메모를 저장했습니다. 고객에게는 보이지 않습니다.', resultKey: crypto.randomUUID() };
}
