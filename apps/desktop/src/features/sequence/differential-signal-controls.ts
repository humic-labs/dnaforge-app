import type { IndexedGenomeDifferentialSignalViewState } from '../../shared/indexed-genome';

export interface DifferentialSignalTrackControls {
  readonly views: ReadonlyArray<IndexedGenomeDifferentialSignalViewState>;
  readonly onToggleRawReads: (viewId: string) => void;
  readonly onToggleGroupSignals: (viewId: string) => void;
}

export function differentialSignalSampleTrackIds(
  view: IndexedGenomeDifferentialSignalViewState
): string[] {
  return [...new Set([...view.conditionA.sampleTrackIds, ...view.conditionB.sampleTrackIds])];
}

export function differentialSignalGroupTrackIds(
  view: IndexedGenomeDifferentialSignalViewState
): string[] {
  const ids = [view.conditionA.signalTrackId, view.conditionB.signalTrackId].filter(
    (id): id is string => typeof id === 'string' && id.length > 0
  );
  return [...new Set(ids)];
}

export function collapsedDifferentialChildTrackIds(
  views: ReadonlyArray<IndexedGenomeDifferentialSignalViewState> | undefined
): ReadonlySet<string> {
  const hidden = new Set<string>();
  if (!views || views.length === 0) return hidden;
  for (const view of views) {
    if (!view.rawReadsExpanded) {
      for (const id of differentialSignalSampleTrackIds(view)) {
        hidden.add(id);
      }
    }
    if (!view.groupSignalsExpanded) {
      for (const id of differentialSignalGroupTrackIds(view)) {
        hidden.add(id);
      }
    }
  }
  return hidden;
}
