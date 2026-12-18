import { NextResponse } from 'next/server';
import { db, id } from '@/lib/db';
import { currentActor } from '@/lib/auth/actor';
import { readPrivate } from '@/lib/storage';

/**
 * A review level's frozen e-signature on one hop of an internal request, served
 * to signed-in staff for the audit view — the same rule as a hop's own
 * signature (`/request-steps/[requestStep]/signature`).
 *
 * The file is the copy taken when the level signed, so re-registering a
 * signature later never rewrites a past review.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ review: string }> },
) {
  const actor = await currentActor();

  if (!actor) {
    return new NextResponse('Forbidden', { status: 403 });
  }

  const { review } = await params;
  const reviewId = Number(review);

  if (!Number.isInteger(reviewId) || reviewId <= 0) {
    return new NextResponse('Not found', { status: 404 });
  }

  const row = await db.request_step_reviews.findFirst({
    where: { id: id(reviewId) },
    select: { signature_path: true },
  });

  const bytes = row?.signature_path ? await readPrivate(row.signature_path) : null;

  if (!bytes) {
    return new NextResponse('Not found', { status: 404 });
  }

  return new NextResponse(new Uint8Array(bytes), {
    headers: { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' },
  });
}
