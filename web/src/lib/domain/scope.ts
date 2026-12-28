import type { Prisma } from '@prisma/client';
import { id } from '@/lib/db';
import type { Actor } from '@/lib/auth/actor';
import { ROLE_SUPERVISOR, ROLE_SUPER_ADMIN } from '@/lib/auth/rbac';

/** Citizen-facing ticket (guest/staff created) — the original flow. */
export const ORIGIN_EXTERNAL = 'external';

/** Dept-to-dept request (supervisor created) travelling an endorsement chain. */
export const ORIGIN_INTERNAL = 'internal';

/**
 * Citizen requests only. Origin is the one line between the two kinds.
 *
 * Laravel also tolerated a NULL origin for rows predating the column; the
 * column is NOT NULL with a default in the live schema, so that branch is
 * unreachable and is left out here.
 *
 * A request held in "Incoming / Unverified" (`quarantine.ts`) is left out too:
 * until staff accept it, it belongs in no queue, count or report.
 */
export const citizenFacing: Prisma.documentsWhereInput = {
  origin: { not: ORIGIN_INTERNAL },
  quarantined_at: null,
};

/** Office-to-office requests only. */
export const internalOnly: Prisma.documentsWhereInput = {
  origin: ORIGIN_INTERNAL,
};

/**
 * Internal requests one office has a hand in: filed by it, or routed through it
 * at any hop. An internal request has no `department_id` of its own, so this —
 * not `department_id` — is what "this office's" means.
 */
export function involvingOffice(departmentId: number): Prisma.documentsWhereInput {
  return {
    origin: ORIGIN_INTERNAL,
    OR: [
      { requesting_department_id: id(departmentId) },
      { request_steps: { some: { department_id: id(departmentId) } } },
    ],
  };
}

/** Port of `AssignmentScope::canViewAll`. */
export function canViewAll(actor: Actor | null): boolean {
  if (!actor) {
    return false;
  }

  return actor.can('manage system') || actor.hasRole(ROLE_SUPER_ADMIN) || actor.hasRole(ROLE_SUPERVISOR);
}

export function canViewUnclaimedQueue(actor: Actor | null): boolean {
  if (!actor) {
    return false;
  }

  return canViewAll(actor) || actor.can('accept documents');
}

/**
 * The citizen requests a staff member's dashboard lists besides their own: the
 * office's, plus unclaimed ones that reached no office.
 */
export function staffOfficeScope(actor: Actor): Prisma.documentsWhereInput {
  if (actor.can('view all documents')) {
    return {};
  }

  if (actor.departmentId === null) {
    return MATCH_NOTHING;
  }

  return {
    OR: [
      { department_id: id(actor.departmentId) },
      ...(canViewUnclaimedQueue(actor) ? [{ department_id: null, assigned_to: null }] : []),
    ],
  };
}

/** A `where` fragment that matches nothing — the guest case. */
const MATCH_NOTHING: Prisma.documentsWhereInput = { id: { lt: 0 } };

/**
 * Which documents this user may read (port of
 * `AssignmentScope::applyDocumentScope`). Compose it into a query with
 * `AND: [documentScope(actor), ...]`.
 */
export function documentScope(actor: Actor | null): Prisma.documentsWhereInput {
  if (!actor) {
    return MATCH_NOTHING;
  }

  // Org-wide means org-wide: only a super admin reads every office's work.
  // `canViewAll()` is deliberately NOT used here — it answers "may this user see
  // documents they were not assigned", which a supervisor may, and returning an
  // unscoped query for them leaked every other office's documents into their
  // Look Up, History and Reports.
  if (actor.can('manage system')) {
    return {};
  }

  if (actor.hasRole(ROLE_SUPERVISOR) && actor.departmentId === null) {
    // A supervisor who heads no particular office is not scoped to one; scoping
    // them to nothing would blank out their History and Reports instead.
    return {};
  }

  if (actor.departmentId !== null) {
    const departmentId = id(actor.departmentId);

    return {
      OR: [
        { department_id: departmentId },
        { assigned_to: id(actor.id) },
        { created_by: id(actor.id) },
        // Unrouted citizen intake is every triager's and department staff's to pick up.
        ...(actor.hasRole(ROLE_SUPERVISOR) || canViewUnclaimedQueue(actor)
          ? [{ department_id: null, origin: { not: ORIGIN_INTERNAL } }]
          : []),
        // Internal requests carry no department_id, so "this office's" means
        // filed by it or passed through it — not simply "has no office".
        {
          origin: ORIGIN_INTERNAL,
          OR: [
            { requesting_department_id: departmentId },
            { request_steps: { some: { department_id: departmentId } } },
          ],
        },
      ],
    };
  }

  return {
    OR: [{ assigned_to: id(actor.id) }, { created_by: id(actor.id) }],
  };
}

/**
 * Enforces the Guest → Supervisor → Staff flow: a supervisor may only assign a
 * ticket to staff in their OWN office. Super admins are org-wide.
 */
export function canAssignWithinDepartment(
  actor: Actor,
  assignee: { department_id: number | null },
): boolean {
  if (actor.can('manage system')) {
    return true;
  }

  return actor.departmentId !== null && assignee.department_id === actor.departmentId;
}

/**
 * Who may EDIT a document's details. Stricter than view access: supervisors and
 * admins may correct any record, but a staff member may only edit the ticket
 * currently assigned to them — never unclaimed or others' tickets.
 */
export function canEditDocument(
  document: { assigned_to: number | null },
  actor: Actor | null,
): boolean {
  if (!actor) {
    return false;
  }

  return canViewAll(actor) || document.assigned_to === actor.id;
}

export type DocumentAccessSubject = {
  created_by: number | null;
  assigned_to: number | null;
  origin?: string | null;
  department_id?: number | null;
  requesting_department_id?: number | null;
  involved_department_ids?: number[];
  accepted_at?: Date | null;
  handler_user_ids?: number[];
};

type RawDocumentAccessRow = {
  created_by: bigint | number | null;
  assigned_to: bigint | number | null;
  origin?: string | null;
  department_id?: bigint | number | null;
  requesting_department_id?: bigint | number | null;
  accepted_at?: Date | null;
  request_steps?: Array<{ department_id: bigint | number | null }>;
};

const toOptionalId = (value: bigint | number | null | undefined): number | null =>
  value === null || value === undefined ? null : Number(value);

/** Normalize a Prisma document row + co-handler IDs into a `DocumentAccessSubject`. */
export function toDocumentAccessSubject(
  row: RawDocumentAccessRow,
  handlerUserIds: number[] = [],
): DocumentAccessSubject {
  return {
    created_by: toOptionalId(row.created_by),
    assigned_to: toOptionalId(row.assigned_to),
    origin: row.origin ?? null,
    department_id: toOptionalId(row.department_id),
    requesting_department_id: toOptionalId(row.requesting_department_id),
    involved_department_ids: (row.request_steps ?? [])
      .map((step) => toOptionalId(step.department_id))
      .filter((deptId): deptId is number => deptId !== null),
    accepted_at: row.accepted_at ?? null,
    handler_user_ids: handlerUserIds,
  };
}

/**
 * Who may open a document's private files or perform scoped document actions.
 * Enforces the same office and routing-chain boundaries as `documentScope()`.
 */
export function canAccessDocument(
  document: DocumentAccessSubject,
  actor: Actor | null,
): boolean {
  if (!actor) {
    return false;
  }

  if (actor.can('manage system') || actor.hasRole(ROLE_SUPER_ADMIN)) {
    return true;
  }

  if (document.created_by === actor.id || document.assigned_to === actor.id) {
    return true;
  }

  if (document.origin === ORIGIN_INTERNAL) {
    if (actor.hasRole(ROLE_SUPERVISOR) && actor.departmentId === null) {
      return true;
    }

    if (actor.departmentId === null) {
      return false;
    }

    return (
      document.requesting_department_id === actor.departmentId ||
      Boolean(document.involved_department_ids?.includes(actor.departmentId))
    );
  }

  const inActorOffice =
    document.department_id === undefined ||
    document.department_id === null ||
    (actor.departmentId !== null && document.department_id === actor.departmentId);

  if (actor.hasRole(ROLE_SUPERVISOR)) {
    return actor.departmentId === null || inActorOffice;
  }

  // All staff in the handling department may view and pick up department requests.
  if (actor.departmentId !== null && document.department_id === actor.departmentId) {
    return true;
  }

  if (document.assigned_to === null && canViewUnclaimedQueue(actor)) {
    return inActorOffice;
  }

  if (document.accepted_at === null && document.handler_user_ids?.includes(actor.id)) {
    return inActorOffice;
  }

  return false;
}
