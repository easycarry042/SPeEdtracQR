import { randomUUID } from 'node:crypto';
import { cookies } from 'next/headers';
import { db } from '@/lib/db';
import { DocumentStatus } from '@/lib/domain/document-status';
import { mailboxKey, normaliseEmail } from '@/lib/domain/email-address';
import { ORIGIN_INTERNAL } from '@/lib/domain/scope';
import { clientIp, hit } from '@/lib/rate-limit';
import { addHours, now } from '@/lib/time';

/**
 * How much one person may file through the public form in a day.
 *
 * The mailbox limit is the real one. The device and address limits are loose
 * backstops: a counter terminal files for many people, and a whole office
 * shares one IP address.
 */
const DAY = 86_400;
export const DAILY = { mailbox: 5, device: 30, address: 100 } as const;

const DEVICE_COOKIE = 'speedtraqr_device';

/** A random number for this browser that lives one day and means nothing else. */
async function deviceId(): Promise<string> {
  const jar = await cookies();
  const known = jar.get(DEVICE_COOKIE)?.value;

  if (known && /^[0-9a-f-]{36}$/.test(known)) {
    return known;
  }

  const fresh = randomUUID();
  jar.set(DEVICE_COOKIE, fresh, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: DAY,
  });

  return fresh;
}

/** Counts one filing. Returns why it is refused, or null. Call just before saving. */
export async function spendDailyAllowance(email: string, headers: Headers): Promise<string | null> {
  const roomForAll =
    (await hit(`fileDay:address:${clientIp(headers)}`, { max: DAILY.address, perSeconds: DAY })) &&
    (await hit(`fileDay:device:${await deviceId()}`, { max: DAILY.device, perSeconds: DAY }));

  if (!roomForAll) {
    return 'Too many requests were filed from this device or network today. Please try again tomorrow, or file at the counter.';
  }

  if (!(await hit(`fileDay:mailbox:${mailboxKey(email)}`, { max: DAILY.mailbox, perSeconds: DAY }))) {
    return `You can file up to ${DAILY.mailbox} requests a day with one email address. Please try again tomorrow, or file at the counter.`;
  }

  return null;
}

/** The same person's request of the same type from the last 24 hours, if still open or done. */
export async function recentDuplicate(email: string, documentType: string): Promise<string | null> {
  const row = await db.documents.findFirst({
    where: {
      citizen_email: { equals: normaliseEmail(email), mode: 'insensitive' },
      document_type: documentType,
      origin: { not: ORIGIN_INTERNAL },
      deleted_at: null,
      status: { notIn: [DocumentStatus.Denied, DocumentStatus.Withdrawn] },
      created_at: { gte: addHours(now(), -24) },
    },
    orderBy: { created_at: 'desc' },
    select: { tracking_number: true },
  });

  return row?.tracking_number ?? null;
}
