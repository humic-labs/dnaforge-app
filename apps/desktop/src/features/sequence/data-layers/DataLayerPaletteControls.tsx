import { useEffect, useId, useState } from 'react';
import { MenuSearchInput } from '@waypoint/ui-components';
import { ANNOTATION_COLOR_PALETTES, SCIENTIFIC_COLOR_PALETTES } from '@waypoint/sequence-utils';
import { Button, SegmentedControl, UI_APPBAR_ACTION_CLASS } from '../../../components/ui';
import type { SequenceDataLayerPresentation } from '../../../shared/sequence-data-layer';
import type { SequenceDataLayerTrackRow } from './useSequenceDataLayers';
import {
  applyCategoricalPreset,
  applyScientificPalette,
  formatScaleNumber,
  isCustomNumericDomain,
  isDivergingPaletteKey,
  matchingCategoricalPaletteIndex,
  matchingScientificPaletteKey,
  normalizeColorInputHex,
  orderedScientificPaletteKeys,
  resetNumericDomainToData,
  rowCategories,
  switchNumericScaleKind,
  updateCategoryColor,
  updateDivergingMidpoint,
  updateNumericDomain,
} from './data-layer-palette';

export function GradientBarSvg({
  colors,
  width,
  height,
  showMidpointTick = false,
}: {
  readonly colors: readonly string[];
  readonly width: number;
  readonly height: number;
  readonly showMidpointTick?: boolean;
}) {
  const gradientId = useId();
  const stops = colors.length >= 2 ? colors : ['#64748b', '#cbd5e1'];
  const barY = showMidpointTick ? 1 : 0;
  const barHeight = showMidpointTick ? Math.max(2, height - 2) : height;
  const radius = Math.min(4, barHeight / 2);
  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      aria-hidden="true"
      className="shrink-0"
    >
      <defs>
        <linearGradient id={gradientId} x1="0%" y1="0%" x2="100%" y2="0%">
          {stops.map((color, index) => (
            <stop
              key={`${index}-${color}`}
              offset={`${stops.length === 1 ? 0 : (index / (stops.length - 1)) * 100}%`}
              stopColor={color}
            />
          ))}
        </linearGradient>
      </defs>
      <rect
        x={0}
        y={barY}
        width={width}
        height={barHeight}
        rx={radius}
        fill={`url(#${gradientId})`}
      />
      {showMidpointTick ? (
        <line
          x1={width / 2}
          y1={0}
          x2={width / 2}
          y2={height}
          stroke="currentColor"
          strokeOpacity="0.65"
          strokeWidth="1.25"
        />
      ) : null}
    </svg>
  );
}

export function CategoricalDotsSvg({
  colors,
  size = 8,
}: {
  readonly colors: readonly string[];
  readonly size?: number;
}) {
  const dots = colors.slice(0, 4);
  const gap = 2;
  const width = dots.length * size + Math.max(0, dots.length - 1) * gap;
  return (
    <svg
      width={width}
      height={size}
      viewBox={`0 0 ${width} ${size}`}
      aria-hidden="true"
      className="shrink-0"
    >
      {dots.map((color, index) => (
        <circle
          key={`${index}-${color}`}
          cx={index * (size + gap) + size / 2}
          cy={size / 2}
          r={size / 2 - 0.5}
          fill={color}
        />
      ))}
    </svg>
  );
}

export function NumericScaleModeToggle({
  row,
  onPresentationChange,
  testIdPrefix,
}: {
  readonly row: SequenceDataLayerTrackRow;
  readonly onPresentationChange: (next: SequenceDataLayerPresentation) => void;
  readonly testIdPrefix?: string;
}) {
  const scale = row.presentation.style.colorScale;
  if (scale.kind === 'categorical') return null;
  return (
    <SegmentedControl
      value={scale.kind}
      testIdPrefix={testIdPrefix}
      options={[
        { value: 'continuous', label: 'Continuous' },
        { value: 'diverging', label: 'Diverging' },
      ]}
      onChange={(mode) => {
        if (mode === 'continuous' || mode === 'diverging') {
          onPresentationChange(switchNumericScaleKind(row, mode));
        }
      }}
    />
  );
}

export function ScientificPaletteSwatches({
  presentation,
  onPresentationChange,
  labelSuffix,
}: {
  readonly presentation: SequenceDataLayerPresentation;
  readonly onPresentationChange: (next: SequenceDataLayerPresentation) => void;
  readonly labelSuffix?: string;
}) {
  const scale = presentation.style.colorScale;
  if (scale.kind === 'categorical') return null;
  const selectedKey = matchingScientificPaletteKey(scale.colors);
  const keys = orderedScientificPaletteKeys(scale.kind);
  return (
    <div className="grid grid-cols-2 gap-1">
      {keys.map((key) => {
        const entry = SCIENTIFIC_COLOR_PALETTES[key];
        const selected = selectedKey === key;
        return (
          <Button
            key={key}
            variant="toolbar-color"
            aria-pressed={selected}
            aria-label={
              labelSuffix ? `${entry.name} palette ${labelSuffix}` : `${entry.name} palette`
            }
            title={entry.name}
            onClick={() => {
              const next = applyScientificPalette(presentation, key);
              if (next) onPresentationChange(next);
            }}
          >
            <span className="flex w-full items-center gap-1.5 py-0.5">
              <GradientBarSvg
                colors={entry.colors}
                width={32}
                height={10}
                showMidpointTick={isDivergingPaletteKey(key)}
              />
              <span className="truncate text-xs">{entry.name}</span>
            </span>
          </Button>
        );
      })}
    </div>
  );
}

export function DivergingMidpointField({
  presentation,
  onPresentationChange,
  ariaLabel = 'Diverging midpoint',
  testId,
}: {
  readonly presentation: SequenceDataLayerPresentation;
  readonly onPresentationChange: (next: SequenceDataLayerPresentation) => void;
  readonly ariaLabel?: string;
  readonly testId?: string;
}) {
  const scale = presentation.style.colorScale;
  const committedMidpoint = scale.kind === 'diverging' ? scale.midpoint : 0;
  const [draft, setDraft] = useState(String(committedMidpoint));

  useEffect(() => {
    setDraft(String(committedMidpoint));
  }, [committedMidpoint]);

  if (scale.kind !== 'diverging') return null;
  const parsed = draft.trim() === '' ? NaN : Number(draft);
  const invalid =
    draft.trim() !== '' &&
    (!Number.isFinite(parsed) || parsed <= scale.domain[0] || parsed >= scale.domain[1]);

  const handleChange = (raw: string) => {
    setDraft(raw);
    if (raw.trim() === '') return;
    const numeric = Number(raw);
    const updated = updateDivergingMidpoint(presentation, numeric);
    if (updated) onPresentationChange(updated);
  };

  const handleBlur = () => {
    setDraft(String(committedMidpoint));
  };

  return (
    <div className="flex flex-col gap-1">
      <label className="flex items-center justify-between gap-2 text-xs text-fg-muted">
        <span className="shrink-0">Midpoint</span>
        <span className="w-24">
          <MenuSearchInput
            density="compact"
            type="number"
            step="any"
            aria-label={ariaLabel}
            aria-invalid={invalid || undefined}
            data-testid={testId}
            value={draft}
            onChange={(event) => handleChange(event.target.value)}
            onBlur={handleBlur}
          />
        </span>
      </label>
      {invalid ? (
        <span className="text-xs text-error">
          Enter a value between {formatScaleNumber(scale.domain[0])} and{' '}
          {formatScaleNumber(scale.domain[1])}.
        </span>
      ) : null}
    </div>
  );
}

export function NumericRangeFields({
  row,
  onPresentationChange,
  labelSuffix,
  midpointAriaLabel,
  testIdPrefix,
}: {
  readonly row: SequenceDataLayerTrackRow;
  readonly onPresentationChange: (next: SequenceDataLayerPresentation) => void;
  readonly labelSuffix?: string;
  readonly midpointAriaLabel?: string;
  readonly testIdPrefix?: string;
}) {
  const scale = row.presentation.style.colorScale;
  const committedMin = scale.kind !== 'categorical' ? scale.domain[0] : 0;
  const committedMax = scale.kind !== 'categorical' ? scale.domain[1] : 1;
  const committedMidpoint = scale.kind === 'diverging' ? scale.midpoint : 0;

  const [minDraft, setMinDraft] = useState(String(committedMin));
  const [maxDraft, setMaxDraft] = useState(String(committedMax));
  const [midDraft, setMidDraft] = useState(String(committedMidpoint));

  useEffect(() => {
    setMinDraft(String(committedMin));
  }, [committedMin]);

  useEffect(() => {
    setMaxDraft(String(committedMax));
  }, [committedMax]);

  useEffect(() => {
    setMidDraft(String(committedMidpoint));
  }, [committedMidpoint]);

  if (scale.kind === 'categorical') return null;

  const isDiverging = scale.kind === 'diverging';
  const parsedMin = minDraft.trim() === '' ? NaN : Number(minDraft);
  const parsedMax = maxDraft.trim() === '' ? NaN : Number(maxDraft);
  const parsedMid = midDraft.trim() === '' ? NaN : Number(midDraft);

  const rangeInvalid =
    (minDraft.trim() !== '' && !Number.isFinite(parsedMin)) ||
    (maxDraft.trim() !== '' && !Number.isFinite(parsedMax)) ||
    (minDraft.trim() !== '' &&
      maxDraft.trim() !== '' &&
      Number.isFinite(parsedMin) &&
      Number.isFinite(parsedMax) &&
      parsedMin >= parsedMax);

  const midInvalid =
    isDiverging &&
    midDraft.trim() !== '' &&
    (!Number.isFinite(parsedMid) || parsedMid <= scale.domain[0] || parsedMid >= scale.domain[1]);

  const customDomain = isCustomNumericDomain(row);

  const commitBounds = (nextMinRaw: string, nextMaxRaw: string) => {
    if (nextMinRaw.trim() === '' || nextMaxRaw.trim() === '') return;
    const nextMin = Number(nextMinRaw);
    const nextMax = Number(nextMaxRaw);
    const updated = updateNumericDomain(row.presentation, nextMin, nextMax);
    if (updated) onPresentationChange(updated);
  };

  const handleMidChange = (raw: string) => {
    setMidDraft(raw);
    if (raw.trim() === '') return;
    const numeric = Number(raw);
    const updated = updateDivergingMidpoint(row.presentation, numeric);
    if (updated) onPresentationChange(updated);
  };

  const suffix = labelSuffix ? ` ${labelSuffix}` : '';

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2 text-xs text-fg-muted">
        <span>Range{row.unit ? ` (${row.unit})` : ''}</span>
        {customDomain ? (
          <Button
            variant="toolbar"
            data-testid={testIdPrefix ? `${testIdPrefix}-range-auto` : undefined}
            title="Reset range to full dataset bounds"
            onClick={() => {
              const reset = resetNumericDomainToData(row);
              if (reset) onPresentationChange(reset);
            }}
          >
            Auto
          </Button>
        ) : null}
      </div>
      <div className={`grid gap-1.5 ${isDiverging ? 'grid-cols-3' : 'grid-cols-2'}`}>
        <label className="flex flex-col gap-0.5 text-xs text-fg-muted">
          <span>Min</span>
          <MenuSearchInput
            density="compact"
            type="number"
            step="any"
            aria-label={`Range min${suffix}`}
            aria-invalid={rangeInvalid || undefined}
            data-testid={testIdPrefix ? `${testIdPrefix}-range-min` : undefined}
            value={minDraft}
            onChange={(event) => {
              const raw = event.target.value;
              setMinDraft(raw);
              commitBounds(raw, maxDraft);
            }}
            onBlur={() => setMinDraft(String(committedMin))}
          />
        </label>
        {isDiverging ? (
          <label className="flex flex-col gap-0.5 text-xs text-fg-muted">
            <span>Mid</span>
            <MenuSearchInput
              density="compact"
              type="number"
              step="any"
              aria-label={midpointAriaLabel ?? `Diverging midpoint${suffix}`}
              aria-invalid={midInvalid || undefined}
              data-testid={testIdPrefix ? `${testIdPrefix}-midpoint` : undefined}
              value={midDraft}
              onChange={(event) => handleMidChange(event.target.value)}
              onBlur={() => setMidDraft(String(committedMidpoint))}
            />
          </label>
        ) : null}
        <label className="flex flex-col gap-0.5 text-xs text-fg-muted">
          <span>Max</span>
          <MenuSearchInput
            density="compact"
            type="number"
            step="any"
            aria-label={`Range max${suffix}`}
            aria-invalid={rangeInvalid || undefined}
            data-testid={testIdPrefix ? `${testIdPrefix}-range-max` : undefined}
            value={maxDraft}
            onChange={(event) => {
              const raw = event.target.value;
              setMaxDraft(raw);
              commitBounds(minDraft, raw);
            }}
            onBlur={() => setMaxDraft(String(committedMax))}
          />
        </label>
      </div>
      {rangeInvalid ? (
        <span className="text-xs text-error">Min must be less than Max.</span>
      ) : midInvalid ? (
        <span className="text-xs text-error">
          Enter a midpoint between {formatScaleNumber(scale.domain[0])} and{' '}
          {formatScaleNumber(scale.domain[1])}.
        </span>
      ) : null}
    </div>
  );
}

export function CategoricalPaletteEditor({
  row,
  onPresentationChange,
  labelSuffix,
  showPresetButtons = true,
  testIdPrefix,
}: {
  readonly row: SequenceDataLayerTrackRow;
  readonly onPresentationChange: (next: SequenceDataLayerPresentation) => void;
  readonly labelSuffix?: string;
  readonly showPresetButtons?: boolean;
  readonly testIdPrefix?: string;
}) {
  const scale = row.presentation.style.colorScale;
  if (scale.kind !== 'categorical') return null;
  const categories = rowCategories(row);
  const activePresetIndex = matchingCategoricalPaletteIndex(categories, scale.colors);
  return (
    <div className="flex flex-col gap-2">
      {showPresetButtons ? (
        <div className="grid grid-cols-2 gap-1">
          {ANNOTATION_COLOR_PALETTES.map((preset, index) => (
            <Button
              key={preset.name}
              variant="toolbar-color"
              aria-pressed={activePresetIndex === index}
              aria-label={
                labelSuffix ? `${preset.name} palette ${labelSuffix}` : `${preset.name} palette`
              }
              data-testid={
                testIdPrefix ? `${testIdPrefix}-preset-${preset.name.toLowerCase()}` : undefined
              }
              onClick={() => {
                const next = applyCategoricalPreset(row, index);
                if (next) onPresentationChange(next);
              }}
            >
              <span className="flex w-full items-center gap-1.5 py-0.5">
                <CategoricalDotsSvg colors={preset.colors} size={7} />
                <span className="truncate text-xs">{preset.name}</span>
              </span>
            </Button>
          ))}
        </div>
      ) : null}
      {categories.length > 0 ? (
        <div
          className="flex max-h-40 flex-col gap-1 overflow-y-auto"
          data-testid={testIdPrefix ? `${testIdPrefix}-categories` : undefined}
        >
          {categories.map((category) => {
            const hex = normalizeColorInputHex(scale.colors[category], scale.missingColor);
            return (
              <label
                key={category}
                className="flex items-center justify-between gap-2 rounded px-1 py-0.5 text-xs text-fg"
              >
                <span className="min-w-0 flex-1 truncate">{category}</span>
                <span className="flex shrink-0 items-center gap-1.5">
                  <span className="font-mono text-xs uppercase text-fg-subtle">{hex}</span>
                  <input
                    type="color"
                    value={hex}
                    aria-label={
                      labelSuffix ? `Color for ${category} ${labelSuffix}` : `Color for ${category}`
                    }
                    data-testid={
                      testIdPrefix ? `${testIdPrefix}-category-color-${category}` : undefined
                    }
                    className={UI_APPBAR_ACTION_CLASS}
                    onChange={(event) => {
                      const next = updateCategoryColor(
                        row.presentation,
                        category,
                        event.target.value
                      );
                      if (next) onPresentationChange(next);
                    }}
                  />
                </span>
              </label>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
