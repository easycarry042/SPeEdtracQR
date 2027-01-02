import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addDays, now, startOfDay } from '@/lib/time';

/**
 * The calendar lists approved reservations and approved dated requests, flags
 * both bookings of an overlap on one resource, and its controls need
 * `manage bookings`.
 */
const findMany = vi.fn();
const findDocuments = vi.fn();
const currentActor = vi.fn();
const notYoursToDecide = vi.fn();
const approve = vi.fn();
const reschedule = vi.fn();
const cancel = vi.fn();

vi.mock('@/lib/db', () => ({ db: { bookings: { findMany }, documents: { findMany: findDocuments } }, toId: Number, id: BigInt }));
vi.mock('@/lib/auth/actor', () => ({ currentActor }));
vi.mock('@/lib/domain/lending-desk', () => ({ approve, notYoursToDecide, reschedule, cancel }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const { calendar } = await import('@/lib/domain/booking-calendar');
const actions = await import('@/app/actions/bookings');

const at = (days: number, hour: number): Date => new Date(addDays(startOfDay(now()), days).getTime() + hour * 3_600_000);

function booking(id: number, resourceId: number, starts: Date, ends: Date) {
  return {
    id: BigInt(id),
    resource_id: BigInt(resourceId),
    starts_at: starts,
    ends_at: ends,
    status: 'approved',
    quantity: null,
    resource: { name: `Court ${resourceId}`, kind: 'facility' },
    document: {
      tracking_number: `SPD-20261023-ABC23${id}`, document_type: 'Court', citizen_name: 'Juan', purpose: null,
      quantity: null, status: 'completed', assigned_to: null, assignee: null, department: null,
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  findDocuments.mockResolvedValue([]);
  approve.mockResolvedValue(null);
  reschedule.mockResolvedValue(null);
  cancel.mockResolvedValue(null);
});

describe('calendar', () => {
  it('flags both bookings of an overlap on one resource, and nothing across resources', async () => {
    findMany.mockResolvedValue([
      booking(1, 1, at(2, 9), at(2, 12)),
      booking(2, 1, at(2, 11), at(2, 13)),
      booking(3, 2, at(2, 9), at(2, 12)),
    ]);

    const data = await calendar();

    expect(data.bookings.map((b) => [b.id, b.conflict])).toEqual([
      [1, true],
      [3, false],
      [2, true],
    ]);
  });

  it('reads approved reservations and approved requests only', async () => {
    findMany.mockResolvedValue([]);

    await calendar();

    expect(findMany.mock.calls[0][0].where).toMatchObject({ status: 'approved' });
    expect(findDocuments.mock.calls[0][0].where.AND[1]).toMatchObject({
      status: { in: ['completed', 'approved'] },
      bookings: { none: {} },
    });
  });

  it('puts an approved service on its date, once, with its times', async () => {
    findMany.mockResolvedValue([]);
    findDocuments.mockResolvedValue([
      {
        id: 9n, tracking_number: 'SPD-20261023-ABC239', document_type: 'Program Assistance', citizen_name: 'Juan',
        purpose: 'Program', quantity: null, status: 'completed', assigned_to: 1n, assignee: { name: 'Ana Cruz' },
        department: null, needed_by: at(10, 0), claim_date: null, details: 'Linggo\nStart time: 9:00 AM\nVenue of the program: Plaza',
      },
    ]);

    const { bookings } = await calendar();

    expect(bookings).toHaveLength(1);
    expect(bookings[0]).toMatchObject({ id: null, kind: 'service', chip: 'Program', assignee: 'Ana Cruz', window: '9:00 AM' });
  });
});

describe('actions', () => {
  const can = (permission: string) => ({ can: (p: string) => p === permission });

  beforeEach(() => notYoursToDecide.mockReset().mockResolvedValue(null));

  it("refuses a colleague's booking before touching it", async () => {
    currentActor.mockResolvedValue(can('manage bookings'));
    notYoursToDecide.mockResolvedValue('Assigned to Ana Cruz.');

    expect(await actions.approveBooking(5, 1)).toEqual({ ok: false, message: 'Assigned to Ana Cruz.' });
    expect(approve).not.toHaveBeenCalled();
  });

  it('refuses anyone without manage bookings', async () => {
    currentActor.mockResolvedValue(can('manage inventory'));

    expect(await actions.cancelBooking(1)).toEqual({ ok: false, message: 'This action is unauthorized.' });
    expect(cancel).not.toHaveBeenCalled();
  });

  it('approves with a whole number of units, or refuses a fraction', async () => {
    currentActor.mockResolvedValue(can('manage bookings'));

    expect((await actions.approveBooking(1, 2.5)).ok).toBe(false);
    expect(await actions.approveBooking(1, 3)).toEqual({ ok: true, message: 'Booking approved.' });
    expect(approve).toHaveBeenCalledWith(1, 3);
  });

  it('refuses a reschedule that ends before it starts', async () => {
    currentActor.mockResolvedValue(can('manage bookings'));

    const result = await actions.rescheduleBooking(1, '2026-11-02T10:00', '2026-11-02T09:00');

    expect(result).toEqual({ ok: false, message: 'The end time must be after the start time.' });
    expect(reschedule).not.toHaveBeenCalled();
  });

  it('passes a lending refusal through', async () => {
    currentActor.mockResolvedValue(can('manage bookings'));
    reschedule.mockResolvedValue('Only 3 chairs are free on those dates.');

    expect(await actions.rescheduleBooking(1, '2026-11-02T09:00', '2026-11-03T09:00')).toEqual({
      ok: false,
      message: 'Only 3 chairs are free on those dates.',
    });
  });
});
