/**
 * How History words one recorded activity: a short title, what is left of the
 * line, and which kind of step it was.
 *
 * This only re-words lines the activity log already holds. A line it does not
 * recognise is shown exactly as it was recorded, so nothing is hidden or
 * guessed at.
 *
 * Pure and client-safe: History's dialog imports the kinds from here.
 */
export const TIMELINE_KIND = {
  Received: 'received',
  Reviewed: 'reviewed',
  Approved: 'approved',
  Forwarded: 'forwarded',
  Reassigned: 'reassigned',
  Returned: 'returned',
  Declined: 'declined',
  Completed: 'completed',
  /** A route step that is still open: nothing has been done there yet. */
  Waiting: 'waiting',
  Note: 'note',
} as const;

export type TimelineKind = (typeof TIMELINE_KIND)[keyof typeof TIMELINE_KIND];

export type ActivityWording = { kind: TimelineKind; title: string; detail: string | null };

const K = TIMELINE_KIND;

type Rule = [RegExp, TimelineKind, string | ((m: string[]) => string), ((m: string[]) => string | null)?];

const first = (m: string[]): string | null => m[1] ?? null;

/** Joins what an internal decision carries: its remarks, and any levels the Head did not wait for. */
const decision = (bypass: string | undefined, remarks: string | undefined): string | null =>
  [remarks, bypass ? `${sentence(bypass)}.` : null].filter(Boolean).join(' · ') || null;

// The first match wins, so the longer internal wordings come before the shorter ones.
const RULES: Rule[] = [
  // Internal requests: one office's decision.
  [
    /^([\s\S]+) approved at ([\s\S]+?) by [\s\S]+?(?: \((decided by the Head[^)]*)\))? — forwarded to ([\s\S]+)$/,
    K.Approved,
    (m) => `Approved and forwarded to ${m[4]}`,
    (m) => decision(m[3], m[1]),
  ],
  [
    /^Marked done at ([\s\S]+?) by [\s\S]+?(?: \((decided by the Head[^)]*)\))? — the request is complete(?:\.|: ([\s\S]+))$/,
    K.Completed,
    (m) => `Completed at ${m[1]}`,
    (m) => decision(m[2], m[3]),
  ],
  [
    /^Denied at ([\s\S]+?) by [^:(]+?(?: \((decided by the Head[^)]*)\))?: ([\s\S]+)$/,
    K.Declined,
    (m) => `Declined at ${m[1]}`,
    (m) => decision(m[2], m[3]),
  ],
  [
    /^Returned for revision at ([\s\S]+?) by [^:(]+?(?: \((decided by the Head[^)]*)\))?: ([\s\S]+)$/,
    K.Returned,
    (m) => `Returned for revision at ${m[1]}`,
    (m) => decision(m[2], m[3]),
  ],
  [
    /^([^:]+) review at ([^:]+): [\s\S]+? — (recommends [\s\S]+)$/,
    K.Reviewed,
    (m) => `Reviewed by ${m[1]}`,
    (m) => sentence(m[3] ?? ''),
  ],
  [/^Resent to ([\s\S]+?) by [\s\S]+? after revision: ([\s\S]+)$/, K.Forwarded, (m) => `Resent to ${m[1]}`, (m) => m[2] ?? null],
  [/^Withdrawn by [\s\S]+?\([\s\S]+?\)(?:\.|: ([\s\S]+))$/, K.Declined, 'Request withdrawn', first],
  [/^Received the request \(([\s\S]+)\)$/, K.Received, 'Request received', (m) => sentence(m[1] ?? '')],
  [/^Took physical custody of the folder \(scanned\)$/, K.Received, 'Folder received', () => 'QR code scanned'],
  [/^Recorded custody manually \(QR unreadable\): ([\s\S]*)$/, K.Received, 'Folder received', (m) => `Recorded by hand, QR unreadable: ${m[1]}`],
  [/^Endorsement chain: ([\s\S]+) received the request$/, K.Received, (m) => `Received by ${m[1]}`],

  // Citizen requests: filing and who works on them.
  [/^Citizen submitted online request$/, K.Received, 'Request submitted'],
  [/^Citizen (uploaded|re-uploaded) ([\s\S]+)$/, K.Received, (m) => `Citizen ${m[1]} files`, (m) => sentence(m[2] ?? '')],
  [/^Accepted from Incoming \/ Unverified$/, K.Received, 'Accepted from Incoming / Unverified'],
  [/^Accepted assignment(?:: ([\s\S]+))?$/, K.Received, 'Assignment accepted', first],
  [/^Claimed and started processing: ([\s\S]+)$/, K.Received, 'Claimed and started processing', first],
  [/^Automatically assigned to ([\s\S]+) \(usual handler\)$/, K.Reassigned, (m) => `Assigned to ${m[1]}`, () => 'Assigned automatically to the usual handler'],
  [/^Assigned to ([\s\S]+)$/, K.Reassigned, (m) => `Assigned to ${m[1]}`],
  [/^Reassigned from ([\s\S]+?) to ([\s\S]+)$/, K.Reassigned, (m) => `Reassigned to ${m[2]}`, (m) => `From ${m[1]}`],
  [/^Picked up by ([\s\S]+) \(was assigned to ([\s\S]+)\)\.$/, K.Reassigned, (m) => `Taken over by ${m[1]}`, (m) => `Was assigned to ${m[2]}`],
  [/^Auto-escalated to ([^:]+): ([\s\S]+)$/, K.Reassigned, (m) => `Reassigned to ${m[1]}`, (m) => sentence(m[2] ?? '')],
  [/^(?:Passed back to Pending for another staff member|Released to office pool)(?:: ([\s\S]+))?$/, K.Reassigned, 'Passed to another staff', first],
  [/^Returned to the office pool: ([\s\S]+)$/, K.Reassigned, 'Moved back to unassigned', (m) => sentence(m[1] ?? '')],

  // Citizen requests: checking and deciding.
  [/^Opened requirement "([\s\S]+)"$/, K.Reviewed, 'Requirement opened', first],
  [/^Reviewed requirement "([\s\S]+)": ([\s\S]+)$/, K.Reviewed, 'Requirement reviewed', (m) => `${m[1]}: ${m[2]}`],
  [/^Submitted for clearance: ([\s\S]+)$/, K.Forwarded, 'Submitted for supervisor review', first],
  [/^Approved by staff: ([\s\S]+)$/, K.Completed, 'Approved and released', first],
  [/^Supervisor confirmed: ([\s\S]+)$/, K.Completed, 'Confirmed and released', first],
  [/^Approved booking for ([\s\S]+)$/, K.Approved, 'Booking approved', first],
  [/^Returned to staff for corrections: ([\s\S]+)$/, K.Returned, 'Returned to staff for corrections', first],
  [/^Returned for revision: ([\s\S]+)$/, K.Returned, 'Returned for revision', first],
  [/^Declined assignment(?:: ([\s\S]+))?$/, K.Declined, 'Assignment declined', first],
  [/^Denied request(?:: ([\s\S]+))?$/, K.Declined, 'Request declined', first],
  [/^Rejected from Incoming \/ Unverified$/, K.Declined, 'Rejected from Incoming / Unverified'],
];

function sentence(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

export function wordActivity(description: string): ActivityWording {
  for (const [pattern, kind, title, detail] of RULES) {
    const match = pattern.exec(description);

    if (match) {
      return {
        kind,
        title: typeof title === 'string' ? title : title(match),
        detail: detail?.(match)?.trim() || null,
      };
    }
  }

  return { kind: K.Note, title: sentence(description), detail: null };
}
