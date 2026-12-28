import { usersWithPermission } from '@/lib/auth/rbac';
import { notifyMany } from '@/lib/domain/notifications';
import { departmentTriagers } from '@/lib/domain/triagers';
import { routes } from '@/lib/routes';

/**
 * The header bell for a citizen request that just reached an office: its
 * supervisors, and the staff who can claim it. `held` is a request waiting in
 * "Incoming / Unverified" instead of the pool.
 */
export async function announceNewRequest(request: {
  trackingNumber: string;
  documentType: string | null;
  citizenName: string | null;
  departmentId: number | null;
  held: boolean;
}): Promise<void> {
  const { trackingNumber, departmentId, held } = request;

  const [triagers, staff] = await Promise.all([
    departmentTriagers(departmentId),
    departmentId !== null ? usersWithPermission('accept documents', departmentId) : Promise.resolve([]),
  ]);

  const triagerIds = triagers.map((triager) => triager.id);
  const staffIds = staff.map((member) => member.id).filter((userId) => !triagerIds.includes(userId));
  const subject = [request.documentType || 'Document', request.citizenName || 'no name'];

  const send = async (userIds: number[], hint: string, url: string): Promise<void> => {
    if (userIds.length > 0) {
      await notifyMany(userIds, {
        event: 'new_ticket',
        title: held ? 'Request held for checking' : 'New request in department pool',
        body: [...subject, held ? 'A possible duplicate, waiting to be checked' : hint].join(' — '),
        url,
        tracking_number: trackingNumber,
      });
    }
  };

  await send(
    triagerIds,
    'Unassigned (Available Pool)',
    routes.dashboard(held ? { tab: 'incoming' } : { tab: 'pending', open: trackingNumber }),
  );
  await send(
    staffIds,
    'Ready to claim in your department pool',
    routes.staffDashboard(held ? { tab: 'incoming' } : { tab: 'pending', open: trackingNumber }),
  );
}
