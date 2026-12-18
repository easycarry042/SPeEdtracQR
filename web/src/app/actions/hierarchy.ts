'use server';

import { revalidatePath } from 'next/cache';
import { currentActor, AuthError, type Actor } from '@/lib/auth/actor';
import { ActionError } from '@/lib/domain/status-actions';
import * as hierarchy from '@/lib/domain/office-hierarchy';

/**
 * The office hierarchy page's write paths: ranks and who holds them.
 *
 * Each is re-checked here, for the office it names, and again inside the domain
 * call: a server action is a POST endpoint of its own, so a Supervisor must not
 * be able to edit another office's ladder by sending its id.
 */
export type HierarchyResult = { ok: boolean; message: string };

async function run(
  departmentId: number,
  fn: (actor: Actor) => Promise<{ message: string }>,
): Promise<HierarchyResult> {
  const actor = await currentActor();

  if (!Number.isInteger(departmentId) || !hierarchy.canManageHierarchy(actor, departmentId)) {
    return { ok: false, message: 'This action is unauthorized.' };
  }

  try {
    const { message } = await fn(actor as Actor);

    // Request pages read the ladder live, so they refresh with it.
    revalidatePath('/', 'layout');

    return { ok: true, message };
  } catch (error) {
    if (error instanceof ActionError || error instanceof AuthError) {
      return { ok: false, message: error.message };
    }

    console.error('[hierarchy action]', error);

    return { ok: false, message: 'Something went wrong. Nothing was saved.' };
  }
}

/** Ids arrive from the browser: anything but a whole number is a stale page. */
const STALE: HierarchyResult = { ok: false, message: 'That is no longer on this page. Reload it.' };

function isId(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

export async function saveRank(
  departmentId: number,
  rankId: number | null,
  input: hierarchy.RankInput,
): Promise<HierarchyResult> {
  if (rankId !== null && !isId(rankId)) {
    return STALE;
  }

  return run(departmentId, (actor) =>
    hierarchy.saveRank(
      departmentId,
      rankId,
      { title: String(input?.title ?? ''), reviewsInternal: input?.reviewsInternal === true },
      actor,
    ),
  );
}

export async function moveRank(
  departmentId: number,
  rankId: number,
  direction: 'up' | 'down',
): Promise<HierarchyResult> {
  if (!isId(rankId)) {
    return STALE;
  }

  return run(departmentId, (actor) =>
    hierarchy.moveRank(departmentId, rankId, direction === 'up' ? 'up' : 'down', actor),
  );
}

export async function deleteRank(departmentId: number, rankId: number): Promise<HierarchyResult> {
  if (!isId(rankId)) {
    return STALE;
  }

  return run(departmentId, (actor) => hierarchy.deleteRank(departmentId, rankId, actor));
}

export async function assignRank(
  departmentId: number,
  userId: number,
  rankId: number | null,
): Promise<HierarchyResult> {
  if (!isId(userId) || (rankId !== null && !isId(rankId))) {
    return STALE;
  }

  return run(departmentId, (actor) => hierarchy.assignRank(departmentId, userId, rankId, actor));
}
