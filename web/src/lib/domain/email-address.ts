/** Email rules shared by the public form's checks (client-safe: no imports). */

export const EMAIL_MAX = 255;

/** One plain address: no display names, lists or brackets a mailer could split. */
const EMAIL_RE = /^[^\s@,;:<>()[\]"\\]+@[^\s@,;:<>()[\]"\\]+\.[^\s@,;:<>()[\]"\\]+$/;

export function isEmail(value: string): boolean {
  return value.length <= EMAIL_MAX && EMAIL_RE.test(value);
}

export function normaliseEmail(value: string): string {
  return value.trim().toLowerCase();
}

/**
 * The mailbox behind an address, for counting only: `juan+1@…` and, at Gmail,
 * `j.uan@…` all reach the same person, so they share one allowance.
 */
export function mailboxKey(value: string): string {
  const email = normaliseEmail(value);
  const at = email.lastIndexOf('@');
  const domain = email.slice(at + 1);
  const name = email.slice(0, at).split('+')[0];

  return ['gmail.com', 'googlemail.com'].includes(domain)
    ? `${name.replace(/\./g, '')}@gmail.com`
    : `${name}@${domain}`;
}
