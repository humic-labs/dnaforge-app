import { useStructureLinkRegistry } from '../../structure-drawer/public/state/use-structure-link-registry';
import {
  inspectionProteinKey,
  retainedStructureInspectionViews,
} from '../../structure-drawer/public/structure-inspection';
import { inspectionViewStatus } from '../../structure-drawer/public/state/structure-inspection-sessions';
import { sha256Hex } from '../../structure-drawer/public/api/protein-identity';
import { hasMolViewSpecController } from '../../page/public/embeds/structure3d/molstar/molViewSpec';
import { useCanvasStore } from '../../canvas/public/store';
import type { PanelState, Tab } from '../../canvas/public/types';
import { inspectMolecularDocumentBinding } from '../../molecular-documents/public/services';
import { molecularSceneDigest } from './document-parameters';
import {
  requireMolecularDocumentTarget,
  molecularDocumentTargetCandidates,
} from './document-targets';
import { useStructure3dStore } from '../../page/public/embeds/structure3d/store';
import type {
  ChainSequence,
  LigandInfo,
  Structure3dAttrs,
  Structure3dColorMode,
} from '../../page/public/embeds/structure3d/types';
import { extractSequenceDataFromPlugin } from '../../page/public/embeds/structure3d/hooks/useSequenceData';
import {
  ActiveMolstarViewerError,
  getViewerCacheKey,
  getPaneRendererHostCacheKey,
  viewerCache,
  withActivePlugin,
  type ActiveMolstarViewer,
  type MolstarPlugin,
} from '../../page/public/embeds/structure3d/viewerCache';
import {
  agentStructureRendererHostId,
  hasAgentStructureRenderer,
  acquireAgentStructureRenderer,
  retainedInspectionRendererSlot,
} from '../../page/public/embeds/structure3d/agentStructureRenderers';
import {
  extractMolstarSelectionReadback,
  type MolstarSelectedResidueReadbackEntry,
} from '../../page/public/embeds/structure3d/utils/molstarSelectionReadback';
import {
  colorModeForStructureView,
  representationForStructureView,
  structureViewStateFromAttrs,
} from '../../page/public/embeds/structure3d/utils/viewRecipe';
import type { MolecularConnectionQuery } from './contracts';
import {
  molecularDocumentReferenceHref,
  type MolecularDocumentReference,
} from '../../../shared/molecular-document-reference';
import {
  activeMolViewSpecScene,
  waitForMolViewSpecViewReady,
  getMolViewSpecScene,
  getMolViewSpecSceneDocument,
  sameLoadedMolViewSpecScene,
  MolViewSpecSceneError,
} from '../../page/public/embeds/structure3d/molstar/molViewSpec';
import {
  isRegisteredStructureAgentVisible,
  type RegisteredStructureVisibilityCandidate,
} from './visibility';
import { throwStructureError } from './errors';
import { listedSourceId, viewerIdForAttrs } from './url-policy';
import { waitForStructureCondition } from './wait';

export type RegisteredStructureCandidate = RegisteredStructureVisibilityCandidate;
export type StructureTabHost = { panel: PanelState; tab: Tab; retainedProteinKey?: string };

export type ResidueRange = { start: number; end: number };

export type ChainSummary = {
  chainId: string;
  chainLabel: string;
  baseChain: string | null;
  labelAsymId: string | null;
  authAsymId: string | null;
  entityId: string | null;
  operator: string | null;
  instanceId: string | null;
  residueCount: number;
  residueRange: ResidueRange | null;
  residueRanges: ResidueRange[];
  sequenceLength: number;
};

export type ViewerRuntimeSnapshot = {
  viewerStatus: 'active' | 'inactive' | 'loading' | 'error';
  chains: ChainSummary[];
  ligands: LigandInfo[];
  molstarSelectedResidues: MolstarSelectedResidueReadbackEntry[];
  molstarSelectionElementCount: number | null;
  molstarSelectionStatsLabel: string | null;
  camera: ReturnType<NonNullable<MolstarPlugin['canvas3d']>['camera']['getSnapshot']> | null;
  molecularConnections?: ReturnType<typeof getMolViewSpecScene>['native']['molecularConnections'];
  molecularConnectionSummary?: ReturnType<
    typeof getMolViewSpecScene
  >['native']['molecularConnectionSummary'];
  native?: Omit<
    ReturnType<typeof getMolViewSpecScene>['native'],
    'molecularConnections' | 'molecularConnectionSummary'
  >;
  renderProfile?: ReturnType<typeof getMolViewSpecScene>['renderProfile'];
  stateError?: string;
};

export interface RegisteredStructureSelectionContext {
  registrationId: string;
  structureId: string;
  structureViewId: string;
  bindingId: string | null;
  interactionKey: string;
  attrs: Structure3dAttrs;
  chains: ChainSequence[];
  selectedResidues: ReturnType<
    typeof useStructure3dStore.getState
  >['interactionState'][string]['selected'];
}

export type SceneTargetOptions = {
  waitForViewReady?: boolean;
  readOnly?: boolean;
  copy?: boolean;
  inspectsDocumentBinding?: boolean;
  savedDocumentReference?: () => MolecularDocumentReference | undefined;
  signal?: AbortSignal;
};

const STRUCTURE_TAB_HANDLE_PREFIX = 'structure-tab:';
const BACKGROUND_RENDERER_START_MS = 90_000;
const RETAINED_RENDERER_START_MS = 90_000;

export function emptyViewerRuntime(
  viewerStatus: ViewerRuntimeSnapshot['viewerStatus'],
  stateError?: string
): ViewerRuntimeSnapshot {
  return {
    viewerStatus,
    chains: [],
    ligands: [],
    molstarSelectedResidues: [],
    molstarSelectionElementCount: null,
    molstarSelectionStatsLabel: null,
    camera: null,
    ...(stateError ? { stateError } : {}),
  };
}

function residueRangesFromPositions(positions: number[]): ResidueRange[] {
  const sorted = Array.from(new Set(positions)).sort((a, b) => a - b);
  const ranges: ResidueRange[] = [];
  for (const position of sorted) {
    const current = ranges[ranges.length - 1];
    if (current && position === current.end + 1) {
      current.end = position;
    } else {
      ranges.push({ start: position, end: position });
    }
  }
  return ranges;
}

export function summarizeChain(chain: ChainSequence): ChainSummary {
  const positions: number[] = [];
  let minPosition = Infinity;
  let maxPosition = -Infinity;
  for (const residue of chain.residues) {
    if (!Number.isFinite(residue.position)) continue;
    positions.push(residue.position);
    if (residue.position < minPosition) minPosition = residue.position;
    if (residue.position > maxPosition) maxPosition = residue.position;
  }
  const residueRanges = residueRangesFromPositions(positions);
  return {
    chainId: chain.chainId,
    chainLabel: chain.chainLabel,
    baseChain: chain.baseChain ?? null,
    labelAsymId: chain.labelAsymId ?? null,
    authAsymId: chain.authAsymId ?? null,
    entityId: chain.entityId ?? null,
    operator: chain.operator ?? null,
    instanceId: chain.instanceId ?? null,
    residueCount: positions.length,
    residueRange:
      positions.length > 0
        ? {
            start: minPosition,
            end: maxPosition,
          }
        : null,
    residueRanges,
    sequenceLength: chain.sequence.length,
  };
}

export async function activeViewerSnapshot(
  viewerId: string,
  colorMode: Structure3dColorMode,
  preferredCacheKeys: readonly string[] = [],
  expectedScene?: string,
  allowFallback = true,
  includeMolecularDetails = false,
  connectionQuery?: MolecularConnectionQuery,
  comparisonModels = false,
  tabRegistrationId?: string
): Promise<ViewerRuntimeSnapshot> {
  const readSnapshot = async (cacheKey?: string) =>
    withActivePlugin(
      viewerId,
      (active) => {
        if (
          expectedScene &&
          !sameLoadedMolViewSpecScene(activeMolViewSpecScene(active.plugin), expectedScene)
        ) {
          return emptyViewerRuntime('loading');
        }
        const sequenceData = extractSequenceDataFromPlugin(
          active.plugin,
          colorMode,
          comparisonModels
        );
        const selectionReadback = extractMolstarSelectionReadback(active.plugin);
        const scene = includeMolecularDetails
          ? getMolViewSpecScene(active.plugin, connectionQuery)
          : undefined;
        const details = scene
          ? (() => {
              const { molecularConnections, molecularConnectionSummary, ...native } = scene.native;
              return {
                molecularConnections,
                molecularConnectionSummary,
                native,
                renderProfile: scene.renderProfile,
              };
            })()
          : undefined;
        return {
          viewerStatus: 'active' as const,
          chains: sequenceData?.chains.map(summarizeChain) ?? [],
          ligands: sequenceData?.ligands ?? [],
          molstarSelectedResidues: selectionReadback.residues,
          molstarSelectionElementCount: selectionReadback.elementCount,
          molstarSelectionStatsLabel: selectionReadback.statsLabel,
          camera: active.plugin.canvas3d?.camera?.getSnapshot?.() ?? null,
          ...details,
        };
      },
      cacheKey ? { cacheKey, registrationId: tabRegistrationId } : undefined
    );

  const failedSnapshot = (error: unknown) => {
    if (error instanceof ActiveMolstarViewerError) {
      const cause = error.details?.error;
      if (typeof cause === 'string' && cause) return emptyViewerRuntime('error', cause);
      return emptyViewerRuntime(error.code === 'PLUGIN_NOT_READY' ? 'loading' : 'inactive');
    }
    return emptyViewerRuntime('error', error instanceof Error ? error.message : String(error));
  };

  for (const cacheKey of preferredCacheKeys) {
    try {
      return await readSnapshot(cacheKey);
    } catch (error) {
      if (error instanceof ActiveMolstarViewerError && error.code === 'VIEWER_NOT_FOUND') {
        continue;
      }
      return failedSnapshot(error);
    }
  }

  if (!allowFallback) return emptyViewerRuntime('loading');

  try {
    return await readSnapshot();
  } catch (error) {
    return failedSnapshot(error);
  }
}

export function viewerCacheKeysForRegisteredStructure(
  viewerId: string,
  structureId: string,
  registrationId = structureId
): string[] {
  return [
    ...new Set([
      getViewerCacheKey(viewerId, `structure-panel:${registrationId}`),
      getViewerCacheKey(viewerId, `structure-panel:${structureId}`),
      getViewerCacheKey(viewerId, `embed:${structureId}`),
    ]),
  ];
}

export function registeredStructureCandidate(
  registrationId: string,
  entry: ReturnType<typeof useStructure3dStore.getState>['expandedStructures'][string]
): RegisteredStructureCandidate {
  const structureId =
    entry.data.structureBinding?.structureId ??
    entry.data.structureArtifactRef?.structureId ??
    registrationId;
  const structureViewId = entry.data.structureViewIdentity?.structureViewId ?? registrationId;
  const bindingId = entry.data.structureBinding?.bindingId ?? null;
  return {
    registrationId,
    structureId,
    structureViewId,
    bindingId,
    interactionKey: bindingId ?? structureId,
    viewerId: viewerIdForAttrs(entry.data),
    entry,
  };
}

export function structureTabHandle(tabId: string): string {
  return `${STRUCTURE_TAB_HANDLE_PREFIX}${tabId}`;
}

export function structureTabHosts(): StructureTabHost[] {
  return Object.values(useCanvasStore.getState().panels).flatMap((panel) =>
    panel.tabs.filter((tab) => tab.type === 'structure').map((tab) => ({ panel, tab }))
  );
}

export function structureTabHostForHandle(target?: string): StructureTabHost | null {
  if (!target?.startsWith(STRUCTURE_TAB_HANDLE_PREFIX)) return null;
  const host = structureTabHosts().find(
    ({ tab }) => !tab.structureInspection && structureTabHandle(tab.id) === target
  );
  if (!host)
    throwStructureError(
      'VIEW_CLOSED',
      'This structure handle is no longer open. Reopen the original source or saved document and use the new handle.',
      { viewHandle: target },
      false
    );
  return host;
}

export function structureTabCandidate(tab: Tab): RegisteredStructureCandidate {
  const registrationId =
    tab.initialStructureAttrs?.structureViewIdentity?.structureViewId ?? tab.entityId;
  const entry = useStructure3dStore.getState().expandedStructures[registrationId] ?? {
    data: tab.initialStructureAttrs ?? {},
    label: tab.label,
  };
  return registeredStructureCandidate(registrationId, entry);
}

export function structureCandidates(): RegisteredStructureCandidate[] {
  const candidates = new Map<string, RegisteredStructureCandidate>();
  for (const [registrationId, entry] of Object.entries(
    useStructure3dStore.getState().expandedStructures
  )) {
    const candidate = registeredStructureCandidate(registrationId, entry);
    if (isRegisteredStructureAgentVisible(candidate)) candidates.set(registrationId, candidate);
  }
  for (const { tab } of structureTabHosts()) {
    if (tab.structureInspection) continue;
    const candidate = structureTabCandidate(tab);
    if (!candidates.has(candidate.registrationId))
      candidates.set(candidate.registrationId, candidate);
  }
  return [...candidates.values()];
}

export function structureTabError(tab: Tab): string | undefined {
  return (
    tab.structureRenderError ??
    tab.initialStructureAttrs?.error ??
    (tab.loadStatus === 'error' || tab.loadStatus === 'missing'
      ? 'The structure source is missing or unreadable.'
      : undefined)
  );
}

function retainedInspectionProteinKey(tab: Tab, structureViewId: string): string | undefined {
  const inspection = tab.structureInspection;
  if (!inspection || inspection.viewSettings?.structureViewId === structureViewId) return undefined;
  const currentKey = inspectionProteinKey(inspection.request);
  return Object.entries(inspection.retainedProteinViews ?? {}).find(
    ([key, view]) => key !== currentKey && view.viewSettings?.structureViewId === structureViewId
  )?.[0];
}

export function findStructureTabHost(
  registrationId: string,
  structureViewId: string,
  target?: string
): StructureTabHost | null {
  const exact = structureTabHostForHandle(target);
  if (exact) return exact;

  const ownerId =
    useStructure3dStore.getState().expandedStructures[registrationId]?.data.structureLinkOwnerId;
  const canvas = useCanvasStore.getState();
  const hosts = structureTabHosts().filter(
    ({ tab }) =>
      tab.entityId === registrationId ||
      tab.initialStructureAttrs?.structureViewIdentity?.structureViewId === structureViewId ||
      (!!tab.structureInspection && ownerId?.endsWith(`\u0000${tab.id}`))
  );
  const host =
    hosts.find(
      ({ panel, tab }) => panel.id === canvas.focusedPanelId && panel.activeTabId === tab.id
    ) ??
    hosts.find(({ panel, tab }) => panel.activeTabId === tab.id) ??
    hosts[0] ??
    null;
  const retainedProteinKey = host && retainedInspectionProteinKey(host.tab, structureViewId);
  return host && retainedProteinKey ? { ...host, retainedProteinKey } : host;
}

export function rendererSlot(host: StructureTabHost): string {
  return host.retainedProteinKey
    ? retainedInspectionRendererSlot(host.tab.id, host.retainedProteinKey)
    : host.tab.id;
}

export function rendersInBackground(host: StructureTabHost): boolean {
  return !!host.retainedProteinKey || host.panel.activeTabId !== host.tab.id;
}

export function inspectionReady(host: StructureTabHost): boolean {
  const inspection = host.tab.structureInspection;
  return (
    !inspection ||
    inspectionViewStatus(
      host.tab.id,
      host.retainedProteinKey ?? inspectionProteinKey(inspection.request)
    ) === 'ready'
  );
}

export function structureTabRendererCacheKey(host: StructureTabHost): string {
  return getPaneRendererHostCacheKey(
    rendersInBackground(host)
      ? agentStructureRendererHostId(rendererSlot(host))
      : `pane:${host.panel.id}`,
    'loaded'
  );
}

export async function startBackgroundStructureRenderer(
  host: StructureTabHost,
  found: RegisteredStructureCandidate,
  signal?: AbortSignal
): Promise<() => void> {
  const release = await acquireAgentStructureRenderer(rendererSlot(host));
  if (!release)
    throw new MolViewSpecSceneError(
      'PLUGIN_NOT_READY',
      'Background structure renderers are busy with other structure commands. Retry this command.'
    );
  const cacheKey = structureTabRendererCacheKey(host);
  try {
    await waitForStructureCondition<true>({
      timeoutMs: BACKGROUND_RENDERER_START_MS,
      pollIntervalMs: 50,
      signal,
      check: async () => {
        const ready = await withActivePlugin(
          found.viewerId,
          ({ plugin }) => {
            const scene = findRegisteredStructure(found.structureViewId)?.entry.data.molViewSpec;
            return (
              inspectionReady(host) &&
              hasMolViewSpecController(plugin) &&
              (!scene || sameLoadedMolViewSpecScene(activeMolViewSpecScene(plugin), scene))
            );
          },
          { cacheKey, registrationId: found.registrationId }
        ).catch((error: unknown) => {
          if (!(error instanceof ActiveMolstarViewerError)) throw error;
          return typeof error.details?.error === 'string' && error.details.error.length > 0;
        });
        return ready ? true : undefined;
      },
    });
    return release;
  } catch (error) {
    release();
    throw error;
  }
}

export async function startRetainedInspectionRenderer(
  target: string | undefined,
  signal?: AbortSignal
): Promise<(() => void) | undefined> {
  if (!target) return undefined;
  const retained = retainedStructureInspectionViews().filter(
    (item) => item.structureViewId === target
  );
  if (retained.length !== 1) return undefined;
  const [item] = retained;
  const panel = useCanvasStore.getState().panels[item.panelId];
  const tab = panel?.tabs.find((candidate) => candidate.id === item.tabId);
  if (!panel || !tab) return undefined;
  const host: StructureTabHost = { panel, tab, retainedProteinKey: item.proteinKey };
  const release = await acquireAgentStructureRenderer(rendererSlot(host));
  if (!release)
    throw new MolViewSpecSceneError(
      'PLUGIN_NOT_READY',
      'Background structure renderers are busy with other structure commands. Retry this command.'
    );
  try {
    await waitForStructureCondition<true>({
      timeoutMs: RETAINED_RENDERER_START_MS,
      pollIntervalMs: 100,
      signal,
      check: async () => {
        const found = findRegisteredStructure(target);
        const ready =
          !!found &&
          (await withActivePlugin(
            found.viewerId,
            ({ plugin }) => inspectionReady(host) && hasMolViewSpecController(plugin),
            {
              cacheKey: structureTabRendererCacheKey(host),
              registrationId: found.registrationId,
            }
          ).catch((error: unknown) => {
            if (!(error instanceof ActiveMolstarViewerError)) throw error;
            return false;
          }));
        return ready ? true : undefined;
      },
    });
    return release;
  } catch (error) {
    release();
    throw error;
  }
}

export async function withRetainedTarget<T>(
  args: unknown,
  run: () => Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  const target =
    args && typeof args === 'object' && 'structureViewId' in args
      ? (args as { structureViewId?: unknown }).structureViewId
      : undefined;
  const release = await startRetainedInspectionRenderer(
    typeof target === 'string' ? target : undefined,
    signal
  );
  try {
    return await run();
  } finally {
    release?.();
  }
}

export function requireActiveStructureTab(
  registrationId: string,
  structureViewId: string,
  target?: string
) {
  const host = findStructureTabHost(registrationId, structureViewId, target);
  const loadError = host && structureTabError(host.tab);
  if (loadError)
    throw new MolViewSpecSceneError(
      'STRUCTURE_LOAD_FAILED',
      `${loadError} Check the coordinate source and reopen the structure.`
    );
  if (host && rendersInBackground(host) && !hasAgentStructureRenderer(rendererSlot(host))) {
    if (!host.tab.structureInspection || host.retainedProteinKey)
      throw new MolViewSpecSceneError(
        'VIEW_NOT_ACTIVE',
        `The selected tab in the pane of structure view ${structureViewId} changed while this command ran. Check the reported effects, then run the command again; it renders the view in the background without changing the selected tab.`
      );
    throw new MolViewSpecSceneError(
      'VIEW_NOT_ACTIVE',
      `Structure view ${structureViewId} is open but its tab is not active. Call mol_activate_view with structureViewId "${structureViewId}", then retry this scene command.`
    );
  }
  return host;
}

export function findRegisteredStructure(viewerId: string) {
  const exact = structureTabHostForHandle(viewerId);
  if (exact) return structureTabCandidate(exact.tab);
  const candidates = structureCandidates();

  const documentViews = molecularDocumentTargetCandidates(viewerId, candidates);
  const exactViews = candidates.filter(
    (candidate) => candidate.registrationId === viewerId || candidate.structureViewId === viewerId
  );
  const exactBindings = candidates.filter((candidate) => candidate.bindingId === viewerId);
  const matches = documentViews
    ? documentViews
    : exactViews.length
      ? exactViews
      : exactBindings.length
        ? exactBindings
        : candidates.filter(
            (candidate) => candidate.structureId === viewerId || candidate.viewerId === viewerId
          );
  if (matches.length > 1) {
    throwStructureError(
      'AMBIGUOUS_VIEWER',
      `Structure reference ${viewerId} matches multiple logical views. Use structureViewId or bindingId.`,
      {
        viewerId,
        candidates: matches.map((candidate) => ({
          structureViewId: candidate.structureViewId,
          bindingId: candidate.bindingId,
          structureId: candidate.structureId,
        })),
      }
    );
  }
  return matches[0] ?? null;
}

export async function listRegisteredStructures(
  options: {
    target?: string;
    includeMolecularDetails?: boolean;
    connectionQuery?: MolecularConnectionQuery;
  } = {}
) {
  await requireMolecularDocumentTarget(options.target);
  const targetRegistration = options.target
    ? findRegisteredStructure(options.target)?.registrationId
    : undefined;
  const state = useStructure3dStore.getState();
  const registered = await Promise.all(
    structureCandidates()
      .filter((candidate) => !options.target || candidate.registrationId === targetRegistration)
      .map(async ({ registrationId, structureId, structureViewId, bindingId, entry, viewerId }) => {
        const interactionKey = bindingId ?? structureId;
        const view = structureViewStateFromAttrs(entry.data);
        const colorMode = colorModeForStructureView(view, entry.data);
        const tabHost = findStructureTabHost(registrationId, structureViewId, options.target);
        const tabError = tabHost && structureTabError(tabHost.tab);
        const background = !!tabHost && rendersInBackground(tabHost);
        const unselected = background && !hasAgentStructureRenderer(rendererSlot(tabHost));
        const inspectionStatus = tabHost?.tab.structureInspection
          ? inspectionViewStatus(
              tabHost.tab.id,
              tabHost.retainedProteinKey ??
                inspectionProteinKey(tabHost.tab.structureInspection.request)
            )
          : null;
        const runtime: ViewerRuntimeSnapshot = tabError
          ? emptyViewerRuntime('error', tabError)
          : unselected
            ? emptyViewerRuntime('inactive')
            : tabHost?.tab.structureInspection && inspectionStatus !== 'ready'
              ? emptyViewerRuntime(inspectionStatus === 'error' ? 'error' : 'loading')
              : await activeViewerSnapshot(
                  viewerId,
                  colorMode,
                  tabHost
                    ? [structureTabRendererCacheKey(tabHost)]
                    : viewerCacheKeysForRegisteredStructure(viewerId, structureId, registrationId),
                  entry.data.molViewSpec,
                  !tabHost,
                  options.includeMolecularDetails,
                  options.connectionQuery,
                  !!entry.data.comparisonProvenance,
                  tabHost ? registrationId : undefined
                );
        const selectedResidues = state.interactionState[interactionKey]?.selected ?? [];
        const lastMcpSelectionExpression =
          state.mcpSelections[structureViewId]?.selection ?? null;
        return {
          comparison: entry.data.comparisonProvenance
            ? {
                reference: {
                  title: entry.data.comparisonProvenance.reference.title,
                  chainId: 'R',
                  coordinateSha256: entry.data.comparisonProvenance.reference.coordinates.sha256,
                },
                alternate: {
                  title: entry.data.comparisonProvenance.alternate.title,
                  chainId: 'V',
                  coordinateSha256: entry.data.comparisonProvenance.alternate.coordinates.sha256,
                },
                alignment: entry.data.comparisonProvenance.alignment,
                allele: entry.data.comparisonProvenance.allele,
              }
            : null,
          registrationId,
          ...(tabHost && !tabHost.tab.structureInspection
            ? { tabId: tabHost.tab.id, viewHandle: structureTabHandle(tabHost.tab.id) }
            : {}),
          ...(await inspectMolecularDocumentBinding(entry.data).catch((error) => ({
            documentUnavailable: error instanceof Error ? error.message : String(error),
          }))),
          structureId,
          structureViewId,
          bindingId,
          viewerId,
          label: entry.label,
          source: entry.data.source ?? null,
          sourceId: listedSourceId(entry.data),
          coordinateArtifact: entry.data.structureArtifactRef
            ? {
                entityId: entry.data.structureArtifactRef.entityId,
                revisionId: entry.data.structureArtifactRef.revisionId,
                coordinateDigestSha256: entry.data.structureArtifactRef.coordinateDigestSha256,
                format: entry.data.structureArtifactRef.format,
              }
            : null,
          proteinMapping: (() => {
            const link = Object.values(useStructureLinkRegistry.getState().links).find(
              (link) =>
                link.structureViewId === structureViewId &&
                link.ownerId === entry.data.structureLinkOwnerId
            );
            return link
              ? {
                  proteinSequenceSha256: sha256Hex(link.translation),
                  proteinLength: link.translation.length,
                  label: link.cdsLabel,
                  residueTargets:
                    link.residueTargets ?? (link.residueTarget ? [link.residueTarget] : []),
                  measurements: entry.data.measurements ?? [],
                  activeMeasurementId: entry.data.activeMeasurementId,
                }
              : null;
          })(),
          sceneFormat: entry.data.molViewSpec ? 'molviewspec' : 'recipe',
          representation: entry.data.molViewSpec
            ? 'molviewspec'
            : representationForStructureView(view),
          colorMode: entry.data.molViewSpec ? 'molviewspec' : colorMode,
          sideChains: {
            visibleBackbones: view.residueVisualization?.sideChains?.visibleBackbones ?? false,
            selection: view.residueVisualization?.sideChains?.selection ?? false,
          },
          selectedResidues,
          currentSelection: {
            selection: null,
            lastMcpSelectionExpression,
            selectedResidues,
            molstarSelectedResidues: runtime.molstarSelectedResidues,
            molstarElementCount: runtime.molstarSelectionElementCount,
            molstarStatsLabel: runtime.molstarSelectionStatsLabel,
          },
          viewerStatus: runtime.viewerStatus,
          ...(unselected && !tabError
            ? {
                inactiveReason: tabHost?.retainedProteinKey
                  ? 'Another protein is displayed in this linked inspection pane. Structure commands on this view render it in the background without changing the displayed protein.'
                  : 'Another tab is selected in this pane. Structure commands on this view render it in the background without changing the selected tab.',
              }
            : {}),
          chains: runtime.chains,
          ligands: runtime.ligands,
          camera: runtime.camera,
          ...(options.includeMolecularDetails
            ? {
                molecularConnections: runtime.molecularConnections ?? null,
                molecularConnectionSummary: runtime.molecularConnectionSummary ?? null,
                native: runtime.native ?? null,
                renderProfile: runtime.renderProfile ?? null,
              }
            : {}),
          ...(runtime.stateError ? { stateError: runtime.stateError } : {}),
        };
      })
  );

  const retained = retainedStructureInspectionViews().filter(
    (item) =>
      (!options.target || item.structureViewId === options.target) &&
      !registered.some((entry) => entry.structureViewId === item.structureViewId)
  );
  return [
    ...registered,
    ...retained.map((item) => ({
      structureViewId: item.structureViewId,
      label: item.request.cdsLabel ?? 'Protein',
      viewerStatus: 'inactive' as const,
      inactiveReason:
        'Another protein is displayed in this linked inspection pane. Structure commands on this view render it in the background without changing the displayed protein.',
      savedViewReferenceId: item.view.savedViewReferenceId ?? null,
      retainedProtein: {
        proteinSequenceSha256: sha256Hex(item.request.translation),
        proteinLength: item.request.translation.length,
        candidateId: item.view.candidateId,
        measurements: item.view.measurements ?? [],
        activeMeasurementId: item.view.activeMeasurementId,
      },
      chains: [],
      ligands: [],
      camera: null,
      ...(options.includeMolecularDetails
        ? {
            native: null,
            renderProfile: null,
            molecularConnections: null,
            molecularConnectionSummary: null,
          }
        : {}),
    })),
  ];
}

export async function describeStructureOpen(tabId: string) {
  const viewHandle = structureTabHandle(tabId);
  const { panel, tab } = structureTabHostForHandle(viewHandle)!;
  const { registrationId, structureViewId, viewerId, entry } = structureTabCandidate(tab);
  let stateError = structureTabError(tab);
  let viewerStatus: ViewerRuntimeSnapshot['viewerStatus'] = 'loading';
  if (stateError) viewerStatus = 'error';
  else if (panel.activeTabId !== tabId) viewerStatus = 'inactive';
  else {
    try {
      viewerStatus = await withActivePlugin(
        viewerId,
        ({ plugin }) =>
          entry.data.molViewSpec &&
          !sameLoadedMolViewSpecScene(activeMolViewSpecScene(plugin), entry.data.molViewSpec)
            ? 'loading'
            : 'active',
        {
          cacheKey: getPaneRendererHostCacheKey(`pane:${panel.id}`, 'loaded'),
          registrationId,
        }
      );
    } catch (error) {
      const cause = error instanceof ActiveMolstarViewerError ? error.details?.error : undefined;
      if (!(error instanceof ActiveMolstarViewerError)) throw error;
      if (typeof cause === 'string' && cause) {
        viewerStatus = 'error';
        stateError = cause;
      }
    }
  }
  structureTabHostForHandle(viewHandle);
  return {
    tabId,
    viewHandle,
    structureViewId,
    label: tab.label,
    viewerStatus,
    ...(stateError ? { stateError } : {}),
  };
}

export function registeredStructureRefForView(
  molecularDocumentPath: string,
  previousRegistrationId?: string
): string | null {
  const matches = Object.entries(useStructure3dStore.getState().expandedStructures).filter(
    ([, entry]) => entry?.data?.molecularDocumentPath === molecularDocumentPath
  );
  const match =
    matches.find(([registrationId]) => registrationId !== previousRegistrationId) ?? matches[0];
  return match ? registeredStructureCandidate(match[0], match[1]).structureId : null;
}

export async function getRegisteredStructureSelectionContext(
  structureRef?: string
): Promise<RegisteredStructureSelectionContext> {
  const state = useStructure3dStore.getState();
  const registered = Object.entries(state.expandedStructures)
    .map(([registrationId, entry]) => registeredStructureCandidate(registrationId, entry))
    .filter(isRegisteredStructureAgentVisible);
  const matches = structureRef
    ? registered.filter(
        (candidate) =>
          candidate.registrationId === structureRef ||
          candidate.structureId === structureRef ||
          candidate.structureViewId === structureRef ||
          candidate.bindingId === structureRef ||
          candidate.viewerId === structureRef
      )
    : registered;
  if (matches.length === 0) {
    throw new Error(
      structureRef
        ? `No registered structure matches ${structureRef}`
        : 'No registered structure is open'
    );
  }
  if (matches.length > 1) {
    throw new Error(
      structureRef
        ? `Structure reference is ambiguous: ${structureRef}`
        : 'More than one structure is open; provide structureRef'
    );
  }
  const match = matches[0];
  const colorMode = colorModeForStructureView(
    structureViewStateFromAttrs(match.entry.data),
    match.entry.data
  );
  const readChains = (active: ActiveMolstarViewer) =>
    extractSequenceDataFromPlugin(active.plugin, colorMode, !!match.entry.data.comparisonProvenance)
      ?.chains ?? [];
  let chains: ChainSequence[] | null = null;
  for (const cacheKey of viewerCacheKeysForRegisteredStructure(
    match.viewerId,
    match.structureId,
    match.registrationId
  )) {
    try {
      chains = await withActivePlugin(match.viewerId, readChains, { cacheKey });
      break;
    } catch (error) {
      if (error instanceof ActiveMolstarViewerError && error.code === 'VIEWER_NOT_FOUND') {
        continue;
      }
      throw error;
    }
  }
  if (!chains) chains = await withActivePlugin(match.viewerId, readChains);
  if (chains.length === 0) throw new Error('Structure residue inventory is not ready');

  return {
    registrationId: match.registrationId,
    structureId: match.structureId,
    structureViewId: match.structureViewId,
    bindingId: match.bindingId,
    interactionKey: match.interactionKey,
    attrs: match.entry.data,
    chains,
    selectedResidues: state.interactionState[match.interactionKey]?.selected ?? [],
  };
}

export async function withSceneTarget<T>(
  target: string,
  operation: (active: ActiveMolstarViewer) => Promise<T> | T,
  options: SceneTargetOptions = {}
): Promise<T> {
  return withRetainedTarget(
    { structureViewId: target },
    () => withResolvedSceneTarget(target, operation, options),
    options.signal
  );
}

async function withResolvedSceneTarget<T>(
  target: string,
  operation: (active: ActiveMolstarViewer) => Promise<T> | T,
  options: SceneTargetOptions
): Promise<T> {
  const documentReference = await requireMolecularDocumentTarget(target);
  const found = findRegisteredStructure(target);
  if (!found) {
    const retained = retainedStructureInspectionViews().filter(
      (item) => item.structureViewId === target
    );
    if (retained.length > 1)
      throw new MolViewSpecSceneError(
        'AMBIGUOUS_VIEWER',
        `More than one retained inspection matches ${target}.`
      );
    if (retained.length === 1)
      throw new MolViewSpecSceneError(
        'VIEW_NOT_ACTIVE',
        `Structure view ${target} is retained but its protein inspection is not active. Call mol_activate_view with structureViewId "${target}", wait for mol_get_state to report it active, then retry this scene command.`
      );
    throw new MolViewSpecSceneError(
      'VIEWER_NOT_FOUND',
      `No open structure view matches ${target}.`
    );
  }
  if (found.entry.data.molecularDocumentHistoricalRevisionId && !options.readOnly && !options.copy)
    throw new MolViewSpecSceneError(
      'HISTORICAL_DOCUMENT_READ_ONLY',
      'This exact historical document revision is read-only. Open the current document or explicitly copy it.'
    );
  if (
    !options.readOnly &&
    !options.copy &&
    !found.entry.data.molecularDocumentId &&
    found.entry.data.molViewSpecSavedReferenceId
  )
    throw new MolViewSpecSceneError(
      'DOCUMENT_OWNER_REQUIRED',
      'Reopen this legacy result through its verified molecular document reference before editing or saving it.'
    );
  if (found.entry.data.molecularDocumentId && !options.inspectsDocumentBinding)
    await inspectMolecularDocumentBinding(found.entry.data);
  const tabHost = findStructureTabHost(found.registrationId, found.structureViewId, target);
  const releaseBackground =
    tabHost && rendersInBackground(tabHost) && !structureTabError(tabHost.tab)
      ? await startBackgroundStructureRenderer(tabHost, found, options.signal)
      : undefined;
  try {
    return await runSceneTarget(target, operation, options, found, documentReference);
  } finally {
    releaseBackground?.();
  }
}

async function runSceneTarget<T>(
  target: string,
  operation: (active: ActiveMolstarViewer) => Promise<T> | T,
  options: SceneTargetOptions,
  found: RegisteredStructureCandidate,
  documentReference: Awaited<ReturnType<typeof requireMolecularDocumentTarget>>
): Promise<T> {
  const host = requireActiveStructureTab(found.registrationId, found.structureViewId, target);
  if (host && !inspectionReady(host))
    throw new MolViewSpecSceneError(
      'PLUGIN_NOT_READY',
      'The selected protein inspection is still preparing its initial scene. Wait for mol_get_state to report it active, then retry.'
    );
  const detachedCacheKey = getViewerCacheKey(
    found.viewerId,
    `structure-panel:${found.registrationId}`
  );

  const requireSameTarget = (allowSavedSourceChange = false, currentTarget = target) => {
    const current = findRegisteredStructure(currentTarget);
    if (
      !current ||
      current.registrationId !== found.registrationId ||
      (!allowSavedSourceChange && current.viewerId !== found.viewerId)
    )
      throw new MolViewSpecSceneError('VIEW_CHANGED', 'The structure view closed or changed.');
    const currentHost = requireActiveStructureTab(
      current.registrationId,
      current.structureViewId,
      currentTarget
    );
    if (currentHost?.tab.id !== host?.tab.id || currentHost?.panel.id !== host?.panel.id)
      throw new MolViewSpecSceneError('VIEW_CHANGED', 'The structure view moved or reopened.');
    return current;
  };

  try {
    return await withActivePlugin(
      found.viewerId,
      async (active) => {
        if (options.waitForViewReady && found.entry.data.molViewSpec)
          await waitForMolViewSpecViewReady(active.plugin);
        const current = requireSameTarget();
        if (
          current.entry.data.molViewSpec &&
          !sameLoadedMolViewSpecScene(
            activeMolViewSpecScene(active.plugin),
            current.entry.data.molViewSpec
          )
        ) {
          throw new MolViewSpecSceneError(
            'PLUGIN_NOT_READY',
            'The selected structure tab is still loading its saved scene.'
          );
        }
        if (documentReference?.viewId) {
          const scene = getMolViewSpecSceneDocument(active.plugin);
          const saved = JSON.parse(scene.scene);
          const view =
            saved.kind === 'multiple' ? saved.snapshots[scene.story?.activeIndex ?? 0] : saved;
          if (view.metadata?.key !== documentReference.viewId)
            throw new MolViewSpecSceneError(
              'VIEW_NOT_ACTIVE',
              'Activate the exact named document view before changing or inspecting its parameters.'
            );
        }
        const result = await operation(active);
        const savedDocument = options.savedDocumentReference?.();
        const savedTab =
          savedDocument && host
            ? structureTabHosts().find(({ tab }) => tab.id === host.tab.id)
            : null;
        if (
          !savedTab ||
          savedTab.tab.entityId === host?.tab.entityId ||
          savedTab.panel.id !== host?.panel.id ||
          savedTab.panel.activeTabId !== savedTab.tab.id
        )
          requireSameTarget(
            Boolean(savedDocument),
            documentReference && savedDocument
              ? molecularDocumentReferenceHref(savedDocument)
              : target
          );
        return result;
      },
      host
        ? {
            cacheKey: structureTabRendererCacheKey(host),
            registrationId: found.registrationId,
          }
        : viewerCache.has(detachedCacheKey)
          ? { cacheKey: detachedCacheKey }
          : undefined
    );
  } catch (error) {
    if (!host || !(error instanceof ActiveMolstarViewerError)) throw error;
    requireSameTarget();
    const cause = error.details?.error;
    if (typeof cause === 'string' && cause)
      throw new MolViewSpecSceneError(
        'STRUCTURE_LOAD_FAILED',
        `${cause} Check the coordinate source and reopen the structure.`
      );
    throw new MolViewSpecSceneError(
      'PLUGIN_NOT_READY',
      'This structure tab is still preparing its viewer. Check mol_get_state and retry when viewerStatus is active.'
    );
  }
}

export async function summarizeScene(scene: ReturnType<typeof getMolViewSpecSceneDocument>) {
  const {
    format,
    sceneOrigin,
    renderProfile,
    resource,
    resources,
    structureIdentities,
    supportedMajorVersion,
    story,
  } = scene;
  return {
    format,
    sceneOrigin,
    renderProfile,
    resource,
    resources,
    structureIdentities,
    supportedMajorVersion,
    sceneSha256: await molecularSceneDigest(scene.scene),
    activeIndex: story?.activeIndex ?? 0,
    viewCount: story?.steps.length ?? 1,
    ...(story
      ? {
          story: {
            activeIndex: story.activeIndex,
            steps: story.steps
              .filter(({ index }) => index < 24 || index === story.activeIndex)
              .map(({ index, title, key }) => ({ index, title: title.slice(0, 200), key })),
          },
        }
      : {}),
  };
}
