'use server';

import { revalidatePath } from 'next/cache';
import { currentActor, type Actor } from '@/lib/auth/actor';
import { acceptIncoming, rejectIncoming } from '@/lib/domain/quarantine';
import { ActionError } from '@/lib/domain/status-actions';

/** The "Incoming / Unverified" tab's two buttons. The office is re-checked per request. */
export type IncomingResult = { ok: boolean; message: string };

async function run(
  ids: number[],
  decide: (actor: Actor, ids: number[]) => Promise<{ message: string }>,
): Promise<IncomingResult> {
  const actor = await currentActor();

  if (!actor) {
    return { ok: false, message: 'Please sign in again.' };
  }

  if (!Array.isArray(ids) || !ids.every((value) => Number.isSafeInteger(value) && value > 0)) {
    return { ok: false, message: 'Choose at least one request.' };
  }

  try {
    const { message } = await decide(actor, [...new Set(ids)]);
    revalidatePath('/', 'layout');

    return { ok: true, message };
  } catch (error) {
    if (error instanceof ActionError) {
      return { ok: false, message: error.message };
    }

    console.error('[incoming]', error);

    return { ok: false, message: 'That could not be saved. Please try again.' };
  }
}

export async function acceptIncomingRequests(ids: number[]): Promise<IncomingResult> {
  return run(ids, acceptIncoming);
}

export async function rejectIncomingRequests(ids: number[]): Promise<IncomingResult> {
  return run(ids, rejectIncoming);
}
