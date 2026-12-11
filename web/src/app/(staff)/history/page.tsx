import type { Metadata } from 'next';
import Link from 'next/link';
import { AuthenticatedPage } from '@/components/shell/authenticated-page';
import { requireActor } from '@/lib/auth/actor';
import { fromLoose, label as statusLabel } from '@/lib/domain/document-status';
import { PER_PAGE, historyPage, type HistoryFilters } from '@/lib/domain/history';
import { pageList } from '@/components/review/page-list';
import { routes } from '@/lib/routes';
import { formatNaive } from '@/lib/time';
import { HistoryFilterBar } from './filter-bar';
import { HistoryTable, type HistoryDisplayRow } from './history-table';

export const metadata: Metadata = { title: 'History' };

export const dynamic = 'force-dynamic';

/**
 * Completed requests across all departments, searchable and filterable, 15 a
 * page, with per-request activity logs and CSV export.
 */
export default async function HistoryPage({
  searchParams,
}: {
  searchParams: Promise<HistoryFilters & { page?: string }>;
}) {
  const actor = await requireActor();
  const query = await searchParams;
  const filters: HistoryFilters = {
    search: query.search ?? '',
    document_type: query.document_type ?? '',
    department: query.department ?? '',
    from: query.from ?? '',
    to: query.to ?? '',
  };
  const data = await historyPage(actor, Number(query.page ?? 1), filters);
  const active = Object.fromEntries(
    Object.entries(filters).filter(([, value]) => value),
  ) as Record<string, string>;
  const firstIndex = (data.page - 1) * PER_PAGE;

  const displayRows: HistoryDisplayRow[] = data.rows.map((row) => ({
    id: row.id,
    trackingNumber: row.trackingNumber,
    origin: row.origin,
    fileName: row.fileName,
    purpose: row.purpose,
    documentType: row.documentType,
    departmentLabel:
      row.involvedDepartments.length > 1
        ? row.involvedDepartments.join(' → ')
        : row.departmentName ?? '—',
    involvedDepartments: row.involvedDepartments,
    assignedStaff: row.assignedStaff,
    statusLabel: statusLabel(fromLoose(row.status)),
    createdAtLabel: row.createdAt ? formatNaive(row.createdAt, 'M j, Y') : '—',
    completedAtLabel: row.completedAt ? formatNaive(row.completedAt, 'M j, Y') : '—',
    logs: row.logs,
    steps: row.steps,
  }));

  return (
    <AuthenticatedPage title="History">
      <div className="page-shell page-shell-loose">
        <HistoryFilterBar
          filters={filters}
          documentTypes={data.documentTypes}
          departments={data.departments}
          exportUrl={routes.historyExport(active)}
        />

        <div className="panel">
          <HistoryTable rows={displayRows} firstIndex={firstIndex} />

          {data.lastPage > 1 ? (
            <nav className="st-pager foot" aria-label="History pages">
              <span className="st-pager-info">
                {firstIndex + 1}–{Math.min(firstIndex + PER_PAGE, data.total)} of {data.total}
              </span>
              {pageList(data.page, data.lastPage).map((entry, index) =>
                entry === 'gap' ? (
                  <span key={`gap-${index}`} className="st-page" aria-hidden="true">
                    …
                  </span>
                ) : (
                  <Link
                    key={entry}
                    href={routes.history({ ...active, page: String(entry) })}
                    className={`st-page${entry === data.page ? ' on' : ''}`}
                    aria-current={entry === data.page ? 'page' : undefined}
                  >
                    {entry}
                  </Link>
                ),
              )}
            </nav>
          ) : null}
        </div>
      </div>
    </AuthenticatedPage>
  );
}
