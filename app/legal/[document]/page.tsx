import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getBusinessInfo } from '@/lib/legal/business-info.server';
import { LegalDocumentScreen } from '@/components/screens/LegalDocument';
import { LEGAL_DOCUMENT_SLUGS } from '@/lib/legal/documents';
import { getPublishedLegalDocument } from '@/lib/legal/expanded-alimtalk-privacy';

export const dynamic = 'force-dynamic';

type PageProps = { params: Promise<{ document: string }> };

export function generateStaticParams() {
  return LEGAL_DOCUMENT_SLUGS.map((document) => ({ document }));
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { document } = await params;
  const legal = getPublishedLegalDocument(document);
  return legal ? { title: `${legal.title} — 엑스스퀘어`, description: legal.summary } : { title: '엑스스퀘어' };
}

export default async function Page({ params }: PageProps) {
  const { document } = await params;
  const legal = getPublishedLegalDocument(document, await getBusinessInfo());
  if (!legal) notFound();

  return <LegalDocumentScreen document={legal} />;
}
