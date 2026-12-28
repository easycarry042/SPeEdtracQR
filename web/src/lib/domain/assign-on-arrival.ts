import { db, id } from '@/lib/db';
import { logOnDocument } from '@/lib/activity';
import { logSystemComment } from '@/lib/domain/comments';
import { DocumentStatus } from '@/lib/domain/document-status';
import { resolveAutoDispatch } from '@/lib/domain/auto-dispatch';
import { now } from '@/lib/time';

export type ArrivalAssignee = { id: number; name: string };

/**
 * Give a request that just reached its office to its type's main usual handler,
 * or the next one On Duty. It stays Pending until they accept it. Null when
 * nobody is On Duty (or no handler is set): the request waits in the office pool.
 *
 * Never throws: the citizen's request is already saved, and a failure here must
 * leave it in the pool rather than tell them it was not filed.
 */
export async function assignOnArrival(documentId: number, documentType: string): Promise<ArrivalAssignee | null> {
  let assignee: ArrivalAssignee | null = null;

  try {
    const type = await db.request_types.findFirst({ where: { name: documentType }, select: { id: true } });
    const handler = type ? await resolveAutoDispatch(type.id, [], 'main_first') : null;

    if (!handler) {
      return null;
    }

    const stamp = now();
    // Atomic: a colleague or supervisor may have taken it a moment ago.
    const { count } = await db.documents.updateMany({
      where: {
        id: id(documentId),
        status: DocumentStatus.Pending,
        assigned_to: null,
        quarantined_at: null,
        deleted_at: null,
      },
      data: { assigned_to: id(handler.id), assigned_by: null, assigned_at: stamp, accepted_at: null, updated_at: stamp },
    });

    if (count === 0) {
      return null;
    }

    // From here it is theirs, even if writing the history below fails.
    assignee = { id: handler.id, name: handler.name };

    await logOnDocument(documentId, `Automatically assigned to ${handler.name} (usual handler)`);
    await logSystemComment(documentId, `Automatically assigned to ${handler.name} — awaiting staff acceptance`);
  } catch (error) {
    console.error('[assign on arrival]', error);
  }

  return assignee;
}
