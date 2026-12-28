/**
 * What the public form asks for each service request, beyond the fields every
 * request shares. Client-safe: the form, both validators and the staff modal
 * read the same plan.
 *
 * The type's own extra question (`request_types.details_label`, set on the
 * Request Types page) stays the main answer. These are asked with it, and all
 * of it is saved as text in `documents.details`: the main answer first, then
 * one "Label: answer" line per field.
 */
export type ExtraField = {
  key: string;
  label: string;
  kind: 'text' | 'number' | 'time' | 'select' | 'textarea';
  required: boolean;
  placeholder?: string;
  options?: readonly string[];
};

export type ServicePlan = {
  heading: string;
  intro: string;
  /** What `needed_by` means for this request. */
  dateLabel: string;
  /** Null when a count makes no sense for this request. */
  quantity: { label: string; required: boolean } | null;
  /** Example answer for the type's own extra question. */
  mainPlaceholder?: string;
  /** A textarea may only come last: `readDetails` gives it the rest of the text. */
  fields: readonly ExtraField[];
};

const START: ExtraField = { key: 'extra_start', label: 'Start time', kind: 'time', required: true };
const END: ExtraField = { key: 'extra_end', label: 'End time', kind: 'time', required: true };

const PLANS: Record<string, ServicePlan> = {
  'other venue request': {
    heading: 'Venue details',
    intro: 'Tell us when you will use the venue. Staff will confirm if it is available.',
    dateLabel: 'Date of use',
    quantity: null,
    mainPlaceholder: 'e.g. Barangay covered court',
    fields: [
      START,
      END,
      { key: 'extra_people', label: 'Expected number of people', kind: 'number', required: false, placeholder: 'e.g. 100' },
    ],
  },
  'events set-up': {
    heading: 'Event details',
    intro: 'Tell us when the event is, so the set-up is ready before it starts.',
    dateLabel: 'Event date',
    quantity: null,
    mainPlaceholder: 'e.g. City Plaza',
    fields: [
      START,
      { key: 'extra_event', label: 'Name of the event', kind: 'text', required: true, placeholder: 'e.g. Foundation Day program' },
      {
        key: 'extra_needs',
        label: 'What needs to be set up',
        kind: 'textarea',
        required: true,
        placeholder: 'e.g. Stage backdrop, tables and chairs',
      },
    ],
  },
  'philippine flag requisition': {
    heading: 'Flag details',
    intro: 'These flags are yours to keep. Tell us how many you need and by when.',
    dateLabel: 'Date needed',
    quantity: { label: 'How many flags', required: true },
    mainPlaceholder: 'e.g. 3 x 5 ft',
    fields: [],
  },
  'layout request': {
    heading: 'Layout details',
    intro: 'Tell us when you need the finished layout.',
    dateLabel: 'Date needed',
    quantity: null,
    mainPlaceholder: 'e.g. 3 x 6 ft',
    fields: [
      {
        key: 'extra_material',
        label: 'Type of layout',
        kind: 'select',
        required: true,
        options: ['Tarpaulin', 'Poster', 'Program', 'Other'],
      },
      {
        key: 'extra_text',
        label: 'What the layout should say',
        kind: 'textarea',
        required: true,
        placeholder: 'e.g. Event title, date, time, venue and names to include',
      },
    ],
  },
  'social media posting': {
    heading: 'Posting details',
    intro: 'Tell us when the post should go up.',
    dateLabel: 'Date to post',
    quantity: null,
    fields: [
      {
        key: 'extra_title',
        label: 'Title of the event or announcement',
        kind: 'text',
        required: true,
        placeholder: 'e.g. Free art workshop for students',
      },
      {
        key: 'extra_text',
        label: 'What the post should say',
        kind: 'textarea',
        required: true,
        placeholder: 'e.g. What it is about, date, time, venue and who may join',
      },
    ],
  },
  'program assistance': {
    heading: 'Program details',
    intro: 'Tell us when and where the program is.',
    dateLabel: 'Program date',
    quantity: null,
    mainPlaceholder: 'e.g. Linggo ng Wika program',
    fields: [
      START,
      { key: 'extra_venue', label: 'Venue of the program', kind: 'text', required: true, placeholder: 'e.g. City Plaza' },
      {
        key: 'extra_needs',
        label: 'What help you need',
        kind: 'textarea',
        required: true,
        placeholder: 'e.g. Host, sound system operator, ushers',
      },
    ],
  },
};

/** Lei Making, and any service type an admin adds later. */
const GENERIC: ServicePlan = {
  heading: 'Service details',
  intro: 'Tell us by when you need it, and how many if that applies.',
  dateLabel: 'Date needed',
  quantity: { label: 'How many', required: false },
  fields: [],
};

/** Every extra field's name, for echoing a refused form back. */
export const EXTRA_KEYS: readonly string[] = [
  ...new Set(Object.values(PLANS).flatMap((plan) => plan.fields.map((field) => field.key))),
];

/** The plan for a request type, or null when it is not a service. */
export function servicePlan(kind: string | null | undefined, name: string): ServicePlan | null {
  return kind === 'service' ? (PLANS[name.trim().toLowerCase()] ?? GENERIC) : null;
}

type Answers = (key: string) => string;

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const oneLine = (value: string): string => value.trim().replace(/\s+/g, ' ');

/** Field name → message. `at` is Manila's date and time now. */
export function answerErrors(
  plan: ServicePlan,
  answer: Answers,
  at: { date: string; time: string },
): Record<string, string> {
  const errors: Record<string, string> = {};

  if (plan.quantity?.required && answer('quantity').trim() === '') {
    errors.quantity = 'Please enter how many you need (at least 1).';
  }

  for (const field of plan.fields) {
    const value = answer(field.key).trim();

    if (value === '') {
      if (field.required) {
        errors[field.key] =
          field.kind === 'time' || field.kind === 'select'
            ? `Please choose: ${field.label}.`
            : `Please answer: ${field.label}.`;
      }
      continue;
    }

    if (field.kind === 'time' && !TIME.test(value)) {
      errors[field.key] = `Please choose: ${field.label}.`;
    } else if (field.kind === 'select' && !field.options?.includes(value)) {
      errors[field.key] = `Please choose: ${field.label}.`;
    } else if (field.kind === 'number' && !/^[1-9]\d{0,5}$/.test(value)) {
      errors[field.key] = 'Please enter a whole number (at least 1), or leave it blank.';
    } else if (value.length > (field.kind === 'textarea' ? 1000 : 255)) {
      errors[field.key] = `Keep this answer to ${field.kind === 'textarea' ? '1,000' : '255'} characters.`;
    }
  }

  const start = answer(START.key).trim();
  const end = answer(END.key).trim();
  const asks = (field: ExtraField): boolean => plan.fields.includes(field) && !errors[field.key];

  if (asks(START) && asks(END) && end <= start) {
    errors[END.key] = 'The end time must be after the start time.';
  }

  if (asks(START) && answer('needed_by').trim() === at.date && start < at.time) {
    errors[START.key] = 'That start time has already passed. Please choose a later time.';
  }

  return errors;
}

function time12(value: string): string {
  const [hour, minute] = value.split(':');

  return `${Number(hour) % 12 || 12}:${minute} ${Number(hour) >= 12 ? 'PM' : 'AM'}`;
}

/** The text saved in `documents.details`, or null when nothing was answered. */
export function composeDetails(plan: ServicePlan | null, main: string, answer: Answers): string | null {
  const lines = main.trim() === '' ? [] : [oneLine(main)];

  for (const field of plan?.fields ?? []) {
    const value = answer(field.key).trim();

    if (value !== '') {
      const shown =
        field.kind === 'time' ? time12(value) : field.kind === 'textarea' ? value.replace(/\r\n?/g, '\n') : oneLine(value);
      lines.push(`${field.label}: ${shown}`);
    }
  }

  return lines.length === 0 ? null : lines.join('\n');
}

/**
 * The saved text back as separate answers for the staff modal. Text that holds
 * no labelled lines (every request filed before this) is all main answer.
 */
export function readDetails(
  kind: string | null,
  name: string,
  details: string | null,
): { main: string | null; answers: Array<{ label: string; value: string; long: boolean }> } {
  const fields = servicePlan(kind, name)?.fields ?? [];
  const main: string[] = [];
  const answers: Array<{ label: string; value: string; long: boolean }> = [];
  let next = 0;

  for (const line of details?.split('\n') ?? []) {
    // Only fields still to come: a citizen's own text cannot pose as an earlier one.
    const index = fields.findIndex((field, at) => at >= next && line.startsWith(`${field.label}: `));

    if (index !== -1) {
      const field = fields[index];
      answers.push({ label: field.label, value: line.slice(field.label.length + 2), long: field.kind === 'textarea' });
      next = index + 1;
    } else if (answers.length > 0) {
      answers[answers.length - 1].value += `\n${line}`;
    } else {
      main.push(line);
    }
  }

  return { main: main.length === 0 ? null : main.join('\n'), answers };
}
