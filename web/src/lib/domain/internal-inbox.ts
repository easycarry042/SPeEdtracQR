import type { Prisma } from '@prisma/client';
import { db, id, toId } from '@/lib/db';
import { forHumans, formatNaive, now, toDateString } from '@/lib/time';
import type { Actor } from '@/lib/auth/actor';
import { DocumentStatus, activeValues } from '@/lib/domain/document-status';
import { ORIGIN_INTERNAL } from '@/lib/domain/scope';
import { STEP_STATUS, type RequestStepRow } from '@/lib/domain/request-step';
import { reviewPlansFor } from '@/lib/domain/office-review';
import {
  currentRequestStep,
  currentStepHasCustody,
  internalStatusBand,
  internalStatusLabel,
  isSoftCopy,
} from '@/lib/domain/document';

/**
 * One office's internal (office-to-office) requests, in the three queues the
 * Internal page draws: what awaits the office, what it filed and is still open,
 * and what has closed.
 *
 * An account with no office (a super admin) sees every open request and every
 * closed one.
 */
export type InboxRow = {
  id: number;
  tracking: string;
  purpose: string | null;
  filedBy: string | null;
  filedByCode?: string | null;
  filedByPerson: string | null;
  filedOn: string;
  filedDay?: string | null;
  status: string;
  statusLabel: string;
  band: string;
  isSoftCopy: boolean;
  /** Where it is sitting now, and whether anyone there has taken it in. */
  atOffice: string | null;
  stepAction?: string | null;
  stepAging?: string | null;
  stepStale?: boolean;
  recipient: string | null;
  received: boolean;
  /** Where it is in the holding office's review levels ("Section Chief · 1 of 2"). */
  reviewStage?: string | null;
  /** It is this viewer's review level's turn. */
  reviewIsYours?: boolean;
};

export type Inbox = {
  departmentName: string | null;
  awaiting: InboxRow[];
  filed: InboxRow[];
  closed: InboxRow[];
  search: string;
};

const SELECT = {
  id: true,
  tracking_number: true,
  purpose: true,
  status: true,
  origin: true,
  has_hard_copy: true,
  created_at: true,
  requesting_department_id: true,
  requestingDepartment: { select: { name: true, code: true } },
  creator: { select: { name: true } },
} satisfies Prisma.documentsSelect;

type Source = {
  id: bigint;
  tracking_number: string;
  purpose: string | null;
  status: string;
  origin: string;
  has_hard_copy: boolean;
  created_at: Date | null;
  requesting_department_id: bigint | null;
  requestingDepartment: { name: string; code: string | null } | null;
  creator: { name: string } | null;
};

async function toRow(source: Source): Promise<InboxRow> {
  return (await toRowWithStep(source)).row;
}

async function toRowWithStep(source: Source): Promise<{ row: InboxRow; step: RequestStepRow | null }> {
  const documentId = toId(source.id);
  const step = await currentRequestStep(documentId);
  const received = await currentStepHasCustody(documentId, step);
  const startedAt = step?.started_at ?? null;
  const stale =
    startedAt !== null && Math.abs(now().getTime() - startedAt.getTime()) / 3_600_000 >= 48;

  const row: InboxRow = {
    id: documentId,
    tracking: source.tracking_number,
    purpose: source.purpose,
    filedBy: source.requestingDepartment?.name ?? null,
    filedByCode: source.requestingDepartment?.code ?? null,
    filedByPerson: source.creator?.name ?? null,
    filedOn: source.created_at ? formatNaive(source.created_at, 'M j, Y') : '',
    filedDay: source.created_at ? toDateString(source.created_at) : null,
    status: source.status,
    statusLabel: internalStatusLabel(
      {
        status: source.status,
        requesting_department_id:
          source.requesting_department_id === null ? null : toId(source.requesting_department_id),
      },
      step,
      received,
    ),
    band: internalStatusBand(source),
    isSoftCopy: isSoftCopy(source),
    atOffice: step?.departmentName ?? null,
    stepAction: step?.action ?? null,
    stepAging: startedAt ? forHumans(startedAt) : null,
    stepStale: stale,
    recipient: step?.recipientName ?? null,
    received,
  };

  return { row, step };
}

/**
 * The rows waiting at an office, with where each stands in that office's
 * review levels — read in one go for the whole list.
 */
async function awaitingRows(sources: Source[], actor: Actor): Promise<InboxRow[]> {
  const built = await Promise.all(sources.map(toRowWithStep));
  const open = built.flatMap(({ row, step }) =>
    step && row.received
      ? [{ id: step.id, department_id: step.department_id, status: step.status }]
      : [],
  );
  const plans = await reviewPlansFor(open);

  return built.map(({ row, step }) => {
    const plan = step ? plans.get(step.id) : undefined;

    if (!plan?.current) {
      return row;
    }

    const counted = plan.levels.filter((level) => level.state !== 'vacant');

    return {
      ...row,
      reviewStage: `${plan.current.title} reviewing · ${counted.indexOf(plan.current) + 1} of ${counted.length}`,
      reviewIsYours: plan.current.holderIds.includes(actor.id),
    };
  });
}

export async function inboxFor(actor: Actor, search = ''): Promise<Inbox> {
  const trimmed = search.trim();
  const departmentId = actor.departmentId;

  const base: Prisma.documentsWhereInput = {
    origin: ORIGIN_INTERNAL,
    deleted_at: null,
    ...(trimmed === ''
      ? {}
      : {
          OR: [
            { tracking_number: { contains: trimmed, mode: 'insensitive' } },
            { purpose: { contains: trimmed, mode: 'insensitive' } },
          ],
        }),
  };

  const active = { in: activeValues() };
  const terminal = {
    in: [DocumentStatus.Completed, DocumentStatus.Denied, DocumentStatus.Withdrawn],
  };

  // Open requests: longest waiting first. Closed ones are a record, newest first.
  const oldestFirst: Prisma.documentsOrderByWithRelationInput[] = [{ created_at: 'asc' }, { id: 'asc' }];
  const newestFirst: Prisma.documentsOrderByWithRelationInput = { created_at: 'desc' };

  if (departmentId === null) {
    const [awaiting, closed] = await Promise.all([
      db.documents.findMany({ where: { ...base, status: active }, orderBy: oldestFirst, select: SELECT, take: 200 }),
      db.documents.findMany({ where: { ...base, status: terminal }, orderBy: newestFirst, select: SELECT, take: 200 }),
    ]);

    return {
      departmentName: null,
      awaiting: await awaitingRows(awaiting, actor),
      filed: [],
      closed: await Promise.all(closed.map(toRow)),
      search: trimmed,
    };
  }

  const key = id(departmentId);

  const [awaiting, filed, closed] = await Promise.all([
    // Sitting at this office right now.
    db.documents.findMany({
      where: {
        ...base,
        status: active,
        request_steps: { some: { status: STEP_STATUS.Current, department_id: key } },
      },
      orderBy: oldestFirst,
      select: SELECT,
      take: 200,
    }),

    // Filed by this office and still open.
    db.documents.findMany({
      where: { ...base, status: active, requesting_department_id: key },
      orderBy: oldestFirst,
      select: SELECT,
      take: 200,
    }),

    // Closed history stays office-scoped: filed here or passed through here.
    db.documents.findMany({
      where: {
        ...base,
        status: terminal,
        OR: [
          { requesting_department_id: key },
          { request_steps: { some: { department_id: key } } },
        ],
      },
      orderBy: newestFirst,
      select: SELECT,
      take: 200,
    }),
  ]);

  return {
    departmentName: actor.departmentName,
    awaiting: await awaitingRows(awaiting, actor),
    filed: await Promise.all(filed.map(toRow)),
    closed: await Promise.all(closed.map(toRow)),
    search: trimmed,
  };
}
