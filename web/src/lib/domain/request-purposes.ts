/**
 * The choices under "Specifications / purpose" on the public form. Client-safe.
 * The chosen text itself is saved in `documents.purpose`, so rewording one here
 * leaves requests already filed as they are.
 */
export const REQUEST_PURPOSES = [
  'LGU / Official City Event',
  'Barangay Activity',
  'School / Academic Activity',
  'Community / Non-Profit / Religious',
  'Private / Commercial Event',
  'Sports / Cultural Festival',
] as const;

/** Why this purpose is refused, or null. One must be chosen. */
export function purposeProblem(value: string): string | null {
  return (REQUEST_PURPOSES as readonly string[]).includes(value) ? null : 'Please choose a purpose from the list.';
}
