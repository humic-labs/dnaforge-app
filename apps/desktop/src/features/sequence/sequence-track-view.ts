import type { SequenceDisplayName } from '@waypoint/sequence-utils/sequence-file-types';
import { getSequenceDocumentMetadata } from '@waypoint/sequence-utils';
import { legacyTrackViewInputIds } from './legacy-track-view-inputs';
import { queueTrackEdit, recordCommittedTrackEdit } from './pending-track-edits';
import { applyUnsavedSequenceTrackCommands } from './unsaved-sequence-tracks';
import { captureSequencePresentation } from '../../shared/sequence-track-presentation';
import {
  readSequenceViewMemory,
  tabViewStateToModelPatch,
  resolveSeededViewState,
  modelPatchToTabViewState,
} from './view-state/sequence-view-state';
import { useSequenceStore } from './store';
import { platform } from '../../platform';
import { sha256Hex } from '../../shared/sha256-sync';
import { resolveSequenceDocument } from './sequence-document-repository';
import {
  applyTrackInstanceCommand,
  type TrackInstanceCommand,
  type TrackStack,
} from '@waypoint/genome-data';
import {
  sequenceDocumentKey,
  type SequenceDocumentRef,
} from '../../shared/managed-sequence-document';
import {
  getSavedTrackViewState,
  requireResolvedTrackView,
  validateTrackViewDocument,
  withSavedTrackViewState,
  type SavedTrackView,
  type TrackViewDocument,
} from '../../shared/track-view';
import { useVerificationStore } from '../alignment-manager/store';
import {
  sequenceAlignmentSources,
  sequenceAlignmentRevision,
  sequenceTrackStack,
} from './sequence-track-membership';
export { sequenceAlignmentRevision, sequenceTrackStack } from './sequence-track-membership';
import { useCanvasStore } from '../canvas/store';
import { saveTrackView } from './track-view-library';
import { type AttachedRead, useAttachedReadsStore } from './tracks/attached-reads-store';

export async function resolveSavedSequenceTrackDocument(document: TrackViewDocument) {
  const seq = document.sequenceView;
  if (document.state || !seq?.alignment)
    return { document, stack: getSavedTrackViewState(document).stack };
  const id = sequenceDocumentKey(seq.reference);
  const lookup = () =>
    useVerificationStore
      .getState()
      .verificationState[id]?.sessions.find((session) => session.id === seq.alignment?.sessionId);
  if (!lookup()) {
    const resolved = await resolveSequenceDocument(seq.reference);
    const store = useVerificationStore.getState();
    store.registerReferenceSource(id, resolved.sourcePath);
    await store.loadSidecar(id);
  }
  const session = lookup();
  if (!session) throw new Error('Restore the alignment history before editing this saved view.');
  const bound: TrackViewDocument = {
    ...document,
    sequenceView: {
      ...seq,
      alignment: {
        ...seq.alignment,
        axisRevision: sequenceAlignmentRevision(id, session),
        sources: sequenceAlignmentSources(session),
      },
    },
  };
  return { document: bound, stack: sequenceTrackStack(bound, session) };
}

function tabOwner(tabId?: string) {
  for (const panel of Object.values(useCanvasStore.getState().panels)) {
    const tab = panel.tabs.find((candidate) => candidate.id === tabId);
    if (tab) return { tab, panel };
  }
}

export async function saveCurrentSequenceTrackView(options: {
  name: string;
  reference: SequenceDocumentRef;
  referenceName: SequenceDisplayName;
  length: number;
  workspaceRoot?: string;
  referenceHasTrace?: boolean;
  tabId?: string;
  sessionId?: string;
  requestKey?: string;
  requestScope?: string;
  archived?: boolean;
  inputSequenceIds?: readonly string[];
}): Promise<SavedTrackView> {
  if (options.reference.kind === 'indexed-sequence')
    throw new Error('Use the indexed reference view to save this sequence.');
  const id = sequenceDocumentKey(options.reference);
  const tab = tabOwner(options.tabId)?.tab;
  const previous = tab?.trackView;
  const native = useSequenceStore.getState().getSequence(id);
  const presentation = captureSequencePresentation({
    ...modelPatchToTabViewState(
      resolveSeededViewState({
        memory: readSequenceViewMemory(tab?.entityId ?? id),
        tab: tabViewStateToModelPatch(tab?.viewState),
        circular: native?.circular ?? false,
        surface: 'sequence',
      })
    ),
    ...tab?.viewState,
  });
  const ranges = presentation.sequenceRanges ?? [];
  const visibleRange = ranges.length === 1 ? ranges[0] : undefined;
  const viewport =
    visibleRange &&
    visibleRange.start >= 0 &&
    visibleRange.end >= visibleRange.start &&
    visibleRange.end < options.length
      ? { start0: visibleRange.start, end0: visibleRange.end + 1 }
      : { start0: 0, end0: options.length };

  const history = useVerificationStore.getState();
  const sessionId = options.sessionId ?? previous?.document.sequenceView?.alignment?.sessionId;
  const session = sessionId
    ? history.verificationState[id]?.sessions.find((item) => item.id === sessionId)
    : history.getActiveSession(id);
  if (sessionId && !session) throw new Error('The selected alignment has not loaded.');
  const reads = options.requestKey
    ? []
    : (useAttachedReadsStore.getState().attachedBySequenceId[id] ?? []);
  const documentId = 'track-view-' + (options.requestKey ?? crypto.randomUUID());
  const creationRequest = options.requestKey
    ? {
        id: options.requestKey,
        inputHash: sha256Hex(
          JSON.stringify([
            id,
            options.sessionId ?? session?.id,
            options.requestScope ?? options.workspaceRoot ?? null,
          ])
        ),
      }
    : undefined;
  const replay = async () => {
    if (!creationRequest) return;
    const candidate = (await platform().trackViews.list()).views.find(
      (v) =>
        v.document.id === documentId &&
        (v.workspaceRoot ?? null) === (options.workspaceRoot ?? null)
    );
    if (
      candidate &&
      (candidate.document.sequenceView?.alignment?.sessionId !== session?.id ||
        candidate.document.reference.assemblyId !== id ||
        (candidate.document.creationRequest &&
          candidate.document.creationRequest.inputHash !== creationRequest.inputHash))
    )
      throw new Error('This save request already belongs to another view.');
    return candidate;
  };
  const existing = await replay();
  if (existing) return existing;
  const now = new Date().toISOString();
  const document = validateTrackViewDocument({
    ...(previous?.document.sequenceView
      ? previous.document
      : {
          schema: 'dnaforge.track-view.v3',
          kind: 'track-view',
          sequenceView: {
            reference: options.reference,
            referenceHasTrace:
              options.referenceHasTrace || Boolean(native?.metadata?.trace) || undefined,
            presentation,
            attachments: reads.map((read) => ({ id: read.id, path: read.sourcePath ?? read.id })),
            layout: { version: 1, rows: [], tracks: {} },
            alignment: session
              ? {
                  sessionId: session.id,
                  axisRevision: sequenceAlignmentRevision(id, session),
                  sources: sequenceAlignmentSources(session),
                  selectedTrackId: null,
                  trackIds: session.tracks.map((read) => read.id),
                  hiddenTrackIds: [],
                  viewMode: 'stacked',
                  alignmentVisible: true,
                }
              : undefined,
          },
          reference: {
            assemblyId: id,
            name: options.referenceName,
            chromosomes: [{ chrom: id, length: options.length }],
            sourceFingerprint: null,
            inventoryFingerprint: null,
            bundleFingerprint: null,
          },
          viewport,
          scope: { kind: 'all' },
          annotation: {
            policy: { isoformMode: 'canonical', laneLimit: null },
            orderedTrackIds: [],
            visibilityByTrackId: {},
          },
          dataTracks: [],
          bamTracks: [],
        }),
    ...(previous?.document.sequenceView && {
      sequenceView: { ...previous.document.sequenceView, presentation },
      viewport,
    }),
    id: documentId,
    name: options.name,
    createdAt: now,
    updatedAt: now,
    legacyOrigin: undefined,
    creationRequest,
  });
  const base = sequenceTrackStack(document, session);
  const state = getSavedTrackViewState(
    document,
    options.requestKey ? base : applyUnsavedSequenceTrackCommands(base, options.tabId, id)
  );
  const associations = [...state.associations];
  const knownInputs =
    options.inputSequenceIds ?? (await legacyTrackViewInputIds(document, options.workspaceRoot));
  for (const sequenceId of new Set(knownInputs))
    if (!associations.some((link) => link.role === 'input' && link.sequenceId === sequenceId))
      associations.push({ sequenceId, role: 'input' });
  const persisted = withSavedTrackViewState(
    document,
    { ...state, associations, archived: options.archived ?? state.archived },
    session?.id
  );
  const destination = options.workspaceRoot
    ? {
        workspaceRoot: options.workspaceRoot,
        path: options.workspaceRoot + '/' + documentId + '.dnaforge-track-view.json',
      }
    : undefined;
  try {
    const metadata = native && getSequenceDocumentMetadata(native);
    const hash =
      session?.alignmentOperation?.testedReference?.fileSha256 ??
      useSequenceStore.getState().acceptedRevisions[id]?.contentSha256 ??
      metadata?.source.contentHash;
    if (!previous && !session && useSequenceStore.getState().isDirty(id))
      throw Error('Save the edited reference before saving this view.');
    const source =
      hash && !persisted.referenceBinding
        ? await resolveSequenceDocument(options.reference).catch((error) => {
            if (!session?.alignmentOperation?.testedReference) throw error;
            return undefined;
          })
        : undefined;
    const sha256 = hash?.replace(/^sha256:/, '');
    const referenceProof =
      sha256 && source
        ? { sourcePath: source.sourcePath, sha256 }
        : sha256 && session
          ? { sessionId: session.id, sha256 }
          : undefined;
    return (
      await saveTrackView({
        document: persisted,
        expectedRevision: null,
        destination,
        referenceProof,
      })
    ).saved;
  } catch (error) {
    const concurrent = await replay();
    if (concurrent) return concurrent;
    throw error;
  }
}

const editLineages = new WeakMap<SavedTrackView, symbol>();

export async function editSequenceTrackView(
  tabId: string,
  saved: SavedTrackView,
  stack: TrackStack,
  command: TrackInstanceCommand
) {
  const current = tabOwner(tabId)?.tab.trackView;
  const lineage = editLineages.get(saved);
  if (
    !current ||
    current.path !== saved.path ||
    current.document.id !== saved.document.id ||
    (current.revision !== saved.revision && (!lineage || lineage !== editLineages.get(current)))
  ) throw new Error('The view changed. Reopen its track menu.');
  return queueTrackEdit(
    current, current.document.state?.stack ?? stack, command, persistTrackStack, publishTrackEdit
  );
}

export async function migratedSavedTrackState(
  saved: SavedTrackView,
  resolved: { document: TrackViewDocument; stack: TrackStack }
) {
  const state = getSavedTrackViewState(resolved.document, resolved.stack);
  if (saved.document.state) return state;
  const inputs = await legacyTrackViewInputIds(saved.document, saved.workspaceRoot);
  return {
    ...state,
    associations: [
      ...state.associations,
      ...inputs.map((sequenceId) => ({ sequenceId, role: 'input' as const })),
    ],
  };
}

export async function editSavedTrackInstance(
  saved: SavedTrackView,
  stack: TrackStack,
  command: TrackInstanceCommand
): Promise<SavedTrackView> {
  const next = applyTrackInstanceCommand(stack, command);
  const committed = await persistTrackStack(saved, next);
  publishTrackEdit(saved, committed);
  return committed;
}

async function persistTrackStack(saved: SavedTrackView, next: TrackStack): Promise<SavedTrackView> {
  const resolved = saved.document.state
    ? { document: saved.document, stack: saved.document.state.stack }
    : await resolveSavedSequenceTrackDocument(saved.document);
  const state = await migratedSavedTrackState(saved, resolved);
  const document = withSavedTrackViewState(
    { ...resolved.document, updatedAt: new Date().toISOString() },
    { ...state, stack: [...next] },
    saved.document.sequenceView?.alignment?.sessionId
  );
  const result = await saveTrackView({
    document,
    expectedRevision: saved.revision,
    ...(saved.workspaceRoot
      ? { destination: { workspaceRoot: saved.workspaceRoot, path: saved.path } }
      : {}),
  });
  return recordCommittedTrackEdit(requireResolvedTrackView(result.saved));
}

function publishTrackEdit(saved: SavedTrackView, committed: SavedTrackView) {
  const canvas = useCanvasStore.getState();
  const lineage = editLineages.get(saved) ?? Symbol();
  editLineages.set(saved, lineage);
  editLineages.set(committed, lineage);
  for (const [panelId, panel] of Object.entries(canvas.panels)) {
    for (const tab of panel.tabs) {
      if (tab.trackView?.path === saved.path && tab.trackView.revision === saved.revision) {
        editLineages.set(tab.trackView, lineage);
        canvas.updateTab(panelId, tab.id, { trackView: committed });
      }
    }
  }
}

export interface SequenceReadView {
  sampleComparison?: {
    readonly groupId?: string;
    readonly setGroup: (groupId: string | null) => void;
  };
  attachments?: AttachedRead[];
  warning?: string;
  axisRevision?: string;
  saved?: SavedTrackView;
  referenceId: string;
  stack: TrackStack;
  tabId: string;
}
