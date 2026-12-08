import { sequenceDisplayName } from '@waypoint/sequence-utils/sequence-file-types';
import { prepareTrackView } from './track-view-preparation';
import { extensionForPath } from './indexed-genome-paths';
import { savedSequenceViewTabId } from '../../shared/sequence-track-view-identity';
import {
  projectSavedTrackView as indexedPresentation,
  requireResolvedTrackView,
  type ResolvedSavedTrackView,
} from '../../shared/track-view';
import { withUserMessage } from '@waypoint/user-messages';
import type { IndexedGenomeReferenceState } from '../../shared/indexed-genome';
import type { SavedTrackView, TrackViewDocument } from '../../shared/track-view';
import { presentDocument } from '../canvas/present-document';
import { isTabDirty } from '../canvas/artifact-document-lifecycle';
import { classifyTabSession } from '../canvas/tab-document-session';
import type { Tab } from '../canvas/types';
import { useCanvasStore } from '../canvas/store';
import { trackViewMatchesSavedConfiguration } from './track-view-configuration';
import { platform } from '../../platform';
import { openAssembly } from './openAssembly';
import { projectSavedTrackView } from './track-view-library';
import { recoverScenarioTrackView } from './recover-scenario-track-view';
import type { OpenStrategy } from '../canvas/document-presentation';
import {
  referenceViewCompatibility,
  savedReferenceContentIdentity,
  reconcileReferenceAnnotationTracks,
  restoredReferenceAnnotationVisibility,
} from './reference-view-compatibility';

interface OpenTrackViewOptions {
  signal?: AbortSignal;
  placement?: OpenStrategy;
  intoTabId?: string;
  commitGuard?: () => boolean;
  replacingView?: boolean;
  trackViewSourceTab?: Tab['trackViewSourceTab'];
  expectedDocumentId?: string;
}

function assertCurrentRequest(options: OpenTrackViewOptions): void {
  if (options.signal?.aborted || options.commitGuard?.() === false)
    throw new Error('The opening request was cancelled.');
}

export function trackViewReference(
  state: Readonly<IndexedGenomeReferenceState>
): TrackViewDocument['reference'] {
  const assembly = state.assembly;
  if (!assembly) throw new Error('A Track view must be built against a reference assembly.');
  return {
    assemblyId: assembly.assemblyId,
    name: sequenceDisplayName(assembly.displayName),
    chromosomes: assembly.chromosomes.map(({ chrom, length }) => ({ chrom, length })),
    sourceFingerprint: state.assemblyAssetGeneration?.sourceFingerprint ?? null,
    inventoryFingerprint: state.assemblyAssetGeneration?.inventoryFingerprint ?? null,
    bundleFingerprint: state.assemblyPortableBundleFingerprint ?? null,
    ...state.assemblyReferenceIdentity,
  };
}

export function assertTrackViewReference(
  document: TrackViewDocument,
  state: Readonly<IndexedGenomeReferenceState>
): string | undefined {
  const current = trackViewReference(state);
  const saved = document.reference;
  const savedIdentity = savedReferenceContentIdentity(saved, state.assemblyReferenceVersionHistory);
  const contentIdentity = state.assemblyReferenceIdentity;
  if (
    savedIdentity &&
    contentIdentity &&
    saved.assemblyId === current.assemblyId &&
    JSON.stringify(saved.chromosomes) === JSON.stringify(current.chromosomes)
  ) {
    const compatibility = referenceViewCompatibility(savedIdentity, contentIdentity);
    if (compatibility.compatible) {
      if (compatibility.annotationsUpdated) {
        return reconcileReferenceAnnotationTracks(
          document.annotation,
          state.assemblyAnnotationTrackTypes ?? []
        ).notice;
      }
      return;
    }
    throw withUserMessage(
      new Error(
        'This reference sequence has changed since the Track view was saved. The saved view has not been opened or changed.'
      ),
      'reference.sequenceChanged'
    );
  }
  if (
    saved.assemblyId !== current.assemblyId ||
    JSON.stringify(saved.chromosomes) !== JSON.stringify(current.chromosomes) ||
    (saved.sourceFingerprint && saved.sourceFingerprint !== current.sourceFingerprint) ||
    (saved.inventoryFingerprint && saved.inventoryFingerprint !== current.inventoryFingerprint) ||
    (saved.bundleFingerprint && saved.bundleFingerprint !== current.bundleFingerprint)
  ) {
    throw new Error(
      'This reference has changed since the Track view was saved. The saved view has not been opened or changed.'
    );
  }
}

const navigationRequests = new Map<string, symbol>();

async function readSelectedTrackView(path: string, expectedDocumentId?: string) {
  const saved = requireResolvedTrackView(await platform().trackViews.read(path));
  if (expectedDocumentId && expectedDocumentId !== saved.document.id)
    throw new Error('A different saved view now occupies this path. Refresh Saved Track Views.');
  return saved;
}

export function beginTrackViewNavigation(tabId: string) {
  const request = Symbol();
  const currentTab = () => {
    const state = useCanvasStore.getState();
    const panel = state.panels[state.focusedPanelId];
    return panel?.activeTabId === tabId ? panel.tabs.find((tab) => tab.id === tabId) : undefined;
  };
  const origin = currentTab();
  if (origin?.type !== 'sequence') throw new Error('The sequence tab is no longer active.');
  navigationRequests.set(tabId, request);
  let canReplaceDirtyLayout: (() => boolean) | undefined;
  const guard = () => {
    const tab = currentTab();
    if (
      navigationRequests.get(tabId) !== request ||
      !tab ||
      tab.entityId !== origin.entityId ||
      tab.trackView?.revision !== origin.trackView?.revision ||
      tab.trackView?.path !== origin.trackView?.path
    )
      return false;
    if ((tab.isDirty || isTabDirty(tab)) && !canReplaceDirtyLayout?.())
      throw new Error('Save or discard your edits before switching track views.');
    return true;
  };
  return async (path: string, expectedDocumentId?: string, copiedFromRevision?: string) => {
    try {
      const saved = await readSelectedTrackView(path, expectedDocumentId);
      if (!origin.trackView && origin.initialIndexedLayout) {
        const { getTrackViewSession } = await import('./track-view-control');
        const session = getTrackViewSession(tabId);
        canReplaceDirtyLayout = () => session?.hasUnchangedInitialLayout() ?? false;
      }
      if (copiedFromRevision) {
        const { getTrackViewControl } = await import('./track-view-control');
        const control = getTrackViewControl(tabId);
        const captured = control?.inspect();
        if (
          !captured ||
          saved.document.sequenceView ||
          captured.revision !== copiedFromRevision ||
          !trackViewMatchesSavedConfiguration(
            captured.document,
            indexedPresentation(saved.document)
          )
        )
          throw new Error(
            'The view changed while its copy was being saved. Your edits are still open.'
          );
        canReplaceDirtyLayout = () => control?.inspect().revision === copiedFromRevision;
      }
      const source = classifyTabSession(origin);
      const trackViewSourceTab =
        !origin.trackView && source.kind === 'sequence' && source.document
          ? {
              document: source.document,
              label: origin.quickLookSource?.sourceFileName ?? origin.label,
              indexed: source.editor === 'indexed',
              entityKind: origin.entityKind,
              sourceFileName: origin.sourceFileName,
            }
          : origin.trackViewSourceTab;
      return await openSavedTrackView(saved, {
        trackViewSourceTab,
        intoTabId: tabId,
        commitGuard: guard,
        replacingView: true,
      });
    } finally {
      if (navigationRequests.get(tabId) === request) navigationRequests.delete(tabId);
    }
  };
}

export async function openTrackView(
  id: string,
  options: OpenTrackViewOptions = {}
): Promise<string> {
  assertCurrentRequest(options);
  const saved = await readSelectedTrackView(id, options.expectedDocumentId);
  assertCurrentRequest(options);
  if (options.intoTabId) return openSavedTrackView(saved, options);
  const mounted = Object.entries(useCanvasStore.getState().panels)
    .flatMap(([panelId, panel]) => panel.tabs.map((tab) => ({ panelId, tab })))
    .find(
      ({ tab }) =>
        tab.trackView?.document.id === saved.document.id &&
        tab.trackView.workspaceRoot === saved.workspaceRoot &&
        (tab.trackView.path === saved.path || tab.trackView.path === saved.legacyPath)
    );
  if (mounted && mounted.tab.trackView?.revision !== saved.revision) {
    if (mounted.tab.isDirty)
      throw new Error(
        'This saved view changed on disk. Save or discard the open edits before reloading.'
      );
    const tabId = await openSavedTrackView(saved, {
      ...options,
      intoTabId: mounted.tab.id,
      commitGuard: () =>
        options.commitGuard?.() !== false &&
        !!useCanvasStore
          .getState()
          .panels[
            mounted.panelId
          ]?.tabs.some((t) => t.id === mounted.tab.id && !t.isDirty && t.trackView?.revision === mounted.tab.trackView?.revision),
    });
    useCanvasStore.getState().setActiveTab(mounted.panelId, tabId);
    useCanvasStore.getState().focusPanel(mounted.panelId);
    return tabId;
  }
  if (mounted) {
    useCanvasStore.getState().setActiveTab(mounted.panelId, mounted.tab.id);
    useCanvasStore.getState().focusPanel(mounted.panelId);
    return mounted.tab.id;
  }
  return openSavedTrackView(saved, options);
}

export async function openSavedTrackView(
  saved: SavedTrackView,
  options: OpenTrackViewOptions
): Promise<string> {
  assertCurrentRequest(options);
  return mountResolvedTrackView(requireResolvedTrackView(saved), options);
}

async function mountResolvedTrackView(
  saved: ResolvedSavedTrackView,
  options: OpenTrackViewOptions
) {
  const sequenceView = saved.document.sequenceView;
  if (sequenceView) {
    const unsupported = saved.document.state?.stack.find(
      (track) =>
        !['group', 'reference', 'sanger', 'alignment-row', 'consensus'].includes(track.kind) &&
        !(track.kind === 'quantitative' && 'projection' in track) &&
        !(
          track.kind === 'annotation' &&
          sequenceView.presentation?.sequenceAnnotationCatalogLayout?.tracks.some(
            (record) => record.id === track.sourceId
          )
        )
    );
    if (unsupported)
      throw new Error(
        'This sequence view contains ' +
          unsupported.kind +
          ' tracks that require indexed source support. The saved view is preserved.'
      );
    if (options.intoTabId) {
      await prepareTrackView(options.intoTabId, saved, () => assertCurrentRequest(options));
      assertCurrentRequest(options);
    }
    const store = useCanvasStore.getState();
    const identity = { type: 'sequence', sequenceDocument: sequenceView.reference } as const;
    const updates = {
      ...(options.trackViewSourceTab && { trackViewSourceTab: options.trackViewSourceTab }),
      label: saved.document.name,
      trackView: saved,
      loadStatus: 'loaded',
      viewState: { ...sequenceView.presentation },
      openingTrackViewPath: undefined,
      indexedGenome: undefined,
      isDirty: false,
    } as const;
    let tabId: string;
    if (options.intoTabId) {
      const panel = Object.values(store.panels).find((panel) =>
        panel.tabs.some((tab) => tab.id === options.intoTabId)
      );
      if (!panel) throw new Error('The destination tab was closed.');
      tabId = options.intoTabId;
      store.retargetTab(panel.id, tabId, identity, updates);
    } else {
      const result = presentDocument(
        { ...identity, entityId: savedSequenceViewTabId(saved), ...updates },
        options.placement
      );
      if (result.status !== 'presented') throw new Error('The destination panel was closed.');
      tabId = result.tabId;
    }
    await projectSavedTrackView(saved).catch(() => undefined);
    return tabId;
  }
  if (saved.document.fileIndexedView) {
    const source = saved.resolvedReference;
    const binding = saved.document.referenceBinding;
    if (source.kind !== 'project-file' || binding?.kind !== 'project-file')
      throw Error('The indexed project reference could not be verified.');
    const reference = saved.document.fileIndexedView.reference;
    const key = savedSequenceViewTabId(saved);
    const identity = { type: 'sequence' as const, sequenceDocument: reference };
    const document = indexedPresentation(saved.document);
    const { chrom } = document.reference.chromosomes[0];
    const updates = {
      ...(options.trackViewSourceTab && { trackViewSourceTab: options.trackViewSourceTab }),
      label: document.name,
      trackView: saved,
      openingTrackViewPath: undefined,
      loadStatus: 'indexed-pending' as const,
      isDirty: false,
      initialAnnotationMapperPolicy: document.annotation.policy,
      indexedGenome: {
        sourcePath: source.sourcePath,
        sourceExt: extensionForPath(source.sourcePath),
        chrom,
        fileReference: { binding, reference, project: saved.workspaceRoot },
        scope: document.scope,
        sequenceDataLayers: document.sequenceDataLayers,
        contactProjection: document.contactProjection,
        comparisonProjection: document.comparisonProjection,
        dataTracks: document.dataTracks,
        bamTracks: document.bamTracks,
        signalReadPileupViews: document.signalReadPileupViews,
        variantSource: document.variantSource,
        primerBindings: document.primerBindings,
        userAnnotations: document.userAnnotations,
      },
      viewState: {
        indexedViewport: document.viewport,
        indexedGenomeViewRestoreCommand: {
          id: crypto.randomUUID(),
          viewport: { kind: 'assembly-range' as const, ...document.viewport },
          annotationPolicy: document.annotation.policy,
          orderedAnnotationTrackIds: document.annotation.orderedTrackIds,
          visibleAnnotationTrackIds: restoredReferenceAnnotationVisibility(
            document.annotation.visibilityByTrackId,
            document.annotation.orderedTrackIds
          ),
        },
      },
    };
    if (options.intoTabId) {
      const store = useCanvasStore.getState();
      const panel = Object.values(store.panels).find((p) =>
        p.tabs.some((t) => t.id === options.intoTabId)
      );
      if (!panel) throw Error('The destination tab was closed.');
      store.retargetTab(panel.id, options.intoTabId, identity, updates);
      return options.intoTabId;
    }
    const result = presentDocument({ ...identity, entityId: key, ...updates }, options.placement);
    if (result.status !== 'presented') throw Error('The destination panel was closed.');
    return result.tabId;
  }
  saved = requireResolvedTrackView(await recoverScenarioTrackView(saved, options.signal));
  assertCurrentRequest(options);
  const document = indexedPresentation(saved.document);
  if (saved.resolvedReference?.kind !== 'prepared-assembly')
    throw Error('The indexed reference revision is unavailable.');
  const entry = saved.resolvedReference.entry;
  const savedIdentity = savedReferenceContentIdentity(
    document.reference,
    entry.referenceVersionHistory
  );
  const annotationsUpdated =
    savedIdentity &&
    entry.referenceIdentity &&
    referenceViewCompatibility(savedIdentity, entry.referenceIdentity).annotationsUpdated;
  const annotation =
    annotationsUpdated && entry.portableView
      ? {
          ...document.annotation,
          ...reconcileReferenceAnnotationTracks(document.annotation, entry.portableView.trackTypes),
        }
      : document.annotation;
  const tabId = await openAssembly(entry, {
    placement: options.placement,
    intoTabId: options.intoTabId,
    commitGuard: () => !options.signal?.aborted && options.commitGuard?.() !== false,
    savedView: saved,
    trackViewSourceTab: options.trackViewSourceTab,
    replacingView: options.replacingView,
    viewEntity: { id: savedSequenceViewTabId(saved), name: document.name },
    initialAnnotationMapperPolicy: document.annotation.policy,
    validateReference: (state) => assertTrackViewReference(document, state),
    restoreView: {
      scope: document.scope,
      sequenceDataLayers: document.sequenceDataLayers,
      contactProjection: document.contactProjection,
      comparisonProjection: document.comparisonProjection,
      dataTracks: document.dataTracks,
      bamTracks: document.bamTracks,
      signalReadPileupViews: document.signalReadPileupViews ?? [],
      variantSource: document.variantSource,
      primerBindings: document.primerBindings,
      userAnnotations: document.userAnnotations,
      indexedViewport: document.viewport,
      command: {
        id: crypto.randomUUID(),
        viewport: { kind: 'assembly-range', ...document.viewport },
        annotationPolicy: document.annotation.policy,
        orderedAnnotationTrackIds: [...annotation.orderedTrackIds],
        visibleAnnotationTrackIds: restoredReferenceAnnotationVisibility(
          annotation.visibilityByTrackId,
          annotation.orderedTrackIds
        ),
      },
    },
  });
  if (!tabId)
    throw withUserMessage(
      new Error('The reference could not be opened.'),
      'notice.the-reference-could-not-be-opened'
    );
  await projectSavedTrackView(saved).catch(() => undefined);
  return tabId;
}
