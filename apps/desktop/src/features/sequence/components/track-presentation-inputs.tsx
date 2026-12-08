import { MenuSearchInput } from '@waypoint/ui-components';
import { useRef } from 'react';

export const TRACK_SETTING_ROW_CLASS =
  'relative grid min-w-0 grid-cols-[4.25rem_minmax(0,1fr)] items-center gap-2';
const TRACK_SETTING_CONTROL_CLASS =
  'h-7 min-w-0 w-full rounded-md border border-border bg-bg px-2 text-[11px] text-fg shadow-sm outline-none transition-[border-color,box-shadow,background-color] hover:border-fg-subtle/60 focus:border-fg-subtle focus:ring-1 focus:ring-fg-subtle/20';

export function TrackLabelControl({
  trackId,
  value,
  onCommit,
}: {
  trackId: string;
  value: string;
  onCommit: (value: string) => void;
}) {
  return (
    <label className={TRACK_SETTING_ROW_CLASS}>
      <span className="font-medium">Name</span>
      <MenuSearchInput
        key={value}
        type="text"
        defaultValue={value}
        maxLength={200}
        aria-label={`Track name for ${value}`}
        data-testid={`track-label-${trackId}`}
        onBlur={(event) => {
          if (event.target.value !== value) onCommit(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
        }}
      />
    </label>
  );
}

export function NumberSetting({
  label,
  ariaLabel,
  testId,
  value,
  min,
  max,
  step = 1,
  suffix,
  onCommit,
}: {
  label: string;
  ariaLabel: string;
  testId: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  suffix?: string;
  onCommit: (value: number) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const stepValue = (direction: -1 | 1) => {
    const draft = Number(inputRef.current?.value);
    const current = Number.isFinite(draft) ? draft : value;
    const decimalPlaces = Math.min(
      12,
      Math.max(decimalPlacesForStep(current), decimalPlacesForStep(step))
    );
    const next = Math.max(
      min,
      Math.min(max, Number((current + direction * step).toFixed(decimalPlaces)))
    );
    if (inputRef.current) inputRef.current.value = String(next);
    if (next !== value) onCommit(next);
  };
  const settingName = `${ariaLabel.charAt(0).toLowerCase()}${ariaLabel.slice(1)}`;

  return (
    <div className={TRACK_SETTING_ROW_CLASS}>
      <span className="font-medium">{label}</span>
      <span className="relative min-w-0">
        <input
          ref={inputRef}
          key={value}
          type="number"
          defaultValue={value}
          min={min}
          max={max}
          step={step}
          aria-label={ariaLabel}
          data-testid={testId}
          onBlur={(event) => {
            const next = Number(event.target.value);
            if (next !== value) onCommit(next);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur();
          }}
          className={`${TRACK_SETTING_CONTROL_CLASS} [appearance:textfield] text-right tabular-nums [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none ${suffix ? 'pr-12' : 'pr-7'}`}
        />
        {suffix ? (
          <span className="pointer-events-none absolute right-6 top-1/2 -translate-y-1/2 text-[9px] text-fg-subtle">
            {suffix}
          </span>
        ) : null}
        <span className="absolute bottom-px right-px top-px flex w-5 flex-col overflow-hidden rounded-r-[5px] border-l border-border/70 bg-bg-subtle/70">
          <NumberStepButton
            direction="up"
            label={`Increase ${settingName}`}
            disabled={value >= max}
            onStep={() => stepValue(1)}
          />
          <NumberStepButton
            direction="down"
            label={`Decrease ${settingName}`}
            disabled={value <= min}
            onStep={() => stepValue(-1)}
          />
        </span>
      </span>
    </div>
  );
}

function NumberStepButton({
  direction,
  label,
  disabled,
  onStep,
}: {
  direction: 'up' | 'down';
  label: string;
  disabled: boolean;
  onStep: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onPointerDown={(event) => event.preventDefault()}
      onClick={onStep}
      className={`flex min-h-0 flex-1 items-center justify-center text-fg-subtle outline-none transition-colors wp-interactive disabled:pointer-events-none disabled:opacity-25 ${
        direction === 'up' ? 'border-b border-border/60' : ''
      }`}
    >
      <svg aria-hidden viewBox="0 0 10 6" className="h-1.5 w-2.5" fill="none">
        <path
          d={direction === 'up' ? 'm1.5 4.5 3.5-3 3.5 3' : 'm1.5 1.5 3.5 3 3.5-3'}
          stroke="currentColor"
          strokeWidth="1.25"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </button>
  );
}

function decimalPlacesForStep(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const text = String(value).toLowerCase();
  if (!text.includes('e')) return text.split('.')[1]?.length ?? 0;
  const [coefficient, exponentText] = text.split('e');
  const exponent = Number(exponentText);
  const coefficientPlaces = coefficient?.split('.')[1]?.length ?? 0;
  return Math.max(0, coefficientPlaces - exponent);
}
