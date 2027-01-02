import type { Metadata } from 'next';
import { AuthenticatedPage } from '@/components/shell/authenticated-page';
import { requireActor, requirePermission } from '@/lib/auth/actor';
import { calendar } from '@/lib/domain/booking-calendar';
import { canViewAll } from '@/lib/domain/scope';
import { BookingCalendar } from './booking-calendar';

export const metadata: Metadata = { title: 'Booking' };

export const dynamic = 'force-dynamic';

/**
 * The office's approved, dated work on a month calendar, beside what is on the
 * selected day and what comes next. Staff and supervisors both see it;
 * rescheduling and cancelling stay with whoever holds `manage bookings`.
 */
export default async function BookingsPage({ searchParams }: { searchParams: Promise<{ day?: string }> }) {
  const viewer = await requireActor();
  const actor = canViewAll(viewer) ? viewer : await requirePermission('manage bookings');
  const { day } = await searchParams;

  return (
    <AuthenticatedPage title="Booking" fixedHeight>
      <BookingCalendar data={await calendar(actor, day)} canManage={actor.can('manage bookings')} />
    </AuthenticatedPage>
  );
}
