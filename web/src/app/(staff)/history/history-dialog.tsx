'use client';

import { useEffect, useRef } from 'react';
import type { HistoryRouteStop, HistoryTimelineEntry } from '@/lib/domain/history';
import { TIMELINE_KIND as K, type TimelineKind } from '@/lib/domain/history-timeline';
import type { HistoryDisplayRow } from './history-table';

/** One mark per kind of step, so the kinds read apart without a colour each. */
const ICONS: Record<TimelineKind, React.ReactNode> = {
  [K.Completed]: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  [K.Approved]: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  [K.Forwarded]: <path d="M5 12h14m-6-6 6 6-6 6" />,
  [K.Reassigned]: <path d="M4 8h15m-4-4 4 4-4 4M20 16H5m4 4-4-4 4-4" />,
  [K.Reviewed]: (
    <>
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" />
      <circle cx="12" cy="12" r="2.5" />
    </>
  ),
  [K.Received]: <path d="M12 4v10m-4.5-4.5L12 14l4.5-4.5M5 19h14" />,
  [K.Returned]: <path d="M9 6 4 11l5 5M4 11h10a6 6 0 0 1 6 6v2" />,
  [K.Declined]: <path d="m7 7 10 10M17 7 7 17" />,
  [K.Waiting]: null,
  [K.Note]: <circle cx="12" cy="12" r="2" />,
};

/** Read out where the mark is only seen. */
const KIND_NAMES: Record<TimelineKind, string> = {
  [K.Completed]: 'Completed',
  [K.Approved]: 'Approved',
  [K.Forwarded]: 'Forwarded',
  [K.Reassigned]: 'Assignment',
  [K.Reviewed]: 'Reviewed',
  [K.Received]: 'Received',
  [K.Returned]: 'Returned',
  [K.Declined]: 'Declined',
  [K.Waiting]: 'Not done yet',
  [K.Note]: 'Update',
};

const STOP_STATE: Record<HistoryRouteStop['state'], string> = {
  done: 'done',
  returned: 'returned',
  waiting: 'not done yet',
};

function Entry({ entry }: { entry: HistoryTimelineEntry }) {
  const waiting = entry.kind === K.Waiting;

  return (
    <li className={`hs-entry is-${entry.kind}`}>
      <span className="hs-mark" aria-hidden="true">
        <svg
          fill="none"
          stroke="currentColor"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
          viewBox="0 0 24 24"
        >
          {ICONS[entry.kind]}
        </svg>
      </span>
      <div className="hs-what">
        <p className="hs-title">
          <span className="sr-only">{KIND_NAMES[entry.kind]}: </span>
          {entry.title}
        </p>
        {entry.detail ? <p className="hs-detail">{entry.detail}</p> : null}
        {waiting ? null : (
          <p className="hs-who">
            {entry.who ? <strong>{entry.who}</strong> : 'No staff name recorded'}
            {entry.whoNote ? ` · ${entry.whoNote}` : ''}
          </p>
        )}
      </div>
      <p className="hs-when">
        {waiting ? (
          'Not done yet'
        ) : entry.time ? (
          <>
            <strong>{entry.time}</strong>
            <span>{entry.date}</span>
          </>
        ) : (
          'No date recorded'
        )}
      </p>
    </li>
  );
}

export function HistoryDialog({ row, onClose }: { row: HistoryDisplayRow; onClose: () => void }) {
  const closeButton = useRef<HTMLButtonElement>(null);
  const titleId = `history-${row.id}-title`;

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const previous = document.body.style.overflow;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        onClose();
      }
    };

    document.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    closeButton.current?.focus();

    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = previous;
      opener?.focus();
    };
  }, [onClose]);

  const facts: Array<[string, string | null]> = [
    ['Submitted', row.submittedAt],
    ['Completed', row.completedAt],
    ...(row.claimedAt ? ([['Claimed', row.claimedAt]] as Array<[string, string]>) : []),
    [
      'Current handler',
      row.handlerName ? [row.handlerName, row.handlerOffice].filter(Boolean).join(', ') : null,
    ],
    [row.isInternal ? 'Filed by' : 'Office', row.officeName],
  ];

  return (
    <div
      className="hs-overlay fixed inset-0 z-50 overflow-y-auto bg-black/40"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="dm-card dm-fixed hs-card mx-auto w-full max-w-[1000px]">
        <div className="dm-head">
          <div className="min-w-0">
            <h2 id={titleId} className="dm-title">
              {row.documentType}
            </h2>
            <p className="hs-tracking">{row.trackingNumber}</p>
          </div>
          <div className="flex flex-shrink-0 items-center gap-2">
            <span className="pill p-green">{row.statusLabel}</span>
            <button
              ref={closeButton}
              type="button"
              className="dm-close"
              onClick={onClose}
              aria-label="Close"
            >
              <svg fill="none" stroke="currentColor" strokeWidth={2.2} viewBox="0 0 24 24">
                <path strokeLinecap="round" d="M6 6l12 12M18 6 6 18" />
              </svg>
            </button>
          </div>
        </div>

        <div className="dm-body">
          <dl className="hs-facts">
            {!row.isInternal && row.citizenName ? (
              <div className="is-wide">
                <dt>Requested by</dt>
                <dd>{row.citizenName}</dd>
              </div>
            ) : null}
            {facts.map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value ?? 'Not recorded'}</dd>
              </div>
            ))}
            {row.purpose ? (
              <div className="is-wide">
                <dt>Purpose</dt>
                <dd>{row.purpose}</dd>
              </div>
            ) : null}
          </dl>

          {row.route.length > 0 ? (
            <section className="hs-section">
              <h3 className="dm-section">Route</h3>
              <ol className="hs-route">
                {row.route.map((stop) => (
                  <li key={stop.key} className={`is-${stop.state}`}>
                    {stop.office}
                    <span className="sr-only"> ({STOP_STATE[stop.state]})</span>
                  </li>
                ))}
              </ol>
            </section>
          ) : null}

          <section className="hs-section">
            <div className="flex items-baseline justify-between gap-3">
              <h3 className="dm-section">Activity</h3>
              {row.timeline.length > 1 ? <span className="hs-order">Latest first</span> : null}
            </div>
            {row.timeline.length === 0 ? (
              <p className="hs-none">No activity was recorded for this request.</p>
            ) : (
              <ol className="hs-timeline">
                {row.timeline.map((entry) => (
                  <Entry key={entry.key} entry={entry} />
                ))}
              </ol>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
