import { render } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { expect, it, vi } from 'vitest';
import { SequenceTabWorkspaceCanvas } from './SequenceTabWorkspaceCanvas';

const viewer = vi.hoisted(() => vi.fn((_props: Record<string, unknown>) => null));
vi.mock('./WorkspaceViewer', () => ({ WorkspaceViewer: viewer }));
vi.mock('./SequenceTabDrawerSlot', () => ({ SequenceTabDrawerSlot: () => null }));
vi.mock('./SequencePackageHistoryPanel', () => ({ SequencePackageHistoryPanel: () => null }));

it('passes the saved alignment grid through the read-only sequence tab with editing disabled', () => {
  const grid = { mode: 'gapped', gappedSequence: 'A-C', alignedQuery: 'ATC' };
  const mutation = { position: 1 };
  const props = {
    sequenceDocumentId: 'reference',
    displaySequence: { id: 'reference', sequence: 'AC', circular: false, length: 2 },
    readOnly: true,
    readView: { saved: { document: { id: 'view' } } },
    coordinateSpace: grid,
    effectiveCoordinateSpace: grid,
    alignmentLanes: [{ id: 'first-read', alignedReference: 'A-C', alignedQuery: 'ATC' }],
    mutations: [mutation],
    mutationHighlight: { start: 1, end: 1 },
    columnNavigation: { requestId: 'jump-to-peak' },
    onMutationClick: vi.fn(),
    onEditAnnotation: vi.fn(),
    onEditCommit: vi.fn(),
    editorSession: {},
    allPrimerDisplays: [],
  } as unknown as ComponentProps<typeof SequenceTabWorkspaceCanvas>;
  render(<SequenceTabWorkspaceCanvas {...props} />);
  expect(viewer.mock.lastCall?.[0]).toMatchObject({
    coordinateSpace: grid,
    alignmentLanes: props.alignmentLanes,
    columnNavigation: props.columnNavigation,
    highlightRange: props.mutationHighlight,
    mutations: [mutation],
    onMutationClick: props.onMutationClick,
    readOnly: true,
    onEditAnnotation: undefined,
    onEditCommit: undefined,
    editorSession: undefined,
  });
});
