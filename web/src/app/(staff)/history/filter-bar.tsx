'use client';

import { useEffect, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import type { HistoryFilters, HistoryOption, HistoryTab } from '@/lib/domain/history';

/** The fields behind the filter button; the two dates count as one. */
function activeCount(values: HistoryFilters): number {
  return (
    [values.document_type, values.department, values.filed_by, values.handler].filter(Boolean).length +
    (values.from || values.to ? 1 : 0)
  );
}

/**
 * The search box, filter panel and export of one History tab. Typing searches
 * after a pause, and every change rewrites the URL — so the page, its pager and
 * the Export CSV link all follow what is on screen.
 */
export function HistoryFilterBar({
  tab,
  filters,
  documentTypes,
  departments,
  handlers,
  exportUrl,
}: {
  tab: HistoryTab;
  filters: HistoryFilters;
  documentTypes: string[];
  departments: HistoryOption[];
  handlers: HistoryOption[];
  exportUrl: string;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [values, setValues] = useState(filters);
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const popover = useRef<HTMLDivElement>(null);
  const count = activeCount(values);
  const internal = tab === 'internal';

  const apply = (next: HistoryFilters): void => {
    const entries = Object.entries(next).filter(([, value]) => value) as Array<[string, string]>;

    router.replace(`${pathname}?${new URLSearchParams(entries).toString()}`, { scroll: false });
  };

  const update = (next: HistoryFilters, delay = 0): void => {
    setValues(next);

    if (timer.current) {
      clearTimeout(timer.current);
    }

    timer.current = setTimeout(() => apply(next), delay);
  };

  const change = (field: keyof HistoryFilters, value: string, delay = 0): void =>
    update({ ...values, [field]: value }, delay);

  useEffect(
    () => () => {
      if (timer.current) {
        clearTimeout(timer.current);
      }
    },
    [],
  );

  useEffect(() => {
    if (!open) {
      return;
    }

    const onDown = (event: MouseEvent): void => {
      if (popover.current && !popover.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };

    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);

    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const select = (
    field: 'document_type' | 'department' | 'filed_by' | 'handler',
    label: string,
    all: string,
    options: Array<{ value: string; label: string }>,
  ) => (
    <div className="mb-3">
      <label className="st-filter-label" htmlFor={`history-${field}`}>
        {label}
      </label>
      <select
        id={`history-${field}`}
        className="st-filter-field"
        value={values[field] ?? ''}
        onChange={(event) => change(field, event.target.value)}
      >
        <option value="">{all}</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );

  const named = (options: HistoryOption[]) =>
    options.map((option) => ({ value: String(option.id), label: option.name }));

  return (
    <div className="hs-tools">
      <div className="st-search">
        <svg fill="none" stroke="currentColor" strokeWidth="2.2" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="11" cy="11" r="7" />
          <path strokeLinecap="round" d="m20 20-3.5-3.5" />
        </svg>
        <label htmlFor="historySearch" className="sr-only">
          Search history
        </label>
        <input
          type="text"
          id="historySearch"
          value={values.search ?? ''}
          onChange={(event) => change('search', event.target.value, 300)}
          autoComplete="off"
          placeholder={internal ? 'Tracking ID, purpose or office' : 'Tracking ID, name or type'}
        />
      </div>

      <div className="hs-filter" ref={popover}>
        <button
          type="button"
          onClick={() => setOpen(!open)}
          className={`st-tool-btn${count > 0 ? ' is-active' : ''}`}
          title="Filter"
          aria-label={count > 0 ? `Filter requests, ${count} on` : 'Filter requests'}
          aria-haspopup="dialog"
          aria-expanded={open}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/images/staff/icon-filter.svg" alt="" />
          {count > 0 ? <span className="st-filter-badge">{count}</span> : null}
        </button>

        {open ? (
          <div className="st-filter-pop hs-filter-pop" role="dialog" aria-label="Filter requests">
            <p className="st-filter-title">
              {internal ? 'Filter internal requests' : 'Filter citizen requests'}
            </p>

            {/* Every internal request has the same type today; one choice is no filter. */}
            {!internal || documentTypes.length > 1
              ? select(
                  'document_type',
                  'Request type',
                  'All request types',
                  documentTypes.map((type) => ({ value: type, label: type })),
                )
              : null}
            {internal ? (
              <>
                {select('filed_by', 'Filed by', 'Any office', named(departments))}
                {select('department', 'Office involved', 'Any office', named(departments))}
              </>
            ) : (
              <>
                {select('handler', 'Handled by', 'Any staff member', named(handlers))}
                {select('department', 'Office', 'All offices', named(departments))}
              </>
            )}

            <p className="st-filter-label">Date submitted</p>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="st-filter-sub" htmlFor="history-from">
                  From
                </label>
                <input
                  id="history-from"
                  type="date"
                  className="st-filter-field"
                  value={values.from ?? ''}
                  max={values.to || undefined}
                  onChange={(event) => change('from', event.target.value)}
                />
              </div>
              <div>
                <label className="st-filter-sub" htmlFor="history-to">
                  To
                </label>
                <input
                  id="history-to"
                  type="date"
                  className="st-filter-field"
                  value={values.to ?? ''}
                  min={values.from || undefined}
                  onChange={(event) => change('to', event.target.value)}
                />
              </div>
            </div>

            <div className="mt-4 flex items-center justify-between border-t border-hairline pt-3">
              <button
                type="button"
                onClick={() => update({ tab, search: values.search })}
                className="text-[length:var(--fs-small)] font-semibold text-ink-soft hover:text-green-deep"
              >
                Reset
              </button>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="cr-btn cr-btn-primary cr-btn-sm"
              >
                Done
              </button>
            </div>
          </div>
        ) : null}
      </div>

      <a href={exportUrl} className="cr-btn cr-btn-primary hs-export">
        Export CSV
      </a>
    </div>
  );
}
