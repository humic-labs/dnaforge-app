import { act, renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import { useCanvasStore } from '../canvas/store';
import { useIndexedTrackPresentation } from './use-indexed-track-presentation';
import { useTrackGutterLayoutStore } from './components/track-gutter-layout-store';

it('keeps the ideogram preference scoped to the open indexed reference', () => {
  const store = useCanvasStore.getState();
  const a = store.openTab('main', {
    type: 'sequence',
    label: 'First',
    entityId: 'first-indexed-reference',
    sequenceDocument: { kind: 'indexed-sequence', documentId: 'first-indexed-reference' },
  });
  const b = store.openTab('main', {
    type: 'sequence',
    label: 'Second',
    entityId: 'second-indexed-reference',
    sequenceDocument: { kind: 'indexed-sequence', documentId: 'second-indexed-reference' },
  });
  const legacy = useTrackGutterLayoutStore.getState().cytobandVisible;
  const { result } = renderHook(() => ({
    a: useIndexedTrackPresentation(a),
    b: useIndexedTrackPresentation(b),
  }));
  act(() => result.current.a.setCytobandVisible(!legacy));
  expect(result.current.a.cytobandVisible).toBe(!legacy);
  expect(result.current.b.cytobandVisible).toBe(legacy);
  expect(useTrackGutterLayoutStore.getState().cytobandVisible).toBe(legacy);
});
