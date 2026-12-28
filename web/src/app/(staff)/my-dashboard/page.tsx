import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import type { Prisma } from '@prisma/client';
import { db, id } from '@/lib/db';
import { requireActor } from '@/lib/auth/actor';
import { AuthenticatedPage } from '@/components/shell/authenticated-page';
import { DocumentStatus, activeValues } from '@/lib/domain/document-status';
import { citizenFacing, documentScope, staffOfficeScope } from '@/lib/domain/scope';
import { REVIEW_SELECT, collection } from '@/lib/domain/request-review';
import { incomingFor } from '@/lib/domain/quarantine';
import { queueOf, viewFrom } from '@/lib/domain/staff-queue';
import { routes } from '@/lib/routes';
import { now, toDateString } from '@/lib/time';
import { StaffQueues } from './queues';

export const metadata: Metadata = { title: 'Dashboard' };

/** Colleagues' and unassigned requests loaded at once; a person's own are never cut. */
const MAX_OFFICE_ROWS = 500;

/**
 * The staff cockpit: the office's open citizen requests as Pending, Ongoing and
 * Returned for Revisions, for everyone or only those assigned to this person.
 */
export default async function StaffDashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; open?: string; mine?: string }>;
}) {
  const actor = await requireActor();
  const { tab, open, mine } = await searchParams;

  // Finished work moved to History; older links may still ask for the tab.
  if (tab === 'completed') {
    redirect(routes.history({ tab: 'citizen' }));
  }

  const openCitizenRequests = {
    deleted_at: null,
    ...citizenFacing,
    status: { in: activeValues() },
  } satisfies Prisma.documentsWhereInput;

  const [mineRows, officeRows, incoming] = await Promise.all([
    db.documents.findMany({
      where: { ...openCitizenRequests, assigned_to: id(actor.id) },
      select: REVIEW_SELECT,
    }),

    db.documents.findMany({
      where: {
        AND: [
          openCitizenRequests,
          staffOfficeScope(actor),
          { OR: [{ assigned_to: null }, { assigned_to: { not: id(actor.id) } }] },
        ],
      },
      orderBy: { created_at: 'asc' },
      select: REVIEW_SELECT,
      take: MAX_OFFICE_ROWS,
    }),

    // Held for checking; in none of the queues.
    incomingFor(actor),
  ]);

  // Longest waiting first; a new request joins the bottom.
  const documents = [...mineRows, ...officeRows].sort(
    (a, b) => (a.created_at?.getTime() ?? 0) - (b.created_at?.getTime() ?? 0) || Number(a.id - b.id),
  );
  const rows = await collection(documents, actor);

  const today = toDateString(now());
  const isToday = (date: Date | null): boolean => date !== null && toDateString(date) === today;
  const summary = {
    overdue: rows.filter((row) => row.overSla !== null).length,
    newToday: rows.filter((row, index) => queueOf(row) === 'pending' && isToday(documents[index].created_at)).length,
    returnedToday: rows.filter(
      (row, index) => queueOf(row) === 'returned' && isToday(documents[index].status_changed_at),
    ).length,
  };

  const openTracking = open ? open.trim().toUpperCase() : null;
  const listed = openTracking ? rows.find((row) => row.trackingNumber === openTracking) : undefined;
  let initialOpen = listed ?? null;

  if (openTracking && !initialOpen) {
    const deepDoc = await db.documents.findFirst({
      where: {
        tracking_number: openTracking,
        deleted_at: null,
        ...citizenFacing,
        OR: [documentScope(actor), { status: DocumentStatus.Completed }],
      },
      select: REVIEW_SELECT,
    });

    if (deepDoc) {
      [initialOpen] = await collection([deepDoc], actor);
    }
  }

  // A link to one request shows the tab it is in now, whatever tab it named.
  const view = listed ? queueOf(listed) : (viewFrom(tab) ?? 'pending');

  return (
    <AuthenticatedPage title="Dashboard">
      <StaffQueues
        rows={rows}
        incoming={incoming}
        summary={summary}
        activeView={view}
        mineOnly={mine === '1'}
        openTracking={openTracking}
        initialOpen={initialOpen}
      />
    </AuthenticatedPage>
  );
}
