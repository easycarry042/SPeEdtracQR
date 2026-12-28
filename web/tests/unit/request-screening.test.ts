import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Actor } from '@/lib/auth/actor';

/**
 * Screening on the public form: reCAPTCHA, the duplicate prompt, the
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
  verify: vi.fn(),
  queueMail: vi.fn(),
  announce: vi.fn(),
  assignOnArrival: vi.fn(),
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
    $transaction: async (run: (tx: unknown) => unknown) => run(db),
  };

  return { db, id: (value: number | bigint) => BigInt(value), toId: Number };
});
vi.mock('@/lib/mail/send', async (original) => ({
  ...(await original<typeof import('@/lib/mail/send')>()),
  queueMail: m.queueMail,
}));
vi.mock('@/lib/domain/assign-on-arrival', () => ({ assignOnArrival: m.assignOnArrival }));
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
const { mailboxKey, isEmail } = await import('@/lib/domain/email-address');
const { checkFileQuality } = await import('@/lib/domain/file-quality');
const { acceptIncoming, rejectIncoming } = await import('@/lib/domain/quarantine');
const { consumeDirectUpload, signUploadToken } = await import('@/lib/domain/upload-token');
const { citizenFacing } = await import('@/lib/domain/scope');
const { passesRecaptcha, recaptchaSiteKey } = await import('@/lib/recaptcha');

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
  form.set('g-recaptcha-response', 'token');
  form.set('purpose', 'Barangay Activity');

  if (withLetter) {
    form.set('requirements[7]', new File([new Uint8Array(await picture())], 'letter.png', { type: 'image/png' }));
  }

  return form;
}

beforeEach(() => {
  vi.clearAllMocks();
  m.jar.clear();
  m.hits.clear();
  vi.stubEnv('SESSION_SECRET', 'x'.repeat(40));
  vi.stubEnv('RECAPTCHA_SITE_KEY', 'site');
  vi.stubEnv('RECAPTCHA_SECRET_KEY', 'secret');
  m.verify.mockImplementation(async () => Response.json({ success: true }));
  vi.stubGlobal('fetch', m.verify);
  m.typeFind.mockResolvedValue(requestType());
  m.docFindFirst.mockResolvedValue(null);
  m.docCreate.mockResolvedValue({ id: 50n });
  m.docUpdateMany.mockResolvedValue({ count: 1 });
});

describe('submitRequest screening', () => {
  it('refuses a request without a passing reCAPTCHA, before touching the database', async () => {
    const unticked = await filledForm();
    unticked.delete('g-recaptcha-response');
    expect((await submitRequest(unticked)).errors.recaptcha).toContain('robot');
    expect(m.verify).not.toHaveBeenCalled();

    m.verify.mockResolvedValue(Response.json({ success: false, 'error-codes': ['timeout-or-duplicate'] }));
    expect((await submitRequest(await filledForm())).errors.recaptcha).toContain('robot');

    expect(m.typeFind).not.toHaveBeenCalled();
    expect(m.docCreate).not.toHaveBeenCalled();
  });

  it('saves a listed purpose, refuses any other, and ignores the removed fields', async () => {
    const odd = await filledForm();
    odd.set('purpose', 'Something else');
    expect((await submitRequest(odd)).errors.purpose).toContain('from the list');
    odd.set('purpose', '');
    expect((await submitRequest(odd)).errors.purpose).toContain('from the list');

    const form = await filledForm();
    form.set('purpose', 'Barangay Activity');
    form.set('description', 'old field');
    form.set('requester_office', 'old field');
    await expect(submitRequest(form)).rejects.toThrow('REDIRECT');

    const { data } = m.docCreate.mock.calls[0][0];
    expect(data.purpose).toBe('Barangay Activity');
    expect(data).not.toHaveProperty('description');
    expect(data).not.toHaveProperty('requester_office');
  });

  it('files a request straight into Pending, with its usual handler', async () => {
    await expect(submitRequest(await filledForm())).rejects.toThrow('REDIRECT /request/submitted');
    expect(m.docCreate.mock.calls[0][0].data).toMatchObject({ quarantined_at: null, quarantine_reason: null });
    expect(m.assignOnArrival).toHaveBeenCalledTimes(1);
    expect(m.announce).toHaveBeenCalledWith(expect.objectContaining({ held: false, departmentId: 3 }));
  });

  it.each([
    ['unknown', null],
    ['switched off', requestType({ is_active: false })],
  ])('refuses a request type that is %s', async (_label, type) => {
    m.typeFind.mockResolvedValue(type);

    expect((await submitRequest(await filledForm())).errors.document_type).toContain('not available');
    expect(m.docCreate).not.toHaveBeenCalled();
  });

  it('refuses a missing required file', async () => {
    expect((await submitRequest(await filledForm(false))).errors['requirements.7']).toContain('Letter of Request');
    expect(m.docCreate).not.toHaveBeenCalled();
  });

  it('asks about a duplicate without giving its number, then holds it if filed anyway', async () => {
    m.docFindFirst.mockResolvedValue({ tracking_number: 'SPD-20261217-OLD234' });

    const prompt = await submitRequest(await filledForm());
    expect(prompt.duplicate).toBe(true);
    expect(JSON.stringify(prompt)).not.toContain('OLD234');
    expect(m.docCreate).not.toHaveBeenCalled();

    const again = await filledForm();
    again.set('confirm_duplicate', '1');
    await expect(submitRequest(again)).rejects.toThrow('REDIRECT');

    const { data } = m.docCreate.mock.calls[0][0];
    expect(data.quarantined_at).toBeInstanceOf(Date);
    expect(data.quarantine_reason).toBe('Possible duplicate of SPD-20261217-OLD234');
    expect(m.assignOnArrival).not.toHaveBeenCalled();
    expect(m.announce).toHaveBeenCalledWith(expect.objectContaining({ held: true }));
  });

  it('checks and saves the fields of a service request, and drops a count it does not ask for', async () => {
    m.typeFind.mockResolvedValue(
      requestType({ name: 'Events Set-up', kind: 'service', details_label: 'Venue of the event', request_type_requirements: [] }),
    );
    const form = await filledForm(false);
    form.set('document_type', 'Events Set-up');
    form.set('details', 'City Plaza');
    form.set('needed_by', '2999-01-01');
    form.set('quantity', '5');
    form.set('extra_start', '13:30');
    form.set('extra_event', 'Fiesta');

    const refused = await submitRequest(form);
    expect(refused.errors.extra_needs).toContain('set up');
    expect(refused.values.extra_event).toBe('Fiesta');

    form.set('extra_needs', 'Stage');
    await expect(submitRequest(form)).rejects.toThrow('REDIRECT');
    expect(m.docCreate.mock.calls[0][0].data).toMatchObject({
      quantity: null,
      details: 'City Plaza\nStart time: 1:30 PM\nName of the event: Fiesta\nWhat needs to be set up: Stage',
    });
  });

  it('saves the name in title case', async () => {
    const form = await filledForm();
    form.set('citizen_name', ' leigh  andrew tubo ');

    await expect(submitRequest(form)).rejects.toThrow('REDIRECT');
    expect(m.docCreate.mock.calls[0][0].data.citizen_name).toBe('Leigh Andrew Tubo');
  });

  it('stops the sixth request of the day from one mailbox', async () => {
    for (let i = 0; i < 5; i += 1) {
      await expect(submitRequest(await filledForm())).rejects.toThrow('REDIRECT');
    }

    expect((await submitRequest(await filledForm())).errors.form).toContain('up to 5');
    expect(m.docCreate).toHaveBeenCalledTimes(5);
  });
});

describe('reCAPTCHA', () => {
  it('sends Google the secret and the token, never the visitor address', async () => {
    expect(await passesRecaptcha('token')).toBe(true);

    const [url, init] = m.verify.mock.calls[0];
    expect(url).toBe('https://www.google.com/recaptcha/api/siteverify');
    expect(String(init.body)).toBe('secret=secret&response=token');
  });

  it('refuses when Google cannot be reached', async () => {
    m.verify.mockRejectedValue(new Error('offline'));

    expect(await passesRecaptcha('token')).toBe(false);
  });

  it('without keys, uses the test pair in development but refuses everything in production', async () => {
    vi.stubEnv('RECAPTCHA_SECRET_KEY', '');
    expect(recaptchaSiteKey()).toMatch(/^6LeIx/);

    vi.stubEnv('NODE_ENV', 'production');
    expect(recaptchaSiteKey()).toBeNull();
    expect(await passesRecaptcha('token')).toBe(false);
    expect(m.verify).not.toHaveBeenCalled();
  });
});

describe('email addresses', () => {
  it('counts aliases as one mailbox', () => {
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

    expect((await acceptIncoming(actor(['accept documents']), [50])).message).toBe('1 request moved to Pending.');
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
