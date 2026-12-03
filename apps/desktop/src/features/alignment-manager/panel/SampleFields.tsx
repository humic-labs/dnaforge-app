import { useId } from 'react';
import type { AlignmentSample } from '../types';

export interface SampleRead {
  id: string;
  label: string;
  sample?: AlignmentSample;
}

export function assignSamples(reads: SampleRead[], labels: Record<string, string>) {
  const known = new Map<string, AlignmentSample>();
  for (const read of reads) if (read.sample) known.set(read.sample.label, read.sample);
  const result = new Map<string, AlignmentSample>();
  for (const read of reads) {
    const label = (labels[read.id] ?? read.sample?.label ?? '').trim();
    if (!label) continue;
    const sample = known.get(label) ?? { id: crypto.randomUUID(), label };
    known.set(label, sample);
    result.set(read.id, sample);
  }
  return result;
}

export function SampleFields({
  reads,
  labels,
  onChange,
  showNames = true,
  excluded,
  onInclude,
  disabled,
}: {
  reads: SampleRead[];
  showNames?: boolean;
  excluded?: ReadonlySet<string>;
  onInclude?: (id: string, checked: boolean) => void;
  disabled?: boolean;
  labels: Record<string, string>;
  onChange: (labels: Record<string, string>) => void;
}) {
  const listId = useId();
  const names = new Set(
    reads.map((read) => (labels[read.id] ?? read.sample?.label ?? '').trim()).filter(Boolean)
  );
  return (
    <fieldset disabled={disabled} className="space-y-2 text-xs">
      {showNames && (
        <legend className="mb-1 text-fg-muted">
          Use the same sample name for reads that belong together.
        </legend>
      )}
      {reads.map((read) => (
        <div key={read.id} className={showNames ? 'grid grid-cols-2 items-center gap-2' : ''}>
          <label className="flex items-center gap-2 min-w-0">
            {onInclude && (
              <input
                type="checkbox"
                checked={!excluded?.has(read.id)}
                onChange={(event) => onInclude(read.id, event.target.checked)}
              />
            )}
            <span className="truncate" title={read.label}>
              {read.label}
            </span>
          </label>
          {showNames && (
            <input
              disabled={excluded?.has(read.id)}
              aria-label={`Sample for ${read.label}`}
              list={listId}
              maxLength={256}
              className="min-w-0 rounded bg-bg-subtle px-2 py-1 text-fg"
              placeholder="Separate sample"
              value={labels[read.id] ?? read.sample?.label ?? ''}
              onChange={(event) => onChange({ ...labels, [read.id]: event.target.value })}
            />
          )}
        </div>
      ))}
      <datalist id={listId}>
        {[...names].map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
    </fieldset>
  );
}
