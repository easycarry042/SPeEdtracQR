'use client';

import { useEffect, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { Desk, EquipmentRow, FacilityRow, LoanRow, Tiles } from '@/lib/domain/inventory-desk';
import { routes } from '@/lib/routes';
import { useConfirm, type ConfirmOptions } from '@/components/confirm-dialog';
import { CalendarPickerField } from '@/components/calendar-picker-field';
import {
  approveLoan,
  cancelLoan,
  extendLoan,
  finishLoan,
  receiveLoan,
  releaseLoan,
  remindBorrower,
  updateStock,
} from '@/app/actions/lending';
import { removeResource, toggleResourceActive } from '@/app/actions/admin';

function preventNonWholeNumber(event: React.KeyboardEvent<HTMLInputElement>): void {
  if (['.', ',', 'e', 'E', '-', '+'].includes(event.key)) {
    event.preventDefault();
  }
}

export function ResourcesPage({
  desk,
  facilities,
  equipment,
  tiles,
  history,
  canEditCatalog,
  canManageBookings = false,
  asOf,
}: {
  desk: Desk;
  facilities: FacilityRow[];
  equipment: EquipmentRow[];
  tiles: Tiles;
  history: Record<number, Array<{ line: string; who: string | null; when: string }>>;
  canEditCatalog: boolean;
  canManageBookings?: boolean;
  asOf: string;
}) {
  const [query, setQuery] = useState('');
  const [notice, setNotice] = useState<{ ok: boolean; message: string } | null>(null);

  // One list of everything out or about to go out: late first, then borrowed, then
  // approved pickups still waiting to be handed over (only this page hands over).
  const needle = query.trim().toLowerCase();
  const rows = [...desk.overdue, ...desk.onLoan, ...desk.pickup].filter(
    (loan) =>
      needle === '' ||
      [loan.borrower, loan.item, loan.tracking, loan.handler].filter(Boolean).join(' ').toLowerCase().includes(needle),
  );
  const borrowedCount = desk.overdue.length + desk.onLoan.length;

  return (
    <div className="page-shell page-shell-loose">
      {notice ? (
        <div className="panel" style={!notice.ok ? { borderColor: 'var(--red)' } : undefined}>
          <div
            className={`pb text-[13px] font-medium ${
              notice.ok ? 'text-green-deep' : 'text-status-red'
            }`}
            role={notice.ok ? 'status' : 'alert'}
          >
            {notice.message}
          </div>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-[13px] text-ink-soft">
          As of {asOf}.{' '}
          {canManageBookings ? (
            <>
              Reservations are managed on the{' '}
              <Link href={routes.bookingsIndex()} className="text-green underline">
                Booking
              </Link>{' '}
              calendar.
            </>
          ) : (
            'Reservations are managed by staff on the Booking calendar.'
          )}
        </p>
        {canEditCatalog ? (
          <Link href={routes.adminResourcesCreate()} className="cr-btn cr-btn-primary">
            <svg
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              viewBox="0 0 24 24"
              aria-hidden="true"
            >
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
            </svg>
            Add item
          </Link>
        ) : null}
      </div>

      {/* The numbers someone at the counter is actually asked for. */}
      <dl className="grid grid-cols-2 gap-4 rounded-2xl bg-green-deep px-6 py-4 text-white xl:grid-cols-4">
        <Stat
          label="Available to lend"
          value={tiles.unitsAvailable.toLocaleString('en-US')}
          note={
            tiles.unitsReserved > 0
              ? `${tiles.unitsReserved.toLocaleString('en-US')} more promised to pickups`
              : null
          }
        />
        <Stat
          label="Borrowed"
          value={tiles.unitsOnLoan.toLocaleString('en-US')}
          note={tiles.overdue > 0 ? `${tiles.overdue} ${tiles.overdue === 1 ? 'loan' : 'loans'} overdue` : null}
        />
        <Stat
          label="To approve"
          value={tiles.toApprove.toLocaleString('en-US')}
          note={
            tiles.pickupsToday > 0
              ? `${tiles.pickupsToday} pickup${tiles.pickupsToday === 1 ? '' : 's'} today`
              : null
          }
        />
        <Stat label="Facilities free now" value={`${tiles.facilitiesFree} of ${tiles.facilitiesTotal}`} />
      </dl>

      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        {/* ── Lending desk ──────────────────────────────────────────────── */}
        <section className="min-w-0">
          <h2 className="st-section-title">Lending desk</h2>
          <p className="mt-1 text-[13px] text-ink-soft">
            Hand items over, then record the return when they come back. Nothing goes back into stock
            until someone records the return.
          </p>

          <div className="panel mt-3">
            <div className="flex flex-wrap items-center gap-3 border-b border-hairline px-4 py-3">
              <p className="rounded-full bg-green-deep px-4 py-1.5 text-sm font-bold text-white">
                Borrowed · {borrowedCount}
              </p>
              <label htmlFor="lendingSearch" className="sr-only">
                Search the lending desk
              </label>
              <div className="st-search ml-auto min-w-[14rem] flex-1">
                <svg fill="none" stroke="currentColor" strokeWidth="2.2" viewBox="0 0 24 24" aria-hidden="true">
                  <circle cx="11" cy="11" r="7" />
                  <path strokeLinecap="round" d="m20 20-3.5-3.5" />
                </svg>
                <input
                  id="lendingSearch"
                  type="search"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Search borrower, item or tracking number"
                />
              </div>
            </div>

            {rows.length === 0 ? (
              <p className="inv-empty px-4 py-10 text-center">
                {needle === '' ? 'Nothing is borrowed or waiting for pickup right now.' : 'No borrowing matches.'}
              </p>
            ) : (
              <ul>
                {rows.map((loan) => (
                  <LoanRowBody key={loan.bookingId} loan={loan} onNotice={setNotice} />
                ))}
              </ul>
            )}
          </div>
        </section>

        <div className="flex min-w-0 flex-col gap-6">
          {/* ── Equipment ─────────────────────────────────────────────── */}
          <section>
            <h2 className="st-section-title">Equipment</h2>
            <p className="mt-1 text-[13px] text-ink-soft">
              <strong>Available</strong> is what you can still promise: owned, less out of service,
              less what is borrowed, less what is promised to approved pickups.
            </p>

            <div className="panel mt-3">
              {equipment.length === 0 ? (
                <p className="inv-empty px-4 py-8 text-center">No equipment yet. Add it under Admin → Resources.</p>
              ) : (
                <ul>
                  {equipment.map((item) => (
                    <EquipmentRowView
                      key={item.id}
                      item={item}
                      history={history[item.id] ?? []}
                      canEditCatalog={canEditCatalog}
                      onNotice={setNotice}
                    />
                  ))}
                </ul>
              )}
            </div>
          </section>

          {/* ── Facilities ────────────────────────────────────────────── */}
          <section>
            <h2 className="st-section-title">Facilities</h2>
            <p className="mt-1 text-[13px] text-ink-soft">
              A venue is either free or held by an approved reservation. Mark it done when people leave
              early, and it is free again straight away.
            </p>

            <div className="panel mt-3">
              {facilities.length === 0 ? (
                <p className="inv-empty px-4 py-8 text-center">No facilities yet. Add one under Admin → Resources.</p>
              ) : (
                <ul>
                  {facilities.map((facility) => (
                    <FacilityRowView
                      key={facility.id}
                      facility={facility}
                      history={history[facility.id] ?? []}
                      canEditCatalog={canEditCatalog}
                      onNotice={setNotice}
                    />
                  ))}
                </ul>
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

function Stat({ label, value, note }: { label: string; value: string; note?: string | null }) {
  return (
    <div>
      <dt className="text-[13px] text-white/80">{label}</dt>
      <dd className="font-display text-3xl font-extrabold leading-tight">{value}</dd>
      {note ? <dd className="text-[12px] text-white/80">{note}</dd> : null}
    </div>
  );
}

/**
 * Port of `inventory/partials/loan-row.blade.php`.
 * One list item per borrowing, with its return and extension forms under it.
 */
function LoanRowBody({
  loan,
  onNotice,
}: {
  loan: LoanRow;
  onNotice: (notice: { ok: boolean; message: string }) => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);
  const [extending, setExtending] = useState(false);

  const [back, setBack] = useState<number>(loan.outstanding);
  const [damaged, setDamaged] = useState<number>(0);
  const [lost, setLost] = useState<number>(0);
  const [notes, setNotes] = useState('');
  const [returnBy, setReturnBy] = useState(loan.defaultReturnDate ?? '');
  const confirm = useConfirm();

  /** Runs a desk action, asking first when `ask` is given. */
  const run = async (
    action: () => Promise<{ ok: boolean; message: string }>,
    ask?: ConfirmOptions,
  ): Promise<void> => {
    if (ask && !(await confirm(ask))) {
      return;
    }

    startTransition(async () => {
      const result = await action();
      onNotice(result);

      if (result.ok) {
        setOpen(false);
        setExtending(false);
        router.refresh();
      }
    });
  };

  const state = loan.state;
  const out = loan.outstanding;
  const borrowed = state === 'overdue' || state === 'on_loan';

  const canSaveReturn =
    [back, damaged, lost].every(Number.isInteger) &&
    back + lost >= 1 &&
    back + lost <= out &&
    damaged <= back &&
    damaged >= 0;

  const amount = borrowed ? out : loan.units;

  return (
    <li className="border-b border-hairline last:border-b-0">
      <div className="flex flex-wrap items-center gap-4 px-4 py-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-green-wash text-green" aria-hidden="true">
          <svg className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" d="M5 21V4h11l-2 4 2 4H5" />
          </svg>
        </span>

        <div className="min-w-0 flex-1 basis-56">
          <p className="nm font-semibold text-ink">{loan.borrower}</p>
          <p className="text-[12px] text-ink-soft">
            {loan.item} × {amount.toLocaleString('en-US')}
            {borrowed && out !== loan.units ? ` of ${loan.units.toLocaleString('en-US')}` : ''}
            {borrowed && loan.releasedOn ? ` · borrowed since ${loan.releasedOn}` : ''}
            {borrowed && loan.releasedBy ? ` by ${loan.releasedBy}` : ''}
          </p>
          <p className="text-[12px] text-ink-soft">
            {loan.tracking ? (
              <Link href={routes.trackShow(loan.tracking)} className="mono text-green hover:underline">
                {loan.tracking}
              </Link>
            ) : null}
            {borrowed && loan.contact ? ` · ${loan.contact}` : ''}
          </p>
        </div>

        <div className="w-36">
          <p className="text-[12px] text-ink-soft">
            {state === 'overdue' ? 'Was due' : borrowed ? 'Due back' : 'Pickup'}
          </p>
          <p className="font-bold text-ink">{borrowed ? loan.dueOn : loan.pickupOn}</p>
          {state === 'overdue' ? (
            <>
              <span className="pill p-red mt-1">
                {loan.daysOverdue} {loan.daysOverdue === 1 ? 'day' : 'days'} overdue
              </span>
              <p className="text-[12px] text-ink-soft">Reminded: {loan.remindedOn ?? 'Not yet'}</p>
            </>
          ) : borrowed ? (
            loan.dueToday ? <span className="pill p-amber mt-1">Due today</span> : null
          ) : (
            <>
              {state === 'missed' ? (
                <span className="pill p-amber mt-1">Not picked up</span>
              ) : loan.pickupToday ? (
                <span className="pill p-green mt-1">Today</span>
              ) : null}
              <p className="text-[12px] text-ink-soft">Return by {loan.dueOn}</p>
            </>
          )}
        </div>

        <div className="ml-auto flex flex-wrap justify-end gap-2">
          {state === 'overdue' ? (
            <button
              type="button"
              className="cr-btn cr-btn-sm"
              disabled={pending}
              title={loan.email ? `Email ${loan.email}` : 'No email on file'}
              onClick={() =>
                void run(() => remindBorrower(loan.bookingId), {
                  title: 'Send the borrower a reminder?',
                  confirmLabel: 'Send reminder',
                })
              }
            >
              Send reminder
            </button>
          ) : null}
          <button
            type="button"
            className="cr-btn cr-btn-sm"
            aria-expanded={extending}
            onClick={() => {
              setExtending(!extending);
              setOpen(false);
            }}
          >
            Change return date
          </button>
          {borrowed ? (
            <button
              type="button"
              className="cr-btn cr-btn-sm cr-btn-primary"
              aria-expanded={open}
              onClick={() => {
                setOpen(!open);
                setExtending(false);
              }}
            >
              Record return
            </button>
          ) : (
            <>
              <button
                type="button"
                className="cr-btn cr-btn-sm cr-btn-primary"
                disabled={pending}
                onClick={() =>
                  void run(() => releaseLoan(loan.bookingId), {
                    title: 'Hand over the items?',
                    message: 'This records that the borrower has them now.',
                    confirmLabel: 'Hand over',
                  })
                }
              >
                Hand over
              </button>
              {loan.ownerOnly ? null : (
                <button
                  type="button"
                  className="cr-btn cr-btn-sm cr-btn-danger"
                  disabled={pending}
                  onClick={() =>
                    void run(() => cancelLoan(loan.bookingId), {
                      title: 'Cancel this borrowing?',
                      message: 'The items are freed for others.',
                      confirmLabel: 'Cancel borrowing',
                      cancelLabel: 'Keep it',
                      tone: 'danger',
                    })
                  }
                >
                  Cancel
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {(state === 'overdue' || state === 'on_loan') && open ? (
        <div className="inv-edit px-4 py-3">
            <div className="flex flex-wrap items-end gap-3">
              <label className="block">
                <span className="inv-field-label">Came back</span>
                <input
                  type="number"
                  min={0}
                  step={1}
                  required
                  inputMode="numeric"
                  onKeyDown={preventNonWholeNumber}
                  value={Number.isNaN(back) ? '' : back}
                  onChange={(event) => setBack(Number.parseInt(event.target.value, 10) || 0)}
                  className="st-filter-field inv-num"
                />
              </label>
              <label className="block">
                <span className="inv-field-label">Of those, damaged</span>
                <input
                  type="number"
                  min={0}
                  step={1}
                  inputMode="numeric"
                  onKeyDown={preventNonWholeNumber}
                  value={Number.isNaN(damaged) ? '' : damaged}
                  onChange={(event) => setDamaged(Number.parseInt(event.target.value, 10) || 0)}
                  className="st-filter-field inv-num"
                />
              </label>
              <label className="block">
                <span className="inv-field-label">Missing</span>
                <input
                  type="number"
                  min={0}
                  step={1}
                  inputMode="numeric"
                  onKeyDown={preventNonWholeNumber}
                  value={Number.isNaN(lost) ? '' : lost}
                  onChange={(event) => setLost(Number.parseInt(event.target.value, 10) || 0)}
                  className="st-filter-field inv-num"
                />
              </label>
              <label className="block min-w-[12rem] flex-1">
                <span className="inv-field-label">Note (optional)</span>
                <input
                  type="text"
                  maxLength={1000}
                  placeholder="e.g. two legs cracked"
                  value={notes}
                  onChange={(event) => setNotes(event.target.value)}
                  className="st-filter-field w-full"
                />
              </label>
              <button
                type="button"
                className="cr-btn cr-btn-primary cr-btn-sm"
                disabled={pending || !canSaveReturn}
                onClick={() =>
                  void run(
                    () =>
                      receiveLoan(loan.bookingId, {
                        returned: back,
                        damaged,
                        lost,
                        notes: notes.trim() || null,
                      }),
                    {
                      title: 'Save this return?',
                      message: `${back} back${damaged ? `, ${damaged} damaged` : ''}${
                        lost ? `, ${lost} missing` : ''
                      }. Damaged ones go out of service; missing ones come off the count.`,
                      confirmLabel: 'Save return',
                    },
                  )
                }
              >
                Save return
              </button>
              <p
                className={`w-full text-[12px] ${
                  back + lost > out || damaged > back
                    ? 'font-semibold text-status-red'
                    : 'text-ink-soft'
                }`}
                role="status"
              >
                {back + lost > out
                  ? `Only ${out} are borrowed on this loan.`
                  : damaged > back
                    ? 'Damaged ones are part of what came back.'
                    : out - back - lost > 0
                      ? `${out - back - lost} will stay borrowed until they come back.`
                      : 'This closes the loan. Damaged ones go out of service; missing ones come off the count.'}
              </p>
            </div>
          </div>
      ) : null}

      {(state === 'overdue' || state === 'on_loan' || state === 'reserved' || state === 'missed') &&
      extending ? (
        <div className="inv-edit px-4 py-3">
            <div className="flex flex-wrap items-end gap-3">
              <div className="block min-w-[220px]">
                <label htmlFor={`extend-${loan.bookingId}`} className="inv-field-label">
                  New return date
                </label>
                <CalendarPickerField
                  id={`extend-${loan.bookingId}`}
                  value={returnBy}
                  onChange={setReturnBy}
                  minDate={loan.minReturnDate}
                  modalTitle="Select New Return Date"
                  placeholder="Select return date…"
                  triggerClassName="st-filter-field cz-date-trigger inv-text mt-1 text-base"
                  allowClear={false}
                />
              </div>
              <button
                type="button"
                className="cr-btn cr-btn-primary cr-btn-sm"
                disabled={pending || returnBy === ''}
                onClick={() =>
                  void run(() => extendLoan(loan.bookingId, returnBy), {
                    title: 'Change the return date?',
                    confirmLabel: 'Save return date',
                  })
                }
              >
                Save return date
              </button>
              <p className="w-full text-[12px] text-ink-soft">
                Due back {loan.dueOn} now. Keeping {loan.isEquipment ? 'them' : 'it'} longer is
                checked against what is already promised for those days
                {loan.email ? ', and the borrower is emailed the new date' : ''}.
              </p>
            </div>
          </div>
      ) : null}
    </li>
  );
}

function EquipmentRowView({
  item,
  history,
  canEditCatalog,
  onNotice,
}: {
  item: EquipmentRow;
  history: Array<{ line: string; who: string | null; when: string }>;
  canEditCatalog: boolean;
  onNotice: (notice: { ok: boolean; message: string }) => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [editing, setEditing] = useState(false);
  const [location, setLocation] = useState(item.location ?? '');
  const [owned, setOwned] = useState(String(item.owned));
  const [damaged, setDamaged] = useState(String(item.damaged));
  const confirm = useConfirm();

  const serviceable = Math.max(0, item.owned - item.damaged);
  const pct =
    item.pct ?? (serviceable > 0 ? Math.min(100, Math.round((item.available / serviceable) * 100)) : 0);

  const held = [
    item.onLoan ? `${item.onLoan.toLocaleString('en-US')} borrowed` : null,
    item.reserved ? `${item.reserved.toLocaleString('en-US')} promised` : null,
    item.damaged ? `${item.damaged.toLocaleString('en-US')} out of service` : null,
  ].filter(Boolean);

  return (
    <li className="border-b border-hairline last:border-b-0">
      <div className="px-4 py-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="nm font-semibold text-ink">{item.name}</p>
            <p className="text-[12px] text-ink-soft">
              {item.location || 'No location set'} · {held.length > 0 ? held.join(' · ') : 'All in stock'}
            </p>
            {item.description ? (
              <p className="truncate text-[11.5px] text-ink-soft" title={item.description}>
                {item.description}
              </p>
            ) : null}
            {!item.isActive ? <span className="pill p-muted mt-1">Inactive</span> : null}
          </div>
          {item.owned === 0 ? (
            <span className="pill p-muted">Set a count</span>
          ) : (
            <p className="whitespace-nowrap text-[12px] text-ink-soft">
              <span className={`inv-free inline ${item.available === 0 ? 'is-none' : ''}`}>
                {item.available.toLocaleString('en-US')}
              </span>{' '}
              of {item.owned.toLocaleString('en-US')}
            </p>
          )}
        </div>
        {item.owned === 0 ? null : (
          <div className="inv-bar !w-full" role="img" aria-label={`${item.available} of ${serviceable} available`}>
            <div className={`inv-bar-fill ${item.available === 0 ? 'is-none' : ''}`} style={{ width: `${pct}%` }} />
          </div>
        )}
        <button
          type="button"
          className="mt-2 text-[13px] font-bold text-green hover:underline"
          aria-expanded={editing}
          onClick={() => setEditing(!editing)}
        >
          Count &amp; history
        </button>
      </div>

      {editing ? (
        <div className="inv-edit px-4 py-3">
            <div className="grid gap-5">
              <div className="flex flex-wrap items-end gap-3">
                <label className="block">
                  <span className="inv-field-label">Where it is kept</span>
                  <input
                    type="text"
                    value={location}
                    onChange={(event) => setLocation(event.target.value)}
                    placeholder="e.g. GSO stockroom"
                    className="st-filter-field inv-text"
                  />
                </label>
                <label className="block">
                  <span className="inv-field-label">How many owned</span>
                  <input
                    type="number"
                    min={0}
                    step={1}
                    inputMode="numeric"
                    onKeyDown={preventNonWholeNumber}
                    value={owned}
                    onChange={(event) => setOwned(event.target.value)}
                    className="st-filter-field inv-num"
                  />
                </label>
                <label className="block">
                  <span className="inv-field-label">Out of service</span>
                  <input
                    type="number"
                    min={0}
                    step={1}
                    inputMode="numeric"
                    onKeyDown={preventNonWholeNumber}
                    value={damaged}
                    onChange={(event) => setDamaged(event.target.value)}
                    className="st-filter-field inv-num"
                  />
                </label>
                <button
                  type="button"
                  className="cr-btn cr-btn-primary cr-btn-sm"
                  disabled={pending}
                  onClick={async () => {
                    const confirmed = await confirm({
                      title: `Save the counts for ${item.name}?`,
                      message: 'What can be lent changes for everyone straight away.',
                      confirmLabel: 'Save',
                    });

                    if (!confirmed) {
                      return;
                    }

                    startTransition(async () => {
                      const result = await updateStock(item.id, {
                        totalQuantity: owned === '' ? null : Number(owned),
                        damagedQuantity: damaged === '' ? 0 : Number(damaged),
                        capacity: null,
                        location: location.trim() || null,
                      });
                      onNotice(result);
                      if (result.ok) {
                        router.refresh();
                      }
                    });
                  }}
                >
                  Save
                </button>
                <p className="w-full text-[12px] text-ink-soft">
                  Bought more, or repaired some? Change the counts here. Items lost by a borrower
                  are written off from their loan instead, so the record shows who had them.
                </p>
              </div>

              <div>
                <p className="inv-field-label">Recent history</p>
                <HistoryList entries={history} />
              </div>
            </div>

            {canEditCatalog ? (
              <CatalogActions item={item} what="This item" onNotice={onNotice} />
            ) : null}
          </div>
      ) : null}
    </li>
  );
}

function FacilityRowView({
  facility,
  history,
  canEditCatalog,
  onNotice,
}: {
  facility: FacilityRow;
  history: Array<{ line: string; who: string | null; when: string }>;
  canEditCatalog: boolean;
  onNotice: (notice: { ok: boolean; message: string }) => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [editing, setEditing] = useState(false);
  const [location, setLocation] = useState(facility.location ?? '');
  const [capacity, setCapacity] = useState(
    facility.capacity !== null ? String(facility.capacity) : '',
  );
  const confirm = useConfirm();

  const detail =
    facility.tone === 'busy' && facility.busyWith
      ? `${facility.busyWith}${facility.busyUntil ? ` · until ${facility.busyUntil}` : ''}`
      : null;

  return (
    <li className="border-b border-hairline last:border-b-0">
      <div className="px-4 py-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="nm font-semibold text-ink">{facility.name}</p>
            <p className="text-[12px] text-ink-soft">
              {facility.location || 'No location set'}
              {facility.capacity ? ` · holds ${facility.capacity.toLocaleString('en-US')} people` : ''}
            </p>
            <p className="text-[12px] text-ink-soft">
              {facility.nextAt ? `Next: ${facility.nextAt}` : 'Nothing booked'}
            </p>
            {detail ? <p className="text-[12px] text-ink-soft">{detail}</p> : null}
            {facility.description ? (
              <p className="truncate text-[11.5px] text-ink-soft" title={facility.description}>
                {facility.description}
              </p>
            ) : null}
            {!facility.isActive ? <span className="pill p-muted mt-1">Inactive</span> : null}
          </div>
          <span className={`pill ${facility.tone === 'free' ? 'p-green' : 'p-amber'}`}>
            {facility.tone === 'free' ? 'Free now' : 'In use'}
          </span>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <button
            type="button"
            className="text-[13px] font-bold text-green hover:underline"
            aria-expanded={editing}
            onClick={() => setEditing(!editing)}
          >
            Details
          </button>
            {facility.bookingId ? (
              <button
                type="button"
                className="cr-btn cr-btn-sm cr-btn-primary"
                disabled={pending}
                onClick={async () => {
                  const confirmed = await confirm({
                    title: `Mark ${facility.name} done?`,
                    message: 'It will show as free straight away.',
                    confirmLabel: 'Mark done',
                  });

                  if (confirmed) {
                    startTransition(async () => {
                      const result = await finishLoan(facility.bookingId!);
                      onNotice(result);
                      if (result.ok) {
                        router.refresh();
                      }
                    });
                  }
                }}
              >
                Done
              </button>
            ) : null}
        </div>
      </div>

      {editing ? (
        <div className="inv-edit px-4 py-3">
            <div className="grid gap-5">
              <div className="flex flex-wrap items-end gap-3">
                <label className="block">
                  <span className="inv-field-label">Where it is</span>
                  <input
                    type="text"
                    value={location}
                    onChange={(event) => setLocation(event.target.value)}
                    placeholder="e.g. Beside the Municipal Hall"
                    className="st-filter-field inv-text"
                  />
                </label>
                <label className="block">
                  <span className="inv-field-label">Holds (people)</span>
                  <input
                    type="number"
                    min={0}
                    step={1}
                    inputMode="numeric"
                    onKeyDown={preventNonWholeNumber}
                    value={capacity}
                    onChange={(event) => setCapacity(event.target.value)}
                    className="st-filter-field inv-num"
                  />
                </label>
                <button
                  type="button"
                  className="cr-btn cr-btn-primary cr-btn-sm"
                  disabled={pending}
                  onClick={async () => {
                    const confirmed = await confirm({
                      title: `Save the details for ${facility.name}?`,
                      confirmLabel: 'Save',
                    });

                    if (!confirmed) {
                      return;
                    }

                    startTransition(async () => {
                      const result = await updateStock(facility.id, {
                        totalQuantity: null,
                        damagedQuantity: 0,
                        capacity: capacity === '' ? null : Number(capacity),
                        location: location.trim() || null,
                      });
                      onNotice(result);
                      if (result.ok) {
                        router.refresh();
                      }
                    });
                  }}
                >
                  Save
                </button>
              </div>

              <div>
                <p className="inv-field-label">Recent history</p>
                <HistoryList entries={history} />
              </div>
            </div>

            {canEditCatalog ? (
              <CatalogActions item={facility} what="This venue" onNotice={onNotice} />
            ) : null}
          </div>
      ) : null}
    </li>
  );
}

function HistoryList({
  entries,
}: {
  entries: Array<{ line: string; who: string | null; when: string }>;
}) {
  if (entries.length === 0) {
    return <p className="text-[12px] text-ink-soft">Nothing recorded yet.</p>;
  }

  return (
    <ol className="inv-history">
      {entries.map((entry, index) => (
        <li key={index}>
          <p className="text-[12.5px] text-ink">{entry.line}</p>
          <p className="text-[11.5px] text-ink-soft">
            {entry.when}
            {entry.who ? ` · ${entry.who}` : ''}
          </p>
        </li>
      ))}
    </ol>
  );
}

function CatalogActions({
  item,
  what,
  onNotice,
}: {
  item: { id: number; name: string; isActive: boolean };
  what: string;
  onNotice: (notice: { ok: boolean; message: string }) => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [confirming, setConfirming] = useState(false);
  const confirm = useConfirm();

  const run = (action: () => Promise<{ ok: boolean; message: string }>): void => {
    setConfirming(false);

    startTransition(async () => {
      const result = await action();
      onNotice(result);

      if (result.ok) {
        router.refresh();
      }
    });
  };

  return (
    <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-hairline pt-3">
      <span className="inv-field-label !mb-0 mr-1">Catalog</span>

      <Link href={routes.adminResourcesEdit(item.id)} className="cr-btn cr-btn-sm">
        Edit details
      </Link>

      <button
        type="button"
        className="cr-btn cr-btn-sm"
        disabled={pending}
        onClick={async () => {
          const confirmed = await confirm(
            item.isActive
              ? {
                  title: `Deactivate ${item.name}?`,
                  message: 'Nobody can ask for it until it is activated again. Its history stays.',
                  confirmLabel: 'Deactivate',
                  tone: 'danger',
                }
              : { title: `Activate ${item.name}?`, confirmLabel: 'Activate' },
          );

          if (confirmed) {
            run(() => toggleResourceActive(item.id));
          }
        }}
      >
        {item.isActive ? 'Deactivate' : 'Activate'}
      </button>

      {confirming ? (
        <>
          <button
            type="button"
            className="cr-btn cr-btn-sm cr-btn-danger"
            disabled={pending}
            onClick={() => run(() => removeResource(item.id))}
          >
            Delete {item.name}
          </button>
          <button type="button" className="cr-btn cr-btn-sm" onClick={() => setConfirming(false)}>
            Keep it
          </button>
          <span className="text-[12px] text-ink-soft">
            Its booking history goes too. Deactivating keeps the history.
          </span>
        </>
      ) : (
        <>
          <button
            type="button"
            className="cr-btn cr-btn-sm cr-btn-danger"
            disabled={pending}
            onClick={() => setConfirming(true)}
          >
            Delete
          </button>
          <span className="text-[12px] text-ink-soft">
            {item.isActive
              ? 'Deactivating stops new requests for it; its history stays.'
              : `Inactive — citizens cannot ask for it. ${what} keeps its history.`}
          </span>
        </>
      )}
    </div>
  );
}
