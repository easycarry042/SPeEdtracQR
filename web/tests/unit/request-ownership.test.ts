import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Actor } from '@/lib/auth/actor';

/** A new request goes to its usual handler, and only they or a supervisor decide its booking. */
const m = vi.hoisted(() => ({
  typeFindFirst: vi.fn(),
  handlers: vi.fn(),
  updateMany: vi.fn(),
  log: vi.fn(),
  notifyMany: vi.fn(),
  staff: vi.fn(),
  triagers: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  db: {
    request_types: { findFirst: m.typeFindFirst },
    request_type_handlers: { findMany: m.handlers },
    documents: { updateMany: m.updateMany, findFirst: vi.fn() },
  },
  id: (value: number | bigint) => BigInt(value),
  toId: (value: number | bigint) => Number(value),
}));
vi.mock('@/lib/activity', () => ({ logOnDocument: m.log }));
vi.mock('@/lib/domain/comments', () => ({ logSystemComment: vi.fn() }));
vi.mock('@/lib/domain/notifications', () => ({ notifyMany: m.notifyMany }));
vi.mock('@/lib/domain/triagers', () => ({ departmentTriagers: m.triagers }));
vi.mock('@/lib/auth/rbac', async () => ({
  ...(await vi.importActual<typeof import('@/lib/auth/rbac')>('@/lib/auth/rbac')),
  usersWithPermission: m.staff,
}));

const { assignOnArrival } = await import('@/lib/domain/assign-on-arrival');
const { announceNewRequest } = await import('@/lib/domain/new-request-notice');
const { bookingOwnerRefusal } = await import('@/lib/domain/booking-ownership');

const handler = (id: number, name: string, isAvailable = true) => ({
  requestType: { id: 1n, name: 'City Plaza Reservation' },
  user: { id: BigInt(id), name, email: null, is_active: true, is_available: isAvailable, deleted_at: null },
});

beforeEach(() => {
  vi.clearAllMocks();
  m.typeFindFirst.mockResolvedValue({ id: 1n });
  m.updateMany.mockResolvedValue({ count: 1 });
  m.triagers.mockResolvedValue([{ id: 2 }]);
  m.staff.mockResolvedValue([{ id: 11 }, { id: 12 }]);
});

describe('assigning a new request', () => {
  it('goes to the main handler every time, and is not accepted for them', async () => {
    m.handlers.mockResolvedValue([handler(11, 'Ana Cruz'), handler(12, 'Bea Santiago')]);

    for (let i = 0; i < 3; i += 1) {
      expect(await assignOnArrival(90, 'City Plaza Reservation')).toEqual({ id: 11, name: 'Ana Cruz' });
    }

    const { where, data } = m.updateMany.mock.calls[0][0];
    expect(where).toMatchObject({ id: 90n, assigned_to: null, quarantined_at: null });
    expect(data).toMatchObject({ assigned_to: 11n, accepted_at: null, assigned_at: expect.any(Date) });
    expect(data).not.toHaveProperty('status');
  });

  it('goes to the next one when the main handler is On Leave, and to the pool when all are', async () => {
    m.handlers.mockResolvedValue([handler(11, 'Ana Cruz', false), handler(12, 'Bea Santiago')]);
    expect(await assignOnArrival(90, 'City Plaza Reservation')).toEqual({ id: 12, name: 'Bea Santiago' });

    m.updateMany.mockClear();
    m.handlers.mockResolvedValue([handler(11, 'Ana Cruz', false), handler(12, 'Bea Santiago', false)]);
    expect(await assignOnArrival(90, 'City Plaza Reservation')).toBeNull();
    expect(m.updateMany).not.toHaveBeenCalled();
  });

  it('never fails the filing: an error leaves the request in the pool', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    m.typeFindFirst.mockRejectedValue(new Error('down'));
    expect(await assignOnArrival(90, 'City Plaza Reservation')).toBeNull();

    // Once saved it is theirs, whatever happens to the log line.
    m.typeFindFirst.mockResolvedValue({ id: 1n });
    m.handlers.mockResolvedValue([handler(11, 'Ana Cruz')]);
    m.log.mockRejectedValueOnce(new Error('down'));
    expect(await assignOnArrival(90, 'City Plaza Reservation')).toEqual({ id: 11, name: 'Ana Cruz' });
    quiet.mockRestore();
  });

  it('bells the supervisor and the assignee, not the rest of the office', async () => {
    const request = { trackingNumber: 'SPD-1', documentType: 'City Plaza Reservation', citizenName: 'Juan', departmentId: 3, held: false };

    await announceNewRequest({ ...request, assignee: { id: 11, name: 'Ana Cruz' } });
    expect(m.notifyMany.mock.calls.map(([ids]) => ids).sort()).toEqual([[11], [2]]);

    m.notifyMany.mockClear();
    await announceNewRequest(request);
    expect(m.notifyMany.mock.calls.map(([ids]) => ids)).toEqual([[2], [11, 12]]);
  });
});

describe('deciding a booking', () => {
  const actor = (id: number, permission: string) =>
    ({ id, can: (value: string) => value === permission }) as unknown as Actor;
  const anas = { assigned_to: 11, assigneeName: 'Ana Cruz' };

  it('is for the assigned staff member or a supervisor', () => {
    expect(bookingOwnerRefusal(anas, actor(11, 'advance documents'))).toBeNull();
    expect(bookingOwnerRefusal(anas, actor(2, 'assign documents'))).toBeNull();
    expect(bookingOwnerRefusal(anas, actor(12, 'advance documents'))).toContain('Assigned to Ana Cruz');
    expect(bookingOwnerRefusal({ assigned_to: null, assigneeName: null }, actor(12, 'advance documents'))).toContain(
      'Not assigned yet',
    );
    expect(bookingOwnerRefusal(anas, null)).not.toBeNull();
  });
});
