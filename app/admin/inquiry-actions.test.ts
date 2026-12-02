const { legacyOperatorAccessFixture } = await vi.hoisted(() => import('@/lib/admin/access.test-fixtures'));
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  answerInquiryAction,
  reassignInquiryAction,
  addInquiryInternalNoteAction,
  closeInquiryAction,
  reopenInquiryAction,
} from './inquiry-actions';

const INQUIRY_ID = '11111111-1111-4111-8111-111111111111';
const MESSAGE_ID = '22222222-2222-4222-8222-222222222222';

const mocks = vi.hoisted(() => ({
  adminState: {
    isConfigured: true,
    user: { id: 'staff-1', email: 'staff@icons.gg' },
    role: 'staff',
    isStaff: true, operatorAccess: legacyOperatorAccessFixture(),
  } as {
    isConfigured: boolean;
    user: { id: string; email: string | null } | null;
    role: 'user' | 'staff' | 'admin' | null;
    isStaff: boolean; operatorAccess?: ReturnType<typeof legacyOperatorAccessFixture>;
  },
  rpc: vi.fn(),
  upload: vi.fn(),
  revalidatePath: vi.fn(),
  sendInquiryEmail: vi.fn(),
}));

vi.mock('@/lib/auth/admin', () => ({ getCurrentAdminAuthState: () => mocks.adminState }));
vi.mock('@/lib/email/transactional.server', () => ({
  sendInquiryAnsweredEmail: mocks.sendInquiryEmail,
}));
vi.mock('@/lib/supabase/server', () => ({
  createClient: () => ({
    rpc: mocks.rpc,
    storage: { from: () => ({ upload: mocks.upload }) },
  }),
}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('next/navigation', () => ({
  redirect: (path: string) => {
    throw new Error(`NEXT_REDIRECT:${path}`);
  },
}));

function answerForm(body = '오늘 발송 예정입니다.') {
  const formData = new FormData();
  formData.set('inquiryId', INQUIRY_ID);
  formData.set('category', 'order');
  formData.set('body', body);
  return formData;
}

beforeEach(() => {
  mocks.adminState = {
    isConfigured: true,
    user: { id: 'staff-1', email: 'staff@icons.gg' },
    role: 'staff',
    isStaff: true, operatorAccess: legacyOperatorAccessFixture(),
  };
  mocks.rpc.mockReset();
  mocks.rpc.mockResolvedValue({
    data: [{
      message_id: MESSAGE_ID,
      recipient_id: 'buyer-1',
      recipient_email: 'buyer@example.com',
      inquiry_reference: 12,
      inquiry_title: '배송이 아직 안 왔어요',
    }],
    error: null,
  });
  mocks.upload.mockReset();
  mocks.upload.mockResolvedValue({ error: null });
  mocks.revalidatePath.mockReset();
  mocks.sendInquiryEmail.mockReset();
  mocks.sendInquiryEmail.mockResolvedValue({ status: 'sent' });
});

describe('answerInquiryAction', () => {
  it('staff가 아니면 답변을 등록하지 않는다', async () => {
    mocks.adminState = {
      isConfigured: true,
      user: { id: 'u1', email: 'fan@icons.gg' },
      role: 'user',
      isStaff: false,
    };

    const state = await answerInquiryAction({}, answerForm());

    expect(state.errors?.form).toBe('관리자 권한이 필요합니다.');
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('빈 본문은 RPC를 부르기 전에 막는다', async () => {
    const state = await answerInquiryAction({}, answerForm('   '));

    expect(state.errors?.body).toBeTruthy();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  /* 메일은 RPC가 돌려준 답변 메시지 id로 dedupe한다 — 문의 id면 두 번째 답변이 막힌다. */
  it('답변 등록 후 그 메시지 id로 메일을 보낸다', async () => {
    const state = await answerInquiryAction({}, answerForm());

    expect(mocks.rpc).toHaveBeenCalledWith('admin_answer_inquiry', {
      target_body: '오늘 발송 예정입니다.',
      target_image_paths: [],
      target_inquiry_id: INQUIRY_ID,
    });
    expect(mocks.sendInquiryEmail).toHaveBeenCalledWith(expect.objectContaining({
      categoryLabel: '주문/배송',
      inquiryId: INQUIRY_ID,
      messageId: MESSAGE_ID,
      recipient: 'buyer@example.com',
      reference: 12,
    }));
    expect(state.message).toContain('발송');
    /* 발송마다 새 키가 나와야 작성창이 비워진다 — 문구만 보면 두 번째 발송에서 안 비워진다. */
    expect(state.resultKey).toBeTruthy();
  });

  it('발송마다 다른 결과 키를 돌려준다', async () => {
    const first = await answerInquiryAction({}, answerForm());
    const second = await answerInquiryAction({}, answerForm());

    expect(first.resultKey).not.toBe(second.resultKey);
  });

  /* "실패했습니다"로 뭉치면 운영자가 답변을 다시 등록해 같은 답이 두 번 간다. */
  it('메일만 실패하면 답변은 등록됐다고 정확히 말한다', async () => {
    mocks.sendInquiryEmail.mockResolvedValue({ status: 'failed', error: 'provider_failure' });

    const state = await answerInquiryAction({}, answerForm());

    expect(state.errors).toBeUndefined();
    expect(state.message).toContain('답변을 등록했고');
    expect(state.message).toContain('메일 발송은 완료되지 않았습니다');
  });

  it('종결된 문의는 이유를 밝혀 거절한다', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'inquiry_closed' } });

    const state = await answerInquiryAction({}, answerForm());

    expect(state.errors?.form).toContain('종결된 문의');
    expect(mocks.sendInquiryEmail).not.toHaveBeenCalled();
  });

  /* 브라우저 폼은 textarea 줄바꿈을 CRLF(2자)로 보낸다. textarea maxLength는 줄바꿈을 1자로 세므로,
     서버도 LF로 맞춘 뒤 세지 않으면 줄이 많은 2,000자 답변이 서버에서만 거절된다(m27 G4-1). */
  it('줄이 많은 2,000자 이내 답변은 CRLF로 와도 거절하지 않고 LF로 저장·발송한다', async () => {
    const lines = Array.from({ length: 200 }, () => '배송 안내 문장임');
    const lf = lines.join('\n');
    expect(lf.length).toBeLessThanOrEqual(2000);
    const crlf = lines.join('\r\n');
    expect(crlf.length).toBeGreaterThan(2000);

    const state = await answerInquiryAction({}, answerForm(`${crlf}\r\n`));

    expect(state.errors).toBeUndefined();
    expect(mocks.rpc).toHaveBeenCalledWith('admin_answer_inquiry', expect.objectContaining({ target_body: lf }));
    expect(mocks.sendInquiryEmail).toHaveBeenCalledWith(expect.objectContaining({ answerBody: lf }));
  });

  it('줄바꿈을 맞춰도 첨부 이미지는 그대로 올린다', async () => {
    const form = answerForm('사진 확인 부탁드립니다.\r\n감사합니다.');
    const image = new File([new Uint8Array([1, 2, 3])], 'proof.png', { type: 'image/png' });
    form.append('images', image);

    const state = await answerInquiryAction({}, form);

    expect(state.errors).toBeUndefined();
    expect(mocks.upload).toHaveBeenCalledOnce();
    const uploaded = mocks.upload.mock.calls[0][1] as File;
    expect(uploaded.name).toBe('proof.png');
    expect(uploaded.type).toBe('image/png');
    expect(uploaded.size).toBe(3);
    expect(mocks.rpc).toHaveBeenCalledWith('admin_answer_inquiry', expect.objectContaining({ target_body: '사진 확인 부탁드립니다.\n감사합니다.' }));
  });

  it('줄바꿈만 다른 2,000자 초과 답변은 그대로 거절한다', async () => {
    const state = await answerInquiryAction({}, answerForm(`${'가'.repeat(1000)}\r\n${'나'.repeat(1000)}`));

    expect(state.errors?.body).toBeTruthy();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});

describe('closeInquiryAction', () => {
  it('staff가 종결하면 목록과 상세를 다시 그린다', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: null });

    const formData = new FormData();
    formData.set('inquiryId', INQUIRY_ID);
    const state = await closeInquiryAction({}, formData);

    expect(mocks.rpc).toHaveBeenCalledWith('admin_close_inquiry', {
      target_inquiry_id: INQUIRY_ID,
    });
    expect(state.message).toBe('문의를 종결했습니다.');
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/admin/cs/inquiries');
  });
});

describe('reopenInquiryAction', () => {
  it('staff가 다시 열면 audited RPC를 부르고 목록과 상세를 다시 그린다', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: null });

    const formData = new FormData();
    formData.set('inquiryId', INQUIRY_ID);
    const state = await reopenInquiryAction({}, formData);

    expect(mocks.rpc).toHaveBeenCalledWith('admin_reopen_inquiry', { target_inquiry_id: INQUIRY_ID });
    expect(state.message).toBe('상담을 다시 열었습니다. 이 대화에 메시지를 보낼 수 있습니다.');
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/admin/cs/chat');
  });

  it('문의 번호가 형식 밖이면 RPC를 부르지 않는다', async () => {
    const formData = new FormData();
    formData.set('inquiryId', 'not-a-uuid');
    const state = await reopenInquiryAction({}, formData);
    expect(mocks.rpc).not.toHaveBeenCalledWith('admin_reopen_inquiry', expect.anything());
    expect(state.errors?.form).toContain('상담을 다시 열지 못했습니다');
  });
});

describe('문의 담당자와 내부 메모', () => {
  it('재배정 사유와 담당자만 audited RPC에 보내고 고객 알림은 발송하지 않는다', async () => {
    const form = answerForm();
    form.set('assigneeId', MESSAGE_ID);
    form.set('reason', '  오후 담당으로 인계  ');
    const state = await reassignInquiryAction({}, form);
    expect(mocks.rpc).toHaveBeenCalledWith('admin_reassign_inquiry', {
      target_inquiry_id: INQUIRY_ID, target_assignee_id: MESSAGE_ID, target_reason: '오후 담당으로 인계',
    });
    expect(state.message).toContain('담당자');
    expect(mocks.sendInquiryEmail).not.toHaveBeenCalled();
  });

  it('재배정 사유가 비어 있으면 기존 배정을 바꾸지 않는다', async () => {
    const form = answerForm();
    form.set('assigneeId', MESSAGE_ID);
    const state = await reassignInquiryAction({}, form);
    expect(state.errors?.form).toContain('사유');
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('고객은 내부 메모와 담당자 액션을 실행할 수 없다', async () => {
    mocks.adminState.isStaff = false;
    expect((await addInquiryInternalNoteAction({}, answerForm())).errors?.form).toContain('권한');
    expect((await reassignInquiryAction({}, answerForm())).errors?.form).toContain('권한');
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('내부 메모는 별도 RPC로 저장하고 고객 메일을 보내지 않는다', async () => {
    const state = await addInquiryInternalNoteAction({}, answerForm('내부 확인 필요'));
    expect(mocks.rpc).toHaveBeenCalledWith('admin_add_inquiry_internal_note', {
      target_inquiry_id: INQUIRY_ID, target_body: '내부 확인 필요',
    });
    expect(state.message).toContain('내부 메모');
    expect(state.resultKey).toBeTruthy();
    expect(mocks.sendInquiryEmail).not.toHaveBeenCalled();
  });

  it('내부 메모도 CRLF 줄바꿈을 LF로 세고 저장한다', async () => {
    const lines = Array.from({ length: 200 }, () => '내부 확인 메모임');
    const state = await addInquiryInternalNoteAction({}, answerForm(lines.join('\r\n')));
    expect(state.errors).toBeUndefined();
    expect(mocks.rpc).toHaveBeenCalledWith('admin_add_inquiry_internal_note', {
      target_inquiry_id: INQUIRY_ID, target_body: lines.join('\n'),
    });
  });
});
