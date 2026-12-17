import { createHmac, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { cookies } from 'next/headers';
import { SignJWT, jwtVerify } from 'jose';
import { db } from '@/lib/db';
import { isEmail, mailboxKey, normaliseEmail } from '@/lib/domain/email-address';
import { emailCodeMail } from '@/lib/mail/email-code';
import { sendMail, shouldSkipRecipient } from '@/lib/mail/send';
import { hit } from '@/lib/rate-limit';

/**
 * The 6-digit code a citizen enters before the public form will file.
 *
 * The code is stored only as an HMAC, lasts 10 minutes and allows 5 tries. A
 * correct one leaves a signed cookie naming the address, which `submitRequest`
 * checks — the form's disabled button is a courtesy, this is the lock.
 */
export const CODE_MINUTES = 10;
export const MAX_TRIES = 5;
export const RESEND_SECONDS = 60;
const VERIFIED_MINUTES = 30;
const COOKIE_NAME = 'speedtraqr_email';

/**
 * Codes need a mail server: without one nobody could ever file. Set
 * REQUEST_EMAIL_OTP=false to switch them off if mail goes down.
 */
export function emailCheckRequired(): boolean {
  return Boolean(process.env.MAIL_HOST) && (process.env.REQUEST_EMAIL_OTP ?? '').toLowerCase() !== 'false';
}

function secret(): Uint8Array {
  const value = process.env.SESSION_SECRET;

  if (!value || value.length < 32) {
    throw new Error('SESSION_SECRET must be set to at least 32 characters.');
  }

  return new TextEncoder().encode(value);
}

/** Bound to the challenge id, so equal codes never share a hash. */
export function hashCode(challengeId: string, code: string): string {
  return createHmac('sha256', secret()).update(`email-code|${challengeId}|${code}`).digest('hex');
}

export type SendResult = { ok: true; challengeId: string } | { ok: false; message: string };

export async function sendCode(rawEmail: string): Promise<SendResult> {
  const email = normaliseEmail(rawEmail);

  if (!isEmail(email)) {
    return { ok: false, message: 'Please enter a valid email address.' };
  }

  if (shouldSkipRecipient(email)) {
    return { ok: false, message: 'That address cannot receive email. Please use another one.' };
  }

  const mailbox = mailboxKey(email);

  if (!(await hit(`emailCode:wait:${mailbox}`, { max: 1, perSeconds: RESEND_SECONDS }))) {
    return { ok: false, message: 'A code was just sent. Please wait a minute before asking for another.' };
  }

  if (!(await hit(`emailCode:hour:${mailbox}`, { max: 6, perSeconds: 3600 }))) {
    return { ok: false, message: 'Too many codes were sent to this address. Please try again in an hour.' };
  }

  const challengeId = randomUUID();
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');

  await db.email_verifications.deleteMany({ where: { expires_at: { lt: new Date() } } });
  await db.email_verifications.create({
    data: {
      id: challengeId,
      email,
      code_hash: hashCode(challengeId, code),
      expires_at: new Date(Date.now() + CODE_MINUTES * 60_000),
    },
  });

  try {
    // Awaited, not queued: the citizen is waiting on it and must hear if it failed.
    await sendMail(emailCodeMail({ to: email, code, minutes: CODE_MINUTES }));
  } catch (error) {
    console.error('[email code] could not be sent:', error);

    return { ok: false, message: 'The code could not be sent. Please check the address and try again in a minute.' };
  }

  return { ok: true, challengeId };
}

/** The address proven by this code, or null with the reason to show. */
export async function confirmCode(
  challengeId: string,
  code: string,
): Promise<{ ok: true; email: string } | { ok: false; message: string }> {
  const expired = { ok: false as const, message: 'That code has expired or had too many tries. Please ask for a new one.' };
  const usable = { id: challengeId, consumed_at: null, expires_at: { gt: new Date() } };

  // Spend the try before looking: parallel guesses cannot share one.
  const { count } = await db.email_verifications.updateMany({
    where: { ...usable, attempts: { lt: MAX_TRIES } },
    data: { attempts: { increment: 1 } },
  });

  if (count === 0) {
    return expired;
  }

  const row = await db.email_verifications.findUnique({ where: { id: challengeId } });

  if (!row) {
    return expired;
  }

  const offered = Buffer.from(hashCode(challengeId, code));
  const stored = Buffer.from(row.code_hash);

  if (offered.length !== stored.length || !timingSafeEqual(offered, stored)) {
    return { ok: false, message: 'That code is not correct. Please check the email and try again.' };
  }

  const consumed = await db.email_verifications.updateMany({ where: usable, data: { consumed_at: new Date() } });

  return consumed.count === 1 ? { ok: true, email: row.email } : expired;
}

export async function rememberVerified(email: string): Promise<void> {
  const token = await new SignJWT({ email: normaliseEmail(email) })
    .setProtectedHeader({ alg: 'HS256' })
    .setAudience(COOKIE_NAME)
    .setIssuedAt()
    .setExpirationTime(`${VERIFIED_MINUTES}m`)
    .sign(secret());

  (await cookies()).set(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: VERIFIED_MINUTES * 60,
  });
}

/** Whether this browser has proven it can read mail sent to `email`. */
export async function isEmailVerified(email: string): Promise<boolean> {
  const token = (await cookies()).get(COOKIE_NAME)?.value;

  if (!token) {
    return false;
  }

  try {
    const { payload } = await jwtVerify(token, secret(), { audience: COOKIE_NAME });

    return payload.email === normaliseEmail(email);
  } catch {
    return false;
  }
}
