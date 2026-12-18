'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import type { HierarchyRank, HierarchyView } from '@/lib/domain/office-hierarchy';
import {
  HEAD_TITLE,
  MAX_RANKS,
  RANK_TITLE_LIMIT,
  ordinal,
} from '@/lib/domain/office-review-kinds';
import { useConfirm } from '@/components/confirm-dialog';
import {
  assignRank,
  deleteRank,
  moveRank,
  saveRank,
  type HierarchyResult,
} from '@/app/actions/hierarchy';

/**
 * The office's ladder, top to bottom: the Head of Department, then its ranks
 * from most senior to most junior. A rank that reviews internal requests is a
 * review level — a request at this office climbs those from the bottom up,
 * each recommending and e-signing, before the Head decides. The Head may
 * decide without waiting.
 *
 * Every change saves on its own; the result shows above the tables, the way
 * the Departments page shows its toggles.
 */
export function HierarchyEditor({ view }: { view: HierarchyView }) {
  const router = useRouter();
  const confirm = useConfirm();
  const [pending, startTransition] = useTransition();
  const [notice, setNotice] = useState<HierarchyResult | null>(null);
  const [newTitle, setNewTitle] = useState('');
  const [newReviews, setNewReviews] = useState(true);
  const [editing, setEditing] = useState<{ id: number; title: string } | null>(null);

  const office = view.department;
  // Most senior first, under the Head.
  const ladder = [...view.ranks].sort((a, b) => b.level - a.level);
  // The review route, in the order a request climbs it.
  const reviewLevels = view.ranks.filter((rank) => rank.reviewsInternal);
  const reviewOrder = new Map(reviewLevels.map((rank, index) => [rank.id, index + 1]));

  const save = (action: () => Promise<HierarchyResult>, after?: () => void): void => {
    startTransition(async () => {
      const result = await action();
      setNotice(result);

      if (result.ok) {
        after?.();
        router.refresh();
      }
    });
  };

  const addRank = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();

    const title = newTitle.trim();

    if (title === '') {
      return;
    }

    const confirmed = await confirm({
      title: `Add the rank ${title}?`,
      message: newReviews
        ? `It goes at the top, just below the ${HEAD_TITLE}, and reviews internal requests at ${office.name}. Move it down if it is more junior.`
        : `It goes at the top, just below the ${HEAD_TITLE}. Move it down if it is more junior.`,
      confirmLabel: 'Add rank',
    });

    if (confirmed) {
      save(
        () => saveRank(office.id, null, { title, reviewsInternal: newReviews }),
        () => setNewTitle(''),
      );
    }
  };

  const rename = async (rank: HierarchyRank): Promise<void> => {
    const title = editing?.title.trim() ?? '';

    if (title === '' || title === rank.title) {
      setEditing(null);
      return;
    }

    const confirmed = await confirm({
      title: `Rename ${rank.title} to ${title}?`,
      message: 'Reviews already signed keep the name they were signed under.',
      confirmLabel: 'Rename',
    });

    if (confirmed) {
      save(
        () => saveRank(office.id, rank.id, { title, reviewsInternal: rank.reviewsInternal }),
        () => setEditing(null),
      );
    }
  };

  const toggleReviews = async (rank: HierarchyRank): Promise<void> => {
    const confirmed = await confirm(
      rank.reviewsInternal
        ? {
            title: `Stop ${rank.title} reviewing internal requests?`,
            message: `Requests at ${office.name} no longer wait for this level, including ones already here.`,
            confirmLabel: 'Stop reviewing',
          }
        : {
            title: `Make ${rank.title} a review level?`,
            message: `Internal requests at ${office.name} wait for this level to review and sign before anyone but the ${HEAD_TITLE} decides — including ones already here.`,
            confirmLabel: 'Make it review',
          },
    );

    if (confirmed) {
      save(() =>
        saveRank(office.id, rank.id, { title: rank.title, reviewsInternal: !rank.reviewsInternal }),
      );
    }
  };

  const remove = async (rank: HierarchyRank): Promise<void> => {
    const confirmed = await confirm({
      title: `Remove the rank ${rank.title}?`,
      message:
        rank.holders.length > 0
          ? `${rank.holders.map((person) => person.name).join(', ')} will no longer have a rank. Reviews already signed at this level stay on their requests.`
          : 'Reviews already signed at this level stay on their requests.',
      confirmLabel: 'Remove rank',
      tone: 'danger',
    });

    if (confirmed) {
      save(() => deleteRank(office.id, rank.id));
    }
  };

  return (
    <div className="space-y-5">
      <p className="text-[length:var(--fs-small)] text-ink-soft">
        How internal requests are reviewed inside <b className="text-ink">{office.name}</b>. Each
        rank marked <i>Reviews</i> is a review level: once your office receives a request, the
        levels review it from the most junior up — each recommends and e-signs — and then the{' '}
        {HEAD_TITLE} decides. The {HEAD_TITLE} may decide at any point without waiting; the levels
        still unsigned are then recorded as bypassed.
      </p>

      {notice ? (
        <p className={notice.ok ? 'callout p-green' : 'callout p-amber'} role="status">
          {notice.message}
        </p>
      ) : null}

      {/* The route a request takes through this office, in order. */}
      <section className="panel" aria-label="Review route">
        <div className="ph">
          <h2>Review route for internal requests</h2>
          <span className="sub">
            {reviewLevels.length === 0
              ? 'No review levels — the Head decides directly'
              : `${reviewLevels.length} review level${reviewLevels.length === 1 ? '' : 's'}`}
          </span>
        </div>
        <ol className="pb flex flex-wrap items-center gap-2 text-[length:var(--fs-small)]">
          <li className="pill p-muted">Received at {office.code}</li>
          {reviewLevels.map((rank, index) => (
            <li key={rank.id} className="flex items-center gap-2">
              <span aria-hidden="true" className="text-ink-soft">
                →
              </span>
              <span
                className={`rounded-[8px] border px-2.5 py-1 ${
                  rank.holders.length === 0
                    ? 'border-dashed border-hairline-strong text-ink-soft'
                    : 'border-hairline bg-white text-ink'
                }`}
              >
                <b>{index + 1}.</b> {rank.title}
                {rank.holders.length === 0 ? ' (nobody yet — passed over)' : ''}
              </span>
            </li>
          ))}
          <li className="flex items-center gap-2">
            <span aria-hidden="true" className="text-ink-soft">
              →
            </span>
            <span className="rounded-[8px] bg-green-wash px-2.5 py-1 font-semibold text-green-deep">
              {HEAD_TITLE} decides
            </span>
          </li>
        </ol>
      </section>

      {/* The ladder itself. */}
      <section className="panel" aria-label="Ranks">
        <div className="ph">
          <h2>Ranks</h2>
          <span className="sub">Most senior at the top</span>
        </div>
        <div className="table-wrap">
          <table className="reg">
            <thead>
              <tr>
                <th scope="col">Rank</th>
                <th scope="col">Internal requests</th>
                <th scope="col">Held by</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td className="nm text-ink">{HEAD_TITLE}</td>
                <td>
                  <span className="pill p-green">Decides</span>
                </td>
                <td className="muted">
                  {view.heads.length === 0 ? (
                    <span className="pill p-amber">No Supervisor at this office</span>
                  ) : (
                    view.heads.map((person) => person.name).join(', ')
                  )}
                </td>
                <td className="muted text-[length:var(--fs-caption)]">
                  The office&apos;s Supervisor. Set in Users.
                </td>
              </tr>

              {ladder.length === 0 ? (
                <tr>
                  <td colSpan={4} className="py-8 text-center text-[length:var(--fs-small)] text-ink-soft">
                    No ranks yet, so the {HEAD_TITLE} decides on every request directly. Add the
                    first rank below.
                  </td>
                </tr>
              ) : (
                ladder.map((rank, index) => (
                  <tr key={rank.id}>
                    <td className="nm text-ink">
                      {editing?.id === rank.id ? (
                        <form
                          className="flex items-center gap-2"
                          onSubmit={(event) => {
                            event.preventDefault();
                            void rename(rank);
                          }}
                        >
                          <label htmlFor={`rank-title-${rank.id}`} className="sr-only">
                            New name for {rank.title}
                          </label>
                          <input
                            id={`rank-title-${rank.id}`}
                            className="field w-48"
                            value={editing.title}
                            maxLength={RANK_TITLE_LIMIT}
                            autoFocus
                            onChange={(event) =>
                              setEditing({ id: rank.id, title: event.target.value })
                            }
                          />
                          <button type="submit" className="cr-btn cr-btn-sm cr-btn-primary" disabled={pending}>
                            Save
                          </button>
                          <button type="button" className="cr-btn cr-btn-sm" onClick={() => setEditing(null)}>
                            Cancel
                          </button>
                        </form>
                      ) : (
                        rank.title
                      )}
                    </td>
                    <td>
                      <label className="flex items-center gap-2 text-[length:var(--fs-small)]">
                        <input
                          type="checkbox"
                          checked={rank.reviewsInternal}
                          disabled={pending}
                          onChange={() => void toggleReviews(rank)}
                          className="h-4 w-4 rounded border-hairline-strong text-green"
                        />
                        {rank.reviewsInternal ? (
                          <span>
                            Reviews <span className="text-ink-soft">· {ordinal(reviewOrder.get(rank.id) ?? 1)}</span>
                          </span>
                        ) : (
                          <span className="text-ink-soft">Does not review</span>
                        )}
                      </label>
                    </td>
                    <td className="muted">
                      {rank.holders.length === 0 ? (
                        <span className="text-ink-soft">Nobody yet</span>
                      ) : (
                        rank.holders.map((person) => person.name).join(', ')
                      )}
                    </td>
                    <td>
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          className="cr-btn cr-btn-sm"
                          disabled={pending || index === 0}
                          onClick={() => save(() => moveRank(office.id, rank.id, 'up'))}
                          aria-label={`Move ${rank.title} up (more senior)`}
                          title="More senior"
                        >
                          ▲
                        </button>
                        <button
                          type="button"
                          className="cr-btn cr-btn-sm"
                          disabled={pending || index === ladder.length - 1}
                          onClick={() => save(() => moveRank(office.id, rank.id, 'down'))}
                          aria-label={`Move ${rank.title} down (more junior)`}
                          title="More junior"
                        >
                          ▼
                        </button>
                        <button
                          type="button"
                          className="cr-btn cr-btn-sm"
                          disabled={pending}
                          onClick={() => setEditing({ id: rank.id, title: rank.title })}
                        >
                          Rename
                        </button>
                        <button
                          type="button"
                          className="cr-btn cr-btn-sm cr-btn-danger"
                          disabled={pending}
                          onClick={() => void remove(rank)}
                        >
                          Remove
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {view.ranks.length < MAX_RANKS ? (
          <form onSubmit={(event) => void addRank(event)} className="pb flex flex-wrap items-end gap-3 border-t border-hairline">
            <div>
              <label className="inv-field-label" htmlFor="new-rank-title">
                New rank
              </label>
              <input
                id="new-rank-title"
                type="text"
                className="field w-64"
                value={newTitle}
                maxLength={RANK_TITLE_LIMIT}
                onChange={(event) => setNewTitle(event.target.value)}
                placeholder="e.g. Section Chief"
              />
            </div>
            <label className="flex h-[var(--control-h)] items-center gap-2 text-[length:var(--fs-small)] text-ink">
              <input
                type="checkbox"
                checked={newReviews}
                onChange={(event) => setNewReviews(event.target.checked)}
                className="h-4 w-4 rounded border-hairline-strong text-green"
              />
              Reviews internal requests
            </label>
            <button
              type="submit"
              className="cr-btn cr-btn-primary"
              disabled={pending || newTitle.trim() === ''}
            >
              Add rank
            </button>
          </form>
        ) : (
          <p className="pb border-t border-hairline text-[length:var(--fs-small)] text-ink-soft">
            {office.name} has the most ranks an office can have ({MAX_RANKS}).
          </p>
        )}
      </section>

      {/* Who holds what. */}
      <section className="panel" aria-label="Staff ranks">
        <div className="ph">
          <h2>Staff</h2>
          <span className="sub">Give each person their rank. Heads are not ranked.</span>
        </div>
        <div className="table-wrap">
          <table className="reg">
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Duty</th>
                <th scope="col">Rank</th>
              </tr>
            </thead>
            <tbody>
              {view.heads.map((person) => (
                <tr key={`head-${person.id}`}>
                  <td className="nm text-ink">{person.name}</td>
                  <td className="muted">—</td>
                  <td>
                    <span className="pill p-green">{HEAD_TITLE}</span>
                  </td>
                </tr>
              ))}

              {view.members.length === 0 ? (
                <tr>
                  <td colSpan={3} className="py-8 text-center text-[length:var(--fs-small)] text-ink-soft">
                    No staff at {office.name} yet. Add them in Users.
                  </td>
                </tr>
              ) : (
                view.members.map((person) => (
                  <tr key={person.id}>
                    <td className="nm text-ink">{person.name}</td>
                    <td>
                      <span className={person.isAvailable ? 'pill p-green' : 'pill p-muted'}>
                        {person.isAvailable ? 'On Duty' : 'On Leave'}
                      </span>
                    </td>
                    <td>
                      <label htmlFor={`rank-of-${person.id}`} className="sr-only">
                        Rank of {person.name}
                      </label>
                      <select
                        id={`rank-of-${person.id}`}
                        className="field w-56"
                        value={person.rankId === null ? '' : String(person.rankId)}
                        disabled={pending || view.ranks.length === 0}
                        onChange={(event) =>
                          save(() =>
                            assignRank(
                              office.id,
                              person.id,
                              event.target.value === '' ? null : Number(event.target.value),
                            ),
                          )
                        }
                      >
                        <option value="">No rank</option>
                        {ladder.map((rank) => (
                          <option key={rank.id} value={rank.id}>
                            {rank.title}
                            {rank.reviewsInternal ? ' (reviews)' : ''}
                          </option>
                        ))}
                      </select>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
