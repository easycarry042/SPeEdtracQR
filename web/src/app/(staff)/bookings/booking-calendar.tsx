'use client';

import { useEffect, useMemo, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { cancelBooking, rescheduleBooking } from '@/app/actions/bookings';
import type { BookingKind, CalendarBooking, CalendarData } from '@/lib/domain/booking-calendar';
import { useConfirm, type ConfirmOptions } from '@/components/confirm-dialog';

/** A month of approved, dated work; see `lib/domain/booking-calendar.ts`. */
const FILTERS: Array<{ key: BookingKind | 'all'; label: string }> = [
  { key: 'all', label: 'All' },
  { key: 'venue', label: 'Venues' },
  { key: 'equipment', label: 'Equipment' },
  { key: 'service', label: 'Services' },
];
/** Within this many days, an entry is flagged for preparation. */
const SOON_DAYS = 7;
const DOWS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const iso = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const fromIso = (value: string): Date => new Date(`${value}T00:00:00`);

type Notice = { ok: boolean; message: string } | null;

export function BookingCalendar({ data, canManage }: { data: CalendarData; canManage: boolean }) {
  const [filter, setFilter] = useState<BookingKind | 'all'>('all');
  const [selected, setSelected] = useState(data.defaultDate);
  const [view, setView] = useState(() => {
    const base = fromIso(data.defaultDate);

    return new Date(base.getFullYear(), base.getMonth(), 1);
  });
  const [picker, setPicker] = useState(false);
  const [pickerYear, setPickerYear] = useState(view.getFullYear());
  const [notice, setNotice] = useState<Notice>(null);
  const pickerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!picker) {
      return;
    }

    const onDown = (event: MouseEvent): void => {
      if (pickerRef.current && !pickerRef.current.contains(event.target as Node)) {
        setPicker(false);
      }
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setPicker(false);
      }
    };

    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [picker]);

  const monthNames = useMemo(
    () => Array.from({ length: 12 }, (_, m) => new Date(2000, m, 1).toLocaleDateString(undefined, { month: 'short' })),
    [],
  );

  /**
   * Whole weeks, Sunday-first, including the days either side of the month —
   * drawn muted rather than leaving the first and last rows ragged.
   */
  const weeks = useMemo(() => {
    const year = view.getFullYear();
    const month = view.getMonth();
    const leading = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const rows = Math.ceil((leading + daysInMonth) / 7);

    return Array.from({ length: rows }, (_, w) =>
      Array.from({ length: 7 }, (_, d) => {
        const date = new Date(year, month, 1 - leading + w * 7 + d);
        const key = iso(date);

        return {
          day: date.getDate(),
          iso: key,
          outside: date.getMonth() !== month,
          label: date.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }),
        };
      }),
    );
  }, [view]);

  const select = (day: string): void => {
    setSelected(day);

    // Picking a day in a neighbouring month moves the month with it.
    const picked = fromIso(day);

    if (picked.getMonth() !== view.getMonth() || picked.getFullYear() !== view.getFullYear()) {
      setView(new Date(picked.getFullYear(), picked.getMonth(), 1));
    }
  };

  const shortLabel = fromIso(selected).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  const monthLabel = view.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  const shown = data.bookings.filter((booking) => filter === 'all' || booking.kind === filter);
  const byDate: Record<string, CalendarBooking[]> = {};

  for (const booking of shown) {
    (byDate[booking.day] ??= []).push(booking);
  }

  const dayBookings = byDate[selected] ?? [];
  const upcoming = shown.filter((booking) => booking.day > data.today);
  const daysAway = (day: string): number =>
    Math.round((fromIso(day).getTime() - fromIso(data.today).getTime()) / 86_400_000);

  return (
    <div className="page-shell">
      {notice ? (
        <div
          className={`bk-card shrink-0 px-4 py-3 text-[length:var(--fs-small)] font-medium ${notice.ok ? 'text-green-deep' : 'text-status-red'}`}
          style={notice.ok ? undefined : { borderColor: 'var(--red)' }}
          role={notice.ok ? 'status' : 'alert'}
        >
          {notice.message}
        </div>
      ) : null}

      <div className="grid min-h-0 flex-1 gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
        <section className="bk-card min-h-[520px] lg:min-h-0" aria-label="Reservation calendar">
          <div className="bk-card-head flex-wrap">
            <div className="relative" ref={pickerRef}>
              <h2>
                <button
                  type="button"
                  onClick={() => {
                    setPickerYear(view.getFullYear());
                    setPicker(!picker);
                  }}
                  className="bk-month bk-month-btn"
                  aria-expanded={picker}
                  aria-haspopup="dialog"
                  aria-label={`Choose month, currently ${monthLabel}`}
                >
                  <span>{monthLabel}</span>
                  <svg
                    className={`h-4 w-4 shrink-0 text-ink-soft transition-transform${picker ? ' rotate-180' : ''}`}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.4"
                    viewBox="0 0 24 24"
                    aria-hidden="true"
                  >
                    <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                  </svg>
                </button>
              </h2>
              {picker ? (
                <div className="bk-picker" role="dialog" aria-label="Choose month and year">
                  <div className="flex items-center justify-between">
                    <button type="button" onClick={() => setPickerYear(pickerYear - 1)} aria-label="Previous year" className="bk-picker-step">
                      <Chevron d="M15 19l-7-7 7-7" />
                    </button>
                    <label className="sr-only" htmlFor="bk-picker-year">
                      Year
                    </label>
                    <input
                      id="bk-picker-year"
                      type="number"
                      inputMode="numeric"
                      min={1900}
                      max={2999}
                      value={pickerYear}
                      onChange={(event) => setPickerYear(Number(event.target.value))}
                      className="bk-picker-year"
                    />
                    <button type="button" onClick={() => setPickerYear(pickerYear + 1)} aria-label="Next year" className="bk-picker-step">
                      <Chevron d="M9 5l7 7-7 7" />
                    </button>
                  </div>
                  <div className="mt-3 grid grid-cols-3 gap-1.5">
                    {monthNames.map((name, month) => {
                      const on = month === view.getMonth() && pickerYear === view.getFullYear();

                      return (
                        <button
                          key={name}
                          type="button"
                          onClick={() => {
                            if (Number.isFinite(pickerYear) && pickerYear >= 1900 && pickerYear <= 2999) {
                              setView(new Date(pickerYear, month, 1));
                              setPicker(false);
                            }
                          }}
                          className={`bk-picker-month${on ? ' on' : ''}`}
                          aria-pressed={on}
                        >
                          {name}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}
            </div>

            <div className="bk-filters" role="group" aria-label="Show">
              {FILTERS.map(({ key, label }) => (
                <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}>
                  {key === 'all' ? null : <span className={`bk-dot bk-${key}`} aria-hidden="true" />}
                  {label}
                </button>
              ))}
            </div>

            <div className="bk-nav" role="group" aria-label="Change month">
              <button type="button" onClick={() => setView(new Date(view.getFullYear(), view.getMonth() - 1, 1))} aria-label="Previous month">
                <Chevron d="M15 19l-7-7 7-7" />
              </button>
              <button
                type="button"
                onClick={() => {
                  const t = new Date();
                  setView(new Date(t.getFullYear(), t.getMonth(), 1));
                  setSelected(iso(t));
                }}
              >
                Today
              </button>
              <button type="button" onClick={() => setView(new Date(view.getFullYear(), view.getMonth() + 1, 1))} aria-label="Next month">
                <Chevron d="M9 5l7 7-7 7" />
              </button>
            </div>
          </div>

          {/* Sunday in red, the non-working day. */}
          <div className="bk-dows" aria-hidden="true">
            {DOWS.map((dow, index) => (
              <div key={dow} className={`bk-dow${index === 0 ? ' bk-dow-sun' : ''}`}>
                {dow}
              </div>
            ))}
          </div>

          <div className="bk-weeks">
            {weeks.map((week, wi) => (
              <div key={wi} className="bk-week">
                {week.map((cell, di) => {
                  const classes = [
                    'bk-day',
                    cell.iso === selected ? 'bk-day-on' : '',
                    cell.iso === data.today ? 'bk-day-today' : '',
                    cell.outside ? 'bk-day-out' : '',
                    di === 0 ? 'bk-day-sun' : '',
                  ]
                    .filter(Boolean)
                    .join(' ');
                  const entries = byDate[cell.iso] ?? [];
                  const count = entries.length;
                  const clash = entries.some((entry) => entry.conflict);

                  return (
                    <div key={cell.iso} className="h-full">
                      <button
                        type="button"
                        onClick={() => select(cell.iso)}
                        className={classes}
                        aria-pressed={cell.iso === selected}
                        aria-current={cell.iso === data.today ? 'date' : undefined}
                        aria-label={
                          cell.label +
                          (count > 0
                            ? `, ${entries.map((entry) => entry.title).join(', ')}${clash ? ', with an overlap to resolve' : ''}`
                            : '')
                        }
                      >
                        <span className="bk-day-n">{cell.day}</span>
                        {count > 0 ? (
                          <span className="bk-chips">
                            {entries.slice(0, 2).map((entry) => (
                              <span key={entry.key} className={`bk-chip bk-${entry.kind}${entry.conflict ? ' is-clash' : ''}`}>
                                {entry.chip}
                              </span>
                            ))}
                            {count > 2 ? <span className="bk-more">+{count - 2} more</span> : null}
                          </span>
                        ) : null}
                      </button>
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        </section>

        <div className="flex min-h-0 flex-col gap-5">
          <section className="bk-card min-h-[260px] flex-1" aria-label="Scheduled on the selected day">
            <div className="bk-card-head">
              <h2 className="bk-title">{selected === data.today ? 'Scheduled today' : `Scheduled on ${shortLabel}`}</h2>
              <span className="bk-head-count">{dayBookings.length}</span>
            </div>
            <div className="bk-card-body">
              {dayBookings.length === 0 ? (
                <Empty icon="calendar">Nothing approved is scheduled on this day</Empty>
              ) : (
                dayBookings.map((booking) => (
                  <DayItem key={booking.key} booking={booking} canManage={canManage} onNotice={setNotice} />
                ))
              )}
            </div>
          </section>

          <section className="bk-card min-h-[260px] flex-1" aria-label="Coming up next">
            <div className="bk-card-head">
              <h2 className="bk-title">Coming up next</h2>
              <span className="bk-head-count">{upcoming.length}</span>
            </div>
            <div className="bk-card-body">
              {upcoming.length === 0 ? (
                <Empty icon="clock">There is nothing coming up</Empty>
              ) : (
                upcoming.map((booking) => {
                  const away = daysAway(booking.day);

                  return (
                    // Each row jumps the calendar to that day.
                    <button key={booking.key} type="button" onClick={() => select(booking.day)} className="bk-item">
                      <p className="bk-item-title">
                        <span className={`bk-dot bk-${booking.kind}`} aria-hidden="true" /> {booking.title}
                      </p>
                      <p className="bk-item-meta">
                        {booking.upcomingLabel}, {booking.requester}
                      </p>
                      {away <= SOON_DAYS ? (
                        <span className="pill p-amber mt-1.5">{away === 1 ? 'Tomorrow' : `In ${away} days`}, prepare</span>
                      ) : null}
                    </button>
                  );
                })
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

function DayItem({
  booking,
  canManage,
  onNotice,
}: {
  booking: CalendarBooking;
  canManage: boolean;
  onNotice: (notice: Notice) => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [resched, setResched] = useState(false);
  const [starts, setStarts] = useState(booking.startsLocal ?? '');
  const [ends, setEnds] = useState(booking.endsLocal ?? '');

  const confirm = useConfirm();

  /** Runs a booking change; with `ask`, the person confirms first. */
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
        setResched(false);
        router.refresh();
      }
    });
  };

  const id = booking.id;

  return (
    <div className={`bk-item${booking.conflict ? ' is-clash' : ''}`}>
      <p className="bk-item-title">
        <span className={`bk-dot bk-${booking.kind}`} aria-hidden="true" /> {booking.title}
      </p>
      {booking.chip !== booking.title && booking.kind !== 'service' ? <p className="bk-item-line">{booking.chip}</p> : null}
      {booking.window ? <p className="bk-item-line">{booking.window}</p> : null}
      {booking.purpose ? <p className="bk-item-line">{booking.purpose}</p> : null}
      <p className="bk-item-meta">Requested by {booking.requester}</p>
      <p className="bk-item-meta">
        {booking.assignee ? `Handled by ${booking.assignee}` : 'Unassigned'}
        {booking.office ? `, ${booking.office}` : ''}
      </p>
      <p className="bk-item-meta">
        <a href={`/track/${encodeURIComponent(booking.trackingNumber)}`} className="mono text-green hover:underline">
          {booking.trackingNumber}
        </a>
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <span className="pill p-green">{booking.id === null ? booking.requestStatus : `Reservation approved, ${booking.requestStatus}`}</span>
        {booking.quantity ? <span className="pill p-muted">Qty: {booking.quantity.toLocaleString()}</span> : null}
        {booking.conflict ? <span className="pill p-red">Overlaps another booking</span> : null}
      </div>

      {id === null || !booking.open || !canManage ? null : booking.ownerOnly ? (
        <p className="bk-item-meta">{booking.ownerOnly}</p>
      ) : (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => setResched(!resched)} className="cr-btn cr-btn-sm">
            Reschedule
          </button>
          <button
            type="button"
            disabled={pending}
            className="cr-btn cr-btn-sm cr-btn-danger"
            onClick={() =>
              void run(() => cancelBooking(id), {
                title: 'Cancel this booking?',
                message: 'The slot will be freed.',
                confirmLabel: 'Cancel booking',
                cancelLabel: 'Keep it',
                tone: 'danger',
              })
            }
          >
            Cancel
          </button>
        </div>
      )}

      {resched && id !== null ? (
        <form
          className="mt-3 space-y-2 border-t border-hairline pt-3"
          onSubmit={(event) => {
            event.preventDefault();
            void run(() => rescheduleBooking(id, starts, ends), {
              title: 'Move this booking?',
              message: 'The requester is told the new time.',
              confirmLabel: 'Reschedule',
            });
          }}
        >
          <div>
            <label className="st-filter-label" htmlFor={`bk-start-${booking.id}`}>
              New start
            </label>
            <input
              id={`bk-start-${booking.id}`}
              type="datetime-local"
              required
              value={starts}
              onChange={(event) => setStarts(event.target.value)}
              className="st-filter-field"
            />
          </div>
          <div>
            <label className="st-filter-label" htmlFor={`bk-end-${booking.id}`}>
              New end
            </label>
            <input
              id={`bk-end-${booking.id}`}
              type="datetime-local"
              required
              value={ends}
              onChange={(event) => setEnds(event.target.value)}
              className="st-filter-field"
            />
          </div>
          <button type="submit" disabled={pending} className="cr-btn cr-btn-sm cr-btn-primary">
            Save
          </button>
        </form>
      ) : null}
    </div>
  );
}

function Empty({ icon, children }: { icon: 'calendar' | 'clock'; children: React.ReactNode }) {
  return (
    <div className="bk-empty">
      <span className="bk-empty-icon">
        <svg fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24" aria-hidden="true">
          {icon === 'calendar' ? (
            <>
              <rect x="4" y="5" width="16" height="15" rx="2.5" />
              <path strokeLinecap="round" d="M4 10h16M9 3v4M15 3v4" />
            </>
          ) : (
            <>
              <circle cx="12" cy="12" r="8.5" />
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 7.5V12l3 2" />
            </>
          )}
        </svg>
      </span>
      <p>{children}</p>
    </div>
  );
}

function Chevron({ d }: { d: string }) {
  return (
    <svg className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.4" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d={d} />
    </svg>
  );
}
