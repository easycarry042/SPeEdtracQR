import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Actor } from '@/lib/auth/actor';
import { DocumentStatus } from '@/lib/domain/document-status';
import { addHours, now } from '@/lib/time';

/** Who may take over a colleague's unaccepted request, and what it leaves behind. */
const { findFirst, update, updateMany, logOnDocument, notifyMany, notifyOfficeOfProgress, activityFindMany } =
  vi.hoisted(() => ({
    findFirst: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
    logOnDocument: vi.fn(),
    notifyMany: vi.fn(),
    notifyOfficeOfProgress: vi.fn(),
    activityFindMany: vi.fn(),
  }));

vi.mock('@/lib/db', () => ({
  db: {
    documents: { findFirst, update, updateMany },
    request_type_handlers: { findFirst: vi.fn().mockResolvedValue(null) },
    activity_log: { findMany: activityFindMany },
  },
  id: (value: number | bigint) => BigInt(value),
  toId: (value: number | bigint) => Number(value),
}));
vi.mock('@/lib/activity', async () => ({
  ...(await vi.importActual<typeof import('@/lib/activity')>('@/lib/activity')),
  logOnDocument,
}));
vi.mock('@/lib/domain/comments', () => ({
  AUTHOR: { Staff: 'staff' },
  VISIBILITY: { Internal: 'internal' },
  logSystemComment: vi.fn(),
  postComment: vi.fn(),
}));
vi.mock('@/lib/realtime', () => ({ broadcastStatusUpdated: vi.fn() }));
vi.mock('@/lib/domain/office-progress', () => ({ notifyOfficeOfProgress }));
vi.mock('@/lib/domain/notifications', () => ({ notifyMany }));
vi.mock('@/lib/mail/send', () => ({ queueMail: vi.fn() }));

const { acceptAssignment } = await import('@/lib/domain/review-actions');
const { statusLogs } = await import('@/lib/domain/request-review');

const person = (id: number, name: string, role: string, departmentId = 1): Actor =>
  ({
    id,
    name,
    departmentId,
    can: (permission: string) => permission === 'accept documents',
    hasRole: (value: string) => value === role,
  }) as unknown as Actor;

const ana = person(14, 'Ana Cruz', 'staff');
const ben = person(11, 'Ben Santos', 'staff');

function assignedToBen(hoursAgo: number, isAvailable = true, extra: Record<string, unknown> = {}) {
  findFirst.mockResolvedValue({
    id: 90n,
    tracking_number: 'SPD-20261228-TAKE90',
    document_type: 'Lei Making',
    status: DocumentStatus.Pending,
    assigned_to: 11n,
    assigned_at: addHours(now(), -hoursAgo),
    status_changed_at: addHours(now(), -100),
    created_at: addHours(now(), -100),
    accepted_at: null,
    assignee: { name: 'Ben Santos', is_available: isAvailable },
    department_id: 1n,
    ...extra,
  });
}

function expectNothingHappened() {
  expect(logOnDocument).not.toHaveBeenCalled();
  expect(notifyMany).not.toHaveBeenCalled();
  expect(notifyOfficeOfProgress).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.clearAllMocks();
  updateMany.mockResolvedValue({ count: 1 });
});

describe('taking over a request', () => {
  it('refuses regular staff inside the 2 hours, counting from the assignment and not the filing', async () => {
    assignedToBen(1.9);

    await expect(acceptAssignment(90, ana)).rejects.toThrow('only a supervisor can reassign it');
    expect(updateMany).not.toHaveBeenCalled();
    expectNothingHappened();
  });

  it('allows it once the 2 hours are over, logs it and tells only the original assignee', async () => {
    assignedToBen(2.1);

    await acceptAssignment(90, ana);

    expect(logOnDocument).toHaveBeenCalledWith(
      90,
      'Picked up by Ana Cruz (was assigned to Ben Santos).',
      14,
      expect.objectContaining({
        tracking_number: 'SPD-20261228-TAKE90',
        taken_over_by: { id: 14, name: 'Ana Cruz' },
        previously_assigned_to: { id: 11, name: 'Ben Santos' },
        ground: 'not_accepted',
      }),
      'taken_over',
    );
    // The acceptance is still logged as before.
    expect(logOnDocument).toHaveBeenCalledWith(90, expect.stringContaining('Accepted assignment'), 14, expect.anything());
    expect(notifyMany).toHaveBeenCalledTimes(1);
    expect(notifyMany).toHaveBeenCalledWith(
      [11],
      expect.objectContaining({ body: 'Ana Cruz picked up SPD-20261228-TAKE90 that was assigned to you.' }),
    );
  });

  it('allows it at once when the assignee is On Leave, re-checked in the write itself', async () => {
    assignedToBen(0.1, false);

    await acceptAssignment(90, ana);

    expect(updateMany.mock.calls[0][0].where).toMatchObject({
      assigned_to: 11n,
      accepted_at: null,
      assignee: { is: { is_available: false } },
    });
  });

  it("lets the office's own supervisor through early, but not another office's", async () => {
    assignedToBen(0.1);
    await acceptAssignment(90, person(2, 'Elena', 'Supervisor'));
    expect(updateMany).toHaveBeenCalledTimes(1);

    await expect(acceptAssignment(90, person(3, 'Rey', 'Supervisor', 2))).rejects.toThrow('only a supervisor');
  });

  it('refuses staff of another office even after 2 hours', async () => {
    assignedToBen(5);

    await expect(acceptAssignment(90, person(24, 'Cara', 'staff', 2))).rejects.toThrow('department staff');
    expectNothingHappened();
  });

  it('never takes a request that was already accepted', async () => {
    assignedToBen(5, false, { status: DocumentStatus.InProgress, accepted_at: now() });

    await expect(acceptAssignment(90, ana)).rejects.toThrow();
    expect(updateMany).not.toHaveBeenCalled();
    expectNothingHappened();
  });

  it('logs and tells nobody when someone else got there first', async () => {
    assignedToBen(5);
    updateMany.mockResolvedValue({ count: 0 });

    await expect(acceptAssignment(90, ana)).rejects.toThrow('just accepted or reassigned');
    expectNothingHappened();
  });

  it('refuses the assignee too once it was taken over, and logs no takeover when they accept', async () => {
    assignedToBen(5);
    updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(acceptAssignment(90, ben)).rejects.toThrow('no longer assigned to you');
    expect(update).not.toHaveBeenCalled();
    expectNothingHappened();

    await acceptAssignment(90, ben);
    expect(notifyMany).not.toHaveBeenCalled();
    expect(logOnDocument.mock.calls.map((call) => call[4])).not.toContain('taken_over');
  });
});

it("shows the takeover, with its time, in the request's Logs", async () => {
  activityFindMany.mockResolvedValue([
    {
      subject_id: 90n,
      event: 'taken_over',
      description: 'Picked up by Ana Cruz (was assigned to Ben Santos).',
      properties: {},
      created_at: new Date('2026-12-28T14:05:00Z'),
    },
    { subject_id: 90n, event: null, description: 'Something else', properties: null, created_at: null },
  ]);

  expect((await statusLogs([90])).get(90)).toEqual([
    { event: 'Picked up by Ana Cruz (was assigned to Ben Santos).', time: 'Dec 28, 2:05 PM' },
  ]);
});
