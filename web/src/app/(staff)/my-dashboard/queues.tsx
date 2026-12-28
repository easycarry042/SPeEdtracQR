'use client';

import { useEffect, useMemo, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import type { ReviewRow } from '@/lib/domain/request-review';
import { queueOf, type StaffQueue, type StaffView } from '@/lib/domain/staff-queue';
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
import { claimDocument } from '@/app/actions/document';

const PER_PAGE = 10;

/** How often the lists re-read, so a colleague's accept or a reassignment shows by itself. */
const REFRESH_MS = 30_000;

const TABS: ReadonlyArray<{ key: StaffQueue; label: string; emptyTitle: string; emptyBody: string }> = [
  {
    key: 'pending',
    label: 'Pending',
    emptyTitle: 'No pending requests',
    emptyBody: 'New requests that nobody has started yet appear here.',
  },
  {
    key: 'ongoing',
    label: 'Ongoing',
    emptyTitle: 'No ongoing requests',
    emptyBody: 'A request moves here once a staff member accepts it.',
  },
  {
    key: 'returned',
    label: 'Returned for Revisions',
    emptyTitle: 'No requests returned for revisions',
    emptyBody: 'Requests sent back to the citizen, or back to staff by the supervisor, appear here.',
  },
];

/**
 * The staff cockpit's queues: Pending, Ongoing and Returned for Revisions, each
 * over the whole office ("All") or only this person's ("Assigned to me").
 */
export function StaffQueues({
  rows,
  incoming,
  summary,
  activeView,
  mineOnly,
  openTracking,
  initialOpen = null,
}: {
  rows: ReviewRow[];
  incoming: IncomingRow[];
  summary: { overdue: number; newToday: number; returnedToday: number };
  activeView: StaffView;
  mineOnly: boolean;
  openTracking: string | null;
  initialOpen?: ReviewRow | null;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();

  const [view, setView] = useState<StaffView>(activeView);
  const [mine, setMine] = useState(mineOnly);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<StaffFilterState>(EMPTY_STAFF_FILTER);
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<ReviewRow | null>(null);
  const [claiming, setClaiming] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; message: string } | null>(null);

  // A bell link followed from this very page changes only the address.
  useEffect(() => setView(activeView), [activeView]);
  useEffect(() => setMine(mineOnly), [mineOnly]);

  const queues = useMemo(() => {
    const byQueue: Record<StaffQueue, ReviewRow[]> = { pending: [], ongoing: [], returned: [] };

    for (const row of rows) {
      if (!mine || row.isMine) {
        byQueue[queueOf(row)].push(row);
      }
    }

    return byQueue;
  }, [rows, mine]);

  const matches = useMemo(() => {
    if (view === 'incoming') {
      return [];
    }

    const needle = query.trim().toLowerCase();

    return queues[view].filter(
      (row) =>
        passesStaffFilter(filter, row.documentType, row.submittedOn) &&
        (needle === '' ||
          [row.citizenName, row.trackingNumber, row.documentType, row.assignedStaff].some((field) =>
            (field ?? '').toLowerCase().includes(needle),
          )),
    );
  }, [queues, view, filter, query]);

  const pageCount = Math.max(1, Math.ceil(matches.length / PER_PAGE));
  const current = Math.min(page, pageCount);
  const hasFilter = query.trim() !== '' || staffFilterCount(filter) > 0;
  const activeTab = TABS.find((entry) => entry.key === view);

  useEffect(() => {
    if (!openTracking) {
      return;
    }

    const found =
      rows.find((row) => row.trackingNumber === openTracking) ??
      (initialOpen?.trackingNumber === openTracking ? initialOpen : undefined);

    if (found) {
      setOpen(found);
    }
  }, [openTracking, rows, initialOpen]);

  // Keep the open row fresh after an action re-renders the page beneath it.
  useEffect(() => {
    const refreshed = open ? rows.find((row) => row.id === open.id) : undefined;

    if (refreshed && refreshed !== open) {
      setOpen(refreshed);
    }
  }, [rows, open]);

  // Not while a request is open: its forms stay as the person left them.
  const reading = open !== null;
  useEffect(() => {
    if (reading) {
      return;
    }

    const refresh = (): void => {
      if (document.visibilityState === 'visible') {
        router.refresh();
      }
    };
    const timer = setInterval(refresh, REFRESH_MS);
    document.addEventListener('visibilitychange', refresh);

    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [reading, router]);

  /** Put what is on screen in the address, so a refresh or Back keeps it. */
  function show(next: { view?: StaffView; mine?: boolean }): void {
    const nextView = next.view ?? view;
    const nextMine = next.mine ?? mine;
    const search = new URLSearchParams(params.toString());

    setView(nextView);
    setMine(nextMine);
    setPage(1);
    setNotice(null);

    search.delete('open');
    search.set('tab', nextView);

    if (nextMine) {
      search.set('mine', '1');
    } else {
      search.delete('mine');
    }

    router.replace(`${pathname}?${search.toString()}`, { scroll: false });
  }

  function closeModal(): void {
    setOpen(null);

    // Left in the address, `open` would bring the modal back on the next refresh.
    if (params.has('open')) {
      show({});
    }
  }

  async function handleClaim(row: ReviewRow): Promise<void> {
    if (claiming) {
      return;
    }

    setNotice(null);
    setClaiming(true);

    try {
      const result = await claimDocument(row.id);
      setNotice(
        result.ok ? { ok: true, message: `${row.trackingNumber} is yours. It is now in Ongoing.` } : result,
      );

      // Refreshed on a refusal too: a colleague probably claimed it first.
      router.refresh();
    } finally {
      setClaiming(false);
    }
  }

  return (
    <section>
      <p className="mb-4 flex flex-wrap items-center gap-x-2 text-[length:var(--fs-small)] text-ink-soft">
        <span className={summary.overdue > 0 ? 'font-semibold text-status-red' : ''}>{summary.overdue} overdue</span>
        <span aria-hidden="true">·</span>
        <span>{summary.newToday} new</span>
        <span aria-hidden="true">·</span>
        <span>{summary.returnedToday} returned today</span>
        {incoming.length > 0 || view === 'incoming' ? (
          <>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              className="font-semibold text-green-deep underline underline-offset-2"
              aria-pressed={view === 'incoming'}
              onClick={() => show({ view: 'incoming' })}
            >
              {incoming.length} possible duplicate{incoming.length === 1 ? '' : 's'} to check
            </button>
          </>
        ) : null}
      </p>

      <div className="st-toolbar mb-4 justify-between">
        <div className="st-tabs" role="group" aria-label="Request status">
          {TABS.map(({ key, label }) => (
            <button
              key={key}
              type="button"
              aria-pressed={view === key}
              className={view === key ? 'on' : ''}
              onClick={() => show({ view: key })}
            >
              {label} <span className="st-tab-count">{queues[key].length}</span>
            </button>
          ))}
        </div>

        {view === 'incoming' ? null : (
          <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-3 sm:flex-nowrap">
            <div className="st-tabs st-tabs-quiet max-sm:w-full max-sm:[&>button]:flex-1" role="group" aria-label="Whose requests">
              <button type="button" aria-pressed={!mine} className={mine ? '' : 'on'} onClick={() => show({ mine: false })}>
                All
              </button>
              <button type="button" aria-pressed={mine} className={mine ? 'on' : ''} onClick={() => show({ mine: true })}>
                Assigned to me
              </button>
            </div>

            <label htmlFor="staffSearch" className="sr-only">
              Search tracking ID or name
            </label>
            <div className="st-search min-w-[11rem] flex-1 basis-0">
              <svg fill="none" stroke="currentColor" strokeWidth="2.2" viewBox="0 0 24 24" aria-hidden="true">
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
                placeholder="Search tracking ID or name…"
              />
            </div>

            <StaffTableFilter
              id="staffFilter"
              value={filter}
              onChange={(next) => {
                setFilter(next);
                setPage(1);
              }}
              typeOptions={rows.map((row) => row.documentType)}
            />
          </div>
        )}
      </div>

      {notice ? (
        <p
          role={notice.ok ? 'status' : 'alert'}
          className={`mb-3 rounded-lg border px-4 py-2.5 text-sm font-semibold ${
            notice.ok ? 'border-hairline bg-green-wash text-green-deep' : 'border-red-200 bg-red-50 text-status-red'
          }`}
        >
          {notice.message}
        </p>
      ) : null}

      {activeTab ? (
        <div className="st-card">
          <RequestTable
            rows={matches.slice((current - 1) * PER_PAGE, current * PER_PAGE)}
            onOpen={setOpen}
            onClaim={handleClaim}
            showAssignee={!mine}
            assignmentLabels
            actionLabel={view === 'pending' ? 'Review' : 'View details'}
            emptyTitle={hasFilter ? 'No requests match' : activeTab.emptyTitle}
            emptyBody={
              hasFilter
                ? 'Try another search, or loosen the filter.'
                : mine
                  ? 'Only requests assigned to you are shown. Choose All to see the whole office.'
                  : activeTab.emptyBody
            }
          />

          <Pager page={current} lastPage={pageCount} perPage={PER_PAGE} total={matches.length} onPage={setPage} />
        </div>
      ) : (
        <IncomingQueue rows={incoming} />
      )}

      {open ? <ReviewModal row={open} mode="staff" assignableStaff={[]} onClose={closeModal} /> : null}
    </section>
  );
}
