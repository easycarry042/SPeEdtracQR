import { db, id, toId } from '@/lib/db';
import { now, startOfDay, parseNaive, today, formatNaive } from '@/lib/time';
import { tracking } from '@/lib/config';
import { logOnDocument } from '@/lib/activity';
import { queueMail } from '@/lib/mail/send';
import { assignmentNoticeMail } from '@/lib/mail/assignment-notice';
import { broadcastStatusUpdated } from '@/lib/realtime';
import { logSystemComment, postComment, AUTHOR, VISIBILITY } from '@/lib/domain/comments';
import { DocumentStatus, isTerminal, label as statusLabel } from '@/lib/domain/document-status';
import { statusChangeData, statusOf, unverifiedMandatoryRequirements } from '@/lib/domain/document';
import { canAssignWithinDepartment, canViewAll } from '@/lib/domain/scope';
import { needsTriage } from '@/lib/domain/request-review';
import { TAKEOVER_EVENT, takeoverGround, takeoverRefusal } from '@/lib/domain/takeover';
import { cancel as cancelBooking, followClaimDate } from '@/lib/domain/lending-desk';
import { isEquipment } from '@/lib/domain/lending';
import { claimDatePolicyFor } from '@/lib/domain/request-kinds';
import { notifyMany } from '@/lib/domain/notifications';
import { grantsFor, ROLE_SUPERVISOR, usersWithRole } from '@/lib/auth/rbac';
import { ActionError, notifyReadyForClaim } from '@/lib/domain/status-actions';
import { validate } from '@/lib/domain/status-gate';
import { notifyOfficeOfProgress } from '@/lib/domain/office-progress';
import { statusUpdatedMail } from '@/lib/mail/status-updated';
import { routes } from '@/lib/routes';
import type { Actor } from '@/lib/auth/actor';

/**
 * Staff review lifecycle: a supervisor assigns or denies, the assignee accepts,
 * declines or asks for a revision, and the final sign-off completes the request.
 *
 * Mirrors `status-actions`' logging and broadcasting so the timeline and the
 * live stream stay consistent however a stage was reached.
 */
const SELECT = {
  id: true,
  tracking_number: true,
  document_type: true,
  status: true,
  assigned_to: true,
  assigned_at: true,
  accepted_at: true,
  status_changed_at: true,
  assignee: { select: { name: true, is_available: true } },
  department_id: true,
  department: { select: { name: true } },
  citizen_name: true,
  citizen_email: true,
  citizen_contact: true,
  notify_citizen: true,
  created_at: true,
  claim_date: true,
  supervisor_notes: true,
  remarks: true,
} as const;

async function loadOrFail(documentId: number) {
  const document = await db.documents.findFirst({
    where: { id: id(documentId), deleted_at: null, quarantined_at: null },
    select: SELECT,
  });

  if (!document) {
    throw new ActionError('That request no longer exists.');
  }

  return document;
}

type DocumentRow = Awaited<ReturnType<typeof loadOrFail>>;

/** Applies a stage change with the shared logging, feed line and broadcast. */
async function applyAndLog(
  document: DocumentRow,
  to: DocumentStatus,
  verb: string,
  actor: Actor,
  note: string | null = null,
): Promise<void> {
  const from = statusOf(document);
  const documentId = toId(document.id);

  await db.documents.update({
    where: { id: document.id },
    data: { ...statusChangeData(to), updated_at: now() },
  });

  await logOnDocument(
    documentId,
    `${verb}: ${statusLabel(from)} → ${statusLabel(to)}`,
    actor.id,
    { from, to, ...(note ? { note } : {}) },
  );

  await broadcastStatusUpdated(documentId);
  await logSystemComment(
    documentId,
    `${verb}: ${statusLabel(from)} → ${statusLabel(to)} (by ${actor.name})${note ? ` — ${note}` : ''}`,
  );
}

/**
 * Supervisor approve = assign the request to a staff member and move it to In
 * Progress. Gated by role rather than the `assign documents` permission row, so
 * it works even on a partially-seeded database.
 */
export async function assign(
  documentId: number,
  actor: Actor | null,
  assigneeId: number,
): Promise<{ message: string }> {
  if (!canViewAll(actor)) {
    throw new ActionError('This action is unauthorized.', 403);
  }

  const document = await loadOrFail(documentId);

  const assignee = await db.users.findFirst({
    where: { id: id(assigneeId), deleted_at: null, is_active: true },
    select: { id: true, name: true, email: true, department_id: true },
  });

  if (!assignee) {
    throw new ActionError('That staff member no longer exists.');
  }

  // An assignee without this permission would see a live Advance button on
  // their dashboard that the status endpoint then rejects.
  const grants = await grantsFor(toId(assignee.id));

  if (!grants.permissions.includes('advance documents')) {
    throw new ActionError('That user does not have permission to advance documents.');
  }

  // Guest → Supervisor → Staff: a department head assigns only within their own
  // office (super admins may assign across offices).
  const assigneeDepartment = assignee.department_id === null ? null : toId(assignee.department_id);

  if (!canAssignWithinDepartment(actor!, { department_id: assigneeDepartment })) {
    throw new ActionError('You can only assign staff in your own department.');
  }

  const prevAssigneeId = document.assigned_to === null ? null : toId(document.assigned_to);
  const prevAssignee = prevAssigneeId
    ? await db.users.findUnique({
        where: { id: id(prevAssigneeId) },
        select: { id: true, name: true },
      })
    : null;

  const isReassignment = prevAssignee !== null && prevAssignee.id !== assignee.id;

  await db.documents.update({
    where: { id: document.id },
    data: {
      assigned_to: assignee.id,
      assigned_by: id(actor!.id),
      assigned_at: now(),
      // A fresh assignment is unaccepted, even if the previous assignee had
      // accepted it — reassignment must not inherit their acceptance.
      accepted_at: null,
      updated_at: now(),
    },
  });

  await broadcastStatusUpdated(documentId);
  const actionText = isReassignment
    ? `Reassigned from ${prevAssignee.name} to ${assignee.name}`
    : `Assigned to ${assignee.name}`;
  await logOnDocument(documentId, actionText, actor!.id);
  await logSystemComment(
    documentId,
    isReassignment
      ? `Reassigned by ${actor!.name} from ${prevAssignee.name} to ${assignee.name} — awaiting staff acceptance`
      : `Assigned to ${assignee.name} — awaiting staff acceptance`,
  );

  if (assignee.email && tracking.notifyStaffOnAssignment) {
    queueMail(
      assignmentNoticeMail({
        to: assignee.email,
        assigneeName: assignee.name,
        trackingNumber: document.tracking_number,
        documentType: document.document_type,
      }),
    );

    await logOnDocument(documentId, `Emailed AssignmentNotice to ${assignee.name}`, actor!.id);
  }

  // Header-bell ping for the new assignee.
  await notifyMany([toId(assignee.id)], {
    title: isReassignment
      ? `Reassigned to you: ${document.tracking_number}`
      : `New assignment: ${document.tracking_number}`,
    body: `${actor!.name} assigned you ${document.document_type}.`,
    url: routes.staffDashboard({ open: document.tracking_number }),
    tracking_number: document.tracking_number,
    event: 'assigned',
  });

  // Notify previous assignee that this request was reassigned to someone else
  if (isReassignment && prevAssigneeId) {
    await notifyMany([prevAssigneeId], {
      title: `Assignment updated: ${document.tracking_number}`,
      body: `${actor!.name} reassigned ${document.document_type} to ${assignee.name}.`,
      url: routes.staffDashboard(),
      tracking_number: document.tracking_number,
      event: 'reassigned',
    });
  }

  return {
    message: `${isReassignment ? 'Reassigned' : 'Assigned'} ${document.tracking_number} to ${assignee.name}.`,
  };
}

/** Supervisor deny = reject the request (terminal). */
export async function deny(
  documentId: number,
  actor: Actor | null,
  reason: string | null,
): Promise<{ message: string }> {
  if (!canViewAll(actor)) {
    throw new ActionError('This action is unauthorized.', 403);
  }

  const document = await loadOrFail(documentId);

  if (isTerminal(statusOf(document))) {
    return { message: 'This request is already closed.' };
  }

  const trimmed = (reason ?? '').trim() || null;
  const from = statusOf(document);

  await db.documents.update({
    where: { id: document.id },
    data: {
      ...statusChangeData(DocumentStatus.Denied),
      ...(trimmed ? { remarks: trimmed } : {}),
      // Attribute the decision so the citizen page can name who denied it.
      decided_by: id(actor!.id),
      decided_at: now(),
      updated_at: now(),
    },
  });

  await logOnDocument(
    documentId,
    `Denied request${trimmed ? `: ${trimmed}` : ''}`,
    actor!.id,
    { from, to: DocumentStatus.Denied },
  );

  await broadcastStatusUpdated(documentId);
  await logSystemComment(documentId, `Denied by ${actor!.name}${trimmed ? ` — ${trimmed}` : ''}`);

  // A denied request holds no chairs and no venue: free them for others.
  // Quietly — the denial itself is what the citizen hears about.
  const booking = await db.bookings.findFirst({
    where: { document_id: document.id },
    select: { id: true, status: true, released_at: true },
  });

  if (booking && booking.status !== 'cancelled' && booking.released_at === null) {
    await cancelBooking(toId(booking.id), false);
  }

  if (tracking.notifyCitizen.enabled && document.notify_citizen && document.citizen_email && tracking.notifyCitizen.stages[DocumentStatus.Denied]) {
    queueMail(
      statusUpdatedMail({
        to: document.citizen_email,
        trackingNumber: document.tracking_number,
        citizenName: document.citizen_name,
        stage: DocumentStatus.Denied,
        reason: trimmed,
      }),
    );

    await logOnDocument(
      documentId,
      `Emailed denial notice to citizen${trimmed ? ` (Reason: ${trimmed})` : ''}`,
      actor!.id,
    );
  }

  if (document.assigned_to) {
    await notifyMany([toId(document.assigned_to)], {
      title: `Request denied: ${document.tracking_number}`,
      body: `Request was denied by supervisor ${actor!.name}${trimmed ? `: ${trimmed}` : ''}.`,
      url: routes.staffDashboard({ open: document.tracking_number }),
      tracking_number: document.tracking_number,
      event: 'denied',
    });
  }

  return { message: `${document.tracking_number} denied.` };
}

/**
 * Clicking "Review" used to move In Progress → In Review. That stage is retired
 * (Pending → Ongoing → Done), so opening a request no longer changes it.
 */
export async function openReview(
  documentId: number,
  actor: Actor | null,
): Promise<{ status: string; statusLabel: string }> {
  const document = await loadOrFail(documentId);
  authorizeAssignedOrAdmin(document, actor);

  return { status: document.status, statusLabel: statusLabel(statusOf(document)) };
}

/**
 * Staff claims an unassigned request from the department pool ("Open Requests").
 * Locks the record to their user_id, sets accepted_at, and advances Pending → Ongoing.
 */
export async function claim(
  documentId: number,
  actor: Actor | null,
): Promise<{ message: string }> {
  if (!actor) {
    throw new ActionError('Please sign in again.', 403);
  }

  const canClaim =
    actor.can('accept documents') ||
    actor.can('assign documents') ||
    actor.can('manage system') ||
    actor.hasRole('staff');

  if (!canClaim) {
    throw new ActionError('You do not have permission to claim requests.', 403);
  }

  const document = await loadOrFail(documentId);

  if (document.assigned_to !== null) {
    throw new ActionError('This request has already been claimed or assigned.');
  }

  if (isTerminal(statusOf(document))) {
    throw new ActionError('This request is already closed.');
  }

  // Department scope check: staff may only claim within their department unless they have global access
  const docDept = document.department_id ? toId(document.department_id) : null;
  const actorDept = actor.departmentId ?? null;
  if (
    docDept !== null &&
    actorDept !== docDept &&
    !canViewAll(actor)
  ) {
    throw new ActionError('You can only claim requests within your department.', 403);
  }

  const stamp = now();
  const from = statusOf(document);
  const shouldMoveToInProgress = from === DocumentStatus.Pending;

  // Atomic update to prevent race conditions if multiple staff members click Claim at the same instant
  const { count } = await db.documents.updateMany({
    where: { id: document.id, assigned_to: null },
    data: {
      assigned_to: id(actor.id),
      assigned_by: id(actor.id),
      assigned_at: stamp,
      accepted_at: stamp,
      ...(shouldMoveToInProgress ? statusChangeData(DocumentStatus.InProgress) : {}),
      updated_at: stamp,
    },
  });

  if (count === 0) {
    throw new ActionError('This request was already assigned or claimed by another staff member.');
  }

  const to = shouldMoveToInProgress ? DocumentStatus.InProgress : from;
  await logOnDocument(
    documentId,
    `Claimed and started processing: ${statusLabel(from)} → ${statusLabel(to)}`,
    actor.id,
    { from, to },
  );

  await broadcastStatusUpdated(documentId);
  await logSystemComment(
    documentId,
    `Claimed from department pool by ${actor.name} — now Ongoing`,
  );

  // Notify office supervisors that the request was claimed and is now Ongoing
  await notifyOfficeOfProgress(document, actor, 'accepted');

  return { message: `Accepted ${document.tracking_number}.` };
}

/**
 * Staff Submits for Clearance: Ongoing → Pending Approval.
 * Validates that mandatory requirements are verified and work is ready for supervisor sign-off.
 */
export async function submitForClearance(
  documentId: number,
  actor: Actor | null,
  note?: string | null,
  claimDate?: string | null,
): Promise<{ message: string }> {
  const document = await loadOrFail(documentId);
  authorizeAssignedOrAdmin(document, actor);

  const stage = statusOf(document);
  if (stage !== DocumentStatus.InProgress) {
    throw new ActionError(`This request is ${statusLabel(stage)} and cannot be submitted for clearance.`);
  }

  // Validate that all mandatory supporting documents have been verified
  const unverified = await unverifiedMandatoryRequirements(documentId);
  if (unverified.length > 0) {
    throw new ActionError(
      `All required documents must be checked before submitting for clearance (still to check: ${unverified.map((r) => r.label).join(', ')}).`,
    );
  }

  // If staff supplied a claiming date in the submit dialog (for equipment / physical pickup),
  // save and validate it before checking the stage gate.
  if (claimDate !== undefined && claimDate !== null && claimDate.trim() !== '') {
    await setClaimDate(documentId, actor, claimDate);
  }

  await approvePendingFacility(documentId);

  const trimmed = (note ?? '').trim() || null;

  // Stage gate validation
  await validate({ id: documentId }, DocumentStatus.InReview, trimmed);

  if (trimmed) {
    await postComment({
      documentId,
      body: trimmed,
      authorId: actor.id,
      authorType: AUTHOR.Staff,
      visibility: VISIBILITY.Internal,
    });
  }

  await db.documents.update({
    where: { id: document.id },
    data: {
      ...statusChangeData(DocumentStatus.InReview),
      // The supervisor's correction note is answered by this resubmission.
      supervisor_notes: null,
      updated_at: now(),
    },
  });

  await logOnDocument(
    documentId,
    `Submitted for clearance: ${statusLabel(stage)} → ${statusLabel(DocumentStatus.InReview)}`,
    actor.id,
    { from: stage, to: DocumentStatus.InReview, ...(trimmed ? { note: trimmed } : {}) },
  );

  await broadcastStatusUpdated(documentId);
  await logSystemComment(
    documentId,
    `Submitted for clearance by ${actor.name}${trimmed ? ` — ${trimmed}` : ''} (awaiting supervisor review)`,
  );

  // Notify the office's supervisors that a request is waiting for their clearance
  const supervisors = await usersWithRole(
    ROLE_SUPERVISOR,
    document.department_id === null ? null : toId(document.department_id),
  );

  await notifyMany(
    supervisors.map((s) => s.id).filter((sId) => sId !== actor.id),
    {
      title: `Clearance requested: ${document.tracking_number}`,
      body: `${actor.name} submitted ${document.document_type} for approval.`,
      url: routes.dashboard({ tab: 'clearance', q: document.tracking_number }),
      tracking_number: document.tracking_number,
      event: 'clearance_requested',
    },
  );

  return { message: `Submitted ${document.tracking_number} for supervisor clearance.` };
}

/**
 * A venue reservation still waiting is approved with the request, so it never
 * stays orphaned in pending. Borrowed equipment needs a quantity, so it is
 * approved on its own card first.
 */
async function approvePendingFacility(documentId: number): Promise<void> {
  if (!db.bookings?.findFirst) {
    return;
  }

  const pending = await db.bookings.findFirst({
    where: { document_id: id(documentId) },
    select: { id: true, status: true, resource: { select: { kind: true } } },
  });

  if (pending && pending.status === 'pending' && pending.resource && !isEquipment(pending.resource)) {
    const { approve: approveBooking } = await import('@/lib/domain/lending-desk');
    const refusal = await approveBooking(toId(pending.id), null);

    if (refusal) {
      throw new ActionError(refusal);
    }
  }
}

/**
 * Approval: → Ready for Claim (Completed), and the citizen is told. Two ways in:
 * the assigned staff member approves their own Ongoing request, or a supervisor
 * confirms one submitted to them. Work a supervisor returned must go back to
 * them: staff cannot approve past the correction.
 */
export async function approveClearance(
  documentId: number,
  actor: Actor | null,
  input?: { claimDate?: string | null; note?: string | null },
): Promise<{ message: string }> {
  if (!actor) {
    throw new ActionError('Only a supervisor or administrator can approve clearance.', 403);
  }

  const document = await loadOrFail(documentId);
  const stage = statusOf(document);
  const bySelf =
    stage === DocumentStatus.InProgress &&
    actor.can('advance documents') &&
    document.assigned_to !== null &&
    toId(document.assigned_to) === actor.id;

  if (!bySelf && !canViewAll(actor) && !actor.can('assign documents')) {
    throw new ActionError('Only a supervisor or administrator can approve clearance.', 403);
  }

  assertOwnOffice(document, actor);

  if (bySelf && (document.supervisor_notes ?? '').trim() !== '') {
    throw new ActionError('Your supervisor returned this for revision. Resubmit it for their review.');
  }

  // A supervisor never signs off work nobody has done: only what its staff
  // member submitted (or a request left on the retired Approved stage).
  if (!bySelf && stage !== DocumentStatus.InReview && stage !== DocumentStatus.Approved) {
    throw new ActionError(
      `This request is ${statusLabel(stage)}. It can be confirmed once its staff member submits it for review.`,
    );
  }

  const trimmed = (input?.note ?? '').trim() || null;

  if (bySelf) {
    // The checks submitting for review makes, claiming date included.
    if (input?.claimDate?.trim()) {
      await setClaimDate(documentId, actor, input.claimDate);
    }
    await approvePendingFacility(documentId);
    await validate({ id: documentId }, DocumentStatus.InReview, trimmed);
    // No actor: the gate's supervisor check is the one thing this path skips.
    await validate({ id: documentId }, DocumentStatus.Completed, trimmed);
  } else {
    await validate({ id: documentId }, DocumentStatus.Completed, trimmed, actor);
  }

  const typeRow = db.request_types?.findFirst
    ? await db.request_types.findFirst({
        where: { name: document.document_type },
        select: { kind: true },
      })
    : null;
  const policy = claimDatePolicyFor(typeRow?.kind ?? null, document.document_type);
  const isServiceWithoutClaim = policy === 'none';

  let claimDay: Date | null = null;
  if (!isServiceWithoutClaim && input?.claimDate) {
    const parsed = parseNaive(input.claimDate);
    if (parsed) {
      claimDay = startOfDay(parsed);
      if (claimDay.getTime() < today().getTime()) {
        throw new ActionError('The claiming date cannot be in the past.');
      }
      const refusal = await followClaimDate(documentId, claimDay);
      if (refusal) {
        throw new ActionError(refusal);
      }
    }
  }

  const stamp = now();
  await db.documents.update({
    where: { id: document.id },
    data: {
      ...statusChangeData(DocumentStatus.Completed),
      ...(claimDay ? { claim_date: claimDay } : {}),
      // `reviewed_*` is a supervisor's review; a staff approval has none.
      ...(bySelf ? {} : { reviewed_by: id(actor.id), reviewed_at: stamp }),
      supervisor_notes: null,
      decided_by: id(actor.id),
      decided_at: stamp,
      updated_at: stamp,
    },
  });

  await logOnDocument(
    documentId,
    `${bySelf ? 'Approved by staff' : 'Supervisor confirmed'}: ${statusLabel(stage)} → ${statusLabel(DocumentStatus.Completed)}`,
    actor.id,
    { from: stage, to: DocumentStatus.Completed, ...(trimmed ? { note: trimmed } : {}) },
  );

  await broadcastStatusUpdated(documentId);
  await logSystemComment(
    documentId,
    isServiceWithoutClaim
      ? `Approved by ${actor.name} — Complete`
      : `${bySelf ? 'Approved' : 'Confirmed'} by ${actor.name} — Ready for Claim`,
  );

  // Email / SMS / the citizen's thread; the note goes to the citizen as instructions.
  await notifyReadyForClaim(document, actor, claimDay, trimmed);

  const assignedTo = document.assigned_to === null ? null : toId(document.assigned_to);
  if (assignedTo && assignedTo !== actor.id) {
    await notifyMany([assignedTo], {
      title: isServiceWithoutClaim
        ? `Approved: ${document.tracking_number}`
        : `Confirmed: ${document.tracking_number}`,
      body: isServiceWithoutClaim
        ? `${actor.name} approved your work on ${document.document_type}. It is now Complete.`
        : `${actor.name} confirmed your work on ${document.document_type}. It is Ready for Claim.`,
      url: routes.staffDashboard({ open: document.tracking_number }),
      tracking_number: document.tracking_number,
      event: 'clearance_approved',
    });
  }

  if (bySelf) {
    await notifyOfficeOfProgress(document, actor, 'finished');
  }

  return {
    message: isServiceWithoutClaim || bySelf
      ? `Approved ${document.tracking_number}. It is now ${isServiceWithoutClaim ? 'Complete' : 'Ready for Claim'}.`
      : `Confirmed ${document.tracking_number}. It is now Ready for Claim.`,
  };
}

/**
 * Supervisor Returns to Staff (Correction Loop): Pending Approval → Ongoing (Needs Revision).
 * Internal rework with mandatory remarks. Citizen public tracker stays in active "Processing" state.
 */
export async function returnToStaff(
  documentId: number,
  actor: Actor | null,
  remarks: string,
): Promise<{ message: string }> {
  if (!actor || (!canViewAll(actor) && !actor.can('assign documents'))) {
    throw new ActionError('Only a supervisor or administrator can return requests for corrections.', 403);
  }

  const document = await loadOrFail(documentId);
  assertOwnOffice(document, actor);
  const stage = statusOf(document);

  if (stage !== DocumentStatus.InReview) {
    throw new ActionError(`This request is ${statusLabel(stage)} and is not currently awaiting clearance.`);
  }

  const trimmed = (remarks ?? '').trim();
  if (!trimmed) {
    throw new ActionError('Internal remarks for staff are required when returning for corrections.');
  }

  const stamp = now();
  await db.documents.update({
    where: { id: document.id },
    data: {
      ...statusChangeData(DocumentStatus.InProgress),
      // Internal: kept off `remarks`, which the citizen's tracker shows.
      supervisor_notes: trimmed,
      updated_at: stamp,
    },
  });

  await postComment({
    documentId,
    body: `Supervisor requested corrections: ${trimmed}`,
    authorId: actor.id,
    authorType: AUTHOR.Staff,
    visibility: VISIBILITY.Internal,
  });

  await logOnDocument(
    documentId,
    `Returned to staff for corrections: ${trimmed}`,
    actor.id,
    { from: stage, to: DocumentStatus.InProgress, remarks: trimmed },
  );

  await broadcastStatusUpdated(documentId);
  await logSystemComment(
    documentId,
    `Supervisor ${actor.name} returned for correction: ${trimmed}`,
  );

  // Notify assigned staff handler with the supervisor's instructions
  const assignedTo = document.assigned_to === null ? null : toId(document.assigned_to);
  if (assignedTo) {
    await notifyMany([assignedTo], {
      title: `Corrections requested: ${document.tracking_number}`,
      body: `Supervisor ${actor.name} returned this request for corrections: ${trimmed}`,
      url: routes.staffDashboard({ open: document.tracking_number }),
      tracking_number: document.tracking_number,
      event: 'supervisor_returned',
    });
  }

  return { message: `Returned ${document.tracking_number} to staff for corrections.` };
}

/**
 * Staff accepts a supervisor assignment: Pending → In Progress. A colleague may
 * take it over instead, but only when `takeoverGround` allows it.
 */
export async function acceptAssignment(
  documentId: number,
  actor: Actor | null,
): Promise<{ message: string }> {
  if (!actor) {
    throw new ActionError('Only the assigned staff member can respond to this assignment.', 403);
  }

  const document = await loadOrFail(documentId);
  const assignedTo = document.assigned_to === null ? null : toId(document.assigned_to);
  const isAssignee = assignedTo === actor.id;

  if (!isAssignee) {
    const docDept = document.department_id === null ? null : toId(document.department_id);
    const actorDept = actor.departmentId ?? null;
    const sameDeptPickUp =
      document.accepted_at === null &&
      (actor.can('accept documents') || actor.can('advance documents') || actor.hasRole('staff')) &&
      (docDept === null || actorDept === docDept || canViewAll(actor));

    const handler =
      !sameDeptPickUp && document.accepted_at === null && db.request_type_handlers?.findFirst
        ? await db.request_type_handlers.findFirst({
            where: {
              user_id: id(actor.id),
              requestType: { name: document.document_type, is_active: true },
            },
            select: { id: true },
          })
        : null;

    if (!sameDeptPickUp && !handler) {
      throw new ActionError('Only the assigned staff member or department staff can pick up this request.', 403);
    }
  }

  if (!needsTriage(document)) {
    throw new ActionError('This request is no longer awaiting acceptance.');
  }

  if (isAssignee) {
    // Atomic: refused if it was taken over or reassigned since it was read.
    const { count } = await db.documents.updateMany({
      where: { id: document.id, assigned_to: id(actor.id), accepted_at: null },
      data: { accepted_at: now(), updated_at: now() },
    });

    if (count === 0) {
      throw new ActionError('This request is no longer assigned to you.');
    }

    if (statusOf(document) === DocumentStatus.Pending) {
      await applyAndLog(document, DocumentStatus.InProgress, 'Accepted assignment', actor);
    } else {
      await logOnDocument(documentId, 'Accepted assignment', actor.id);
      await logSystemComment(documentId, `Accepted assignment by ${actor.name}`);
    }
  } else {
    const ground = takeoverGround(document, actor);

    if (ground === null) {
      throw new ActionError(takeoverRefusal(document), 403);
    }

    const stamp = now();
    const from = statusOf(document);
    const shouldMove = from === DocumentStatus.Pending;
    const { count } = await db.documents.updateMany({
      // Atomic: only if it is still the same unaccepted assignment that was just
      // checked, and (when that is the reason) its assignee is still On Leave.
      where: {
        id: document.id,
        deleted_at: null,
        status: document.status,
        assigned_to: document.assigned_to,
        assigned_at: document.assigned_at,
        accepted_at: null,
        ...(ground === 'on_leave' ? { assignee: { is: { is_available: false } } } : {}),
      },
      data: {
        assigned_to: id(actor.id),
        accepted_at: stamp,
        ...(shouldMove ? statusChangeData(DocumentStatus.InProgress) : {}),
        updated_at: stamp,
      },
    });

    if (count === 0) {
      throw new ActionError('This request was just accepted or reassigned. Refresh to see who has it.');
    }

    const previousName = document.assignee?.name ?? 'another staff member';

    // Its own event, beside the acceptance below: who had it is kept on record.
    await logOnDocument(
      documentId,
      `Picked up by ${actor.name} (was assigned to ${previousName}).`,
      actor.id,
      {
        tracking_number: document.tracking_number,
        taken_over_by: { id: actor.id, name: actor.name },
        previously_assigned_to: { id: assignedTo, name: previousName },
        ground,
      },
      TAKEOVER_EVENT,
    );

    if (assignedTo !== null) {
      await notifyMany([assignedTo], {
        title: `Picked up: ${document.tracking_number}`,
        body: `${actor.name} picked up ${document.tracking_number} that was assigned to you.`,
        url: routes.staffDashboard({ open: document.tracking_number }),
        tracking_number: document.tracking_number,
        event: TAKEOVER_EVENT,
      });
    }

    if (shouldMove) {
      await logOnDocument(
        documentId,
        `Accepted assignment: ${statusLabel(from)} → ${statusLabel(DocumentStatus.InProgress)}`,
        actor.id,
        { from, to: DocumentStatus.InProgress },
      );
      await logSystemComment(
        documentId,
        `Accepted assignment: ${statusLabel(from)} → ${statusLabel(DocumentStatus.InProgress)} (by ${actor.name})`,
      );
    } else {
      await logOnDocument(documentId, 'Accepted assignment', actor.id);
      await logSystemComment(documentId, `Accepted assignment by ${actor.name}`);
    }
  }

  await broadcastStatusUpdated(documentId);

  // CTCAO: accepting tells the office's supervisors it is now Ongoing.
  await notifyOfficeOfProgress(document, actor, 'accepted');

  return { message: `Accepted ${document.tracking_number}. It is now Ongoing.` };
}

/** Staff declines an assignment — returns it to the supervisor queue. */
export async function declineAssignment(
  documentId: number,
  actor: Actor | null,
  reason: string | null,
): Promise<{ message: string }> {
  const document = await loadOrFail(documentId);
  authorizeAssignedStaff(document, actor);

  if (!needsTriage(document)) {
    throw new ActionError('This request is no longer awaiting acceptance.');
  }

  const trimmed = (reason ?? '').trim() || null;

  await db.documents.update({
    where: { id: document.id },
    data: {
      assigned_to: null,
      assigned_by: null,
      assigned_at: null,
      accepted_at: null,
      // Back to the unassigned queue it came from.
      ...(statusOf(document) === DocumentStatus.InProgress
        ? statusChangeData(DocumentStatus.Pending)
        : {}),
      updated_at: now(),
    },
  });

  await logOnDocument(
    documentId,
    `Declined assignment${trimmed ? `: ${trimmed}` : ''}`,
    actor!.id,
  );
  await logSystemComment(
    documentId,
    `Assignment declined by ${actor!.name}${trimmed ? ` — ${trimmed}` : ''}`,
  );
  await broadcastStatusUpdated(documentId);

  // Header-bell ping for supervisors: the request is back in the queue.
  const supervisors = await usersWithRole(
    ROLE_SUPERVISOR,
    document.department_id === null ? null : toId(document.department_id),
  );

  await notifyMany(
    supervisors.map((user) => user.id).filter((userId) => userId !== actor!.id),
    {
      title: `Assignment declined: ${document.tracking_number}`,
      body: `${actor!.name} declined it${trimmed ? ` — ${trimmed}` : ''}.`,
      url: routes.dashboard({ tab: 'pending', q: document.tracking_number }),
      tracking_number: document.tracking_number,
      event: 'declined',
    },
  );

  return { message: `Declined ${document.tracking_number}.` };
}

/**
 * Staff (or an authorized supervisor) releases an accepted task back to the
 * office pool.
 *
 * Used when a staff member accepted a task but has to leave early for field
 * work or an emergency. Unbinds their ID (assigned_to: null, assigned_at: null,
 * accepted_at: null), moves status back to Pending (so it enters the Department
 * Open Pool), records an internal audit log note and system comment, broadcasts
 * real-time update, and alerts office supervisors.
 */
export async function releaseToPool(
  documentId: number,
  actor: Actor | null,
  reason?: string | null,
): Promise<{ message: string }> {
  if (!actor) {
    throw new ActionError('This action is unauthorized.', 403);
  }

  const document = await loadOrFail(documentId);
  const assignedTo = document.assigned_to === null ? null : toId(document.assigned_to);

  if (assignedTo !== actor.id && !actor.can('assign documents')) {
    throw new ActionError(
      'Only the assigned staff member or an office supervisor can release this request.',
      403,
    );
  }

  if (isTerminal(document.status as DocumentStatus)) {
    throw new ActionError('Terminal requests cannot be released to the pool.');
  }

  const trimmed = (reason ?? '').trim() || null;

  await db.documents.update({
    where: { id: document.id },
    data: {
      assigned_to: null,
      assigned_by: null,
      assigned_at: null,
      accepted_at: null,
      ...statusChangeData(DocumentStatus.Pending),
      updated_at: now(),
    },
  });

  const auditNote = `Passed back to Pending for another staff member${trimmed ? `: ${trimmed}` : ''}`;
  await logOnDocument(documentId, auditNote, actor.id);
  await logSystemComment(
    documentId,
    `Passed on by ${actor.name}${trimmed ? ` — ${trimmed}` : ''}. Back in Pending for another staff member to take.`,
  );
  await broadcastStatusUpdated(documentId);

  // Notify department supervisors so they know the request returned to the pool
  const supervisors = await usersWithRole(
    ROLE_SUPERVISOR,
    document.department_id === null ? null : toId(document.department_id),
  );

  await notifyMany(
    supervisors.map((user) => user.id).filter((userId) => userId !== actor.id),
    {
      title: `Needs another staff member: ${document.tracking_number}`,
      body: `${actor.name} passed on ${document.document_type}${trimmed ? ` (${trimmed})` : ''}. It is back in Pending and unassigned.`,
      url: routes.dashboard({ tab: 'pending', q: document.tracking_number }),
      tracking_number: document.tracking_number,
      event: 'released_to_pool',
    },
  );

  return { message: `${document.tracking_number} is back in Pending for another staff member to take.` };
}

/** Staff sends the request back for citizen revision. */
export async function requestRevision(
  documentId: number,
  actor: Actor | null,
  reason: string,
): Promise<{ message: string }> {
  const document = await loadOrFail(documentId);
  authorizeAssignedStaff(document, actor);

  if (!needsTriage(document)) {
    throw new ActionError('This request cannot be returned for revision at its current stage.');
  }

  const trimmed = (reason ?? '').trim();

  if (trimmed === '') {
    throw new ActionError('Say what the citizen needs to fix.');
  }

  const from = statusOf(document);

  await db.documents.update({
    where: { id: document.id },
    data: {
      ...statusChangeData(DocumentStatus.Returned),
      remarks: trimmed,
      updated_at: now(),
    },
  });

  await logOnDocument(documentId, `Returned for revision: ${trimmed}`, actor!.id, {
    from,
    to: DocumentStatus.Returned,
  });

  await broadcastStatusUpdated(documentId);
  await logSystemComment(documentId, `Returned for revision by ${actor!.name} — ${trimmed}`);

  return { message: `${document.tracking_number} returned for revision.` };
}

/**
 * Staff set or moved the claiming date from the Review modal's calendar. The
 * booking follows it, so the calendar and the request never show two different
 * days.
 */
export async function setClaimDate(
  documentId: number,
  actor: Actor | null,
  claimDate: string | null,
): Promise<{ message: string }> {
  const document = await loadOrFail(documentId);
  authorizeAssignedOrAdmin(document, actor);

  const typeRow = db.request_types?.findFirst
    ? await db.request_types.findFirst({
        where: { name: document.document_type },
        select: { kind: true },
      })
    : null;
  const policy = claimDatePolicyFor(typeRow?.kind ?? null, document.document_type);

  if (policy === 'none') {
    throw new ActionError('This service request does not use a claiming date.');
  }

  const raw = (claimDate ?? '').trim();

  if (raw === '') {
    if (policy === 'optional') {
      await db.documents.update({
        where: { id: document.id },
        data: { claim_date: null, updated_at: now() },
      });
      await logOnDocument(documentId, 'Claiming date cleared', actor.id);

      return { message: 'Claiming date cleared.' };
    }

    throw new ActionError('Pick a claiming date.');
  }

  const parsed = parseNaive(raw);

  if (!parsed) {
    throw new ActionError('Pick a claiming date.');
  }

  const day = startOfDay(parsed);

  if (day.getTime() < today().getTime()) {
    throw new ActionError('The claiming date cannot be in the past.');
  }

  // Refused with nothing saved if an approved booking's stock or venue cannot
  // cover the new dates.
  const refusal = await followClaimDate(documentId, day);

  if (refusal) {
    throw new ActionError(refusal);
  }

  await db.documents.update({
    where: { id: document.id },
    data: { claim_date: day, updated_at: now() },
  });

  await logOnDocument(documentId, `Claiming date set to ${raw}`, actor.id);

  return { message: 'Claiming date saved.' };
}

/**
 * A supervisor signs off (or sends back) only their own office's requests; a
 * super admin may act on any office's.
 */
function assertOwnOffice(document: { department_id: bigint | null }, actor: Actor): void {
  if (actor.can('manage system') || actor.departmentId === null || document.department_id === null) {
    return;
  }

  if (toId(document.department_id) !== actor.departmentId) {
    throw new ActionError("You can only confirm or return your own office's requests.", 403);
  }
}

function authorizeAssignedOrAdmin(
  document: DocumentRow,
  actor: Actor | null,
): asserts actor is Actor {
  const assignedTo = document.assigned_to === null ? null : toId(document.assigned_to);
  const allowed =
    actor !== null &&
    (actor.can('manage system') ||
      actor.can('assign documents') ||
      (actor.can('advance documents') && assignedTo === actor.id));

  if (!allowed) {
    throw new ActionError('Only the assigned staff member or an admin can act on this request.', 403);
  }
}

function authorizeAssignedStaff(
  document: DocumentRow,
  actor: Actor | null,
): asserts actor is Actor {
  const assignedTo = document.assigned_to === null ? null : toId(document.assigned_to);

  // Triage is the assignee's own decision — an admin cannot accept on their
  // behalf, because accepting is a statement that this person will do the work.
  if (actor === null || assignedTo !== actor.id) {
    throw new ActionError('Only the assigned staff member can respond to this assignment.', 403);
  }
}
