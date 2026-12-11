'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import type { HistoryLogEntry, HistoryStepEntry } from '@/lib/domain/history';

export type HistoryDisplayRow = {
  id: number;
  trackingNumber: string;
  origin: string;
  fileName: string;
  purpose: string | null;
  documentType: string;
  departmentLabel: string;
  involvedDepartments: string[];
  assignedStaff: string | null;
  statusLabel: string;
  createdAtLabel: string;
  completedAtLabel: string;
  logs: HistoryLogEntry[];
  steps: HistoryStepEntry[];
};

export function HistoryTable({
  rows,
  firstIndex,
}: {
  rows: HistoryDisplayRow[];
  firstIndex: number;
}) {
  const [selected, setSelected] = useState<HistoryDisplayRow | null>(null);

  useEffect(() => {
    if (!selected) {
      return;
    }

    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setSelected(null);
      }
    };

    document.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';

    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
    };
  }, [selected]);

  return (
    <>
      <div className="overflow-x-auto">
        <table className="reg min-w-full">
          <thead>
            <tr>
              <th>#</th>
              <th>File name</th>
              <th>Tracking ID</th>
              <th>Department</th>
              <th>Completed</th>
              <th>Category</th>
              <th>Status</th>
              <th>Logs</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={8}>
                  <div className="cr-empty">
                    <div className="cr-empty-icon">
                      <svg
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.6"
                        viewBox="0 0 24 24"
                        aria-hidden="true"
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          d="m21 21-4.3-4.3M10.5 18a7.5 7.5 0 1 1 0-15 7.5 7.5 0 0 1 0 15Z"
                        />
                      </svg>
                    </div>
                    <p className="cr-empty-title">No records match</p>
                    <p className="cr-empty-msg">
                      History lists completed requests across all departments. Nothing here matches
                      the current search or filters — try broadening your terms.
                    </p>
                  </div>
                </td>
              </tr>
            ) : null}
            {rows.map((row, index) => (
              <tr key={row.id}>
                <td className="idx mono">{firstIndex + index + 1}</td>
                <td className="nm">{row.fileName}</td>
                <td>
                  <Link
                    href={`/track/${encodeURIComponent(row.trackingNumber)}`}
                    className="code"
                  >
                    {row.trackingNumber}
                  </Link>
                </td>
                <td className="muted">{row.departmentLabel}</td>
                <td className="mono muted">
                  {row.completedAtLabel !== '—' ? row.completedAtLabel : row.createdAtLabel}
                </td>
                <td className="muted">{row.documentType}</td>
                <td>
                  <span className="pill p-green">{row.statusLabel}</span>
                </td>
                <td className="whitespace-nowrap">
                  <button
                    type="button"
                    onClick={() => setSelected(row)}
                    className="st-action"
                  >
                    <span>View logs ({row.logs.length})</span>
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {selected ? (
        <div
          className="fixed inset-0 z-50 overflow-y-auto bg-black/40 px-4 py-8"
          role="dialog"
          aria-modal="true"
          aria-labelledby={`history-log-${selected.id}-title`}
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              setSelected(null);
            }
          }}
        >
          <div className="dm-card mx-auto w-full max-w-[680px]">
            <div className="dm-head">
              <div className="flex flex-wrap items-center gap-2">
                <span className="pill p-green">{selected.statusLabel}</span>
                <span className="mono text-sm font-semibold text-ink-soft">
                  {selected.trackingNumber}
                </span>
              </div>
              <button
                type="button"
                className="dm-close"
                onClick={() => setSelected(null)}
                aria-label="Close"
              >
                <svg fill="none" stroke="currentColor" strokeWidth={2.2} viewBox="0 0 24 24">
                  <path strokeLinecap="round" d="M6 6l12 12M18 6 6 18" />
                </svg>
              </button>
            </div>

            <div className="dm-body">
              <h2 id={`history-log-${selected.id}-title`} className="dm-title">
                {selected.documentType}
              </h2>
              <p className="dm-subtitle">{selected.fileName}</p>

              <dl className="dm-info mt-5">
                <div className="dm-info-row">
                  <dt>Department</dt>
                  <dd>
                    {selected.involvedDepartments.length > 0
                      ? selected.involvedDepartments.join(' → ')
                      : selected.departmentLabel}
                  </dd>
                </div>
                <div className="dm-info-row">
                  <dt>Handled by</dt>
                  <dd>{selected.assignedStaff || '—'}</dd>
                </div>
                <div className="dm-info-row">
                  <dt>Submitted</dt>
                  <dd>{selected.createdAtLabel}</dd>
                </div>
                <div className="dm-info-row">
                  <dt>Completed</dt>
                  <dd>{selected.completedAtLabel}</dd>
                </div>
                {selected.purpose ? (
                  <div className="dm-info-row">
                    <dt>Purpose</dt>
                    <dd>{selected.purpose}</dd>
                  </div>
                ) : null}
              </dl>

              {selected.steps.length > 0 ? (
                <section className="mt-6">
                  <h3 className="dm-section">Department Routing Logs</h3>
                  <ul className="dm-logs mt-2">
                    {selected.steps.map((step) => (
                      <li key={step.order} className="dm-log">
                        <span className="dm-log-dot" aria-hidden="true" />
                        <span className="dm-log-event">
                          <strong>{step.office}</strong> · {step.action} ({step.status})
                          {step.actedBy ? ` — ${step.actedBy}` : ''}
                          {step.remarks ? ` · ${step.remarks}` : ''}
                        </span>
                        <span className="lookup-leader" aria-hidden="true" />
                        <span className="dm-log-time">{step.actedAt ?? '—'}</span>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}

              <section className="mt-6">
                <h3 className="dm-section">Activity Logs</h3>
                {selected.logs.length === 0 ? (
                  <p className="mt-2 text-[length:var(--fs-small)] text-ink-soft">
                    No activity logs recorded for this request.
                  </p>
                ) : (
                  <ul className="dm-logs mt-2">
                    {selected.logs.map((log) => (
                      <li key={log.id} className="dm-log">
                        <span className="dm-log-dot" aria-hidden="true" />
                        <span className="dm-log-event">
                          {log.description}
                          {log.causerName ? ` — ${log.causerName}` : ''}
                          {log.causerRole ? ` (${log.causerRole})` : ''}
                        </span>
                        <span className="lookup-leader" aria-hidden="true" />
                        <span className="dm-log-time">{log.time || '—'}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
