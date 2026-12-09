import { z } from 'zod';
import {
  preflightStructureSource,
  preflightResolvedStructureBytesWithFallback,
  throwIfAborted,
  raceWithAbort,
} from './source-preflight';
import { throwSequenceError, throwStructureError } from './errors';
import { lociForSelection } from './interaction-context';
import { useCanvasStore } from '../../canvas/store';
import type { WorkspaceFolder } from '../../../stores/workspaceStore';
import { pageMolecularChains } from '../../../shared/molecular-tool-readback';
import { openMolecularDocumentTarget } from './document-targets';
import { useStructureDrawerStore } from '../../structure-drawer/public';
import { buildStructureDrawerRequestFromCds } from '../../structure-drawer/api/build-structure-request';
import {
  loadSequenceDocumentBiologyFile,
  normalizeSequenceDocumentId,
  resolveMultiRootPath,
} from '../../ai/tools/path-utils';
import { openTabInCanvas } from '../../ai/tools/open-tab';
import { sequenceResourceUri } from '../../ai/tools/get-sequence';
import { useStructure3dStore } from '../../page/embeds/structure3d/store';
import type {
  Structure3dAttrs,
  Structure3dColorMode,
} from '../../page/embeds/structure3d/types';
import { recordMolecularScientificScreenshot } from '../../page/embeds/structure3d/molstar/molecularScientificReview';
import { nativeMolViewSpecColorGroups } from '../../page/embeds/structure3d/molstar/molViewSpecSwatchSelection';
import {
  structureViewStateFromAttrs,
  viewRecipeByIdForScene,
} from '../../page/embeds/structure3d/utils/viewRecipe';
import { attrsPatchFromStructureViewCommand } from '../../page/embeds/structure3d/utils/structureViewCommands';
import {
  molCaptureScreenshotSchema,
  molClearResidueColorsSchema,
  molColorResiduesSchema,
  molGetStateSchema,
  molListStructuresSchema,
  molOpenDrawerSchema,
  molOpenTabSchema,
  molSelectionSchema,
  molSetColorSchema,
  molSetRepresentationSchema,
  molSetSideChainsSchema,
  structureTargetRef,
  type StructureTargetInput,
} from './contracts';
import {
  applyExplicitResidueColors,
  clearResidueColorLayer,
} from '../../page/public/embeds/structure3d/residueColorTheme';
import { toolSuccess, type ToolFailure } from '../tool-result';
import { representedSelectionCoverage } from './representedSelectionCoverage';
import {
  captureMolViewSpecView,
  waitForMolViewSpecViewReady,
  getMolViewSpecScene,
} from '../../page/public/embeds/structure3d/molstar/molViewSpec';
import {
  MAX_SCREENSHOT_BYTES,
  SCREENSHOT_RETRY_SCALE,
  parseScreenshotDataUri,
  screenshotDataUri,
} from './screenshot';
import { formatStructureToolFailure, rethrowActiveViewerError } from './tool-failure';
import { attrsForStructure, sourceRefForOpenTab, viewerIdForAttrs } from './url-policy';
import {
  describeStructureOpen,
  findRegisteredStructure,
  listRegisteredStructures,
  structureTabHandle,
  withRetainedTarget,
  withSceneTarget,
  type RegisteredStructureCandidate,
} from './viewer-runtime';

function ensureOpenSequenceTab(inputDocumentId: string): string {
  const documentId = normalizeSequenceDocumentId(inputDocumentId);
  const open = Boolean(useCanvasStore.getState().findTab('sequence', documentId));

  if (!open) {
    throwSequenceError('SEQUENCE_NOT_OPEN', 'Sequence must be open in a tab.', {
      documentId,
    });
  }
  return documentId;
}

function projectViewerReadback(
  entry: Awaited<ReturnType<typeof listRegisteredStructures>>[number],
  input: z.infer<typeof molGetStateSchema>,
  includeState: boolean
) {
  const page = input.chainPage ? pageMolecularChains(entry.chains, input.chainPage) : {};
  const inventory = { chainCount: entry.chains.length, ligandCount: entry.ligands.length, ...page };
  if (input.detail === 'full') return { ...entry, ...inventory };
  const identity = {
    structureViewId: entry.structureViewId,
    label: entry.label,
    viewerStatus: entry.viewerStatus,
    ...inventory,
  };
  if (!('registrationId' in entry))
    return {
      ...identity,
      inactiveReason: entry.inactiveReason,
      savedViewReferenceId: entry.savedViewReferenceId,
    };
  const {
    registrationId,
    tabId,
    viewHandle,
    structureId,
    bindingId,
    viewerId,
    source,
    sourceId,
    camera,
    sceneFormat,
    representation,
    colorMode,
    sideChains,
    currentSelection,
    proteinMapping,
    molecularConnections,
    molecularConnectionSummary,
    stateError,
  } = entry;
  return {
    ...identity,
    registrationId,
    ...(tabId ? { tabId, viewHandle } : {}),
    structureId,
    bindingId,
    viewerId,
    source,
    sourceId,
    documentReference: 'documentReference' in entry ? entry.documentReference : undefined,
    documentUnavailable: 'documentUnavailable' in entry ? entry.documentUnavailable : undefined,
    stateError,
    ...(includeState
      ? {
          camera,
          sceneFormat,
          representation,
          colorMode,
          sideChains,
          selectionCount: currentSelection.molstarElementCount,
          proteinMapping: proteinMapping && {
            proteinSequenceSha256: proteinMapping.proteinSequenceSha256,
            proteinLength: proteinMapping.proteinLength,
            label: proteinMapping.label,
          },
          ...(input.connectionQuery ? { molecularConnections, molecularConnectionSummary } : {}),
        }
      : {}),
  };
}

function requireStructureRegistration(found: RegisteredStructureCandidate) {
  if (!useStructure3dStore.getState().expandedStructures[found.registrationId])
    throwStructureError(
      'PLUGIN_NOT_READY',
      'The structure tab is still preparing its viewer. Check mol_get_state before changing its settings.',
      { structureViewId: found.structureViewId },
      true
    );
}

async function executeMolOpenTab(
  args: unknown,
  context: { folders?: WorkspaceFolder[]; abortSignal?: AbortSignal } = {}
) {
  throwIfAborted(context.abortSignal);
  const input = molOpenTabSchema.parse(args);
  const { label } = input;
  if (input.documentReference) {
    const tabId = await openMolecularDocumentTarget(input.documentReference, context);
    return toolSuccess({
      ...(await describeStructureOpen(tabId)),
      documentReference: input.documentReference,
    });
  }
  const structure = input.structure!;
  if (structure.kind === 'file') {
    const folders = context.folders ?? [];
    const { absolutePath } = resolveMultiRootPath(folders, structure.path);
    throwIfAborted(context.abortSignal);
    const opened = await openTabInCanvas(
      {
        type: 'structure',
        entityId: absolutePath,
        label: label ?? absolutePath.split('/').pop() ?? 'Structure',
      },
      folders,
      { signal: context.abortSignal }
    );
    throwIfAborted(context.abortSignal);
    const tab = Object.values(useCanvasStore.getState().panels)
      .flatMap((panel) => panel.tabs)
      .find((item) => item.id === opened.tabId);
    if (
      opened.error ||
      !tab ||
      tab.type !== 'structure' ||
      tab.loadStatus === 'missing' ||
      tab.loadStatus === 'error'
    ) {
      throwStructureError(
        'FILE_UNAVAILABLE',
        opened.error ??
          tab?.initialStructureAttrs?.error ??
          'Coordinate file is missing or unreadable.',
        {
          path: absolutePath,
          tabId: opened.tabId || null,
          ...(tab?.type === 'structure' ? { viewHandle: structureTabHandle(tab.id) } : {}),
        }
      );
    }
    return toolSuccess({
      ...(await describeStructureOpen(tab.id)),
      source: { kind: 'file' as const, path: absolutePath },
    });
  }
  const preflightAttrs = await preflightStructureSource(structure, context.abortSignal);
  throwIfAborted(context.abortSignal);
  const attrs = { ...attrsForStructure(structure, label), ...preflightAttrs };
  const viewerId = viewerIdForAttrs(attrs) || String(attrs.id ?? '');
  attrs.id = viewerId;
  const tabLabel = attrs.label ?? viewerId;

  throwIfAborted(context.abortSignal);
  const canvas = useCanvasStore.getState();
  const existing = canvas.findTab('structure', viewerId);
  if (!existing) useStructure3dStore.getState().registerStructure(viewerId, attrs, tabLabel);
  const tabId = canvas.openAgentContentTab(
    'structure',
    viewerId,
    tabLabel,
    existing ? undefined : attrs
  );

  return toolSuccess({
    ...(await describeStructureOpen(tabId)),
    viewerId,
    source: sourceRefForOpenTab(structure, attrs),
  });
}

async function executeMolOpenDrawer(
  args: unknown,
  context: { folders: WorkspaceFolder[]; abortSignal?: AbortSignal }
) {
  throwIfAborted(context.abortSignal);
  const { documentId: inputDocumentId, annotationIndex } = molOpenDrawerSchema.parse(args);
  const documentId = ensureOpenSequenceTab(inputDocumentId);
  throwIfAborted(context.abortSignal);
  const loaded = await loadSequenceDocumentBiologyFile(documentId, context.folders);
  const parsed = loaded.biology;
  throwIfAborted(context.abortSignal);
  const annotated = parsed.sequence;
  const feature = parsed.features[annotationIndex];
  const cds =
    feature &&
    annotated.annotations?.find(
      (annotation) =>
        annotation.start === feature.start &&
        annotation.end === feature.end &&
        annotation.type === feature.type
    );
  if (!cds) {
    throwSequenceError('BAD_ANNOTATION_INDEX', 'No annotation exists at the requested index.', {
      annotationIndex,
      featureCount: parsed.features.length,
    });
  }

  const request = buildStructureDrawerRequestFromCds({
    cds,
    sequence: annotated,
    entityId: loaded.documentId,
  });
  if (cds.type !== 'CDS' || !request) {
    throwSequenceError('BAD_ANNOTATION_INDEX', 'Annotation is not a CDS with a translation.', {
      annotationIndex,
      type: cds.type,
    });
  }

  await raceWithAbort(useStructureDrawerStore.getState().open(request), context.abortSignal, () =>
    useStructureDrawerStore.getState().close()
  );
  throwIfAborted(context.abortSignal);

  let state = useStructureDrawerStore.getState();
  if (state.status === 'no_match') {
    throwStructureError('NO_RESOLVER_MATCH', 'No structure resolver match was found.', {
      documentId: loaded.documentId,
      annotationIndex,
    });
  }
  if (state.status === 'error') {
    const providerFailure = state.error?.code === 'provider_error';
    throwStructureError(
      providerFailure ? 'PROVIDER_ERROR' : 'NO_RESOLVER_MATCH',
      state.error?.message ?? 'Structure resolver failed.',
      {
        documentId: loaded.documentId,
        annotationIndex,
        code: state.error?.code,
      },
      providerFailure
    );
  }
  let bytesReady = false;
  if (state.status === 'rendering' && state.resolved?.structure) {
    try {
      await raceWithAbort(
        preflightResolvedStructureBytesWithFallback(
          state.requestId,
          state.resolved.structure,
          context.abortSignal
        ),
        context.abortSignal,
        () => useStructureDrawerStore.getState().close()
      );
      state = useStructureDrawerStore.getState();
      throwIfAborted(context.abortSignal);
      bytesReady = true;
    } catch (error) {
      if ((error as Error).name === 'AbortError' || context.abortSignal?.aborted) {
        useStructureDrawerStore.getState().close();
        throw error;
      }
      const providerFailure = (error as Error).name === 'SidecarProviderError';
      throwStructureError(
        providerFailure ? 'PROVIDER_ERROR' : 'STRUCTURE_RENDER_ERROR',
        error instanceof Error ? error.message : 'Structure bytes preflight failed.',
        {
          documentId: loaded.documentId,
          annotationIndex,
          status: state.status,
          resolved: state.resolved,
        },
        providerFailure
      );
    }
  }

  return toolSuccess({
    status: state.status,
    bytesReady,
    documentId: loaded.documentId,
    resourceUri: sequenceResourceUri(loaded.documentId),
    annotationIndex,
    resolved: state.resolved,
  });
}

async function executeMolListStructures(args: unknown = {}) {
  const input = molListStructuresSchema.parse(args);
  const structures = await listRegisteredStructures();
  return toolSuccess({
    structures: structures.map((entry) => projectViewerReadback(entry, input, false)),
  });
}

async function executeMolGetState(args: unknown) {
  const target = molGetStateSchema.parse(args);
  const viewerId = structureTargetRef(target);
  const filtered = await listRegisteredStructures({
    target: viewerId,
    includeMolecularDetails: target.detail === 'full' || Boolean(target.connectionQuery),
    connectionQuery: target.connectionQuery,
  });
  if (viewerId && filtered.length === 0) {
    throwStructureError('VIEWER_NOT_FOUND', `No registered structure with id ${viewerId}.`, {
      viewerId,
    });
  }

  return toolSuccess({
    structures: filtered.map((entry) => projectViewerReadback(entry, target, true)),
  });
}

async function executeMolSetRepresentation(args: unknown) {
  const input = molSetRepresentationSchema.parse(args);
  const viewerId = structureTargetRef(input)!;
  const { representation } = input;
  const found = findRegisteredStructure(viewerId);
  if (!found) {
    throwStructureError('VIEWER_NOT_FOUND', `No registered structure with id ${viewerId}.`, {
      viewerId,
    });
  }
  requireStructureRegistration(found);
  const recipe = viewRecipeByIdForScene(representation, found.entry.data.scene);
  if (found.entry.data.molViewSpec)
    throwStructureError(
      'MVS_SCENE_ACTIVE',
      'Edit the active MolViewSpec scene with mol_get_scene and mol_apply_scene instead of a legacy representation preset.'
    );
  const patch = attrsPatchFromStructureViewCommand({
    attrs: found.entry.data,
    command: { type: 'select-recipe', recipe },
  });
  if (!patch) {
    throwStructureError('VIEW_UPDATE_FAILED', `Could not select recipe ${representation}.`, {
      viewerId,
      representation,
    });
  }
  const next: Structure3dAttrs = {
    ...found.entry.data,
    ...patch,
  };
  useStructure3dStore.getState().updateStructureData(found.registrationId, next);
  return toolSuccess({ viewerId, representation });
}

async function executeMolSetColor(args: unknown) {
  const input = molSetColorSchema.parse(args);
  const viewerId = structureTargetRef(input)!;
  const { colorMode } = input;
  const found = findRegisteredStructure(viewerId);
  if (!found) {
    throwStructureError('VIEWER_NOT_FOUND', `No registered structure with id ${viewerId}.`, {
      viewerId,
    });
  }
  requireStructureRegistration(found);
  if (found.entry.data.molViewSpec)
    throwStructureError(
      'MVS_SCENE_ACTIVE',
      'Edit the active MolViewSpec scene with mol_get_scene and mol_apply_scene instead of a legacy color preset.'
    );
  const patch = attrsPatchFromStructureViewCommand({
    attrs: found.entry.data,
    command: { type: 'set-global-color-mode', colorMode: colorMode as Structure3dColorMode },
  });
  if (!patch) {
    throwStructureError('VIEW_UPDATE_FAILED', `Could not set color mode ${colorMode}.`, {
      viewerId,
      colorMode,
    });
  }
  const next: Structure3dAttrs = {
    ...found.entry.data,
    ...patch,
  };
  useStructure3dStore.getState().updateStructureData(found.registrationId, next);
  return toolSuccess({ viewerId, colorMode });
}

async function executeMolSetSideChains(args: unknown) {
  const input = molSetSideChainsSchema.parse(args);
  const viewerId = structureTargetRef(input)!;
  const { target, visible } = input;
  const found = findRegisteredStructure(viewerId);
  if (!found) {
    throwStructureError('VIEWER_NOT_FOUND', `No registered structure with id ${viewerId}.`, {
      viewerId,
    });
  }
  requireStructureRegistration(found);
  if (found.entry.data.molViewSpec)
    throwStructureError(
      'MVS_SCENE_ACTIVE',
      'Edit the active MolViewSpec scene with mol_get_scene and mol_apply_scene to change residue representations.'
    );
  const targetKey = target === 'visible_backbones' ? 'visibleBackbones' : 'selection';
  const patch = attrsPatchFromStructureViewCommand({
    attrs: found.entry.data,
    command: {
      type: 'set-side-chain-visibility',
      target: targetKey,
      visible,
    },
  });
  if (!patch) {
    throwStructureError('VIEW_UPDATE_FAILED', `Could not set side-chain visibility.`, {
      viewerId,
      target,
      visible,
    });
  }
  const next: Structure3dAttrs = {
    ...found.entry.data,
    ...patch,
  };
  useStructure3dStore.getState().updateStructureData(found.registrationId, next);
  const view = structureViewStateFromAttrs(next);
  return toolSuccess({
    viewerId,
    target,
    visible,
    sideChains: {
      visibleBackbones: view.residueVisualization?.sideChains?.visibleBackbones ?? false,
      selection: view.residueVisualization?.sideChains?.selection ?? false,
    },
  });
}

async function executeMolSelectResidues(args: unknown) {
  const input = molSelectionSchema.parse(args);
  const viewerId = structureTargetRef(input)!;
  const { selection } = input;
  const found = findRegisteredStructure(viewerId);
  if (!found) {
    throwStructureError('VIEWER_NOT_FOUND', `No registered structure with id ${viewerId}.`, {
      viewerId,
    });
  }
  try {
    return await withSceneTarget(
      viewerId,
      (active) => {
        const loci = lociForSelection(active.plugin, selection);
        active.plugin.managers.interactivity.lociSelects.deselectAll();
        if (!loci.length) {
          useStructure3dStore.getState().setMcpSelection(found.structureViewId, null);
          return toolSuccess({ viewerId, selection, warnings: ['Selection matched no atoms.'] });
        }
        for (const selected of loci)
          active.plugin.managers.interactivity.lociSelects.select({ loci: selected });
        useStructure3dStore.getState().setMcpSelection(found.structureViewId, selection);
        return toolSuccess({ viewerId, selection });
      },
      { waitForViewReady: true }
    );
  } catch (error) {
    rethrowActiveViewerError(error, found.viewerId);
  }
}

async function resolveOptionalStructureTargetId(input: StructureTargetInput): Promise<string> {
  const explicit = structureTargetRef(input);
  if (explicit) return explicit;
  const structures = await listRegisteredStructures();
  const target = structures.find((entry) => entry.viewerStatus === 'active') ?? structures[0];
  if (!target?.structureViewId) {
    throwStructureError('VIEWER_NOT_FOUND', 'No open structure view is available.', {});
  }
  return target.structureViewId;
}

async function executeMolColorResidues(args: unknown) {
  const input = molColorResiduesSchema.parse(args);
  const viewerId = await resolveOptionalStructureTargetId(input);
  const found = findRegisteredStructure(viewerId);
  if (!found) {
    throwStructureError('VIEWER_NOT_FOUND', `No registered structure with id ${viewerId}.`, {
      viewerId,
    });
  }
  const entries = input.colors.map((entry) => ({
    residueNumber: entry.residueNumber,
    ...(entry.chain !== undefined ? { chain: entry.chain } : {}),
    color: Number.parseInt(entry.color.slice(1), 16),
  }));
  try {
    return await withSceneTarget(
      viewerId,
      async (active) => {
        const applied = await applyExplicitResidueColors(active.plugin, entries);
        if (!applied) {
          throwStructureError(
            'EMPTY_SELECTION',
            'No matching residues could be colored in the structure.',
            { viewerId, count: entries.length }
          );
        }
        return toolSuccess({ viewerId, coloredCount: entries.length });
      },
      { waitForViewReady: true }
    );
  } catch (error) {
    rethrowActiveViewerError(error, found.viewerId);
  }
}

async function executeMolClearResidueColors(args: unknown = {}) {
  const input = molClearResidueColorsSchema.parse(args);
  const viewerId = await resolveOptionalStructureTargetId(input);
  const found = findRegisteredStructure(viewerId);
  if (!found) {
    throwStructureError('VIEWER_NOT_FOUND', `No registered structure with id ${viewerId}.`, {
      viewerId,
    });
  }
  try {
    return await withSceneTarget(
      viewerId,
      async (active) => {
        await clearResidueColorLayer(active.plugin);
        return toolSuccess({ viewerId, cleared: true });
      },
      { waitForViewReady: true }
    );
  } catch (error) {
    rethrowActiveViewerError(error, found.viewerId);
  }
}

async function executeMolFocus(args: unknown) {
  const input = molSelectionSchema.parse(args);
  const viewerId = structureTargetRef(input)!;
  const { selection } = input;
  const found = findRegisteredStructure(viewerId);
  if (!found) {
    throwStructureError('VIEWER_NOT_FOUND', `No registered structure with id ${viewerId}.`, {
      viewerId,
    });
  }
  try {
    return await withSceneTarget(viewerId, async (active) => {
      const loci = lociForSelection(active.plugin, selection);
      if (!loci.length) {
        throwStructureError('EMPTY_SELECTION', 'Selection matched no atoms.', {
          viewerId,
          selection,
        });
      }
      for (const selected of loci) {
        const coverage = representedSelectionCoverage(active.plugin, selected);
        if (coverage) {
          const { selectedAtomCount, representedAtomCount } = coverage;
          if (representedAtomCount < selectedAtomCount * 0.95) {
            throwStructureError(
              'FOCUS_SELECTION_NOT_RENDERED',
              `The camera selection contains ${selectedAtomCount} atoms, but only ${representedAtomCount} are represented in the current scene. Add the missing visible component with mol_apply_scene before focusing.`,
              { viewerId, selection, selectedAtomCount, representedAtomCount }
            );
          }
        }
      }

      await active.plugin.managers.camera?.focusLoci(loci.length === 1 ? loci[0] : loci, {
        minRadius: 5,
        extraRadius: 4,
        durationMs: 250,
      });
      return toolSuccess({ viewerId, selection });
    });
  } catch (error) {
    rethrowActiveViewerError(error, found.viewerId);
  }
}

async function executeMolCaptureScreenshot(args: unknown) {
  const input = molCaptureScreenshotSchema.parse(args);
  const viewerId = structureTargetRef(input)!;
  const found = findRegisteredStructure(viewerId);
  if (!found) {
    throwStructureError('VIEWER_NOT_FOUND', `No registered structure with id ${viewerId}.`, {
      viewerId,
    });
  }
  try {
    return await withSceneTarget(viewerId, async (active) => {
      if (found.entry.data.molViewSpec) await waitForMolViewSpecViewReady(active.plugin);
      const sceneBefore = getMolViewSpecScene(active.plugin);
      const cameraBefore = active.plugin.canvas3d?.camera.getSnapshot() ?? null;
      let screenshot = await screenshotDataUri(active);
      let parsed = parseScreenshotDataUri(screenshot.dataUri, viewerId);
      const warnings: string[] = [];

      if (parsed.byteLength > MAX_SCREENSHOT_BYTES) {
        screenshot = await screenshotDataUri(active, SCREENSHOT_RETRY_SCALE);
        parsed = parseScreenshotDataUri(screenshot.dataUri, viewerId);
        warnings.push('Screenshot exceeded 500 KiB; downscaled once.');
      }

      if (parsed.byteLength > MAX_SCREENSHOT_BYTES) {
        throwStructureError(
          'SCREENSHOT_TOO_LARGE',
          'Mol* screenshot exceeds the MCP response size limit.',
          { viewerId, byteLength: parsed.byteLength, maxBytes: MAX_SCREENSHOT_BYTES }
        );
      }

      const sceneAfter = getMolViewSpecScene(active.plugin);
      const cameraAfter = active.plugin.canvas3d?.camera.getSnapshot() ?? null;
      if (
        sceneBefore.scene !== sceneAfter.scene ||
        JSON.stringify(cameraBefore) !== JSON.stringify(cameraAfter)
      )
        throwStructureError(
          'VIEW_CHANGED',
          'The scene or camera changed during screenshot capture.'
        );
      const scientificReviewScreenshot =
        sceneAfter.sceneOrigin === 'authored'
          ? await recordMolecularScientificScreenshot(
              active.plugin,
              sceneAfter.scene,
              sceneAfter.story?.activeIndex ?? 0,
              cameraAfter,
              screenshot.dataUri,
              captureMolViewSpecView(active.plugin).scene,
              nativeMolViewSpecColorGroups(
                active.plugin,
                sceneAfter.scene,
                sceneAfter.story?.activeIndex ?? 0
              )
            )
          : undefined;

      return toolSuccess({
        returns_image: true,
        data: parsed.data,
        mimeType: parsed.mimeType,
        viewerId,
        byteLength: parsed.byteLength,
        width: screenshot.width,
        height: screenshot.height,
        maxBytes: MAX_SCREENSHOT_BYTES,
        downscaled: screenshot.downscaled,
        ...(scientificReviewScreenshot ? { scientificReviewScreenshot } : {}),
        ...(warnings.length > 0 ? { warnings } : {}),
      });
    });
  } catch (error) {
    rethrowActiveViewerError(error, found.viewerId);
  }
}

function wrapStructureOperation<Args extends unknown[], Result>(
  operation: (...args: Args) => Promise<Result>,
  options: { mutating: boolean; retainTarget?: boolean }
): (...args: Args) => Promise<Result | ToolFailure> {
  return async (...args: Args) => {
    try {
      return options.retainTarget
        ? await withRetainedTarget(args[0], () => operation(...args))
        : await operation(...args);
    } catch (error) {
      return formatStructureToolFailure(error, {
        kind: 'operation',
        mutating: options.mutating,
      });
    }
  };
}

export const handleMolOpenTab = wrapStructureOperation(executeMolOpenTab, { mutating: true });
export const handleMolOpenDrawer = wrapStructureOperation(executeMolOpenDrawer, { mutating: true });
export const handleMolListStructures = wrapStructureOperation(executeMolListStructures, {
  mutating: false,
});
export const handleMolGetState = wrapStructureOperation(executeMolGetState, { mutating: false });
export const handleMolSetRepresentation = wrapStructureOperation(executeMolSetRepresentation, {
  mutating: true,
});
export const handleMolSetColor = wrapStructureOperation(executeMolSetColor, { mutating: true });
export const handleMolSetSideChains = wrapStructureOperation(executeMolSetSideChains, {
  mutating: true,
});
export const handleMolSelectResidues = wrapStructureOperation(executeMolSelectResidues, {
  mutating: true,
  retainTarget: true,
});
export const handleMolColorResidues = wrapStructureOperation(executeMolColorResidues, {
  mutating: true,
  retainTarget: true,
});
export const handleMolClearResidueColors = wrapStructureOperation(executeMolClearResidueColors, {
  mutating: true,
  retainTarget: true,
});
export const handleMolFocus = wrapStructureOperation(executeMolFocus, {
  mutating: true,
  retainTarget: true,
});
export const handleMolCaptureScreenshot = wrapStructureOperation(executeMolCaptureScreenshot, {
  mutating: false,
  retainTarget: true,
});
