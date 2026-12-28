'use client';

import { useCallback, useState } from 'react';
import { EyeIcon } from '@/components/eye-icon';
import type { HistoryRouteStop, HistoryTab, HistoryTimelineEntry } from '@/lib/domain/history';
import { HistoryDialog } from './history-dialog';

export type HistoryDisplayRow = {
  id: number;
  trackingNumber: string;
  isInternal: boolean;
  citizenName: string | null;
  purpose: string | null;
  documentType: string;
  officeName: string | null;
  handlerName: string | null;
  handlerOffice: string | null;
  statusLabel: string;
  submittedAt: string | null;
  completedAt: string | null;
  completedOn: string | null;
  claimedAt: string | null;
  route: HistoryRouteStop[];
  timeline: HistoryTimelineEntry[];
};

export function HistoryTable({
  tab,
  rows,
  filtered,
}: {
  tab: HistoryTab;
  rows: HistoryDisplayRow[];
  /** A search or filter is on, so an empty list means "no match". */
  filtered: boolean;
}) {
  const [selected, setSelected] = useState<HistoryDisplayRow | null>(null);
  const close = useCallback(() => setSelected(null), []);
  const internal = tab === 'internal';
  const officeLabel = internal ? 'Filed by' : 'Office';

  return (
    <>
      <div className="st-scroll">
        <table className="st-table">
          <thead>
            <tr>
              <th>{internal ? 'Purpose' : 'Request'}</th>
              <th>Tracking ID</th>
              <th>{officeLabel}</th>
              <th>Handled by</th>
              <th>Completed</th>
              <th>
                <span className="sr-only">Details</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr className="st-empty">
                <td colSpan={6}>
                  {filtered
                    ? 'No requests match this search or filter.'
                    : `No completed ${internal ? 'internal' : 'citizen'} requests yet.`}
                </td>
              </tr>
            ) : null}
            {rows.map((row) => (
              <tr key={row.id}>
                <td>
                  <p className="st-name hs-name">
                    {internal ? (row.purpose ?? row.documentType) : row.documentType}
                  </p>
                  {!internal && row.citizenName ? <p className="st-sub">{row.citizenName}</p> : null}
                </td>
                <td data-label="Tracking ID" className="whitespace-nowrap">
                  {row.trackingNumber}
                </td>
                <td data-label={officeLabel}>{row.officeName ?? '—'}</td>
                <td data-label="Handled by">{row.handlerName ?? '—'}</td>
                <td data-label="Completed" className="whitespace-nowrap">
                  {row.completedOn ?? '—'}
                </td>
                <td className="st-cell-action">
                  <button
                    type="button"
                    onClick={() => setSelected(row)}
                    className="st-action"
                    aria-label={`View details of ${row.trackingNumber}`}
                  >
                    <EyeIcon />
                    <span>View details</span>
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {selected ? <HistoryDialog row={selected} onClose={close} /> : null}
    </>
  );
}
