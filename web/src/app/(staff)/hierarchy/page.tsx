import type { Metadata } from 'next';
import { forbidden, notFound } from 'next/navigation';
import { AuthenticatedPage } from '@/components/shell/authenticated-page';
import { requireActor } from '@/lib/auth/actor';
import { routes } from '@/lib/routes';
import {
  canManageHierarchy,
  canOpenHierarchy,
  hierarchyFor,
  hierarchyOffices,
} from '@/lib/domain/office-hierarchy';
import { HierarchyEditor } from './hierarchy-editor';

export const metadata: Metadata = { title: 'Office Hierarchy' };

/** Ranks and holders change from this page and from Users, so nothing caches. */
export const dynamic = 'force-dynamic';

/**
 * An office's staff hierarchy: its ranks, which of them review internal
 * requests before the office decides, and who holds each.
 *
 * A Supervisor sees and edits their own office (an office id in the URL is
 * ignored for them); a super admin picks any office. The writes re-check the
 * same rule in `app/actions/hierarchy.ts`.
 */
export default async function OfficeHierarchyPage({
  searchParams,
}: {
  searchParams: Promise<{ department?: string }>;
}) {
  const actor = await requireActor();

  if (!canOpenHierarchy(actor)) {
    forbidden();
  }

  const isAdmin = actor.can('manage system');
  const offices = isAdmin ? await hierarchyOffices() : [];
  const requested = Number((await searchParams).department);

  const departmentId = isAdmin
    ? Number.isInteger(requested) && requested > 0
      ? requested
      : (offices[0]?.id ?? null)
    : actor.departmentId;

  if (departmentId === null) {
    return (
      <AuthenticatedPage title="Office Hierarchy">
        <p className="callout p-amber">Add an office first, then set up its hierarchy here.</p>
      </AuthenticatedPage>
    );
  }

  if (!canManageHierarchy(actor, departmentId)) {
    forbidden();
  }

  const view = await hierarchyFor(departmentId);

  if (!view) {
    notFound();
  }

  return (
    <AuthenticatedPage
      title="Office Hierarchy"
      pageActions={
        isAdmin ? (
          // A plain GET form: picking an office is navigation, not a write.
          <form method="GET" action={routes.officeHierarchy()} className="toolbar">
            <div className="field">
              <label htmlFor="hierarchy-office" className="sr-only">
                Office
              </label>
              <select
                id="hierarchy-office"
                name="department"
                defaultValue={String(view.department.id)}
                className="w-64"
              >
                {offices.map((office) => (
                  <option key={office.id} value={office.id}>
                    {office.name} ({office.code})
                  </option>
                ))}
              </select>
            </div>
            <button type="submit" className="cr-btn cr-btn-sm">
              Open
            </button>
          </form>
        ) : null
      }
    >
      <HierarchyEditor view={view} />
    </AuthenticatedPage>
  );
}
