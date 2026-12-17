/**
 * Cloudflare Turnstile, the bot check in front of "Send code" on the public
 * form. Off until both keys are set. The visitor's IP is deliberately not
 * passed on.
 */
const VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

export function turnstileSiteKey(): string | null {
  const siteKey = process.env.TURNSTILE_SITE_KEY;

  return siteKey && process.env.TURNSTILE_SECRET_KEY ? siteKey : null;
}

/** True when the check is off, or Cloudflare accepts the token. Fails closed. */
export async function passesTurnstile(token: string): Promise<boolean> {
  if (turnstileSiteKey() === null) {
    return true;
  }

  if (token === '' || token.length > 2048) {
    return false;
  }

  try {
    const response = await fetch(VERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret: process.env.TURNSTILE_SECRET_KEY, response: token }),
      signal: AbortSignal.timeout(8000),
    });
    const outcome = (await response.json()) as { success?: boolean };

    return outcome.success === true;
  } catch (error) {
    console.error('[turnstile] verification failed:', error);

    return false;
  }
}
