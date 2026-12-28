'use client';

import { ClockTimePickerField } from '@/components/clock-time-picker-field';
import type { ExtraField } from '@/lib/domain/service-details';

/** One request-specific question on the public form (`service-details.ts`). */
export function ServiceField({
  field,
  initial,
  error,
  time,
  minTime,
  onTime,
  onEdit,
}: {
  field: ExtraField;
  /** The answer a refused attempt sent back. */
  initial: string;
  error?: string;
  /** Time fields are controlled: their picker has no native input to reset. */
  time: string;
  minTime?: string;
  onTime: (value: string) => void;
  onEdit: () => void;
}) {
  const shared = {
    id: field.key,
    name: field.key,
    required: field.required,
    'aria-invalid': Boolean(error),
    onChange: onEdit,
  };

  return (
    <div>
      <label htmlFor={field.key} className="req-label">
        {field.label}{' '}
        {field.required ? (
          <span className="req-star">*</span>
        ) : (
          <span className="font-normal text-[#4b5a50]">(optional)</span>
        )}
      </label>
      {field.kind === 'time' ? (
        <ClockTimePickerField
          id={field.key}
          name={field.key}
          value={time}
          onChange={onTime}
          minTime={minTime}
          minTimeLabel="Start time"
          modalTitle={`Select ${field.label}`}
          placeholder="Select time…"
          ariaInvalid={Boolean(error)}
        />
      ) : field.kind === 'select' ? (
        <select {...shared} key={initial} defaultValue={initial} className="req-field req-select mt-2">
          <option value="">Select one…</option>
          {field.options?.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      ) : field.kind === 'textarea' ? (
        <textarea
          {...shared}
          rows={3}
          maxLength={1000}
          defaultValue={initial}
          placeholder={field.placeholder}
          className="req-field mt-2"
        />
      ) : (
        <input
          {...shared}
          type={field.kind === 'number' ? 'number' : 'text'}
          {...(field.kind === 'number' ? { min: 1, step: 1, inputMode: 'numeric' as const } : { maxLength: 255 })}
          defaultValue={initial}
          placeholder={field.placeholder}
          className="req-field mt-2"
        />
      )}
      {error ? <p className="mt-1.5 text-sm font-semibold text-red-700">{error}</p> : null}
    </div>
  );
}
