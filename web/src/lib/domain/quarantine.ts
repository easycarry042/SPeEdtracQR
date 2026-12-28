import type { Prisma } from '@prisma/client';
import { db, id, toId } from '@/lib/db';
import type { Actor } from '@/lib/auth/actor';
import { logOnDocument } from '@/lib/activity';
import { BOOKING_STATUS } from '@/lib/domain/lending';
import { assignOnArrival } from '@/lib/domain/assign-on-arrival';
import { announceNewRequest } from '@/lib/domain/new-request-notice';
import { ORIGIN_INTERNAL, canViewUnclaimedQueue } from '@/lib/domain/scope';
import { ActionError } from '@/lib/domain/status-actions';
import { requestNotAcceptedMail } from '@/lib/mail/request-not-accepted';
import { queueMail } from '@/lib/mail/send';
import { formatNaive, now } from '@/lib/time';

/**
 * "Incoming / Unverified": citizen requests set aside for a person to look at
 * before they enter the office's queues. Today that is a possible duplicate the
 * citizen chose to file anyway.
 *
 * A held request is in no queue, count or report, holds no venue, and cannot be
 * claimed, assigned or denied. Staff either accept it (it goes to its usual
 * handler as if just filed) or reject it (it is soft-deleted, so it never counts as Denied).
 */
export const MAX_AT_ONCE = 100;

export type IncomingRow = {
  id: number;
  trackingNumber: string;
  documentType: string;
  citizenName: string | null;
  citizenEmail: string | null;
  purpose: string | null;
  reason: string | null;
  submittedOn: string;
  files: Array<{ id: number; label: string }>;
};

function heldFor(actor: Actor): Prisma.documentsWhereInput {
  return {
    deleted_at: null,
    origin: { not: ORIGIN_INTERNAL },
    quarantined_at: { not: null },
    // Org-wide people see every office's; anyone else their own and the unrouted.
    ...(actor.can('manage system')
      ? {}
      : {
          OR: [
            ...(actor.departmentId === null ? [] : [{ department_id: id(actor.departmentId) }]),
            { department_id: null },
          ],
        }),
  };
}

export async function incomingFor(actor: Actor): Promise<IncomingRow[]> {
  if (!canViewUnclaimedQueue(actor)) {
    return [];
  }

  const rows = await db.documents.findMany({
    where: heldFor(actor),
    orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
    take: MAX_AT_ONCE,
    select: {
      id: true,
      tracking_number: true,
      document_type: true,
      citizen_name: true,
      citizen_email: true,
      purpose: true,
      quarantine_reason: true,
      created_at: true,
      document_requirements: {
        where: { uploaded_file_path: { not: null } },
        select: { id: true, label: true },
      },
    },
  });

  return rows.map((row) => ({
    id: toId(row.id),
    trackingNumber: row.tracking_number,
    documentType: row.document_type,
    citizenName: row.citizen_name,
    citizenEmail: row.citizen_email,
    purpose: row.purpose,
    reason: row.quarantine_reason,
    submittedOn: row.created_at ? formatNaive(row.created_at, 'M j, Y g:i A') : '',
    files: row.document_requirements.map((file) => ({ id: toId(file.id), label: file.label })),
  }));
}

/** The chosen requests this person may decide on; anything else is skipped. */
async function chosen(actor: Actor, ids: number[]) {
  if (!canViewUnclaimedQueue(actor)) {
    throw new ActionError('This action is unauthorized.', 403);
  }

  if (ids.length === 0 || ids.length > MAX_AT_ONCE) {
    throw new ActionError(`Choose between 1 and ${MAX_AT_ONCE} requests.`);
  }

  const rows = await db.documents.findMany({
    where: { ...heldFor(actor), id: { in: ids.map((value) => id(value)) } },
    select: {
      id: true,
      tracking_number: true,
      document_type: true,
      citizen_name: true,
      citizen_email: true,
      department_id: true,
    },
  });

  if (rows.length === 0) {
    throw new ActionError('Those requests were already decided.');
  }

  return rows;
}

const counted = (count: number): string => `${count} request${count === 1 ? '' : 's'}`;

/** Let the chosen requests into the office's Pending queue. */
export async function acceptIncoming(actor: Actor, ids: number[]): Promise<{ message: string }> {
  let done = 0;

  for (const row of await chosen(actor, ids)) {
    // The time limits start now: the office could not work on it until now.
    const { count } = await db.documents.updateMany({
      where: { id: row.id, deleted_at: null, quarantined_at: { not: null } },
      data: { quarantined_at: null, status_changed_at: now(), updated_at: now() },
    });

    if (count === 0) {
      continue; // a colleague decided it a moment ago
    }

    done += 1;
    await logOnDocument(toId(row.id), 'Accepted from Incoming / Unverified', actor.id);
    await announceNewRequest({
      trackingNumber: row.tracking_number,
      documentType: row.document_type,
      citizenName: row.citizen_name,
      departmentId: row.department_id === null ? null : toId(row.department_id),
      held: false,
      assignee: await assignOnArrival(toId(row.id), row.document_type),
    });
  }

  return { message: `${counted(done)} moved to Pending.` };
}

/** Remove the chosen requests without them ever counting in a report. */
export async function rejectIncoming(actor: Actor, ids: number[]): Promise<{ message: string }> {
  let done = 0;

  for (const row of await chosen(actor, ids)) {
    const { count } = await db.documents.updateMany({
      where: { id: row.id, deleted_at: null, quarantined_at: { not: null } },
      data: { deleted_at: now(), updated_at: now() },
    });

    if (count === 0) {
      continue;
    }

    done += 1;
    await db.bookings.updateMany({
      where: { document_id: row.id, status: BOOKING_STATUS.Pending },
      data: { status: BOOKING_STATUS.Cancelled, updated_at: now() },
    });
    await logOnDocument(toId(row.id), 'Rejected from Incoming / Unverified', actor.id);

    if (row.citizen_email) {
      queueMail(
        requestNotAcceptedMail({
          to: row.citizen_email,
          trackingNumber: row.tracking_number,
          citizenName: row.citizen_name,
          documentType: row.document_type,
        }),
      );
    }
  }

  return { message: `${counted(done)} rejected.` };
}
