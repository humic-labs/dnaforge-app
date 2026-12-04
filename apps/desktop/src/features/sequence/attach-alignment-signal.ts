import {
  alignmentFrame,
  bindTrackSource,
  createIndexedBbiTrackId,
  indexedBbiTrackLabel,
  type TrackInstance,
} from '@waypoint/genome-data';
import {
  getSavedTrackViewState,
  withSavedTrackViewState,
  type SavedTrackView,
} from '../../shared/track-view';
import { sha256Hex } from '../../shared/sha256-sync';
import { isPathInsideBoundary } from '../../shared/path-boundary';
import { admitIndexedBigWigSource } from './indexed-track-admission';
import { resolveSavedSequenceTrackDocument } from './sequence-track-view';
import { resolveSequenceDocument } from './sequence-document-repository';
import { readSequenceFile } from '../alignment-manager/utils/alignment-api';
import { saveTrackView } from './track-view-library';
import { useCanvasStore } from '../canvas/store';

export async function attachAlignmentSignal(saved: SavedTrackView, path: string, contig: string) {
  if (!saved.workspaceRoot || !isPathInsideBoundary(path, saved.workspaceRoot))
    throw Error('Choose a BigWig file inside this project.');
  const { document, stack } = await resolveSavedSequenceTrackDocument(saved.document);
  const alignment = document.sequenceView?.alignment;
  if (!document.sequenceView || !alignment?.axisRevision || !contig.trim())
    throw Error('Choose a saved alignment and its source contig.');
  const { sourcePath } = await resolveSequenceDocument(document.sequenceView.reference);
  const bases = await readSequenceFile(sourcePath);
  if (
    document.reference.chromosomes.length !== 1 ||
    document.reference.chromosomes[0].length !== bases.length
  )
    throw Error(
      'The saved reference length changed. Recreate this alignment before attaching a signal.'
    );
  const assemblyId = document.reference.assemblyId,
    input = { kind: 'path' as const, path };
  const source = await admitIndexedBigWigSource({
    assemblyId,
    source: input,
    assemblyReferences: [{ name: contig, length: bases.length }],
    localAuthorityContext: 'workspace-grounded',
  });
  const sourceId = createIndexedBbiTrackId({ assemblyId, source: input }),
    label = indexedBbiTrackLabel(input);
  const instance: TrackInstance = {
    id: crypto.randomUUID(),
    sourceId,
    label,
    kind: 'quantitative',
    visible: true,
    binding: bindTrackSource(
      'quantitative-signal',
      alignmentFrame(assemblyId, alignment.axisRevision)
    ),
    projection: { contig, referenceBasesSha256: sha256Hex(bases.toUpperCase()) },
  };
  const existing = document.dataTracks.find((d) => d.trackId === sourceId);
  if (
    existing &&
    (existing.source.fingerprint !== source.fingerprint ||
      existing.source.referenceReceipt.contigMap[contig] !==
        source.referenceReceipt.contigMap[contig])
  )
    throw Error('The existing signal source changed or uses a different contig.');
  const state = getSavedTrackViewState(document, stack);
  const next = withSavedTrackViewState(
    {
      ...document,
      updatedAt: new Date().toISOString(),
      dataTracks: existing
        ? document.dataTracks
        : [
            ...document.dataTracks,
            {
              trackId: sourceId,
              label,
              trackType: 'quantitative',
              color: 0x4989be,
              trackPx: 72,
              laneHeightPx: 8,
              maxLanes: 1,
              visible: true,
              source,
            },
          ],
    },
    { ...state, stack: [...state.stack, instance] },
    alignment.sessionId
  );
  const result = await saveTrackView({
    document: next,
    expectedRevision: saved.revision,
    destination: { workspaceRoot: saved.workspaceRoot, path: saved.path },
  });
  const canvas = useCanvasStore.getState();
  for (const panel of Object.values(canvas.panels))
    for (const tab of panel.tabs)
      if (tab.trackView?.path === saved.path && tab.trackView.revision === saved.revision)
        canvas.updateTab(panel.id, tab.id, { trackView: result.saved });
  return result;
}
