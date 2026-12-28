/**
 * The page bar's title: the name of the sidebar tab the page belongs to, so a
 * sub-page ("Edit item") still reads as its section. The labels match
 * `sidebar-links.tsx`; History, Profile and Staff are in the account menu.
 */
const SECTIONS: ReadonlyArray<[prefix: string, label: string]> = [
  ['/admin/dashboard', 'Dashboard'],
  ['/my-dashboard', 'Dashboard'],
  ['/dashboard', 'Dashboard'],
  ['/requests', 'Internal'],
  ['/bookings', 'Booking'],
  ['/inventory', 'Resources'],
  ['/admin/resources', 'Resources'],
  ['/reports', 'Reports'],
  ['/hierarchy', 'Office Hierarchy'],
  ['/admin/requests', 'Requests'],
  ['/admin/users', 'Users'],
  ['/admin/audit-log', 'Audit Log'],
  ['/admin/departments', 'Departments'],
  ['/admin/route-templates', 'Route Templates'],
  ['/admin/request-types', 'Request Types'],
  ['/history', 'History'],
  ['/profile', 'Profile'],
  ['/staff', 'Staff'],
];

export function sectionTitle(pathname: string, fallback: string): string {
  const match = SECTIONS.find(([prefix]) => pathname === prefix || pathname.startsWith(`${prefix}/`));

  return match?.[1] ?? fallback;
}
