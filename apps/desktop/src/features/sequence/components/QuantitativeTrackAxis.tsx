import { SCIENTIFIC_COLOR_PALETTES } from '@waypoint/sequence-utils';
import {
  isSignedQuantitativeRange,
  normalizeQuantitativeTrackPresentation,
  resolveQuantitativeDisplayRange,
  type QuantitativeColorPalette,
  type QuantitativeScaleMode,
  type QuantitativeScaleTransform,
  type QuantitativeSourceSummaryV1,
  type QuantitativeTrackPresentationV1,
} from '@waypoint/genome-data';

export interface QuantitativeAxisRange {
  readonly min: number;
  readonly max: number;
  readonly transform: QuantitativeScaleTransform;
}

export interface QuantitativeAxisTick {
  readonly value: number;
  readonly position: number;
  readonly label: string;
}

interface QuantitativeRendererRangeDiagnostics {
  readonly displayMin?: unknown;
  readonly displayMax?: unknown;
  readonly scaleTransform?: unknown;
  readonly scaleMode?: unknown;
}

export function quantitativeAxisRangeFromDiagnostics(
  diagnostics: object | null | undefined,
  expectedTransform: QuantitativeScaleTransform,
  expectedMode?: QuantitativeScaleMode
): QuantitativeAxisRange | null {
  if (!diagnostics) return null;
  const range = diagnostics as QuantitativeRendererRangeDiagnostics;
  if (range.scaleTransform !== expectedTransform) return null;
  if (expectedMode !== undefined && range.scaleMode !== expectedMode) return null;
  if (
    typeof range.displayMin !== 'number' ||
    !Number.isFinite(range.displayMin) ||
    typeof range.displayMax !== 'number' ||
    !Number.isFinite(range.displayMax) ||
    range.displayMax <= range.displayMin
  ) {
    return null;
  }
  return { min: range.displayMin, max: range.displayMax, transform: expectedTransform };
}

export function quantitativeAxisRangeFromPresentation(
  presentationValue: QuantitativeTrackPresentationV1 | undefined,
  summary: QuantitativeSourceSummaryV1 | undefined
): QuantitativeAxisRange | null {
  const presentation = normalizeQuantitativeTrackPresentation(presentationValue);
  if (presentation.scale.mode === 'visible-window') return null;
  if (
    (presentation.scale.mode === 'robust-global' ||
      presentation.scale.mode === 'full-global' ||
      presentation.scale.mode === 'symmetric-zero') &&
    !summary
  ) {
    return null;
  }
  try {
    const range = resolveQuantitativeDisplayRange({
      presentation,
      sourceSummary: summary,
      visibleValues: [],
    });
    return { min: range.rawMin, max: range.rawMax, transform: range.transform };
  } catch {
    return null;
  }
}

export function buildQuantitativeAxisTicks(
  range: QuantitativeAxisRange
): ReadonlyArray<QuantitativeAxisTick> {
  const displayMin = transformValue(range.min, range.transform);
  const displayMax = transformValue(range.max, range.transform);
  if (!Number.isFinite(displayMin) || !Number.isFinite(displayMax) || displayMax <= displayMin) {
    return [];
  }

  const values =
    range.transform === 'log1p'
      ? buildLogarithmicTickValues(range.min, range.max)
      : buildLinearTickValues(range.min, range.max);

  return values
    .map((value) => {
      const displayValue = transformValue(value, range.transform);
      const position = (displayMax - displayValue) / (displayMax - displayMin);
      return { value, position, label: formatQuantitativeAxisValue(value) };
    })
    .filter((tick) => Number.isFinite(tick.position) && tick.position > 0 && tick.position < 1)
    .sort((left, right) => left.position - right.position);
}

export function QuantitativeTrackAxis({
  trackId,
  label,
  range,
  showZeroBaseline = true,
}: {
  trackId: string;
  label: string;
  range: QuantitativeAxisRange;
  showZeroBaseline?: boolean;
}) {
  const ticks = buildQuantitativeAxisTicks(range);
  const signed = isSignedQuantitativeRange(range.min, range.max);
  if (ticks.length === 0 && !signed) return null;
  const accessibleTransform = range.transform === 'log1p' ? 'Logarithmic' : 'Linear';
  const zeroPosition =
    signed && range.max > range.min ? range.max / (range.max - range.min) : null;

  return (
    <div
      data-testid={`quantitative-y-axis-${trackId}`}
      data-scale-transform={range.transform}
      data-tick-count={ticks.length}
      data-signed={signed ? 'true' : undefined}
      role="img"
      aria-label={`${accessibleTransform} y-axis for ${label}: ${formatQuantitativeAxisValue(range.min)} to ${formatQuantitativeAxisValue(range.max)}`}
      className="pointer-events-none absolute bottom-0 left-0 right-0 top-0 z-10 select-none"
    >
      {signed && showZeroBaseline && zeroPosition !== null ? (
        <span
          aria-hidden
          data-testid={`quantitative-zero-baseline-${trackId}`}
          style={{ top: `calc(2px + (100% - 4px) * ${zeroPosition})` }}
          className="absolute inset-x-0 h-px bg-fg-subtle/35"
        />
      ) : null}
      <div aria-hidden className="absolute bottom-0 left-0 top-0 w-2">
        <span
          data-testid="quantitative-y-axis-spine"
          className="absolute inset-y-0 left-0 w-px bg-fg-subtle/60"
        />
        {ticks.map((tick) => (
          <span
            key={tick.value}
            data-testid="quantitative-y-axis-tick"
            data-axis-tick-position={tick.position}
            data-axis-tick-value={tick.value}
            style={{ top: `${tick.position * 100}%` }}
            className="absolute left-0 h-px w-1 bg-fg-subtle/60"
          />
        ))}
      </div>
      {signed ? (
        <div
          aria-hidden
          data-testid={`quantitative-signed-labels-${trackId}`}
          className="absolute bottom-0 left-1.5 top-0 text-xs font-medium leading-none tabular-nums text-fg-muted"
        >
          <span className="absolute left-0 top-0.5 rounded bg-bg/85 px-0.5">
            +{formatQuantitativeAxisValue(range.max)}
          </span>
          {zeroPosition !== null ? (
            <span
              style={{ top: `calc(2px + (100% - 4px) * ${zeroPosition})` }}
              className="absolute left-0 -translate-y-1/2 rounded bg-bg/85 px-0.5 text-fg-subtle"
            >
              0
            </span>
          ) : null}
          <span className="absolute bottom-0.5 left-0 rounded bg-bg/85 px-0.5">
            {formatQuantitativeAxisValue(range.min)}
          </span>
        </div>
      ) : null}
    </div>
  );
}

export function QuantitativeColorLegend({
  trackId,
  label,
  range,
  palette = 'viridis',
}: {
  trackId: string;
  label: string;
  range: QuantitativeAxisRange;
  palette?: QuantitativeColorPalette;
}) {
  const colors = SCIENTIFIC_COLOR_PALETTES[palette].colors;
  return (
    <div
      data-testid={`quantitative-color-scale-${trackId}`}
      data-scale-transform={range.transform}
      role="img"
      aria-label={`Color scale for ${label}: ${formatQuantitativeAxisValue(range.min)} to ${formatQuantitativeAxisValue(range.max)}`}
      className="pointer-events-none absolute bottom-0 left-0 top-0 z-10 w-10 select-none text-[9px] leading-none text-fg-muted"
    >
      <div
        aria-hidden
        className="absolute inset-y-0 left-0 w-1.5 border border-bg/40"
        style={{ background: `linear-gradient(to top, ${colors.join(', ')})` }}
      />
      <span aria-hidden className="absolute left-2 top-0 rounded bg-bg/90 px-0.5">
        {formatQuantitativeAxisValue(range.max)}
      </span>
      <span aria-hidden className="absolute bottom-0 left-2 rounded bg-bg/90 px-0.5">
        {formatQuantitativeAxisValue(range.min)}
      </span>
    </div>
  );
}

function transformValue(value: number, transform: QuantitativeScaleTransform): number {
  return transform === 'log1p' ? Math.log1p(value) : value;
}

function buildLinearTickValues(min: number, max: number): number[] {
  const step = niceTickStep((max - min) / 5);
  if (!Number.isFinite(step) || step <= 0) return [];

  const epsilon = rangeEpsilon(min, max);
  const first = Math.ceil((min + epsilon) / step) * step;
  const values: number[] = [];
  for (let value = first; value < max - epsilon; value += step) {
    values.push(normalizeTickValue(value));
  }
  return values;
}

function niceTickStep(approximateStep: number): number {
  if (!Number.isFinite(approximateStep) || approximateStep <= 0) return Number.NaN;
  const power = 10 ** Math.floor(Math.log10(approximateStep));
  const error = approximateStep / power;
  const factor =
    error >= Math.sqrt(50) ? 10 : error >= Math.sqrt(10) ? 5 : error >= Math.sqrt(2) ? 2 : 1;
  return factor * power;
}

function buildLogarithmicTickValues(min: number, max: number): number[] {
  if (max <= 0) return [];

  const lowerBound = min > 0 ? min : max / 100;
  const firstExponent = Math.floor(Math.log10(lowerBound));
  const lastExponent = Math.ceil(Math.log10(max));
  const epsilon = rangeEpsilon(min, max);
  const values: number[] = [];

  for (let exponent = firstExponent; exponent <= lastExponent; exponent += 1) {
    const power = 10 ** exponent;
    for (const multiplier of [1, 2, 5]) {
      const value = normalizeTickValue(multiplier * power);
      if (value >= lowerBound - epsilon && value > min + epsilon && value < max - epsilon) {
        values.push(value);
      }
    }
  }

  return values;
}

function rangeEpsilon(min: number, max: number): number {
  return Math.max(
    Math.abs(max - min) * 1e-12,
    Number.EPSILON * Math.max(Math.abs(min), Math.abs(max), 1)
  );
}

function normalizeTickValue(value: number): number {
  return Number(value.toPrecision(12));
}

function formatQuantitativeAxisValue(value: number): string {
  if (Object.is(value, -0) || Math.abs(value) < 1e-12) return '0';
  const magnitude = Math.abs(value);
  if (magnitude >= 1_000_000 || magnitude < 0.001) return value.toExponential(2);
  if (magnitude >= 1_000) {
    return value.toLocaleString(undefined, { maximumFractionDigits: 0 });
  }
  return value.toLocaleString(undefined, { maximumSignificantDigits: 3 });
}
