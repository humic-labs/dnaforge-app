import { savedSequenceViewTabId } from '../../shared/sequence-track-view-identity';
import { projectSavedTrackView as indexedPresentation } from '../../shared/track-view';
import { withUserMessage } from '@waypoint/user-messages';
import type { IndexedGenomeReferenceState } from '../../shared/indexed-genome';
import type { SavedTrackView, TrackViewDocument } from '../../shared/track-view';
import { presentDocument } from '../canvas/present-document';
import { useCanvasStore } from '../canvas/store';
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
    name: assembly.displayName,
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

export async function openTrackView(
  id: string,
  options: OpenTrackViewOptions = {}
): Promise<string> {
  assertCurrentRequest(options);
  const saved = await platform().trackViews.read(id);
  assertCurrentRequest(options);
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
    const store = useCanvasStore.getState();
    const identity = { type: 'sequence', sequenceDocument: sequenceView.reference } as const;
    const updates = {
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
  saved = await recoverScenarioTrackView(saved, options.signal);
  assertCurrentRequest(options);
  const document = indexedPresentation(saved.document);
  const referenceId = document.reference.assemblyId;
  const hosted = (await platform().referenceAssets.listHosted()).find(
    (entry) => entry.id === referenceId
  );
  assertCurrentRequest(options);
  let entry = hosted
    ? (
        await platform().referenceAssets.installHosted({
          catalogId: referenceId,
          themeMode: 'light',
          intent: 'open-view',
        })
      ).entry
    : (await platform().referenceAssets.listLocal()).find((entry) => entry.id === referenceId);
  if (hosted && entry && !Object.keys(entry.portableView?.assetGenerationsByTheme ?? {}).length) {
    entry = (
      await platform().referenceAssets.installHosted({
        catalogId: referenceId,
        themeMode: 'light',
        intent: 'require-ready',
      })
    ).entry;
  }
  assertCurrentRequest(options);
  if (!entry)
    throw new Error(
      `The reference for ${document.name} is unavailable. Add the same reference again to reopen this view.`
    );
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
  for (const [panelId, panel] of Object.entries(useCanvasStore.getState().panels)) {
    if (panel.tabs.some((tab) => tab.id === tabId)) {
      useCanvasStore.getState().updateTab(panelId, tabId, { trackView: saved, isDirty: false });
      break;
    }
  }
  await projectSavedTrackView(saved).catch(() => undefined);
  return tabId;
}
