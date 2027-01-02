import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { AuthenticatedPage } from '@/components/shell/authenticated-page';
import { FiledConfirmation } from '@/components/internal/filed-confirmation';
import { requireActor } from '@/lib/auth/actor';
import { internalRequestDetail } from '@/lib/domain/internal-request';

export const metadata: Metadata = { title: 'Internal Request Filed' };

export const dynamic = 'force-dynamic';

/**
 * The confirmation screen right after filing: the QR to paste on the folder,
 * the tracking number, and the chain so far.
 *
 * Port of `InternalRequestController@created`. A soft copy has nothing to print
 * or carry — it is already with the person named to receive it — so that page
 * says so instead of offering a sticker.
 */
export default async function InternalRequestCreatedPage({
  params,
}: {
  params: Promise<{ document: string }>;
}) {
  const actor = await requireActor();
  const { document } = await params;
  const documentId = Number(document);

  if (!Number.isInteger(documentId) || documentId <= 0) {
    notFound();
  }

  const detail = await internalRequestDetail(documentId, actor);

  if (!detail) {
    notFound();
  }

  return (
    <AuthenticatedPage title="Internal Request Filed">
      <FiledConfirmation detail={detail} />
    </AuthenticatedPage>
  );
}
