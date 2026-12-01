'use client';

import Link from 'next/link';
import { useActionState, useState } from 'react';
import { createInquiryAction, type InquiryActionState } from '@/app/my/inquiries/actions';
import { FaqSuggestions } from '@/components/screens/FaqSuggestions';
import { MypageShell } from '@/components/wc/MypageShell';
import { WcButton } from '@/components/wc/WcButton';
import {
  INQUIRY_CATEGORIES,
  INQUIRY_CATEGORY_LABELS,
  INQUIRY_IMAGE_ACCEPT,
  MAX_INQUIRY_BODY_LENGTH,
  MAX_INQUIRY_IMAGES,
  MAX_INQUIRY_TITLE_LENGTH,
  RESTRICTED_MEMBER_INQUIRY_CATEGORY,
  type InquiryCategory,
} from '@/lib/inquiries';
import { PHOTO_PREPARING_MESSAGE, PHOTO_UPLOAD_HINT } from '@/lib/photo-upload';
import { usePhotoUploadField } from '@/lib/photo-upload.client';

/* 문의 접수 폼(#253).
 *
 * 진입점(주문 상세·굿즈 상세)이 연결 대상을 실어 보내면 그 값을 미리 채우고, 해제할 수
 * 있게 둔다. 해제 자체가 필요한 이유는 "이 주문에서 출발했지만 묻고 싶은 건 다른 것"이
 * 흔하기 때문이다 — 연결을 강제하면 운영자가 엉뚱한 컨텍스트를 보고 답한다. */

const EMPTY_STATE: InquiryActionState = {};

function FieldError({ children }: { children?: string }) {
  if (!children) return null;
  return (
    <span className="wc-auth__error" role="alert">{children}</span>
  );
}

export interface InquiryComposerLink {
  orderId: string | null;
  orderLabel: string | null;
  goodId: string | null;
  goodName: string | null;
}

export function InquiryComposer({
  defaultCategory,
  link,
  restricted = false,
}: {
  defaultCategory: InquiryCategory;
  link: InquiryComposerLink;
  /** 정지·온보딩 미완료 회원: 계정 문의만 쓴다(유형 고정·첨부와 주문·굿즈 연결 없음, 원장 CUS-035). */
  restricted?: boolean;
}) {
  const [state, action, pending] = useActionState(createInquiryAction, EMPTY_STATE);
  const [title, setTitle] = useState('');
  const [keepOrder, setKeepOrder] = useState(Boolean(link.orderId));
  const [keepGood, setKeepGood] = useState(Boolean(link.goodId));
  /* 사진은 고르는 순간 줄이고, 합계가 서버 액션 본문 한도를 넘으면 제출 전에 막는다 — 막힌 제출은 서버 액션을 부르지 않아 쓰던 글이 남는다. */
  const photos = usePhotoUploadField({ maxCount: MAX_INQUIRY_IMAGES });

  return (
    <MypageShell active="/my/inquiries">
      <div className="wc-mypage__headbar">
        <h1 className="wc-mypage__headbar-title">문의하기</h1>
        <Link className="wc-mypage__headbar-link" href="/my/inquiries">1:1 문의</Link>
      </div>
      <p className="wc-mypage__lede">영업일 기준 24시간 안에 첫 답변을 드립니다.</p>

      <FaqSuggestions title={title} />

      {restricted ? (
        <p className="wc-mypage__notice" role="note">
          정지됐거나 가입 절차를 마치지 않은 계정은 계정 문의(회원 탈퇴 요청 등)만 보낼 수 있어요. 탈퇴를 원하면 제목이나 내용에
          탈퇴를 요청한다고 적어주세요.
        </p>
      ) : null}

      <form action={action} className="wc-mypage__form" {...photos.formProps}>
        {!restricted && keepOrder && link.orderId ? (
          <input name="orderId" type="hidden" value={link.orderId} />
        ) : null}
        {!restricted && keepGood && link.goodId ? (
          <input name="goodId" type="hidden" value={link.goodId} />
        ) : null}

        {restricted ? (
          <div className="wc-mypage__field">
            <span className="wc-mypage__field-title">문의 유형</span>
            <input name="category" type="hidden" value={RESTRICTED_MEMBER_INQUIRY_CATEGORY} />
            <span>{INQUIRY_CATEGORY_LABELS[RESTRICTED_MEMBER_INQUIRY_CATEGORY]}</span>
          </div>
        ) : (
          <label className="wc-mypage__field">
            문의 유형
            <select defaultValue={defaultCategory} name="category">
              {INQUIRY_CATEGORIES.map((category) => (
                <option key={category.id} value={category.id}>{category.label}</option>
              ))}
            </select>
            <FieldError>{state.errors?.category}</FieldError>
          </label>
        )}

        <label className="wc-mypage__field">
          제목
          <input
            maxLength={MAX_INQUIRY_TITLE_LENGTH}
            name="title"
            onChange={(event) => setTitle(event.target.value)}
            placeholder="무엇을 도와드릴까요?"
            type="text"
          />
          <FieldError>{state.errors?.title}</FieldError>
        </label>

        <label className="wc-mypage__field">
          문의 내용
          <textarea
            maxLength={MAX_INQUIRY_BODY_LENGTH}
            name="body"
            placeholder="상황을 자세히 적어주시면 더 빠르게 도와드릴 수 있습니다."
            rows={8}
          />
          <FieldError>{state.errors?.body}</FieldError>
        </label>

        {!restricted && (link.orderId || link.goodId) ? (
          <div className="wc-mypage__field">
            <span className="wc-mypage__field-title">연결된 정보</span>
            {link.orderId ? (
              <label className="wc-mypage__check">
                <input
                  checked={keepOrder}
                  onChange={(event) => setKeepOrder(event.target.checked)}
                  type="checkbox"
                />
                <span>
                  주문 <strong>{link.orderLabel}</strong> 정보를 함께 전달
                </span>
              </label>
            ) : null}
            {link.goodId ? (
              <label className="wc-mypage__check">
                <input
                  checked={keepGood}
                  onChange={(event) => setKeepGood(event.target.checked)}
                  type="checkbox"
                />
                <span>
                  상품 <strong>{link.goodName ?? link.goodId}</strong> 정보를 함께 전달
                </span>
              </label>
            ) : null}
          </div>
        ) : null}

        {restricted ? null : (
          <label className="wc-mypage__field">
            <span className="wc-mypage__field-title">
              이미지 첨부 <small>선택 · 최대 {MAX_INQUIRY_IMAGES}장</small>
            </span>
            <input accept={INQUIRY_IMAGE_ACCEPT} multiple name="images" type="file" {...photos.inputProps} />
            <small className="wc-mypage__hint" role={photos.preparing ? 'status' : undefined}>
              {photos.preparing ? PHOTO_PREPARING_MESSAGE : PHOTO_UPLOAD_HINT}
            </small>
            <FieldError>{photos.error ?? state.errors?.images}</FieldError>
          </label>
        )}

        <FieldError>{state.errors?.form}</FieldError>

        <div className="wc-mypage__form-actions">
          <WcButton href="/my/inquiries">취소</WcButton>
          <WcButton disabled={pending || photos.preparing} type="submit" variant="primary">
            {pending ? '접수 중' : '문의 접수'}
          </WcButton>
        </div>
      </form>

      <p className="wc-mypage__note">
        취소·반품·교환을 실제로 접수하려면 주문 상세의 주문 취소·반품·교환 신청을 이용해주세요.
        이 화면은 질문과 답변을 주고받는 곳이라 접수 자체를 대신하지 않습니다.
      </p>
    </MypageShell>
  );
}
