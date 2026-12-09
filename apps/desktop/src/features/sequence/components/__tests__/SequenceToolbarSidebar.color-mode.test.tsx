// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SCIENTIFIC_COLOR_PALETTES } from '@waypoint/sequence-utils';
import { SequenceToolbarSidebar } from '../SequenceToolbarSidebar';
import { DEFAULT_VIEWER_CONFIG } from '../../types';
import type {
  SequenceDataLayerTrackControls,
  SequenceDataLayerTrackRow,
} from '../../data-layers/useSequenceDataLayers';

afterEach(cleanup);

function makeLayerRow(
  overrides: Partial<SequenceDataLayerTrackRow> = {}
): SequenceDataLayerTrackRow {
  return {
    id: 'deseq2-log2fc',
    label: 'DESeq2 log2FC',
    visible: true,
    unit: 'log2FC',
    valueKind: 'numeric',
    numericRange: [-12, 8],
    samples: [{ id: 'log2FoldChange', label: 'log2FoldChange' }],
    unavailable: null,
    annotationColorsSupported: true,
    presentation: {
      sampleId: 'log2FoldChange',
      annotationColors: true,
      signalVisible: false,
      style: {
        geometry: 'band',
        colorScale: {
          kind: 'diverging',
          domain: [-4, 4],
          midpoint: 0,
          colors: [...SCIENTIFIC_COLOR_PALETTES.blueGrayRed.colors],
          missingColor: '#6b7280',
        },
      },
    },
    ...overrides,
  };
}

describe('SequenceToolbarSidebar — unified annotation color menu', () => {
  it('shows active data overlay, clears it when choosing static mode, activates saved overlays, and triggers Color from data', () => {
    const onConfigChange = vi.fn();
    const onVisibilityChange = vi.fn();
    const onPresentationChange = vi.fn();
    const onAskAiColorFromData = vi.fn();
    const activeRow = makeLayerRow();
    const inactiveRow = makeLayerRow({
      id: 'fitness',
      label: 'Fitness score',
      presentation: {
        ...activeRow.presentation,
        annotationColors: false,
      },
    });
    const controls: SequenceDataLayerTrackControls = {
      rows: [activeRow, inactiveRow],
      errors: [],
      onVisibilityChange,
      onPresentationChange,
    };

    render(
      <SequenceToolbarSidebar
        config={DEFAULT_VIEWER_CONFIG}
        onConfigChange={onConfigChange}
        dataLayerControls={controls}
        onAskAiColorFromData={onAskAiColorFromData}
      />
    );

    fireEvent.click(screen.getByTestId('toolbar-view-gear'));
    const colorTrigger = screen.getByTestId('toolbar-annotation-color-mode');
    expect(colorTrigger).toHaveAttribute('data-active-layer', 'deseq2-log2fc');

    fireEvent.click(colorTrigger);
    expect(screen.getByTestId('toolbar-annotation-color-menu')).toBeInTheDocument();
    expect(screen.getByTestId('toolbar-annotation-color-layer-deseq2-log2fc')).toHaveAttribute(
      'aria-checked',
      'true'
    );
    expect(screen.getByTestId('toolbar-annotation-color-mode-auto-type')).toHaveAttribute(
      'aria-checked',
      'false'
    );

    fireEvent.click(screen.getByTestId('toolbar-annotation-color-layer-fitness'));
    expect(onVisibilityChange).toHaveBeenCalledWith('fitness', true);
    expect(onPresentationChange).toHaveBeenCalledWith(
      'deseq2-log2fc',
      expect.objectContaining({ annotationColors: false })
    );
    expect(onPresentationChange).toHaveBeenCalledWith(
      'fitness',
      expect.objectContaining({ annotationColors: true })
    );

    onPresentationChange.mockClear();
    fireEvent.click(colorTrigger);
    fireEvent.click(screen.getByTestId('toolbar-annotation-color-mode-imported'));
    expect(onPresentationChange).toHaveBeenCalledWith(
      'deseq2-log2fc',
      expect.objectContaining({ annotationColors: false })
    );
    expect(onConfigChange).toHaveBeenCalledWith(
      expect.objectContaining({ annotationColorMode: 'imported' })
    );

    fireEvent.click(colorTrigger);
    fireEvent.click(screen.getByTestId('toolbar-annotation-color-from-data'));
    expect(onAskAiColorFromData).toHaveBeenCalledTimes(1);
  });
});
