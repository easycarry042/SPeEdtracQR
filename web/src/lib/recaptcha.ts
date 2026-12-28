/**
 * Google reCAPTCHA v2 ("I'm not a robot"), the bot check on the public request
 * form. The box in the browser is a courtesy; `passesRecaptcha` is the lock.
 *
 * Without keys, development uses Google's published test pair, which always
 * passes. A production build has no such fallback: it refuses every request
 * until both keys are set. The visitor's IP is deliberately not passed on.
 */
const VERIFY_URL = 'https://www.google.com/recaptcha/api/siteverify';

const TEST_KEYS = {
  site: '6LeIxAcTAAAAAJcZVRqyHh71UMIEGNQ_MXjiZKhI',
  secret: '6LeIxAcTAAAAAGG-vFI1TnRWxMZNFuojJ4WifJWe',
};

function keys(): { site: string; secret: string } | null {
  const site = process.env.RECAPTCHA_SITE_KEY;
  const secret = process.env.RECAPTCHA_SECRET_KEY;

  if (site && secret) {
    return { site, secret };
  }

  return process.env.NODE_ENV === 'production' ? null : TEST_KEYS;
}

/** The public key the form's box needs, or null when the check is not set up. */
export function recaptchaSiteKey(): string | null {
  return keys()?.site ?? null;
}

/** True only when Google accepts the token. Anything else, an outage included, is a refusal. */
export async function passesRecaptcha(token: string): Promise<boolean> {
  const pair = keys();

  if (pair === null) {
    console.error('[recaptcha] RECAPTCHA_SITE_KEY and RECAPTCHA_SECRET_KEY are not set; refusing the request.');

    return false;
  }

  if (token === '' || token.length > 8192) {
    return false;
  }

  try {
    const response = await fetch(VERIFY_URL, {
      method: 'POST',
      body: new URLSearchParams({ secret: pair.secret, response: token }),
      signal: AbortSignal.timeout(8000),
    });
    const outcome = (await response.json()) as { success?: boolean };

    return outcome.success === true;
  } catch (error) {
    console.error('[recaptcha] verification failed:', error);

    return false;
  }
}
