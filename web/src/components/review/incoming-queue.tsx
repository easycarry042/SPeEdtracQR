'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { acceptIncomingRequests, rejectIncomingRequests } from '@/app/actions/incoming';
import { useConfirm } from '@/components/confirm-dialog';
import type { IncomingRow } from '@/lib/domain/quarantine';
import { routes } from '@/lib/routes';

/** Held duplicates (the staff view; the supervisor's Task Assignment tab): tick requests, then accept or reject them together. */
export function IncomingQueue({ rows }: { rows: IncomingRow[] }) {
  const router = useRouter();
  const confirm = useConfirm();
  const [ticked, setTicked] = useState<ReadonlySet<number>>(new Set());
  const [notice, setNotice] = useState<{ ok: boolean; message: string } | null>(null);
  const [working, start] = useTransition();

  // Only rows still listed: one decided elsewhere drops out of the selection.
  const chosen = rows.filter((row) => ticked.has(row.id)).map((row) => row.id);
  const allTicked = rows.length > 0 && chosen.length === rows.length;
  const count = `${chosen.length} request${chosen.length === 1 ? '' : 's'}`;

  function toggle(id: number): void {
    setTicked((current) => {
      const next = new Set(current);

      if (!next.delete(id)) {
        next.add(id);
      }

      return next;
    });
  }

  async function decide(kind: 'accept' | 'reject'): Promise<void> {
    const agreed = await confirm(
      kind === 'accept'
        ? {
            title: `Accept ${count}?`,
            message: 'They join the office’s pool, ready to be claimed or assigned.',
            confirmLabel: 'Accept',
          }
        : {
            title: `Reject ${count}?`,
            message:
              'They are removed and will not count in reports. Each citizen is emailed that the request was not accepted.',
            confirmLabel: 'Reject',
            tone: 'danger',
          },
    );

    if (!agreed) {
      return;
    }

    start(async () => {
      const result = await (kind === 'accept' ? acceptIncomingRequests(chosen) : rejectIncomingRequests(chosen));
      setNotice(result);

      if (result.ok) {
        setTicked(new Set());
        router.refresh();
      }
    });
  }

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-hairline bg-gray-50/80 px-4 py-2.5 text-sm">
        <span className="text-ink-soft">
          Possible duplicates wait here. They are not in any queue or report until you accept them.
        </span>
        <div className="flex gap-2">
          <button
            type="button"
            className="cr-btn cr-btn-ghost"
            disabled={working || chosen.length === 0}
            onClick={() => void decide('reject')}
          >
            Reject selected
          </button>
          <button
            type="button"
            className="cr-btn cr-btn-primary"
            disabled={working || chosen.length === 0}
            onClick={() => void decide('accept')}
          >
            Accept selected
          </button>
        </div>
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

      <div className="st-card">
        <div className="st-scroll">
          <table className="st-table">
            <thead>
              <tr>
                <th scope="col">
                  <input
                    type="checkbox"
                    aria-label="Select all requests"
                    checked={allTicked}
                    disabled={rows.length === 0}
                    onChange={() => setTicked(allTicked ? new Set() : new Set(rows.map((row) => row.id)))}
                  />
                </th>
                <th scope="col">Request</th>
                <th scope="col">Requested by</th>
                <th scope="col">Why it is here</th>
                <th scope="col">Files</th>
                <th scope="col">Submitted</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr className="st-empty">
                  <td colSpan={6}>
                    <p className="text-sm font-semibold text-ink">Nothing to check</p>
                    <p className="mt-1 text-sm text-ink-soft">Possible duplicate requests will appear here.</p>
                  </td>
                </tr>
              ) : (
                rows.map((row) => (
                  <tr key={row.id}>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={`Select ${row.trackingNumber}`}
                        checked={ticked.has(row.id)}
                        onChange={() => toggle(row.id)}
                      />
                    </td>
                    <td data-label="Request">
                      <p className="st-name">{row.documentType}</p>
                      <p className="text-sm text-ink-soft">{row.trackingNumber}</p>
                      {row.purpose ? <p className="text-sm text-ink-soft">{row.purpose}</p> : null}
                    </td>
                    <td data-label="Requested by">
                      <p>{row.citizenName ?? '—'}</p>
                      <p className="text-sm text-ink-soft">{row.citizenEmail}</p>
                    </td>
                    <td data-label="Why it is here">{row.reason ?? '—'}</td>
                    <td data-label="Files">
                      {row.files.length === 0
                        ? 'None'
                        : row.files.map((file) => (
                            <a
                              key={file.id}
                              href={routes.documentsRequirementsFile(row.id, file.id)}
                              target="_blank"
                              rel="noopener"
                              className="block font-semibold text-green-deep hover:underline"
                            >
                              {file.label}
                            </a>
                          ))}
                    </td>
                    <td data-label="Submitted">{row.submittedOn}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
