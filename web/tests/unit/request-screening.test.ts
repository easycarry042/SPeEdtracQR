import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Actor } from '@/lib/auth/actor';

/**
 * Screening on the public form: the emailed code, the duplicate prompt, the
 * required files, the daily allowance, and the Incoming / Unverified area.
 * The database is a set of mocks; the cookie jar is a real in-memory one.
 */
const m = vi.hoisted(() => ({
  jar: new Map<string, string>(),
  hits: new Map<string, number>(),
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT ${to}`);
  }),
  typeFind: vi.fn(),
  docFindFirst: vi.fn(),
  docFindMany: vi.fn(),
  docCreate: vi.fn(),
  docUpdateMany: vi.fn(),
  bookingUpdateMany: vi.fn(),
  reqCreate: vi.fn(),
  codes: new Map<string, Record<string, unknown>>(),
  sendMail: vi.fn(),
  queueMail: vi.fn(),
  announce: vi.fn(),
  readPrivate: vi.fn(),
}));

vi.mock('next/navigation', () => ({ redirect: m.redirect }));
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ 'x-forwarded-for': '203.0.113.5' }),
  cookies: async () => ({
    get: (name: string) => (m.jar.has(name) ? { value: m.jar.get(name) } : undefined),
    set: (name: string, value: string) => void m.jar.set(name, value),
  }),
}));
vi.mock('@/lib/rate-limit', async (original) => ({
  ...(await original<typeof import('@/lib/rate-limit')>()),
  throttle: async () => true,
  hit: async (key: string, limit: { max: number }) => {
    const count = (m.hits.get(key) ?? 0) + 1;
    m.hits.set(key, count);
    return count <= limit.max;
  },
}));
vi.mock('@/lib/db', () => {
  type Where = { id: string; attempts?: { lt: number }; expires_at?: { gt: Date } };
  const documents = {
    findFirst: m.docFindFirst,
    findMany: m.docFindMany,
    create: m.docCreate,
    update: vi.fn(),
    updateMany: m.docUpdateMany,
  };
  const db = {
    request_types: { findFirst: m.typeFind },
    documents,
    document_requirements: { create: m.reqCreate },
    bookings: { updateMany: m.bookingUpdateMany },
    email_verifications: {
      deleteMany: vi.fn(),
      create: async ({ data }: { data: Record<string, unknown> }) => {
        m.codes.set(data.id as string, { attempts: 0, consumed_at: null, ...data });
      },
      findUnique: async ({ where }: { where: Where }) => m.codes.get(where.id) ?? null,
      updateMany: async ({ where, data }: { where: Where; data: Record<string, unknown> }) => {
        const row = m.codes.get(where.id) as
          | { attempts: number; consumed_at: Date | null; expires_at: Date }
          | undefined;

        if (
          !row ||
          row.consumed_at !== null ||
          (where.expires_at && row.expires_at <= where.expires_at.gt) ||
          (where.attempts && row.attempts >= where.attempts.lt)
        ) {
          return { count: 0 };
        }

        if (data.attempts) row.attempts += 1;
        if (data.consumed_at) row.consumed_at = data.consumed_at as Date;
        return { count: 1 };
      },
    },
    $transaction: async (run: (tx: unknown) => unknown) => run(db),
  };

  return { db, id: (value: number | bigint) => BigInt(value), toId: Number };
});
vi.mock('@/lib/mail/send', async (original) => ({
  ...(await original<typeof import('@/lib/mail/send')>()),
  sendMail: m.sendMail,
  queueMail: m.queueMail,
}));
vi.mock('@/lib/domain/new-request-notice', () => ({ announceNewRequest: m.announce }));
vi.mock('@/lib/activity', () => ({ logOnDocument: vi.fn(), logOnResource: vi.fn() }));
vi.mock('@/lib/storage', () => ({
  storePrivate: async (_file: File, directory: string) => `${directory}/stored.png`,
  readPrivate: m.readPrivate,
  deletePrivate: vi.fn(async () => {}),
}));
vi.mock('@/lib/domain/qr-service', () => ({
  generateTrackingNumber: async () => 'SPD-20261217-NEW234',
  generateAndStore: async () => ({ success: false }),
}));

const { submitRequest } = await import('@/app/actions/request');
const { confirmEmailCode, requestEmailCode } = await import('@/app/actions/verify-email');
const { hashCode, rememberVerified } = await import('@/lib/domain/email-verification');
const { mailboxKey, isEmail } = await import('@/lib/domain/email-address');
const { checkFileQuality } = await import('@/lib/domain/file-quality');
const { acceptIncoming, rejectIncoming } = await import('@/lib/domain/quarantine');
const { consumeDirectUpload, signUploadToken } = await import('@/lib/domain/upload-token');
const { citizenFacing } = await import('@/lib/domain/scope');
const { passesTurnstile } = await import('@/lib/turnstile');

const EMAIL = 'juan@gmail.com';

/** A picture with real content, large enough to read. */
const picture = (size = 600): Promise<Buffer> =>
  sharp({ create: { width: size, height: size, channels: 3, background: '#ffffff' } })
    .composite([{ input: Buffer.from(`<svg width="200" height="200"><rect width="200" height="200"/></svg>`) }])
    .png()
    .toBuffer();

function requestType(overrides: Record<string, unknown> = {}) {
  return {
    id: 1n,
    name: 'Lei Making',
    kind: 'document',
    is_active: true,
    department_id: 3n,
    resource_id: null,
    resource: null,
    details_label: null,
    request_type_requirements: [{ id: 7n, label: 'Letter of Request', is_mandatory: true }],
    ...overrides,
  };
}

async function filledForm(withLetter = true): Promise<FormData> {
  const form = new FormData();
  form.set('document_type', 'Lei Making');
  form.set('citizen_name', 'Juan Cruz');
  form.set('citizen_email', EMAIL);
  form.set('consent', '1');

  if (withLetter) {
    form.set('requirements[7]', new File([new Uint8Array(await picture())], 'letter.png', { type: 'image/png' }));
  }

  return form;
}

beforeEach(() => {
  vi.clearAllMocks();
  m.jar.clear();
  m.hits.clear();
  m.codes.clear();
  vi.stubEnv('MAIL_HOST', 'smtp.test');
  vi.stubEnv('REQUEST_EMAIL_OTP', '');
  vi.stubEnv('SESSION_SECRET', 'x'.repeat(40));
  vi.stubEnv('TURNSTILE_SITE_KEY', '');
  vi.stubEnv('TURNSTILE_SECRET_KEY', '');
  m.typeFind.mockResolvedValue(requestType());
  m.docFindFirst.mockResolvedValue(null);
  m.docCreate.mockResolvedValue({ id: 50n });
  m.docUpdateMany.mockResolvedValue({ count: 1 });
});

describe('submitRequest screening', () => {
  it('refuses an email address that was not verified, before reading the catalog', async () => {
    const result = await submitRequest(await filledForm());

    expect(result.errors.citizen_email).toContain('verify');
    expect(m.typeFind).not.toHaveBeenCalled();
  });

  it('refuses a verification that belongs to another address', async () => {
    await rememberVerified('someone@else.ph');

    expect((await submitRequest(await filledForm())).errors.citizen_email).toContain('verify');
  });

  it('files a verified request straight into the pool, not held', async () => {
    await rememberVerified(EMAIL);

    await expect(submitRequest(await filledForm())).rejects.toThrow('REDIRECT /request/submitted');
    expect(m.docCreate.mock.calls[0][0].data).toMatchObject({ quarantined_at: null, quarantine_reason: null });
    expect(m.announce).toHaveBeenCalledWith(expect.objectContaining({ held: false, departmentId: 3 }));
  });

  it.each([
    ['unknown', null],
    ['switched off', requestType({ is_active: false })],
  ])('refuses a request type that is %s', async (_label, type) => {
    await rememberVerified(EMAIL);
    m.typeFind.mockResolvedValue(type);

    expect((await submitRequest(await filledForm())).errors.document_type).toContain('not available');
    expect(m.docCreate).not.toHaveBeenCalled();
  });

  it('refuses a missing required file and text too long for its column', async () => {
    await rememberVerified(EMAIL);

    expect((await submitRequest(await filledForm(false))).errors['requirements.7']).toContain('Letter of Request');

    const long = await filledForm();
    long.set('purpose', 'x'.repeat(256));
    expect((await submitRequest(long)).errors.purpose).toContain('255');
    expect(m.docCreate).not.toHaveBeenCalled();
  });

  it('shows the existing tracking number for a duplicate, then holds it if filed anyway', async () => {
    await rememberVerified(EMAIL);
    m.docFindFirst.mockResolvedValue({ tracking_number: 'SPD-20261217-OLD234' });

    const prompt = await submitRequest(await filledForm());
    expect(prompt.duplicate).toEqual({ trackingNumber: 'SPD-20261217-OLD234' });
    expect(m.docCreate).not.toHaveBeenCalled();

    const again = await filledForm();
    again.set('confirm_duplicate', '1');
    await expect(submitRequest(again)).rejects.toThrow('REDIRECT');

    const { data } = m.docCreate.mock.calls[0][0];
    expect(data.quarantined_at).toBeInstanceOf(Date);
    expect(data.quarantine_reason).toBe('Possible duplicate of SPD-20261217-OLD234');
    expect(m.announce).toHaveBeenCalledWith(expect.objectContaining({ held: true }));
  });

  it('never reveals the tracking number when the address is unproven', async () => {
    vi.stubEnv('REQUEST_EMAIL_OTP', 'false');
    m.docFindFirst.mockResolvedValue({ tracking_number: 'SPD-20261217-OLD234' });

    const prompt = await submitRequest(await filledForm());

    expect(prompt.duplicate).toEqual({ trackingNumber: null });
    expect(JSON.stringify(prompt)).not.toContain('OLD234');
  });

  it('saves the name in title case', async () => {
    await rememberVerified(EMAIL);
    const form = await filledForm();
    form.set('citizen_name', ' leigh  andrew tubo ');

    await expect(submitRequest(form)).rejects.toThrow('REDIRECT');
    expect(m.docCreate.mock.calls[0][0].data.citizen_name).toBe('Leigh Andrew Tubo');
  });

  it('stops the sixth request of the day from one mailbox', async () => {
    await rememberVerified(EMAIL);

    for (let i = 0; i < 5; i += 1) {
      await expect(submitRequest(await filledForm())).rejects.toThrow('REDIRECT');
    }

    expect((await submitRequest(await filledForm())).errors.form).toContain('up to 5');
    expect(m.docCreate).toHaveBeenCalledTimes(5);
  });
});

describe('emailed code', () => {
  const sentCode = (): string => /^\d{6}/.exec(m.sendMail.mock.calls.at(-1)![0].subject)![0];

  async function ask(): Promise<string> {
    const result = await requestEmailCode(EMAIL, '');

    if (!result.ok || result.verified) {
      throw new Error('expected a code to be sent');
    }

    return result.challengeId;
  }

  it('unlocks the address with the right code, once', async () => {
    const challenge = await ask();
    const code = sentCode();

    expect(JSON.stringify([...m.codes.values()])).not.toContain(`"${code}"`);
    expect(await confirmEmailCode(challenge, code)).toEqual({ ok: true });
    expect(await requestEmailCode(EMAIL, '')).toEqual({ ok: true, verified: true });
    expect((await confirmEmailCode(challenge, code)).ok).toBe(false);
  });

  it('stops after five wrong tries, even if the sixth is right', async () => {
    const challenge = await ask();
    const code = sentCode();
    const wrong = code === '000000' ? '000001' : '000000';

    for (let i = 0; i < 5; i += 1) {
      expect((await confirmEmailCode(challenge, wrong)).ok).toBe(false);
    }

    expect(await confirmEmailCode(challenge, code)).toMatchObject({ ok: false, message: expect.stringContaining('expired') });
  });

  it('refuses an expired code', async () => {
    const challenge = await ask();
    m.codes.get(challenge)!.expires_at = new Date(Date.now() - 1);

    expect((await confirmEmailCode(challenge, sentCode())).ok).toBe(false);
  });

  it('makes the same mailbox wait a minute, however the address is spelled', async () => {
    await ask();

    expect(await requestEmailCode('J.uan+2@gmail.com', '')).toMatchObject({ ok: false });
    expect(m.sendMail).toHaveBeenCalledTimes(1);
  });

  it('says so when the mail server refuses', async () => {
    m.sendMail.mockRejectedValueOnce(new Error('smtp down'));

    expect(await requestEmailCode(EMAIL, '')).toMatchObject({ ok: false, message: expect.stringContaining('could not be sent') });
  });

  it('sends nothing when Turnstile does not pass', async () => {
    vi.stubEnv('TURNSTILE_SITE_KEY', 'site');
    vi.stubEnv('TURNSTILE_SECRET_KEY', 'secret');
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ success: false }));

    expect((await requestEmailCode(EMAIL, 'bad')).ok).toBe(false);
    expect(m.sendMail).not.toHaveBeenCalled();

    fetchMock.mockRejectedValue(new Error('offline'));
    expect(await passesTurnstile('token')).toBe(false);

    fetchMock.mockResolvedValue(Response.json({ success: true }));
    expect(await passesTurnstile('token')).toBe(true);
    fetchMock.mockRestore();
  });

  it('ties a hash to its challenge, and counts aliases as one mailbox', () => {
    expect(hashCode('a', '123456')).not.toBe(hashCode('b', '123456'));
    expect(mailboxKey('J.Uan+x@Googlemail.com')).toBe('juan@gmail.com');
    expect(mailboxKey('j.uan+x@city.gov.ph')).toBe('j.uan@city.gov.ph');
    expect(isEmail('a@b.ph,c@d.ph')).toBe(false);
    expect(isEmail('juan@b.ph')).toBe(true);
  });
});

describe('file quality', () => {
  it('refuses tiny, blank and unreadable files and accepts real ones', async () => {
    const blank = await sharp({ create: { width: 600, height: 600, channels: 3, background: '#fff' } }).png().toBuffer();
    const pdf = await PDFDocument.create();
    pdf.addPage();

    expect(await checkFileQuality(await picture(), 'a.png')).toBeNull();
    expect(await checkFileQuality(await picture(220), 'a.png')).toContain('too small');
    expect(await checkFileQuality(blank, 'a.png')).toContain('blank');
    expect(await checkFileQuality(new Uint8Array(50), 'a.jpg')).toContain('could not be opened');
    expect(await checkFileQuality(await pdf.save(), 'a.pdf')).toBeNull();
    expect(await checkFileQuality(new TextEncoder().encode('%PDF-1.4 junk'), 'a.pdf')).toContain('could not be opened');
    expect(await checkFileQuality(new TextEncoder().encode('  \n'), 'a.txt')).toContain('empty');
  });

  it('accepts an upload receipt only once', async () => {
    m.readPrivate.mockResolvedValue(await picture());
    const receipt = signUploadToken({
      path: 'document-requirements/x.png',
      scope: 'citizen-requirement',
      filename: 'x.png',
    });

    expect((await consumeDirectUpload(receipt, 'citizen-requirement')).ok).toBe(true);
    expect(await consumeDirectUpload(receipt, 'citizen-requirement')).toMatchObject({
      ok: false,
      error: expect.stringContaining('already used'),
    });
  });
});

describe('Incoming / Unverified', () => {
  const actor = (permissions: string[]): Actor =>
    ({
      id: 9,
      departmentId: 3,
      can: (permission: string) => permissions.includes(permission),
      hasRole: () => false,
    }) as unknown as Actor;

  const held = {
    id: 50n,
    tracking_number: 'SPD-20261217-NEW234',
    document_type: 'Lei Making',
    citizen_name: 'Juan',
    citizen_email: EMAIL,
    department_id: 3n,
  };

  it('keeps held requests out of every citizen queue and count', () => {
    expect(citizenFacing).toMatchObject({ quarantined_at: null });
  });

  it('is closed to people who cannot take requests, and limited to their own office', async () => {
    await expect(rejectIncoming(actor([]), [50])).rejects.toThrow('unauthorized');

    m.docFindMany.mockResolvedValue([held]);
    await acceptIncoming(actor(['accept documents']), [50]);
    expect(m.docFindMany.mock.calls[0][0].where).toMatchObject({
      quarantined_at: { not: null },
      OR: [{ department_id: 3n }, { department_id: null }],
    });
  });

  it('accepting clears the hold and bells the office', async () => {
    m.docFindMany.mockResolvedValue([held]);

    expect((await acceptIncoming(actor(['accept documents']), [50])).message).toBe('1 request moved to the pool.');
    expect(m.docUpdateMany.mock.calls[0][0].data).toMatchObject({ quarantined_at: null });
    expect(m.announce).toHaveBeenCalledWith(expect.objectContaining({ held: false }));
  });

  it('rejecting removes it, frees its booking and tells the citizen, but never twice', async () => {
    m.docFindMany.mockResolvedValue([held]);

    await rejectIncoming(actor(['accept documents']), [50]);
    expect(m.docUpdateMany.mock.calls[0][0].data.deleted_at).toBeInstanceOf(Date);
    expect(m.bookingUpdateMany.mock.calls[0][0].data.status).toBe('cancelled');
    expect(m.queueMail).toHaveBeenCalledTimes(1);

    m.docUpdateMany.mockResolvedValue({ count: 0 });
    expect((await rejectIncoming(actor(['accept documents']), [50])).message).toBe('0 requests rejected.');
    expect(m.queueMail).toHaveBeenCalledTimes(1);
  });
});
