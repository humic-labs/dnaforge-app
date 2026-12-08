import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import observations from '../../../../../../test-fixtures/alignments/sanger-frameshifts/observations.json';
import { sequenceDisplayName } from '../../../shared/sequence-presentation';
import { buildSharedSequenceAxis } from './shared-sequence-read-model';
import { SampleComparisonPreview } from './SampleComparisonPreview';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('dismisses by Escape, close button or outside press and releases its viewport subscription', () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    }
  );
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 0, 600, 60)
  );
  const anchor = document.createElement('button');
  document.body.append(anchor);
  const { alignedReference: reference, alignedQuery: consensus } = observations.reads[0];
  const sequence = reference.replaceAll('-', '');
  const axis = buildSharedSequenceAxis(sequence, {
    mode: 'gapped',
    gappedSequence: reference,
    alignedQuery: consensus,
  });
  const sample = {
    label: 'Sample',
    reference,
    consensus,
    coveredColumns: [{ start: 0, end: reference.length }],
  };
  try {
    for (const gesture of ['Escape', 'close', 'outside']) {
      const unsubscribe = vi.fn();
      const onDismiss = vi.fn(() => unmount());
      const { unmount } = render(
        <SampleComparisonPreview
          anchor={anchor}
          map={{
            getViewCenter: () => 330,
            subscribeToPresentedFrames: () => unsubscribe,
          }}
          sample={sample}
          sequence={sequence}
          sharedAxis={axis}
          referenceName={sequenceDisplayName('amer1')}
          onDismiss={onDismiss}
        />
      );
      const close = screen.getByRole('button', { name: 'Close comparison' });
      expect(document.activeElement).toBe(close);
      if (gesture === 'Escape') fireEvent.keyDown(close, { key: 'Escape' });
      else if (gesture === 'close') fireEvent.click(close);
      else fireEvent.pointerDown(document.body);
      expect(onDismiss).toHaveBeenCalledTimes(1);
      if (gesture !== 'outside') expect(document.activeElement).toBe(anchor);
      unmount();
      expect(unsubscribe).toHaveBeenCalledOnce();
    }
  } finally {
    anchor.remove();
  }
});
