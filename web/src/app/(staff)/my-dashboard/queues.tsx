'use client';

import { useEffect, useMemo, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import type { ReviewRow } from '@/lib/domain/request-review';
import { ReviewModal } from '@/components/review/review-modal';
import { RequestTable } from '@/components/review/request-table';
import { Pager } from '@/components/review/pager';
import {
  EMPTY_STAFF_FILTER,
  StaffTableFilter,
  passesStaffFilter,
  staffFilterCount,
  type StaffFilterState,
} from '@/components/review/staff-table-filter';
import { IncomingQueue } from '@/components/review/incoming-queue';
import type { IncomingRow } from '@/lib/domain/quarantine';
import { useCompletedHistory } from '@/components/review/use-completed-history';
import { claimDocument } from '@/app/actions/document';

type Tab = 'incoming' | 'pool' | 'active' | 'department' | 'returned' | 'triage' | 'completed';

const PER_PAGE = 10;

/**
 * The staff cockpit's queues.
 *
 * "Available Pool" displays unassigned requests for their office with one-click "Claim" actions.
 * "My Active" displays requests they are currently handling.
 * "Department Requests" shows all active requests across the department so everyone can see status.
 * "Returned for Revision" highlights requests sent back by the supervisor with notes.
 */
export function StaffQueues({
  incoming,
  openRequests,
  triage,
  active,
  departmentRequests,
  returned,
  completedCount,
  activeTab,
  openTracking,
  initialOpen = null,
}: {
  incoming: IncomingRow[];
  openRequests: ReviewRow[];
  triage: ReviewRow[];
  active: ReviewRow[];
  departmentRequests: ReviewRow[];
  returned: ReviewRow[];
  completedCount: number;
  activeTab: Tab;
  openTracking: string | null;
  initialOpen?: ReviewRow | null;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();

  const [tab, setTab] = useState<Tab>(activeTab);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<StaffFilterState>(EMPTY_STAFF_FILTER);
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<ReviewRow | null>(null);
  const [claimingId, setClaimingId] = useState<number | null>(null);
  const [claimError, setClaimError] = useState('');

  const history = useCompletedHistory(tab === 'completed', query);
  const completed = history.data?.rows ?? [];

  const myAll = useMemo(() => {
    const seen = new Set(triage.map((r) => r.id));
    return [...triage, ...active.filter((r) => !seen.has(r.id))];
  }, [triage, active]);

  const allLocal = useMemo(() => {
    const map = new Map<number, ReviewRow>();
    for (const row of [...openRequests, ...myAll, ...departmentRequests]) {
      map.set(row.id, row);
    }
    return Array.from(map.values());
  }, [openRequests, myAll, departmentRequests]);

  const typeOptions = useMemo(() => {
    const source = tab === 'completed' ? completed : allLocal;
    return source.map((r) => r.documentType);
  }, [tab, completed, allLocal]);

  const matches = useMemo(() => {
    const base =
      tab === 'pool'
        ? openRequests
        : tab === 'triage'
          ? triage
          : tab === 'returned'
            ? returned
            : tab === 'department'
              ? departmentRequests
              : tab === 'active'
                ? myAll
                : completed;
    const needle = query.trim().toLowerCase();

    return base.filter((r) => {
      if (!passesStaffFilter(filter, r.documentType, r.submittedOn)) {
        return false;
      }
      if (tab === 'completed') {
        return true;
      }
      if (!needle) {
        return true;
      }
      return [r.citizenName, r.trackingNumber, r.documentType, r.assignedStaff].some((field) =>
        (field ?? '').toLowerCase().includes(needle),
      );
    });
  }, [tab, openRequests, triage, returned, departmentRequests, myAll, completed, filter, query]);

  const pageCount =
    tab === 'completed'
      ? (history.data?.lastPage ?? 1)
      : Math.max(1, Math.ceil(matches.length / PER_PAGE));
  const total = tab === 'completed' ? (history.data?.total ?? matches.length) : matches.length;
  const current =
    tab === 'completed' ? (history.data?.page ?? 1) : Math.min(page, pageCount);
  const pageItems =
    tab === 'completed'
      ? matches
      : matches.slice((current - 1) * PER_PAGE, current * PER_PAGE);

  useEffect(() => {
    if (!openTracking) {
      return;
    }

    const found =
      [...openRequests, ...triage, ...active, ...departmentRequests, ...completed].find(
        (row) => row.trackingNumber === openTracking,
      ) ?? (initialOpen?.trackingNumber === openTracking ? initialOpen : undefined);

    if (found) {
      setOpen(found);
    }
  }, [openTracking, openRequests, triage, active, departmentRequests, completed, initialOpen]);

  // Keep the open row fresh after an action re-renders the page beneath it.
  useEffect(() => {
    if (!open) {
      return;
    }

    const refreshed = [...openRequests, ...triage, ...active, ...departmentRequests, ...completed].find(
      (row) => row.id === open.id,
    );

    if (refreshed && refreshed !== open) {
      setOpen(refreshed);
    }
  }, [openRequests, triage, active, departmentRequests, completed, open]);

  const handleClaim = async (row: ReviewRow) => {
    if (claimingId) return;
    setClaimError('');
    setClaimingId(row.id);
    try {
      const res = await claimDocument(row.id);
      if (res.ok) {
        router.refresh();
      } else {
        setClaimError(res.message);
      }
    } finally {
      setClaimingId(null);
    }
  };

  const hasFilter = Boolean(query.trim() || staffFilterCount(filter) > 0);

  return (
    <section>
      <div className="st-toolbar mb-4 flex-wrap justify-between gap-3">
        <div className="st-tabs" role="tablist" aria-label="My requests">
          {(
            [
              ['pool', 'Available Pool', openRequests.length],
              ['active', 'My Active', myAll.length],
              ['department', 'Department Requests', departmentRequests.length],
              ['returned', 'Returned for Revision', returned.length],
              ['triage', 'To Accept', triage.length],
              ['incoming', 'Incoming / Unverified', incoming.length],
              ['completed', 'Completed', completedCount],
            ] as const
          ).map(([key, label, count]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              className={tab === key ? 'on' : ''}
              onClick={() => {
                setTab(key as Tab);
                setPage(1);
                const next = new URLSearchParams(params.toString());
                next.set('tab', key);
                router.replace(`${pathname}?${next.toString()}`, { scroll: false });
              }}
            >
              {label} <span className="st-tab-count">{count}</span>
            </button>
          ))}
        </div>

        <div className={tab === 'incoming' ? 'hidden' : 'flex min-w-0 flex-1 items-center justify-end gap-3'}>
          <label htmlFor="staffSearch" className="sr-only">
            Search requests
          </label>
          <div className="st-search">
            <svg
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              viewBox="0 0 24 24"
              aria-hidden="true"
            >
              <circle cx="11" cy="11" r="7" />
              <path strokeLinecap="round" d="m20 20-3.5-3.5" />
            </svg>
            <input
              id="staffSearch"
              type="search"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setPage(1);
              }}
              data-kbd-search
              placeholder="Search"
            />
          </div>

          <StaffTableFilter
            id="staffFilter"
            value={filter}
            onChange={(next) => {
              setFilter(next);
              setPage(1);
            }}
            typeOptions={typeOptions}
          />
        </div>
      </div>

      {claimError ? (
        <p className="mb-3 rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-sm font-semibold text-status-red" role="alert">
          {claimError}
        </p>
      ) : null}

      {tab === 'incoming' ? <IncomingQueue rows={incoming} /> : null}

      <div className={tab === 'incoming' ? 'hidden' : 'st-card'}>
        <RequestTable
          rows={pageItems}
          onOpen={setOpen}
          onClaim={tab === 'pool' || tab === 'department' ? handleClaim : undefined}
          showAssignee={tab === 'department' || tab === 'completed' || tab === 'triage'}
          showStatusPill={tab === 'active' || tab === 'returned' || tab === 'department'}
          dateHeading={tab === 'completed' ? 'Completed' : 'Date'}
          actionLabel={
            tab === 'pool'
              ? 'Inspect'
              : tab === 'returned'
                ? 'Fix & Resubmit'
                : tab === 'triage'
                  ? 'Review'
                  : 'View details'
          }
          loading={tab === 'completed' && history.loading && !history.data}
          emptyTitle={
            tab === 'completed' && history.failed
              ? 'Completed requests could not be loaded'
              : hasFilter
                ? 'No requests match'
                : tab === 'pool'
                  ? 'No unassigned requests in available pool'
                  : tab === 'department'
                    ? 'No active requests in your department'
                    : tab === 'returned'
                      ? 'No requests returned for revision'
                      : tab === 'triage'
                        ? 'Nothing waiting on you'
                        : tab === 'active'
                          ? 'No active requests in progress'
                          : 'Nothing completed yet'
          }
          emptyBody={
            tab === 'completed' && history.failed
              ? 'Check your connection, then open the tab again.'
              : hasFilter
                ? 'Try another search, or loosen the filter.'
                : tab === 'pool'
                  ? 'New unassigned requests in your office will appear here with one-click Claim actions.'
                  : tab === 'department'
                    ? 'Active requests across your department will appear here so all staff can track their status.'
                    : tab === 'returned'
                      ? 'Requests sent back by your supervisor with revision notes will appear here.'
                      : tab === 'triage'
                        ? 'New assignments appear here. Accepting one is what lets it move past Pending.'
                        : tab === 'active'
                          ? 'Accept an assignment or claim an open request to start work on it.'
                          : 'Completed requests in your department appear here.'
          }
        />

        <Pager
          page={current}
          lastPage={pageCount}
          perPage={tab === 'completed' ? (history.data?.perPage ?? PER_PAGE) : PER_PAGE}
          total={total}
          onPage={(target) => {
            if (tab === 'completed') {
              void history.load(target);
            } else {
              setPage(target);
            }
          }}
          disabled={tab === 'completed' && history.loading}
        />
      </div>

      {open ? (
        <ReviewModal
          row={open}
          mode="staff"
          assignableStaff={[]}
          onClose={() => {
            setOpen(null);

            if (tab === 'completed') {
              void history.reload();
            }
          }}
        />
      ) : null}
    </section>
  );
}
