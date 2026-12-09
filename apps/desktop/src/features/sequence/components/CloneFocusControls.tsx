import type { SequenceReadView } from '../sequence-track-view';

type Variant = NonNullable<SequenceReadView['sampleComparison']>['variant'];

const modes = [
  { value: 'solo', label: 'Hidden' },
  { value: 'names', label: 'Names' },
  { value: 'consensus', label: 'Consensus' },
] as const;

export function CloneFocusControls({
  variant,
  setVariant,
  onExit,
}: {
  variant: Variant;
  setVariant: (variant: Variant) => void;
  onExit: () => void;
}) {
  return (
    <div className="absolute bottom-2 left-2 z-10 flex max-w-[calc(100%-1rem)] flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-border bg-bg p-1 text-xs text-fg shadow-sm">
      <span className="pl-1 text-fg-subtle">Other clones</span>
      <div
        role="group"
        aria-label="Other clones while focused"
        className="flex items-center gap-px"
      >
        {modes.map(({ value, label }) => (
          <button
            key={value}
            type="button"
            aria-pressed={value === variant}
            className="rounded px-2 py-1 hover:bg-fg/5 aria-pressed:bg-fg/10 aria-pressed:font-semibold"
            onClick={() => setVariant(value)}
          >
            {label}
          </button>
        ))}
      </div>
      <button
        type="button"
        onClick={onExit}
        title="Exit clone focus (Esc)"
        className="border-l border-border px-2 py-1 font-medium hover:underline"
      >
        Exit focus
      </button>
    </div>
  );
}
