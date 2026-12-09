import {
  isAbsolutePathLike,
  isPathInsideBoundary,
  normalizePathForBoundary,
} from '@waypoint/scientific-artifacts/shared/path-boundary';
import { TRACK_VIEW_FILE_SUFFIX } from '@waypoint/scientific-artifacts/shared/registry-file-types';
import { getFilename } from '../../shared/file-path-parts';
import { getTabTypeForFile } from '../../shared/file-tab-type';
import { HEX_COLOR_PATTERN } from '../../shared/published-schema-patterns';
import {
  SEQUENCE_DATA_LAYERS_CHANGED,
  SEQUENCE_DATA_LAYER_SUFFIX,
  sequenceDataLayerIdSchema,
  sequenceDataLayerPresentationSchema,
  type SequenceDataLayerPresentation,
  type SequenceDataLayerViewSelection,
} from '../../shared/sequence-data-layer';
import type { TabType } from '../../shared/tab-kind';

type CanvasStoreState = ReturnType<
  typeof import('../canvas/public/canvas-store').useCanvasStore.getState
>;
type CanvasTab = CanvasStoreState['panels'][string]['tabs'][number];
type SequenceDataLayerViewTarget = ReturnType<
  typeof import('../sequence/public/sequence-data-layer-view-commands').captureSequenceDataLayerViews
>[number];

export const ARTIFACT_BRIDGE_MESSAGE_TYPE = 'dnaforge:artifact-action' as const;
export const ARTIFACT_BRIDGE_RESULT_TYPE = 'dnaforge:artifact-action-result' as const;

const MAX_RESIDUE_NUMBER = 100_000;
const MAX_RESIDUE_COLOR_ENTRIES = 5_000;
const MAX_GENOME_END0 = 1_000_000_000;
const MAX_IDENTIFIER_LENGTH = 128;
const MAX_RELATIVE_PATH_LENGTH = 1024;
const MAX_TABLE_FILTER_VALUES = 500;
const MAX_TABLE_FILTER_VALUE_LENGTH = 256;
const CHAIN_PATTERN = /^[A-Za-z0-9]{1,16}$/;
const CHROM_PATTERN = /^[A-Za-z0-9._:-]+$/;

const sequenceDataLayerColorScaleSchema =
  sequenceDataLayerPresentationSchema.shape.style.shape.colorScale;

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export interface FocusResidueArtifactAction {
  readonly action: 'focus-residue';
  readonly residueNumber: number;
  readonly chain?: string;
  readonly structureViewId?: string;
  readonly structurePath?: string;
  readonly requestId?: string;
}

export interface NavigateGenomeArtifactAction {
  readonly action: 'navigate-genome';
  readonly chrom: string;
  readonly start0: number;
  readonly end0: number;
  readonly trackViewPath?: string;
  readonly revealRawReads?: boolean;
  readonly requestId?: string;
}

export interface NavigateSequenceArtifactAction {
  readonly action: 'navigate-sequence';
  readonly relativePath?: string;
  readonly start0: number;
  readonly end0: number;
  readonly requestId?: string;
}

export interface ResidueColorAssignment {
  readonly residueNumber: number;
  readonly chain?: string;
  readonly color: string;
}

export interface ColorResiduesArtifactAction {
  readonly action: 'color-residues';
  readonly colors?: readonly ResidueColorAssignment[];
  readonly clear?: boolean;
  readonly structureViewId?: string;
  readonly structurePath?: string;
  readonly label?: string;
  readonly requestId?: string;
}

export interface ApplyDataLayerArtifactAction {
  readonly action: 'apply-data-layer';
  readonly layerId?: string;
  readonly layerPath?: string;
  readonly targetPath?: string;
  readonly trackViewPath?: string;
  readonly visible?: boolean;
  readonly annotationColors?: boolean;
  readonly signalVisible?: boolean;
  readonly sampleId?: string;
  readonly colorScale?: SequenceDataLayerPresentation['style']['colorScale'];
  readonly requestId?: string;
}

export interface SelectTableRowsArtifactAction {
  readonly action: 'select-table-rows';
  readonly relativePath: string;
  readonly filterColumn?: string;
  readonly values?: readonly string[];
  readonly searchQuery?: string;
  readonly label?: string;
  readonly clear?: boolean;
  readonly requestId?: string;
}

export interface OpenFileArtifactAction {
  readonly action: 'open-file';
  readonly relativePath: string;
  readonly requestId?: string;
}

export type ArtifactBridgeAction =
  | FocusResidueArtifactAction
  | NavigateGenomeArtifactAction
  | NavigateSequenceArtifactAction
  | ColorResiduesArtifactAction
  | ApplyDataLayerArtifactAction
  | SelectTableRowsArtifactAction
  | OpenFileArtifactAction;

export interface ArtifactBridgeContext {
  readonly workspaceRoot?: string | null;
}

export interface ArtifactBridgeStructureSummary {
  readonly structureViewId: string;
  readonly viewerStatus?: string;
}

export interface ArtifactBridgeDataLayerInfo {
  readonly id: string;
  readonly label: string;
  readonly targetDocumentId: string;
  readonly presentation: SequenceDataLayerPresentation;
  readonly sampleIds?: readonly string[];
}

export interface ArtifactBridgeDependencies {
  readonly listStructures: () => Promise<
    | { readonly ok: true; readonly structures: readonly ArtifactBridgeStructureSummary[] }
    | { readonly ok: false; readonly code?: string }
  >;
  readonly selectResidues: (input: {
    readonly structureViewId: string;
    readonly selection: string;
  }) => Promise<{ readonly ok: true } | { readonly ok: false; readonly code?: string }>;
  readonly focusResidues: (input: {
    readonly structureViewId: string;
    readonly selection: string;
  }) => Promise<{ readonly ok: true } | { readonly ok: false; readonly code?: string }>;
  readonly colorResidues: (input: {
    readonly structureViewId: string;
    readonly colors: readonly ResidueColorAssignment[];
  }) => Promise<{ readonly ok: true } | { readonly ok: false; readonly code?: string }>;
  readonly clearResidueColors: (input: {
    readonly structureViewId: string;
  }) => Promise<{ readonly ok: true } | { readonly ok: false; readonly code?: string }>;
  readonly openStructureFile: (
    targetPath: string
  ) => Promise<{ readonly ok: true } | { readonly ok: false; readonly code?: string }>;
  readonly navigateGenome: (input: {
    readonly chrom: string;
    readonly start0: number;
    readonly end0: number;
  }) => Promise<{ readonly ok: true } | { readonly ok: false; readonly code?: string }>;
  readonly navigateSequence: (input: {
    readonly targetPath?: string;
    readonly start0: number;
    readonly end0: number;
    readonly requestId?: string;
  }) => Promise<
    { readonly ok: true; readonly label?: string } | { readonly ok: false; readonly code?: string }
  >;
  readonly openTrackView: (
    targetPath: string,
    initialViewport?: { readonly chrom: string; readonly start0: number; readonly end0: number }
  ) => Promise<{ readonly ok: true } | { readonly ok: false; readonly code?: string }>;
  readonly setDifferentialRawReadsExpanded: (expanded: boolean) => void | Promise<void>;
  readonly inspectDataLayer: (input: {
    readonly workspaceRoot: string;
    readonly layerId: string;
  }) => Promise<
    | { readonly ok: true; readonly layer: ArtifactBridgeDataLayerInfo }
    | { readonly ok: false; readonly code?: string }
  >;
  readonly captureDataLayerViews: (
    documentId: string
  ) => Promise<readonly SequenceDataLayerViewTarget[]> | readonly SequenceDataLayerViewTarget[];
  readonly selectDataLayerView: (
    target: SequenceDataLayerViewTarget,
    selection: SequenceDataLayerViewSelection | null
  ) =>
    | Promise<'updated' | 'closed' | 'changed' | 'invalid'>
    | 'updated'
    | 'closed'
    | 'changed'
    | 'invalid';
  readonly notifyDataLayersChanged: () => void;
  readonly selectTableRows: (input: {
    readonly targetPath: string;
    readonly filterColumn?: string;
    readonly values?: readonly string[];
    readonly searchQuery?: string;
    readonly label?: string;
    readonly clear?: boolean;
    readonly requestId?: string;
  }) => void | Promise<void>;
  readonly openFile: (targetPath: string) => void | Promise<void>;
  readonly navigateRetryDelayMs?: number;
}

export type ArtifactBridgeResult =
  | {
      readonly ok: true;
      readonly action: ArtifactBridgeAction['action'];
      readonly summary: string;
    }
  | {
      readonly ok: false;
      readonly action: ArtifactBridgeAction['action'];
      readonly code: string;
    };

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseOptionalBoundedString(
  value: unknown,
  maxLength = MAX_IDENTIFIER_LENGTH
): { readonly valid: true; readonly value?: string } | { readonly valid: false } {
  if (value === undefined) {
    return { valid: true };
  }
  if (typeof value !== 'string' || value.length > maxLength || hasControlChar(value)) {
    return { valid: false };
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return { valid: false };
  }
  return { valid: true, value: trimmed };
}

function isValidResidueNumber(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 1 &&
    value <= MAX_RESIDUE_NUMBER
  );
}

function isValidChain(value: unknown): value is string {
  return typeof value === 'string' && CHAIN_PATTERN.test(value);
}

function parseChrom(value: unknown): string | null {
  if (typeof value !== 'string' || hasControlChar(value)) {
    return null;
  }
  const trimmed = value.trim();
  if (
    trimmed.length < 1 ||
    trimmed.length > MAX_IDENTIFIER_LENGTH ||
    !CHROM_PATTERN.test(trimmed)
  ) {
    return null;
  }
  return trimmed;
}

function isValidGenomeInterval(start0: unknown, end0: unknown): boolean {
  return (
    typeof start0 === 'number' &&
    Number.isSafeInteger(start0) &&
    start0 >= 0 &&
    typeof end0 === 'number' &&
    Number.isSafeInteger(end0) &&
    end0 > start0 &&
    end0 <= MAX_GENOME_END0
  );
}

function isValidRelativeArtifactPath(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    value.length < 1 ||
    value.length > MAX_RELATIVE_PATH_LENGTH ||
    value.includes('\\') ||
    value.startsWith('/') ||
    isAbsolutePathLike(value) ||
    hasControlChar(value)
  ) {
    return false;
  }
  const segments = value.split('/');
  return segments.every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

function isSupportedStructureArtifactPath(relativePath: string): boolean {
  return getTabTypeForFile(relativePath) === 'structure';
}

function extractLayerIdFromPath(layerPath: string): string | null {
  if (!layerPath.endsWith(SEQUENCE_DATA_LAYER_SUFFIX)) return null;
  const filename = getFilename(layerPath);
  if (!filename.endsWith(SEQUENCE_DATA_LAYER_SUFFIX)) return null;
  const stem = filename.slice(0, -SEQUENCE_DATA_LAYER_SUFFIX.length);
  return sequenceDataLayerIdSchema.safeParse(stem).success ? stem : null;
}

function parseResidueColorEntries(raw: unknown): ResidueColorAssignment[] | null {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_RESIDUE_COLOR_ENTRIES) {
    return null;
  }
  const parsed: ResidueColorAssignment[] = [];
  for (const item of raw) {
    if (!isPlainRecord(item)) return null;
    if (!isValidResidueNumber(item.residueNumber)) return null;
    if (item.chain !== undefined && !isValidChain(item.chain)) return null;
    if (typeof item.color !== 'string' || !HEX_COLOR_PATTERN.test(item.color)) return null;
    parsed.push({
      residueNumber: item.residueNumber,
      ...(item.chain !== undefined ? { chain: item.chain } : {}),
      color: item.color,
    });
  }
  return parsed;
}

function parseTableFilterValues(raw: unknown): string[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_TABLE_FILTER_VALUES) {
    return null;
  }
  const parsed: string[] = [];
  for (const item of raw) {
    if (
      typeof item !== 'string' ||
      item.length > MAX_TABLE_FILTER_VALUE_LENGTH ||
      hasControlChar(item)
    ) {
      return null;
    }
    parsed.push(item);
  }
  return parsed;
}

function joinWorkspaceRelativePath(workspaceRoot: string, relativePath: string): string | null {
  const trimmedRoot = workspaceRoot.trim();
  if (!trimmedRoot || hasControlChar(trimmedRoot)) {
    return null;
  }
  if (!isValidRelativeArtifactPath(relativePath)) {
    return null;
  }
  const sep = trimmedRoot.includes('\\') && !trimmedRoot.includes('/') ? '\\' : '/';
  let prefix: string;
  if (trimmedRoot === '/') {
    prefix = '/';
  } else if (/^[A-Za-z]:[\\/]+$/.test(trimmedRoot)) {
    prefix = `${trimmedRoot.slice(0, 2)}${sep}`;
  } else {
    prefix = `${trimmedRoot.replace(/[\\/]+$/, '')}${sep}`;
  }
  const joinedRelative = sep === '\\' ? relativePath.replace(/\//g, '\\') : relativePath;
  const targetPath = `${prefix}${joinedRelative}`;
  if (!isPathInsideBoundary(targetPath, trimmedRoot)) {
    return null;
  }
  if (normalizePathForBoundary(targetPath) === normalizePathForBoundary(trimmedRoot)) {
    return null;
  }
  return targetPath;
}

export function parseArtifactBridgeMessage(raw: unknown): ArtifactBridgeAction | null {
  if (!isPlainRecord(raw)) return null;
  if (raw.type !== ARTIFACT_BRIDGE_MESSAGE_TYPE) return null;

  const requestIdResult = parseOptionalBoundedString(raw.requestId);
  if (!requestIdResult.valid) return null;
  const requestId = requestIdResult.value;

  switch (raw.action) {
    case 'focus-residue': {
      if (!isValidResidueNumber(raw.residueNumber)) return null;
      if (raw.chain !== undefined && !isValidChain(raw.chain)) return null;
      const viewIdResult = parseOptionalBoundedString(raw.structureViewId);
      if (!viewIdResult.valid) return null;
      let structurePath: string | undefined;
      if (raw.structurePath !== undefined) {
        if (
          !isValidRelativeArtifactPath(raw.structurePath) ||
          !isSupportedStructureArtifactPath(raw.structurePath)
        ) {
          return null;
        }
        structurePath = raw.structurePath;
      }
      return {
        action: 'focus-residue',
        residueNumber: raw.residueNumber,
        ...(raw.chain !== undefined ? { chain: raw.chain } : {}),
        ...(viewIdResult.value !== undefined ? { structureViewId: viewIdResult.value } : {}),
        ...(structurePath !== undefined ? { structurePath } : {}),
        ...(requestId !== undefined ? { requestId } : {}),
      };
    }

    case 'navigate-genome': {
      const chrom = parseChrom(raw.chrom);
      if (!chrom) return null;
      if (!isValidGenomeInterval(raw.start0, raw.end0)) return null;
      let trackViewPath: string | undefined;
      if (raw.trackViewPath !== undefined) {
        if (
          !isValidRelativeArtifactPath(raw.trackViewPath) ||
          !raw.trackViewPath.endsWith(TRACK_VIEW_FILE_SUFFIX)
        ) {
          return null;
        }
        trackViewPath = raw.trackViewPath;
      }
      if (raw.revealRawReads !== undefined && typeof raw.revealRawReads !== 'boolean') {
        return null;
      }
      return {
        action: 'navigate-genome',
        chrom,
        start0: raw.start0 as number,
        end0: raw.end0 as number,
        ...(trackViewPath !== undefined ? { trackViewPath } : {}),
        ...(raw.revealRawReads !== undefined ? { revealRawReads: raw.revealRawReads } : {}),
        ...(requestId !== undefined ? { requestId } : {}),
      };
    }

    case 'navigate-sequence': {
      if (!isValidGenomeInterval(raw.start0, raw.end0)) return null;
      let relativePath: string | undefined;
      if (raw.relativePath !== undefined) {
        if (!isValidRelativeArtifactPath(raw.relativePath)) return null;
        relativePath = raw.relativePath;
      }
      return {
        action: 'navigate-sequence',
        ...(relativePath !== undefined ? { relativePath } : {}),
        start0: raw.start0 as number,
        end0: raw.end0 as number,
        ...(requestId !== undefined ? { requestId } : {}),
      };
    }

    case 'color-residues': {
      if (raw.clear !== undefined && typeof raw.clear !== 'boolean') return null;
      const viewIdResult = parseOptionalBoundedString(raw.structureViewId);
      if (!viewIdResult.valid) return null;
      const labelResult = parseOptionalBoundedString(raw.label);
      if (!labelResult.valid) return null;
      let structurePath: string | undefined;
      if (raw.structurePath !== undefined) {
        if (
          !isValidRelativeArtifactPath(raw.structurePath) ||
          !isSupportedStructureArtifactPath(raw.structurePath)
        ) {
          return null;
        }
        structurePath = raw.structurePath;
      }
      if (raw.clear === true) {
        if (raw.colors !== undefined && (!Array.isArray(raw.colors) || raw.colors.length > 0)) {
          return null;
        }
        return {
          action: 'color-residues',
          clear: true,
          ...(viewIdResult.value !== undefined ? { structureViewId: viewIdResult.value } : {}),
          ...(structurePath !== undefined ? { structurePath } : {}),
          ...(labelResult.value !== undefined ? { label: labelResult.value } : {}),
          ...(requestId !== undefined ? { requestId } : {}),
        };
      }
      const colors = parseResidueColorEntries(raw.colors);
      if (!colors) return null;
      return {
        action: 'color-residues',
        colors,
        ...(raw.clear !== undefined ? { clear: raw.clear } : {}),
        ...(viewIdResult.value !== undefined ? { structureViewId: viewIdResult.value } : {}),
        ...(structurePath !== undefined ? { structurePath } : {}),
        ...(labelResult.value !== undefined ? { label: labelResult.value } : {}),
        ...(requestId !== undefined ? { requestId } : {}),
      };
    }

    case 'apply-data-layer': {
      let layerId: string | undefined;
      if (raw.layerId !== undefined) {
        const checked = sequenceDataLayerIdSchema.safeParse(raw.layerId);
        if (!checked.success) return null;
        layerId = checked.data;
      }
      let layerPath: string | undefined;
      if (raw.layerPath !== undefined) {
        if (!isValidRelativeArtifactPath(raw.layerPath)) return null;
        const derivedId = extractLayerIdFromPath(raw.layerPath);
        if (!derivedId) return null;
        if (layerId !== undefined && derivedId !== layerId) return null;
        layerPath = raw.layerPath;
      }
      if (layerId === undefined && layerPath === undefined) return null;

      let targetPath: string | undefined;
      if (raw.targetPath !== undefined) {
        if (!isValidRelativeArtifactPath(raw.targetPath)) return null;
        targetPath = raw.targetPath;
      }
      let trackViewPath: string | undefined;
      if (raw.trackViewPath !== undefined) {
        if (
          !isValidRelativeArtifactPath(raw.trackViewPath) ||
          !raw.trackViewPath.endsWith(TRACK_VIEW_FILE_SUFFIX)
        ) {
          return null;
        }
        trackViewPath = raw.trackViewPath;
      }
      if (raw.visible !== undefined && typeof raw.visible !== 'boolean') return null;
      if (raw.annotationColors !== undefined && typeof raw.annotationColors !== 'boolean') {
        return null;
      }
      if (raw.signalVisible !== undefined && typeof raw.signalVisible !== 'boolean') return null;
      const sampleIdResult = parseOptionalBoundedString(raw.sampleId);
      if (!sampleIdResult.valid) return null;
      let colorScale: SequenceDataLayerPresentation['style']['colorScale'] | undefined;
      if (raw.colorScale !== undefined) {
        const parsedScale = sequenceDataLayerColorScaleSchema.safeParse(raw.colorScale);
        if (!parsedScale.success) return null;
        colorScale = parsedScale.data;
      }
      return {
        action: 'apply-data-layer',
        ...(layerId !== undefined ? { layerId } : {}),
        ...(layerPath !== undefined ? { layerPath } : {}),
        ...(targetPath !== undefined ? { targetPath } : {}),
        ...(trackViewPath !== undefined ? { trackViewPath } : {}),
        ...(raw.visible !== undefined ? { visible: raw.visible } : {}),
        ...(raw.annotationColors !== undefined ? { annotationColors: raw.annotationColors } : {}),
        ...(raw.signalVisible !== undefined ? { signalVisible: raw.signalVisible } : {}),
        ...(sampleIdResult.value !== undefined ? { sampleId: sampleIdResult.value } : {}),
        ...(colorScale !== undefined ? { colorScale } : {}),
        ...(requestId !== undefined ? { requestId } : {}),
      };
    }

    case 'select-table-rows': {
      if (!isValidRelativeArtifactPath(raw.relativePath)) return null;
      if (raw.clear !== undefined && typeof raw.clear !== 'boolean') return null;
      const filterColumnResult = parseOptionalBoundedString(raw.filterColumn);
      if (!filterColumnResult.valid) return null;
      const searchQueryResult = parseOptionalBoundedString(
        raw.searchQuery,
        MAX_TABLE_FILTER_VALUE_LENGTH
      );
      if (!searchQueryResult.valid) return null;
      const labelResult = parseOptionalBoundedString(raw.label);
      if (!labelResult.valid) return null;
      let values: string[] | undefined;
      if (raw.values !== undefined) {
        const parsedValues = parseTableFilterValues(raw.values);
        if (!parsedValues) return null;
        if (parsedValues.length > 0) {
          values = parsedValues;
        } else if (raw.clear !== true) {
          return null;
        }
      }
      if (raw.clear !== true && values === undefined && searchQueryResult.value === undefined) {
        return null;
      }
      return {
        action: 'select-table-rows',
        relativePath: raw.relativePath,
        ...(filterColumnResult.value !== undefined
          ? { filterColumn: filterColumnResult.value }
          : {}),
        ...(values !== undefined ? { values } : {}),
        ...(searchQueryResult.value !== undefined ? { searchQuery: searchQueryResult.value } : {}),
        ...(labelResult.value !== undefined ? { label: labelResult.value } : {}),
        ...(raw.clear !== undefined ? { clear: raw.clear } : {}),
        ...(requestId !== undefined ? { requestId } : {}),
      };
    }

    case 'open-file': {
      if (!isValidRelativeArtifactPath(raw.relativePath)) return null;
      return {
        action: 'open-file',
        relativePath: raw.relativePath,
        ...(requestId !== undefined ? { requestId } : {}),
      };
    }

    default:
      return null;
  }
}

export function buildMolResidueSelection(residueNumber: number, chain?: string): string {
  return chain ? `chain ${chain} and residue ${residueNumber}` : `residue ${residueNumber}`;
}

export function artifactBridgeStatusLabel(action: ArtifactBridgeAction['action']): string {
  switch (action) {
    case 'focus-residue':
      return 'Focused structure residue';
    case 'navigate-genome':
      return 'Navigated genome view';
    case 'navigate-sequence':
      return 'Navigated sequence view';
    case 'color-residues':
      return 'Colored structure residues';
    case 'apply-data-layer':
      return 'Applied sequence data layer';
    case 'select-table-rows':
      return 'Filtered table rows';
    case 'open-file':
      return 'Opened workspace file';
  }
}

function resolvePlotHostPanelId(store: CanvasStoreState): string | null {
  const panelIds = Object.keys(store.panels);
  const focusedId =
    store.focusedPanelId && store.panels[store.focusedPanelId] ? store.focusedPanelId : null;
  const isPlotPanel = (panelId: string) => {
    const panel = store.panels[panelId];
    const activeTab = panel?.tabs.find((tab) => tab.id === panel.activeTabId);
    return activeTab?.type === 'html' || activeTab?.type === 'page';
  };
  if (focusedId && isPlotPanel(focusedId)) return focusedId;
  const plotPanelId = panelIds.find(isPlotPanel);
  return plotPanelId ?? focusedId ?? panelIds[0] ?? null;
}

function resolveOppositePanelId(store: CanvasStoreState): {
  readonly panelId: string;
  readonly createdPanelId?: string;
  readonly plotHostPanelId: string | null;
} {
  const plotHostPanelId = resolvePlotHostPanelId(store);
  const existingOther = Object.keys(store.panels).find((panelId) => panelId !== plotHostPanelId);
  if (existingOther) {
    return { panelId: existingOther, plotHostPanelId };
  }
  if (plotHostPanelId && typeof store.splitPanel === 'function') {
    const createdPanelId = store.splitPanel(plotHostPanelId, 'vertical');
    if (createdPanelId) {
      return { panelId: createdPanelId, createdPanelId, plotHostPanelId };
    }
  }
  return { panelId: plotHostPanelId ?? '', plotHostPanelId };
}

function activateExistingTabBesidePlot(
  store: CanvasStoreState,
  existing: { readonly panelId: string; readonly tabId: string }
): { readonly panelId: string; readonly tabId: string } {
  const plotHostPanelId = resolvePlotHostPanelId(store);
  if (existing.panelId !== plotHostPanelId) {
    store.setActiveTab(existing.panelId, existing.tabId);
    return existing;
  }
  const hostPanel = store.panels[existing.panelId];
  if (hostPanel?.activeTabId === existing.tabId) {
    return existing;
  }
  const { panelId: otherPanelId } = resolveOppositePanelId(store);
  if (otherPanelId && otherPanelId !== existing.panelId && typeof store.moveTab === 'function') {
    store.moveTab(existing.panelId, otherPanelId, existing.tabId);
    store.setActiveTab(otherPanelId, existing.tabId);
    return { panelId: otherPanelId, tabId: existing.tabId };
  }
  store.setActiveTab(existing.panelId, existing.tabId);
  return existing;
}

export async function openTabBesidePlot(
  type: TabType,
  entityId: string,
  label: string,
  extra?: Omit<CanvasTab, 'id' | 'type' | 'entityId' | 'label'>
): Promise<{ readonly panelId: string; readonly tabId: string }> {
  const { useCanvasStore } = await import('../canvas/public/canvas-store');
  const store = useCanvasStore.getState();
  const existing = store.findTab(type, entityId);
  if (existing) {
    return activateExistingTabBesidePlot(store, existing);
  }
  const { panelId: otherPanelId } = resolveOppositePanelId(store);
  if (otherPanelId) {
    const tabId = store.openTab(otherPanelId, { type, entityId, label, ...extra });
    return { panelId: otherPanelId, tabId };
  }
  const tabId = store.openInFocusedPanel(type, entityId, label, extra);
  return { panelId: useCanvasStore.getState().focusedPanelId ?? '', tabId };
}

function sequenceTabMatchesPath(tab: CanvasTab, targetPath: string): boolean {
  if (tab.type !== 'sequence' || tab.indexedGenome) return false;
  if (tab.entityId === targetPath) return true;
  const normalizedTarget = normalizePathForBoundary(targetPath);
  const doc = tab.sequenceDocument;
  if (!doc) return false;
  if (doc.kind === 'managed-sequence') {
    return (
      normalizePathForBoundary(doc.packageRoot) === normalizedTarget ||
      isPathInsideBoundary(targetPath, doc.packageRoot)
    );
  }
  if (doc.kind === 'import-source-sequence') {
    return normalizePathForBoundary(doc.sourcePath) === normalizedTarget;
  }
  return false;
}

function findOpenSequenceTabForPath(
  store: CanvasStoreState,
  targetPath: string
): { readonly panelId: string; readonly tabId: string; readonly label: string } | null {
  for (const [panelId, panel] of Object.entries(store.panels)) {
    const match = panel.tabs.find((tab) => sequenceTabMatchesPath(tab, targetPath));
    if (match) {
      return { panelId, tabId: match.id, label: match.label };
    }
  }
  return null;
}

const COORDINATED_OPEN_TAB_TYPES = new Set<TabType>([
  'sequence',
  'structure',
  'page',
  'design',
  'primer',
  'scientific-document',
]);

async function openWorkspaceFileBesidePlot(
  targetPath: string
): Promise<
  | { readonly ok: true; readonly panelId: string; readonly tabId: string; readonly label: string }
  | { readonly ok: false; readonly code: string }
> {
  if (targetPath.endsWith(TRACK_VIEW_FILE_SUFFIX)) {
    const opened = await defaultOpenTrackView(targetPath);
    if (!opened.ok) {
      return { ok: false, code: opened.code || 'TRACK_VIEW_OPEN_FAILED' };
    }
    return { ok: true, panelId: '', tabId: '', label: getFilename(targetPath) };
  }

  const tabType = getTabTypeForFile(targetPath);
  const label = getFilename(targetPath);

  if (!COORDINATED_OPEN_TAB_TYPES.has(tabType)) {
    const placed = await openTabBesidePlot(tabType, targetPath, label);
    return { ok: true, panelId: placed.panelId, tabId: placed.tabId, label };
  }

  const { useCanvasStore } = await import('../canvas/public/canvas-store');
  const store = useCanvasStore.getState();

  if (tabType === 'sequence') {
    const existingSeq = findOpenSequenceTabForPath(store, targetPath);
    if (existingSeq) {
      const placed = activateExistingTabBesidePlot(store, existingSeq);
      return { ok: true, panelId: placed.panelId, tabId: placed.tabId, label: existingSeq.label };
    }
  } else {
    const existing = store.findTab(tabType, targetPath);
    if (existing) {
      const placed = activateExistingTabBesidePlot(store, existing);
      return { ok: true, panelId: placed.panelId, tabId: placed.tabId, label };
    }
  }

  const { panelId: otherPanelId, createdPanelId } = resolveOppositePanelId(store);
  const { openSelectedDocument } =
    await import('../document-opening/public/open-selected-document');
  const result = await openSelectedDocument(
    targetPath,
    tabType,
    label,
    undefined,
    otherPanelId ? { kind: 'panel', panelId: otherPanelId } : { kind: 'smart' }
  );
  if (result.status === 'presented') {
    return { ok: true, panelId: result.panelId, tabId: result.tabId, label };
  }
  if (createdPanelId && useCanvasStore.getState().panels[createdPanelId]?.tabs.length === 0) {
    useCanvasStore.getState().closePanel(createdPanelId);
  }
  return { ok: false, code: 'FILE_OPEN_FAILED' };
}

async function defaultListStructures(): ReturnType<ArtifactBridgeDependencies['listStructures']> {
  const { handleMolListStructures } = await import('../agent-bridge/public/structure-navigation');
  const result = await handleMolListStructures({});
  if (!result.ok) {
    return { ok: false, code: result.code };
  }
  return {
    ok: true,
    structures: result.structures.map((entry) => ({
      structureViewId: entry.structureViewId,
      viewerStatus: entry.viewerStatus,
    })),
  };
}

async function defaultSelectResidues(input: {
  readonly structureViewId: string;
  readonly selection: string;
}): ReturnType<ArtifactBridgeDependencies['selectResidues']> {
  const { handleMolSelectResidues } = await import('../agent-bridge/public/structure-navigation');
  const result = await handleMolSelectResidues({
    structureViewId: input.structureViewId,
    selection: input.selection,
  });
  return result.ok ? { ok: true } : { ok: false, code: result.code };
}

async function defaultFocusResidues(input: {
  readonly structureViewId: string;
  readonly selection: string;
}): ReturnType<ArtifactBridgeDependencies['focusResidues']> {
  const { handleMolFocus } = await import('../agent-bridge/public/structure-navigation');
  const result = await handleMolFocus({
    structureViewId: input.structureViewId,
    selection: input.selection,
  });
  return result.ok ? { ok: true } : { ok: false, code: result.code };
}

async function defaultColorResidues(input: {
  readonly structureViewId: string;
  readonly colors: readonly ResidueColorAssignment[];
}): ReturnType<ArtifactBridgeDependencies['colorResidues']> {
  const { handleMolColorResidues } = await import('../agent-bridge/public/structure-navigation');
  const result = await handleMolColorResidues({
    structureViewId: input.structureViewId,
    colors: [...input.colors],
  });
  return result.ok ? { ok: true } : { ok: false, code: result.code };
}

async function defaultClearResidueColors(input: {
  readonly structureViewId: string;
}): ReturnType<ArtifactBridgeDependencies['clearResidueColors']> {
  const { handleMolClearResidueColors } =
    await import('../agent-bridge/public/structure-navigation');
  const result = await handleMolClearResidueColors({
    structureViewId: input.structureViewId,
  });
  return result.ok ? { ok: true } : { ok: false, code: result.code };
}

async function defaultOpenStructureFile(
  targetPath: string
): ReturnType<ArtifactBridgeDependencies['openStructureFile']> {
  const opened = await openWorkspaceFileBesidePlot(targetPath);
  return opened.ok ? { ok: true } : { ok: false, code: opened.code || 'STRUCTURE_OPEN_FAILED' };
}

async function defaultNavigateGenome(input: {
  readonly chrom: string;
  readonly start0: number;
  readonly end0: number;
}): ReturnType<ArtifactBridgeDependencies['navigateGenome']> {
  const { createSetIndexedCurrentViewTool } =
    await import('../ai/public/tools/indexed-current-view');
  const tool = createSetIndexedCurrentViewTool();
  if (!tool.execute) {
    return { ok: false, code: 'GENOME_NAVIGATION_UNAVAILABLE' };
  }
  const callId =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : String(Date.now());
  const result = await tool.execute(
    {
      chrom: input.chrom,
      start0: input.start0,
      end0: input.end0,
    },
    {
      toolCallId: `artifact-bridge:${callId}`,
      messages: [],
    }
  );
  if (result && typeof result === 'object' && 'ok' in result) {
    if (result.ok) return { ok: true };
    const code =
      'code' in result && typeof result.code === 'string' && result.code
        ? result.code
        : 'GENOME_NAVIGATION_FAILED';
    return { ok: false, code };
  }
  return { ok: false, code: 'GENOME_NAVIGATION_FAILED' };
}

async function defaultNavigateSequence(input: {
  readonly targetPath?: string;
  readonly start0: number;
  readonly end0: number;
  readonly requestId?: string;
}): ReturnType<ArtifactBridgeDependencies['navigateSequence']> {
  const { useCanvasStore } = await import('../canvas/public/canvas-store');
  let targetPanelId: string;
  let targetTabId: string;
  let targetLabel: string | undefined;

  if (input.targetPath) {
    const opened = await openWorkspaceFileBesidePlot(input.targetPath);
    if (!opened.ok) {
      return { ok: false, code: opened.code || 'SEQUENCE_OPEN_FAILED' };
    }
    targetPanelId = opened.panelId;
    targetTabId = opened.tabId;
    targetLabel = opened.label;
  } else {
    const store = useCanvasStore.getState();
    const plotHostPanelId = resolvePlotHostPanelId(store);
    const candidates: Array<{
      panelId: string;
      tab: CanvasTab;
      active: boolean;
      nonPlotPanel: boolean;
    }> = [];
    for (const [panelId, panel] of Object.entries(store.panels)) {
      for (const tab of panel.tabs) {
        if (tab.type === 'sequence' && !tab.indexedGenome) {
          candidates.push({
            panelId,
            tab,
            active: panel.activeTabId === tab.id,
            nonPlotPanel: panelId !== plotHostPanelId,
          });
        }
      }
    }
    const chosen =
      candidates.find((entry) => entry.nonPlotPanel && entry.active) ??
      candidates.find((entry) => entry.nonPlotPanel) ??
      candidates.find((entry) => entry.active) ??
      candidates[0];
    if (!chosen) {
      return { ok: false, code: 'NO_SEQUENCE_VIEW' };
    }
    const placed = activateExistingTabBesidePlot(store, {
      panelId: chosen.panelId,
      tabId: chosen.tab.id,
    });
    targetPanelId = placed.panelId;
    targetTabId = placed.tabId;
    targetLabel = chosen.tab.label;
  }

  useCanvasStore.getState().setTabViewState(targetPanelId, targetTabId, {
    highlightRange: { start: input.start0, end: input.end0 - 1 },
    scrollPosition: input.start0 + 1,
    sequenceNavigationRequestId: input.requestId ?? String(Date.now()),
  });

  return { ok: true, label: targetLabel };
}

async function defaultOpenTrackView(
  targetPath: string,
  initialViewport?: { readonly chrom: string; readonly start0: number; readonly end0: number }
): ReturnType<ArtifactBridgeDependencies['openTrackView']> {
  try {
    const [{ useCanvasStore }, { openTrackView, waitForTrackViewReady }] = await Promise.all([
      import('../canvas/public/canvas-store'),
      import('../sequence/public/open-track-view'),
    ]);
    const store = useCanvasStore.getState();
    const { panelId: otherPanelId } = resolveOppositePanelId(store);
    const tabId = await openTrackView(targetPath, {
      placement: otherPanelId ? { kind: 'panel', panelId: otherPanelId } : { kind: 'smart' },
      ...(initialViewport ? { initialViewport } : {}),
    });
    await waitForTrackViewReady(tabId, 6000);
    return { ok: true };
  } catch {
    return { ok: false, code: 'TRACK_VIEW_OPEN_FAILED' };
  }
}

async function defaultSetDifferentialRawReadsExpanded(expanded: boolean): Promise<void> {
  const { setActiveIndexedDifferentialRawReads } =
    await import('../sequence/public/open-track-view');
  setActiveIndexedDifferentialRawReads(expanded);
}

async function defaultInspectDataLayer(input: {
  readonly workspaceRoot: string;
  readonly layerId: string;
}): ReturnType<ArtifactBridgeDependencies['inspectDataLayer']> {
  const { platform } = await import('../../platform');
  const result = await platform().sequenceDataLayers.run({
    operation: 'inspect',
    project: input.workspaceRoot,
    id: input.layerId,
  });
  if (result.status !== 'published') {
    return { ok: false, code: 'DATA_LAYER_NOT_FOUND' };
  }
  return {
    ok: true,
    layer: {
      id: result.document.id,
      label: result.document.label,
      targetDocumentId: result.document.target.documentId,
      presentation: result.document.presentation,
      sampleIds: result.document.dataset.samples.map((sample) => sample.id),
    },
  };
}

async function defaultCaptureDataLayerViews(
  documentId: string
): Promise<readonly SequenceDataLayerViewTarget[]> {
  const { captureSequenceDataLayerViews } =
    await import('../sequence/public/sequence-data-layer-view-commands');
  return captureSequenceDataLayerViews(documentId);
}

async function defaultSelectDataLayerView(
  target: SequenceDataLayerViewTarget,
  selection: SequenceDataLayerViewSelection | null
): Promise<'updated' | 'closed' | 'changed' | 'invalid'> {
  const { selectSequenceDataLayerView } =
    await import('../sequence/public/sequence-data-layer-view-commands');
  return selectSequenceDataLayerView(target, selection);
}

function defaultNotifyDataLayersChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(SEQUENCE_DATA_LAYERS_CHANGED));
  }
}

async function defaultSelectTableRows(input: {
  readonly targetPath: string;
  readonly filterColumn?: string;
  readonly values?: readonly string[];
  readonly searchQuery?: string;
  readonly label?: string;
  readonly clear?: boolean;
  readonly requestId?: string;
}): Promise<void> {
  const { useTableBridgeFilterStore } = await import('./table-bridge-store');
  if (input.clear === true) {
    useTableBridgeFilterStore.getState().clearFilter(input.targetPath);
  } else {
    useTableBridgeFilterStore.getState().setFilter(input.targetPath, {
      ...(input.filterColumn !== undefined ? { filterColumn: input.filterColumn } : {}),
      ...(input.values !== undefined ? { values: input.values } : {}),
      ...(input.searchQuery !== undefined ? { searchQuery: input.searchQuery } : {}),
      ...(input.label !== undefined ? { label: input.label } : {}),
      ...(input.requestId !== undefined ? { requestId: input.requestId } : {}),
    });
  }
  await openTabBesidePlot('table', input.targetPath, getFilename(input.targetPath));
}

async function defaultOpenFile(targetPath: string): Promise<void> {
  const opened = await openWorkspaceFileBesidePlot(targetPath);
  if (!opened.ok) {
    throw new Error(opened.code || 'FILE_OPEN_FAILED');
  }
}

function pickStructureTarget(
  structures: readonly ArtifactBridgeStructureSummary[],
  structureViewId?: string
): ArtifactBridgeStructureSummary | undefined {
  return structureViewId
    ? structures.find((entry) => entry.structureViewId === structureViewId)
    : (structures.find((entry) => entry.viewerStatus === 'active') ?? structures[0]);
}

async function resolveStructureTargetViewId(
  input: { readonly structureViewId?: string; readonly structurePath?: string },
  context: ArtifactBridgeContext,
  deps: {
    readonly listStructures: ArtifactBridgeDependencies['listStructures'];
    readonly openStructureFile: ArtifactBridgeDependencies['openStructureFile'];
    readonly navigateRetryDelayMs: number;
  }
): Promise<
  | { readonly ok: true; readonly structureViewId: string }
  | { readonly ok: false; readonly code: string }
> {
  const listed = await deps.listStructures();
  if (!listed.ok) {
    return { ok: false, code: listed.code || 'STRUCTURE_LIST_FAILED' };
  }
  const structures = Array.isArray(listed.structures) ? listed.structures : [];
  const existingTarget = pickStructureTarget(structures, input.structureViewId);
  if (existingTarget?.structureViewId) {
    return { ok: true, structureViewId: existingTarget.structureViewId };
  }
  if (!input.structurePath) {
    return { ok: false, code: 'NO_STRUCTURE_VIEW' };
  }
  if (!context.workspaceRoot || typeof context.workspaceRoot !== 'string') {
    return { ok: false, code: 'NO_WORKSPACE_ROOT' };
  }
  if (!isSupportedStructureArtifactPath(input.structurePath)) {
    return { ok: false, code: 'INVALID_RELATIVE_PATH' };
  }
  const targetPath = joinWorkspaceRelativePath(context.workspaceRoot, input.structurePath);
  if (!targetPath) {
    return { ok: false, code: 'INVALID_RELATIVE_PATH' };
  }
  const opened = await deps.openStructureFile(targetPath);
  if (!opened.ok) {
    return { ok: false, code: opened.code || 'STRUCTURE_OPEN_FAILED' };
  }
  let fallbackId: string | null = null;
  for (let attempt = 0; attempt < 60; attempt++) {
    const refreshed = await deps.listStructures();
    if (refreshed.ok) {
      const nextStructures = Array.isArray(refreshed.structures) ? refreshed.structures : [];
      const candidate = pickStructureTarget(nextStructures, input.structureViewId);
      if (candidate?.structureViewId) {
        fallbackId = candidate.structureViewId;
        if (
          candidate.viewerStatus === 'active' ||
          candidate.viewerStatus === 'error' ||
          candidate.viewerStatus === undefined
        ) {
          return { ok: true, structureViewId: candidate.structureViewId };
        }
      }
    }
    if (deps.navigateRetryDelayMs > 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, deps.navigateRetryDelayMs));
    }
  }
  return fallbackId
    ? { ok: true, structureViewId: fallbackId }
    : { ok: false, code: 'NO_STRUCTURE_VIEW' };
}

export async function dispatchArtifactBridgeAction(
  action: ArtifactBridgeAction,
  context: ArtifactBridgeContext,
  deps?: Partial<ArtifactBridgeDependencies>
): Promise<ArtifactBridgeResult> {
  const listStructures = deps?.listStructures ?? defaultListStructures;
  const selectResidues = deps?.selectResidues ?? defaultSelectResidues;
  const focusResidues = deps?.focusResidues ?? defaultFocusResidues;
  const colorResidues = deps?.colorResidues ?? defaultColorResidues;
  const clearResidueColors = deps?.clearResidueColors ?? defaultClearResidueColors;
  const openStructureFile = deps?.openStructureFile ?? defaultOpenStructureFile;
  const navigateGenome = deps?.navigateGenome ?? defaultNavigateGenome;
  const navigateSequence = deps?.navigateSequence ?? defaultNavigateSequence;
  const openTrackView = deps?.openTrackView ?? defaultOpenTrackView;
  const setDifferentialRawReadsExpanded =
    deps?.setDifferentialRawReadsExpanded ?? defaultSetDifferentialRawReadsExpanded;
  const inspectDataLayer = deps?.inspectDataLayer ?? defaultInspectDataLayer;
  const captureDataLayerViews = deps?.captureDataLayerViews ?? defaultCaptureDataLayerViews;
  const selectDataLayerView = deps?.selectDataLayerView ?? defaultSelectDataLayerView;
  const notifyDataLayersChanged = deps?.notifyDataLayersChanged ?? defaultNotifyDataLayersChanged;
  const selectTableRows = deps?.selectTableRows ?? defaultSelectTableRows;
  const openFile = deps?.openFile ?? defaultOpenFile;
  const navigateRetryDelayMs = deps?.navigateRetryDelayMs ?? 150;

  try {
    switch (action.action) {
      case 'focus-residue': {
        if (
          !isValidResidueNumber(action.residueNumber) ||
          (action.chain !== undefined && !isValidChain(action.chain))
        ) {
          return { ok: false, action: 'focus-residue', code: 'INVALID_ACTION' };
        }
        const resolved = await resolveStructureTargetViewId(
          { structureViewId: action.structureViewId, structurePath: action.structurePath },
          context,
          { listStructures, openStructureFile, navigateRetryDelayMs }
        );
        if (!resolved.ok) {
          return { ok: false, action: 'focus-residue', code: resolved.code };
        }

        const selection = buildMolResidueSelection(action.residueNumber, action.chain);
        const selected = await selectResidues({
          structureViewId: resolved.structureViewId,
          selection,
        });
        if (!selected.ok) {
          return {
            ok: false,
            action: 'focus-residue',
            code: selected.code || 'SELECT_RESIDUES_FAILED',
          };
        }

        const focused = await focusResidues({
          structureViewId: resolved.structureViewId,
          selection,
        });
        if (!focused.ok) {
          return {
            ok: false,
            action: 'focus-residue',
            code: focused.code || 'FOCUS_RESIDUES_FAILED',
          };
        }

        return {
          ok: true,
          action: 'focus-residue',
          summary: action.chain
            ? `Focused chain ${action.chain} residue ${action.residueNumber}`
            : `Focused residue ${action.residueNumber}`,
        };
      }

      case 'color-residues': {
        const isClear = action.clear === true;
        if (!isClear) {
          const validColors = parseResidueColorEntries(action.colors);
          if (!validColors) {
            return { ok: false, action: 'color-residues', code: 'INVALID_ACTION' };
          }
        }
        const resolved = await resolveStructureTargetViewId(
          { structureViewId: action.structureViewId, structurePath: action.structurePath },
          context,
          { listStructures, openStructureFile, navigateRetryDelayMs }
        );
        if (!resolved.ok) {
          return { ok: false, action: 'color-residues', code: resolved.code };
        }

        if (isClear) {
          const cleared = await clearResidueColors({
            structureViewId: resolved.structureViewId,
          });
          if (!cleared.ok) {
            return {
              ok: false,
              action: 'color-residues',
              code: cleared.code || 'CLEAR_RESIDUE_COLORS_FAILED',
            };
          }
          return {
            ok: true,
            action: 'color-residues',
            summary: action.label
              ? `Cleared ${action.label} residue colors`
              : 'Cleared structure residue colors',
          };
        }

        const colors = action.colors!;
        const painted = await colorResidues({
          structureViewId: resolved.structureViewId,
          colors,
        });
        if (!painted.ok) {
          return {
            ok: false,
            action: 'color-residues',
            code: painted.code || 'COLOR_RESIDUES_FAILED',
          };
        }
        const countLabel = `${colors.length} ${colors.length === 1 ? 'residue' : 'residues'}`;
        return {
          ok: true,
          action: 'color-residues',
          summary: action.label
            ? `Colored ${countLabel} (${action.label})`
            : `Colored ${countLabel}`,
        };
      }

      case 'navigate-genome': {
        const chrom = parseChrom(action.chrom);
        if (!chrom || !isValidGenomeInterval(action.start0, action.end0)) {
          return { ok: false, action: 'navigate-genome', code: 'INVALID_ACTION' };
        }
        let result = await navigateGenome({
          chrom,
          start0: action.start0,
          end0: action.end0,
        });
        if (!result.ok && result.code === 'NO_INDEXED_VIEW' && action.trackViewPath) {
          if (!context.workspaceRoot || typeof context.workspaceRoot !== 'string') {
            return { ok: false, action: 'navigate-genome', code: 'NO_WORKSPACE_ROOT' };
          }
          if (!action.trackViewPath.endsWith(TRACK_VIEW_FILE_SUFFIX)) {
            return { ok: false, action: 'navigate-genome', code: 'INVALID_RELATIVE_PATH' };
          }
          const targetPath = joinWorkspaceRelativePath(context.workspaceRoot, action.trackViewPath);
          if (!targetPath) {
            return { ok: false, action: 'navigate-genome', code: 'INVALID_RELATIVE_PATH' };
          }
          const opened = await openTrackView(targetPath, {
            chrom,
            start0: action.start0,
            end0: action.end0,
          });
          if (!opened.ok) {
            return {
              ok: false,
              action: 'navigate-genome',
              code: opened.code || 'TRACK_VIEW_OPEN_FAILED',
            };
          }
          let viewNotAppliedAttempts = 0;
          for (let attempt = 0; attempt < 20; attempt++) {
            result = await navigateGenome({
              chrom,
              start0: action.start0,
              end0: action.end0,
            });
            if (result.ok) break;
            if (result.code === 'VIEW_NOT_APPLIED') {
              viewNotAppliedAttempts += 1;
              if (viewNotAppliedAttempts >= 3) break;
            } else if (result.code !== 'NO_INDEXED_VIEW') {
              break;
            }
            if (navigateRetryDelayMs > 0) {
              await new Promise<void>((resolve) => setTimeout(resolve, navigateRetryDelayMs));
            }
          }
        }
        if (!result.ok) {
          return {
            ok: false,
            action: 'navigate-genome',
            code: result.code || 'GENOME_NAVIGATION_FAILED',
          };
        }
        if (action.revealRawReads !== undefined) {
          await setDifferentialRawReadsExpanded(action.revealRawReads);
        }
        return {
          ok: true,
          action: 'navigate-genome',
          summary: `Navigated to ${chrom}:${action.start0}-${action.end0}`,
        };
      }

      case 'navigate-sequence': {
        if (!isValidGenomeInterval(action.start0, action.end0)) {
          return { ok: false, action: 'navigate-sequence', code: 'INVALID_ACTION' };
        }
        let targetPath: string | undefined;
        if (action.relativePath !== undefined) {
          if (!context.workspaceRoot || typeof context.workspaceRoot !== 'string') {
            return { ok: false, action: 'navigate-sequence', code: 'NO_WORKSPACE_ROOT' };
          }
          const resolved = joinWorkspaceRelativePath(context.workspaceRoot, action.relativePath);
          if (!resolved) {
            return { ok: false, action: 'navigate-sequence', code: 'INVALID_RELATIVE_PATH' };
          }
          targetPath = resolved;
        }
        const navResult = await navigateSequence({
          ...(targetPath !== undefined ? { targetPath } : {}),
          start0: action.start0,
          end0: action.end0,
          ...(action.requestId !== undefined ? { requestId: action.requestId } : {}),
        });
        if (!navResult.ok) {
          return {
            ok: false,
            action: 'navigate-sequence',
            code: navResult.code || 'SEQUENCE_NAVIGATION_FAILED',
          };
        }
        const rangeText = `${action.start0 + 1}-${action.end0} bp`;
        return {
          ok: true,
          action: 'navigate-sequence',
          summary: navResult.label
            ? `Navigated ${navResult.label} to ${rangeText}`
            : `Navigated sequence to ${rangeText}`,
        };
      }

      case 'apply-data-layer': {
        if (!context.workspaceRoot || typeof context.workspaceRoot !== 'string') {
          return { ok: false, action: 'apply-data-layer', code: 'NO_WORKSPACE_ROOT' };
        }
        let derivedLayerId: string | undefined;
        if (action.layerPath !== undefined) {
          if (!action.layerPath.endsWith(SEQUENCE_DATA_LAYER_SUFFIX)) {
            return { ok: false, action: 'apply-data-layer', code: 'INVALID_RELATIVE_PATH' };
          }
          if (!joinWorkspaceRelativePath(context.workspaceRoot, action.layerPath)) {
            return { ok: false, action: 'apply-data-layer', code: 'INVALID_RELATIVE_PATH' };
          }
          derivedLayerId = extractLayerIdFromPath(action.layerPath) ?? undefined;
          if (!derivedLayerId) {
            return { ok: false, action: 'apply-data-layer', code: 'INVALID_ACTION' };
          }
        }
        const layerId = action.layerId ?? derivedLayerId;
        if (
          !layerId ||
          !sequenceDataLayerIdSchema.safeParse(layerId).success ||
          (derivedLayerId !== undefined && derivedLayerId !== layerId)
        ) {
          return { ok: false, action: 'apply-data-layer', code: 'INVALID_ACTION' };
        }
        if (
          action.colorScale !== undefined &&
          !sequenceDataLayerColorScaleSchema.safeParse(action.colorScale).success
        ) {
          return { ok: false, action: 'apply-data-layer', code: 'INVALID_ACTION' };
        }

        const inspected = await inspectDataLayer({
          workspaceRoot: context.workspaceRoot,
          layerId,
        });
        if (!inspected.ok) {
          return {
            ok: false,
            action: 'apply-data-layer',
            code: inspected.code || 'DATA_LAYER_NOT_FOUND',
          };
        }
        const layer = inspected.layer;
        if (
          action.sampleId !== undefined &&
          layer.sampleIds &&
          !layer.sampleIds.includes(action.sampleId)
        ) {
          return { ok: false, action: 'apply-data-layer', code: 'INVALID_SAMPLE_ID' };
        }

        let views = await captureDataLayerViews(layer.targetDocumentId);
        if (views.length === 0 && action.trackViewPath) {
          if (!action.trackViewPath.endsWith(TRACK_VIEW_FILE_SUFFIX)) {
            return { ok: false, action: 'apply-data-layer', code: 'INVALID_RELATIVE_PATH' };
          }
          const trackPath = joinWorkspaceRelativePath(context.workspaceRoot, action.trackViewPath);
          if (!trackPath) {
            return { ok: false, action: 'apply-data-layer', code: 'INVALID_RELATIVE_PATH' };
          }
          const opened = await openTrackView(trackPath);
          if (!opened.ok) {
            return {
              ok: false,
              action: 'apply-data-layer',
              code: opened.code || 'TRACK_VIEW_OPEN_FAILED',
            };
          }
          for (let attempt = 0; attempt < 20; attempt++) {
            views = await captureDataLayerViews(layer.targetDocumentId);
            if (views.length > 0) break;
            if (navigateRetryDelayMs > 0) {
              await new Promise<void>((resolve) => setTimeout(resolve, navigateRetryDelayMs));
            }
          }
        } else if (views.length === 0 && action.targetPath) {
          const resolvedTargetPath = joinWorkspaceRelativePath(
            context.workspaceRoot,
            action.targetPath
          );
          if (!resolvedTargetPath) {
            return { ok: false, action: 'apply-data-layer', code: 'INVALID_RELATIVE_PATH' };
          }
          await openFile(resolvedTargetPath);
          for (let attempt = 0; attempt < 20; attempt++) {
            views = await captureDataLayerViews(layer.targetDocumentId);
            if (views.length > 0) break;
            if (navigateRetryDelayMs > 0) {
              await new Promise<void>((resolve) => setTimeout(resolve, navigateRetryDelayMs));
            }
          }
        }

        if (views.length === 0) {
          return { ok: false, action: 'apply-data-layer', code: 'NO_SEQUENCE_VIEW' };
        }

        const shouldBeVisible = action.visible !== false;
        const hasPresentationOverride =
          action.sampleId !== undefined ||
          action.annotationColors !== undefined ||
          action.signalVisible !== undefined ||
          action.colorScale !== undefined;

        let updatedCount = 0;
        for (const view of views) {
          const previous =
            view.selection?.project === context.workspaceRoot ? view.selection : undefined;
          const previousVisible = previous
            ? previous.visibleLayerIds !== undefined
              ? [...previous.visibleLayerIds]
              : previous.layerId
                ? [previous.layerId]
                : []
            : [];
          const previousPresentations = previous?.presentationByLayerId ?? {};
          const basePresentation = previousPresentations[layerId] ?? layer.presentation;
          const nextPresentation: SequenceDataLayerPresentation = {
            ...basePresentation,
            ...(action.sampleId !== undefined ? { sampleId: action.sampleId } : {}),
            ...(action.annotationColors !== undefined
              ? { annotationColors: action.annotationColors }
              : {}),
            ...(action.signalVisible !== undefined ? { signalVisible: action.signalVisible } : {}),
            ...(action.colorScale !== undefined
              ? { style: { ...basePresentation.style, colorScale: action.colorScale } }
              : {}),
          };
          if (!sequenceDataLayerPresentationSchema.safeParse(nextPresentation).success) {
            return { ok: false, action: 'apply-data-layer', code: 'INVALID_ACTION' };
          }
          const nextVisibleLayerIds = shouldBeVisible
            ? [...previousVisible.filter((id) => id !== layerId), layerId]
            : previousVisible.filter((id) => id !== layerId);
          const nextLayerId = shouldBeVisible
            ? layerId
            : previous?.layerId === layerId
              ? (nextVisibleLayerIds[nextVisibleLayerIds.length - 1] ?? null)
              : (previous?.layerId ?? null);
          const nextPresentationByLayerId =
            hasPresentationOverride || Object.keys(previousPresentations).length > 0
              ? {
                  ...previousPresentations,
                  ...(hasPresentationOverride ? { [layerId]: nextPresentation } : {}),
                }
              : undefined;

          const status = await selectDataLayerView(view, {
            project: context.workspaceRoot,
            layerId: nextLayerId,
            visibleLayerIds: nextVisibleLayerIds,
            ...(nextPresentationByLayerId
              ? { presentationByLayerId: nextPresentationByLayerId }
              : {}),
          });
          if (status === 'updated') {
            updatedCount += 1;
          }
        }

        if (updatedCount === 0) {
          return { ok: false, action: 'apply-data-layer', code: 'DATA_LAYER_APPLY_FAILED' };
        }
        notifyDataLayersChanged();
        return {
          ok: true,
          action: 'apply-data-layer',
          summary: shouldBeVisible
            ? `Applied data layer ${layer.label}`
            : `Hid data layer ${layer.label}`,
        };
      }

      case 'select-table-rows': {
        if (!context.workspaceRoot || typeof context.workspaceRoot !== 'string') {
          return { ok: false, action: 'select-table-rows', code: 'NO_WORKSPACE_ROOT' };
        }
        const targetPath = joinWorkspaceRelativePath(context.workspaceRoot, action.relativePath);
        if (!targetPath) {
          return { ok: false, action: 'select-table-rows', code: 'INVALID_RELATIVE_PATH' };
        }
        const isClear = action.clear === true;
        if (
          !isClear &&
          (!action.values || action.values.length === 0) &&
          !action.searchQuery?.trim()
        ) {
          return { ok: false, action: 'select-table-rows', code: 'INVALID_ACTION' };
        }
        await selectTableRows({
          targetPath,
          ...(action.filterColumn !== undefined ? { filterColumn: action.filterColumn } : {}),
          ...(action.values !== undefined ? { values: action.values } : {}),
          ...(action.searchQuery !== undefined ? { searchQuery: action.searchQuery } : {}),
          ...(action.label !== undefined ? { label: action.label } : {}),
          ...(action.clear !== undefined ? { clear: action.clear } : {}),
          ...(action.requestId !== undefined ? { requestId: action.requestId } : {}),
        });
        const filename = getFilename(targetPath);
        return {
          ok: true,
          action: 'select-table-rows',
          summary: isClear
            ? `Cleared filter on ${filename}`
            : action.label
              ? `Filtered ${filename}: ${action.label}`
              : `Filtered ${filename}`,
        };
      }

      case 'open-file': {
        if (!context.workspaceRoot || typeof context.workspaceRoot !== 'string') {
          return { ok: false, action: 'open-file', code: 'NO_WORKSPACE_ROOT' };
        }
        const targetPath = joinWorkspaceRelativePath(context.workspaceRoot, action.relativePath);
        if (!targetPath) {
          return { ok: false, action: 'open-file', code: 'INVALID_RELATIVE_PATH' };
        }
        await openFile(targetPath);
        return {
          ok: true,
          action: 'open-file',
          summary: `Opened ${getFilename(targetPath)}`,
        };
      }
    }
  } catch {
    return {
      ok: false,
      action: action.action,
      code: 'BRIDGE_EXECUTION_FAILED',
    };
  }
}
