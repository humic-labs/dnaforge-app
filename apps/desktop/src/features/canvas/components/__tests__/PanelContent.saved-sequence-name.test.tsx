// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import type { SequenceTab } from '../../../sequence/components/SequenceTab';
import { trackViewFixture } from '../../../../shared/track-view-fixture';
import { useCanvasStore } from '../../store';
import type { Tab } from '../../types';
import { PanelContent } from '../PanelContent';

vi.mock('../../../sequence/use-restored-track-view', () => ({
  useRestoredTrackView: () => 'ready',
}));
vi.mock('../../../sequence/components/SequenceTab', async () => {
  const { SequenceInfoBar } = await import('../../../sequence/components/SequenceInfoBar');
  return {
    SequenceTab: ({ presentation }: ComponentProps<typeof SequenceTab>) => (
      <SequenceInfoBar documentLabel={presentation.name} />
    ),
  };
});

afterEach(cleanup);

it('displays the reference name in the sequence header when opening a saved view as a file', async () => {
  const previous = useCanvasStore.getState().oversizeScanComplete;
  const base = trackViewFixture();
  const reference = { kind: 'catalog-sequence', entityId: 'sequence-42' } as const;
  const binding = {
    kind: 'project-file',
    scope: 'project',
    sourceId: reference.entityId,
    sha256: 'a'.repeat(64),
    extension: '.gb',
  } as const;
  const tab: Tab = {
    type: 'sequence',
    id: 'tab-1',
    entityId: base.id,
    label: base.name,
    loadStatus: 'loaded',
    sequenceDocument: reference,
    trackView: {
      document: {
        ...base,
        reference: { ...base.reference, name: 'amer1.gb' },
        referenceBinding: binding,
        sequenceView: { reference, attachments: [], layout: { version: 1, rows: [], tracks: {} } },
      },
      resolvedReference: { kind: 'project-file', binding, sourcePath: '/project/amer1.gb' },
      path: '/project/layout.dnaforge-track-view.json',
      revision: 'revision',
    },
  };
  try {
    useCanvasStore.setState({ oversizeScanComplete: true });
    render(<PanelContent panelId="main" tab={tab} />);
    expect(await screen.findByTestId('sequence-info-path')).toHaveTextContent(/^amer1$/);
  } finally {
    useCanvasStore.setState({ oversizeScanComplete: previous });
  }
});
