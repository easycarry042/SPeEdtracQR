import { describe, expect, it } from 'vitest';
import { queueOf, viewFrom } from '@/lib/domain/staff-queue';
import { activeValues } from '@/lib/domain/document-status';

const row = (over: Partial<Parameters<typeof queueOf>[0]> = {}) => ({
  status: 'in_progress',
  assignedTo: 7,
  needsTriage: false,
  supervisorNotes: null,
  ...over,
});

describe('queueOf', () => {
  it('keeps work nobody has started in Pending', () => {
    expect(queueOf(row({ status: 'pending', assignedTo: null }))).toBe('pending');
    expect(queueOf(row({ status: 'pending', needsTriage: true }))).toBe('pending');
    expect(queueOf(row({ needsTriage: true }))).toBe('pending');
    expect(queueOf(row({ assignedTo: null }))).toBe('pending');
  });

  it('shows a released request as Pending even with an old supervisor note', () => {
    expect(queueOf(row({ status: 'pending', assignedTo: null, supervisorNotes: 'Fix it' }))).toBe('pending');
  });

  it('moves accepted work to Ongoing, through approval and holds', () => {
    for (const status of ['in_progress', 'in_review', 'approved', 'on_hold']) {
      expect(queueOf(row({ status }))).toBe('ongoing');
    }
  });

  it('puts both kinds of return in Returned', () => {
    expect(queueOf(row({ status: 'returned' }))).toBe('returned');
    expect(queueOf(row({ supervisorNotes: 'Wrong date' }))).toBe('returned');
  });

  it('places every open status', () => {
    for (const status of activeValues()) {
      expect(['pending', 'ongoing', 'returned']).toContain(queueOf(row({ status })));
    }
  });
});

describe('viewFrom', () => {
  it('still understands the old tab names', () => {
    expect(['pool', 'open', 'triage', 'department'].map(viewFrom)).toEqual(Array(4).fill('pending'));
    expect(viewFrom('active')).toBe('ongoing');
    expect(viewFrom('incoming')).toBe('incoming');
    expect(viewFrom('nonsense')).toBeNull();
  });
});
