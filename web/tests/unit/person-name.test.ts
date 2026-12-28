import { describe, expect, it } from 'vitest';
import { formatPersonName } from '@/lib/domain/person-name';

describe('formatPersonName', () => {
  it.each([
    ['leigh andrew tubo', 'Leigh Andrew Tubo'],
    ['  LEIGH   ANDREW tubo ', 'Leigh Andrew Tubo'],
    ['juan dela cruz jr.', 'Juan Dela Cruz Jr.'],
    ['josé peña', 'José Peña'],
    ['ñoño santos', 'Ñoño Santos'],
    ['anna-marie o’neil', 'Anna-Marie O’Neil'],
    ["d'angelo reyes", "D'Angelo Reyes"],
    ['j.p. rizal', 'J.P. Rizal'],
    ['Ronald McDonald', 'Ronald McDonald'],
    ['pedro santos iii', 'Pedro Santos III'],
    ['', ''],
  ])('%s → %s', (typed, saved) => {
    expect(formatPersonName(typed)).toBe(saved);
    expect(formatPersonName(saved)).toBe(saved);
  });
});
