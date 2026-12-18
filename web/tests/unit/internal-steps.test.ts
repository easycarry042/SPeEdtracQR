import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DocumentStatus } from '@/lib/domain/document-status';
import { STEP_STATUS } from '@/lib/domain/request-step';
import type { Actor } from '@/lib/auth/actor';

/**
 * Ports the gate half of `InternalRequestFlowTest`,
 * `InternalRequestScanOverrideTest` and `SoftCopyInternalRequestTest`.
 *
 * These are the rules that make an endorsement mean something, so they are
 * worth guarding one by one:
 *
 *  - no decision before the office has the folder (custody);
 *  - the QR scanned must be THIS request's, and only codes we issued count;
 *  - no approval without a registered e-signature, frozen as of that approval;
 *  - approving forwards, it never completes.
 */
const documentFindFirst = vi.fn();
const documentUpdate = vi.fn();
const stepFindFirst = vi.fn();
const stepUpdate = vi.fn();
const stepUpdateMany = vi.fn();
const stepCreate = vi.fn();
const stepAggregate = vi.fn();
const stepCount = vi.fn();
const departmentFindFirst = vi.fn();
const userFindFirst = vi.fn();
const custodyCreate = vi.fn();
const attachmentAggregate = vi.fn();
const attachmentCreate = vi.fn();

const currentRequestStep = vi.fn();
const currentStepHasCustody = vi.fn();
const logOnDocument = vi.fn();
const logSystemComment = vi.fn();
const notify = vi.fn();
const notifyMany = vi.fn();
const tellTheHop = vi.fn();
const privateExists = vi.fn();
const readPrivate = vi.fn();
const putPrivate = vi.fn();
const isRecipientAt = vi.fn();

vi.mock('@/lib/db', () => ({
  db: {
    documents: { findFirst: documentFindFirst, update: documentUpdate },
    request_steps: {
      findFirst: stepFindFirst,
      update: stepUpdate,
      updateMany: stepUpdateMany,
      create: stepCreate,
      aggregate: stepAggregate,
      count: stepCount,
    },
    departments: { findFirst: departmentFindFirst },
    users: { findFirst: userFindFirst },
    document_custody_events: { create: custodyCreate },
    document_attachments: { aggregate: attachmentAggregate, create: attachmentCreate },
    request_step_reviews: { create: (...args: unknown[]) => reviewCreate(...args) },
  },
  toId: (value: bigint | number) => Number(value),
  id: (value: number) => BigInt(value),
}));

// The real module is exercised by its own tests; here only the two gate
// queries are stubbed so each rule can be driven in isolation.
vi.mock('@/lib/domain/document', async () => {
  const actual = await vi.importActual<typeof import('@/lib/domain/document')>(
    '@/lib/domain/document',
  );

  return { ...actual, currentRequestStep, currentStepHasCustody };
});

vi.mock('@/lib/activity', () => ({ logOnDocument, logActivity: vi.fn() }));
vi.mock('@/lib/domain/comments', () => ({ logSystemComment }));
vi.mock('@/lib/domain/notifications', () => ({ notify, notifyMany }));
vi.mock('@/lib/domain/internal-events', () => ({
  tellTheHop,
  internalOutcome: (document: { tracking_number: string }, summary: string) => ({
    title: 'Internal request update',
    body: `${document.tracking_number} — ${summary}`,
  }),
}));
vi.mock('@/lib/storage', () => ({ privateExists, readPrivate, putPrivate, storePrivate: vi.fn() }));
vi.mock('@/lib/domain/internal-request-form', () => ({ isRecipientAt }));

// The office hierarchy: its rules (who is Head, whose turn it is) stay real;
// only the reads and writes behind them are stubbed. By default the office has
// no review levels, so every decision behaves as it did before they existed.
const reviewPlanFor = vi.fn();
const recordBypass = vi.fn();
const tellTheReviewers = vi.fn();
const reviewCreate = vi.fn();

vi.mock('@/lib/domain/office-review', async () => {
  const actual = await vi.importActual<typeof import('@/lib/domain/office-review')>(
    '@/lib/domain/office-review',
  );

  return { ...actual, reviewPlanFor, recordBypass, tellTheReviewers };
});

const steps = await import('@/lib/domain/internal-steps');
const { buildPlan } = await import('@/lib/domain/office-review');

const TRACKING = 'INT-20261022-ABC123';

function actor(overrides: Partial<Actor> = {}): Actor {
  return {
    id: 5,
    name: 'Sal Supervisor',
    departmentId: 3,
    departmentName: 'Accounting Office',
    can: (permission: string) => permission === 'act on internal requests',
    hasRole: () => false,
    ...overrides,
  } as unknown as Actor;
}

function paperRequest(overrides: Record<string, unknown> = {}) {
  return {
    id: 7n,
    tracking_number: TRACKING,
    document_type: 'Internal Request',
    purpose: 'Twenty monoblock chairs',
    status: DocumentStatus.Pending,
    origin: 'internal',
    has_hard_copy: true,
    created_by: 9n,
    requesting_department_id: 2n,
    ...overrides,
  };
}

/** The hop the office is holding. */
function heldStep(overrides: Record<string, unknown> = {}) {
  return {
    id: 11,
    document_id: 7,
    step_order: 1,
    department_id: 3,
    recipient_id: null,
    action: 'Review and action',
    status: STEP_STATUS.Current,
    acted_by: null,
    acted_at: null,
    started_at: new Date('2026-10-20T01:00:00Z'),
    remarks: null,
    signature_path: null,
    departmentName: 'Accounting Office',
    departmentCode: 'ACC',
    recipientName: null,
    actorName: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();

  documentFindFirst.mockResolvedValue(paperRequest());
  currentRequestStep.mockResolvedValue(heldStep());
  currentStepHasCustody.mockResolvedValue(true);
  stepFindFirst.mockResolvedValue(null);
  stepAggregate.mockResolvedValue({ _max: { step_order: 1 } });
  stepCount.mockResolvedValue(0);
  departmentFindFirst.mockResolvedValue({ id: 4n, name: 'Office of the Mayor' });
  userFindFirst.mockResolvedValue({ signature_path: 'signatures/sal.png' });
  privateExists.mockResolvedValue(true);
  readPrivate.mockResolvedValue(Buffer.from('png'));
  isRecipientAt.mockResolvedValue(true);
  reviewPlanFor.mockResolvedValue({ levels: [], current: null, waiting: [], complete: true });
  recordBypass.mockResolvedValue([]);
  tellTheReviewers.mockResolvedValue(undefined);
  reviewCreate.mockResolvedValue({ id: 1n });
  stepCreate.mockResolvedValue({
    id: 12n,
    department_id: 4n,
    recipient_id: null,
    action: 'Review and action',
    department: { name: 'Office of the Mayor' },
  });
  stepUpdate.mockResolvedValue({
    id: 12n,
    department_id: 4n,
    recipient_id: null,
    action: 'Review and action',
    department: { name: 'Office of the Mayor' },
  });
});

const decision = { documentScan: TRACKING, nextDepartmentId: 4 };

describe('the custody gate', () => {
  it('refuses every decision until the office has the folder', async () => {
    currentStepHasCustody.mockResolvedValue(false);

    await expect(steps.approve(7, actor(), decision)).rejects.toThrow(/take custody/i);
    await expect(steps.complete(7, actor(), { documentScan: TRACKING })).rejects.toThrow(
      /take custody/i,
    );
    await expect(
      steps.deny(7, actor(), { documentScan: TRACKING, remarks: 'No budget.' }),
    ).rejects.toThrow(/take custody/i);

    expect(stepUpdate).not.toHaveBeenCalled();
  });

  it('tells a soft copy to be received rather than scanned in', async () => {
    documentFindFirst.mockResolvedValue(paperRequest({ has_hard_copy: false }));
    currentStepHasCustody.mockResolvedValue(false);

    await expect(steps.approve(7, actor(), decision)).rejects.toThrow(/receive this request/i);
  });

  it('refuses someone from another office outright', async () => {
    await expect(steps.approve(7, actor({ departmentId: 9 }), decision)).rejects.toThrow(
      /unauthorized/i,
    );
  });

  it('refuses plain staff at the holding office — receiving is not deciding', async () => {
    const plain = actor({ can: () => false });

    await expect(steps.approve(7, plain, decision)).rejects.toThrow(/unauthorized/i);
  });

  it('lets a soft copy’s named recipient act even as plain staff', async () => {
    documentFindFirst.mockResolvedValue(paperRequest({ has_hard_copy: false }));
    currentRequestStep.mockResolvedValue(heldStep({ recipient_id: 5 }));

    const recipient = actor({ can: () => false });

    await expect(steps.complete(7, recipient, {})).resolves.toEqual({
      message: 'Marked as done — the request is complete.',
    });
  });
});

describe('the folder QR', () => {
  it('refuses a code from a different request', async () => {
    await expect(
      steps.approve(7, actor(), { ...decision, documentScan: 'INT-20261022-ZZZ999' }),
    ).rejects.toThrow(/different request \(INT-20261022-ZZZ999\)/);
  });

  it('refuses a foreign QR that merely mentions a tracking number', async () => {
    await expect(
      steps.approve(7, actor(), { ...decision, documentScan: `https://evil.test/${TRACKING}` }),
    ).rejects.toThrow(/not issued by SPeED TraQR/i);
  });

  it('refuses a decision with neither a scan nor a reason', async () => {
    await expect(steps.approve(7, actor(), { nextDepartmentId: 4 })).rejects.toThrow(
      /scan this request's QR code/i,
    );
  });

  it('accepts a written override, and records it where it can be seen', async () => {
    await expect(
      steps.approve(7, actor(), {
        nextDepartmentId: 4,
        scanOverrideReason: 'Sticker torn on the folder cover; checked the number by hand.',
      }),
    ).resolves.toMatchObject({ message: expect.stringContaining('Approved') });

    expect(logOnDocument).toHaveBeenCalledWith(
      7,
      expect.stringContaining('WITHOUT a QR scan'),
      5,
      expect.objectContaining({ tracking_number: TRACKING }),
    );
    expect(logSystemComment).toHaveBeenCalledWith(7, expect.stringContaining('without scanning'));
  });

  it('refuses a one-word override — the reason is the whole point', async () => {
    await expect(
      steps.approve(7, actor(), { nextDepartmentId: 4, scanOverrideReason: 'torn' }),
    ).rejects.toThrow(/explain briefly/i);
  });

  it('asks a soft copy for nothing to scan', async () => {
    documentFindFirst.mockResolvedValue(paperRequest({ has_hard_copy: false }));
    isRecipientAt.mockResolvedValue(true);

    await expect(
      steps.approve(7, actor(), { nextDepartmentId: 4, nextRecipientId: 8 }),
    ).resolves.toMatchObject({ message: expect.stringContaining('Approved') });
  });
});

describe('approving', () => {
  it('needs an onward office when none was queued at filing', async () => {
    await expect(steps.approve(7, actor(), { documentScan: TRACKING })).rejects.toThrow(
      /goes to next/i,
    );
  });

  it('refuses to forward a request to the office already holding it', async () => {
    await expect(
      steps.approve(7, actor(), { documentScan: TRACKING, nextDepartmentId: 3 }),
    ).rejects.toThrow(/already with yours/i);
  });

  it('takes the hop queued at filing over any office chosen now', async () => {
    stepFindFirst.mockResolvedValue({
      id: 12n,
      department_id: 4n,
      action: 'Review and action',
      recipient_id: null,
    });

    await steps.approve(7, actor(), { documentScan: TRACKING });

    // The queued hop is opened, not a new one appended.
    expect(stepUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: STEP_STATUS.Current }) }),
    );
    expect(stepCreate).not.toHaveBeenCalled();
  });

  it('needs a named recipient for a soft copy, who must work at that office', async () => {
    documentFindFirst.mockResolvedValue(paperRequest({ has_hard_copy: false }));

    await expect(steps.approve(7, actor(), { nextDepartmentId: 4 })).rejects.toThrow(
      /who in the next office receives it/i,
    );

    isRecipientAt.mockResolvedValue(false);

    await expect(
      steps.approve(7, actor(), { nextDepartmentId: 4, nextRecipientId: 99 }),
    ).rejects.toThrow(/works in the next office/i);
  });

  it('refuses without a registered e-signature', async () => {
    privateExists.mockResolvedValue(false);

    await expect(steps.approve(7, actor(), decision)).rejects.toThrow(/e-signature/i);
    expect(stepUpdate).not.toHaveBeenCalled();
  });

  it('freezes a copy of the signature against that hop', async () => {
    await steps.approve(7, actor(), decision);

    expect(putPrivate).toHaveBeenCalledWith(
      `request-signatures/${TRACKING}-step-11.png`,
      expect.anything(),
      'image/png',
    );
    expect(stepUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: STEP_STATUS.Approved,
          signature_path: `request-signatures/${TRACKING}-step-11.png`,
        }),
      }),
    );
  });

  it('never completes the request, however long the chain gets', async () => {
    await steps.approve(7, actor(), decision);

    const statuses = documentUpdate.mock.calls.map((call) => call[0].data.status);

    expect(statuses).toContain(DocumentStatus.InProgress);
    expect(statuses).not.toContain(DocumentStatus.Completed);
  });

  it('tells the next hop it has arrived', async () => {
    await steps.approve(7, actor(), decision);

    expect(tellTheHop).toHaveBeenCalledWith(
      expect.objectContaining({ tracking_number: TRACKING }),
      expect.objectContaining({ department_id: 4 }),
      5,
    );
  });
});

describe('finishing and halting', () => {
  it('Done is the only path to Completed, and clears what was queued behind it', async () => {
    await steps.complete(7, actor(), { documentScan: TRACKING });

    expect(stepUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: STEP_STATUS.Skipped }) }),
    );
    expect(documentUpdate.mock.calls.at(-1)?.[0].data).toMatchObject({
      status: DocumentStatus.Completed,
    });
  });

  it('refuses Done while the filed route still has offices to go (Action Mamamayan → OM → destination)', async () => {
    stepFindFirst.mockResolvedValueOnce({ department: { name: 'Office of the Mayor' } });

    await expect(steps.complete(7, actor(), { documentScan: TRACKING })).rejects.toThrow(
      'This request still goes to Office of the Mayor. Approve it to pass it on',
    );
    expect(documentUpdate).not.toHaveBeenCalled();
    expect(stepUpdateMany).not.toHaveBeenCalled();
  });

  it('attributes a denial so the tracker can name who decided', async () => {
    await steps.deny(7, actor(), { documentScan: TRACKING, remarks: 'Outside the budget line.' });

    expect(documentUpdate.mock.calls.at(-1)?.[0].data).toMatchObject({
      status: DocumentStatus.Denied,
      decided_by: 5n,
    });
  });

  it('refuses a denial or a return with no reason', async () => {
    await expect(steps.deny(7, actor(), { documentScan: TRACKING })).rejects.toThrow(
      /explain the decision/i,
    );
    await expect(steps.returnToRequester(7, actor(), { documentScan: TRACKING })).rejects.toThrow(
      /explain the decision/i,
    );
  });

  it('tells whoever filed it what happened', async () => {
    await steps.returnToRequester(7, actor(), {
      documentScan: TRACKING,
      remarks: 'Attach the canvass.',
    });

    expect(notify).toHaveBeenCalledWith(9, expect.objectContaining({ body: expect.any(String) }));
  });

  it('does not bell the filer about their own decision', async () => {
    documentFindFirst.mockResolvedValue(paperRequest({ created_by: 5n }));

    await steps.complete(7, actor(), { documentScan: TRACKING });

    expect(notify).not.toHaveBeenCalled();
  });
});

/**
 * The office hierarchy. The office holding the hop (ACC, id 3) has two review
 * levels: Section Chief (level 1, held by Rita, id 21) then Division Chief
 * (level 2, held by Dan, id 22). Sal (id 5) is the office's Head.
 */
describe('the office hierarchy', () => {
  const RANKS = [
    { id: 31, title: 'Section Chief', level: 1, holderIds: [21], holderNames: ['Rita Reviewer'] },
    { id: 32, title: 'Division Chief', level: 2, holderIds: [22], holderNames: ['Dan Division'] },
  ];

  const signed = (rankId: number, title: string, level: number) => ({
    id: 90 + level,
    rankId,
    title,
    level,
    status: 'signed',
    recommendation: 'approve',
    remarks: null,
    signaturePath: null,
    reviewerId: 21,
    reviewerName: 'Rita Reviewer',
    actedAt: new Date('2026-10-20T02:00:00Z'),
  });

  /** Staff with a rank: may not act on internal requests. */
  function ranked(userId: number, rankId: number): Actor {
    return actor({ id: userId, name: `User ${userId}`, departmentRankId: rankId, can: () => false });
  }

  describe('deciding', () => {
    it('makes a soft copy’s named recipient wait for the levels', async () => {
      documentFindFirst.mockResolvedValue(paperRequest({ has_hard_copy: false }));
      currentRequestStep.mockResolvedValue(heldStep({ recipient_id: 40 }));
      reviewPlanFor.mockResolvedValue(buildPlan(RANKS, [], true));

      const recipient = actor({ id: 40, can: () => false });

      await expect(steps.complete(7, recipient, {})).rejects.toThrow(
        /Section Chief has not reviewed it yet/,
      );
      expect(stepUpdate).not.toHaveBeenCalled();
    });

    it('lets the named recipient decide once every level has signed', async () => {
      documentFindFirst.mockResolvedValue(paperRequest({ has_hard_copy: false }));
      currentRequestStep.mockResolvedValue(heldStep({ recipient_id: 40 }));
      reviewPlanFor.mockResolvedValue(
        buildPlan(
          RANKS,
          [signed(31, 'Section Chief', 1), signed(32, 'Division Chief', 2)],
          true,
        ),
      );

      await expect(steps.complete(7, actor({ id: 40, can: () => false }), {})).resolves.toEqual({
        message: 'Marked as done — the request is complete.',
      });
    });

    it('lets the Head decide without waiting, and records the levels as bypassed', async () => {
      const plan = buildPlan(RANKS, [signed(31, 'Section Chief', 1)], true);
      reviewPlanFor.mockResolvedValue(plan);
      recordBypass.mockResolvedValue(['Division Chief']);

      await expect(steps.approve(7, actor(), decision)).resolves.toMatchObject({
        message: expect.stringContaining('Approved'),
      });

      expect(recordBypass).toHaveBeenCalledWith(11, plan, expect.objectContaining({ id: 5 }));
      expect(logSystemComment).toHaveBeenCalledWith(
        7,
        expect.stringContaining('without waiting for Division Chief review'),
      );
    });

    it('records the bypass on a return or a denial too', async () => {
      reviewPlanFor.mockResolvedValue(buildPlan(RANKS, [], true));
      recordBypass.mockResolvedValue(['Section Chief', 'Division Chief']);

      await steps.returnToRequester(7, actor(), { documentScan: TRACKING, remarks: 'Wrong form.' });

      expect(recordBypass).toHaveBeenCalledTimes(1);
      expect(logSystemComment).toHaveBeenCalledWith(
        7,
        expect.stringContaining('without waiting for Section Chief and Division Chief review'),
      );
    });

    it('never opens a decision to a rank holder', async () => {
      reviewPlanFor.mockResolvedValue(buildPlan(RANKS, [], true));

      await expect(steps.approve(7, ranked(21, 31), decision)).rejects.toThrow(/unauthorized/i);
    });
  });

  describe('signing a review level', () => {
    const review = { recommendation: 'approve', documentScan: TRACKING };

    beforeEach(() => {
      reviewPlanFor.mockResolvedValue(buildPlan(RANKS, [], true));
    });

    it('records the level whose turn it is, with a frozen signature', async () => {
      await expect(steps.signReview(7, ranked(21, 31), review)).resolves.toEqual({
        message: 'Signed — it moves up to Division Chief.',
      });

      expect(reviewCreate).toHaveBeenCalledWith({
        data: expect.objectContaining({
          request_step_id: 11n,
          rank_id: 31n,
          rank_title: 'Section Chief',
          level: 1,
          status: 'signed',
          recommendation: 'approve',
          reviewer_id: 21n,
          signature_path: `request-signatures/${TRACKING}-step-11-review-31.png`,
        }),
      });
      expect(putPrivate).toHaveBeenCalledWith(
        `request-signatures/${TRACKING}-step-11-review-31.png`,
        expect.anything(),
        'image/png',
      );
      expect(tellTheReviewers).toHaveBeenCalled();
    });

    it('never moves the request or its status — a review is advice', async () => {
      await steps.signReview(7, ranked(21, 31), review);

      expect(stepUpdate).not.toHaveBeenCalled();
      expect(documentUpdate).not.toHaveBeenCalled();
    });

    it('says the decision is next after the last level', async () => {
      reviewPlanFor.mockResolvedValue(buildPlan(RANKS, [signed(31, 'Section Chief', 1)], true));

      await expect(steps.signReview(7, ranked(22, 32), review)).resolves.toEqual({
        message: expect.stringContaining('every review level has signed'),
      });
    });

    it('keeps a higher level waiting for the one below it', async () => {
      await expect(steps.signReview(7, ranked(22, 32), review)).rejects.toThrow(
        /Section Chief reviews this first\. It reaches you \(Division Chief\)/,
      );
      expect(reviewCreate).not.toHaveBeenCalled();
    });

    it('refuses the Head — they decide instead', async () => {
      await expect(steps.signReview(7, actor(), review)).rejects.toThrow(/unauthorized/i);
    });

    it('refuses someone at another office', async () => {
      await expect(
        steps.signReview(7, { ...ranked(21, 31), departmentId: 9 } as Actor, review),
      ).rejects.toThrow(/unauthorized/i);
    });

    it('waits until the office has received the request', async () => {
      currentStepHasCustody.mockResolvedValue(false);

      await expect(steps.signReview(7, ranked(21, 31), review)).rejects.toThrow(/take custody/i);
    });

    it('wants the folder’s QR like any sign-off', async () => {
      await expect(
        steps.signReview(7, ranked(21, 31), { recommendation: 'approve' }),
      ).rejects.toThrow(/scan this request's QR code/i);
    });

    it('wants a reason for recommending a return or a denial', async () => {
      await expect(
        steps.signReview(7, ranked(21, 31), { ...review, recommendation: 'deny' }),
      ).rejects.toThrow(/explain your recommendation/i);
      await expect(
        steps.signReview(7, ranked(21, 31), { ...review, recommendation: 'maybe' }),
      ).rejects.toThrow(/choose your recommendation/i);
    });

    it('needs a registered e-signature', async () => {
      privateExists.mockResolvedValue(false);

      await expect(steps.signReview(7, ranked(21, 31), review)).rejects.toThrow(
        /register your e-signature/i,
      );
    });

    it('keeps the first of two simultaneous signatures at one level', async () => {
      reviewCreate.mockRejectedValue(Object.assign(new Error('unique'), { code: 'P2002' }));

      await expect(steps.signReview(7, ranked(21, 31), review)).rejects.toThrow(
        /has just signed this/,
      );
    });

    it('says when there is nothing left to sign', async () => {
      reviewPlanFor.mockResolvedValue(buildPlan([], [], true));

      await expect(steps.signReview(7, ranked(21, 31), review)).rejects.toThrow(
        /decision is next/,
      );
    });
  });
});
