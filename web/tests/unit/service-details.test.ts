import { describe, expect, it } from 'vitest';
import { answerErrors, composeDetails, readDetails, servicePlan } from '@/lib/domain/service-details';

const NOW = { date: '2026-12-28', time: '10:00' };
const from = (values: Record<string, string>) => (key: string) => values[key] ?? '';
const plan = (name: string) => servicePlan('service', name)!;

describe('service request details', () => {
  it.each([
    ['Other Venue Request', ['extra_end', 'extra_start']],
    ['Events Set-up', ['extra_event', 'extra_needs', 'extra_start']],
    ['Philippine Flag Requisition', ['quantity']],
    ['Layout Request', ['extra_material', 'extra_text']],
    ['Social Media Posting', ['extra_text', 'extra_title']],
    ['Program Assistance', ['extra_needs', 'extra_start', 'extra_venue']],
    ['Lei Making', []],
  ])('%s requires its own fields', (name, required) => {
    expect(Object.keys(answerErrors(plan(name), from({}), NOW)).sort()).toEqual(required);
  });

  it('plans only services, with any textarea last', () => {
    expect(servicePlan('booking', 'Events Set-up')).toBeNull();

    for (const name of ['Events Set-up', 'Layout Request', 'Social Media Posting', 'Program Assistance']) {
      expect(plan(name).fields.findIndex((field) => field.kind === 'textarea')).toBe(plan(name).fields.length - 1);
    }
  });

  it('checks times, counts and choices', () => {
    const venue = { needed_by: NOW.date, extra_start: '09:00', extra_end: '08:00', extra_people: '-3' };
    const errors = answerErrors(plan('Other Venue Request'), from(venue), NOW);
    expect(errors.extra_start).toContain('already passed');
    expect(errors.extra_end).toContain('after the start');
    expect(errors.extra_people).toContain('whole number');

    expect(answerErrors(plan('Layout Request'), from({ extra_material: 'Billboard', extra_text: 'x' }), NOW)).toHaveProperty(
      'extra_material',
    );
  });

  it('saves answers as text and reads them back', () => {
    const saved = composeDetails(
      plan('Events Set-up'),
      ' City  Plaza ',
      from({ extra_start: '13:30', extra_event: 'Fiesta', extra_needs: 'Stage\nStart time: chairs' }),
    );

    expect(saved).toBe(
      'City Plaza\nStart time: 1:30 PM\nName of the event: Fiesta\nWhat needs to be set up: Stage\nStart time: chairs',
    );
    expect(readDetails('service', 'Events Set-up', saved)).toEqual({
      main: 'City Plaza',
      answers: [
        { label: 'Start time', value: '1:30 PM', long: false },
        { label: 'Name of the event', value: 'Fiesta', long: false },
        { label: 'What needs to be set up', value: 'Stage\nStart time: chairs', long: true },
      ],
    });
  });

  it('shows requests filed before this unchanged', () => {
    expect(readDetails('service', 'Events Set-up', 'City Hall lobby')).toEqual({ main: 'City Hall lobby', answers: [] });
    expect(readDetails(null, 'Events Set-up', null)).toEqual({ main: null, answers: [] });
    expect(composeDetails(null, '', from({}))).toBeNull();
  });
});
