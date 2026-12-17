'use server';

import { headers } from 'next/headers';
import {
  confirmCode,
  emailCheckRequired,
  isEmailVerified,
  rememberVerified,
  sendCode,
} from '@/lib/domain/email-verification';
import { throttle } from '@/lib/rate-limit';
import { passesTurnstile } from '@/lib/turnstile';

/** The public form's "Send code" and "Verify". Public endpoints: both throttled. */
export type EmailCodeResult =
  | { ok: true; verified: true }
  | { ok: true; verified: false; challengeId: string }
  | { ok: false; message: string };

const BUSY = { ok: false, message: 'Too many attempts. Please wait a minute and try again.' } as const;
const FAILED = { ok: false, message: 'Something went wrong. Please try again.' } as const;

export async function requestEmailCode(email: string, turnstileToken: string): Promise<EmailCodeResult> {
  try {
    if (typeof email !== 'string' || typeof turnstileToken !== 'string') {
      return FAILED;
    }

    if (!emailCheckRequired() || (await isEmailVerified(email))) {
      return { ok: true, verified: true };
    }

    if (!(await throttle('emailCodeSend', await headers()))) {
      return BUSY;
    }

    if (!(await passesTurnstile(turnstileToken))) {
      return { ok: false, message: 'The security check did not pass. Please try again.' };
    }

    const sent = await sendCode(email);

    return sent.ok ? { ok: true, verified: false, challengeId: sent.challengeId } : sent;
  } catch (error) {
    console.error('[email code]', error);

    return FAILED;
  }
}

export async function confirmEmailCode(
  challengeId: string,
  code: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
  try {
    if (typeof challengeId !== 'string' || typeof code !== 'string' || !/^\d{6}$/.test(code.trim())) {
      return { ok: false, message: 'Enter the 6-digit code from the email.' };
    }

    if (!(await throttle('emailCodeVerify', await headers()))) {
      return BUSY;
    }

    const outcome = await confirmCode(challengeId, code.trim());

    if (!outcome.ok) {
      return outcome;
    }

    await rememberVerified(outcome.email);

    return { ok: true };
  } catch (error) {
    console.error('[email code]', error);

    return FAILED;
  }
}
