import { describe, expect, it } from 'vitest';
import { sectionTitle } from '@/components/shell/section-title';

describe('sectionTitle', () => {
  it.each([
    ['/my-dashboard', 'Dashboard'],
    ['/requests', 'Internal'],
    ['/requests/12/created', 'Internal'],
    ['/bookings', 'Booking'],
    ['/inventory', 'Resources'],
    ['/admin/requests', 'Requests'],
    ['/admin/request-types/3/edit', 'Request Types'],
    ['/staff/4', 'Staff'],
  ])('%s reads %s', (path, label) => {
    expect(sectionTitle(path, 'x')).toBe(label);
  });

  it('falls back to the page title', () => {
    expect(sectionTitle('/somewhere', 'Somewhere')).toBe('Somewhere');
  });
});
