'use client';

import { formatPersonName } from '@/lib/domain/person-name';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useFormStatus } from 'react-dom';
import Link from 'next/link';
import { submitRequest, type SubmitResult } from '@/app/actions/request';
import * as uploadRules from '@/lib/domain/upload-rules';
import { CalendarPickerField } from '@/components/calendar-picker-field';
import { ClockTimePickerField } from '@/components/clock-time-picker-field';
import { addMinutesClamped, timeToMinutes } from '@/lib/client/clock-time';
import { validateCitizenRequestClient } from '@/lib/client/citizen-request-validation';
import { uploadFileDirect } from '@/lib/client/direct-upload';
import { EmailCheck } from '@/components/citizen/email-check';
import { routes } from '@/lib/routes';

/**
 * The public request form.
 *
 * One form for four kinds of request. Which panel shows — requirements,
 * reservation window, borrowing quantity, service due date — follows the chosen
 * request type, exactly as the Blade version's JS cascade did. The type catalog
 * is passed in from the server so the branch needs no round trip.
 *
 * The Blade form degraded without JavaScript (a grouped <select> carried it).
 * React cannot, so the fallback is gone; the panels are driven by state instead
 * of `hidden` toggling.
 */
/**
 * The form's Submit. It reads the pending state from the form itself
 * (`useFormStatus`): state set inside a form action is held back until the
 * action ends, so a flag set there would never show while the request is on
 * its way. A spinner and a note show for the whole send, and the button stays
 * disabled through the move to the receipt page and a short pause after a
 * refusal.
 */
function SubmitButton({ coolingDown, locked }: { coolingDown: boolean; locked: boolean }) {
  const { pending } = useFormStatus();

  return (
    <>
      <button
        type="submit"
        disabled={pending || coolingDown || locked}
        aria-busy={pending}
        aria-describedby={locked ? 'submit_locked' : undefined}
        className="cz-btn cz-btn-primary w-full"
      >
        {pending ? (
          <>
            <svg className="animate-spin" fill="none" viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity=".3" strokeWidth="3" />
              <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
            </svg>
            Submitting your request…
          </>
        ) : coolingDown ? (
          'One moment…'
        ) : (
          'Submit request'
        )}
      </button>
      {pending ? (
        <p className="mt-2 text-center text-[14px] text-[#4b5a50]" role="status">
          This can take a few seconds. Please don’t close or refresh the page.
        </p>
      ) : null}
      {locked ? (
        <p id="submit_locked" className="mt-2 text-center text-[14px] text-[#4b5a50]">
          Verify your email address above to unlock this button.
        </p>
      ) : null}
    </>
  );
}

/** How long Submit stays disabled after a refusal. */
const RESUBMIT_PAUSE_MS = 3000;

/** Next.js signals a server-action redirect by throwing; that is success here. */
function isRedirect(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'digest' in error &&
    String((error as { digest: unknown }).digest).startsWith('NEXT_REDIRECT')
  );
}

const MAX_MB = Math.floor(uploadRules.MAX_KILOBYTES / 1024);

const FORM_VALUE_KEYS = [
  'document_type',
  'purpose',
  'description',
  'citizen_name',
  'citizen_email',
  'citizen_contact',
  'requester_office',
  'details',
  'booking_date',
  'start_time',
  'end_time',
  'quantity',
  'needed_date',
  'return_date',
  'needed_by',
] as const;

export function collectFormValues(form: FormData): Record<string, string> {
  const values: Record<string, string> = {};

  for (const key of FORM_VALUE_KEYS) {
    const raw = form.get(key);
    const value = typeof raw === 'string' ? raw.trim() : '';
    if (value !== '') {
      values[key] = value;
    }
  }

  return values;
}

export function formatFileSizeError(file: { name: string; size: number }): string {
  return `"${file.name}" exceeds the ${MAX_MB} MB limit. Please choose a smaller file.`;
}

export function validateRequirementUploads(
  form: FormData,
  requirements: readonly RequirementOption[],
): Record<string, string> {
  const errors: Record<string, string> = {};
  let totalBytes = 0;

  for (const requirement of requirements) {
    const entry = form.get(`requirements[${requirement.id}]`);
    if (entry instanceof File && entry.size > 0) {
      totalBytes += entry.size;

      if (entry.size > uploadRules.MAX_BYTES) {
        errors[`requirements.${requirement.id}`] = formatFileSizeError(entry);
        continue;
      }

      const problem = uploadRules.check(entry);
      if (problem) {
        errors[`requirements.${requirement.id}`] = problem;
      }
    } else if (requirement.mandatory) {
      errors[`requirements.${requirement.id}`] = `Please attach: ${requirement.label}.`;
    }
  }

  if (Object.keys(errors).length === 0 && totalBytes > uploadRules.MAX_BYTES) {
    errors.uploads = `The selected files exceed the ${MAX_MB} MB total upload limit. Please choose smaller files.`;
  }

  return errors;
}

export type RequirementOption = { id: number; label: string; mandatory: boolean };

export type TypeOption = {
  name: string;
  kind: string;
  resource: string | null;
  resourceId: number | null;
  serviceableUnits?: number | null;
  /** The type's one extra question (Venue, Size…), or null for none. */
  detailsLabel: string | null;
  requirements: RequirementOption[];
};

/** Group headings, in display order — the Blade `$groups` map. */
const GROUPS: Array<[string, string]> = [
  ['document', 'Documents & Permits'],
  ['booking', 'Facility reservations'],
  ['equipment', 'Equipment borrowing'],
  ['service', 'Services'],
];

const ERROR_TEXT = 'mt-1.5 text-sm font-semibold text-red-700';
const HINT_TEXT = 'mt-1.5 text-sm text-[#4b5a50]';

function FieldError({ message }: { message?: string }) {
  return message ? <p className={ERROR_TEXT}>{message}</p> : null;
}

export function RequestForm({
  types,
  popularTypes,
  today,
  emailCheck,
  turnstileSiteKey,
}: {
  types: TypeOption[];
  popularTypes: string[];
  /** `Y-m-d` in Manila, so `min` on the date inputs matches the server's "today". */
  today: string;
  /** Whether the email must be proven with a code before filing. */
  emailCheck: boolean;
  turnstileSiteKey: string | null;
}) {
  const [selected, setSelected] = useState('');
  const [result, setResult] = useState<SubmitResult | null>(null);
  const [clientFieldErrors, setClientFieldErrors] = useState<Record<string, string>>({});
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);
  const [consentChecked, setConsentChecked] = useState(false);
  // React empties file inputs after every attempt, so the chosen files are kept
  // here and put back into the next one.
  const [files, setFiles] = useState<Record<number, File>>({});
  const [email, setEmail] = useState('');
  const [verifiedEmail, setVerifiedEmail] = useState<string | null>(null);
  const emailVerified =
    !emailCheck || (verifiedEmail !== null && verifiedEmail.toLowerCase() === email.trim().toLowerCase());
  // Set by "File it anyway"; spent by the next attempt.
  const fileDuplicate = useRef(false);
  // Held for a few seconds after a refusal, so a hurried second press does not
  // send the same request again before the message has been read.
  const [coolingDown, setCoolingDown] = useState(false);
  // Set synchronously: a double click lands before React re-renders the
  // disabled button, and must not send a second request.
  const formRef = useRef<HTMLFormElement>(null);
  const busy = useRef(false);
  const cooldown = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (cooldown.current) {
      clearTimeout(cooldown.current);
    }
  }, []);

  const clearFieldError = useCallback((keys: string | string[]) => {
    const list = Array.isArray(keys) ? keys : [keys];
    setClientFieldErrors((prev) => {
      if (!list.some((key) => key in prev)) return prev;
      const next = { ...prev };
      for (const key of list) {
        delete next[key];
      }
      return next;
    });
    setResult((prev) => {
      if (!prev || !list.some((key) => key in prev.errors)) return prev;
      const nextErrors = { ...prev.errors };
      for (const key of list) {
        delete nextErrors[key];
      }
      return { ...prev, errors: nextErrors };
    });
  }, []);

  const markEmailVerified = useCallback(
    (address: string) => {
      setVerifiedEmail(address);
      clearFieldError('citizen_email');
    },
    [clearFieldError],
  );

  const focusFirstInvalidField = useCallback((errorKeys: string[]) => {
    const root = formRef.current;
    if (root) {
      for (const key of errorKeys) {
        let selector = `#${CSS.escape(key)}`;
        if (key.startsWith('requirements.')) {
          const reqId = key.slice('requirements.'.length);
          selector = `input[name="requirements[${CSS.escape(reqId)}]"]`;
        } else if (key === 'quantity') {
          selector = '#quantity, #service_quantity';
        } else if (key === 'consent') {
          selector = 'input[name="consent"]';
        }

        const el = root.querySelector<HTMLElement>(selector);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
          el.focus({ preventScroll: true });
          return;
        }
      }
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const byName = useMemo(() => new Map(types.map((type) => [type.name, type])), [types]);
  const grouped = useMemo(
    () => GROUPS.filter(([kind]) => types.some((type) => type.kind === kind)),
    [types],
  );

  const type = selected === '' ? null : (byName.get(selected) ?? null);
  const errors = useMemo(
    () => ({ ...(result?.errors ?? {}), ...clientFieldErrors }),
    [result?.errors, clientFieldErrors],
  );
  const values = result?.values ?? {};

  const [bookingDate, setBookingDate] = useState(values.booking_date ?? '');
  const [startTime, setStartTime] = useState(values.start_time ?? '09:00');
  const [endTime, setEndTime] = useState(values.end_time ?? '10:00');
  const [neededDate, setNeededDate] = useState(values.needed_date ?? '');
  const [returnDate, setReturnDate] = useState(values.return_date ?? '');
  const [neededBy, setNeededBy] = useState(values.needed_by ?? '');

  const selectRequestType = useCallback(
    (nextName: string) => {
      const prevType = selected === '' ? null : (byName.get(selected) ?? null);
      const nextType = nextName === '' ? null : (byName.get(nextName) ?? null);
      setSelected(nextName);
      clearFieldError([
        'document_type',
        'details',
        'booking_date',
        'start_time',
        'end_time',
        'quantity',
        'needed_date',
        'return_date',
        'needed_by',
      ]);
      setResult((prev) => (prev?.duplicate ? null : prev));
      if (nextType?.resourceId !== prevType?.resourceId || nextType?.kind !== prevType?.kind) {
        setBookingDate('');
        setStartTime('09:00');
        setEndTime('10:00');
        setNeededDate('');
        setReturnDate('');
        setNeededBy('');
      }
    },
    [byName, selected, clearFieldError],
  );

  const bookingResourceId = type?.kind === 'booking' ? type.resourceId : null;

  /** Open the button again, after a short pause. */
  function release(): void {
    setCoolingDown(true);
    cooldown.current = setTimeout(() => {
      busy.current = false;
      setCoolingDown(false);
    }, RESUBMIT_PAUSE_MS);
  }

  async function onSubmit(form: FormData) {
    if (busy.current) {
      return;
    }

    if (fileDuplicate.current) {
      form.set('confirm_duplicate', '1');
      fileDuplicate.current = false;
    }

    for (const requirement of type?.requirements ?? []) {
      const key = `requirements[${requirement.id}]`;
      const entry = form.get(key);
      const kept = files[requirement.id];

      if (kept && !(entry instanceof File && entry.size > 0)) {
        form.set(key, kept);
      }
    }

    const fieldErrors = validateCitizenRequestClient(
      form,
      type
        ? {
            name: type.name,
            kind: type.kind,
            resource: type.resource,
            serviceableUnits: type.serviceableUnits ?? null,
            detailsLabel: type.detailsLabel,
          }
        : null,
      today,
    );
    const uploadErrors = validateRequirementUploads(form, type?.requirements ?? []);
    const combinedErrors = { ...fieldErrors, ...uploadErrors };

    if (!emailVerified && !combinedErrors.citizen_email) {
      combinedErrors.citizen_email = 'Please verify your email address with the code we send you.';
    }

    if (Object.keys(combinedErrors).length > 0) {
      const uploadMessage =
        Object.keys(uploadErrors).length > 0 ? (Object.values(uploadErrors)[0] ?? null) : null;
      setClientFieldErrors({});
      setResult({ ok: false, errors: combinedErrors, values: collectFormValues(form) });
      setUploadNotice(uploadMessage);
      requestAnimationFrame(() => focusFirstInvalidField(Object.keys(combinedErrors)));
      return;
    }

    busy.current = true;
    setClientFieldErrors({});
    setUploadNotice(null);

    try {
      for (const requirement of type?.requirements ?? []) {
        const entry = form.get(`requirements[${requirement.id}]`);
        if (entry instanceof File && entry.size > 0) {
          try {
            const uploaded = await uploadFileDirect(entry, 'citizen-requirement');
            if (uploaded.mode === 'direct') {
              form.delete(`requirements[${requirement.id}]`);
              form.set(`requirements_uploaded[${requirement.id}]`, uploaded.receipt);
            }
          } catch (uploadError) {
            const msg =
              uploadError instanceof Error && uploadError.message
                ? uploadError.message
                : 'Could not upload that file. Please try again.';
            setResult({
              ok: false,
              errors: { [`requirements.${requirement.id}`]: msg },
              values: collectFormValues(form),
            });
            setUploadNotice(msg);
            release();
            return;
          }
        }
      }

      // A refusal comes back as a result. Success redirects to the receipt:
      // the button stays disabled until that page has replaced this one.
      const outcome = await submitRequest(form);
      setResult(outcome);
      if (outcome.errors.citizen_email) {
        setVerifiedEmail(null); // the 30 minutes ran out
      }
      requestAnimationFrame(() => focusFirstInvalidField(Object.keys(outcome.errors)));
      release();
    } catch (error) {
      if (isRedirect(error)) {
        throw error;
      }

      const detail = error instanceof Error ? error.message : '';
      const hasFiles = (type?.requirements ?? []).some((req) => {
        const entry = form.get(`requirements[${req.id}]`);
        return entry instanceof File && entry.size > 0;
      });
      const likelySizeLimit =
        hasFiles || /body|413|limit|payload|size|exceed|unexpected response/i.test(detail);
      const message = likelySizeLimit
        ? `The uploaded file exceeds the ${MAX_MB} MB limit (or the server upload limit). Please choose a smaller file and try again.`
        : 'Something went wrong while submitting your request. Please try again.';

      setResult({ ok: false, errors: { uploads: message }, values: collectFormValues(form) });
      setUploadNotice(message);
      window.scrollTo({ top: 0, behavior: 'smooth' });
      release();
    }
  }

  // The duplicate prompt is a question with its own panel, not a field to fix.
  const errorEntries = Object.entries(errors).filter(([key]) => key !== 'duplicate');
  const messages = errorEntries.map(([, message]) => message);

  return (
    <>
      {uploadNotice ? (
        <div
          className="fixed inset-x-4 top-4 z-50 mx-auto flex max-w-[680px] items-start gap-3 rounded-[14px] border border-red-200 bg-red-50 px-4 py-3 text-[15px] text-red-900 shadow-lg"
          role="alert"
        >
          <svg
            className="mt-0.5 h-5 w-5 shrink-0 text-red-700"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            viewBox="0 0 24 24"
            aria-hidden="true"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M12 9v3.75m9-.75a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9 3.75h.008v.008H12v-.008Z"
            />
          </svg>
          <p className="min-w-0 flex-1 font-medium">{uploadNotice}</p>
          <button
            type="button"
            onClick={() => setUploadNotice(null)}
            aria-label="Dismiss notification"
            className="shrink-0 rounded-md p-1 text-red-700 transition hover:bg-red-100"
          >
            <svg className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.2" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </div>
      ) : null}

      {messages.length > 0 ? (
        <div
          className="mt-8 rounded-[16px] border border-red-200 bg-red-50 px-5 py-4 text-[15px] text-red-800"
          role="alert"
        >
          <p className="font-semibold">
            Please fix the highlighted {messages.length === 1 ? 'field' : 'fields'}:
          </p>
          <ul className="mt-1 list-inside list-disc space-y-1">
            {errorEntries.map(([key, message]) => (
              <li key={key}>{message}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {result?.duplicate ? (
        <div className="req-note mt-8 px-5 py-4" role="alert">
          <p className="req-note-title text-[16px]">You already filed this type of request today</p>
          <p className="req-note-body mt-1 text-[15px] leading-relaxed">
            {result.duplicate.trackingNumber ? (
              <>
                Your tracking number is{' '}
                <Link
                  href={routes.trackShow(result.duplicate.trackingNumber)}
                  className="font-bold underline underline-offset-2"
                >
                  {result.duplicate.trackingNumber}
                </Link>
                .{' '}
              </>
            ) : (
              <>Its tracking number is in the email we sent you. </>
            )}
            If this one is different, you can still file it. Staff will check it first, so it may take longer.
          </p>
          <button
            type="button"
            className="req-chip mt-3"
            disabled={coolingDown}
            onClick={() => {
              fileDuplicate.current = true;
              formRef.current?.requestSubmit();
            }}
          >
            This is different — file it anyway
          </button>
        </div>
      ) : null}

      <form ref={formRef} action={onSubmit} className="req-shell mt-8 p-5 sm:p-8 lg:p-10" noValidate>
        {/* Honeypot: must stay empty. Hidden from real users, and kept outside
            the columns so it does not take the first slot of the stack. */}
        <div style={{ position: 'absolute', left: '-7999px' }} aria-hidden="true">
          <label>
            Website
            <input type="text" name="website" tabIndex={-1} autoComplete="off" />
          </label>
        </div>

        {/* Two columns, as drawn: what you are asking for on the left, who is
            asking on the right. They stack on narrow screens. */}
        <div className="grid grid-cols-1 gap-x-[59px] gap-y-[24px] lg:grid-cols-2">
          <div className="space-y-[24px]">
            <div>
              <label htmlFor="document_type" className="req-label">
                Request type <span className="req-star">*</span>
              </label>
              <select
                id="document_type"
                name="document_type"
                required
                value={selected}
                onChange={(event) => selectRequestType(event.target.value)}
                aria-invalid={Boolean(errors.document_type)}
                className="req-field req-select mt-2"
              >
                <option value="">Select a request type…</option>
                {grouped.map(([kind, label]) => (
                  <optgroup key={kind} label={label}>
                    {types
                      .filter((option) => option.kind === kind)
                      .map((option) => (
                        <option key={option.name} value={option.name}>
                          {option.name}
                        </option>
                      ))}
                  </optgroup>
                ))}
              </select>
              <FieldError message={errors.document_type} />
            </div>

            {/* Shortcuts to the handful of types citizens file most, so the
                common errands never need the dropdown. */}
            {popularTypes.length > 0 ? (
              <div>
                <p className="req-label">Most requested</p>
                <div className="mt-3 flex flex-wrap gap-2.5">
                  {popularTypes.map((name) => (
                    <button
                      key={name}
                      type="button"
                      className="req-chip"
                      onClick={() => selectRequestType(name)}
                    >
                      <svg
                        className="h-4 w-4 shrink-0"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.5"
                        aria-hidden="true"
                      >
                        <path strokeLinecap="round" strokeLinejoin="round" d="M7 17L17 7M9 7h8v8" />
                      </svg>
                      {name}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {/* Requirements for the chosen type. A copy of each starred one is
                attached here; the originals are checked at the counter. */}
            {type && type.requirements.length > 0 ? (
              <div className="req-note p-4 sm:p-5">
                <p className="req-note-title text-[16px]">Requirements for this request</p>
                <p className="req-note-body mt-1 text-[14px] leading-relaxed sm:text-[15px]">
                  Attach a clear photo, scan or PDF of each item marked *. Please also bring the{' '}
                  <strong>original</strong> of each to the counter — staff will verify them.
                </p>
                <ul className="mt-3 space-y-3">
                  {type.requirements.map((requirement) => (
                    <li key={requirement.id}>
                      <label className="req-label">
                        {requirement.label}
                        {requirement.mandatory ? <span className="req-star"> *</span> : null}
                      </label>
                      <input
                        type="file"
                        name={`requirements[${requirement.id}]`}
                        accept={uploadRules.accept()}
                        aria-invalid={Boolean(errors[`requirements.${requirement.id}`])}
                        className="req-field mt-2"
                        onChange={(event) => {
                          const input = event.currentTarget;
                          const file = input.files?.[0];
                          const key = `requirements.${requirement.id}`;

                          setFiles(({ [requirement.id]: _replaced, ...rest }) => rest);

                          if (!file || file.size === 0) {
                            clearFieldError([key, 'uploads']);
                            return;
                          }

                          if (file.size > uploadRules.MAX_BYTES) {
                            const message = formatFileSizeError(file);
                            input.value = '';
                            clearFieldError([key, 'uploads']);
                            setClientFieldErrors((prev) => ({ ...prev, [key]: message }));
                            setUploadNotice(message);
                            return;
                          }

                          const problem = uploadRules.check(file);
                          if (problem) {
                            input.value = '';
                            clearFieldError([key, 'uploads']);
                            setClientFieldErrors((prev) => ({ ...prev, [key]: problem }));
                            setUploadNotice(`${requirement.label}: ${problem}`);
                            return;
                          }

                          setFiles((current) => ({ ...current, [requirement.id]: file }));
                          clearFieldError([key, 'uploads']);
                          if (Object.keys(clientFieldErrors).length <= 1) {
                            setUploadNotice(null);
                          }
                        }}
                      />
                      {files[requirement.id] ? (
                        <p className={HINT_TEXT}>Attached: {files[requirement.id].name}</p>
                      ) : null}
                      <FieldError message={errors[`requirements.${requirement.id}`]} />
                    </li>
                  ))}
                </ul>
                <p className={HINT_TEXT}>{uploadRules.hint()}</p>
              </div>
            ) : null}

            {/* Facility reservations: a place for a specific window on one day. */}
            {type?.kind === 'booking' ? (
              <div className="req-note p-4 sm:p-5">
                <p className="req-note-title text-base font-bold">Reservation details</p>
                <p className="req-note-body mt-1 text-sm leading-relaxed sm:text-base">
                  You&rsquo;re reserving <strong>{type.resource}</strong>. Pick the date and the time
                  you need it — staff confirm availability, and clashing times are refused.
                </p>
                <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div className="sm:col-span-2">
                    <label htmlFor="booking_date" className="req-label">Date</label>
                    <CalendarPickerField
                      id="booking_date"
                      name="booking_date"
                      value={bookingDate}
                      onChange={(nextDate) => {
                        setBookingDate(nextDate);
                        clearFieldError(['booking_date', 'start_time']);
                      }}
                      todayIso={today}
                      minDate={today}
                      modalTitle="Select Booking Date"
                      placeholder="Select a booking date…"
                      facilityResourceId={bookingResourceId}
                      ariaInvalid={Boolean(errors.booking_date)}
                    />
                    <p className={HINT_TEXT}>
                      Booked dates are disabled automatically.
                    </p>
                    <FieldError message={errors.booking_date} />
                  </div>
                  <div>
                    <label htmlFor="start_time" className="req-label">Start time</label>
                    <ClockTimePickerField
                      id="start_time"
                      name="start_time"
                      value={startTime}
                      onChange={(nextStart) => {
                        setStartTime(nextStart);
                        clearFieldError(['start_time', 'end_time']);
                        const startMins = timeToMinutes(nextStart);
                        const endMins = timeToMinutes(endTime);
                        if (startMins !== null && (endMins === null || endMins <= startMins)) {
                          setEndTime(addMinutesClamped(nextStart, 60));
                        }
                      }}
                      modalTitle="Select Start Time"
                      placeholder="Select start time…"
                      ariaInvalid={Boolean(errors.start_time)}
                    />
                    <FieldError message={errors.start_time} />
                  </div>
                  <div>
                    <label htmlFor="end_time" className="req-label">End time</label>
                    <ClockTimePickerField
                      id="end_time"
                      name="end_time"
                      value={endTime}
                      onChange={(nextEnd) => {
                        setEndTime(nextEnd);
                        clearFieldError('end_time');
                      }}
                      minTime={startTime}
                      minTimeLabel="Start time"
                      modalTitle="Select End Time"
                      placeholder="Select end time…"
                      ariaInvalid={Boolean(errors.end_time)}
                    />
                    <FieldError message={errors.end_time} />
                  </div>
                </div>
              </div>
            ) : null}

            {/* Equipment borrowing: how many units, and the borrow-to-return dates. */}
            {type?.kind === 'equipment' ? (
              <div className="req-note p-4 sm:p-5">
                <p className="req-note-title text-base font-bold">Borrowing details</p>
                <p className="req-note-body mt-1 text-sm leading-relaxed sm:text-base">
                  You&rsquo;re borrowing <strong>{type.resource}</strong>. Tell us how many and when —
                  staff confirm availability.
                </p>
                <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
                  <div>
                    <label htmlFor="quantity" className="req-label">How many</label>
                    <input
                      id="quantity"
                      type="number"
                      name="quantity"
                      min={1}
                      step={1}
                      inputMode="numeric"
                      defaultValue={values.quantity ?? ''}
                      placeholder="e.g. 50"
                      aria-invalid={Boolean(errors.quantity)}
                      onChange={() => clearFieldError('quantity')}
                      className="req-field mt-2"
                    />
                    <FieldError message={errors.quantity} />
                  </div>
                  <div>
                    <label htmlFor="needed_date" className="req-label">Date needed</label>
                    <CalendarPickerField
                      id="needed_date"
                      name="needed_date"
                      value={neededDate}
                      onChange={(next) => {
                        setNeededDate(next);
                        clearFieldError(['needed_date', 'return_date']);
                        if (returnDate && next && returnDate < next) {
                          setReturnDate('');
                        }
                      }}
                      todayIso={today}
                      minDate={today}
                      modalTitle="Select Date Needed"
                      placeholder="Select pickup date…"
                      ariaInvalid={Boolean(errors.needed_date)}
                    />
                    <FieldError message={errors.needed_date} />
                  </div>
                  <div>
                    <label htmlFor="return_date" className="req-label">Return by</label>
                    <CalendarPickerField
                      id="return_date"
                      name="return_date"
                      value={returnDate}
                      onChange={(next) => {
                        setReturnDate(next);
                        clearFieldError('return_date');
                      }}
                      todayIso={today}
                      minDate={neededDate || today}
                      modalTitle="Select Return Date"
                      placeholder="Select return date…"
                      ariaInvalid={Boolean(errors.return_date)}
                    />
                    <FieldError message={errors.return_date} />
                  </div>
                </div>
              </div>
            ) : null}

            {/* Service / production requests (e.g. lei making): how many to make,
                and the date they're needed. No resource is reserved. */}
            {type?.kind === 'service' ? (
              <div className="req-note p-4 sm:p-5">
                <p className="req-note-title text-base font-bold">Service details</p>
                <p className="req-note-body mt-1 text-sm leading-relaxed sm:text-base">
                  Tell us by when you need it, and how many if that applies.
                </p>
                <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="service_quantity" className="req-label">
                      How many <span className="font-normal text-[#4b5a50]">(optional)</span>
                    </label>
                    <input
                      id="service_quantity"
                      type="number"
                      name="quantity"
                      min={1}
                      step={1}
                      inputMode="numeric"
                      defaultValue={values.quantity ?? ''}
                      placeholder="e.g. 10"
                      aria-invalid={Boolean(errors.quantity)}
                      onChange={() => clearFieldError('quantity')}
                      className="req-field mt-2"
                    />
                    <FieldError message={errors.quantity} />
                  </div>
                  <div>
                    <label htmlFor="needed_by" className="req-label">Date needed</label>
                    <CalendarPickerField
                      id="needed_by"
                      name="needed_by"
                      value={neededBy}
                      onChange={(next) => {
                        setNeededBy(next);
                        clearFieldError('needed_by');
                      }}
                      todayIso={today}
                      minDate={today}
                      modalTitle="Select Date Needed"
                      placeholder="Select date needed…"
                      ariaInvalid={Boolean(errors.needed_by)}
                    />
                    <FieldError message={errors.needed_by} />
                  </div>
                </div>
              </div>
            ) : null}

            {/* The type's one extra question — the paper form's Venue, Size or
                "Others: ___" line. Required when the type asks it. */}
            {type?.detailsLabel ? (
              <div>
                <label htmlFor="details" className="req-label">
                  {type.detailsLabel} <span className="req-star">*</span>
                </label>
                <input
                  id="details"
                  name="details"
                  key={type.name}
                  defaultValue={values.details ?? ''}
                  required
                  maxLength={1000}
                  aria-invalid={Boolean(errors.details)}
                  onChange={() => clearFieldError('details')}
                  className="req-field mt-2"
                />
                <FieldError message={errors.details} />
              </div>
            ) : null}

            <div>
              <label htmlFor="purpose" className="req-label">Specifications / purpose</label>
              <input
                id="purpose"
                name="purpose"
                defaultValue={values.purpose ?? ''}
                maxLength={255}
                placeholder="What is this request for?"
                aria-invalid={Boolean(errors.purpose)}
                onChange={() => clearFieldError('purpose')}
                className="req-field mt-2"
              />
              <p className={HINT_TEXT}>
                What it is for — e.g. &ldquo;Flag ceremony on Monday&rdquo; or &ldquo;Layout for the
                Pista ng San Pedro tarpaulin.&rdquo;
              </p>
              <FieldError message={errors.purpose} />
            </div>

            <div>
              <label htmlFor="description" className="req-label">Description</label>
              <textarea
                id="description"
                name="description"
                rows={3}
                maxLength={5000}
                defaultValue={values.description ?? ''}
                placeholder="Anything else the office should know…"
                aria-invalid={Boolean(errors.description)}
                onChange={() => clearFieldError('description')}
                className="req-field mt-2"
              />
              <FieldError message={errors.description} />
            </div>
          </div>

          <div className="space-y-[24px]">
            <div>
              <label htmlFor="citizen_name" className="req-label">
                Name <span className="req-star">*</span>
              </label>
              <input
                id="citizen_name"
                name="citizen_name"
                defaultValue={values.citizen_name ?? ''}
                required
                autoComplete="name"
                maxLength={255}
                placeholder="e.g. Juan Cruz"
                aria-invalid={Boolean(errors.citizen_name)}
                onChange={() => clearFieldError('citizen_name')}
                onBlur={(event) => {
                  event.target.value = formatPersonName(event.target.value);
                }}
                className="req-field mt-2"
              />
              <FieldError message={errors.citizen_name} />
            </div>

            <div>
              <label htmlFor="requester_office" className="req-label">
                Office or organization{' '}
                <span className="font-normal text-[#4b5a50]">(optional)</span>
              </label>
              <input
                id="requester_office"
                name="requester_office"
                defaultValue={values.requester_office ?? ''}
                autoComplete="organization"
                maxLength={255}
                placeholder="e.g. City Health Office, or Barangay Landayan"
                aria-invalid={Boolean(errors.requester_office)}
                onChange={() => clearFieldError('requester_office')}
                className="req-field mt-2"
              />
              <p className={HINT_TEXT}>Filing for a city office, barangay or group? Name it here.</p>
              <FieldError message={errors.requester_office} />
            </div>

            <div>
              <label htmlFor="citizen_email" className="req-label">
                Email <span className="req-star">*</span>
              </label>
              <input
                id="citizen_email"
                type="email"
                name="citizen_email"
                defaultValue={values.citizen_email ?? ''}
                required
                autoComplete="email"
                inputMode="email"
                maxLength={255}
                placeholder="Your email..."
                aria-invalid={Boolean(errors.citizen_email)}
                onChange={(event) => {
                  setEmail(event.target.value);
                  clearFieldError('citizen_email');
                  setResult((prev) => (prev?.duplicate ? null : prev));
                }}
                className="req-field mt-2"
              />
              <p className={HINT_TEXT}>We&rsquo;ll send your tracking link here.</p>
              <FieldError message={errors.citizen_email} />
              {emailCheck ? (
                <EmailCheck
                  email={email}
                  verified={emailVerified}
                  siteKey={turnstileSiteKey}
                  onVerified={markEmailVerified}
                />
              ) : null}
            </div>

            <div>
              <label htmlFor="citizen_contact" className="req-label">Contact number</label>
              {/* The number is exactly 11 digits (09XXXXXXXXX), so the field
                  ENFORCES that rather than only describing it: maxLength refuses
                  a 12th digit (Norman: physical constraints beat instructions). */}
              <input
                id="citizen_contact"
                type="tel"
                name="citizen_contact"
                defaultValue={values.citizen_contact ?? ''}
                autoComplete="tel"
                inputMode="numeric"
                pattern="09[0-9]{9}"
                maxLength={11}
                placeholder="09123456789"
                aria-invalid={Boolean(errors.citizen_contact)}
                onChange={() => clearFieldError('citizen_contact')}
                className="req-field mt-2"
              />
              <p className={HINT_TEXT}>11 digits, starting with 09 — e.g. 09123456789.</p>
              <FieldError message={errors.citizen_contact} />
            </div>

            {/* Privacy notice — RA 10173 consent, which the server requires. */}
            <div className="req-note p-5" data-invalid={errors.consent ? 'true' : undefined}>
              <p className="req-note-title text-[16px] sm:text-[17px]">Your privacy</p>
              <label className="mt-3 flex items-start gap-3.5 text-left">
                <input
                  type="checkbox"
                  name="consent"
                  value="1"
                  checked={consentChecked}
                  aria-invalid={Boolean(errors.consent)}
                  onChange={(event) => {
                    setConsentChecked(event.target.checked);
                    if (event.target.checked) {
                      clearFieldError('consent');
                    }
                  }}
                  className="req-check mt-0.5"
                />
                <span className="req-note-body text-[15px] leading-relaxed">
                  I agree that the information I provided will be collected and processed by the
                  municipality solely to handle this request, in accordance with the Data Privacy Act
                  of 2012 (RA 10173). Only the details needed to process and contact me about this
                  request are collected.{' '}
                  <Link
                    href="/privacy"
                    target="_blank"
                    rel="noopener"
                    className="font-bold underline underline-offset-2"
                  >
                    Read the full privacy notice
                  </Link>{' '}
                  (opens in a new tab).
                </span>
              </label>
              <FieldError message={errors.consent} />
            </div>

            <div className="pt-1">
              <SubmitButton coolingDown={coolingDown} locked={!emailVerified} />
            </div>
          </div>
        </div>
      </form>
    </>
  );
}
