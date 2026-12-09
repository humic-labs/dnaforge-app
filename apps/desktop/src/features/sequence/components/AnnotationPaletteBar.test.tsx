import { useState } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ANNOTATION_COLOR_PALETTES,
  SCIENTIFIC_COLOR_PALETTES,
  buildCategoricalColorMap,
  type AnnotatedSequence,
} from '@waypoint/sequence-utils';
import type { SequenceDataLayerPresentation } from '../../../shared/sequence-data-layer';
import type {
  SequenceDataLayerTrackControls,
  SequenceDataLayerTrackRow,
} from '../data-layers/useSequenceDataLayers';
import { applyAnnotationDataColorsToSequence } from '../data-layers/data-layer-palette';
import { AnnotationPaletteBar } from './AnnotationPaletteBar';

afterEach(() => {
  cleanup();
});

function makeContinuousRow(
  overrides: Partial<SequenceDataLayerTrackRow> = {}
): SequenceDataLayerTrackRow {
  return {
    id: 'layer-continuous',
    label: 'Log2 Fold Change',
    visible: true,
    unit: 'log2FC',
    valueKind: 'numeric',
    numericRange: [-3, 5],
    samples: [
      { id: 'condA', label: 'Condition A' },
      { id: 'condB', label: 'Condition B' },
    ],
    unavailable: null,
    annotationColorsSupported: true,
    presentation: {
      sampleId: 'condA',
      annotationColors: true,
      signalVisible: true,
      style: {
        geometry: 'bars',
        colorScale: {
          kind: 'continuous',
          domain: [-3, 5],
          colors: [...SCIENTIFIC_COLOR_PALETTES.viridis.colors],
          missingColor: '#cbd5e1',
          transform: 'linear',
        },
      },
    },
    ...overrides,
  };
}

function makeDivergingRow(
  overrides: Partial<SequenceDataLayerTrackRow> = {}
): SequenceDataLayerTrackRow {
  return {
    id: 'layer-diverging',
    label: 'Differential Expression',
    visible: true,
    unit: 'log2FC',
    valueKind: 'numeric',
    numericRange: [-4, 4],
    samples: [{ id: 'wt', label: 'WT vs KO' }],
    unavailable: null,
    annotationColorsSupported: true,
    presentation: {
      sampleId: 'wt',
      annotationColors: true,
      signalVisible: true,
      style: {
        geometry: 'band',
        colorScale: {
          kind: 'diverging',
          domain: [-4, 4],
          midpoint: 0,
          colors: [...SCIENTIFIC_COLOR_PALETTES.blueGrayRed.colors],
          missingColor: '#cbd5e1',
        },
      },
    },
    ...overrides,
  };
}

function makeCategoricalRow(
  categories: readonly string[] = ['Up', 'Down', 'Unchanged'],
  overrides: Partial<SequenceDataLayerTrackRow> = {}
): SequenceDataLayerTrackRow {
  return {
    id: 'layer-categorical',
    label: 'Regulation Class',
    visible: true,
    unit: 'class',
    valueKind: 'categorical',
    categories,
    samples: [{ id: 'class', label: 'Class' }],
    unavailable: null,
    annotationColorsSupported: true,
    presentation: {
      sampleId: 'class',
      annotationColors: true,
      signalVisible: false,
      style: {
        geometry: 'band',
        colorScale: {
          kind: 'categorical',
          colors: buildCategoricalColorMap(categories, 0),
          missingColor: '#cbd5e1',
        },
      },
    },
    ...overrides,
  };
}

function makeControls(
  rows: readonly SequenceDataLayerTrackRow[],
  overrides: Partial<SequenceDataLayerTrackControls> = {}
): SequenceDataLayerTrackControls {
  return {
    rows,
    errors: [],
    onVisibilityChange: vi.fn(),
    onPresentationChange: vi.fn(),
    ...overrides,
  };
}

function StatefulPaletteBar({
  initialRows,
}: {
  readonly initialRows: readonly SequenceDataLayerTrackRow[];
}) {
  const [rows, setRows] = useState(initialRows);
  const controls: SequenceDataLayerTrackControls = {
    rows,
    errors: [],
    onVisibilityChange: (layerId, visible) => {
      setRows((current) => current.map((row) => (row.id === layerId ? { ...row, visible } : row)));
    },
    onPresentationChange: (layerId, presentation: SequenceDataLayerPresentation) => {
      setRows((current) =>
        current.map((row) => (row.id === layerId ? { ...row, presentation } : row))
      );
    },
  };
  return <AnnotationPaletteBar controls={controls} />;
}

describe('AnnotationPaletteBar', () => {
  it('renders nothing when no eligible annotation-colorable saved layers exist', () => {
    const empty = render(<AnnotationPaletteBar controls={makeControls([])} />);
    expect(empty.container).toBeEmptyDOMElement();
    empty.unmount();

    const noControls = render(<AnnotationPaletteBar />);
    expect(noControls.container).toBeEmptyDOMElement();
    noControls.unmount();

    const unavailable = render(
      <AnnotationPaletteBar
        controls={makeControls([makeContinuousRow({ unavailable: 'Stale layer' })])}
      />
    );
    expect(unavailable.container).toBeEmptyDOMElement();
    unavailable.unmount();

    const unsupportedRow = render(
      <AnnotationPaletteBar
        controls={makeControls([makeContinuousRow({ annotationColorsSupported: false })])}
      />
    );
    expect(unsupportedRow.container).toBeEmptyDOMElement();
    unsupportedRow.unmount();

    const unsupportedControls = render(
      <AnnotationPaletteBar
        controls={makeControls([makeContinuousRow()], { annotationColorsSupported: false })}
      />
    );
    expect(unsupportedControls.container).toBeEmptyDOMElement();
  });

  it('shows default-color state without legend or reset when saved layers are not coloring annotations', () => {
    const row = makeContinuousRow({
      presentation: {
        ...makeContinuousRow().presentation,
        annotationColors: false,
      },
    });
    render(<AnnotationPaletteBar controls={makeControls([row])} />);
    expect(screen.getByTestId('annotation-palette-trigger')).toHaveTextContent(
      'Annotations: Default colors'
    );
    expect(screen.queryByTestId('annotation-palette-legend')).toBeNull();
    expect(screen.queryByTestId('annotation-palette-reset')).toBeNull();
  });

  it('renders continuous legend, log10 prefix, scientific palette switch, and diverging mode switch', () => {
    const base = makeContinuousRow();
    const controls = makeControls([base]);
    const { rerender } = render(<AnnotationPaletteBar controls={controls} />);

    expect(screen.getByTestId('annotation-palette-trigger')).toHaveTextContent(
      'Colored by: Log2 Fold Change'
    );
    expect(screen.getByTestId('annotation-palette-legend')).toHaveTextContent('-3 – 5 log2FC');

    fireEvent.click(screen.getByTestId('annotation-palette-trigger'));
    const popover = screen.getByTestId('annotation-palette-popover');
    fireEvent.click(within(popover).getByRole('button', { name: 'Cividis palette' }));
    expect(controls.onPresentationChange).toHaveBeenLastCalledWith('layer-continuous', {
      ...base.presentation,
      style: {
        ...base.presentation.style,
        colorScale: {
          ...base.presentation.style.colorScale,
          colors: [...SCIENTIFIC_COLOR_PALETTES.cividis.colors],
        },
      },
    });

    fireEvent.click(screen.getByTestId('annotation-palette-scale-mode-diverging'));
    expect(controls.onPresentationChange).toHaveBeenLastCalledWith('layer-continuous', {
      ...base.presentation,
      style: {
        ...base.presentation.style,
        colorScale: {
          kind: 'diverging',
          domain: [-3, 5],
          midpoint: 0,
          colors: [...SCIENTIFIC_COLOR_PALETTES.blueGrayRed.colors],
          missingColor: '#cbd5e1',
        },
      },
    });

    const logRow = makeContinuousRow({
      numericRange: [1, 1000],
      presentation: {
        ...base.presentation,
        style: {
          geometry: 'bars',
          colorScale: {
            kind: 'continuous',
            domain: [1, 1000],
            colors: [...SCIENTIFIC_COLOR_PALETTES.ocean.colors],
            missingColor: '#cbd5e1',
            transform: 'log10',
          },
        },
      },
    });
    const logControls = makeControls([logRow]);
    rerender(<AnnotationPaletteBar controls={logControls} />);
    expect(screen.getByTestId('annotation-palette-legend')).toHaveTextContent(
      'log10 1 – 1000 log2FC'
    );
    fireEvent.click(screen.getByTestId('annotation-palette-scale-mode-diverging'));
    expect(logControls.onPresentationChange).toHaveBeenLastCalledWith('layer-continuous', {
      ...logRow.presentation,
      style: {
        ...logRow.presentation.style,
        colorScale: {
          kind: 'diverging',
          domain: [1, 1000],
          midpoint: 500.5,
          colors: [...SCIENTIFIC_COLOR_PALETTES.blueGrayRed.colors],
          missingColor: '#cbd5e1',
        },
      },
    });
  });

  it('renders diverging legend with center tick and commits valid midpoint edits while rejecting out-of-range values', () => {
    const row = makeDivergingRow();
    const controls = makeControls([row]);
    render(<AnnotationPaletteBar controls={controls} />);

    const legend = screen.getByTestId('annotation-palette-legend');
    expect(legend).toHaveTextContent('-4 · 0 · 4 log2FC');
    expect(legend.querySelector('line')).not.toBeNull();

    fireEvent.click(screen.getByTestId('annotation-palette-trigger'));
    const midpointInput = screen.getByLabelText('Diverging midpoint');
    expect(midpointInput).toHaveValue(0);

    fireEvent.change(midpointInput, { target: { value: '1.5' } });
    expect(controls.onPresentationChange).toHaveBeenLastCalledWith('layer-diverging', {
      ...row.presentation,
      style: {
        ...row.presentation.style,
        colorScale: {
          ...row.presentation.style.colorScale,
          midpoint: 1.5,
        },
      },
    });

    const callsBeforeInvalid = (controls.onPresentationChange as ReturnType<typeof vi.fn>).mock
      .calls.length;
    fireEvent.change(midpointInput, { target: { value: '10' } });
    expect(controls.onPresentationChange).toHaveBeenCalledTimes(callsBeforeInvalid);
    expect(midpointInput).toHaveAttribute('aria-invalid', 'true');

    fireEvent.click(screen.getByTestId('annotation-palette-flip'));
    expect(controls.onPresentationChange).toHaveBeenLastCalledWith('layer-diverging', {
      ...row.presentation,
      style: {
        ...row.presentation.style,
        colorScale: {
          ...row.presentation.style.colorScale,
          colors: [...SCIENTIFIC_COLOR_PALETTES.blueGrayRed.colors].reverse(),
        },
      },
    });
  });

  it('projects annotation data colors onto wrapped sequence annotations without mutating originals', () => {
    const sequence: AnnotatedSequence = {
      name: 'MG1655',
      sequence: 'ACGTACGT',
      length: 8,
      circular: true,
      annotations: [
        {
          name: 'dnaK',
          type: 'gene',
          start: 1,
          end: 4,
          direction: 1,
          color: '#3b82f6',
          qualifiers: { locus_tag: ['b0014'], gene: ['dnaK'] },
        },
        {
          name: 'thrL',
          type: 'gene',
          start: 5,
          end: 8,
          direction: 1,
          color: '#3b82f6',
          qualifiers: { gene: ['thrL'] },
        },
      ],
    };
    const recolored = applyAnnotationDataColorsToSequence(
      sequence,
      new Map([
        ['b0014', '#b2182b'],
        ['thrL', '#2166ac'],
      ]),
      '#cbd5e1'
    );
    expect(recolored.annotations.map((ann) => ann.color)).toEqual(['#b2182b', '#2166ac']);
    expect(sequence.annotations.map((ann) => ann.color)).toEqual(['#3b82f6', '#3b82f6']);
    expect(applyAnnotationDataColorsToSequence(sequence, undefined)).toBe(sequence);
  });

  it('renders categorical chips with overflow count, switches presets, and edits arbitrary per-category colors', () => {
    const categories = ['Alpha', 'Beta', 'Delta', 'Epsilon', 'Gamma', 'Omega', 'Zeta'];
    const row = makeCategoricalRow(categories);
    const controls = makeControls([row]);
    render(<AnnotationPaletteBar controls={controls} />);

    const legend = screen.getByTestId('annotation-palette-legend');
    expect(legend).toHaveTextContent('Alpha');
    expect(legend).toHaveTextContent('Gamma');
    expect(legend).toHaveTextContent('+2');
    expect(legend).not.toHaveTextContent('Omega');

    fireEvent.click(screen.getByTestId('annotation-palette-trigger'));
    fireEvent.click(screen.getByRole('button', { name: 'Vivid palette' }));
    expect(controls.onPresentationChange).toHaveBeenLastCalledWith('layer-categorical', {
      ...row.presentation,
      style: {
        ...row.presentation.style,
        colorScale: {
          kind: 'categorical',
          colors: buildCategoricalColorMap(categories, 1),
          missingColor: '#cbd5e1',
        },
      },
    });

    const alphaColorInput = screen.getByLabelText('Color for Alpha');
    expect(alphaColorInput).toHaveValue(ANNOTATION_COLOR_PALETTES[0]!.colors[0]!.toLowerCase());
    fireEvent.change(alphaColorInput, { target: { value: '#ff00aa' } });
    expect(controls.onPresentationChange).toHaveBeenLastCalledWith('layer-categorical', {
      ...row.presentation,
      style: {
        ...row.presentation.style,
        colorScale: {
          kind: 'categorical',
          colors: {
            ...buildCategoricalColorMap(categories, 0),
            Alpha: '#ff00aa',
          },
          missingColor: '#cbd5e1',
        },
      },
    });
  });

  it('switches between saved layers, updates sample and signal visibility, and resets to default colors', () => {
    const continuous = makeContinuousRow();
    const categorical = makeCategoricalRow(['Down', 'Unchanged', 'Up'], {
      visible: false,
      presentation: {
        ...makeCategoricalRow(['Down', 'Unchanged', 'Up']).presentation,
        annotationColors: false,
      },
    });
    render(<StatefulPaletteBar initialRows={[continuous, categorical]} />);

    expect(screen.getByTestId('annotation-palette-trigger')).toHaveTextContent(
      'Colored by: Log2 Fold Change'
    );

    fireEvent.click(screen.getByTestId('annotation-palette-trigger'));
    const popover = screen.getByTestId('annotation-palette-popover');
    expect(
      within(popover).getByTestId('annotation-palette-layer-layer-continuous')
    ).toHaveTextContent('Continuous');
    expect(
      within(popover).getByTestId('annotation-palette-layer-layer-categorical')
    ).toHaveTextContent('Categorical');

    fireEvent.change(screen.getByLabelText('Active layer sample'), {
      target: { value: 'condB' },
    });
    expect(screen.getByLabelText('Active layer sample')).toHaveValue('condB');

    const signalCheckbox = screen.getByLabelText('Signal track');
    expect(signalCheckbox).toBeChecked();
    fireEvent.click(signalCheckbox);
    expect(signalCheckbox).not.toBeChecked();

    fireEvent.click(screen.getByTestId('annotation-palette-layer-layer-categorical'));
    expect(screen.getByTestId('annotation-palette-trigger')).toHaveTextContent(
      'Colored by: Regulation Class'
    );
    expect(screen.getByTestId('annotation-palette-legend')).toHaveTextContent('Down');
    expect(screen.getByTestId('annotation-palette-legend')).toHaveTextContent('Up');

    fireEvent.click(screen.getByTestId('annotation-palette-reset'));
    expect(screen.getByTestId('annotation-palette-trigger')).toHaveTextContent(
      'Annotations: Default colors'
    );
    expect(screen.queryByTestId('annotation-palette-legend')).toBeNull();
    expect(screen.queryByTestId('annotation-palette-reset')).toBeNull();
    expect(screen.queryByTestId('annotation-palette-popover')).toBeNull();
  });

  it('closes the popover on Escape and outside pointerdown', () => {
    render(<AnnotationPaletteBar controls={makeControls([makeContinuousRow()])} />);
    fireEvent.click(screen.getByTestId('annotation-palette-trigger'));
    expect(screen.getByTestId('annotation-palette-popover')).toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('annotation-palette-popover')).toBeNull();

    fireEvent.click(screen.getByTestId('annotation-palette-trigger'));
    expect(screen.getByTestId('annotation-palette-popover')).toBeInTheDocument();

    fireEvent.pointerDown(document.body);
    expect(screen.queryByTestId('annotation-palette-popover')).toBeNull();
  });

  it('edits min and max range bounds live, rejects inverted bounds, and resets to full data range with Auto', () => {
    const onPresentationChange = vi.fn();
    const clippedRow = makeDivergingRow({
      numericRange: [-12, 8],
      presentation: {
        ...makeDivergingRow().presentation,
        style: {
          geometry: 'band',
          colorScale: {
            kind: 'diverging',
            domain: [-4, 4],
            midpoint: 0,
            colors: [...SCIENTIFIC_COLOR_PALETTES.blueGrayRed.colors],
            missingColor: '#cbd5e1',
          },
        },
      },
    });

    render(
      <AnnotationPaletteBar controls={makeControls([clippedRow], { onPresentationChange })} />
    );
    fireEvent.click(screen.getByTestId('annotation-palette-trigger'));

    const minInput = screen.getByTestId('annotation-palette-range-min');
    const maxInput = screen.getByTestId('annotation-palette-range-max');
    expect(minInput).toHaveValue(-4);
    expect(maxInput).toHaveValue(4);

    fireEvent.change(maxInput, { target: { value: '6' } });
    expect(onPresentationChange).toHaveBeenLastCalledWith('layer-diverging', {
      ...clippedRow.presentation,
      style: {
        ...clippedRow.presentation.style,
        colorScale: {
          kind: 'diverging',
          domain: [-4, 6],
          midpoint: 0,
          colors: [...SCIENTIFIC_COLOR_PALETTES.blueGrayRed.colors],
          missingColor: '#cbd5e1',
        },
      },
    });

    onPresentationChange.mockClear();
    fireEvent.change(minInput, { target: { value: '10' } });
    expect(onPresentationChange).not.toHaveBeenCalled();
    expect(minInput).toHaveAttribute('aria-invalid', 'true');

    fireEvent.click(screen.getByTestId('annotation-palette-range-auto'));
    expect(onPresentationChange).toHaveBeenLastCalledWith('layer-diverging', {
      ...clippedRow.presentation,
      style: {
        ...clippedRow.presentation.style,
        colorScale: {
          kind: 'diverging',
          domain: [-12, 8],
          midpoint: 0,
          colors: [...SCIENTIFIC_COLOR_PALETTES.blueGrayRed.colors],
          missingColor: '#cbd5e1',
        },
      },
    });
  });

  it('triggers Color from data handoff from the palette popover', () => {
    const onAskAiColorFromData = vi.fn();
    render(
      <AnnotationPaletteBar
        controls={makeControls([makeDivergingRow()])}
        onAskAiColorFromData={onAskAiColorFromData}
      />
    );

    fireEvent.click(screen.getByTestId('annotation-palette-trigger'));
    fireEvent.click(screen.getByTestId('annotation-palette-color-from-data'));
    expect(onAskAiColorFromData).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('annotation-palette-popover')).toBeNull();
  });
});
