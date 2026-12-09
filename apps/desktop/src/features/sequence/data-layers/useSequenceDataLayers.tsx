import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { resolveGenomicMarkup } from '@waypoint/genome-data';
import {
  PixiGenomicSignalTrackRenderer,
  type SupplementalLinearTrack,
} from '@waypoint/genome-renderer';
import {
  DIVERGING_COLOR_SCHEME_IDS,
  SCIENTIFIC_COLOR_PALETTES,
  type AnnotatedSequence,
  type DivergingColorSchemeId,
} from '@waypoint/sequence-utils';
import { platform } from '../../../platform';
import {
  fingerprintSequenceDataLayerAnnotations,
  sequenceDataLayerAnnotationCandidates,
} from '../../../shared/sequence-data-layer-annotations';
import { findContainingPathBoundary } from '@waypoint/scientific-artifacts/shared/path-boundary';
import {
  SEQUENCE_DATA_LAYERS_CHANGED,
  sequenceDataLayerPresentationSchema,
  type PublishedSequenceDataLayer,
  type SequenceDataLayerPresentation,
} from '../../../shared/sequence-data-layer';
import { useWorkspaceStore, type WorkspaceFolder } from '../../../stores/workspaceStore';
import { useCanvasStore } from '../../canvas/store';
import type { SequenceDataLayerViewSelection, Tab } from '../../canvas/types';
import { useDataColorScheme } from './data-color-scheme-store';
import { visibleSequenceDataLayerIds } from './sequence-data-layer-selection';

export type SequenceDataLayerTargetFingerprints = {
  sequenceFingerprint: string;
  annotationFingerprint: string;
};
type FingerprintState =
  | { kind: 'checking' }
  | { kind: 'ready'; capture: object; value: SequenceDataLayerTargetFingerprints }
  | { kind: 'error'; message: string };
type Resource =
  | { kind: 'loading'; key: string }
  | {
      kind: 'loaded';
      key: string;
      layers: readonly PublishedSequenceDataLayer[];
      errors: readonly { id: string; message: string }[];
    }
  | { kind: 'error'; key: string; message: string };

export interface SequenceDataLayerTrackRow {
  readonly id: string;
  readonly label: string;
  readonly visible: boolean;
  readonly samples: readonly { id: string; label: string }[];
  readonly presentation: SequenceDataLayerPresentation;
  readonly unavailable: string | null;
  readonly annotationColorsSupported?: boolean;
  readonly unit?: string;
  readonly valueKind?: 'numeric' | 'categorical';
  readonly categories?: readonly string[];
  readonly numericRange?: readonly [number, number];
}

export interface SequenceDataLayerTrackControls {
  readonly annotationSourceAliasesRequired?: boolean;
  readonly onAnnotationColorsSupportChange?: (supported: boolean) => void;
  readonly annotationColorsSupported?: boolean;
  readonly activeAnnotationLayerId?: string | null;
  readonly rows: readonly SequenceDataLayerTrackRow[];
  readonly errors: readonly string[];
  readonly onVisibilityChange: (layerId: string, visible: boolean) => void;
  readonly onPresentationChange: (
    layerId: string,
    presentation: SequenceDataLayerPresentation
  ) => void;
}

const EMPTY_TRACKS: readonly SupplementalLinearTrack[] = [];
const EMPTY_LAYERS: readonly PublishedSequenceDataLayer[] = [];
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

function sequenceDataLayerRowMetadata(
  layer: PublishedSequenceDataLayer,
  presentation: SequenceDataLayerPresentation
): Pick<SequenceDataLayerTrackRow, 'unit' | 'valueKind' | 'categories' | 'numericRange'> {
  const sample =
    layer.document.dataset.samples.find((candidate) => candidate.id === presentation.sampleId) ??
    layer.document.dataset.samples[0];
  const valueKind: 'numeric' | 'categorical' =
    layer.document.valueKind ??
    sample?.valueKind ??
    (presentation.style.colorScale.kind === 'categorical' ? 'categorical' : 'numeric');
  if (valueKind === 'categorical') {
    const categories = [
      ...new Set(
        (sample?.observations ?? []).flatMap((observation) => {
          const category =
            observation.category ?? (observation.value !== null ? String(observation.value) : null);
          return category !== null && category !== '' ? [category] : [];
        })
      ),
    ].sort();
    return {
      unit: layer.document.unit,
      valueKind,
      categories,
    };
  }
  let min = Infinity;
  let max = -Infinity;
  for (const observation of sample?.observations ?? []) {
    if (observation.value !== null && Number.isFinite(observation.value)) {
      if (observation.value < min) min = observation.value;
      if (observation.value > max) max = observation.value;
    }
  }
  return {
    unit: layer.document.unit,
    valueKind,
    ...(Number.isFinite(min) && Number.isFinite(max) ? { numericRange: [min, max] as const } : {}),
  };
}

function tabSourcePath(tab: Tab | undefined): string {
  const document = tab?.sequenceDocument;
  return (
    (document?.kind === 'managed-sequence'
      ? document.packageRoot
      : document?.kind === 'import-source-sequence'
        ? document.sourcePath
        : tab?.trackView?.workspaceRoot) ?? ''
  );
}

function sequenceDataLayerProjectFromPath(
  folders: readonly WorkspaceFolder[],
  path: string,
  selectedProject?: string
): string {
  if (path) return findContainingPathBoundary(folders, path)?.path ?? '';
  if (selectedProject && folders.some((folder) => folder.path === selectedProject))
    return selectedProject;
  return folders.length === 1 ? folders[0].path : '';
}

export function sequenceDataLayerProject(
  folders: readonly WorkspaceFolder[],
  tab: Tab | undefined,
  selectedProject?: string
): string {
  return sequenceDataLayerProjectFromPath(folders, tabSourcePath(tab), selectedProject);
}

function matchingDivergingSchemeId(colors: readonly string[]): DivergingColorSchemeId | undefined {
  return DIVERGING_COLOR_SCHEME_IDS.find((id) => {
    const candidate = SCIENTIFIC_COLOR_PALETTES[id].colors;
    return (
      candidate.length === colors.length &&
      candidate.every((color, index) => color.toLowerCase() === colors[index]?.toLowerCase())
    );
  });
}

function dataLayerSelectionKey(selection: SequenceDataLayerViewSelection | undefined): string {
  if (!selection) return '';
  const presentations = selection.presentationByLayerId
    ? Object.keys(selection.presentationByLayerId)
        .sort()
        .map((id) => [id, selection.presentationByLayerId![id]] as const)
    : undefined;
  return JSON.stringify([
    selection.project,
    selection.layerId,
    selection.visibleLayerIds,
    presentations,
  ]);
}

export function sequenceDataLayerRenderAvailability(
  layer: PublishedSequenceDataLayer,
  documentId: string,
  fingerprints: SequenceDataLayerTargetFingerprints | null,
  expectedRevision?: string
): string | null {
  if (!fingerprints) return 'Checking the displayed sequence.';
  if (layer.document.target.documentId !== documentId)
    return 'This layer belongs to another sequence.';
  if (expectedRevision !== undefined && layer.revision !== expectedRevision)
    return 'The saved dataset revision has changed. Restore its original artifact or choose this version explicitly.';
  if (layer.availability.status !== 'current')
    return `Saved layer unavailable: ${layer.availability.reason}.`;
  if (layer.document.target.sequenceFingerprint !== fingerprints.sequenceFingerprint)
    return 'The displayed sequence has changed. Save it and create a new mapping.';
  if (
    layer.document.target.annotationFingerprint !== undefined &&
    layer.document.target.annotationFingerprint !== fingerprints.annotationFingerprint
  )
    return 'The displayed annotations have changed. Save them and create a new mapping.';
  return null;
}

export async function fingerprintSequenceDataLayerTarget(
  sequence: AnnotatedSequence
): Promise<SequenceDataLayerTargetFingerprints> {
  const bytes = new TextEncoder().encode(sequence.sequence.toUpperCase());
  const [digest, annotationFingerprint] = await Promise.all([
    globalThis.crypto.subtle.digest('SHA-256', bytes),
    fingerprintSequenceDataLayerAnnotations(sequenceDataLayerAnnotationCandidates(sequence)),
  ]);
  return {
    sequenceFingerprint: `sha256:${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')}`,
    annotationFingerprint,
  };
}

export function useSequenceDataLayers({
  documentId,
  sequence: displayedSequence,
  dataLayerSourceSequence,
  selection,
  onSelectionChange,
  signalsSupported = true,
  enabled = true,
}: {
  documentId?: string;
  sequence: AnnotatedSequence;
  dataLayerSourceSequence?: AnnotatedSequence;
  selection?: SequenceDataLayerViewSelection;
  onSelectionChange: (selection: SequenceDataLayerViewSelection | null) => void;
  signalsSupported?: boolean;
  enabled?: boolean;
}) {
  const sequence = dataLayerSourceSequence ?? displayedSequence;
  const folders = useWorkspaceStore((state) => state.folders);
  const ownerTabId = useCanvasStore((state) => {
    for (const panel of Object.values(state.panels)) {
      const candidate = panel.tabs.find(
        (tab) => tab.entityId === documentId && tab.type === 'sequence'
      );
      if (candidate) return candidate.id;
    }
    return undefined;
  });
  const tabPath = useCanvasStore((state) => {
    for (const panel of Object.values(state.panels)) {
      const candidate = panel.tabs.find(
        (tab) => tab.entityId === documentId && tab.type === 'sequence'
      );
      if (candidate) return tabSourcePath(candidate);
    }
    return '';
  });
  const project = useMemo(
    () => sequenceDataLayerProjectFromPath(folders, tabPath, selection?.project),
    [folders, tabPath, selection?.project]
  );
  const [fingerprintState, setFingerprintState] = useState<FingerprintState>({ kind: 'checking' });
  const capture = useMemo(
    () => ({ documentId, sequence }),
    [
      documentId,
      sequence,
      sequence.sequence,
      sequence.annotations,
      sequence.circular,
      sequence.id,
      sequence.name,
      sequence.metadata,
      sequence.quality,
      sequence.length,
    ]
  );
  const fingerprints =
    fingerprintState.kind === 'ready' && fingerprintState.capture === capture
      ? fingerprintState.value
      : null;
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    setFingerprintState({ kind: 'checking' });
    void fingerprintSequenceDataLayerTarget(sequence).then(
      (value) => {
        if (current) setFingerprintState({ kind: 'ready', capture, value });
      },
      (error: unknown) => {
        if (current) setFingerprintState({ kind: 'error', message: messageOf(error) });
      }
    );
    return () => {
      current = false;
    };
  }, [capture, enabled]);

  const layers = useSavedSequenceDataLayers({
    documentId,
    project,
    fingerprints,
    selection,
    onSelectionChange,
    signalsSupported,
    enabled,
  });
  const fingerprintError =
    enabled && fingerprintState.kind === 'error' ? fingerprintState.message : null;
  const trackControls = useMemo<SequenceDataLayerTrackControls>(
    () =>
      fingerprintError
        ? {
            ...layers.trackControls,
            errors: [fingerprintError, ...layers.trackControls.errors],
          }
        : layers.trackControls,
    [fingerprintError, layers.trackControls]
  );
  return {
    ...layers,
    ownerTabId,
    trackControls,
  };
}

export function useSavedSequenceDataLayers({
  documentId,
  project,
  fingerprints: targetFingerprints,
  pinnedRevisions,
  selection,
  onSelectionChange,
  signalsSupported = true,
  enabled = true,
}: {
  documentId?: string;
  project: string;
  fingerprints: SequenceDataLayerTargetFingerprints | null;
  pinnedRevisions?: Readonly<Record<string, string>>;
  selection?: SequenceDataLayerViewSelection;
  onSelectionChange: (selection: SequenceDataLayerViewSelection | null) => void;
  signalsSupported?: boolean;
  enabled?: boolean;
}) {
  const fingerprints = useMemo(
    () => (targetFingerprints ? { ...targetFingerprints } : null),
    [targetFingerprints?.sequenceFingerprint, targetFingerprints?.annotationFingerprint]
  );
  const resourceKey = `${project}\0${documentId ?? ''}\0${fingerprints?.sequenceFingerprint ?? ''}\0${fingerprints?.annotationFingerprint ?? ''}`;
  const [resource, setResource] = useState<Resource>({ kind: 'loading', key: '' });
  const [refresh, setRefresh] = useState(0);
  const renderer = useMemo(() => new PixiGenomicSignalTrackRenderer(), []);

  useEffect(() => {
    const update = () => setRefresh((value) => value + 1);
    window.addEventListener(SEQUENCE_DATA_LAYERS_CHANGED, update);
    return () => window.removeEventListener(SEQUENCE_DATA_LAYERS_CHANGED, update);
  }, []);

  useEffect(() => {
    if (!enabled || !project || !documentId || !fingerprints) return;
    let current = true;
    setResource({ kind: 'loading', key: resourceKey });
    void platform()
      .sequenceDataLayers.run({ operation: 'list', project, targetDocumentId: documentId })
      .then((result) => {
        if (!current) return;
        if (result.status !== 'listed')
          throw new Error('The native layer owner returned an unexpected list result.');
        setResource({
          kind: 'loaded',
          key: resourceKey,
          layers: result.layers,
          errors: result.errors,
        });
      })
      .catch((error: unknown) => {
        if (current) setResource({ kind: 'error', key: resourceKey, message: messageOf(error) });
      });
    return () => {
      current = false;
    };
  }, [project, documentId, resourceKey, refresh, enabled]);

  const loaded =
    enabled && resource.kind === 'loaded' && resource.key === resourceKey ? resource : null;
  const layers = loaded?.layers ?? EMPTY_LAYERS;
  const defaultDivergingScheme = useDataColorScheme();
  const previousDefaultSchemeRef = useRef(defaultDivergingScheme);
  const rawCurrentSelection = selection?.project === project ? selection : undefined;
  const currentSelectionKey = dataLayerSelectionKey(rawCurrentSelection);
  const stableSelectionRef = useRef<{
    key: string;
    value: SequenceDataLayerViewSelection | undefined;
  }>({ key: '', value: undefined });
  if (stableSelectionRef.current.key !== currentSelectionKey) {
    stableSelectionRef.current = { key: currentSelectionKey, value: rawCurrentSelection };
  }
  const currentSelection = stableSelectionRef.current.value;
  const presentations = currentSelection?.presentationByLayerId;
  const visibleLayerIds = useMemo(
    () =>
      visibleSequenceDataLayerIds(
        currentSelection,
        [...layers].sort((a, b) => b.document.createdAt.localeCompare(a.document.createdAt))[0]
          ?.document.id
      ),
    [currentSelection, layers]
  );
  const validatedPresentations = useMemo(
    () =>
      new Map(
        layers.map((layer) => {
          const retained = sequenceDataLayerPresentationSchema.safeParse(
            presentations?.[layer.document.id]
          );
          if (
            retained.success &&
            layer.document.dataset.samples.some((sample) => sample.id === retained.data.sampleId)
          ) {
            return [layer.document.id, retained.data] as const;
          }
          const saved = layer.document.presentation;
          const scale = saved.style.colorScale;
          if (scale.kind === 'diverging' && matchingDivergingSchemeId(scale.colors) !== undefined) {
            const preferredColors = [...SCIENTIFIC_COLOR_PALETTES[defaultDivergingScheme].colors];
            const alreadyPreferred =
              scale.colors.length === preferredColors.length &&
              scale.colors.every(
                (color, index) => color.toLowerCase() === preferredColors[index]?.toLowerCase()
              );
            if (!alreadyPreferred) {
              return [
                layer.document.id,
                {
                  ...saved,
                  style: {
                    ...saved.style,
                    colorScale: {
                      ...scale,
                      colors: preferredColors,
                    },
                  },
                },
              ] as const;
            }
          }
          return [layer.document.id, saved] as const;
        })
      ),
    [layers, presentations, defaultDivergingScheme]
  );
  const resolvedLayers = useMemo(() => {
    if (!enabled || !documentId) return [];
    return visibleLayerIds.flatMap((id) => {
      const layer = layers.find((candidate) => candidate.document.id === id);
      if (
        !layer ||
        sequenceDataLayerRenderAvailability(
          layer,
          documentId,
          fingerprints,
          pinnedRevisions?.[layer.document.id]
        )
      )
        return [];
      const document = layer.document;
      const presentation = validatedPresentations.get(id) ?? document.presentation;
      return [
        {
          layer,
          presentation,
          resolved: resolveGenomicMarkup({
            dataset: document.dataset,
            sampleId: presentation.sampleId,
            window: {
              reference: document.dataset.reference,
              start: 0,
              end: document.target.length,
            },
            style: presentation.style,
            ...(document.annotationAggregation === 'mean'
              ? { annotationAggregation: 'mean' as const }
              : {}),
          }),
        },
      ];
    });
  }, [
    visibleLayerIds,
    layers,
    validatedPresentations,
    fingerprints,
    pinnedRevisions,
    documentId,
    enabled,
  ]);
  const tracks = useMemo<readonly SupplementalLinearTrack[]>(
    () =>
      signalsSupported && resolvedLayers.length > 0
        ? resolvedLayers.flatMap(({ layer, presentation, resolved }, index) =>
            presentation.signalVisible
              ? [
                  {
                    track: {
                      id: `sequence-data-${layer.document.id}`,
                      type: renderer.type,
                      order: 999 + index,
                      visible: true,
                      assemblyId: resolved.reference.id,
                      label: layer.document.label,
                      zone: 'below-legacy' as const,
                      sizing: {
                        kind: 'fixed' as const,
                        pixels: renderer.getTrackHeight(resolved),
                      },
                    },
                    renderer,
                    data: resolved,
                  },
                ]
              : []
          )
        : EMPTY_TRACKS,
    [resolvedLayers, signalsSupported, renderer]
  );
  const annotationBindings = useMemo(() => {
    let colors: Map<string, string> | undefined;
    let missingColor: string | undefined;
    let activeLayerId: string | null = null;
    for (const { layer, presentation, resolved } of resolvedLayers) {
      if (!presentation.annotationColors || presentation.style.geometry === 'matrix') continue;
      colors ??= new Map();
      for (const [id, color] of resolved.annotationColors) colors.set(id, color);
      missingColor = presentation.style.colorScale.missingColor;
      activeLayerId = layer.document.id;
    }
    return { colors, missingColor, activeLayerId };
  }, [resolvedLayers]);
  const selectionStateRef = useRef<{
    visibleLayerIds: readonly string[];
    presentations: Readonly<Record<string, SequenceDataLayerPresentation>> | undefined;
    layerId: string | null;
  }>({
    visibleLayerIds,
    presentations,
    layerId: currentSelection?.layerId ?? visibleLayerIds.at(-1) ?? null,
  });
  selectionStateRef.current = {
    visibleLayerIds,
    presentations,
    layerId: currentSelection?.layerId ?? visibleLayerIds.at(-1) ?? null,
  };
  useEffect(() => {
    const previous = previousDefaultSchemeRef.current;
    previousDefaultSchemeRef.current = defaultDivergingScheme;
    if (previous === defaultDivergingScheme) return;
    const current = selectionStateRef.current;
    if (!current.presentations || !project) return;
    const nextColors = [...SCIENTIFIC_COLOR_PALETTES[defaultDivergingScheme].colors];
    let changed = false;
    const nextPresentations: Record<string, SequenceDataLayerPresentation> = {
      ...current.presentations,
    };
    for (const [layerId, pres] of Object.entries(current.presentations)) {
      const scale = pres.style.colorScale;
      if (scale.kind !== 'diverging') continue;
      const matched = matchingDivergingSchemeId(scale.colors);
      if (matched === previous || matched === 'balance') {
        nextPresentations[layerId] = {
          ...pres,
          style: {
            ...pres.style,
            colorScale: { ...scale, colors: nextColors },
          },
        };
        changed = true;
      }
    }
    if (!changed) return;
    selectionStateRef.current = { ...current, presentations: nextPresentations };
    onSelectionChange({
      project,
      layerId: current.layerId,
      visibleLayerIds: current.visibleLayerIds,
      presentationByLayerId: nextPresentations,
    });
  }, [defaultDivergingScheme, onSelectionChange, project]);
  const onVisibilityChange = useCallback(
    (layerId: string, visible: boolean) => {
      if (!layers.some((layer) => layer.document.id === layerId)) return;
      const current = selectionStateRef.current;
      const nextIds = visible
        ? [...current.visibleLayerIds.filter((id) => id !== layerId), layerId]
        : current.visibleLayerIds.filter((id) => id !== layerId);
      if (nextIds.length > 64) return;
      const nextLayerId = visible ? layerId : (nextIds.at(-1) ?? null);
      selectionStateRef.current = {
        ...current,
        visibleLayerIds: nextIds,
        layerId: nextLayerId,
      };
      onSelectionChange({
        project,
        layerId: nextLayerId,
        visibleLayerIds: nextIds,
        ...(current.presentations ? { presentationByLayerId: current.presentations } : {}),
      });
    },
    [layers, onSelectionChange, project]
  );
  const onPresentationChange = useCallback(
    (layerId: string, next: SequenceDataLayerPresentation) => {
      const layer = layers.find((candidate) => candidate.document.id === layerId);
      const parsed = sequenceDataLayerPresentationSchema.safeParse(next);
      if (
        !layer ||
        !parsed.success ||
        !layer.document.dataset.samples.some((sample) => sample.id === next.sampleId)
      )
        return;
      const current = selectionStateRef.current;
      const nextPresentations = { ...current.presentations, [layerId]: parsed.data };
      selectionStateRef.current = {
        ...current,
        presentations: nextPresentations,
      };
      onSelectionChange({
        project,
        layerId: current.layerId,
        visibleLayerIds: current.visibleLayerIds,
        presentationByLayerId: nextPresentations,
      });
    },
    [layers, onSelectionChange, project]
  );
  const resourceError =
    enabled && resource.kind === 'error' && resource.key === resourceKey ? resource.message : null;
  const trackControls = useMemo<SequenceDataLayerTrackControls>(
    () => ({
      activeAnnotationLayerId: annotationBindings.activeLayerId,
      rows: layers.map((layer) => {
        const presentation =
          validatedPresentations.get(layer.document.id) ?? layer.document.presentation;
        return {
          id: layer.document.id,
          label: layer.document.label,
          visible: visibleLayerIds.includes(layer.document.id),
          samples: layer.document.dataset.samples.map(({ id, label }) => ({ id, label })),
          presentation,
          annotationColorsSupported: layer.document.mapping.kind === 'annotation',
          ...sequenceDataLayerRowMetadata(layer, presentation),
          unavailable: documentId
            ? sequenceDataLayerRenderAvailability(
                layer,
                documentId,
                fingerprints,
                pinnedRevisions?.[layer.document.id]
              )
            : null,
        };
      }),
      errors: [
        ...(resourceError ? [resourceError] : []),
        ...(loaded?.errors.map((error) => error.message) ?? []),
      ],
      onVisibilityChange,
      onPresentationChange,
    }),
    [
      annotationBindings.activeLayerId,
      layers,
      validatedPresentations,
      visibleLayerIds,
      documentId,
      fingerprints,
      pinnedRevisions,
      resourceError,
      loaded?.errors,
      onVisibilityChange,
      onPresentationChange,
    ]
  );
  return {
    loadedLayers: loaded?.layers ?? null,
    trackControls,
    tracks,
    annotationColorsByIdentity: annotationBindings.colors,
    missingColor: annotationBindings.missingColor,
  };
}
