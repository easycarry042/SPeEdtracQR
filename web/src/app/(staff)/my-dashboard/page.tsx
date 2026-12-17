import type { Metadata } from 'next';
import { db, id } from '@/lib/db';
import { requireActor } from '@/lib/auth/actor';
import { AuthenticatedPage } from '@/components/shell/authenticated-page';
import { DocumentStatus, activeValues } from '@/lib/domain/document-status';
import { canViewUnclaimedQueue, citizenFacing, documentScope } from '@/lib/domain/scope';
import { REVIEW_SELECT, collection } from '@/lib/domain/request-review';
import { completedCount } from '@/lib/domain/completed-history';
import { atRisk } from '@/lib/domain/sla-watch';
import { incomingFor } from '@/lib/domain/quarantine';
import { StaffQueues } from './queues';
import { AtRiskStrip } from './at-risk-strip';

export const metadata: Metadata = { title: 'Requests' };

/**
 * The staff cockpit: the requests assigned to this person.
 *
 * At-risk work lives HERE, not on the supervisor desk — the supervisor assigns,
 * the staff member advances, so the warning belongs to whoever can act on it.
 */
export default async function StaffDashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; open?: string }>;
}) {
  const actor = await requireActor();
  const { tab, open } = await searchParams;

  const mine = {
    deleted_at: null,
    ...citizenFacing,
    assigned_to: id(actor.id),
  } as const;

  const deptFilter = actor.can('view all documents')
    ? {}
    : actor.departmentId !== null
      ? { department_id: id(actor.departmentId) }
      : { department_id: { lt: 0 } };

  const poolDeptFilter = actor.can('view all documents')
    ? {}
    : actor.departmentId !== null
      ? canViewUnclaimedQueue(actor)
        ? { OR: [{ department_id: id(actor.departmentId) }, { department_id: null }] }
        : { department_id: id(actor.departmentId) }
      : { department_id: { lt: 0 } };

  const handlerLinks = await db.request_type_handlers.findMany({
    where: { user_id: id(actor.id) },
    select: { requestType: { select: { name: true } } },
  });
  const handledTypeNames = handlerLinks.map((link) => link.requestType.name);

  const [openRows, triageRows, activeRows, departmentRows, completedTotal, incoming] = await Promise.all([
    // Department Pool ("Available Pool"): unassigned requests in staff's department
    db.documents.findMany({
      where: {
        deleted_at: null,
        ...citizenFacing,
        assigned_to: null,
        ...poolDeptFilter,
        status: { in: [DocumentStatus.Pending, DocumentStatus.InProgress] },
      },
      orderBy: { created_at: 'desc' },
      select: REVIEW_SELECT,
      take: 100,
    }),

    // Assigned to this person — OR routed to any request type they are a usual handler of — and not yet accepted.
    db.documents.findMany({
      where: {
        deleted_at: null,
        ...citizenFacing,
        ...deptFilter,
        accepted_at: null,
        status: { in: [DocumentStatus.Pending, DocumentStatus.InProgress] },
        OR: [
          { assigned_to: id(actor.id) },
          ...(handledTypeNames.length > 0
            ? [{ assigned_to: { not: null }, document_type: { in: handledTypeNames } }]
            : []),
        ],
      },
      orderBy: [{ assigned_at: 'desc' }, { created_at: 'desc' }],
      select: REVIEW_SELECT,
    }),

    db.documents.findMany({
      where: { ...mine, accepted_at: { not: null }, status: { in: activeValues() } },
      orderBy: { status_changed_at: 'desc' },
      select: REVIEW_SELECT,
      take: 200,
    }),

    // All active requests in this staff member's department so everyone can see
    // status, progress, and pick up unassigned/unaccepted requests.
    db.documents.findMany({
      where: {
        deleted_at: null,
        ...citizenFacing,
        ...deptFilter,
        status: { in: activeValues() },
      },
      orderBy: [{ status_changed_at: 'desc' }, { created_at: 'desc' }],
      select: REVIEW_SELECT,
      take: 200,
    }),

    // The whole history, paged by the Completed tab itself; only the count here.
    completedCount(actor),

    // Held for checking; in none of the queues above.
    incomingFor(actor),
  ]);

  const [openRequests, triage, active, departmentRequests] = await Promise.all([
    collection(openRows, actor),
    collection(triageRows, actor),
    collection(activeRows, actor),
    collection(departmentRows, actor),
  ]);

  const openTracking = open ? open.trim().toUpperCase() : null;
  let initialOpen = openTracking
    ? [...openRequests, ...triage, ...active, ...departmentRequests].find(
        (row) => row.trackingNumber === openTracking,
      ) ?? null
    : null;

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

  // Requests sent back by the supervisor for revision
  const returned = active.filter(
    (row) =>
      (Boolean(row.supervisorNotes) && row.status === DocumentStatus.InProgress) ||
      row.status === DocumentStatus.Returned,
  );

  // Worst first — the order a queue should be worked in.
  const pressing = atRisk(
    activeRows.map((row) => ({
      id: Number(row.id),
      trackingNumber: row.tracking_number,
      documentType: row.document_type,
      status: row.status,
      status_changed_at: row.status_changed_at,
      updated_at: row.updated_at,
      created_at: row.created_at,
    })),
  );

  const normalizedTab = tab === 'open' ? 'pool' : tab;
  const activeTab =
    normalizedTab === 'pool' ||
    normalizedTab === 'active' ||
    normalizedTab === 'department' ||
    normalizedTab === 'returned' ||
    normalizedTab === 'triage' ||
    normalizedTab === 'incoming' ||
    normalizedTab === 'completed'
      ? normalizedTab
      : returned.length > 0
        ? 'returned'
        : active.length > 0 || triage.length > 0
          ? 'active'
          : openRequests.length > 0
            ? 'pool'
            : departmentRequests.length > 0
              ? 'department'
              : 'pool';

  return (
    <AuthenticatedPage title="Requests">
      {pressing.length > 0 ? <AtRiskStrip rows={pressing} /> : null}

      <StaffQueues
        incoming={incoming}
        openRequests={openRequests}
        triage={triage}
        active={active}
        departmentRequests={departmentRequests}
        returned={returned}
        completedCount={completedTotal}
        activeTab={activeTab as 'pool' | 'active' | 'department' | 'returned' | 'triage' | 'completed' | 'incoming'}
        openTracking={openTracking}
        initialOpen={initialOpen}
      />
    </AuthenticatedPage>
  );
}
