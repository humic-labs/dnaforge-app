import { useRef, type KeyboardEvent } from 'react';

export const TRACK_GROUPING_VARIANTS = [
  { value: 'counts', letter: 'A', name: 'Member count' },
  { value: 'indent', letter: 'B', name: 'Indent' },
  { value: 'headings', letter: 'C', name: 'Section headings' },
  { value: 'owners', letter: 'D', name: 'Owner labels' },
  { value: 'rail', letter: 'E', name: 'Side rail' },
  { value: 'rules', letter: 'F', name: 'Section rules' },
  { value: 'space', letter: 'G', name: 'Whitespace' },
  { value: 'column', letter: 'H', name: 'Owner column' },
  { value: 'hover', letter: 'I', name: 'Hover family' },
  { value: 'tabs', letter: 'J', name: 'Group tabs' },
] as const;

export type GroupingVariant = (typeof TRACK_GROUPING_VARIANTS)[number]['value'];

export function TrackGroupingSwitcher({
  value,
  onChange,
}: {
  value: GroupingVariant;
  onChange: (value: GroupingVariant) => void;
}) {
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const selected = TRACK_GROUPING_VARIANTS.find((variant) => variant.value === value)!;

  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const count = TRACK_GROUPING_VARIANTS.length;
    let target: number;
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        target = (index + 1) % count;
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        target = (index + count - 1) % count;
        break;
      case 'Home':
        target = 0;
        break;
      case 'End':
        target = count - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
    buttons.current[target]?.focus();
    if (target !== index) onChange(TRACK_GROUPING_VARIANTS[target].value);
  }

  return (
    <div
      role="group"
      aria-label="Track grouping"
      className="flex min-w-0 max-w-full flex-wrap items-center gap-x-2 gap-y-1 text-[11px] leading-none text-fg"
    >
      <span className="font-medium">Grouping</span>
      <div className="flex min-w-0 max-w-full flex-wrap gap-px rounded-md border border-border bg-bg p-px">
        {TRACK_GROUPING_VARIANTS.map(({ value: option, letter, name }, index) => {
          const label = letter + ' · ' + name;
          return (
            <button
              key={option}
              type="button"
              aria-label={label}
              title={label}
              aria-pressed={option === value}
              tabIndex={option === value ? 0 : -1}
              ref={(node) => {
                buttons.current[index] = node;
              }}
              onKeyDown={(event) => navigate(event, index)}
              onClick={() => onChange(option)}
              className="size-6 shrink-0 rounded font-medium hover:bg-fg/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent aria-pressed:bg-fg aria-pressed:font-bold aria-pressed:text-bg"
            >
              {letter}
            </button>
          );
        })}
      </div>
      <span className="whitespace-nowrap text-fg-muted">{selected.name}</span>
    </div>
  );
}
