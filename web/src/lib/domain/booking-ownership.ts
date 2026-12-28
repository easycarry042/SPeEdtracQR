import type { Actor } from '@/lib/auth/actor';
import { canBeAdvancedBy } from '@/lib/domain/document';

/**
 * Why this person may not approve, move or cancel a request's booking, or null
 * when they may. A booking is part of its request, so it is decided by the
 * request's assigned staff member or a supervisor. Handing items over, taking
 * them back and reminders stay open to everyone at the counter.
 */
export function bookingOwnerRefusal(
  document: { assigned_to: number | null; assigneeName: string | null } | null,
  actor: Actor | null,
): string | null {
  // The booking of a deleted request: nobody's work, so only the page's own permission applies.
  if (document === null || canBeAdvancedBy({ assigned_to: document.assigned_to }, actor)) {
    return null;
  }

  return document.assigned_to === null
    ? 'Not assigned yet. Claim the request on the Dashboard first, or ask a supervisor to assign it.'
    : `Assigned to ${document.assigneeName ?? 'another staff member'}. Only they or a supervisor can decide this booking.`;
}
