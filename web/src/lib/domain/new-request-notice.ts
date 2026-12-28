import { usersWithPermission } from '@/lib/auth/rbac';
import { notifyMany } from '@/lib/domain/notifications';
import { departmentTriagers } from '@/lib/domain/triagers';
import { routes } from '@/lib/routes';

/**
 * The header bell for a citizen request that just reached an office: its
 * supervisors, and either the staff member it was assigned to or, when it is in
 * the pool, everyone who can claim it. `held` is a request waiting in
 * "Incoming / Unverified" instead.
 */
export async function announceNewRequest(request: {
  trackingNumber: string;
  documentType: string | null;
  citizenName: string | null;
  departmentId: number | null;
  held: boolean;
  assignee?: { id: number; name: string } | null;
}): Promise<void> {
  const { trackingNumber, departmentId, held, assignee = null } = request;

  const [triagers, staff] = await Promise.all([
    departmentTriagers(departmentId),
    departmentId !== null && !assignee ? usersWithPermission('accept documents', departmentId) : Promise.resolve([]),
  ]);

  const triagerIds = triagers.map((triager) => triager.id).filter((userId) => userId !== assignee?.id);
  const staffIds = staff.map((member) => member.id).filter((userId) => !triagerIds.includes(userId));
  const subject = [request.documentType || 'Document', request.citizenName || 'no name'];

  const send = async (userIds: number[], hint: string, url: string): Promise<void> => {
    if (userIds.length > 0) {
      await notifyMany(userIds, {
        event: 'new_ticket',
        title: held ? 'Request held for checking' : assignee ? 'New request' : 'New request in department pool',
        body: [...subject, held ? 'A possible duplicate, waiting to be checked' : hint].join(' — '),
        url,
        tracking_number: trackingNumber,
      });
    }
  };

  await send(
    triagerIds,
    assignee ? `Assigned to ${assignee.name}` : 'Unassigned (Available Pool)',
    routes.dashboard(held ? { tab: 'incoming' } : { tab: 'pending', open: trackingNumber }),
  );
  if (assignee) {
    await notifyMany([assignee.id], {
      event: 'assigned',
      title: `New assignment: ${trackingNumber}`,
      body: [...subject, 'Assigned to you. Accept it to start.'].join(' — '),
      url: routes.staffDashboard({ tab: 'pending', open: trackingNumber }),
      tracking_number: trackingNumber,
    });
  }

  await send(
    staffIds,
    'Ready to claim in your department pool',
    routes.staffDashboard(held ? { tab: 'incoming' } : { tab: 'pending', open: trackingNumber }),
  );
}
