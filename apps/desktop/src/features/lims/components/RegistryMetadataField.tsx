import type { LimsFieldDefinition } from '@waypoint/scientific-artifacts/shared/lims';
import { MenuNativeSelect } from '@waypoint/ui-components';
import { temporalFieldValue } from '../../../shared/registry-temporal-input';
import { RegistryTemporalInput } from '../../../shared/components/RegistryTemporalInput';
import { TextField, TextArea } from '../../../components/ui';

const LABEL_CLASS = 'block text-sm font-medium text-fg';

export function parseMetadataField(field: LimsFieldDefinition, value: unknown): unknown {
  if (field.type === 'datetime') return temporalFieldValue('datetime', String(value)) ?? undefined;
  if (field.type === 'boolean') return value === true;
  const text = String(value).trim();
  if (!text) return undefined;
  if (field.type === 'number') return Number(text);
  if (field.type === 'string_array') {
    return text
      .split(/[\n,]/)
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return text;
}

export function RegistryMetadataField({
  prefix,
  field,
  value,
  onChange,
}: {
  prefix: 'schema-entity' | 'strain';
  field: LimsFieldDefinition;
  value: unknown;
  onChange: (value: string | boolean) => void;
}) {
  const id = `${prefix}-create-${field.key}`;
  const testId = `${prefix}-field-${field.key}`;
  if (field.type === 'boolean') {
    return (
      <label className="flex items-center gap-2 text-sm text-fg" htmlFor={id}>
        <input
          id={id}
          data-testid={testId}
          type="checkbox"
          checked={value === true}
          onChange={(event) => onChange(event.target.checked)}
        />
        {field.label}
      </label>
    );
  }

  const label = (
    <label className={LABEL_CLASS} htmlFor={id}>
      {field.label}
      {field.required && <span className="ml-1 text-error">*</span>}
    </label>
  );
  if (field.type === 'date' || field.type === 'datetime')
    return (
      <>
        {label}
        <RegistryTemporalInput
          type={field.type}
          label={field.label}
          id={id}
          testId={testId}
          text={String(value)}
          change={onChange}
          min={field.minDate}
          max={field.maxDate}
          required={field.required}
        />
      </>
    );
  if (field.type === 'long_text') {
    return (
      <div className="space-y-2">
        {label}
        <TextArea
          id={id}
          data-testid={testId}
          required={field.required}
          rows={3}
          value={String(value)}
          onChange={(event) => onChange(event.target.value)}
        />
      </div>
    );
  }
  if (field.type === 'enum') {
    return (
      <div className="space-y-2">
        {label}
        <span className="block min-w-0 w-full">
          <MenuNativeSelect
            density="form"
            id={id}
            data-testid={testId}
            required={field.required}
            value={String(value)}
            onChange={(event) => onChange(event.target.value)}
          >
            <option value="">Choose…</option>
            {field.enumOptions?.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </MenuNativeSelect>
        </span>
      </div>
    );
  }
  return (
    <div className="space-y-2">
      {label}
      <TextField
        id={id}
        data-testid={testId}
        type={field.type === 'number' ? 'number' : 'text'}
        required={field.required}
        value={String(value)}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}
