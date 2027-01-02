import type { Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import type { Actor } from '@/lib/auth/actor';
import { bookingOwnerRefusal } from '@/lib/domain/booking-ownership';
import { DocumentStatus, label as statusLabel } from '@/lib/domain/document-status';
import { BOOKING_STATUS, isEquipment } from '@/lib/domain/lending';
import { citizenFacing, documentScope } from '@/lib/domain/scope';
import { readDetails } from '@/lib/domain/service-details';
import { addDays, formatNaive, isSameDay, now, startOfDay, toDateString } from '@/lib/time';

/**
 * The Booking calendar. Nothing is copied into it: each entry is read from an
 * approved reservation, or from an approved request that has a date, so a
 * reschedule or cancellation shows at once and no request is listed twice.
 *
 * "Approved" is a reservation staff approved, or a request the assigned staff
 * member or a supervisor approved. A filed or in-progress request without an
 * approved reservation is not here.
 */
export type BookingKind = 'venue' | 'equipment' | 'service';

export type CalendarBooking = {
  key: string;
  /** The reservation behind it, or null for a service (which has no resource). */
  id: number | null;
  day: string;
  kind: BookingKind;
  /** What the day cell shows. */
  chip: string;
  title: string;
  requester: string;
  purpose: string | null;
  assignee: string | null;
  office: string | null;
  trackingNumber: string;
  requestStatus: string;
  window: string | null;
  upcomingLabel: string;
  startsLocal: string | null;
  endsLocal: string | null;
  quantity: number | null;
  conflict: boolean;
  /** Reschedule and cancel apply: a reservation that has not ended. */
  open: boolean;
  /** Why this viewer may not decide it (a colleague's request), or null. */
  ownerOnly: string | null;
};

export type CalendarData = {
  bookings: CalendarBooking[];
  defaultDate: string;
  today: string;
};

const APPROVED: string[] = [DocumentStatus.Completed, DocumentStatus.Approved];
const DEAD: string[] = [DocumentStatus.Denied, DocumentStatus.Withdrawn];

/** Day cells are narrow. Unlisted types show their own name, cut off by CSS. */
const SHORT: Record<string, string> = {
  'philippine flag requisition': 'PH Flag',
  'social media posting': 'Social Post',
  'layout request': 'Layout',
  'program assistance': 'Program',
  'events set-up': 'Set-up',
};

const local = (date: Date): string => formatNaive(date, 'Y-m-d\\TH:i');

const DOCUMENT = {
  tracking_number: true,
  document_type: true,
  citizen_name: true,
  purpose: true,
  quantity: true,
  status: true,
  assigned_to: true,
  assignee: { select: { name: true } },
  department: { select: { name: true } },
} satisfies Prisma.documentsSelect;

/** Every entry the `scope` may see, from a year back, oldest first. */
export async function scheduled(
  scope: Prisma.documentsWhereInput,
  actor: Actor | null = null,
): Promise<CalendarBooking[]> {
  const from = addDays(startOfDay(now()), -365);
  const visible: Prisma.documentsWhereInput = { AND: [scope, { deleted_at: null, ...citizenFacing }] };

  const [reservations, services] = await Promise.all([
    db.bookings.findMany({
      where: {
        status: BOOKING_STATUS.Approved,
        starts_at: { gte: from },
        document: { is: { AND: [visible, { status: { notIn: DEAD } }] } },
      },
      select: {
        id: true,
        resource_id: true,
        quantity: true,
        starts_at: true,
        ends_at: true,
        resource: { select: { name: true, kind: true } },
        document: { select: DOCUMENT },
      },
    }),
    // Approved requests with a date and no reservation at all. One whose
    // reservation was cancelled has one, so it stays off.
    db.documents.findMany({
      where: {
        AND: [visible, { status: { in: APPROVED }, needed_by: { gte: from }, bookings: { none: {} } }],
      },
      select: {
        ...DOCUMENT,
        id: true,
        needed_by: true,
        claim_date: true,
        details: true,
      },
    }),
  ]);

  const today = toDateString(now());
  const office = (document: (typeof services)[number] | (typeof reservations)[number]['document']) =>
    document.department?.name ?? null;

  const fromReservations = reservations.map((row): CalendarBooking => {
    const document = row.document;
    const equipment = row.resource ? isEquipment(row.resource) : false;
    const window = `${formatNaive(row.starts_at, 'g:i A')} – ${formatNaive(
      row.ends_at,
      isSameDay(row.starts_at, row.ends_at) ? 'g:i A' : 'M j, g:i A',
    )}`;

    return {
      key: `booking-${row.id}`,
      id: Number(row.id),
      day: toDateString(row.starts_at),
      kind: equipment ? 'equipment' : 'venue',
      chip: row.resource?.name ?? document.document_type,
      title: document.document_type,
      requester: document.citizen_name || 'Requester',
      purpose: document.purpose,
      assignee: document.assignee?.name ?? null,
      office: office(document),
      trackingNumber: document.tracking_number,
      requestStatus: statusLabel(document.status as DocumentStatus),
      window,
      upcomingLabel: formatNaive(row.starts_at, 'M j'),
      startsLocal: local(row.starts_at),
      endsLocal: local(row.ends_at),
      quantity: row.quantity ?? document.quantity,
      conflict: reservations.some(
        (other) =>
          other.id !== row.id &&
          other.resource_id === row.resource_id &&
          row.starts_at < other.ends_at &&
          row.ends_at > other.starts_at,
      ),
      open: toDateString(row.ends_at) >= today,
      ownerOnly: bookingOwnerRefusal(
        {
          assigned_to: document.assigned_to === null ? null : Number(document.assigned_to),
          assigneeName: document.assignee?.name ?? null,
        },
        actor,
      ),
    };
  });

  const fromServices = services.map((row): CalendarBooking => {
    // The date staff committed to, else the one asked for.
    const date = row.claim_date ?? row.needed_by!;
    const times = readDetails('service', row.document_type, row.details)
      .answers.filter((answer) => answer.label === 'Start time' || answer.label === 'End time')
      .map((answer) => answer.value);

    return {
      key: `request-${row.id}`,
      id: null,
      day: toDateString(date),
      kind: 'service',
      chip: SHORT[row.document_type.trim().toLowerCase()] ?? row.document_type,
      title: row.document_type,
      requester: row.citizen_name || 'Requester',
      purpose: row.purpose,
      assignee: row.assignee?.name ?? null,
      office: office(row),
      trackingNumber: row.tracking_number,
      requestStatus: statusLabel(row.status as DocumentStatus),
      window: times.length > 0 ? times.join(' – ') : null,
      upcomingLabel: formatNaive(date, 'M j'),
      startsLocal: null,
      endsLocal: null,
      quantity: row.quantity,
      conflict: false,
      open: false,
      ownerOnly: null,
    };
  });

  return [...fromReservations, ...fromServices].sort(
    (a, b) => a.day.localeCompare(b.day) || (a.startsLocal ?? '').localeCompare(b.startsLocal ?? ''),
  );
}

/** The viewer's office's calendar. `day` (`YYYY-MM-DD`) opens on that date. */
export async function calendar(actor: Actor | null = null, day?: string): Promise<CalendarData> {
  const today = toDateString(now());

  return {
    bookings: await scheduled(documentScope(actor), actor),
    defaultDate: day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : today,
    today,
  };
}
