import { DocumentStatus } from '@/lib/domain/document-status';

/**
 * The staff dashboard's three tabs, and which one a request sits in. Every open
 * request is in exactly one. Client-safe: no database, only the row's fields.
 */
export type StaffQueue = 'pending' | 'ongoing' | 'returned';

/** 'incoming' is the held-duplicates view, reached from the summary line. */
export type StaffView = StaffQueue | 'incoming';

type QueueRow = {
  status: string;
  assignedTo: number | null;
  /** Assigned, but its staff member has not accepted it yet. */
  needsTriage: boolean;
  supervisorNotes: string | null;
};

export function queueOf(row: QueueRow): StaffQueue {
  // Sent back to the citizen by staff.
  if (row.status === DocumentStatus.Returned) {
    return 'returned';
  }

  // Nobody has started it: new, assigned but unaccepted, or released to the pool.
  if (
    row.status === DocumentStatus.Pending ||
    row.needsTriage ||
    (row.status === DocumentStatus.InProgress && row.assignedTo === null)
  ) {
    return 'pending';
  }

  // Sent back to staff by the supervisor.
  if (row.status === DocumentStatus.InProgress && row.supervisorNotes) {
    return 'returned';
  }

  return 'ongoing';
}

/** `?tab=` to a view. The old tab names live on in bells and emails already sent. */
export function viewFrom(tab: string | undefined): StaffView | null {
  switch (tab) {
    case 'pending':
    case 'pool':
    case 'open':
    case 'triage':
    case 'department':
      return 'pending';
    case 'ongoing':
    case 'active':
      return 'ongoing';
    case 'returned':
      return 'returned';
    case 'incoming':
      return 'incoming';
    default:
      return null;
  }
}
