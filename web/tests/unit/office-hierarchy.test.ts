import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Actor } from '@/lib/auth/actor';

/**
 * The office hierarchy for internal requests: the ladder a request climbs at
 * an office (pure rules), and who may set an office's ranks up.
 */
const rankFindFirst = vi.fn();
const rankFindMany = vi.fn();
const rankCreate = vi.fn();
const rankUpdate = vi.fn();
const rankDelete = vi.fn();
const rankCount = vi.fn();
const rankAggregate = vi.fn();
const departmentFindFirst = vi.fn();
const userFindFirst = vi.fn();
const userUpdate = vi.fn();
const userCount = vi.fn();
const transaction = vi.fn();
const logActivity = vi.fn();
const usersWithPermission = vi.fn();

vi.mock('@/lib/db', () => ({
  db: {
    department_ranks: {
      findFirst: rankFindFirst,
      findMany: rankFindMany,
      create: rankCreate,
      update: rankUpdate,
      delete: rankDelete,
      count: rankCount,
      aggregate: rankAggregate,
    },
    departments: { findFirst: departmentFindFirst },
    users: { findFirst: userFindFirst, update: userUpdate, count: userCount },
    $transaction: transaction,
  },
  toId: (value: bigint | number) => Number(value),
  id: (value: number) => BigInt(value),
}));
vi.mock('@/lib/activity', () => ({ logActivity, SUBJECT: { Department: 'App\\Models\\Department' } }));
vi.mock('@/lib/auth/rbac', () => ({ usersWithPermission }));
vi.mock('@/lib/domain/notifications', () => ({ notifyMany: vi.fn() }));
vi.mock('@/lib/domain/internal-events', () => ({ hopRecipients: vi.fn() }));

const review = await import('@/lib/domain/office-review');
const hierarchy = await import('@/lib/domain/office-hierarchy');

function person(overrides: Partial<Record<string, unknown>> = {}): Actor {
  return {
    id: 5,
    name: 'Sal Supervisor',
    departmentId: 3,
    departmentRankId: null,
    can: () => false,
    isSupervisor: () => false,
    ...overrides,
  } as unknown as Actor;
}

const head = person({ can: (permission: string) => permission === 'act on internal requests' });
const supervisor = person({
  can: (permission: string) => permission === 'act on internal requests',
  isSupervisor: () => true,
});
const superAdmin = person({ departmentId: null, can: () => true });

const RANKS = [
  { id: 31, title: 'Section Chief', level: 1, holderIds: [21], holderNames: ['Rita'] },
  { id: 32, title: 'Division Chief', level: 2, holderIds: [22], holderNames: ['Dan'] },
  { id: 33, title: 'Assistant Head', level: 3, holderIds: [23], holderNames: ['Ana'] },
];

function record(rankId: number | null, title: string, level: number, status = 'signed') {
  return {
    id: 100 + level,
    rankId,
    title,
    level,
    status,
    recommendation: 'approve',
    remarks: null,
    signaturePath: null,
    reviewerId: 21,
    reviewerName: 'Rita',
    actedAt: new Date('2026-12-01T01:00:00Z'),
  };
}

describe('the ladder on one hop', () => {
  it('climbs from the lowest level, one at a time', () => {
    const plan = review.buildPlan(RANKS, [], true);

    expect(plan.levels.map((level) => level.title)).toEqual([
      'Section Chief',
      'Division Chief',
      'Assistant Head',
    ]);
    expect(plan.current?.title).toBe('Section Chief');
    expect(plan.waiting).toHaveLength(3);
    expect(plan.complete).toBe(false);
  });

  it('moves the turn up as each level signs', () => {
    const plan = review.buildPlan(RANKS, [record(31, 'Section Chief', 1)], true);

    expect(plan.levels[0].state).toBe('signed');
    expect(plan.current?.title).toBe('Division Chief');
  });

  it('passes over a level nobody holds rather than stalling the request', () => {
    const plan = review.buildPlan(
      [{ ...RANKS[0], holderIds: [], holderNames: [] }, RANKS[1]],
      [],
      true,
    );

    expect(plan.levels[0].state).toBe('vacant');
    expect(plan.current?.title).toBe('Division Chief');
  });

  it('is complete when every level is signed, passed over, or there are none', () => {
    expect(review.buildPlan([], [], true).complete).toBe(true);
    expect(
      review.buildPlan(
        [RANKS[0]],
        [record(31, 'Section Chief', 1)],
        true,
      ).complete,
    ).toBe(true);
  });

  it('shows a closed hop as it was recorded, not as the office stands today', () => {
    const plan = review.buildPlan(
      RANKS,
      [record(31, 'Section Chief', 1), record(32, 'Division Chief', 2, 'bypassed')],
      false,
    );

    expect(plan.levels.map((level) => level.state)).toEqual(['signed', 'bypassed']);
    expect(plan.current).toBeNull();
  });

  it('keeps a signature whose rank was since removed', () => {
    const plan = review.buildPlan([RANKS[1]], [record(null, 'Old Rank', 1)], true);

    expect(plan.levels.map((level) => level.title)).toEqual(['Old Rank', 'Division Chief']);
    expect(plan.current?.title).toBe('Division Chief');
  });
});

describe('who waits and who signs', () => {
  const step = { department_id: 3 };
  const plan = review.buildPlan(RANKS, [], true);

  it('never makes the Head wait', () => {
    expect(review.waitingOnReview(head, step, plan)).toBeNull();
  });

  it('makes anyone else who may decide wait for the level whose turn it is', () => {
    expect(review.waitingOnReview(person({ id: 40 }), step, plan)?.title).toBe('Section Chief');
  });

  it('is the Head only at their own office', () => {
    expect(review.isOfficeHead(head, 3)).toBe(true);
    expect(review.isOfficeHead(head, 4)).toBe(false);
    expect(review.isOfficeHead(superAdmin, 3)).toBe(false);
  });

  it('opens the signature to the holders of the current level only', () => {
    expect(review.canSignCurrentLevel(person({ id: 21 }), step, plan)).toBe(true);
    expect(review.canSignCurrentLevel(person({ id: 22 }), step, plan)).toBe(false);
    expect(review.canSignCurrentLevel(person({ id: 21, departmentId: 4 }), step, plan)).toBe(false);
    expect(review.ownLevelLater(person({ id: 22 }), plan)?.title).toBe('Division Chief');
  });

  it('never lets the Head sign a level — they decide', () => {
    const headWithRank = person({
      id: 21,
      can: (permission: string) => permission === 'act on internal requests',
    });

    expect(review.canSignCurrentLevel(headWithRank, step, plan)).toBe(false);
  });
});

describe('who may set up an office’s hierarchy', () => {
  it('is the Supervisor for their own office, or a super admin for any', () => {
    expect(hierarchy.canManageHierarchy(supervisor, 3)).toBe(true);
    expect(hierarchy.canManageHierarchy(supervisor, 4)).toBe(false);
    expect(hierarchy.canManageHierarchy(superAdmin, 4)).toBe(true);
    expect(hierarchy.canManageHierarchy(person(), 3)).toBe(false);
    expect(hierarchy.canManageHierarchy(null, 3)).toBe(false);
  });
});

describe('setting up ranks', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    departmentFindFirst.mockResolvedValue({ id: 3n, name: 'Accounting Office' });
    rankFindFirst.mockResolvedValue(null);
    rankCount.mockResolvedValue(2);
    rankAggregate.mockResolvedValue({ _max: { level: 2 } });
    rankFindMany.mockResolvedValue([]);
    transaction.mockResolvedValue([]);
    usersWithPermission.mockResolvedValue([{ id: 5, name: 'Sal Supervisor' }]);
  });

  it('refuses a Supervisor editing another office', async () => {
    await expect(
      hierarchy.saveRank(4, null, { title: 'Section Chief', reviewsInternal: true }, supervisor),
    ).rejects.toThrow(/unauthorized/i);
    expect(rankCreate).not.toHaveBeenCalled();
  });

  it('adds a new rank at the top, just below the Head, and audits it', async () => {
    await expect(
      hierarchy.saveRank(3, null, { title: '  Division   Chief ', reviewsInternal: true }, supervisor),
    ).resolves.toMatchObject({ message: expect.stringContaining('Division Chief added') });

    expect(rankCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        department_id: 3n,
        title: 'Division Chief',
        level: 3,
        reviews_internal: true,
      }),
    });
    expect(logActivity).toHaveBeenCalledWith(
      expect.objectContaining({ subjectId: 3, causerId: 5, event: 'hierarchy' }),
    );
  });

  it('refuses a second rank of the same name at one office', async () => {
    rankFindFirst.mockResolvedValue({ id: 31n });

    await expect(
      hierarchy.saveRank(3, null, { title: 'section chief', reviewsInternal: true }, supervisor),
    ).rejects.toThrow(/already has a rank called/);
  });

  it('refuses making the Head a rank — Heads already sit above every rank', async () => {
    await expect(
      hierarchy.saveRank(3, null, { title: 'Head of Department', reviewsInternal: true }, supervisor),
    ).rejects.toThrow(/not a rank/);
  });

  it('stops at the most ranks an office can have', async () => {
    rankCount.mockResolvedValue(10);

    await expect(
      hierarchy.saveRank(3, null, { title: 'Clerk III', reviewsInternal: false }, supervisor),
    ).rejects.toThrow(/up to 10 ranks/);
  });

  it('swaps a rank with the one above it', async () => {
    rankFindFirst
      .mockResolvedValueOnce({ id: 31n, title: 'Section Chief', level: 1, reviews_internal: true })
      .mockResolvedValueOnce({ id: 32n, title: 'Division Chief', level: 2 });

    await expect(hierarchy.moveRank(3, 31, 'up', supervisor)).resolves.toEqual({
      message: 'Section Chief is now above Division Chief.',
    });
    expect(rankUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 31n }, data: expect.objectContaining({ level: 2 }) }),
    );
    expect(rankUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 32n }, data: expect.objectContaining({ level: 1 }) }),
    );
  });

  it('refuses a rank from another office', async () => {
    rankFindFirst.mockResolvedValue(null);

    await expect(hierarchy.deleteRank(3, 99, supervisor)).rejects.toThrow(/no longer exists/);
    expect(rankDelete).not.toHaveBeenCalled();
  });
});

describe('giving staff a rank', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    departmentFindFirst.mockResolvedValue({ id: 3n, name: 'Accounting Office' });
    usersWithPermission.mockResolvedValue([{ id: 5, name: 'Sal Supervisor' }]);
    userFindFirst.mockResolvedValue({ id: 21n, name: 'Rita Reviewer', department_rank_id: null });
    rankFindFirst.mockResolvedValue({
      id: 31n,
      title: 'Section Chief',
      level: 1,
      reviews_internal: true,
    });
  });

  it('gives a staff member at the office a rank of that office', async () => {
    await expect(hierarchy.assignRank(3, 21, 31, supervisor)).resolves.toEqual({
      message: 'Rita Reviewer is now Section Chief.',
    });
    expect(userUpdate).toHaveBeenCalledWith({
      where: { id: 21n },
      data: expect.objectContaining({ department_rank_id: 31n }),
    });
  });

  it('only looks for the person at the office being edited', async () => {
    userFindFirst.mockResolvedValue(null);

    await expect(hierarchy.assignRank(3, 77, 31, supervisor)).rejects.toThrow(
      /no longer active at Accounting Office/,
    );
    expect(userFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ department_id: 3n }) }),
    );
  });

  it('refuses ranking a Head of Department', async () => {
    userFindFirst.mockResolvedValue({ id: 5n, name: 'Sal Supervisor', department_rank_id: null });

    await expect(hierarchy.assignRank(3, 5, 31, supervisor)).rejects.toThrow(/Head of Department/);
    expect(userUpdate).not.toHaveBeenCalled();
  });

  it('takes a rank away', async () => {
    await expect(hierarchy.assignRank(3, 21, null, supervisor)).resolves.toEqual({
      message: 'Rita Reviewer no longer has a rank.',
    });
    expect(userUpdate).toHaveBeenCalledWith({
      where: { id: 21n },
      data: expect.objectContaining({ department_rank_id: null }),
    });
  });

  it('refuses plain staff', async () => {
    await expect(hierarchy.assignRank(3, 21, 31, person({ id: 21 }))).rejects.toThrow(
      /unauthorized/i,
    );
  });
});
