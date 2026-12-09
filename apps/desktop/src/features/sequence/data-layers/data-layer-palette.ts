import {
  ANNOTATION_COLOR_PALETTES,
  DIVERGING_COLOR_SCHEME_IDS,
  SCIENTIFIC_COLOR_PALETTES,
  buildCategoricalColorMap,
  isDivergingColorSchemeId,
  type AnnotatedSequence,
} from '@waypoint/sequence-utils';
import type { SequenceDataLayerPresentation } from '../../../shared/sequence-data-layer';
import { getActiveDataColorScheme } from './data-color-scheme-store';
import type {
  SequenceDataLayerTrackControls,
  SequenceDataLayerTrackRow,
} from './useSequenceDataLayers';

export type ScientificPaletteKey = keyof typeof SCIENTIFIC_COLOR_PALETTES;

const SEQUENTIAL_PALETTE_KEYS: readonly ScientificPaletteKey[] = ['ocean', 'viridis', 'cividis'];

export function isDivergingPaletteKey(key: ScientificPaletteKey | undefined): boolean {
  return key !== undefined && isDivergingColorSchemeId(key);
}

export function orderedScientificPaletteKeys(
  scaleKind: 'continuous' | 'diverging'
): readonly ScientificPaletteKey[] {
  return scaleKind === 'diverging'
    ? [...DIVERGING_COLOR_SCHEME_IDS, ...SEQUENTIAL_PALETTE_KEYS]
    : [...SEQUENTIAL_PALETTE_KEYS, ...DIVERGING_COLOR_SCHEME_IDS];
}

const HEX_COLOR = /^#[0-9a-f]{6}$/iu;

export function eligibleAnnotationColorRows(
  controls?: SequenceDataLayerTrackControls
): readonly SequenceDataLayerTrackRow[] {
  if (!controls || controls.annotationColorsSupported === false) return [];
  return controls.rows.filter((row) => !row.unavailable && row.annotationColorsSupported !== false);
}

export function activeAnnotationColorRow(
  controls?: SequenceDataLayerTrackControls
): SequenceDataLayerTrackRow | null {
  const active = eligibleAnnotationColorRows(controls).filter(
    (row) =>
      row.visible &&
      row.presentation.annotationColors &&
      row.presentation.style.geometry !== 'matrix'
  );
  if (controls?.activeAnnotationLayerId) {
    const matched = active.find((row) => row.id === controls.activeAnnotationLayerId);
    if (matched) return matched;
  }
  return active.at(-1) ?? null;
}

export function selectAnnotationColorLayer(
  controls: SequenceDataLayerTrackControls,
  target: SequenceDataLayerTrackRow
): void {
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
}

export function resetAnnotationColorLayers(controls: SequenceDataLayerTrackControls): void {
  for (const row of controls.rows) {
    if (row.visible && row.presentation.annotationColors) {
      controls.onPresentationChange(row.id, {
        ...row.presentation,
        annotationColors: false,
      });
    }
  }
}

export function effectiveRowValueKind(row: SequenceDataLayerTrackRow): 'numeric' | 'categorical' {
  if (row.valueKind) return row.valueKind;
  return row.presentation.style.colorScale.kind === 'categorical' ? 'categorical' : 'numeric';
}

export function rowCategories(row: SequenceDataLayerTrackRow): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const category of row.categories ?? []) {
    if (category.length > 0 && !seen.has(category)) {
      seen.add(category);
      ordered.push(category);
    }
  }
  if (row.presentation.style.colorScale.kind === 'categorical') {
    for (const category of Object.keys(row.presentation.style.colorScale.colors)) {
      if (category.length > 0 && !seen.has(category)) {
        seen.add(category);
        ordered.push(category);
      }
    }
  }
  return ordered;
}

export function matchingScientificPaletteKey(
  colors: readonly string[]
): ScientificPaletteKey | undefined {
  const keys = Object.keys(SCIENTIFIC_COLOR_PALETTES) as ScientificPaletteKey[];
  return keys.find((key) => {
    const candidate = SCIENTIFIC_COLOR_PALETTES[key].colors;
    return (
      candidate.length === colors.length &&
      candidate.every((color, index) => color.toLowerCase() === colors[index]?.toLowerCase())
    );
  });
}

export function matchingCategoricalPaletteIndex(
  categories: readonly string[],
  colors: Readonly<Record<string, string>>
): number | undefined {
  if (categories.length === 0) return undefined;
  for (let index = 0; index < ANNOTATION_COLOR_PALETTES.length; index += 1) {
    const expected = buildCategoricalColorMap(categories, index);
    if (
      categories.every(
        (category) => colors[category]?.toLowerCase() === expected[category]?.toLowerCase()
      )
    ) {
      return index;
    }
  }
  return undefined;
}

export function numericBoundsForRow(row: SequenceDataLayerTrackRow): [number, number] {
  const scale = row.presentation.style.colorScale;
  if (
    scale.kind !== 'categorical' &&
    Number.isFinite(scale.domain[0]) &&
    Number.isFinite(scale.domain[1]) &&
    scale.domain[0] < scale.domain[1]
  ) {
    return [scale.domain[0], scale.domain[1]];
  }
  if (
    row.numericRange &&
    Number.isFinite(row.numericRange[0]) &&
    Number.isFinite(row.numericRange[1]) &&
    row.numericRange[0] < row.numericRange[1]
  ) {
    return [row.numericRange[0], row.numericRange[1]];
  }
  if (row.numericRange && Number.isFinite(row.numericRange[0])) {
    return [row.numericRange[0] - 1, row.numericRange[0] + 1];
  }
  return [0, 1];
}

export function defaultDivergingMidpoint(domain: readonly [number, number]): number {
  const [low, high] = domain;
  if (low < 0 && high > 0) return 0;
  return (low + high) / 2;
}

export function switchNumericScaleKind(
  row: SequenceDataLayerTrackRow,
  targetKind: 'continuous' | 'diverging'
): SequenceDataLayerPresentation {
  const { presentation } = row;
  const current = presentation.style.colorScale;
  if (current.kind === targetKind) return presentation;
  const domain = numericBoundsForRow(row);
  const quantization =
    current.kind !== 'categorical' && current.quantization !== undefined
      ? { quantization: current.quantization }
      : {};
  if (targetKind === 'diverging') {
    const defaultDiverging = getActiveDataColorScheme();
    return {
      ...presentation,
      style: {
        ...presentation.style,
        colorScale: {
          kind: 'diverging',
          domain,
          midpoint: defaultDivergingMidpoint(domain),
          colors: [...SCIENTIFIC_COLOR_PALETTES[defaultDiverging].colors],
          missingColor: current.missingColor,
          ...quantization,
        },
      },
    };
  }
  const currentKey =
    current.kind === 'diverging' ? matchingScientificPaletteKey(current.colors) : undefined;
  const colors =
    current.kind === 'diverging' && !isDivergingPaletteKey(currentKey) && current.colors.length >= 2
      ? [...current.colors]
      : [...SCIENTIFIC_COLOR_PALETTES.viridis.colors];
  return {
    ...presentation,
    style: {
      ...presentation.style,
      colorScale: {
        kind: 'continuous',
        domain,
        colors,
        missingColor: current.missingColor,
        transform: 'linear',
        ...quantization,
      },
    },
  };
}

export function updateDivergingMidpoint(
  presentation: SequenceDataLayerPresentation,
  midpoint: number
): SequenceDataLayerPresentation | null {
  const scale = presentation.style.colorScale;
  if (scale.kind !== 'diverging' || !Number.isFinite(midpoint)) return null;
  if (midpoint <= scale.domain[0] || midpoint >= scale.domain[1]) return null;
  return {
    ...presentation,
    style: {
      ...presentation.style,
      colorScale: {
        ...scale,
        midpoint,
      },
    },
  };
}

export function updateNumericDomain(
  presentation: SequenceDataLayerPresentation,
  min: number,
  max: number
): SequenceDataLayerPresentation | null {
  const scale = presentation.style.colorScale;
  if (scale.kind === 'categorical') return null;
  if (!Number.isFinite(min) || !Number.isFinite(max) || min >= max) return null;
  if (scale.kind === 'diverging') {
    const midpoint =
      scale.midpoint > min && scale.midpoint < max
        ? scale.midpoint
        : defaultDivergingMidpoint([min, max]);
    return {
      ...presentation,
      style: {
        ...presentation.style,
        colorScale: {
          ...scale,
          domain: [min, max],
          midpoint,
        },
      },
    };
  }
  return {
    ...presentation,
    style: {
      ...presentation.style,
      colorScale: {
        ...scale,
        domain: [min, max],
      },
    },
  };
}

export function isCustomNumericDomain(row: SequenceDataLayerTrackRow): boolean {
  const scale = row.presentation.style.colorScale;
  if (scale.kind === 'categorical' || !row.numericRange) return false;
  const [rawMin, rawMax] = row.numericRange;
  if (!Number.isFinite(rawMin) || !Number.isFinite(rawMax) || rawMin >= rawMax) return false;
  const epsilon = Math.max(1e-6, Math.abs(rawMax - rawMin) * 1e-4);
  return (
    Math.abs(scale.domain[0] - rawMin) > epsilon || Math.abs(scale.domain[1] - rawMax) > epsilon
  );
}

export function resetNumericDomainToData(
  row: SequenceDataLayerTrackRow
): SequenceDataLayerPresentation | null {
  if (!row.numericRange) return null;
  const [rawMin, rawMax] = row.numericRange;
  return updateNumericDomain(row.presentation, rawMin, rawMax);
}

export function applyScientificPalette(
  presentation: SequenceDataLayerPresentation,
  key: ScientificPaletteKey
): SequenceDataLayerPresentation | null {
  const scale = presentation.style.colorScale;
  if (scale.kind === 'categorical') return null;
  return {
    ...presentation,
    style: {
      ...presentation.style,
      colorScale: {
        ...scale,
        colors: [...SCIENTIFIC_COLOR_PALETTES[key].colors],
      },
    },
  };
}

export function reverseNumericPalette(
  presentation: SequenceDataLayerPresentation
): SequenceDataLayerPresentation | null {
  const scale = presentation.style.colorScale;
  if (scale.kind === 'categorical' || scale.colors.length < 2) return null;
  return {
    ...presentation,
    style: {
      ...presentation.style,
      colorScale: {
        ...scale,
        colors: [...scale.colors].reverse(),
      },
    },
  };
}

function resolveAnnotationColorFromMap(
  annotation: AnnotatedSequence['annotations'][number],
  colorsByIdentity: ReadonlyMap<string, string>,
  missingColor?: string
): string | undefined {
  const primary = [
    annotation.canonicalIdentity,
    annotation.sourceId,
    ...(annotation.qualifiers?.locus_tag ?? []),
    ...(annotation.qualifiers?.ID ?? []),
  ];
  for (const identity of primary) {
    if (!identity) continue;
    const matched = colorsByIdentity.get(identity);
    if (matched !== undefined) return matched;
  }
  const fallback = [
    ...(annotation.qualifiers?.gene ?? []),
    ...(annotation.qualifiers?.gene_name ?? []),
    ...(annotation.qualifiers?.Name ?? []),
    ...(annotation.qualifiers?.label ?? []),
  ];
  for (const identity of fallback) {
    if (!identity) continue;
    const matched = colorsByIdentity.get(identity);
    if (matched !== undefined) return matched;
  }
  return missingColor;
}

export function applyAnnotationDataColorsToSequence(
  sequence: AnnotatedSequence,
  colorsByIdentity?: ReadonlyMap<string, string>,
  missingColor?: string
): AnnotatedSequence {
  if (!colorsByIdentity) return sequence;
  let changed = false;
  const annotations = sequence.annotations.map((annotation) => {
    const resolved = resolveAnnotationColorFromMap(annotation, colorsByIdentity, missingColor);
    if (resolved === undefined || resolved === annotation.color) return annotation;
    changed = true;
    return { ...annotation, color: resolved };
  });
  return changed ? { ...sequence, annotations } : sequence;
}

export function applyCategoricalPreset(
  row: SequenceDataLayerTrackRow,
  paletteIndex: number
): SequenceDataLayerPresentation | null {
  const scale = row.presentation.style.colorScale;
  if (scale.kind !== 'categorical') return null;
  const categories = rowCategories(row);
  return {
    ...row.presentation,
    style: {
      ...row.presentation.style,
      colorScale: {
        ...scale,
        colors: buildCategoricalColorMap(categories, paletteIndex),
      },
    },
  };
}

export function updateCategoryColor(
  presentation: SequenceDataLayerPresentation,
  category: string,
  hex: string
): SequenceDataLayerPresentation | null {
  const scale = presentation.style.colorScale;
  if (scale.kind !== 'categorical' || !category || !HEX_COLOR.test(hex)) return null;
  return {
    ...presentation,
    style: {
      ...presentation.style,
      colorScale: {
        ...scale,
        colors: {
          ...scale.colors,
          [category]: hex.toLowerCase(),
        },
      },
    },
  };
}

export function normalizeColorInputHex(color: string | undefined, fallback: string): string {
  if (color && HEX_COLOR.test(color)) return color.toLowerCase();
  return HEX_COLOR.test(fallback) ? fallback.toLowerCase() : '#888888';
}

export function scaleKindLabel(
  kind: SequenceDataLayerPresentation['style']['colorScale']['kind']
): string {
  if (kind === 'diverging') return 'Diverging';
  if (kind === 'categorical') return 'Categorical';
  return 'Continuous';
}

export function formatScaleNumber(value: number): string {
  if (!Number.isFinite(value)) return '0';
  const normalized = Object.is(value, -0) ? 0 : value;
  const abs = Math.abs(normalized);
  if (abs === 0) return '0';
  if (abs >= 10_000 || abs < 0.01) return normalized.toExponential(1);
  if (abs >= 100) return String(Math.round(normalized));
  return String(Number(normalized.toFixed(2)));
}
