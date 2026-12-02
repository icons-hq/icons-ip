'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { startClaimInquiryAction } from '@/app/admin/claim-inquiry-actions';
import { CLAIM_INQUIRY_BODY_MAX, CLAIM_INQUIRY_BODY_MESSAGE, normalizeClaimInquiryBody, type ClaimInquirySent } from '@/lib/admin/claim-inquiry';
import { Button } from '@/components/admin/kit/ui/button';
import { Label } from '@/components/admin/kit/ui/label';
import { Textarea } from '@/components/admin/kit/ui/textarea';
import { useAdminLeaveGuard } from '@/components/admin/useAdminLeaveGuard';

/*
 * 반품·교환 요청 상세의 고객 연락(2026-12-02 MD 요청). 요청한 고객의 1:1 문의를 새로 열어 운영자 글을 첫 메시지로 보낸다 —
 * 고객은 알림·메일을 받고 같은 문의에 답장하며, 이어지는 대화는 상담 화면에서 본다. 보낸 기록은 아래 타임라인에 남는다.
 * 같은 내용으로 다시 누르면 같은 작업 번호라 두 번 보내지지 않는다. 내용을 고치면 새 작업 번호로 보낸다.
 * 라우터·이탈 경고는 글을 쓰는 칸을 연 뒤에만 쓴다(닫힌 버튼은 서버 렌더에서도 그린다).
 */
const PLACEHOLDER = '예: 회수한 상품을 확인했는데 하자가 확인되지 않았어요. 상품은 다시 보내드리고 왕복 배송비 6,000원을 청구할 예정이에요. 문제가 있던 부분의 사진이 있으면 이 문의에 보내주세요.';
const UNKNOWN_RESULT = '보냈는지 확인하지 못했습니다. 같은 내용으로 다시 눌러주세요. 이미 보냈다면 두 번 보내지지 않습니다.';

export function ClaimCustomerInquiry({ claimId }: { claimId: string }) {
  const [open, setOpen] = useState(false);
  const [sent, setSent] = useState<ClaimInquirySent | null>(null);
  return <section aria-label="고객에게 연락" className="flex min-w-0 flex-col items-start gap-2 border-t pt-3" data-claim-customer-inquiry="">
    {sent ? <p className="text-sm" role="status" data-claim-inquiry-sent="">
      문의 #{sent.reference}로 보냈어요{sent.emailSent ? '' : ' (알림은 보냈지만 메일은 보내지 못했어요)'}.{' '}
      <Link className="font-medium text-primary underline-offset-4 hover:underline" href={`/admin/cs/inquiries/${sent.inquiryId}`}>대화 열기</Link>
    </p> : null}
    {open
      ? <ClaimCustomerInquiryForm claimId={claimId} onClose={() => setOpen(false)} onSent={(result) => { setSent(result); setOpen(false); }} />
      : <Button onClick={() => { setOpen(true); setSent(null); }} size="sm" variant="outline">고객에게 문의 보내기</Button>}
  </section>;
}

function ClaimCustomerInquiryForm({ claimId, onClose, onSent }: { claimId: string; onClose: () => void; onSent: (sent: ClaimInquirySent) => void }) {
  const router = useRouter();
  const [body, setBody] = useState('');
  const [operationId, setOperationId] = useState(() => crypto.randomUUID());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fieldId = `claim-inquiry-body-${claimId}`;
  useAdminLeaveGuard({ dirty: body.trim().length > 0, message: '고객에게 보낼 글이 사라집니다. 화면을 나갈까요?' });

  async function send() {
    if (pending) return;
    if (!normalizeClaimInquiryBody(body)) { setError(CLAIM_INQUIRY_BODY_MESSAGE); return; }
    setPending(true); setError(null);
    const result = await startClaimInquiryAction({ claimId, body, operationId }).catch(() => ({ error: UNKNOWN_RESULT, uncertain: true }));
    setPending(false);
    if ('sent' in result) {
      onSent(result.sent);
      router.refresh();
      return;
    }
    setError(result.error);
  }

  return <div className="flex w-full min-w-0 flex-col gap-1.5">
    <Label htmlFor={fieldId}>고객에게 보낼 내용</Label>
    <Textarea aria-describedby={`${fieldId}-hint`} aria-invalid={error ? true : undefined} disabled={pending} id={fieldId} maxLength={CLAIM_INQUIRY_BODY_MAX}
      onChange={event => { setBody(event.target.value); setError(null); setOperationId(crypto.randomUUID()); }} placeholder={PLACEHOLDER} rows={4} value={body} />
    <small className="text-xs text-muted-foreground" id={`${fieldId}-hint`}>요청한 고객의 1:1 문의로 보내고 알림·메일이 가요. 고객 답장은 상담 화면에 올라와요.</small>
    {error ? <p className="text-sm text-destructive" role="alert">{error}</p> : null}
    <div className="flex flex-wrap gap-2">
      <Button disabled={pending} onClick={() => { void send(); }} size="sm">{pending ? '보내는 중…' : '고객에게 보내기'}</Button>
      <Button disabled={pending} onClick={onClose} size="sm" variant="outline">닫기</Button>
    </div>
  </div>;
}
