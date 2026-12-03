import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { AouadExperience } from '@/components/online-popup/aouad/AouadExperience';
import { canViewAouadPopup } from '@/lib/aouad-popup.server';

export const dynamic = 'force-dynamic';

const ROBOTS = { index: false, follow: false } as const;

/* 비공개인 동안 권한이 없는 요청은 404 본문을 받는데, 정적 metadata 로 두면 그 404 의 탭 제목·설명에 캠페인 이름이 그대로
   실렸다. 같은 서버 게이트로 제목·설명을 가린다(getCurrentAdminAuthState 는 요청 단위 cache 라 페이지와 한 번만 읽는다). */
export async function generateMetadata(): Promise<Metadata> {
  if (!(await canViewAouadPopup())) return { robots: ROBOTS };
  return {
    title: '지금 우리 학교는 — 온라인 팝업 프레젠테이션 | 엑스스퀘어',
    description: '효산고의 세계를 탐험하는 지금 우리 학교는 온라인 팝업 프레젠테이션.',
    robots: ROBOTS,
  };
}

export default async function Page() {
  if (!(await canViewAouadPopup())) notFound();
  return <AouadExperience />;
}
