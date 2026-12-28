import type { Actor } from '@/lib/auth/actor';
import { canAssignWithinDepartment, canViewAll } from '@/lib/domain/scope';
import { addHours, formatNaive, now } from '@/lib/time';
import { toId } from '@/lib/db';

/**
 * When a request assigned to one staff member, and not accepted yet, may be
 * taken over by another. The server action enforces it; the review modal reads
 * the same answer, so the button and the rule cannot disagree.
 */

/** How long an assignee has to accept. The escalation sweep (`lib/sweeps.ts`) uses the same number. */
export const ACCEPTANCE_WINDOW_HOURS = 2;

/** `activity_log.event` and the bell's event for a takeover. */
export const TAKEOVER_EVENT = 'taken_over';

type AssignedRequest = {
  department_id?: bigint | null;
  assigned_at: Date | null;
  status_changed_at: Date | null;
  created_at: Date | null;
  assignee: { name: string; is_available: boolean } | null;
};

export type TakeoverGround = 'supervisor' | 'on_leave' | 'not_accepted';

/** Counted from the assignment; older rows without that stamp fall back as the sweep does. */
function acceptBy(document: AssignedRequest): Date | null {
  const from = document.assigned_at ?? document.status_changed_at ?? document.created_at;

  return from ? addHours(from, ACCEPTANCE_WINDOW_HOURS) : null;
}

/** Why this person may take the request over now, or null when they may not. */
export function takeoverGround(document: AssignedRequest, actor: Actor): TakeoverGround | null {
  const departmentId =
    document.department_id === null || document.department_id === undefined ? null : toId(document.department_id);

  if (document.assignee?.is_available === false) {
    return 'on_leave';
  }

  const deadline = acceptBy(document);

  if (deadline && deadline.getTime() < now().getTime()) {
    return 'not_accepted';
  }

  // The people who may reassign it (`review-actions.assign`) need not wait.
  return canViewAll(actor) && canAssignWithinDepartment(actor, { department_id: departmentId }) ? 'supervisor' : null;
}

/** What a colleague is told while the request is still its assignee's to accept. */
export function takeoverRefusal(document: AssignedRequest): string {
  const name = document.assignee?.name ?? 'the assigned staff member';
  const deadline = acceptBy(document);
  const until = deadline ? ` by ${formatNaive(deadline, 'M j, g:i A')}` : ` within ${ACCEPTANCE_WINDOW_HOURS} hours`;

  return `This request is assigned to ${name}. You can pick it up if they go On Leave or do not accept it${until}. Until then, only a supervisor can reassign it.`;
}
