import { db, id, toId } from '@/lib/db';
import { formatNaive, now } from '@/lib/time';
import { routes } from '@/lib/routes';
import { usersWithPermission } from '@/lib/auth/rbac';
import { notifyMany, type NotificationData } from '@/lib/domain/notifications';
import { hopRecipients } from '@/lib/domain/internal-events';
import { STEP_STATUS } from '@/lib/domain/request-step';
import {
  REVIEW_STATUS,
  isRecommendation,
  type ReviewLevelState,
  type ReviewLevelView,
} from '@/lib/domain/office-review-kinds';
import type { Actor } from '@/lib/auth/actor';

/**
 * An office's review levels on an internal request: the staff hierarchy the
 * request climbs at each office before that office decides.
 *
 * Each office may rank its staff (`department_ranks`); a rank marked
 * `reviews_internal` is a review level. When an internal request is at the
 * office and the office has received it, the levels review it in order, lowest
 * first: someone holding that rank reads it, recommends (approve, return or
 * deny) and e-signs, and it moves up to the next level. Three rules carry it:
 *
 *  - the Head of Department (anyone at the office who may act on internal
 *    requests) decides at any point; levels still unsigned are then recorded
 *    as bypassed, so the trail says the Head chose not to wait;
 *  - anyone else who may decide (a soft copy's named recipient) waits until
 *    every level has signed;
 *  - a level nobody holds is passed over, so an empty rank never leaves a
 *    request stuck at an office.
 *
 * The plan is read live from the office's ranks while the hop is open, so a
 * hierarchy change applies to requests already there. Once the hop closes only
 * what was recorded is shown: the signatures and the bypasses.
 */
export type OfficeRank = {
  id: number;
  title: string;
  level: number;
  /** Active, non-head staff at the office who hold this rank. */
  holderIds: number[];
  holderNames: string[];
};

export type ReviewRecord = {
  id: number;
  rankId: number | null;
  title: string;
  level: number;
  status: string;
  recommendation: string | null;
  remarks: string | null;
  signaturePath: string | null;
  reviewerId: number | null;
  reviewerName: string | null;
  actedAt: Date | null;
};

export type PlanLevel = {
  key: string;
  rankId: number | null;
  title: string;
  level: number;
  state: ReviewLevelState;
  holderIds: number[];
  holderNames: string[];
  record: ReviewRecord | null;
};

export type ReviewPlan = {
  levels: PlanLevel[];
  /** The level whose turn it is: the first one waiting. */
  current: PlanLevel | null;
  waiting: PlanLevel[];
  /** Nothing left waiting (true for an office with no levels at all). */
  complete: boolean;
};

export const EMPTY_PLAN: ReviewPlan = { levels: [], current: null, waiting: [], complete: true };

type StepRef = { id: number; department_id: number; status: string };

/**
 * The Head of Department of the office holding the hop. Matches the people
 * `canActOnCurrentStep` already lets decide without being named on it.
 */
export function isOfficeHead(actor: Actor | null, departmentId: number): boolean {
  return (
    actor !== null &&
    actor.departmentId !== null &&
    actor.departmentId === departmentId &&
    actor.can('act on internal requests')
  );
}

/**
 * The ladder for one hop, from the office's review ranks and the records
 * already made on that hop. Pure, so the ordering rules are testable alone.
 */
export function buildPlan(ranks: OfficeRank[], records: ReviewRecord[], open: boolean): ReviewPlan {
  const recordedRanks = new Set(
    records.flatMap((record) => (record.rankId === null ? [] : [record.rankId])),
  );

  const levels: PlanLevel[] = records.map((record) => ({
    key: `record-${record.id}`,
    rankId: record.rankId,
    title: record.title,
    level: record.level,
    state: record.status === REVIEW_STATUS.Bypassed ? 'bypassed' : 'signed',
    holderIds: [],
    holderNames: [],
    record,
  }));

  if (open) {
    for (const rank of ranks) {
      if (recordedRanks.has(rank.id)) {
        continue;
      }

      levels.push({
        key: `rank-${rank.id}`,
        rankId: rank.id,
        title: rank.title,
        level: rank.level,
        state: rank.holderIds.length > 0 ? 'waiting' : 'vacant',
        holderIds: rank.holderIds,
        holderNames: rank.holderNames,
        record: null,
      });
    }
  }

  // Lowest level first; at the same level a record before a live rank (a rank
  // renumbered after someone signed).
  levels.sort(
    (a, b) => a.level - b.level || Number(b.record !== null) - Number(a.record !== null),
  );

  const waiting = levels.filter((level) => level.state === 'waiting');

  return { levels, current: waiting[0] ?? null, waiting, complete: waiting.length === 0 };
}

/**
 * Who, if anyone, this person must wait for before deciding on the hop. The
 * Head never waits; everyone else waits for the level whose turn it is.
 */
export function waitingOnReview(
  actor: Actor | null,
  step: Pick<StepRef, 'department_id'>,
  plan: ReviewPlan,
): PlanLevel | null {
  return isOfficeHead(actor, step.department_id) ? null : plan.current;
}

/** Whether it is this person's turn to review and sign the hop. */
export function canSignCurrentLevel(
  actor: Actor | null,
  step: Pick<StepRef, 'department_id'>,
  plan: ReviewPlan,
): boolean {
  if (!actor || plan.current === null || actor.departmentId !== step.department_id) {
    return false;
  }

  // The Head decides; a review level is below them by definition.
  if (isOfficeHead(actor, step.department_id)) {
    return false;
  }

  return plan.current.holderIds.includes(actor.id);
}

/** This person's own level, when it is still waiting behind someone else's. */
export function ownLevelLater(actor: Actor | null, plan: ReviewPlan): PlanLevel | null {
  if (!actor || plan.current === null) {
    return null;
  }

  return (
    plan.waiting.find(
      (level) => level.key !== plan.current?.key && level.holderIds.includes(actor.id),
    ) ?? null
  );
}

/* ── Reading it from the database ─────────────────────────────────────────── */

/** The office's review ranks with who holds each, minus its Heads. */
export async function officeReviewRanks(departmentId: number): Promise<OfficeRank[]> {
  const ranks = await db.department_ranks.findMany({
    where: { department_id: id(departmentId), reviews_internal: true },
    orderBy: [{ level: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      title: true,
      level: true,
      users: {
        where: { deleted_at: null, is_active: true, department_id: id(departmentId) },
        orderBy: { name: 'asc' },
        select: { id: true, name: true },
      },
    },
  });

  if (ranks.length === 0) {
    return [];
  }

  // A Head who still carries a rank decides rather than reviews, so they do
  // not count as holding it (a rank held only by a Head is vacant).
  const heads = new Set(
    (await usersWithPermission('act on internal requests', departmentId)).map((head) => head.id),
  );

  return ranks.map((rank) => {
    const holders = rank.users.filter((user) => !heads.has(toId(user.id)));

    return {
      id: toId(rank.id),
      title: rank.title,
      level: rank.level,
      holderIds: holders.map((user) => toId(user.id)),
      holderNames: holders.map((user) => user.name),
    };
  });
}

async function recordsFor(stepIds: number[]): Promise<Map<number, ReviewRecord[]>> {
  const byStep = new Map<number, ReviewRecord[]>();

  if (stepIds.length === 0) {
    return byStep;
  }

  const rows = await db.request_step_reviews.findMany({
    where: { request_step_id: { in: stepIds.map((stepId) => id(stepId)) } },
    orderBy: [{ level: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      request_step_id: true,
      rank_id: true,
      rank_title: true,
      level: true,
      status: true,
      recommendation: true,
      remarks: true,
      signature_path: true,
      reviewer_id: true,
      acted_at: true,
      reviewer: { select: { name: true } },
    },
  });

  for (const row of rows) {
    const stepId = toId(row.request_step_id);

    byStep.set(stepId, [
      ...(byStep.get(stepId) ?? []),
      {
        id: toId(row.id),
        rankId: row.rank_id === null ? null : toId(row.rank_id),
        title: row.rank_title,
        level: row.level,
        status: row.status,
        recommendation: row.recommendation,
        remarks: row.remarks,
        signaturePath: row.signature_path,
        reviewerId: row.reviewer_id === null ? null : toId(row.reviewer_id),
        reviewerName: row.reviewer?.name ?? null,
        actedAt: row.acted_at,
      },
    ]);
  }

  return byStep;
}

/** The ladder for one hop. */
export async function reviewPlanFor(step: StepRef): Promise<ReviewPlan> {
  const open = step.status === STEP_STATUS.Current;
  const [ranks, records] = await Promise.all([
    open ? officeReviewRanks(step.department_id) : Promise.resolve([]),
    recordsFor([step.id]),
  ]);

  return buildPlan(ranks, records.get(step.id) ?? [], open);
}

/**
 * The ladders for many hops in one go — a request's whole chain, or every
 * request sitting at one office — reading each office's ranks once.
 */
export async function reviewPlansFor(steps: StepRef[]): Promise<Map<number, ReviewPlan>> {
  const plans = new Map<number, ReviewPlan>();

  if (steps.length === 0) {
    return plans;
  }

  const openOffices = [
    ...new Set(
      steps.filter((step) => step.status === STEP_STATUS.Current).map((step) => step.department_id),
    ),
  ];

  const [records, rankLists] = await Promise.all([
    recordsFor(steps.map((step) => step.id)),
    Promise.all(openOffices.map((office) => officeReviewRanks(office))),
  ]);

  const ranksByOffice = new Map(openOffices.map((office, index) => [office, rankLists[index]]));

  for (const step of steps) {
    const open = step.status === STEP_STATUS.Current;

    plans.set(
      step.id,
      buildPlan(
        open ? (ranksByOffice.get(step.department_id) ?? []) : [],
        records.get(step.id) ?? [],
        open,
      ),
    );
  }

  return plans;
}

/**
 * The ladder as the request page draws it. `received` false (the office has
 * not taken the request in yet) shows every level as waiting, none as
 * reviewing now: nobody can review what has not arrived.
 */
export function planView(plan: ReviewPlan, received = true): ReviewLevelView[] {
  return plan.levels.map((level) => ({
    key: level.key,
    title: level.title,
    level: level.level,
    state: level.state,
    isCurrent: received && plan.current?.key === level.key,
    holders: level.holderNames,
    reviewer: level.record?.reviewerName ?? null,
    recommendation:
      level.record && isRecommendation(level.record.recommendation)
        ? level.record.recommendation
        : null,
    remarks: level.record?.remarks ?? null,
    actedAt: level.record?.actedAt ? formatNaive(level.record.actedAt, 'M j, Y g:i A') : null,
    signatureUrl: level.record?.signaturePath
      ? routes.requestStepReviewSignature(level.record.id)
      : null,
  }));
}

/* ── Writing ───────────────────────────────────────────────────────────────── */

/**
 * The Head decided while levels were still waiting: record each as bypassed,
 * under the Head's name, so the trail shows they were passed over on purpose.
 * Returns their titles for the decision's summary line.
 */
export async function recordBypass(
  stepId: number,
  plan: ReviewPlan,
  head: Actor,
): Promise<string[]> {
  const skipped = plan.waiting.filter((level) => level.rankId !== null);

  if (skipped.length === 0) {
    return [];
  }

  await db.request_step_reviews.createMany({
    data: skipped.map((level) => ({
      request_step_id: id(stepId),
      rank_id: id(level.rankId as number),
      rank_title: level.title,
      level: level.level,
      status: REVIEW_STATUS.Bypassed,
      reviewer_id: id(head.id),
      acted_at: now(),
      created_at: now(),
      updated_at: now(),
    })),
    // Someone at that level signing in the same instant keeps their signature.
    skipDuplicates: true,
  });

  return skipped.map((level) => level.title);
}

/* ── Who hears about it ───────────────────────────────────────────────────── */

type DocumentLike = {
  id: number;
  tracking_number: string;
  document_type: string;
  purpose?: string | null;
};

function subject(document: DocumentLike): string {
  return document.purpose ?? document.document_type;
}

export function reviewAwaiting(
  document: DocumentLike,
  title: string,
  office: string,
): NotificationData {
  return {
    event: 'internal_review',
    title: 'Internal request awaiting your review',
    body: `${subject(document)} — ${title} review at ${office}.`,
    url: routes.requestsShow(document.id),
    tracking_number: document.tracking_number,
  };
}

export function reviewComplete(document: DocumentLike, office: string): NotificationData {
  return {
    event: 'internal_review_complete',
    title: 'Office review complete',
    body: `${subject(document)} — every review level at ${office} has signed. It is ready for the decision.`,
    url: routes.requestsShow(document.id),
    tracking_number: document.tracking_number,
  };
}

/**
 * Bell whoever's turn it is now: the holders of the level waiting, or, once the
 * last level has signed, the people who decide. Called when the office receives
 * the request and after each signature. With no levels at all nobody extra is
 * belled — the office's Heads already heard when it arrived.
 */
export async function tellTheReviewers(
  document: DocumentLike,
  step: StepRef & { recipient_id: number | null; officeName: string },
  actorId: number,
): Promise<void> {
  const plan = await reviewPlanFor(step);

  if (plan.current) {
    const people = plan.current.holderIds.filter((person) => person !== actorId);

    if (people.length > 0) {
      await notifyMany(people, reviewAwaiting(document, plan.current.title, step.officeName));
    }

    return;
  }

  if (!plan.levels.some((level) => level.state === 'signed')) {
    return;
  }

  const deciders = await hopRecipients(step, actorId);

  if (deciders.length > 0) {
    await notifyMany(deciders, reviewComplete(document, step.officeName));
  }
}
