'use server';

import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { db, id, toId } from '@/lib/db';
import { throttle } from '@/lib/rate-limit';
import { DocumentStatus } from '@/lib/domain/document-status';
import { ORIGIN_EXTERNAL } from '@/lib/domain/scope';
import { formatPersonName } from '@/lib/domain/person-name';
import * as contactNumber from '@/lib/domain/contact-number';
import { checkFileQuality } from '@/lib/domain/file-quality';
import { checkFileSignature } from '@/lib/domain/file-signatures';
import { recentDuplicate, spendDailyAllowance } from '@/lib/domain/filing-limits';
import { assignOnArrival } from '@/lib/domain/assign-on-arrival';
import { announceNewRequest } from '@/lib/domain/new-request-notice';
import * as uploadRules from '@/lib/domain/upload-rules';
import { consumeDirectUpload } from '@/lib/domain/upload-token';
import * as qr from '@/lib/domain/qr-service';
import * as receipt from '@/lib/domain/citizen-receipt';
import * as lending from '@/lib/domain/lending';
import { EXTRA_KEYS, answerErrors, composeDetails, servicePlan } from '@/lib/domain/service-details';
import { purposeProblem } from '@/lib/domain/request-purposes';
import * as submission from '@/lib/domain/request-submission';
import { logOnDocument } from '@/lib/activity';
import { passesRecaptcha } from '@/lib/recaptcha';
import { queueMail } from '@/lib/mail/send';
import { ticketSubmittedMail } from '@/lib/mail/ticket-submitted';
import { now, parseNaive, toDateString } from '@/lib/time';

/**
 * Citizen self-service ticket creation (no account).
 *
 * Port of `PublicTicketController@store`. All input is treated as untrusted:
 * honeypot, validated and size/type-restricted uploads stored on the PRIVATE
 * disk, RA 10173 consent.
 *
 * Screening, in order: Google reCAPTCHA (`lib/recaptcha.ts`), the 24-hour
 * duplicate prompt, the required files, then the daily allowance
 * (`filing-limits.ts`). A duplicate the citizen files anyway is saved but held
 * in "Incoming / Unverified" (`quarantine.ts`).
 */
export type SubmitResult = {
  ok: false;
  /** Field name → message, mirroring Laravel's `withErrors` bag. */
  errors: Record<string, string>;
  /** Echoed back so the form can repopulate, as `withInput` did. */
  values: Record<string, string>;
  /** They filed this type in the last 24 hours. Never with its number: the address typed could be anyone's. */
  duplicate?: true;
};

const text = (form: FormData, key: string): string => String(form.get(key) ?? '').trim();

const alreadyBooked = (place: string): string =>
  `${place} is already booked during that time. Please choose another slot.`;

function fail(errors: Record<string, string>, form: FormData): SubmitResult {
  const values: Record<string, string> = {};

  for (const key of [
    'document_type', 'purpose', 'citizen_name', 'citizen_email',
    'citizen_contact', 'details', 'booking_date', 'start_time',
    'end_time', 'quantity', 'needed_date', 'return_date', 'needed_by',
    ...EXTRA_KEYS,
  ]) {
    const value = text(form, key);
    if (value !== '') {
      values[key] = value;
    }
  }

  return { ok: false, errors, values };
}

export async function submitRequest(form: FormData): Promise<SubmitResult> {
  // Honeypot: bots fill hidden fields. Silently bounce without creating.
  if (text(form, 'website') !== '') {
    redirect('/request?status=received');
  }

  const hdrs = await headers().catch(() => new Headers());
  if (!(await throttle('citizenSubmit', hdrs))) {
    return fail(
      { form: 'Too many requests submitted recently. Please wait a minute and try again.' },
      form,
    );
  }

  const documentType = text(form, 'document_type');
  const citizenName = formatPersonName(text(form, 'citizen_name'));
  const citizenEmail = text(form, 'citizen_email');
  // Store the contact number in one canonical shape (09XXXXXXXXX) whatever
  // separators or +63 prefix were typed, so follow-up calls and the contact
  // check on the citizen thread always compare like with like.
  const citizenContact = contactNumber.normalise(text(form, 'citizen_contact'));
  const purpose = text(form, 'purpose');
  // The answer to the request type's one extra question (Venue, Size…).
  const details = text(form, 'details');

  const badPurpose = purposeProblem(purpose);

  if (badPurpose) {
    return fail({ purpose: badPurpose }, form);
  }

  if (details.length > 1000) {
    return fail({ details: 'Keep this answer to 1,000 characters.' }, form);
  }

  const input: submission.SubmissionInput = {
    document_type: documentType,
    citizen_name: citizenName,
    citizen_email: citizenEmail,
    citizen_contact: citizenContact,
    consent: form.get('consent') !== null,
    booking_date: text(form, 'booking_date'),
    start_time: text(form, 'start_time'),
    end_time: text(form, 'end_time'),
    quantity: text(form, 'quantity'),
    needed_date: text(form, 'needed_date'),
    return_date: text(form, 'return_date'),
    needed_by: text(form, 'needed_by'),
  };

  const identityErrors = submission.validateIdentity(input);

  if (Object.keys(identityErrors).length > 0) {
    return fail(identityErrors, form);
  }

  // Before the database is touched. A token works once, so the form asks for a
  // fresh tick after any refusal.
  if (!(await passesRecaptcha(text(form, 'g-recaptcha-response')))) {
    return fail({ recaptcha: 'Please tick “I’m not a robot” and submit again.' }, form);
  }

  // Resolve the selected type up front so reservation requests can be
  // schedule-validated (and facilities conflict-checked) BEFORE anything is
  // created.
  const type = await db.request_types.findFirst({
    where: { name: documentType },
    include: { request_type_requirements: { orderBy: { sort_order: 'asc' } }, resource: true },
  });

  // The page offers only active types; a posted name must be one of them.
  if (!type || !type.is_active) {
    return fail({ document_type: 'That request type is not available. Please choose one from the list.' }, form);
  }

  const duplicateOf = await recentDuplicate(citizenEmail, documentType);

  if (duplicateOf !== null && text(form, 'confirm_duplicate') !== '1') {
    return {
      ...fail({ duplicate: 'You already filed this type of request in the last 24 hours.' }, form),
      duplicate: true,
    };
  }

  if (type.details_label && details === '') {
    return fail({ details: `Please answer: ${type.details_label.replace(/[?.:]+$/, '')}.` }, form);
  }

  const plan = servicePlan(type.kind, type.name);

  if (plan) {
    const at = now();
    const problems = answerErrors(plan, (key) => text(form, key), {
      date: toDateString(at),
      // Stored times are Manila wall-clock written as UTC, so this reads 24-hour Manila time.
      time: at.toISOString().slice(11, 16),
    });

    if (Object.keys(problems).length > 0) {
      return fail(problems, form);
    }

    if (plan.quantity === null) {
      input.quantity = ''; // not asked for this type
    }
  }

  if (type.resource && !type.resource.is_active) {
    return fail({ document_type: `${type.resource.name} is not available to request right now.` }, form);
  }

  const resolved = submission.resolveSchedule(type.kind, input, type.resource, now());

  if ('errors' in resolved) {
    return fail(resolved.errors, form);
  }

  const { quantity, neededBy, reservation } = resolved.schedule;

  // A facility cannot be double-booked, and only the database knows what else
  // is on it — so this check lives here rather than in the pure resolver. It
  // answers early; the binding check runs again under a lock as the request
  // and its booking are saved (below).
  const bookable = reservation && type.kind === submission.KIND_BOOKING && type.resource ? type.resource : null;

  if (reservation && bookable) {
    const clashes = await lending.conflicts(toId(bookable.id), reservation.starts_at, reservation.ends_at);

    if (clashes.length > 0) {
      return fail({ booking_date: alreadyBooked(bookable.name) }, form);
    }
  }

  // Validate every upload before creating anything, so a rejected file never
  // leaves a half-filed request behind.
  const uploads = new Map<number, File>();
  const preuploadedPaths = new Map<number, string>();

  for (const requirement of type.request_type_requirements) {
    const reqId = toId(requirement.id);
    const receipt = text(form, `requirements_uploaded[${reqId}]`);

    if (receipt !== '') {
      const consumed = await consumeDirectUpload(receipt, 'citizen-requirement');
      if (!consumed.ok) {
        return fail({ [`requirements.${reqId}`]: consumed.error }, form);
      }
      preuploadedPaths.set(reqId, consumed.path);
      continue;
    }

    const entry = form.get(`requirements[${reqId}]`);

    if (entry instanceof File && entry.size > 0) {
      const problem =
        uploadRules.check(entry) ??
        (await checkFileSignature(entry)) ??
        (await checkFileQuality(new Uint8Array(await entry.arrayBuffer()), entry.name));

      if (problem) {
        return fail({ [`requirements.${reqId}`]: problem }, form);
      }

      uploads.set(reqId, entry);
    } else if (requirement.is_mandatory) {
      return fail({ [`requirements.${reqId}`]: `Please attach: ${requirement.label}.` }, form);
    }
  }

  const overLimit = await spendDailyAllowance(citizenEmail, hdrs);

  if (overLimit) {
    return fail({ form: overLimit }, form);
  }

  const trackingNumber = await qr.generateTrackingNumber();
  const timestamp = now();

  // Saved unassigned; once it is complete, `assignOnArrival` below gives it to
  // the type's usual handler. A held duplicate waits for staff to accept it.

  // The request and its reservation are saved together. For a facility the
  // resource's bookings are locked first and the clash check runs again, so
  // two submissions a moment apart (a double click, two people on the same
  // slot) cannot both get it: the second waits, then sees the first.
  const saved = await db.$transaction(async (tx) => {
    if (reservation && bookable) {
      await lending.lockResourceBookings(tx, toId(bookable.id));

      const clashes = await lending.conflicts(
        toId(bookable.id),
        reservation.starts_at,
        reservation.ends_at,
        null,
        tx,
      );

      if (clashes.length > 0) {
        return null;
      }
    }

    const created = await tx.documents.create({
      data: {
        tracking_number: trackingNumber,
        document_type: documentType,
        // Auto-route to the request type's handling department. Null if the type has no dept.
        department_id: type.department_id,
        citizen_name: citizenName,
        citizen_email: citizenEmail,
        citizen_contact: citizenContact,
        purpose: purpose === '' ? null : purpose,
        details: composeDetails(plan, type.details_label ? details : '', (key) => text(form, key)),
        quantity,
        needed_by: neededBy === null ? null : parseNaive(neededBy),
        status: DocumentStatus.Pending,
        status_changed_at: timestamp,
        source: 'online',
        // Routing is automatic, never a choice on the form: anything filed through
        // the public form is an EXTERNAL (citizen) request and enters the citizen
        // flow; dept-to-dept requests are created only through the internal
        // wizard. Set explicitly rather than relying on the column default so the
        // flow is visible here.
        origin: ORIGIN_EXTERNAL,
        created_by: null, // submitted by a citizen, not a staff user
        assigned_to: null,
        assigned_by: null,
        assigned_at: null,
        accepted_at: null,
        quarantined_at: duplicateOf === null ? null : timestamp,
        quarantine_reason: duplicateOf === null ? null : `Possible duplicate of ${duplicateOf}`,
        created_at: timestamp,
        updated_at: timestamp,
      },
    });

    if (reservation && type.resource_id) {
      // Facility/equipment request: the pending reservation (staff
      // approve/reschedule on the calendar; approval re-checks conflicts).
      await tx.bookings.create({
        data: {
          document_id: created.id,
          resource_id: type.resource_id,
          starts_at: reservation.starts_at,
          ends_at: reservation.ends_at,
          status: 'pending',
          created_at: timestamp,
          updated_at: timestamp,
        },
      });
    }

    return created;
  });

  if (!saved) {
    return fail({ booking_date: alreadyBooked(bookable?.name ?? 'That facility') }, form);
  }

  const document = saved;
  const documentId = toId(document.id);

  const qrResult = await qr.generateAndStore(trackingNumber);
  if (qrResult.success && qrResult.relativePath) {
    await db.documents.update({
      where: { id: document.id },
      data: { qr_code_path: qrResult.relativePath },
    });
  }

  if (type) {
    // Snapshot the requirement checklist for EVERY kind — a facility or
    // equipment request can require a Letter of Request just like a document
    // request lists its supporting papers. Stores any optional citizen upload
    // per requirement (private disk).
    const { storePrivate } = await import('@/lib/storage');

    for (const requirement of type.request_type_requirements) {
      const reqId = toId(requirement.id);
      const file = uploads.get(reqId);
      const path =
        preuploadedPaths.get(reqId) ??
        (file ? await storePrivate(file, 'document-requirements') : null);

      await db.document_requirements.create({
        data: {
          document_id: document.id,
          request_type_requirement_id: requirement.id,
          label: requirement.label,
          is_mandatory: requirement.is_mandatory,
          uploaded_file_path: path,
          created_at: timestamp,
          updated_at: timestamp,
        },
      });
    }
  }

  await logOnDocument(documentId, 'Citizen submitted online request');

  const assignee = duplicateOf === null ? await assignOnArrival(documentId, documentType) : null;

  await announceNewRequest({
    trackingNumber,
    documentType,
    citizenName,
    departmentId: type.department_id === null ? null : toId(type.department_id),
    held: duplicateOf !== null,
    assignee,
  });

  queueMail(
    ticketSubmittedMail({
      to: citizenEmail,
      trackingNumber,
      citizenName,
      documentType,
      qrPng: qrResult.png,
    }),
  );

  // Post/Redirect/Get. Rendering the receipt straight from this POST left the
  // browser on a submitted form, so a refresh — or Back then Forward — re-posted
  // it and filed a second identical request. Redirecting means a refresh just
  // re-reads the receipt.
  //
  // The tracking number goes through a signed cookie rather than the URL: a
  // guessable /request/submitted/{tracking} would let anyone open someone else's
  // receipt, QR and all.
  await receipt.remember(trackingNumber);

  redirect('/request/submitted');
}
