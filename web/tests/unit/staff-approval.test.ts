import { beforeEach, describe, expect, it, vi } from 'vitest';

/** The assigned staff member may approve their own request, but not past a supervisor's return. */
const findDocument = vi.fn();
const update = vi.fn();

vi.mock('@/lib/db', () => ({
  db: { documents: { findFirst: findDocument, findUnique: findDocument, findUniqueOrThrow: findDocument, update } },
  toId: Number,
  id: BigInt,
}));

const { approveClearance } = await import('@/lib/domain/review-actions');

const actor = (userId: number) =>
  ({ id: userId, name: 'Ana', departmentId: 1, can: (p: string) => p === 'advance documents', hasRole: () => false }) as never;
const document = { id: 1n, deleted_at: null, status: 'in_progress', assigned_to: 5n, department_id: 1n, supervisor_notes: null };

beforeEach(() => vi.clearAllMocks());

describe('staff approval', () => {
  it("refuses a colleague's request", async () => {
    findDocument.mockResolvedValue(document);

    await expect(approveClearance(1, actor(6))).rejects.toThrow('Only a supervisor');
    expect(update).not.toHaveBeenCalled();
  });

  it('refuses work the supervisor returned', async () => {
    findDocument.mockResolvedValue({ ...document, supervisor_notes: 'Fix the name' });

    await expect(approveClearance(1, actor(5))).rejects.toThrow('Resubmit');
    expect(update).not.toHaveBeenCalled();
  });
});
