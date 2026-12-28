import { describe, expect, it } from 'vitest';
import { TIMELINE_KIND as K, wordActivity } from '@/lib/domain/history-timeline';

describe('wordActivity', () => {
  it.each([
    ['Citizen submitted online request', K.Received, 'Request submitted', null],
    ['Automatically assigned to Ana Cruz (usual handler)', K.Reassigned, 'Assigned to Ana Cruz', 'Assigned automatically to the usual handler'],
    ['Reassigned from Ana Cruz to Bea Santos', K.Reassigned, 'Reassigned to Bea Santos', 'From Ana Cruz'],
    ['Picked up by Bea Santos (was assigned to Ana Cruz).', K.Reassigned, 'Taken over by Bea Santos', 'Was assigned to Ana Cruz'],
    ['Passed back to Pending for another staff member: on leave', K.Reassigned, 'Passed to another staff', 'on leave'],
    ['Released to office pool', K.Reassigned, 'Passed to another staff', null],
    ['Declined assignment: wrong office', K.Declined, 'Assignment declined', 'wrong office'],
    ['Submitted for clearance: Ongoing → Pending Approval', K.Forwarded, 'Submitted for supervisor review', 'Ongoing → Pending Approval'],
    ['Supervisor confirmed: Pending Approval → Ready for Claim', K.Completed, 'Confirmed and released', 'Pending Approval → Ready for Claim'],
    ['Returned for revision: blurry ID', K.Returned, 'Returned for revision', 'blurry ID'],
    ['Took physical custody of the folder (scanned)', K.Received, 'Folder received', 'QR code scanned'],
    [
      'Review and endorse approved at Action Mamamayan by Ana Cruz — forwarded to Office of the Mayor',
      K.Approved,
      'Approved and forwarded to Office of the Mayor',
      'Review and endorse',
    ],
    [
      'Marked done at City Budget Office by Ana Cruz (decided by the Head without waiting for Section Chief review) — the request is complete: Released.',
      K.Completed,
      'Completed at City Budget Office',
      'Released. · Decided by the Head without waiting for Section Chief review.',
    ],
    ['Marked done at City Budget Office by Ana Cruz — the request is complete.', K.Completed, 'Completed at City Budget Office', null],
    ['Returned for revision at City Budget Office by Ana Cruz: wrong form: use B', K.Returned, 'Returned for revision at City Budget Office', 'wrong form: use B'],
    ['Section Chief review at City Budget Office: Ana Cruz — recommends approval: fine', K.Reviewed, 'Reviewed by Section Chief', 'Recommends approval: fine'],
    ['Resent to City Budget Office by Bea Santos after revision: fixed total', K.Forwarded, 'Resent to City Budget Office', 'fixed total'],
  ])('%s', (description, kind, title, detail) => {
    expect(wordActivity(description)).toEqual({ kind, title, detail });
  });

  it('shows a line it does not know exactly as recorded', () => {
    const line = 'Returned Monobloc Chairs: 40 good. 10 still out.';

    expect(wordActivity(line)).toEqual({ kind: K.Note, title: line, detail: null });
  });
});
