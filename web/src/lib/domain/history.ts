import type { Prisma } from '@prisma/client';
import { db, id, toId } from '@/lib/db';
import { SUBJECT, hydrateActivity } from '@/lib/activity';
import { describeRows, isEmptyUpdate } from '@/lib/domain/activity-line';
import type { Actor } from '@/lib/auth/actor';
import { DocumentStatus } from '@/lib/domain/document-status';
import { TIMELINE_KIND, wordActivity, type TimelineKind } from '@/lib/domain/history-timeline';
import { STEP_STATUS } from '@/lib/domain/request-step';
import { ORIGIN_INTERNAL } from '@/lib/domain/scope';
import { formatNaive, parseNaive, startOfDay } from '@/lib/time';

/**
 * Archive of finished work across the city: completed requests from every
 * department, internal and citizen requests listed apart, each with its route
 * and its activity.
 */
export const PER_PAGE = 15;

export type HistoryTab = 'internal' | 'citizen';

/** Internal Requests is the first tab, so it is also where an unmarked link lands. */
export function historyTab(value: string | null | undefined): HistoryTab {
  return value === 'citizen' ? 'citizen' : 'internal';
}

export type HistoryFilters = {
  tab?: string;
  search?: string;
  document_type?: string;
  /** Citizen tab: the office that handled it. Internal tab: any office it was filed by or passed through. */
  department?: string;
  /** Internal tab only: the office that filed it. */
  filed_by?: string;
  /** Citizen tab only: the staff member it is assigned to. */
  handler?: string;
  from?: string;
  to?: string;
};

export type HistoryTimelineEntry = {
  key: string;
  kind: TimelineKind;
  title: string;
  detail: string | null;
  /** Who did it; null when the record names nobody. */
  who: string | null;
  /** Their role and office. */
  whoNote: string | null;
  date: string | null;
  time: string | null;
};

export type HistoryRouteStop = {
  key: string;
  office: string;
  state: 'done' | 'returned' | 'waiting';
};

export type HistoryOption = {
  id: number;
  name: string;
};

export type HistoryRow = {
  id: number;
  trackingNumber: string;
  isInternal: boolean;
  citizenName: string | null;
  purpose: string | null;
  documentType: string;
  /** The office that handled a citizen request, or that filed an internal one. */
  officeName: string | null;
  /** Who had it last, and where they work. */
  handlerName: string | null;
  handlerOffice: string | null;
  status: string;
  createdAt: Date | null;
  completedAt: Date | null;
  claimedAt: Date | null;
  route: HistoryRouteStop[];
  timeline: HistoryTimelineEntry[];
};

/** Completed requests of one tab. Each request is in exactly one of the two. */
function scope(_actor: Actor, filters: HistoryFilters): Prisma.documentsWhereInput {
  return {
    deleted_at: null,
    status: DocumentStatus.Completed,
    origin: historyTab(filters.tab) === 'internal' ? ORIGIN_INTERNAL : { not: ORIGIN_INTERNAL },
  };
}

function positiveId(value: string | undefined): bigint | null {
  const number = Number(value);

  return Number.isInteger(number) && number > 0 ? id(number) : null;
}

function filtered(actor: Actor, filters: HistoryFilters): Prisma.documentsWhereInput {
  const where: Prisma.documentsWhereInput[] = [scope(actor, filters)];
  const search = filters.search?.trim() ?? '';

  if (search !== '') {
    where.push({
      OR: [
        { tracking_number: { contains: search, mode: 'insensitive' } },
        { citizen_name: { contains: search, mode: 'insensitive' } },
        { document_type: { contains: search, mode: 'insensitive' } },
        { purpose: { contains: search, mode: 'insensitive' } },
        { department: { is: { name: { contains: search, mode: 'insensitive' } } } },
        { requestingDepartment: { is: { name: { contains: search, mode: 'insensitive' } } } },
      ],
    });
  }

  if (filters.document_type) {
    where.push({ document_type: filters.document_type });
  }

  const internal = historyTab(filters.tab) === 'internal';
  const departmentId = positiveId(filters.department);

  if (departmentId !== null) {
    where.push(
      internal
        ? {
            OR: [
              { department_id: departmentId },
              { requesting_department_id: departmentId },
              { request_steps: { some: { department_id: departmentId } } },
            ],
          }
        : { department_id: departmentId },
    );
  }

  // Each tab reads only its own extra filter, so one left over in the address
  // from the other tab cannot empty the list.
  const filedBy = internal ? positiveId(filters.filed_by) : null;
  const handler = internal ? null : positiveId(filters.handler);

  if (filedBy !== null) {
    where.push({ requesting_department_id: filedBy });
  }

  if (handler !== null) {
    where.push({ assigned_to: handler });
  }

  const from = filters.from ? parseNaive(filters.from) : null;
  const to = filters.to ? parseNaive(filters.to) : null;

  if (from) {
    where.push({ created_at: { gte: startOfDay(from) } });
  }

  if (to) {
    where.push({ created_at: { lt: new Date(startOfDay(to).getTime() + 86_400_000) } });
  }

  return { AND: where };
}

/** The recorded activity of these requests, latest first, in words. */
async function timelinesFor(
  documentIds: bigint[],
  steps: StepRecord[],
): Promise<Map<number, HistoryTimelineEntry[]>> {
  const timelines = new Map<number, HistoryTimelineEntry[]>();

  if (documentIds.length === 0) {
    return timelines;
  }

  const rawLogs = await db.activity_log.findMany({
    where: { subject_type: SUBJECT.Document, subject_id: { in: documentIds } },
    orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
  });
  const logs = await describeRows((await hydrateActivity(rawLogs)).filter((row) => !isEmptyUpdate(row)));

  const causerIds = [...new Set(logs.map((row) => row.causerId).filter((value) => value !== null))];
  const causers =
    causerIds.length === 0
      ? []
      : await db.users.findMany({
          where: { id: { in: causerIds.map((value) => id(value)) } },
          select: { id: true, department: { select: { name: true } } },
        });
  const offices = new Map(causers.map((user) => [toId(user.id), user.department?.name ?? null]));
  const stepsById = new Map(steps.map((step) => [toId(step.id), step]));
  const told = new Set<number>();
  const dated: Array<{ documentId: number; at: number; entry: HistoryTimelineEntry }> = [];

  for (const log of logs) {
    if (log.subjectId === null) {
      continue;
    }

    // Only a decision closes the step; a review level's sign-off points at the
    // same step but carries its own remarks.
    const stepId = Number(log.properties?.step_id);
    const step = log.properties?.rank === undefined ? stepsById.get(stepId) : undefined;
    const isEdit = log.event === 'updated' || log.event === 'created';
    const wording = isEdit
      ? { kind: TIMELINE_KIND.Note, title: log.action, detail: log.detail }
      : wordActivity(log.description);
    let detail = wording.detail;

    if (step) {
      told.add(stepId);

      // An approval's remarks are kept on the step, not in the log line.
      if (step.remarks && !log.description.includes(step.remarks)) {
        detail = [detail, step.remarks].filter(Boolean).join(' · ');
      }
    }

    const byCitizen = log.causerId === null && log.description.startsWith('Citizen ');

    // An act on a route step names the office it was done for; otherwise it is
    // the person's own office.
    const actedFor = log.properties?.step_id === undefined ? null : log.properties.department;
    const office =
      step?.department.name ??
      (typeof actedFor === 'string'
        ? actedFor
        : log.causerId === null
          ? null
          : (offices.get(log.causerId) ?? null));

    dated.push({
      documentId: log.subjectId,
      at: log.createdAt?.getTime() ?? 0,
      entry: {
        key: `log-${log.id}`,
        kind: wording.kind,
        title: wording.title,
        detail,
        who: byCitizen
          ? 'Citizen'
          : log.causerId === null && BY_SYSTEM.test(log.description)
            ? 'System'
            : log.causerName,
        whoNote:
          log.causerId === null
            ? null
            : [log.causerRole, office].filter(Boolean).join(', ') || null,
        ...stamp(log.createdAt),
      },
    });
  }

  // A hop that no log line speaks for: a folder passed on by the next office's
  // scan, or an older request. The step itself is the record.
  // Last hop first, to match the rest of the timeline.
  for (const step of [...steps].reverse()) {
    const isOpen = step.status === STEP_STATUS.Current || step.status === STEP_STATUS.Pending;

    if (told.has(toId(step.id)) || (!isOpen && step.acted_at === null)) {
      continue;
    }

    const closed = STEP_WORDING[step.status];

    if (!isOpen && !closed) {
      continue;
    }

    dated.push({
      documentId: toId(step.document_id),
      at: isOpen ? Number.POSITIVE_INFINITY : (step.acted_at?.getTime() ?? 0),
      entry: {
        key: `step-${toId(step.id)}`,
        kind: closed?.kind ?? TIMELINE_KIND.Waiting,
        title: closed ? `${closed.verb} ${step.department.name}` : `Waiting at ${step.department.name}`,
        detail: [step.action, step.remarks].filter(Boolean).join(' · ') || null,
        who: step.actor?.name ?? null,
        whoNote: step.actor ? step.department.name : null,
        ...stamp(isOpen ? null : step.acted_at),
      },
    });
  }

  // Stable: entries of the same second keep the log's own order.
  dated.sort((a, b) => (a.at === b.at ? 0 : b.at > a.at ? 1 : -1));

  for (const { documentId, entry } of dated) {
    timelines.set(documentId, [...(timelines.get(documentId) ?? []), entry]);
  }

  return timelines;
}

/** What the system does by itself. Other unsigned lines (bookings) were a person's act, unnamed. */
const BY_SYSTEM = /^(Automatically |Auto-|Returned to the office pool|Emailed |Texted |Hold overdue)/;

const STEP_WORDING: Record<string, { kind: TimelineKind; verb: string } | undefined> = {
  [STEP_STATUS.Approved]: { kind: TIMELINE_KIND.Approved, verb: 'Approved at' },
  [STEP_STATUS.Forwarded]: { kind: TIMELINE_KIND.Forwarded, verb: 'Passed on by' },
  [STEP_STATUS.Returned]: { kind: TIMELINE_KIND.Returned, verb: 'Returned for revision at' },
  [STEP_STATUS.Denied]: { kind: TIMELINE_KIND.Declined, verb: 'Declined at' },
};

function stamp(at: Date | null): { date: string | null; time: string | null } {
  return at === null
    ? { date: null, time: null }
    : { date: formatNaive(at, 'M j, Y'), time: formatNaive(at, 'g:i A') };
}

const STEP_SELECT = {
  id: true,
  document_id: true,
  action: true,
  status: true,
  acted_at: true,
  remarks: true,
  department: { select: { name: true } },
  actor: { select: { name: true } },
} satisfies Prisma.request_stepsSelect;

type StepRecord = Prisma.request_stepsGetPayload<{ select: typeof STEP_SELECT }>;

/** The offices in the order the request went through them, starting where it was filed. */
function routeOf(filedBy: string | null, steps: StepRecord[]): HistoryRouteStop[] {
  const stops: HistoryRouteStop[] = steps
    .filter((step) => step.status !== STEP_STATUS.Skipped)
    .map((step) => ({
      key: String(toId(step.id)),
      office: step.department.name,
      state:
        step.status === STEP_STATUS.Pending || step.status === STEP_STATUS.Current
          ? 'waiting'
          : step.status === STEP_STATUS.Returned || step.status === STEP_STATUS.Denied
            ? 'returned'
            : 'done',
    }));

  // Older requests recorded the filing office as their first hop already.
  return filedBy !== null && stops[0]?.office !== filedBy
    ? [{ key: 'filed', office: filedBy, state: 'done' }, ...stops]
    : stops;
}

export async function historyPage(
  actor: Actor,
  requestedPage: number,
  filters: HistoryFilters,
): Promise<{
  tab: HistoryTab;
  rows: HistoryRow[];
  page: number;
  lastPage: number;
  total: number;
  documentTypes: string[];
  departments: HistoryOption[];
  handlers: HistoryOption[];
}> {
  const tab = historyTab(filters.tab);
  const where = filtered(actor, filters);
  const baseScope = scope(actor, filters);

  const [total, types, departments, assignees] = await Promise.all([
    db.documents.count({ where }),
    db.documents.findMany({
      where: baseScope,
      distinct: ['document_type'],
      orderBy: { document_type: 'asc' },
      select: { document_type: true },
    }),
    db.departments.findMany({
      where: { is_active: true },
      orderBy: { name: 'asc' },
      select: { id: true, name: true },
    }),
    tab === 'internal'
      ? Promise.resolve([])
      : db.documents.findMany({
          where: { ...baseScope, assigned_to: { not: null } },
          distinct: ['assigned_to'],
          select: { assignee: { select: { id: true, name: true } } },
        }),
  ]);

  const lastPage = Math.max(1, Math.ceil(total / PER_PAGE));
  const page = Math.min(Math.max(1, Math.floor(requestedPage) || 1), lastPage);

  const documents = await db.documents.findMany({
    where,
    orderBy: [{ completed_at: { sort: 'desc', nulls: 'last' } }, { created_at: 'desc' }],
    skip: (page - 1) * PER_PAGE,
    take: PER_PAGE,
    select: {
      id: true,
      tracking_number: true,
      origin: true,
      citizen_name: true,
      purpose: true,
      document_type: true,
      status: true,
      created_at: true,
      completed_at: true,
      claimed_at: true,
      department: { select: { name: true } },
      requestingDepartment: { select: { name: true } },
      assignee: { select: { name: true, department: { select: { name: true } } } },
    },
  });

  const documentIds = documents.map((document) => document.id);
  const steps =
    tab === 'internal' && documentIds.length > 0
      ? await db.request_steps.findMany({
          where: { document_id: { in: documentIds } },
          orderBy: [{ step_order: 'asc' }, { id: 'asc' }],
          select: STEP_SELECT,
        })
      : [];
  const timelines = await timelinesFor(documentIds, steps);

  return {
    tab,
    rows: documents.map((document) => {
      const documentId = toId(document.id);
      const isInternal = document.origin === ORIGIN_INTERNAL;
      const own = steps.filter((step) => step.document_id === document.id);
      // An internal request has no assignee: whoever acted on it last had it.
      const lastActed = own
        .filter((step) => step.actor !== null && step.acted_at !== null)
        .sort((a, b) => (b.acted_at?.getTime() ?? 0) - (a.acted_at?.getTime() ?? 0))[0];
      const officeName = isInternal
        ? (document.requestingDepartment?.name ?? document.department?.name ?? null)
        : (document.department?.name ?? null);

      return {
        id: documentId,
        trackingNumber: document.tracking_number,
        isInternal,
        citizenName: document.citizen_name ?? null,
        purpose: document.purpose ?? null,
        documentType: document.document_type,
        officeName,
        handlerName: document.assignee?.name ?? lastActed?.actor?.name ?? null,
        handlerOffice: document.assignee
          ? (document.assignee.department?.name ?? null)
          : (lastActed?.department.name ?? null),
        status: document.status,
        createdAt: document.created_at,
        completedAt: document.completed_at,
        claimedAt: document.claimed_at,
        route: isInternal ? routeOf(officeName, own) : [],
        timeline: timelines.get(documentId) ?? [],
      };
    }),
    page,
    lastPage,
    total,
    documentTypes: types.map((row) => row.document_type),
    departments: departments.map((office) => ({ id: toId(office.id), name: office.name })),
    handlers: assignees
      .flatMap((row) => (row.assignee ? [{ id: toId(row.assignee.id), name: row.assignee.name }] : []))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}

/** Every matching row, for `history.export`. */
export async function historyExportRows(actor: Actor, filters: HistoryFilters) {
  return db.documents.findMany({
    where: filtered(actor, filters),
    orderBy: [{ completed_at: { sort: 'desc', nulls: 'last' } }, { created_at: 'desc' }],
    select: {
      tracking_number: true,
      document_type: true,
      citizen_name: true,
      purpose: true,
      status: true,
      created_at: true,
      completed_at: true,
      department: { select: { name: true } },
      requestingDepartment: { select: { name: true } },
      assignee: { select: { name: true } },
    },
  });
}
