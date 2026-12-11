import type { Prisma } from '@prisma/client';
import { db, id, toId } from '@/lib/db';
import { SUBJECT, hydrateActivity } from '@/lib/activity';
import type { Actor } from '@/lib/auth/actor';
import { DocumentStatus } from '@/lib/domain/document-status';
import { ORIGIN_INTERNAL } from '@/lib/domain/scope';
import { formatNaive, parseNaive, startOfDay } from '@/lib/time';

/**
 * Archive of finished work across the city: completed requests from every
 * department (both citizen requests and completed internal requests), together
 * with their activity and routing logs.
 */
export const PER_PAGE = 15;

export type HistoryFilters = {
  search?: string;
  document_type?: string;
  department?: string;
  from?: string;
  to?: string;
};

export type HistoryLogEntry = {
  id: number;
  description: string;
  causerName: string | null;
  causerRole: string | null;
  time: string;
};

export type HistoryStepEntry = {
  order: number;
  office: string;
  officeCode: string;
  action: string;
  status: string;
  actedBy: string | null;
  actedAt: string | null;
  remarks: string | null;
};

export type HistoryDepartmentOption = {
  id: number;
  name: string;
  code: string;
};

export type HistoryRow = {
  id: number;
  trackingNumber: string;
  origin: string;
  fileName: string;
  purpose: string | null;
  documentType: string;
  departmentName: string | null;
  departmentCode: string | null;
  involvedDepartments: string[];
  assignedStaff: string | null;
  status: string;
  createdAt: Date | null;
  completedAt: Date | null;
  logs: HistoryLogEntry[];
  steps: HistoryStepEntry[];
};

function scope(_actor: Actor): Prisma.documentsWhereInput {
  return { deleted_at: null, status: DocumentStatus.Completed };
}

function filtered(actor: Actor, filters: HistoryFilters): Prisma.documentsWhereInput {
  const where: Prisma.documentsWhereInput[] = [scope(actor)];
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

  const departmentId = Number(filters.department);
  if (Number.isInteger(departmentId) && departmentId > 0) {
    where.push({
      OR: [
        { department_id: id(departmentId) },
        { requesting_department_id: id(departmentId) },
        { request_steps: { some: { department_id: id(departmentId) } } },
      ],
    });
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

export async function historyPage(
  actor: Actor,
  requestedPage: number,
  filters: HistoryFilters,
): Promise<{
  rows: HistoryRow[];
  page: number;
  lastPage: number;
  total: number;
  documentTypes: string[];
  departments: HistoryDepartmentOption[];
}> {
  const where = filtered(actor, filters);
  const baseScope = scope(actor);

  const [total, types, deptRows] = await Promise.all([
    db.documents.count({ where }),
    db.documents.findMany({
      where: baseScope,
      distinct: ['document_type'],
      orderBy: { document_type: 'asc' },
      select: { document_type: true },
    }),
    db.departments?.findMany
      ? db.departments.findMany({
          where: { is_active: true },
          orderBy: { name: 'asc' },
          select: { id: true, name: true, code: true },
        })
      : Promise.resolve([]),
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
      department: { select: { name: true, code: true } },
      requestingDepartment: { select: { name: true, code: true } },
      assignee: { select: { name: true } },
    },
  });

  const docIds = documents.map((d) => d.id);
  const internalDocIds = documents.filter((d) => d.origin === ORIGIN_INTERNAL).map((d) => d.id);

  const [rawLogs, rawSteps] = await Promise.all([
    docIds.length > 0 && db.activity_log?.findMany
      ? db.activity_log.findMany({
          where: { subject_type: SUBJECT.Document, subject_id: { in: docIds } },
          orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
        })
      : Promise.resolve([]),
    internalDocIds.length > 0 && db.request_steps?.findMany
      ? db.request_steps.findMany({
          where: { document_id: { in: internalDocIds } },
          orderBy: [{ step_order: 'asc' }, { id: 'asc' }],
          select: {
            document_id: true,
            step_order: true,
            action: true,
            status: true,
            acted_at: true,
            remarks: true,
            department: { select: { name: true, code: true } },
            actor: { select: { name: true } },
          },
        })
      : Promise.resolve([]),
  ]);

  const hydratedLogs = rawLogs.length > 0 ? await hydrateActivity(rawLogs) : [];
  const logsByDoc = new Map<number, HistoryLogEntry[]>();

  for (const entry of hydratedLogs) {
    if (entry.subjectId === null) {
      continue;
    }

    const list = logsByDoc.get(entry.subjectId) ?? [];
    list.push({
      id: entry.id,
      description: entry.description,
      causerName: entry.causerName,
      causerRole: entry.causerRole ?? null,
      time: entry.createdAt ? formatNaive(entry.createdAt, 'M j, Y g:i A') : '',
    });
    logsByDoc.set(entry.subjectId, list);
  }

  const stepsByDoc = new Map<number, HistoryStepEntry[]>();

  for (const step of rawSteps) {
    const docId = toId(step.document_id);
    const list = stepsByDoc.get(docId) ?? [];
    list.push({
      order: step.step_order,
      office: step.department.name,
      officeCode: step.department.code,
      action: step.action,
      status: step.status,
      actedBy: step.actor?.name ?? null,
      actedAt: step.acted_at ? formatNaive(step.acted_at, 'M j, Y g:i A') : null,
      remarks: step.remarks,
    });
    stepsByDoc.set(docId, list);
  }

  return {
    rows: documents.map((document) => {
      const docId = toId(document.id);
      const steps = stepsByDoc.get(docId) ?? [];
      const dept = document.department ?? document.requestingDepartment ?? null;
      const involved = [
        ...(dept?.name ? [dept.name] : []),
        ...steps.map((s) => s.office),
      ];
      const uniqueInvolved = [...new Set(involved)];

      return {
        id: docId,
        trackingNumber: document.tracking_number,
        origin: document.origin ?? 'external',
        fileName:
          document.citizen_name ||
          document.purpose ||
          `File ${document.tracking_number.slice(-5)}`,
        purpose: document.purpose ?? null,
        documentType: document.document_type,
        departmentName: dept?.name ?? (uniqueInvolved[0] ?? null),
        departmentCode: dept?.code ?? null,
        involvedDepartments: uniqueInvolved,
        assignedStaff: document.assignee?.name ?? null,
        status: document.status,
        createdAt: document.created_at,
        completedAt: document.completed_at,
        logs: logsByDoc.get(docId) ?? [],
        steps,
      };
    }),
    page,
    lastPage,
    total,
    documentTypes: types.map((row) => row.document_type),
    departments: deptRows.map((d) => ({
      id: toId(d.id),
      name: d.name,
      code: d.code,
    })),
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
