import {
  isAbsolutePathLike,
  isPathInsideBoundary,
  normalizePathForBoundary,
} from '@waypoint/scientific-artifacts/shared/path-boundary';
import { TRACK_VIEW_FILE_SUFFIX } from '@waypoint/scientific-artifacts/shared/registry-file-types';
import { getFilename } from '../../shared/file-path-parts';
import { getTabTypeForFile } from '../../shared/file-tab-type';

export const ARTIFACT_BRIDGE_MESSAGE_TYPE = 'dnaforge:artifact-action' as const;
export const ARTIFACT_BRIDGE_RESULT_TYPE = 'dnaforge:artifact-action-result' as const;

const MAX_RESIDUE_NUMBER = 100_000;
const MAX_GENOME_END0 = 1_000_000_000;
const MAX_IDENTIFIER_LENGTH = 128;
const MAX_RELATIVE_PATH_LENGTH = 1024;
const CHAIN_PATTERN = /^[A-Za-z0-9]{1,16}$/;
const CHROM_PATTERN = /^[A-Za-z0-9._:-]+$/;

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

export interface OpenFileArtifactAction {
  readonly action: 'open-file';
  readonly relativePath: string;
  readonly requestId?: string;
}

export type ArtifactBridgeAction =
  | FocusResidueArtifactAction
  | NavigateGenomeArtifactAction
  | OpenFileArtifactAction;

export interface ArtifactBridgeContext {
  readonly workspaceRoot?: string | null;
}

export interface ArtifactBridgeStructureSummary {
  readonly structureViewId: string;
  readonly viewerStatus?: string;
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
  readonly navigateGenome: (input: {
    readonly chrom: string;
    readonly start0: number;
    readonly end0: number;
  }) => Promise<{ readonly ok: true } | { readonly ok: false; readonly code?: string }>;
  readonly openTrackView: (
    targetPath: string,
    initialViewport?: { readonly chrom: string; readonly start0: number; readonly end0: number }
  ) => Promise<{ readonly ok: true } | { readonly ok: false; readonly code?: string }>;
  readonly setDifferentialRawReadsExpanded: (expanded: boolean) => void | Promise<void>;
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

function parseOptionalBoundedString(value: unknown): { readonly valid: true; readonly value?: string } | { readonly valid: false } {
  if (value === undefined) {
    return { valid: true };
  }
  if (typeof value !== 'string' || value.length > MAX_IDENTIFIER_LENGTH || hasControlChar(value)) {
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
  if (trimmed.length < 1 || trimmed.length > MAX_IDENTIFIER_LENGTH || !CHROM_PATTERN.test(trimmed)) {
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
      return {
        action: 'focus-residue',
        residueNumber: raw.residueNumber,
        ...(raw.chain !== undefined ? { chain: raw.chain } : {}),
        ...(viewIdResult.value !== undefined ? { structureViewId: viewIdResult.value } : {}),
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
    case 'open-file':
      return 'Opened workspace file';
  }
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

async function defaultNavigateGenome(input: {
  readonly chrom: string;
  readonly start0: number;
  readonly end0: number;
}): ReturnType<ArtifactBridgeDependencies['navigateGenome']> {
  const { createSetIndexedCurrentViewTool } = await import(
    '../ai/public/tools/indexed-current-view'
  );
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
    const focusedPanelId = store.focusedPanelId;
    const otherPanelId =
      Object.keys(store.panels).find((panelId) => panelId !== focusedPanelId) ??
      (focusedPanelId ? store.splitPanel(focusedPanelId, 'vertical') : null);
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
  const { setActiveIndexedDifferentialRawReads } = await import(
    '../sequence/public/open-track-view'
  );
  setActiveIndexedDifferentialRawReads(expanded);
}

async function defaultOpenFile(targetPath: string): Promise<void> {
  if (targetPath.endsWith(TRACK_VIEW_FILE_SUFFIX)) {
    const opened = await defaultOpenTrackView(targetPath);
    if (!opened.ok) throw new Error(opened.code || 'TRACK_VIEW_OPEN_FAILED');
    return;
  }
  const { useCanvasStore } = await import('../canvas/public/canvas-store');
  useCanvasStore
    .getState()
    .openInFocusedPanel(getTabTypeForFile(targetPath), targetPath, getFilename(targetPath));
}

export async function dispatchArtifactBridgeAction(
  action: ArtifactBridgeAction,
  context: ArtifactBridgeContext,
  deps?: Partial<ArtifactBridgeDependencies>
): Promise<ArtifactBridgeResult> {
  const listStructures = deps?.listStructures ?? defaultListStructures;
  const selectResidues = deps?.selectResidues ?? defaultSelectResidues;
  const focusResidues = deps?.focusResidues ?? defaultFocusResidues;
  const navigateGenome = deps?.navigateGenome ?? defaultNavigateGenome;
  const openTrackView = deps?.openTrackView ?? defaultOpenTrackView;
  const setDifferentialRawReadsExpanded =
    deps?.setDifferentialRawReadsExpanded ?? defaultSetDifferentialRawReadsExpanded;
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
        const listed = await listStructures();
        if (!listed.ok) {
          return {
            ok: false,
            action: 'focus-residue',
            code: listed.code || 'STRUCTURE_LIST_FAILED',
          };
        }
        const structures = Array.isArray(listed.structures) ? listed.structures : [];
        const target = action.structureViewId
          ? structures.find((entry) => entry.structureViewId === action.structureViewId)
          : (structures.find((entry) => entry.viewerStatus === 'active') ?? structures[0]);
        if (!target?.structureViewId) {
          return { ok: false, action: 'focus-residue', code: 'NO_STRUCTURE_VIEW' };
        }

        const selection = buildMolResidueSelection(action.residueNumber, action.chain);
        const selected = await selectResidues({
          structureViewId: target.structureViewId,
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
          structureViewId: target.structureViewId,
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
