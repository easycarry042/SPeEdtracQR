import type { Metadata } from 'next';
import Link from 'next/link';
import { AuthenticatedPage } from '@/components/shell/authenticated-page';
import { requireActor } from '@/lib/auth/actor';
import { fromLoose, label as statusLabel } from '@/lib/domain/document-status';
import { PER_PAGE, historyPage, historyTab, type HistoryFilters } from '@/lib/domain/history';
import { pageList } from '@/components/review/page-list';
import { routes } from '@/lib/routes';
import { formatNaive } from '@/lib/time';
import { HistoryFilterBar } from './filter-bar';
import { HistoryTable, type HistoryDisplayRow } from './history-table';

export const metadata: Metadata = { title: 'History' };

export const dynamic = 'force-dynamic';

const TABS = [
  { key: 'internal', label: 'Internal Requests' },
  { key: 'citizen', label: 'Citizen Requests' },
] as const;

const stamp = (at: Date | null): string | null => (at ? formatNaive(at, 'M j, Y · g:i A') : null);

/**
 * Completed requests across all departments, 15 a page: internal and citizen
 * requests in a tab each, with their own filters and CSV export. Opening one
 * shows its details and everything recorded on it.
 */
export default async function HistoryPage({
  searchParams,
}: {
  searchParams: Promise<HistoryFilters & { page?: string }>;
}) {
  const actor = await requireActor();
  const query = await searchParams;
  const tab = historyTab(query.tab);
  const filters: HistoryFilters = {
    tab,
    search: query.search ?? '',
    document_type: query.document_type ?? '',
    department: query.department ?? '',
    filed_by: tab === 'internal' ? (query.filed_by ?? '') : '',
    handler: tab === 'citizen' ? (query.handler ?? '') : '',
    from: query.from ?? '',
    to: query.to ?? '',
  };
  const data = await historyPage(actor, Number(query.page ?? 1), filters);
  const active = Object.fromEntries(
    Object.entries(filters).filter(([, value]) => value),
  ) as Record<string, string>;
  const firstIndex = (data.page - 1) * PER_PAGE;

  const rows: HistoryDisplayRow[] = data.rows.map((row) => ({
    id: row.id,
    trackingNumber: row.trackingNumber,
    isInternal: row.isInternal,
    citizenName: row.citizenName,
    purpose: row.purpose,
    documentType: row.documentType,
    officeName: row.officeName,
    handlerName: row.handlerName,
    handlerOffice: row.handlerOffice,
    // Nobody claims an internal request, so "Ready for Claim" would mislead.
    statusLabel: row.isInternal ? 'Completed' : statusLabel(fromLoose(row.status)),
    submittedAt: stamp(row.createdAt),
    completedAt: stamp(row.completedAt),
    completedOn: row.completedAt ? formatNaive(row.completedAt, 'M j, Y') : null,
    claimedAt: stamp(row.claimedAt),
    route: row.route,
    timeline: row.timeline,
  }));

  return (
    <AuthenticatedPage title="History">
      <div className="page-shell page-shell-loose">
        <div className="hs-bar">
          <nav className="st-tabs" aria-label="Kind of request">
            {TABS.map((entry) => (
              <Link
                key={entry.key}
                href={routes.history({ tab: entry.key })}
                className={entry.key === tab ? 'on' : undefined}
                aria-current={entry.key === tab ? 'page' : undefined}
              >
                {entry.label}
              </Link>
            ))}
          </nav>

          <HistoryFilterBar
            key={tab}
            tab={tab}
            filters={filters}
            documentTypes={data.documentTypes}
            departments={data.departments}
            handlers={data.handlers}
            exportUrl={routes.historyExport(active)}
          />
        </div>

        <div className="st-card">
          <HistoryTable
            key={tab}
            tab={tab}
            rows={rows}
            filtered={Object.keys(active).some((field) => field !== 'tab')}
          />

          {data.total > 0 ? (
            <nav className="st-pager" aria-label="History pages">
              <span className="st-pager-info">
                Showing {firstIndex + 1}–{Math.min(firstIndex + PER_PAGE, data.total)} of {data.total}
              </span>
              {data.lastPage > 1
                ? pageList(data.page, data.lastPage).map((entry, index) =>
                    entry === 'gap' ? (
                      <span key={`gap-${index}`} className="px-1 text-ink-soft" aria-hidden="true">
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
                  )
                : null}
            </nav>
          ) : null}
        </div>
      </div>
    </AuthenticatedPage>
  );
}
