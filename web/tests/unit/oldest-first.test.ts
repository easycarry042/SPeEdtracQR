import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Actor } from '@/lib/auth/actor';

const { docs, bookings } = vi.hoisted(() => ({ docs: vi.fn(), bookings: vi.fn() }));

vi.mock('@/lib/db', () => ({
  db: { documents: { findMany: docs }, bookings: { findMany: bookings } },
  id: (value: number | bigint) => BigInt(value),
  toId: (value: number | bigint) => Number(value),
}));

const { inboxFor } = await import('@/lib/domain/internal-inbox');
const { incomingFor } = await import('@/lib/domain/quarantine');
const { desk } = await import('@/lib/domain/inventory-desk');

const OLDEST_FIRST = [{ created_at: 'asc' }, { id: 'asc' }];
const actor = (departmentId: number | null) =>
  ({ id: 1, departmentId, departmentName: 'Office', departmentRankId: null, can: () => true }) as unknown as Actor;

describe('lists of open requests are oldest first', () => {
  beforeEach(() => {
    docs.mockReset().mockResolvedValue([]);
    bookings.mockReset().mockResolvedValue([]);
  });

  it('internal: awaiting and filed; closed stays newest first', async () => {
    await inboxFor(actor(1));

    expect(docs.mock.calls.map(([query]) => query.orderBy)).toEqual([
      OLDEST_FIRST,
      OLDEST_FIRST,
      { created_at: 'desc' },
    ]);
  });

  it('internal, for an account with no office', async () => {
    await inboxFor(actor(null));

    expect(docs.mock.calls[0][0].orderBy).toEqual(OLDEST_FIRST);
  });

  it('possible duplicates', async () => {
    await incomingFor(actor(1));

    expect(docs.mock.calls[0][0].orderBy).toEqual(OLDEST_FIRST);
  });

  it('bookings waiting for approval, by when they were requested', async () => {
    await desk();

    expect(bookings.mock.calls[0][0].orderBy).toEqual([{ document: { created_at: 'asc' } }, { id: 'asc' }]);
  });
});
