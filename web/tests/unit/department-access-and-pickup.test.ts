import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Actor } from '@/lib/auth/actor';
import { ROLE_STAFF, ROLE_SUPERVISOR, type Permission } from '@/lib/auth/rbac';
import { DocumentStatus } from '@/lib/domain/document-status';
import { addHours, now } from '@/lib/time';

const {
  findFirst,
  update,
  updateMany,
  count,
  logOnDocument,
  logSystemComment,
  broadcastStatusUpdated,
  notifyOfficeOfProgress,
} = vi.hoisted(() => ({
  findFirst: vi.fn(),
  update: vi.fn(),
  updateMany: vi.fn(),
  count: vi.fn(),
  logOnDocument: vi.fn(),
  logSystemComment: vi.fn(),
  broadcastStatusUpdated: vi.fn(),
  notifyOfficeOfProgress: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  db: {
    documents: { findFirst, findMany: vi.fn().mockResolvedValue([]), update, updateMany, count },
    request_type_handlers: { findFirst: vi.fn().mockResolvedValue(null) },
  },
  id: (value: number | bigint) => BigInt(value),
  toId: (value: number | bigint) => Number(value),
}));
vi.mock('@/lib/activity', () => ({ logOnDocument }));
vi.mock('@/lib/domain/comments', () => ({
  AUTHOR: { Staff: 'staff' },
  VISIBILITY: { Internal: 'internal' },
  logSystemComment,
  postComment: vi.fn(),
}));
vi.mock('@/lib/realtime', () => ({ broadcastStatusUpdated }));
vi.mock('@/lib/domain/office-progress', () => ({ notifyOfficeOfProgress }));
vi.mock('@/lib/domain/notifications', () => ({ notifyMany: vi.fn() }));
vi.mock('@/lib/mail/send', () => ({ queueMail: vi.fn() }));

const { documentScope, canAccessDocument, ORIGIN_EXTERNAL } = await import('@/lib/domain/scope');
const { acceptAssignment } = await import('@/lib/domain/review-actions');
const { badgesFor } = await import('@/lib/domain/nav-badges');

function makeActor(overrides: {
  id: number;
  departmentId: number | null;
  roles: string[];
  permissions?: Permission[];
}): Actor {
  const permissions = overrides.permissions ?? [];

  return {
    id: overrides.id,
    name: `User ${overrides.id}`,
    email: `u${overrides.id}@example.com`,
    departmentId: overrides.departmentId,
    departmentName: overrides.departmentId ? `Dept ${overrides.departmentId}` : null,
    departmentRankId: null,
    avatarPath: null,
    signaturePath: null,
    isActive: true,
    isAvailable: true,
    roles: overrides.roles,
    permissions,
    can: (p: Permission) => permissions.includes(p),
    hasRole: (r: string) => overrides.roles.includes(r),
    isSuperAdmin: () => false,
    isSupervisor: () => overrides.roles.includes(ROLE_SUPERVISOR),
    isClerk: () => false,
  };
}

const json = (value: unknown): string =>
  JSON.stringify(value, (_key, val) => (typeof val === 'bigint' ? Number(val) : val));

describe('Department-wide staff access and pick-up', () => {
  const staffDept1 = makeActor({
    id: 14,
    departmentId: 1,
    roles: [ROLE_STAFF],
    permissions: ['accept documents', 'advance documents'],
  });
  const staffDept2 = makeActor({
    id: 24,
    departmentId: 2,
    roles: [ROLE_STAFF],
    permissions: ['accept documents', 'advance documents'],
  });

  beforeEach(() => {
    vi.clearAllMocks();
    count.mockResolvedValue(0);
    updateMany.mockResolvedValue({ count: 1 });
  });

  it('scopes staff documentScope to their full department (including unrouted pool and office internal requests)', () => {
    const scope = json(documentScope(staffDept1));

    expect(scope).toContain('"department_id":1');
    expect(scope).toContain('"department_id":null');
    expect(scope).toContain('"requesting_department_id":1');
  });

  it('allows any staff member in the department to access department documents, even when handled by a colleague', () => {
    const colleagueDoc = {
      origin: ORIGIN_EXTERNAL,
      department_id: 1,
      created_by: null,
      assigned_to: 11,
      accepted_at: new Date(),
    };

    expect(canAccessDocument(colleagueDoc, staffDept1)).toBe(true);
    expect(canAccessDocument(colleagueDoc, staffDept2)).toBe(false);
  });

  it('allows any staff member in the same department to pick up an unaccepted request without being a pre-configured handler', async () => {
    findFirst.mockResolvedValue({
      id: 90n,
      tracking_number: 'SPD-20261211-POOL90',
      document_type: 'Lei Making',
      status: DocumentStatus.Pending,
      assigned_to: 11n,
      assigned_at: addHours(now(), -3),
      assignee: { name: 'Ben Santos', is_available: true },
      accepted_at: null,
      department_id: 1n,
      department: { name: 'CTCAO' },
      citizen_name: 'Maria',
      citizen_email: null,
      citizen_contact: null,
      notify_citizen: false,
      created_at: new Date(),
      claim_date: null,
      remarks: null,
    });

    const result = await acceptAssignment(90, staffDept1);

    expect(result.message).toBe('Accepted SPD-20261211-POOL90. It is now Ongoing.');
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 90n, assigned_to: 11n, accepted_at: null }),
        data: expect.objectContaining({
          assigned_to: 14n,
          status: DocumentStatus.InProgress,
        }),
      }),
    );
  });

  it('forbids staff from another department from picking up an unaccepted request', async () => {
    findFirst.mockResolvedValue({
      id: 90n,
      tracking_number: 'SPD-20261211-POOL90',
      document_type: 'Lei Making',
      status: DocumentStatus.Pending,
      assigned_to: 11n,
      assigned_at: addHours(now(), -3),
      assignee: { name: 'Ben Santos', is_available: true },
      accepted_at: null,
      department_id: 1n,
      department: { name: 'CTCAO' },
      citizen_name: 'Maria',
      citizen_email: null,
      citizen_contact: null,
      notify_citizen: false,
      created_at: new Date(),
      claim_date: null,
      remarks: null,
    });

    await expect(acceptAssignment(90, staffDept2)).rejects.toThrow(
      'Only the assigned staff member or department staff can pick up this request.',
    );
  });

  it('counts only the pending requests assigned to this staff member in the nav badge', async () => {
    count.mockResolvedValue(4);

    const badges = await badgesFor(staffDept1);

    expect(badges.home).toBe(4);
    const firstCallWhere = json(count.mock.calls[0][0].where);
    expect(firstCallWhere).toContain('"assigned_to":14');
    expect(firstCallWhere).not.toContain('"assigned_to":null');
    expect(firstCallWhere).not.toContain('department_id');
    // Pending work only: returned requests have their own tab.
    expect(firstCallWhere).not.toContain(DocumentStatus.Returned);
  });
});
