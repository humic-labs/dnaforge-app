import { useAlignmentSignals } from '../use-alignment-signals';
import { editUnsavedSequenceTrack } from '../unsaved-sequence-tracks';
import { sha256Hex } from '../../../shared/sha256-sync';
import { TrackGroupingSwitcher, type GroupingVariant } from './TrackGroupingSwitcher';
import './track-grouping-styles.css';
import './grouping-layouts.css';
import { CloneFocusControls } from './CloneFocusControls';
import { SequenceReadTrackGutter } from './SequenceReadTrackGutter';
import { FeatureJump, MutationLegend, SampleAnnotationSettings, type FrameshiftStyle } from './SampleAnnotationSettings';
import { groupHeader } from './sequence-group-header';
import {
  applyTrackInstanceCommand,
  bindTrackControlRows,
  visibleTrackIds,
  alignmentFrame,
  bindTrackSource,
  readFrame,
  referenceFrame,
  equalTrackFrames,
  type TrackInstance,
  type TrackInstanceCommand,
  type TrackStack,
} from '@waypoint/genome-data';
import { editSequenceTrackView, type SequenceReadView } from '../sequence-track-view';
import { SequenceContextMenu } from '@waypoint/ui-components';
import { formatShortcut } from '@waypoint/ui-components/keyboard';
import { matchesAppShortcut, shortcutChord } from '../../../keyboard/shortcutRegistry';
import { usePresentationOverlay } from '../../../presentation/PresentationSurface';
import { toUserMessage } from '@waypoint/user-messages';
import type { SharedSequenceColumnNavigation } from './alignment-mutation-navigation';
import { projectSampleAnnotations } from './sample-annotation-projection';
import { buildAlignmentCodingProjection } from './alignment-coding-genome';
import {
  computeAlignmentCdsComparison,
  presentAlignmentCdsComparison,
  rebindCdsAnnotationColors,
  type CdsComparisonLayout,
} from './alignment-cds-comparison';
import {
  DEFAULT_EDITOR_CONFIG,
  MAX_ZOOM,
  MIN_ZOOM,
  useHoveredCodon,
  useHoveredCodonStore,
  useSelectedCodons,
  type HoveredCodonKey,
} from '@waypoint/workspace-editor';
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { ComponentProps, PointerEvent as ReactPointerEvent } from 'react';
import { inputTargetAllows, subscribeInputRevocation } from '@waypoint/platform/input-ownership';
import type { ResolvedDataColor } from '@waypoint/sequence-utils/rendering';
import type { CoordinateSpace, AnnotationStateIdentity } from '@waypoint/workspace-editor';
import { reverseComplement, type AnnotatedSequence, type Annotation } from '@waypoint/sequence-utils';
import {
  CDS_MUTATION_MARKUP,
  REFERENCE_CDS_PALETTES,
  type ReferenceCdsPalette,
  sequenceEditMarkupStyle,
} from '@waypoint/sequence-utils/sequence-edit-markup';
import type { ParsedPlasmid } from '@waypoint/plasmid-viewer';
import { convertPlasmid } from '@waypoint/plasmid-viewer';
import {
  PixiSequenceReadTrackRenderer,
  PixiQuantitativeTrackRenderer,
  SEQUENCE_READ_TRACK_TYPE,
  publishTrackInstanceData,
  renderTrackInstance,
  type SampleAnnotationBand,
  type AnnotationChangeDecoration,
  type LinearSequencePresentation,
  type RenderState,
  type Genome,
} from '@waypoint/genome-renderer';
import { useDarkMode } from '../../../context/DarkModeContext';
import { useAttachedReadsStore } from '../tracks/attached-reads-store';
import { getTraceData } from '../tracks/SequenceTracksView';
import {
  buildSharedSequenceReadScene,
  bindSequenceReadScene,
  type SharedAlignmentLane,
  type SharedSequenceReadScene,
  type SharedSequenceReadLane,
  type SharedSequenceAxis,
} from './shared-sequence-read-model';
import {
  IndexedGenomeTileNativeMap,
  sameSelectionRow,
  type IndexedGenomeTileNativeMapHandle,
  type IndexedGenomeSelectedAnnotation,
  type IndexedGenomeContextMenuHandler,
} from './IndexedGenomeTileNativeMap';
import {
  buildNativeSequenceComparisonScene,
  remapNativeSequenceComparisonColors,
  mapSequenceComparisonDataColors,
  type ComparisonColorOverrides,
  type SequenceComparisonColorTarget,
} from './native-sequence-comparison';
import { alignmentColumnChanges, annotationDnaData } from './alignment-annotation-data';
import { annotationDnaColors, comparisonChangeColor } from './sequence-comparison-colors';
import { ComparisonColorControls } from './ComparisonColorControls';
import { SequenceComparisonKey } from './SequenceComparisonKey';
import type { SequenceComparisonInput } from './sequence-comparison-input';
import {
  readGapAt,
  sampleColumnForSharedColumn,
  projectSelectedColumns,
  primaryBiologicalSelectionForColumns,
  primaryColumnSelectionForBiological,
  readSelectionForColumns,
} from './shared-sequence-read-selection';
import {
  beginSangerReadView,
  getSangerReadBinding,
  subscribeToSangerReadBinding,
  type SangerReadPaintReceipt,
} from '../sanger-read-lifecycle-telemetry';
import type { SangerReadViewportKind } from '../../../shared/sanger-read-telemetry-vocab';

interface SharedSequenceReadViewerProps {
  readonly sequence: AnnotatedSequence;
  readonly plasmid: ParsedPlasmid;
  readonly coordinateSpace?: CoordinateSpace;
  readonly readView?: SequenceReadView;
  readonly alignmentLanes?: ReadonlyArray<SharedAlignmentLane>;
  readonly comparison?: SequenceComparisonInput;
  readonly comparisonDataColors?: readonly ResolvedDataColor<SequenceComparisonColorTarget>[];
  readonly trackOwnerId?: string;
  readonly changedAnnotationNames?: ReadonlySet<string>;
  readonly hideReverseComplement?: boolean;
  readonly selectedAnnotation?: AnnotationStateIdentity | null;
  readonly onSelectedAnnotationChange?: (annotation: AnnotationStateIdentity | null) => void;
  readonly onSelectionClear?: () => void;
  readonly onCopyReference?: (
    range: { start: number; end: number; wraps?: boolean },
    bases: string
  ) => void;
  readonly selectionSource?: 'before' | 'after';
  readonly onSelectionSourceChange?: (source: 'before' | 'after') => void;
  readonly onComparisonContextMenu?: (
    event: MouseEvent,
    source: 'before' | 'after',
    range: { start: number; end: number } | null,
    position: number | null
  ) => void;
  readonly onSequenceContextMenu?: (
    event: MouseEvent,
    range: { start: number; end: number } | null,
    info: { position: number | null; isOnNucleotideRow: boolean; annotation: Annotation | null }
  ) => void;
  readonly columnNavigation?: SharedSequenceColumnNavigation;
  readonly selection: { start: number; end: number; wraps?: boolean } | null;
  readonly onSelectionChange: (selection: { start: number; end: number } | null) => void;
  readonly onViewportChange: (range: { start: number; end: number; centerColumn?: number }) => void;
  readonly scrollToPosition?: number | null;
  readonly scrollCommandId?: number | null;
  readonly scrollCommandRequestId?: number | string | null;
  readonly onScrollToPositionComplete?: () => void;
  readonly zoomPercent: number;
  readonly aaColorScheme?: string;
  readonly showTranslation?: boolean;
  readonly showResidueNumbers?: boolean;
  readonly onZoomChange?: (zoomPercent: number) => void;
}

const EMPTY_READS: never[] = [];
const DEFAULT_COMPARISON_COLORS: ComparisonColorOverrides = {};

function previewCdsPalette(style: FrameshiftStyle, dark: boolean): ReferenceCdsPalette {
  const palette = REFERENCE_CDS_PALETTES[dark ? 'dark' : 'light'];
  if (style === 'Classic orange') return palette;
  if (style === 'Blue') return { ...palette, junction: dark ? 0x3b6481 : 0x84afcf, shifted: dark ? 0x334856 : 0xdce9f2 };
  return { ...palette, junction: dark ? 0x94563b : 0xe39b71, shifted: dark ? 0x504039 : 0xf1dfd4 };
}

const FINAL_CDS_KEY = [
  ['Substitution', CDS_MUTATION_MARKUP.substitution.background.color],
  ['Insertion', CDS_MUTATION_MARKUP.inserted.background.color],
  ['Frameshift', CDS_MUTATION_MARKUP.frameshifted.background.color],
  ['New stop', CDS_MUTATION_MARKUP.prematureStop.background.color],
] as const;

function sceneFor(
  sequence: AnnotatedSequence,
  genome: Genome,
  coordinateSpace: CoordinateSpace | undefined,
  alignmentLanes: ReadonlyArray<SharedAlignmentLane> | undefined,
  attachedReads: ReturnType<typeof useAttachedReadsStore.getState>['attachedBySequenceId'][string]
): { scene: SharedSequenceReadScene; error: null } | { scene: null; error: string } {
  try {
    const directTrace = getTraceData(sequence);
    return {
      scene: buildSharedSequenceReadScene({
        genome,
        documentId: sequence.id,
        coordinateSpace,
        alignmentLanes,
        directRead: directTrace
          ? { trace: directTrace, sequence: sequence.sequence, quality: sequence.quality }
          : undefined,
        attachedReads,
      }),
      error: null,
    };
  } catch (error) {
    return { scene: null, error: toUserMessage(error, 'sequence.failed') };
  }
}

export function SharedSequenceReadViewer({
  sequence,
  plasmid,
  coordinateSpace,
  readView,
  alignmentLanes,
  comparison,
  comparisonDataColors,
  changedAnnotationNames,
  hideReverseComplement,
  selectedAnnotation,
  onSelectedAnnotationChange,
  onSelectionClear,
  onCopyReference,
  selectionSource = 'after',
  onSelectionSourceChange,
  onComparisonContextMenu,
  onSequenceContextMenu,
  columnNavigation,
  selection,
  onSelectionChange,
  onViewportChange,
  scrollToPosition,
  scrollCommandId,
  scrollCommandRequestId,
  onScrollToPositionComplete,
  zoomPercent,
  aaColorScheme,
  showTranslation = true,
  showResidueNumbers = false,
  onZoomChange,
}: SharedSequenceReadViewerProps) {
  const { darkMode } = useDarkMode();
  const cdsLayout: CdsComparisonLayout = 'diff';
  const [colorState, setColorState] = useState<{ id: string; colors: ComparisonColorOverrides }>({
    id: '',
    colors: DEFAULT_COMPARISON_COLORS,
  });
  const colorOwnerId = comparison?.id ?? `${sequence.id}:alignment`;
  const comparisonColors =
    colorState.id === colorOwnerId ? colorState.colors : DEFAULT_COMPARISON_COLORS;
  const attachedReads = useAttachedReadsStore((state) =>
    readView?.saved ? readView.attachments ?? EMPTY_READS : state.attachedBySequenceId[sequence.id] ?? EMPTY_READS
  );
  const biologicalGenome = useMemo(
    () => comparison?.after ?? convertPlasmid(plasmid),
    [comparison, plasmid]
  );
  const {
    scene: loadedScene,
    error,
    nativeComparison: baseComparison,
  } = useMemo(() => {
    if (!comparison) {
      return {
        ...sceneFor(sequence, biologicalGenome, coordinateSpace, alignmentLanes, attachedReads),
        nativeComparison: null,
      };
    }
    try {
      const nativeComparison = buildNativeSequenceComparisonScene(comparison);
      const sourceAxis = nativeComparison.beforeAxis;
      return {
        scene: {
          ...nativeComparison.scene,
          genome: {
            ...nativeComparison.scene.genome,
            formatRulerLabel: (column: number) => {
              const base = sourceAxis.columnToBio(column);
              return base === null ? null : String(comparison.referenceOrigin + base + 1);
            },
          },
        },
        nativeComparison,
        error: null,
      };
    } catch (error) {
      return {
        scene: null,
        nativeComparison: null,
        error: toUserMessage(error, 'sequence.failed'),
      };
    }
  }, [sequence, biologicalGenome, coordinateSpace, alignmentLanes, attachedReads, comparison]);
  const [preview, setPreview] = useState<TrackInstanceCommand | null>(null);
  const installedStack = useRef<TrackStack | undefined>(undefined);
  const presentedStack = useMemo(() => {
    const stack = readView?.stack;
    if (!preview || !stack) return stack;
    try { return applyTrackInstanceCommand(stack, preview); }
    catch { return stack; }
  }, [readView?.stack,preview]);
  const visibleIds = useMemo(
    () => presentedStack && visibleTrackIds(presentedStack),
    [presentedStack]
  );
  const bindScene = useMemo(
    () => loadedScene && bindSequenceReadScene(loadedScene, sequence.id),
    [loadedScene, sequence.id]
  );
  const sourceScene = useMemo(
    () => bindScene && bindScene(comparison ? undefined : readView?.stack),
    [bindScene, comparison, readView?.stack]
  );
  const nativeComparison = useMemo(() => {
    if (!baseComparison) return null;
    const defaults = remapNativeSequenceComparisonColors(baseComparison, comparisonColors);
    if (!comparisonDataColors) return defaults;
    return mapSequenceComparisonDataColors(defaults, {
      records: comparisonDataColors,
      bindings: comparisonDataColors.map(({ target }, inputIndex) => ({ inputIndex, target })),
      color: (resolved) => resolved.color,
    });
  }, [baseComparison, comparisonColors, comparisonDataColors]);
  const fileAlignmentData = useMemo(() => {
    if (
      !sourceScene ||
      comparison ||
      readView ||
      coordinateSpace?.mode !== 'gapped' ||
      (alignmentLanes?.length ?? 1) > 1
    )
      return null;
    const reference = sourceScene.genome.sequence!;
    const query = coordinateSpace.alignedQuery!;
    const records = (sourceScene.genome.features ?? []).map((feature) => ({
      featureId: feature.id,
      ...annotationDnaData(feature, reference, query),
    }));
    return { scene: sourceScene, records, changes: alignmentColumnChanges(reference, query) };
  }, [sourceScene, comparison, coordinateSpace, alignmentLanes, readView]);
  const fileAlignment = useMemo(() => {
    if (!fileAlignmentData) return null;
    const appearance = {
      scene: fileAlignmentData.scene,
      annotationColors: annotationDnaColors(fileAlignmentData.records, comparisonColors),
      annotationChangeDecorations: new Map<number, AnnotationChangeDecoration>(),
      nucleotideChanges: fileAlignmentData.changes.map((change) => ({
        ...change,
        color: comparisonChangeColor(change.kind, comparisonColors),
        ...(comparisonColors[change.kind] !== undefined
          ? {
              style: sequenceEditMarkupStyle(
                change.kind,
                comparisonChangeColor(change.kind, comparisonColors)
              ),
            }
          : {}),
      })),
    };
    return comparisonDataColors
      ? mapSequenceComparisonDataColors(appearance, {
          records: comparisonDataColors,
          bindings: comparisonDataColors.map(({ target }, inputIndex) => ({ inputIndex, target })),
          color: (resolved) => resolved.color,
        })
      : appearance;
  }, [fileAlignmentData, comparisonColors, comparisonDataColors]);
  type HighlightRow = NonNullable<RenderState['highlightRow']>;
  type Columns = { start: number; end: number };
  const [pickedRow, setPickedRow] = useState<{
    documentId: string;
    savedViewId: string | undefined;
    axisSequence: string | undefined;
    laneId?: string;
    row: HighlightRow;
    columns: Columns;
    navigationId: number | undefined;
    reference: Columns | null;
  } | null>(null);
  const savedAlignment = !!readView?.saved && !comparison && coordinateSpace?.mode === 'gapped';
  const sampleComparison = readView?.sampleComparison;
  const [groupingChoice, setGroupingChoice] = useState<GroupingVariant>('owners');
  const hasGroups = readView?.stack.some(track => track.kind === 'group');
  const groupingVariant = hasGroups ? groupingChoice : undefined;
  const wideGroupSpacing = groupingVariant === 'space';
  const comparisonGroup = sampleComparison?.groupId;
  const contextConsensusIds = sampleComparison?.contextConsensusIds;
  const sourceBands = useMemo(() => {
    const bands = new Map<string, SampleAnnotationBand>();
    if (!savedAlignment || !alignmentLanes || !loadedScene) return bands;
    const contextSources = new Set(
      sourceScene?.lanes
        .filter(lane => contextConsensusIds?.has(lane.id))
        .map(lane => lane.sourceLaneId ?? lane.id)
    );
    for (const lane of alignmentLanes) {
      if (lane.sourceForConsensus || contextSources.has(lane.id)) continue;
      const band = projectSampleAnnotations(biologicalGenome, loadedScene.axis, lane);
      if (band.length) bands.set(lane.id, band);
    }
    return bands;
  }, [biologicalGenome, loadedScene, alignmentLanes, savedAlignment, contextConsensusIds, sourceScene]);
  const sampleBands = useMemo(() => {
    const bands = new Map<string, SampleAnnotationBand>();
    for (const lane of sourceScene?.lanes ?? []) {
      const band = sourceBands.get(lane.sourceLaneId ?? lane.id);
      if (band) bands.set(lane.id, band);
    }
    return bands;
  }, [sourceScene, sourceBands]);
  const sampleLabelsByTrackId = useMemo(() => {
    const labels = new Map(alignmentLanes?.map(lane => [lane.id, lane.sample?.label ?? lane.label]));
    return new Map(sourceScene?.lanes.map(lane => [lane.id, labels.get(lane.sourceLaneId ?? lane.id) ?? lane.label]));
  }, [alignmentLanes, sourceScene]);
  const [palettePreview, setPalettePreview] = useState<FrameshiftStyle>('Copper');
  const palette = useMemo(() => import.meta.env.DEV
    ? previewCdsPalette(palettePreview, darkMode)
    : REFERENCE_CDS_PALETTES[darkMode ? 'dark' : 'light'], [darkMode, palettePreview]);
  const readPayloads = useMemo(() => new Map(sourceScene?.lanes.map(lane => {
    const sampleAnnotations = sampleBands.get(lane.id);
    const payload = sampleAnnotations ? {
      ...lane,
      sampleAnnotations,
      sampleAnnotationPalette: palette,
      sampleShowTranslation: showTranslation,
      sampleAminoAcidColorScheme: aaColorScheme ?? 'rasmol',
    } : lane;
    return [lane.id, payload] as const;
  })), [sourceScene, sampleBands, palette, showTranslation, aaColorScheme]);
  const codingProjection = useMemo(() => {
    if (!sourceScene) return null;
    if (comparison && !comparison.after.features?.length && baseComparison) {
      const inherited = buildAlignmentCodingProjection(
        comparison.before,
        {
          mode: 'gapped',
          gappedSequence: comparison.oldGapped,
          alignedQuery: comparison.newGapped,
        },
        baseComparison.beforeAxis
      );
      return { ...inherited, genome: { ...comparison.after, features: inherited.genome.features } };
    }
    if (!comparison && !savedAlignment && coordinateSpace?.mode === 'gapped') {
      return buildAlignmentCodingProjection(biologicalGenome, coordinateSpace, sourceScene.axis);
    }
    return { genome: biologicalGenome, axis: sourceScene.axis };
  }, [sourceScene, comparison, baseComparison, coordinateSpace, biologicalGenome, savedAlignment]);
  const cdsModel = useMemo(() => {
    if (savedAlignment || !sourceScene || !codingProjection || (!comparison && coordinateSpace?.mode !== 'gapped'))
      return null;
    const reference = baseComparison
      ? { genome: baseComparison.referenceCodingGenome, axis: baseComparison.beforeAxis }
      : { genome: biologicalGenome, axis: sourceScene.axis };
    return computeAlignmentCdsComparison(reference, codingProjection);
  }, [
    sourceScene,
    codingProjection,
    comparison,
    coordinateSpace,
    baseComparison,
    biologicalGenome,
    savedAlignment,
  ]);
  const cdsPresentation = useMemo(
    () =>
      sourceScene && cdsModel?.pairs.length
        ? presentAlignmentCdsComparison(sourceScene, cdsModel, cdsLayout)
        : null,
    [sourceScene, cdsModel, cdsLayout]
  );
  const scene = cdsPresentation?.scene ?? sourceScene;
  const sequencePresentation = useMemo((): LinearSequencePresentation | undefined => {
    if (!scene || !codingProjection) return undefined;
    const alignedQuery =
      comparison?.oldGapped ??
      (!readView && coordinateSpace?.mode === 'gapped' && (alignmentLanes?.length ?? 1) <= 1
        ? coordinateSpace.alignedQuery
        : undefined);
    return {
      compactReferenceTrack: !!readView,
      minSequencePixelsPerBp: (DEFAULT_EDITOR_CONFIG.charWidth * MIN_ZOOM) / 100,
      maxSequencePixelsPerBp: (DEFAULT_EDITOR_CONFIG.charWidth * MAX_ZOOM) / 100,
      cdsSizing: 'canvas',
      aminoAcidColorScheme: aaColorScheme ?? 'rasmol',
      showTranslation,
      cdsComparisonLayout: cdsPresentation ? cdsLayout : undefined,
      codingFeatures: cdsPresentation?.codingFeatures,
      referenceCoding: baseComparison
        ? {
            genome: baseComparison.referenceCodingGenome,
            bioToColumn: baseComparison.beforeAxis.bioToColumn,
            columnToBio: baseComparison.beforeAxis.columnToBio,
          }
        : coordinateSpace?.mode === 'gapped'
          ? {
              genome: biologicalGenome,
              bioToColumn: scene.axis.bioToColumn,
              columnToBio: scene.axis.columnToBio,
            }
          : undefined,
      showReverseComplement:
        !hideReverseComplement && (!coordinateSpace || !!readView) && !comparison,
      alignedQuery,
      referenceRow: fileAlignment ? 'forward' : 'secondary',
      nucleotideChanges: (nativeComparison ?? fileAlignment)?.nucleotideChanges,
      annotationColors: rebindCdsAnnotationColors(
        scene.genome.features ?? [],
        (nativeComparison ?? fileAlignment)?.annotationColors
      ),
      annotationUnchangedColor: comparisonChangeColor('unchanged', comparisonColors),
      biologicalGenome: cdsModel?.query.genome ?? codingProjection.genome,
      bioToColumn: codingProjection.axis.bioToColumn,
      columnToBio: codingProjection.axis.columnToBio,
    };
  }, [
    scene,
    comparison,
    nativeComparison,
    baseComparison,
    fileAlignment,
    coordinateSpace,
    alignmentLanes,
    codingProjection,
    biologicalGenome,
    aaColorScheme,
    showTranslation,
    cdsPresentation,
    cdsLayout,
    cdsModel,
    hideReverseComplement,
    readView,
    comparisonColors,
  ]);
  const annotationChangeDecorations = useMemo(() => {
    if (nativeComparison)
      return new Map(
        [...nativeComparison.annotationChangeDecorations].filter(
          ([, decoration]) => decoration.kind === 'removed'
        )
      );
    if (fileAlignment) return fileAlignment.annotationChangeDecorations;
    const changes = new Map<number, AnnotationChangeDecoration>();
    for (const feature of scene?.genome.features ?? []) {
      if (changedAnnotationNames?.has(feature.displayName))
        changes.set(feature.id, { kind: 'modified' });
    }
    return changes;
  }, [nativeComparison, fileAlignment, scene, changedAnnotationNames]);
  const [dismissedColumnSelection, setDismissedColumnSelection] = useState<number | null>(null);
  const dismissColumnSelection = useCallback(() => {
    if (columnNavigation?.selection) setDismissedColumnSelection(columnNavigation.requestId);
  }, [columnNavigation]);
  const selectionSourceRef = useRef(selectionSource);
  selectionSourceRef.current = selectionSource;
  const selectionAxis = nativeComparison
    ? nativeComparison[selectionSource === 'before' ? 'beforeAxis' : 'afterAxis']
    : scene?.axis;
  const codonAxis = nativeComparison?.beforeAxis ?? scene?.axis;
  const hoveredCodonStore = useHoveredCodonStore();
  const hoveredCodon = useHoveredCodon();
  const selectedCodons = useSelectedCodons();
  const ownedCodonHoverRef = useRef<HoveredCodonKey | null>(null);
  const projectCodon = useCallback(
    (codon: { start: number; end: number; strand: 1 | -1 }) => {
      const columns = codonAxis ? primaryColumnSelectionForBiological(codonAxis, codon) : null;
      return columns ? { ...columns, strand: codon.strand } : null;
    },
    [codonAxis]
  );
  const externalHoveredCodon = useMemo(
    () => (hoveredCodon ? (projectCodon(hoveredCodon) ?? undefined) : undefined),
    [hoveredCodon, projectCodon]
  );
  const externalSelectedCodons = useMemo(
    () =>
      selectedCodons.flatMap((codon) => {
        const projected = projectCodon(codon);
        return projected ? [projected] : [];
      }),
    [selectedCodons, projectCodon]
  );
  const handleCodonHover = useCallback<
    NonNullable<ComponentProps<typeof IndexedGenomeTileNativeMap>['onCodonHover']>
  >(
    (codon) => {
      const mutation = codon?.mutation;
      const resolved =
        codon &&
        codonAxis &&
        !codon.sampleTrackId &&
        !mutation?.frameShifted &&
        !['inserted', 'deleted', 'unknown'].includes(mutation?.kind ?? '')
          ? primaryBiologicalSelectionForColumns(codonAxis, codon)
          : null;
      if (resolved && resolved.end - resolved.start === 2) {
        const next = { ...resolved, strand: codon!.strand, source: 'sequence' as const };
        ownedCodonHoverRef.current = next;
        hoveredCodonStore?.set(next);
        return;
      }
      const previous = hoveredCodonStore?.getSnapshot();
      const owned = ownedCodonHoverRef.current;
      ownedCodonHoverRef.current = null;
      if (
        previous?.source === 'sequence' &&
        owned &&
        previous.start === owned.start &&
        previous.end === owned.end &&
        previous.strand === owned.strand
      )
        hoveredCodonStore?.set(null);
    },
    [codonAxis, hoveredCodonStore]
  );
  const clearNativeSelection = useCallback(() => {
    if (onSelectionClear) onSelectionClear();
    else onSelectionChange(null);
  }, [onSelectionClear, onSelectionChange]);

  const projectedAnnotation = useCallback(
    (
      feature: import('@waypoint/genome-renderer').Feature,
      source: 'before' | 'after'
    ): AnnotationStateIdentity | null => {
      const axis =
        cdsPresentation?.bindings.get(feature.id)?.axis ??
        (nativeComparison
          ? nativeComparison[source === 'before' ? 'beforeAxis' : 'afterAxis']
          : scene?.axis);
      const wrapsOrigin =
        !nativeComparison && scene?.genome.circular && feature.end < feature.start;
      const wrappedStart = wrapsOrigin ? axis?.columnToBio(feature.start) : null;
      const wrappedEnd = wrapsOrigin ? axis?.columnToBio(feature.end - 1) : null;
      const range = axis
        ? wrapsOrigin
          ? wrappedStart != null && wrappedEnd != null
            ? { start: wrappedStart, end: wrappedEnd }
            : null
          : primaryBiologicalSelectionForColumns(axis, {
              start: feature.start,
              end: feature.end - 1,
            })
        : null;
      if (!range) return null;
      const segments = feature.segments?.flatMap((segment) => {
        const biological = primaryBiologicalSelectionForColumns(axis!, {
          start: segment.start - 1,
          end: segment.end - 1,
        });
        return biological ? [{ start: biological.start + 1, end: biological.end + 1 }] : [];
      });
      return {
        type: feature.type,
        name: feature.displayName,
        start: range.start + 1,
        end: range.end + 1,
        direction: feature.direction === 'forward' ? 1 : feature.direction === 'reverse' ? -1 : 0,
        ...(segments?.length ? { segments } : {}),
        ...(feature.sourceId ? { sourceId: feature.sourceId } : {}),
        ...(feature.canonicalIdentity ? { canonicalIdentity: feature.canonicalIdentity } : {}),
      };
    },
    [cdsPresentation, nativeComparison, scene]
  );

  const nativeSelectedAnnotation = useMemo((): IndexedGenomeSelectedAnnotation | null => {
    if (!selectedAnnotation || !scene) return null;
    const identity = selectedAnnotation as AnnotationStateIdentity & {
      sourceId?: string;
      canonicalIdentity?: string;
    };
    const candidates = (scene.genome.features ?? []).filter((feature) => {
      return (
        !nativeComparison ||
        (cdsPresentation?.bindings.has(feature.id)
          ? cdsPresentation.bindings.get(feature.id)!.source === 'reference'
            ? 'before'
            : 'after'
          : nativeComparison.annotationData.get(feature.id)?.source) === selectionSource
      );
    });
    const feature = candidates.find((feature) => {
      if (identity.canonicalIdentity && feature.canonicalIdentity === identity.canonicalIdentity)
        return true;
      if (
        identity.sourceId &&
        feature.sourceId === identity.sourceId &&
        feature.type === identity.type
      )
        return true;
      const projected = projectedAnnotation(feature, selectionSource);
      return (
        projected &&
        projected.type === identity.type &&
        projected.name === identity.name &&
        projected.start === identity.start &&
        projected.end === identity.end &&
        (projected.direction ?? 0) === (identity.direction ?? 0)
      );
    });
    if (!feature) return null;

    return {
      featureId: feature.id,
      type: feature.type,
      name: feature.displayName,
      start: feature.start + 1,
      end: feature.end,
      direction: feature.direction === 'forward' ? 1 : feature.direction === 'reverse' ? -1 : 0,
    };
  }, [
    selectedAnnotation,
    scene,
    cdsPresentation,
    nativeComparison,
    selectionSource,
    projectedAnnotation,
  ]);

  const commitNativeAnnotation = useCallback(
    (annotation: IndexedGenomeSelectedAnnotation | null) => {
      if (!annotation || !scene) {
        onSelectedAnnotationChange?.(null);
        return;
      }
      const feature = scene.genome.features?.find((feature) => feature.id === annotation.featureId);
      if (!feature) {
        onSelectedAnnotationChange?.(null);
        return;
      }
      const binding = cdsPresentation?.bindings.get(feature.id);
      const source = binding
        ? binding.source === 'reference'
          ? 'before'
          : 'after'
        : (nativeComparison?.annotationData.get(feature.id)?.source ?? 'after');
      selectionSourceRef.current = source;
      onSelectionSourceChange?.(source);
      onSelectedAnnotationChange?.(projectedAnnotation(feature, source));
    },
    [
      scene,
      cdsPresentation,
      nativeComparison,
      onSelectionSourceChange,
      onSelectedAnnotationChange,
      projectedAnnotation,
    ]
  );

  const pointerRow = useRef<{
    lane?: SharedSequenceReadLane;
    row?: HighlightRow;
    retained?: Columns;
    clearOnTap?: boolean;
  }>({});
  const activePick = useMemo(() => {
    if (
      !pickedRow ||
      !scene ||
      pickedRow.documentId !== sequence.id ||
      pickedRow.savedViewId !== readView?.saved?.document.id ||
      pickedRow.axisSequence !== scene.genome.sequence ||
      pickedRow.navigationId !== columnNavigation?.requestId ||
      pickedRow.reference?.start !== selection?.start ||
      pickedRow.reference?.end !== selection?.end
    )
      return null;
    const lane = scene.lanes.find((candidate) => candidate.id === pickedRow.laneId);
    if (pickedRow.laneId && (!lane || (visibleIds && !visibleIds.has(pickedRow.laneId)))) return null;
    return {
      ...pickedRow,
      lane,
      padding: !!lane && pickedRow.columns.start === pickedRow.columns.end &&
        readGapAt(lane, pickedRow.columns.start) === 'padding',
      call: lane
        ? readSelectionForColumns(
            lane,
            pickedRow.columns,
            scene.genome.circular ? scene.axis.length : undefined
          )
        : null,
    };
  }, [
    pickedRow,
    visibleIds,
    scene,
    sequence.id,
    readView?.saved?.document.id,
    columnNavigation?.requestId,
    selection?.start,
    selection?.end,
  ]);

  useLayoutEffect(() => {
    if (pickedRow && !activePick) setPickedRow(null);
  }, [pickedRow, activePick]);

  const [copyError, setCopyError] = useState(false);
  const readOverlay = usePresentationOverlay('keyboard');
  const [readMenu, setReadMenu] = useState<{ laneId: string; x: number; y: number } | null>(null);
  function copyPickedBases(reverse = false) {
    if (!activePick) return;
    const { lane, call, columns, row } = activePick;
    const query = row === 'secondary' ? sequencePresentation?.alignedQuery : undefined;
    const source = query ?? scene?.genome.sequence;
    const bases = lane
      ? call?.bases ?? (activePick.padding ? '-' : undefined)
      : source &&
        (columns.start <= columns.end
          ? source.slice(columns.start, columns.end + 1)
          : source.slice(columns.start) + source.slice(0, columns.end + 1)
        ).replace(/-/g, '');
    if (!bases) return;
    if (!reverse && row === 'forward' && activePick.reference && onCopyReference) {
      onCopyReference(activePick.reference, bases);
      return;
    }
    const text = reverse ? reverseComplement(bases, scene?.genome.nucleicAcid) : bases;
    void navigator.clipboard.writeText(text).then(
      () => setCopyError(false),
      () => setCopyError(true)
    );
  }
  const commitColumns = useCallback(
    (range: Columns | null, lane?: SharedSequenceReadLane, row?: HighlightRow) => {
      const axis = nativeComparison
        ? nativeComparison[selectionSourceRef.current === 'before' ? 'beforeAxis' : 'afterAxis']
        : scene?.axis;
      const reference =
        !lane && range && axis
          ? primaryBiologicalSelectionForColumns(axis, range, scene?.genome.circular)
          : null;
      setCopyError(false);
      setReadMenu(null);
      setPickedRow(
        scene && range && row
          ? {
              documentId: sequence.id,
              savedViewId: readView?.saved?.document.id,
              axisSequence: scene.genome.sequence,
              laneId: lane?.id,
              row,
              columns: range,
              reference,
              navigationId: columnNavigation?.requestId,
            }
          : null
      );
      onSelectionChange(reference);
    },
    [nativeComparison, scene, sequence.id, readView?.saved?.document.id, onSelectionChange, columnNavigation?.requestId]
  );
  const wrapperRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<IndexedGenomeTileNativeMapHandle>(null);
  const gapHintRef = useRef<HTMLSpanElement>(null);
  const clearTrackSelection = useCallback(() => {
    setPickedRow(null);
    setReadMenu(null);
    mapRef.current?.setSelectionPreviewRow(undefined);
    mapRef.current?.setSelectionRow(undefined);
    mapRef.current?.setSelectionTapAction(undefined);
    mapRef.current?.setSelection(null, null);
    clearNativeSelection();
  }, [clearNativeSelection]);
  const sangerReadBinding = useSyncExternalStore(
    useCallback(
      (listener: () => void) => subscribeToSangerReadBinding(sequence, listener),
      [sequence]
    ),
    useCallback(() => getSangerReadBinding(sequence), [sequence])
  );
  const sangerViewRef = useRef<ReturnType<typeof beginSangerReadView>>(undefined);
  const sangerPaintRef = useRef<(() => SangerReadPaintReceipt | null) | null>(null);
  const positioningViewRef = useRef(false);
  const observeViewport = useCallback((kind: SangerReadViewportKind) => {
    sangerViewRef.current?.acceptViewport(kind, sangerPaintRef.current?.()?.paintCount ?? 0);
  }, []);
  const setObservedViewCenter = useCallback(
    (center: number) => {
      const map = mapRef.current;
      if (!map) return;
      observeViewport('pan');
      positioningViewRef.current = true;
      try {
        map.setViewCenter(center);
      } finally {
        positioningViewRef.current = false;
      }
    },
    [observeViewport]
  );
  useLayoutEffect(() => {
    const view = beginSangerReadView(sequence);
    sangerViewRef.current = view;
    return () => {
      view?.close();
      if (sangerViewRef.current === view) sangerViewRef.current = undefined;
    };
  }, [sequence, sangerReadBinding]);
  useLayoutEffect(() => {
    if (error) sangerViewRef.current?.fail();
  }, [error, sequence, sangerReadBinding]);
  const [size, setSize] = useState({ width: 1, height: 1 });
  const [rendererEpoch, setRendererEpoch] = useState(0);
  const [genomeEpoch, setGenomeEpoch] = useState(0);
  const focusCamera = useRef<{
    documentId: string;
    axis: SharedSequenceAxis;
    center: number;
    span: number;
    picked: typeof pickedRow;
  } | null>(null);
  function retainFocusCamera() {
    const map = mapRef.current;
    const center = map?.getViewCenter();
    const mapper = map?.getLinearRenderer()?.getCurrentPathMapper();
    if (scene && readView?.saved && mapper && center != null) {
      focusCamera.current = {
        documentId: readView.saved.document.id,
        axis: scene.axis,
        center,
        span: mapper.viewEndBp - mapper.viewStartBp,
        picked: activePick ? pickedRow : null,
      };
    }
  }
  function focusClone(groupId: string | null) {
    if (!sampleComparison) return;
    retainFocusCamera();
    setPreview(null);
    setEditError('');
    sampleComparison.setGroup(groupId === comparisonGroup ? null : groupId);
    wrapperRef.current?.focus({ preventScroll: true });
  }
  function changeFocusVariant(variant: NonNullable<typeof sampleComparison>['variant']) {
    if (!sampleComparison || variant === sampleComparison.variant) return;
    retainFocusCamera();
    sampleComparison.setVariant(variant);
  }
  const viewportKey = JSON.stringify([
    comparisonGroup, comparisonGroup && sampleComparison?.variant,
    sequence.id,
    readView?.saved?.workspaceRoot,
    readView?.saved?.document.id,
    readView?.saved?.document.viewport.start0,
    readView?.saved?.document.sequenceView?.presentation?.sequenceViewportCenterBp,
  ]);
  const committedGenomeRef = useRef<Genome | null>(null);
  const initialViewportKeyRef = useRef<string | null>(null);
  const appliedColumnNavigationRef = useRef<{
    documentId: string;
    requestId: number;
    genomeEpoch: number;
  } | null>(null);
  const appliedScrollCommandRef = useRef<{
    documentId: string;
    position: number;
    id: number | null;
  } | null>(null);
  const scrollCompletionCallbackRef = useRef(onScrollToPositionComplete);
  scrollCompletionCallbackRef.current = onScrollToPositionComplete;
  const applyingZoomRef = useRef(false);
  const appliedZoomRef = useRef<{
    documentId: string;
    zoomPercent: number;
    width: number;
    genomeEpoch: number;
  } | null>(null);

  useLayoutEffect(() => {
    const element = wrapperRef.current;
    if (!element) return;
    const measure = () => {
      const rect = element.getBoundingClientRect();
      const width = Math.max(1, Math.round(rect.width));
      const height = Math.max(1, Math.round(rect.height));
      setSize((previous) =>
        previous.width === width && previous.height === height ? previous : { width, height }
      );
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, []);

  const currentReferenceId = readView?.referenceId ?? sequence.id;
  const projectedFrame = useMemo(
    () =>
      alignmentFrame(
        currentReferenceId,
        readView?.axisRevision ?? sha256Hex(coordinateSpace?.gappedSequence ?? sequence.sequence)
      ),
    [currentReferenceId, readView?.axisRevision, coordinateSpace?.gappedSequence, sequence.sequence]
  );
  const signals = useAlignmentSignals(readView?.saved?.document, presentedStack, sequence.sequence, scene?.axis, projectedFrame.axisRevision, size.width);
  useLayoutEffect(() => {
    if (!scene) return;
    const map = mapRef.current;
    const renderer = map?.getLinearRenderer();
    if (!renderer || !map) return;
    renderer.setChromosome({
      id: sequence.id,
      displayName: scene.genome.name,
      length: scene.axis.length,
      cytobands: [],
    });
    const renderers = [new PixiSequenceReadTrackRenderer(SEQUENCE_READ_TRACK_TYPE, readView ? 'gutter' : undefined), new PixiSequenceReadTrackRenderer('chromatogram', readView ? 'gutter' : undefined), groupHeader, new PixiQuantitativeTrackRenderer({type:'quantitative'})];
    for (const provider of renderers) {
      try {
        renderer.registerTrack(provider);
      } catch (error) {
        if (!String(error).includes('already registered')) throw error;
      }
    }
  }, [rendererEpoch, genomeEpoch, scene?.genome, scene?.axis, sequence.id, !!readView]);

  useLayoutEffect(() => {
    const renderer = mapRef.current?.getLinearRenderer();
    if (!renderer || !scene) return;
    renderer.setTrackHitHandler((hit) => {
      if (hit.kind !== 'select-bp-range') return;
      if (pointerRow.current.clearOnTap) {
        clearTrackSelection();
        return;
      }
      const range = pointerRow.current.retained ?? { start: hit.startBp, end: hit.endBp - 1 };
      const lane = scene.lanes.find((item) => item.id === hit.trackId);
      mapRef.current?.setSelection(range.start, range.end);
      commitColumns(range, lane, lane && { trackId: lane.id });
    });
  }, [rendererEpoch, genomeEpoch, scene, commitColumns, clearTrackSelection]);

  useLayoutEffect(() => {
    const map = mapRef.current;
    const renderer = map?.getLinearRenderer();
    if (!renderer || !map || !scene) return;
    const lanes = scene.lanes.filter(
      (lane) => !(lane.kind === 'alignment' && sequencePresentation?.alignedQuery)
    );
    const orderById=new Map(presentedStack?.map((t,i)=>[t.id,i]));
    const savedById=new Map(presentedStack?.map(t=>[t.id,t]));
    const rows = lanes.flatMap((lane, order) => {
      const saved = savedById.get(lane.id);
      const sourceId = saved && 'sourceId' in saved ? saved.sourceId : lane.id;
      const common = { id: lane.id, label: lane.label, sourceId, visible: true };
      let instance: TrackInstance;
      if (saved?.kind === 'sanger' && lane.kind === 'sanger') instance = saved;
      else if (lane.kind === 'sanger') {
        instance = lane.gapped
          ? {
              ...common,
              kind: 'sanger',
              projection: 'alignment-columns',
              binding: bindTrackSource('sanger-trace', projectedFrame),
            }
          : lane.id === 'sanger-direct-' + sequence.id
            ? {
                ...common,
                kind: 'sanger',
                projection: 'read-bases',
                binding: bindTrackSource('sanger-trace', readFrame(currentReferenceId, sourceId)),
              }
            : {
                ...common,
                kind: 'sanger',
                projection: 'reference-bases',
                binding: bindTrackSource('sanger-trace', referenceFrame(currentReferenceId)),
              };
      } else if (saved?.kind === 'consensus' || saved?.kind === 'alignment-row') instance = saved;
      else
        instance = {
          ...common,
          kind: 'alignment-row',
          binding: bindTrackSource('aligned-read', projectedFrame),
        };
      const frame =
        lane.kind === 'alignment' || lane.gapped
          ? projectedFrame
          : (lane.nativeReadId ?? lane.id) === 'sanger-direct-' + sequence.id
            ? readFrame(currentReferenceId, sourceId)
            : referenceFrame(currentReferenceId);
      if (!equalTrackFrames(instance.binding.frame, frame)) return [];
      const defaultHeight = lane.kind === 'sanger' ? 138 : lane.isConsensus ? 24 : 42;
      const track = renderTrackInstance(instance, {
        assemblyId: sequence.id,
        referenceId: currentReferenceId,
        order: orderById.get(lane.id) ?? order,
        zone: 'below-legacy',
        sizing: { kind: 'fixed', pixels: saved?.heightPx ?? defaultHeight },
      });
      return [{ track, instance, lane: scene === sourceScene ? (readPayloads.get(lane.id) ?? lane) : lane, frame }];
    });
    const renderedIds = new Set(rows.filter(({ track }) => !visibleIds || visibleIds.has(track.id)).map(({ track }) => track.id));
    const groupSpacing = new Map<string, number>();
    const headers = presentedStack?.flatMap((instance, order) => {
      if (instance.kind !== 'group') return [];
      const headerId = instance.groupType === 'sample' && renderedIds.has(instance.consensusTrackId)
        ? instance.consensusTrackId
        : instance.id;
      groupSpacing.set(headerId, wideGroupSpacing && groupSpacing.size > 0 ? 38 : 10);
      if (headerId !== instance.id) return [];
      return [renderTrackInstance({ ...instance, visible: true }, {
        assemblyId: sequence.id, order, sizing: { kind: 'fixed', pixels: 28 },
      })];
    }) ?? [];
    const signalRows = signals.binding.lanes.map(({entry,instance})=>renderTrackInstance(instance,{
      assemblyId:sequence.id, referenceId:currentReferenceId,order:orderById.get(instance.id)??0,
      sizing:{kind:'fixed',pixels:instance.heightPx??entry.trackPx},quantitativeSourceSummary:entry.source.quantitativeSummary
    }));
    const tracks = [...headers, ...signalRows, ...rows.map(row => row.track)].sort((a, b) => a.order - b.order);
    renderer.setTrackInstances(tracks.map(track => ({
      ...track,
      visible: track.type === groupHeader.type || (visibleIds?.has(track.id) ?? track.visible),
      consensusEmphasis: contextConsensusIds?.has(track.id) ? 'muted' : undefined,
      spacingBeforePx: groupSpacing.get(track.id),
    })));
    installedStack.current = presentedStack;
    for (const {instance} of signals.binding.lanes)
      publishTrackInstanceData(renderer, instance,{records:signals.data?.get(instance.id)??[]},projectedFrame);
    for (const { instance, lane, frame } of rows) {
      if (instance.kind === 'sanger' && lane.kind === 'sanger')
        publishTrackInstanceData(renderer, instance, lane, frame);
      else if (
        (instance.kind === 'alignment-row' || instance.kind === 'consensus') &&
        lane.kind === 'alignment' &&
        frame.kind === 'alignment-columns'
      )
        publishTrackInstanceData(renderer, instance, lane, frame);
    }
    const direct = lanes.find(
      (lane) =>
        lane.kind === 'sanger' && (lane.nativeReadId ?? lane.id) === `sanger-direct-${sequence.id}`
    );
    const paint =
      direct?.kind === 'sanger'
        ? () => renderer.getSequenceReadPaintReceipt(direct.id, direct)
        : null;
    sangerPaintRef.current = paint;
    const sangerView = sangerViewRef.current;
    if (direct?.kind === 'sanger')
      sangerView?.admit(
        direct.trace.peakPositions.length > 0,
        direct.quality !== undefined,
        paint?.()?.paintCount ?? 0
      );
    const unsubscribe = sangerView
      ? map.subscribeToCurrentGenomeFrames(() => sangerView.presented(paint?.() ?? null))
      : undefined;
    map.requestRender();
    return () => {
      unsubscribe?.();
      if (sangerPaintRef.current === paint) sangerPaintRef.current = null;
    };
  }, [
    scene,
    sequence.id,
    rendererEpoch,
    genomeEpoch,
    sequencePresentation,
    sequence,
    sangerReadBinding,
    presentedStack,
    visibleIds,
    currentReferenceId,
    projectedFrame,
    signals.binding, signals.data,
    readPayloads, sourceScene, contextConsensusIds, wideGroupSpacing,
  ]);

  const applySavedViewport = useCallback((epoch: number) => {
    if (!scene || scene.genome !== committedGenomeRef.current || size.width <= 1 || size.height <= 1) return;
    if (initialViewportKeyRef.current === viewportKey) return;
    const map = mapRef.current;
    if (!map) return;
    const end = Math.max(
      1,
      size.width / (DEFAULT_EDITOR_CONFIG.charWidth * Math.max(0.002, zoomPercent / 100))
    );
    applyingZoomRef.current = true;
    try {
      const previous = focusCamera.current;
      focusCamera.current = null;
      if (previous && previous.documentId === readView?.saved?.document.id) {
        const column = sampleColumnForSharedColumn(previous.axis, scene.axis, previous.center);
        const center = column + (previous.center - Math.floor(previous.center));
        map.setViewport({ start: center - previous.span / 2, end: center + previous.span / 2 });
        const pick = previous.picked;
        if (pick && (!pick.laneId || visibleIds?.has(pick.laneId))) {
          const columns = projectSelectedColumns(previous.axis, scene.axis, pick.columns);
          setPickedRow(columns && {
            ...pick,
            axisSequence: scene.genome.sequence,
            navigationId: columnNavigation?.requestId,
            columns,
          });
        }
      } else {
        const savedCenter = readView?.saved?.document.sequenceView?.presentation?.sequenceViewportCenterBp;
        const start = savedCenter == null ? (readView?.saved?.document.viewport.start0 ?? 0) : Math.max(0, savedCenter - end / 2);
        map.setViewport({ start, end: start + end });
      }
    } finally {
      applyingZoomRef.current = false;
    }
    initialViewportKeyRef.current = viewportKey;
    appliedZoomRef.current = {
      documentId: sequence.id,
      zoomPercent,
      width: size.width,
      genomeEpoch: epoch,
    };
  }, [scene, sequence.id, size.width, size.height, zoomPercent, readView?.saved, viewportKey, visibleIds, columnNavigation?.requestId]);

  const commitGenome = useCallback((epoch: number, genome: Genome) => {
    committedGenomeRef.current = genome;
    applySavedViewport(epoch);
    setGenomeEpoch(epoch);
  }, [applySavedViewport]);

  useLayoutEffect(() => {
    applySavedViewport(genomeEpoch);
  }, [applySavedViewport, genomeEpoch]);

  useLayoutEffect(() => {
    if (!scene || genomeEpoch === 0 || initialViewportKeyRef.current !== viewportKey) return;
    const previous = appliedZoomRef.current;

    if (
      previous?.documentId === sequence.id &&
      previous.zoomPercent === zoomPercent &&
      previous.width === size.width &&
      previous.genomeEpoch === genomeEpoch
    )
      return;
    const map = mapRef.current;
    if (!map) return;
    const center = map.getViewCenter() ?? 0;
    const span = Math.max(
      1,
      size.width / (DEFAULT_EDITOR_CONFIG.charWidth * Math.max(0.002, zoomPercent / 100))
    );
    if (previous?.documentId === sequence.id && previous.zoomPercent !== zoomPercent)
      observeViewport('zoom');
    applyingZoomRef.current = true;
    try {
      map.setViewport({ start: center - span / 2, end: center + span / 2 });
      map.setViewCenter(center);
    } finally {
      applyingZoomRef.current = false;
    }
    appliedZoomRef.current = {
      documentId: sequence.id,
      zoomPercent,
      width: size.width,
      genomeEpoch,
    };
  }, [scene, sequence.id, genomeEpoch, size.width, zoomPercent, observeViewport, viewportKey]);

  useLayoutEffect(() => {
    if (scrollToPosition == null) {
      appliedScrollCommandRef.current = null;
      return;
    }

    if (!scene || genomeEpoch === 0 || initialViewportKeyRef.current !== viewportKey) return;
    const map = mapRef.current;
    if (!map?.getLinearRenderer()) return;
    const commandId = scrollCommandId ?? null;
    const applied = appliedScrollCommandRef.current;
    if (
      applied?.documentId === sequence.id &&
      applied.position === scrollToPosition &&
      applied.id === commandId
    )
      return;
    if (columnNavigation && scrollCommandRequestId === columnNavigation.requestId) {
      scrollCompletionCallbackRef.current?.();
      return;
    }
    const column = scene.axis.bioToColumn(Math.round(scrollToPosition) - 1);
    if (column == null) return;
    setObservedViewCenter(column);
    appliedScrollCommandRef.current = {
      documentId: sequence.id,
      position: scrollToPosition,
      id: commandId,
    };
    scrollCompletionCallbackRef.current?.();
  }, [
    scene,
    sequence.id,
    genomeEpoch,
    rendererEpoch,
    size.width,
    size.height,
    scrollToPosition,
    viewportKey,
    scrollCommandId,
    scrollCommandRequestId,
    columnNavigation,
    setObservedViewCenter,
  ]);

  const exactColumnSelection =
    columnNavigation?.selection &&
    dismissedColumnSelection !== columnNavigation.requestId &&
    selection?.start === columnNavigation.biologicalSelection?.start &&
    selection?.end === columnNavigation.biologicalSelection?.end
      ? columnNavigation.selection
      : undefined;
  useLayoutEffect(() => {
    const columns =
      activePick?.columns ??
      exactColumnSelection ??
      (selectionAxis ? primaryColumnSelectionForBiological(selectionAxis, selection) : null);
    mapRef.current?.setSelectionPreviewRow(undefined);
    mapRef.current?.setSelectionRow(activePick?.row);
    mapRef.current?.setSelection(columns?.start ?? null, columns?.end ?? null);
  }, [
    selectionAxis,
    selection?.start,
    selection?.end,
    activePick,
    exactColumnSelection,
    genomeEpoch,
  ]);

  useLayoutEffect(() => {
    if (!columnNavigation) return;
    const applied = appliedColumnNavigationRef.current;
    if (
      applied?.documentId === sequence.id &&
      applied.requestId === columnNavigation.requestId &&
      applied.genomeEpoch === genomeEpoch
    )
      return;
    appliedColumnNavigationRef.current = {
      documentId: sequence.id,
      requestId: columnNavigation.requestId,
      genomeEpoch,
    };
    setObservedViewCenter(columnNavigation.column);
    if (columnNavigation.selection) {
      mapRef.current?.setSelection(
        columnNavigation.selection.start,
        columnNavigation.selection.end
      );
    }
  }, [columnNavigation, genomeEpoch, sequence.id, setObservedViewCenter]);

  const rowAt = useCallback(
    (y: number): { row?: HighlightRow; lane?: SharedSequenceReadLane } => {
      const renderer = mapRef.current?.getLinearRenderer();
      const trackId = renderer?.getSelectableSequenceTrackAt(y);
      const track = scene?.lanes.find((lane) => lane.id === trackId);
      if (track) return { lane: track, row: { trackId: track.id } };
      const row = renderer?.getSequenceRowAt(y);
      if (row === 'secondary' && sequencePresentation?.alignedQuery) {
        return {
          row,
          lane: !comparison ? scene?.lanes.find((lane) => lane.kind === 'alignment') : undefined,
        };
      }
      return { row: row ? 'forward' : undefined };
    },
    [scene, comparison, sequencePresentation?.alignedQuery]
  );
  const clearSelectionPreview = useCallback(
    () => mapRef.current?.setSelectionPreviewRow(undefined),
    []
  );
  useLayoutEffect(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper) return;
    const releasePointer = subscribeInputRevocation(wrapper, clearSelectionPreview);
    const releaseKeyboard = subscribeInputRevocation(wrapper, clearSelectionPreview, 'keyboard');
    window.addEventListener('blur', clearSelectionPreview);
    return () => {
      releasePointer();
      releaseKeyboard();
      window.removeEventListener('blur', clearSelectionPreview);
    };
  }, [clearSelectionPreview]);

  const pointerSelection = (event: ReactPointerEvent<HTMLDivElement>) => {
    const { row, lane } = rowAt(mapRef.current?.clientToCanvasY(event.clientY) ?? NaN);
    const previous =
      activePick?.row ?? (comparison && selectionSource === 'before' ? 'secondary' : 'forward');
    const columns = mapRef.current?.getSelection();
    const plain = !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey;
    const inside = !!(
      row &&
      columns &&
      mapRef.current?.hitTestSelectionColumns(event.clientX, columns)
    );
    const retained =
      plain && inside && columns ? { start: columns[0], end: columns[1] } : undefined;
    return {
      row,
      lane,
      retained,
      changedRow: !sameSelectionRow(row, previous),
      clearOnTap: plain && !!columns && !inside,
    };
  };

  const handleNativeContextMenu = useCallback<IndexedGenomeContextMenuHandler>(
    (event, context) => {
      if (!scene) return;
      const featureId =
        context.featureId ??
        (context.hitResult?.kind === 'feature' ? context.hitResult.payload.id : null);
      const feature =
        featureId == null
          ? undefined
          : scene.genome.features?.find((feature) => feature.id === featureId);
      const y = mapRef.current?.clientToCanvasY(event.clientY) ?? NaN;
      const renderer = mapRef.current?.getLinearRenderer();
      const row = renderer?.getSequenceRowAt(y);
      const { row: targetRow, lane } = rowAt(y);
      if (lane && !nativeComparison) {
        event.preventDefault();
        const column = context.position;
        if (column == null) return;
        const existing = context.highlightRange;
        const range = existing
          ? { start: existing[0], end: existing[1] }
          : { start: column, end: column };
        mapRef.current?.setSelection(range.start, range.end);
        commitColumns(range, lane, targetRow);
        wrapperRef.current?.focus({ preventScroll: true });
        setReadMenu({ laneId: lane.id, x: event.clientX, y: event.clientY });
        return;
      }
      setReadMenu(null);
      const source =
        (feature && nativeComparison?.annotationData.get(feature.id)?.source) ??
        (row === 'secondary' && nativeComparison ? 'before' : 'after');
      const axis = nativeComparison
        ? nativeComparison[source === 'before' ? 'beforeAxis' : 'afterAxis']
        : scene.axis;
      const columns = context.highlightRange ?? mapRef.current?.getSelection();
      const range = columns
        ? primaryBiologicalSelectionForColumns(axis, { start: columns[0], end: columns[1] })
        : null;
      const position = context.position == null ? null : axis.columnToBio(context.position);
      event.preventDefault();
      if (comparison && nativeComparison && onComparisonContextMenu) {
        selectionSourceRef.current = source;
        onSelectionSourceChange?.(source);
        onComparisonContextMenu(event, source, range, position);
        return;
      }
      const identity = feature ? projectedAnnotation(feature, source) : null;
      const annotation: Annotation | null = identity
        ? {
            ...identity,
            direction: (identity.direction ?? 0) as 1 | -1 | 0,
            ...(feature?.qualifierValues
              ? {
                  qualifiers: Object.fromEntries(
                    Object.entries(feature.qualifierValues).map(([key, values]) => [
                      key,
                      [...values],
                    ])
                  ),
                }
              : {}),
          }
        : null;
      onSequenceContextMenu?.(event, range, {
        position,
        isOnNucleotideRow: feature ? false : row !== null,
        annotation,
      });
    },
    [
      scene,
      nativeComparison,
      comparison,
      onComparisonContextMenu,
      onSequenceContextMenu,
      onSelectionSourceChange,
      rowAt,
      commitColumns,
      projectedAnnotation,
    ]
  );

  const handleCameraChange = useCallback(
    (
      centerBp: number,
      reason: 'scroll' | 'zoom',
      nativeZoom: number,
      viewportRange: Readonly<{ start: number; end: number }>
    ) => {
      if (!scene) return;
      signals.setViewport(viewportRange.start, viewportRange.end);
      if (!applyingZoomRef.current && !positioningViewRef.current)
        observeViewport(reason === 'scroll' ? 'pan' : 'zoom');
      if (
        reason === 'zoom' &&
        !applyingZoomRef.current &&
        size.width > 1 &&
        viewportRange.end > viewportRange.start
      ) {
        const actualPercent = Math.max(
          MIN_ZOOM,
          Math.min(
            MAX_ZOOM,
            ((size.width * nativeZoom) / scene.axis.length / DEFAULT_EDITOR_CONFIG.charWidth) * 100
          )
        );
        if (onZoomChange && Math.abs(actualPercent - zoomPercent) > 0.05) {
          appliedZoomRef.current = {
            documentId: sequence.id,
            zoomPercent: actualPercent,
            width: size.width,
            genomeEpoch,
          };
          onZoomChange(actualPercent);
        }
      }
      onViewportChange({
        start: Math.max(0, Math.floor(viewportRange.start)),
        end: Math.min(scene.axis.length - 1, Math.max(0, Math.ceil(viewportRange.end) - 1)),
        centerColumn: Math.max(0, Math.min(scene.axis.length - 1, Math.round(centerBp))),
      });
    },
    [
      scene,
      sequence.id,
      genomeEpoch,
      signals.setViewport, onViewportChange,
      onZoomChange,
      size.width,
      zoomPercent,
      observeViewport,
    ]
  );

  const [editError, setEditError] = useState('');
  const edit = useCallback((command: TrackInstanceCommand) => {
    if (!readView || comparisonGroup) return;
    setPreview(null);
    setEditError('');
    if (!readView.saved) {
      try {
        editUnsavedSequenceTrack(readView.tabId, readView.referenceId, readView.stack, command);
      } catch (e) {
        setEditError(e instanceof Error ? e.message : String(e));
      }
      return;
    }
    void editSequenceTrackView(readView.tabId, readView.saved, readView.stack, command).catch((e) =>
      setEditError(e instanceof Error ? e.message : String(e))
    );
  }, [readView, comparisonGroup]);
  const bindRows = useCallback((stack: TrackStack) => bindTrackControlRows(stack, edit), [edit]);
  const jumpToFeature = (feature: { start: number; end: number }) => {
    if (!scene) return;
    dismissColumnSelection();
    clearNativeSelection();
    mapRef.current?.setSelection(null, null);
    const length = scene.axis.length;
    const span = (feature.end - feature.start + length) % length || length;
    setObservedViewCenter((feature.start + span / 2) % length);
  };
  return (
    <div
      data-testid="shared-sequence-read-viewer"
      data-track-grouping={groupingVariant}
      data-read-lane-ids={scene?.lanes.filter(lane => !visibleIds || visibleIds.has(lane.id)).map(lane => lane.id).join(',') ?? ''}
      data-selection-target={
        typeof activePick?.row === 'object' ? activePick.row.trackId : activePick?.row
      }
      data-column-start={activePick?.columns.start}
      data-column-end={activePick?.columns.end}
      data-selection-start={selection?.start ?? ''}
      data-selection-end={selection?.end ?? ''}
      data-comparison-native={comparison ? 'true' : undefined}
      data-comparison-source={selectionSource}
      data-native-annotation-change-count={annotationChangeDecorations.size}
      onKeyDownCapture={(event) => {
        if (event.target instanceof Element && event.target.closest('[data-grouping-controls]') && event.key !== 'Escape') return;
        if (event.key === 'Escape' && comparisonGroup && !readMenu) {
          event.preventDefault();
          event.stopPropagation();
          focusClone(null);
          return;
        }
        if (event.key === 'Shift' || event.key === 'Escape') clearSelectionPreview();
        if (
          event.key === 'Escape' &&
          activePick &&
          !readMenu &&
          wrapperRef.current?.contains(event.target as Node)
        ) {
          dismissColumnSelection();
          clearTrackSelection();
          return;
        }
        if (
          activePick?.lane &&
          wrapperRef.current?.contains(event.target as Node) &&
          matchesAppShortcut(event.nativeEvent, 'sequence.reverse-complement')
        ) {
          event.preventDefault();
          event.stopPropagation();
          copyPickedBases(true);
          return;
        }
        if (
          activePick &&
          !event.shiftKey &&
          !event.altKey &&
          (event.metaKey || event.ctrlKey) &&
          event.key.toLowerCase() === 'c' &&
          wrapperRef.current?.contains(event.target as Node)
        ) {
          event.preventDefault();
          event.stopPropagation();
          copyPickedBases();
          return;
        }
        if (
          !(event.target instanceof Element && event.target.closest('[data-testid="track-gutter"]'))
        )
          dismissColumnSelection();
      }}
      className="flex h-full w-full flex-col overflow-hidden"
    >
      {cdsPresentation && (
        <div
          data-testid="cds-comparison-controls"
          className="flex shrink-0 flex-wrap items-center gap-3 border-b border-border bg-bg py-1 pl-3 pr-72 text-[11px]"
        >
          <span className="font-medium">Final CDS</span>
          <MutationLegend entries={FINAL_CDS_KEY} />
          <span className="inline-block min-w-0 max-w-72">
            <FeatureJump features={cdsPresentation.navigationFeatures} onJump={jumpToFeature} />
          </span>
        </div>
      )}
      {(editError || signals.error || readView?.warning) && (
        <div role="alert" className="text-danger">
          {editError || signals.error || readView?.warning}
        </div>
      )}
      {readView && <div aria-hidden data-testid="sequence-track-toolbar-rule" className="track-divider-horizontal shrink-0" />}
      <div
        className="flex min-h-0 flex-1"
        onClick={(event) => {
          const target = event.target;
          if (
            event.button === 0 &&
            target instanceof Element &&
            event.currentTarget.contains(target) &&
            !(target instanceof HTMLCanvasElement) &&
            !target.closest(
              '[role="dialog"], button, input, select, textarea, a, [role="slider"], [role="separator"], [role="menuitem"]'
            ) &&
            mapRef.current?.getSelection()
          )
            clearTrackSelection();
        }}
      >
        {readView && presentedStack && (
          <SequenceReadTrackGutter
            groupingVariant={groupingVariant}
            membershipStack={readView.saved?.document.state?.stack ?? readView.stack}
            plotRef={wrapperRef}
            focusedGroupId={comparisonGroup}
            onFocusGroup={sampleComparison ? focusClone : undefined}
            bindRows={bindRows}
            installedStack={installedStack}
            originalStack={readView.stack}
            mapRef={mapRef}
            rendererEpoch={rendererEpoch}
            onCommand={edit}
            onPreview={setPreview}
            renderAnnotationSettings={track => {
              const band = sampleBands.get(track.id);
              return band && <SampleAnnotationSettings
                band={band}
                palette={palette}
                style={palettePreview}
                onStyleChange={setPalettePreview}
                onJump={jumpToFeature}
              />;
            }}
          />
        )}
        <div
          ref={wrapperRef}
          tabIndex={-1}
          onPointerMove={(event) => {
            const canvas = event.target;
            const tooltip = gapHintRef.current;
            if (!tooltip) return;
            if (!sampleComparison || event.buttons || !(canvas instanceof HTMLCanvasElement)) {
              tooltip.hidden = true;
              return;
            }
            const map = mapRef.current;
            const mapper = map?.getLinearRenderer()?.getCurrentPathMapper();
            const { lane } = rowAt(map?.clientToCanvasY(event.clientY) ?? NaN);
            let hint = '';
            if (lane && mapper) {
              const rect = canvas.getBoundingClientRect();
              const x = (event.clientX - rect.left) * size.width / rect.width;
              const column = Math.floor((x - mapper.bpLeftX(0)) / mapper.pixelsPerBp);
              if (scene && column >= 0 && column < scene.axis.length) {
                const gap = readGapAt(lane, column);
                if (gap === 'padding') hint = 'Space for an insertion in another read';
                if (gap === 'uncovered') hint = 'No coverage at this position';
              }
            }
            if (!hint) {
              tooltip.hidden = true;
            } else if (tooltip.hidden || tooltip.textContent !== hint) {
              tooltip.hidden = false;
              const bounds = event.currentTarget.getBoundingClientRect();
              tooltip.textContent = hint;
              tooltip.style.left = Math.max(0, Math.min(bounds.width - tooltip.offsetWidth, event.clientX - bounds.left + 12)) + 'px';
              tooltip.style.top = Math.max(0, Math.min(bounds.height - tooltip.offsetHeight, event.clientY - bounds.top + 18)) + 'px';
            }
          }}
          onPointerMoveCapture={(event) => {
            if (
              event.buttons ||
              !(event.target instanceof HTMLCanvasElement) ||
              !mapRef.current?.getSelection() ||
              !inputTargetAllows(event.target, 'keyboard') ||
              !inputTargetAllows(event.target, 'pointer', event.nativeEvent)
            ) {
              clearSelectionPreview();
              return;
            }
            const { row, retained, changedRow } = pointerSelection(event);
            mapRef.current?.setSelectionPreviewRow(retained && changedRow ? row : undefined);
          }}
          onPointerLeave={() => {
            if (gapHintRef.current) gapHintRef.current.hidden = true;
            clearSelectionPreview();
          }}
          onPointerCancel={clearSelectionPreview}
          onPointerDownCapture={(event) => {
            if (gapHintRef.current) gapHintRef.current.hidden = true;
            clearSelectionPreview();
            if (event.button !== 0 || !(event.target instanceof HTMLCanvasElement)) return;
            dismissColumnSelection();
            const pick = pointerSelection(event);
            const { row, lane, retained } = pick;
            const source = row === 'secondary' && comparison ? 'before' : 'after';
            pointerRow.current = pick;
            selectionSourceRef.current = source;
            if (comparison) onSelectionSourceChange?.(source);
            event.currentTarget.focus({ preventScroll: true });
            mapRef.current?.setSelectionTapAction(
              retained ? 'retain' : pick.clearOnTap ? 'clear' : undefined
            );
            if (!pick.clearOnTap) mapRef.current?.setSelectionRow(row);
            if (retained && pick.changedRow) commitColumns(retained, lane, row);
          }}
          className="relative min-h-0 w-full flex-1 overflow-hidden"
        >
          {sampleComparison && (
            <span ref={gapHintRef} role="tooltip" hidden className="pointer-events-none absolute z-10 rounded border border-border bg-bg px-2 py-1 text-xs text-fg shadow-sm" />
          )}
          {groupingVariant && (
            <div className="pointer-events-none absolute bottom-2 left-2 z-10 flex max-w-[calc(100%-1rem)] flex-col items-start gap-1">
              {comparisonGroup && sampleComparison && (
                <CloneFocusControls variant={sampleComparison.variant} setVariant={changeFocusVariant} onExit={() => focusClone(null)} />
              )}
              <div data-grouping-controls className="pointer-events-auto max-w-full bg-bg px-2 py-1">
                <TrackGroupingSwitcher value={groupingVariant} onChange={setGroupingChoice} />
              </div>
            </div>
          )}
          {scene ? (
            <IndexedGenomeTileNativeMap
              ref={mapRef}
              genome={scene.genome}
              annotationChangeDecorations={annotationChangeDecorations}
              sequencePresentation={sequencePresentation}
              showResidueNumbers={showResidueNumbers}
              hoveredCodon={externalHoveredCodon}
              selectedCodons={externalSelectedCodons}
              onCodonHover={handleCodonHover}
              sampleLabelsByTrackId={sampleLabelsByTrackId}
              themeMode={darkMode ? 'dark' : 'light'}
              width={size.width}
              height={size.height}
              selectedAnnotation={nativeSelectedAnnotation}
              onSelectedAnnotationChange={commitNativeAnnotation}
              onSelectionClear={clearTrackSelection}
              onContextMenu={handleNativeContextMenu}
              onSelectionStart={(mode) => {
                if (mode === 'new') mapRef.current?.setSelectionRow(pointerRow.current.row);
              }}
              onSelectionChange={(start, end) => {
                const { row, lane } = pointerRow.current;
                commitColumns({ start, end }, lane, row);
              }}
              onCameraChange={handleCameraChange}
              onRendererReady={setRendererEpoch}
              onRendererGenomeCommit={commitGenome}
              style={{ width: '100%', height: '100%' }}
            />
          ) : (
            <div
              role="alert"
              data-testid="shared-sequence-read-error"
              className="p-3 text-sm text-danger"
            >
              {toUserMessage(error, 'sequence.failed')}
            </div>
          )}
        </div>
      </div>
      {readMenu && activePick?.lane?.id === readMenu.laneId && (activePick.call || activePick.padding) && (
        <SequenceContextMenu
          rootRef={readOverlay.bindRef(undefined, 'menu')}
          x={readMenu.x}
          y={readMenu.y}
          isOpen
          hasSelection
          onClose={() => {
            setReadMenu(null);
            if (document.activeElement?.closest('[role="menu"]'))
              wrapperRef.current?.focus({ preventScroll: true });
          }}
          shortcutHints={{
            copyReverseComplement: formatShortcut(shortcutChord('sequence.reverse-complement')),
          }}
          onCopySequence={() => copyPickedBases()}
          onCopyReverseComplement={() => copyPickedBases(true)}
        />
      )}
      {copyError && <span role="alert">Could not copy the selected bases.</span>}
      {comparison && nativeComparison && (
        <SequenceComparisonKey
          colorControls={
            <ComparisonColorControls
              colors={comparisonColors}
              onChange={(colors) => setColorState({ id: colorOwnerId, colors })}
            />
          }
          referenceName={comparison.referenceName}
          referenceOrigin={comparison.referenceOrigin}
          selectionSource={selectionSource}
          selection={selection}
        />
      )}
      {fileAlignment && (
        <div className="flex h-6 shrink-0 items-center justify-end border-t border-border bg-bg px-3 text-[11px]">
          <ComparisonColorControls
            colors={comparisonColors}
            onChange={(colors) => setColorState({ id: colorOwnerId, colors })}
          />
        </div>
      )}
    </div>
  );
}
