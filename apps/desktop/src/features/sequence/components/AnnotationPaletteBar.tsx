import { memo, useEffect, useId, useRef, useState } from 'react';
import {
  MenuCaret,
  MenuNativeSelect,
  MenuRow,
  MenuSectionLabel,
  MenuSeparator,
  MenuSurface,
} from '@waypoint/ui-components';
import { ANNOTATION_COLOR_PALETTES } from '@waypoint/sequence-utils';
import { Button, Checkbox, UI_POPOVER_LAYER } from '../../../components/ui';
import { usePresentationListener } from '../../../presentation/PresentationSurface';
import type {
  SequenceDataLayerTrackControls,
  SequenceDataLayerTrackRow,
} from '../data-layers/useSequenceDataLayers';
import {
  activeAnnotationColorRow,
  effectiveRowValueKind,
  eligibleAnnotationColorRows,
  formatScaleNumber,
  normalizeColorInputHex,
  reverseNumericPalette,
  rowCategories,
  scaleKindLabel,
} from '../data-layers/data-layer-palette';
import {
  CategoricalDotsSvg,
  CategoricalPaletteEditor,
  DivergingMidpointField,
  GradientBarSvg,
  NumericScaleModeToggle,
  ScientificPaletteSwatches,
} from '../data-layers/DataLayerPaletteControls';

const MAX_INLINE_CATEGORIES = 5;

function TriggerSwatchIcon({ row }: { readonly row: SequenceDataLayerTrackRow | null }) {
  if (!row) {
    return (
      <svg width="12" height="10" viewBox="0 0 12 10" aria-hidden="true" className="shrink-0">
        <circle cx="3" cy="5" r="2" fill="currentColor" fillOpacity="0.45" />
        <circle cx="9" cy="5" r="2" fill="currentColor" fillOpacity="0.25" />
      </svg>
    );
  }
  const scale = row.presentation.style.colorScale;
  if (scale.kind === 'categorical') {
    const categories = rowCategories(row);
    const colors =
      categories.length > 0
        ? categories
            .slice(0, 3)
            .map((category) => normalizeColorInputHex(scale.colors[category], scale.missingColor))
        : ANNOTATION_COLOR_PALETTES[0]!.colors.slice(0, 3);
    return <CategoricalDotsSvg colors={colors} size={6} />;
  }
  return (
    <GradientBarSvg
      colors={scale.colors}
      width={18}
      height={8}
      showMidpointTick={scale.kind === 'diverging'}
    />
  );
}

function InlineLegend({ row }: { readonly row: SequenceDataLayerTrackRow }) {
  const scale = row.presentation.style.colorScale;
  const unitSuffix = row.unit ? ` ${row.unit}` : '';
  if (scale.kind === 'continuous') {
    const prefix = scale.transform === 'log10' ? 'log10 ' : '';
    return (
      <div
        data-testid="annotation-palette-legend"
        className="flex min-w-0 items-center gap-2 text-xs text-fg-muted"
      >
        <GradientBarSvg colors={scale.colors} width={64} height={8} />
        <span className="truncate tabular-nums">
          {prefix}
          {formatScaleNumber(scale.domain[0])} – {formatScaleNumber(scale.domain[1])}
          {unitSuffix}
        </span>
      </div>
    );
  }
  if (scale.kind === 'diverging') {
    return (
      <div
        data-testid="annotation-palette-legend"
        className="flex min-w-0 items-center gap-2 text-xs text-fg-muted"
      >
        <GradientBarSvg colors={scale.colors} width={72} height={10} showMidpointTick />
        <span className="truncate tabular-nums">
          {formatScaleNumber(scale.domain[0])} · {formatScaleNumber(scale.midpoint)} ·{' '}
          {formatScaleNumber(scale.domain[1])}
          {unitSuffix}
        </span>
      </div>
    );
  }
  const categories = rowCategories(row);
  const shown = categories.slice(0, MAX_INLINE_CATEGORIES);
  const overflow = categories.length - shown.length;
  return (
    <div
      data-testid="annotation-palette-legend"
      className="flex min-w-0 flex-1 items-center gap-x-2.5 overflow-hidden text-xs text-fg"
    >
      {shown.map((category) => {
        const color = normalizeColorInputHex(scale.colors[category], scale.missingColor);
        return (
          <span key={category} className="inline-flex min-w-0 shrink-0 items-center gap-1">
            <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden="true" className="shrink-0">
              <rect x="0.5" y="0.5" width="7" height="7" rx="1.5" fill={color} />
            </svg>
            <span className="max-w-28 truncate">{category}</span>
          </span>
        );
      })}
      {overflow > 0 ? <span className="shrink-0 text-xs text-fg-subtle">+{overflow}</span> : null}
    </div>
  );
}

export const AnnotationPaletteBar = memo(function AnnotationPaletteBar({
  controls,
}: {
  readonly controls?: SequenceDataLayerTrackControls;
}) {
  const presentationEvents = usePresentationListener();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const popoverId = useId();
  const eligibleRows = eligibleAnnotationColorRows(controls);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', handlePointerDown);
    presentationEvents.add(document, 'keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      presentationEvents.remove(document, 'keydown', handleKeyDown);
    };
  }, [open, presentationEvents]);

  if (!controls || eligibleRows.length === 0) return null;

  const activeRow = activeAnnotationColorRow(controls);
  const activeValueKind = activeRow ? effectiveRowValueKind(activeRow) : null;

  const handleReset = () => {
    for (const row of controls.rows) {
      if (row.visible && row.presentation.annotationColors) {
        controls.onPresentationChange(row.id, {
          ...row.presentation,
          annotationColors: false,
        });
      }
    }
  };

  const handleSelectLayer = (target: SequenceDataLayerTrackRow) => {
    for (const other of controls.rows) {
      if (other.id !== target.id && other.presentation.annotationColors) {
        controls.onPresentationChange(other.id, {
          ...other.presentation,
          annotationColors: false,
        });
      }
    }
    controls.onVisibilityChange(target.id, true);
    controls.onPresentationChange(target.id, {
      ...target.presentation,
      annotationColors: true,
      ...(target.presentation.style.geometry === 'matrix'
        ? { style: { ...target.presentation.style, geometry: 'bars' } }
        : {}),
    });
  };

  return (
    <div
      ref={rootRef}
      data-testid="annotation-palette-bar"
      className="relative z-30 flex h-8 shrink-0 flex-nowrap items-center gap-2 border-b border-border bg-bg-subtle px-3 text-xs text-fg-muted"
    >
      <div className="relative flex min-w-0 shrink items-center">
        <Button
          variant="appbar"
          data-testid="annotation-palette-trigger"
          aria-expanded={open}
          aria-haspopup="dialog"
          aria-controls={open ? popoverId : undefined}
          onClick={() => setOpen((current) => !current)}
        >
          <TriggerSwatchIcon row={activeRow} />
          <span className="max-w-44 truncate">
            {activeRow ? (
              <>
                Colored by: <span className="font-medium text-fg">{activeRow.label}</span>
              </>
            ) : (
              'Annotations: Default colors'
            )}
          </span>
          <MenuCaret direction={open ? 'up' : 'down'} />
        </Button>

        {open ? (
          <div onWheel={(event) => event.stopPropagation()}>
            <MenuSurface
              id={popoverId}
              role="dialog"
              aria-label="Annotation coloring palette"
              data-testid="annotation-palette-popover"
              content="form"
              density="compact"
              selection
              layout={{
                position: 'absolute',
                left: 0,
                top: 'calc(100% + 4px)',
                width: 344,
                maxWidth: 'calc(100vw - 24px)',
                maxHeight: 'min(70vh, 460px)',
                overflowY: 'auto',
                zIndex: UI_POPOVER_LAYER,
              }}
            >
              <div className="flex flex-col gap-2">
                <div className="flex flex-col gap-0.5">
                  <MenuSectionLabel>Saved colorings</MenuSectionLabel>
                  {eligibleRows.map((row) => {
                    const selected = activeRow?.id === row.id;
                    return (
                      <MenuRow
                        key={row.id}
                        role="menuitemradio"
                        aria-checked={selected}
                        selected={selected}
                        data-testid={`annotation-palette-layer-${row.id}`}
                        onClick={() => handleSelectLayer(row)}
                      >
                        <span className="flex min-w-0 items-center justify-between gap-2">
                          <span className="truncate font-medium">{row.label}</span>
                          <span className="shrink-0 rounded bg-bg-muted px-1.5 py-0.5 text-xs text-fg-muted">
                            {scaleKindLabel(row.presentation.style.colorScale.kind)}
                          </span>
                        </span>
                      </MenuRow>
                    );
                  })}
                  <MenuRow
                    role="menuitemradio"
                    aria-checked={activeRow === null}
                    selected={activeRow === null}
                    data-testid="annotation-palette-default"
                    onClick={handleReset}
                  >
                    Default colors (no overlay)
                  </MenuRow>
                </div>

                {activeRow ? (
                  <>
                    <MenuSeparator />
                    <div className="flex flex-col gap-2">
                      <MenuSectionLabel>Palette</MenuSectionLabel>
                      {activeValueKind === 'categorical' ||
                      activeRow.presentation.style.colorScale.kind === 'categorical' ? (
                        <CategoricalPaletteEditor
                          row={activeRow}
                          testIdPrefix="annotation-palette"
                          onPresentationChange={(next) =>
                            controls.onPresentationChange(activeRow.id, next)
                          }
                        />
                      ) : (
                        <>
                          <div className="flex items-center gap-2">
                            <div className="min-w-0 flex-1">
                              <NumericScaleModeToggle
                                row={activeRow}
                                testIdPrefix="annotation-palette-scale-mode"
                                onPresentationChange={(next) =>
                                  controls.onPresentationChange(activeRow.id, next)
                                }
                              />
                            </div>
                            <Button
                              variant="toolbar"
                              data-testid="annotation-palette-flip"
                              title="Reverse palette direction"
                              onClick={() => {
                                const flipped = reverseNumericPalette(activeRow.presentation);
                                if (flipped) controls.onPresentationChange(activeRow.id, flipped);
                              }}
                            >
                              Flip
                            </Button>
                          </div>
                          <ScientificPaletteSwatches
                            presentation={activeRow.presentation}
                            onPresentationChange={(next) =>
                              controls.onPresentationChange(activeRow.id, next)
                            }
                          />
                          <DivergingMidpointField
                            presentation={activeRow.presentation}
                            ariaLabel="Diverging midpoint"
                            testId="annotation-palette-midpoint"
                            onPresentationChange={(next) =>
                              controls.onPresentationChange(activeRow.id, next)
                            }
                          />
                        </>
                      )}
                    </div>

                    <MenuSeparator />
                    <div className="flex flex-col gap-2">
                      {activeRow.samples.length > 1 ? (
                        <label className="flex items-center justify-between gap-2 text-xs text-fg-muted">
                          <span className="shrink-0">Sample</span>
                          <span className="min-w-0 flex-1">
                            <MenuNativeSelect
                              density="compact"
                              aria-label="Active layer sample"
                              data-testid="annotation-palette-sample"
                              value={activeRow.presentation.sampleId}
                              onChange={(event) =>
                                controls.onPresentationChange(activeRow.id, {
                                  ...activeRow.presentation,
                                  sampleId: event.target.value,
                                })
                              }
                            >
                              {activeRow.samples.map((sample) => (
                                <option key={sample.id} value={sample.id}>
                                  {sample.label}
                                </option>
                              ))}
                            </MenuNativeSelect>
                          </span>
                        </label>
                      ) : null}
                      <label className="flex items-center gap-2 text-xs text-fg">
                        <Checkbox
                          checked={activeRow.presentation.signalVisible}
                          aria-label="Signal track"
                          data-testid="annotation-palette-signal-visible"
                          onChange={(event) =>
                            controls.onPresentationChange(activeRow.id, {
                              ...activeRow.presentation,
                              signalVisible: event.target.checked,
                            })
                          }
                        />
                        <span>Signal track</span>
                      </label>
                    </div>
                  </>
                ) : null}
              </div>
            </MenuSurface>
          </div>
        ) : null}
      </div>

      {activeRow ? <InlineLegend row={activeRow} /> : null}

      {activeRow ? (
        <div className="ml-auto flex shrink-0 items-center">
          <Button
            variant="toolbar"
            data-testid="annotation-palette-reset"
            title="Return annotations to default colors without deleting saved layers"
            onClick={() => {
              handleReset();
              setOpen(false);
            }}
          >
            Reset
          </Button>
        </div>
      ) : null}
    </div>
  );
});
