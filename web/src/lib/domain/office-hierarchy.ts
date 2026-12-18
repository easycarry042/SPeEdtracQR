import { db, id, toId } from '@/lib/db';
import { now } from '@/lib/time';
import { logActivity, SUBJECT } from '@/lib/activity';
import { usersWithPermission } from '@/lib/auth/rbac';
import { ActionError } from '@/lib/domain/status-actions';
import { MAX_RANKS, RANK_TITLE_LIMIT } from '@/lib/domain/office-review-kinds';
import type { Actor } from '@/lib/auth/actor';

/**
 * Setting up an office's staff hierarchy: its ranks, which of them are review
 * levels for internal requests, and who holds each.
 *
 * The office's Supervisor manages their own office; a super admin manages any.
 * The Head of Department is not a rank: anyone at the office who may act on
 * internal requests is a Head, sits above every rank, and is never given one —
 * a Head decides rather than reviews. How the levels are used on a request is
 * `office-review.ts`.
 */

export type HierarchyPerson = { id: number; name: string };

export type HierarchyRank = {
  id: number;
  title: string;
  /** 1 reviews first; the highest number is the most senior rank. */
  level: number;
  reviewsInternal: boolean;
  holders: HierarchyPerson[];
};

export type HierarchyMember = {
  id: number;
  name: string;
  rankId: number | null;
  isAvailable: boolean;
};

export type HierarchyView = {
  department: { id: number; name: string; code: string; isActive: boolean };
  heads: HierarchyPerson[];
  /** Lowest level first. */
  ranks: HierarchyRank[];
  /** Everyone at the office who can be given a rank (not the Heads). */
  members: HierarchyMember[];
};

/** The office's Supervisor, for their own office; a super admin, for any. */
export function canManageHierarchy(actor: Actor | null, departmentId: number): boolean {
  if (!actor) {
    return false;
  }

  if (actor.can('manage system')) {
    return true;
  }

  return actor.isSupervisor() && actor.departmentId !== null && actor.departmentId === departmentId;
}

/** Who can open the hierarchy page at all (the office is chosen after). */
export function canOpenHierarchy(actor: Actor | null): boolean {
  return (
    actor !== null &&
    (actor.can('manage system') || (actor.isSupervisor() && actor.departmentId !== null))
  );
}

async function headIds(departmentId: number): Promise<Set<number>> {
  return new Set(
    (await usersWithPermission('act on internal requests', departmentId)).map((head) => head.id),
  );
}

export async function hierarchyFor(departmentId: number): Promise<HierarchyView | null> {
  const department = await db.departments.findFirst({
    where: { id: id(departmentId) },
    select: { id: true, name: true, code: true, is_active: true },
  });

  if (!department) {
    return null;
  }

  const [ranks, people, heads] = await Promise.all([
    db.department_ranks.findMany({
      where: { department_id: department.id },
      orderBy: [{ level: 'asc' }, { id: 'asc' }],
      select: { id: true, title: true, level: true, reviews_internal: true },
    }),
    db.users.findMany({
      where: { department_id: department.id, deleted_at: null, is_active: true },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, department_rank_id: true, is_available: true },
    }),
    headIds(departmentId),
  ]);

  const members: HierarchyMember[] = people
    .filter((person) => !heads.has(toId(person.id)))
    .map((person) => ({
      id: toId(person.id),
      name: person.name,
      rankId: person.department_rank_id === null ? null : toId(person.department_rank_id),
      isAvailable: person.is_available,
    }));

  return {
    department: {
      id: toId(department.id),
      name: department.name,
      code: department.code,
      isActive: department.is_active,
    },
    heads: people
      .filter((person) => heads.has(toId(person.id)))
      .map((person) => ({ id: toId(person.id), name: person.name })),
    ranks: ranks.map((rank) => ({
      id: toId(rank.id),
      title: rank.title,
      level: rank.level,
      reviewsInternal: rank.reviews_internal,
      holders: members
        .filter((member) => member.rankId === toId(rank.id))
        .map((member) => ({ id: member.id, name: member.name })),
    })),
    members,
  };
}

/** The offices a super admin can switch between on the page. */
export async function hierarchyOffices(): Promise<Array<{ id: number; name: string; code: string }>> {
  const rows = await db.departments.findMany({
    where: { is_active: true },
    orderBy: { name: 'asc' },
    select: { id: true, name: true, code: true },
  });

  return rows.map((row) => ({ id: toId(row.id), name: row.name, code: row.code }));
}

/* ── Writes ────────────────────────────────────────────────────────────────── */

function refuseUnlessManager(actor: Actor, departmentId: number): void {
  if (!canManageHierarchy(actor, departmentId)) {
    throw new ActionError('This action is unauthorized.', 403);
  }
}

async function requireOffice(departmentId: number): Promise<{ id: bigint; name: string }> {
  const office = await db.departments.findFirst({
    where: { id: id(departmentId) },
    select: { id: true, name: true },
  });

  if (!office) {
    throw new ActionError('That office no longer exists.');
  }

  return office;
}

async function requireRank(
  departmentId: number,
  rankId: number,
): Promise<{ id: bigint; title: string; level: number; reviews_internal: boolean }> {
  const rank = await db.department_ranks.findFirst({
    where: { id: id(rankId), department_id: id(departmentId) },
    select: { id: true, title: true, level: true, reviews_internal: true },
  });

  if (!rank) {
    throw new ActionError('That rank no longer exists. Reload the page.');
  }

  return rank;
}

async function audit(
  actor: Actor,
  departmentId: number,
  description: string,
  properties: Record<string, unknown> = {},
): Promise<void> {
  await logActivity({
    description,
    subjectType: SUBJECT.Department,
    subjectId: departmentId,
    causerId: actor.id,
    event: 'hierarchy',
    properties,
  });
}

/** Renumber an office's ranks 1…n in their current order, after a removal. */
async function closeGaps(departmentId: number): Promise<void> {
  const ranks = await db.department_ranks.findMany({
    where: { department_id: id(departmentId) },
    orderBy: [{ level: 'asc' }, { id: 'asc' }],
    select: { id: true, level: true },
  });

  await db.$transaction(
    ranks
      .map((rank, index) => ({ rank, level: index + 1 }))
      .filter(({ rank, level }) => rank.level !== level)
      .map(({ rank, level }) =>
        db.department_ranks.update({ where: { id: rank.id }, data: { level, updated_at: now() } }),
      ),
  );
}

export type RankInput = { title: string; reviewsInternal: boolean };

/**
 * Add a rank, or rename one / change whether it reviews. A new rank goes to the
 * top of the ladder, just below the Head; move it down from there.
 */
export async function saveRank(
  departmentId: number,
  rankId: number | null,
  input: RankInput,
  actor: Actor,
): Promise<{ message: string }> {
  refuseUnlessManager(actor, departmentId);

  const office = await requireOffice(departmentId);
  const title = input.title.trim().replace(/\s+/g, ' ');

  if (title === '' || title.length > RANK_TITLE_LIMIT) {
    throw new ActionError(`Name the rank in up to ${RANK_TITLE_LIMIT} characters.`);
  }

  if (/^head( of (the )?(department|office))?$/i.test(title)) {
    throw new ActionError(
      'The Head of Department is not a rank: Heads already sit above every rank and decide. Name the ranks below them.',
    );
  }

  const clash = await db.department_ranks.findFirst({
    where: {
      department_id: office.id,
      title: { equals: title, mode: 'insensitive' },
      ...(rankId === null ? {} : { NOT: { id: id(rankId) } }),
    },
    select: { id: true },
  });

  if (clash) {
    throw new ActionError(`${office.name} already has a rank called ${title}.`);
  }

  const reviewsInternal = input.reviewsInternal === true;

  if (rankId === null) {
    const count = await db.department_ranks.count({ where: { department_id: office.id } });

    if (count >= MAX_RANKS) {
      throw new ActionError(`An office can have up to ${MAX_RANKS} ranks.`);
    }

    const highest = await db.department_ranks.aggregate({
      where: { department_id: office.id },
      _max: { level: true },
    });

    await db.department_ranks.create({
      data: {
        department_id: office.id,
        title,
        level: (highest._max.level ?? 0) + 1,
        reviews_internal: reviewsInternal,
        created_at: now(),
        updated_at: now(),
      },
    });

    await audit(actor, departmentId, `Office hierarchy: added the rank ${title} at ${office.name}`, {
      rank: title,
      reviews_internal: reviewsInternal,
    });

    return {
      message: reviewsInternal
        ? `${title} added as the most senior rank below the Head. It reviews internal requests.`
        : `${title} added as the most senior rank below the Head.`,
    };
  }

  const rank = await requireRank(departmentId, rankId);

  await db.department_ranks.update({
    where: { id: rank.id },
    data: { title, reviews_internal: reviewsInternal, updated_at: now() },
  });

  await audit(
    actor,
    departmentId,
    rank.title === title
      ? `Office hierarchy: ${title} at ${office.name} ${reviewsInternal ? 'now reviews' : 'no longer reviews'} internal requests`
      : `Office hierarchy: renamed the rank ${rank.title} to ${title} at ${office.name}`,
    { rank: title, previous: rank.title, reviews_internal: reviewsInternal },
  );

  return { message: `${title} saved.` };
}

/**
 * Move a rank one place up (more senior, reviews later) or down (more junior,
 * reviews earlier).
 */
export async function moveRank(
  departmentId: number,
  rankId: number,
  direction: 'up' | 'down',
  actor: Actor,
): Promise<{ message: string }> {
  refuseUnlessManager(actor, departmentId);

  const office = await requireOffice(departmentId);
  const rank = await requireRank(departmentId, rankId);

  const neighbour = await db.department_ranks.findFirst({
    where: {
      department_id: office.id,
      NOT: { id: rank.id },
      level: direction === 'up' ? { gte: rank.level } : { lte: rank.level },
    },
    orderBy: [{ level: direction === 'up' ? 'asc' : 'desc' }, { id: 'asc' }],
    select: { id: true, title: true, level: true },
  });

  if (!neighbour) {
    return {
      message:
        direction === 'up'
          ? `${rank.title} is already the most senior rank.`
          : `${rank.title} is already the most junior rank.`,
    };
  }

  // Equal levels (a gap never closed) still swap into a definite order.
  const upper = Math.max(rank.level, neighbour.level);
  const lower = Math.min(rank.level, neighbour.level);
  const [mine, theirs] =
    upper === lower
      ? direction === 'up'
        ? [upper + 1, lower]
        : [lower, upper + 1]
      : direction === 'up'
        ? [upper, lower]
        : [lower, upper];

  await db.$transaction([
    db.department_ranks.update({ where: { id: rank.id }, data: { level: mine, updated_at: now() } }),
    db.department_ranks.update({
      where: { id: neighbour.id },
      data: { level: theirs, updated_at: now() },
    }),
  ]);

  await closeGaps(departmentId);

  await audit(
    actor,
    departmentId,
    `Office hierarchy: moved ${rank.title} ${direction === 'up' ? 'above' : 'below'} ${neighbour.title} at ${office.name}`,
    { rank: rank.title, direction },
  );

  return {
    message: `${rank.title} is now ${direction === 'up' ? 'above' : 'below'} ${neighbour.title}.`,
  };
}

/**
 * Remove a rank. Whoever held it keeps their account and office, just no rank.
 * Signatures already made at that level stay on the requests they signed.
 */
export async function deleteRank(
  departmentId: number,
  rankId: number,
  actor: Actor,
): Promise<{ message: string }> {
  refuseUnlessManager(actor, departmentId);

  const office = await requireOffice(departmentId);
  const rank = await requireRank(departmentId, rankId);

  const holders = await db.users.count({ where: { department_rank_id: rank.id } });

  // The foreign keys clear the holders' rank and the old reviews' link to it.
  await db.department_ranks.delete({ where: { id: rank.id } });
  await closeGaps(departmentId);

  await audit(actor, departmentId, `Office hierarchy: removed the rank ${rank.title} at ${office.name}`, {
    rank: rank.title,
    holders,
  });

  return {
    message:
      holders === 0
        ? `${rank.title} removed.`
        : `${rank.title} removed. ${holders === 1 ? 'The person' : `The ${holders} people`} who held it no longer have a rank.`,
  };
}

/** Give a staff member a rank at their office, or take it away (`null`). */
export async function assignRank(
  departmentId: number,
  userId: number,
  rankId: number | null,
  actor: Actor,
): Promise<{ message: string }> {
  refuseUnlessManager(actor, departmentId);

  const office = await requireOffice(departmentId);

  const person = await db.users.findFirst({
    where: { id: id(userId), department_id: office.id, deleted_at: null, is_active: true },
    select: { id: true, name: true, department_rank_id: true },
  });

  if (!person) {
    throw new ActionError(`That person is no longer active at ${office.name}.`);
  }

  if ((await headIds(departmentId)).has(toId(person.id))) {
    throw new ActionError(
      `${person.name} is a Head of Department — Heads sit above every rank and decide, so they are not given one.`,
    );
  }

  const rank = rankId === null ? null : await requireRank(departmentId, rankId);

  await db.users.update({
    where: { id: person.id },
    data: { department_rank_id: rank?.id ?? null, updated_at: now() },
  });

  await audit(
    actor,
    departmentId,
    rank
      ? `Office hierarchy: ${person.name} given the rank ${rank.title} at ${office.name}`
      : `Office hierarchy: ${person.name}'s rank removed at ${office.name}`,
    { user_id: toId(person.id), rank: rank?.title ?? null },
  );

  return {
    message: rank ? `${person.name} is now ${rank.title}.` : `${person.name} no longer has a rank.`,
  };
}
