import { StructureElement } from 'molstar/lib/mol-model/structure';
import { prepareMolecularInteractionContext } from './interaction-context';
import {
  inspectionProteinKey,
  openStructureInspection,
  retainedStructureInspectionViews,
} from '../../structure-drawer/public/structure-inspection';
import { useCanvasStore } from '../../canvas/public/store';
import type { WorkspaceFolder } from '../../../stores/workspaceStore';
import { platform } from '../../../platform';
import { getUserFolders } from '../../workspace/public/path-resolve';
import { inspectMolecularDocumentBinding } from '../../molecular-documents/public/services';
import {
  inspectMolecularDocumentParameters,
  editMolecularDocumentParameters,
  requireMolecularSceneRevision,
  preserveUneditedParameterSnapshots,
  retainsMolecularDataColors,
  rebaseMolecularDataParameters,
  requireAppliedMolecularParameterEdits,
} from './document-parameters';
import { resolveMultiRootPath } from '../../ai/public/tools/path-utils';
import { useStructure3dStore } from '../../page/public/embeds/structure3d/store';
import {
  getViewerCacheKey,
  withActivePlugin,
  type MolstarPlugin,
} from '../../page/public/embeds/structure3d/viewerCache';
import { readMolstarLociResidues } from '../../page/public/embeds/structure3d/utils/molstarSelectionReadback';
import { molecularScientificReviewInventory } from '../../page/public/embeds/structure3d/molstar/molecularScientificReview';
import {
  nativeMolViewSpecColorGroups,
  resolveMolViewSpecColorGroupLociByStructure,
} from '../../page/public/embeds/structure3d/molstar/molViewSpecSwatchSelection';
import { structureViewStateFromAttrs } from '../../page/public/embeds/structure3d/utils/viewRecipe';
import { clearStructureChainVisibilityMask } from '../../page/public/embeds/structure3d/utils/structureViewCommands';
import {
  structureTargetRef,
  molApplySceneSchema,
  MAX_MOL_SCENE_BYTES,
  molActivateViewSchema,
  molAlignStructuresSchema,
  molGetSceneSchema,
  molSelectStoryStepSchema,
  molShowInteractionContextSchema,
} from './contracts';
import {
  requireDisplayedInteractionContext,
  requireRetainedInteractionContacts,
  requireConstructedInteractionGuides,
} from '../../page/public/embeds/structure3d/molstar/molecularInteractionContext';
import { toolSuccess } from '../tool-result';
import { planMolecularAlignment } from '../../page/public/embeds/structure3d/molstar/molecularAlignment';
import {
  FEATURE_EXPOSURE_NOTES,
  FEATURE_EXPOSURE_SAMPLE_BUDGET,
  nativeFeatureExposure,
} from './nativeFeatureExposure';
import {
  editMolViewSpecPresentation,
  preserveUneditedMolViewSpecSnapshots,
  preserveEquivalentGeneratedLegendEntries,
  applyMolViewSpecScene,
  getMolViewSpecScene,
  activeMolViewSpecCoordinateAssets,
  getMolViewSpecSceneDocument,
  readMolViewSpecNativeState,
  sameMolViewSpecDisplayTree,
  requireUnchangedMolViewSpecBackground,
  resolveMolViewSpecAgentScene,
  authorMolViewSpecRoot,
  selectMolViewSpecSnapshot,
  MolViewSpecSceneError,
} from '../../page/public/embeds/structure3d/molstar/molViewSpec';
import { syncStructureTabs } from './tab-sync';
import { sceneToolFailure } from './tool-failure';
import { waitForStructureCondition } from './wait';
import {
  describeStructureOpen,
  findRegisteredStructure,
  findStructureTabHost,
  listRegisteredStructures,
  requireActiveStructureTab,
  structureTabHostForHandle,
  summarizeScene,
  withSceneTarget,
} from './viewer-runtime';

const ACTIVATE_VIEW_TIMEOUT_MS = 30_000;

export async function handleMolActivateView(
  args: unknown,
  options: { signal?: AbortSignal } = {}
) {
  try {
    const input = molActivateViewSchema.parse(args);
    const exact = structureTabHostForHandle(input.viewHandle);
    if (exact) {
      useCanvasStore.getState().setActiveTab(exact.panel.id, exact.tab.id);
      return toolSuccess({
        ...(await describeStructureOpen(exact.tab.id)),
        panelId: exact.panel.id,
      });
    }
    const structureViewId = input.structureViewId!;
    const retained = retainedStructureInspectionViews().filter(
      (item) => item.structureViewId === structureViewId
    );
    if (retained.length > 1)
      throw new MolViewSpecSceneError(
        'AMBIGUOUS_VIEWER',
        `More than one retained inspection matches ${structureViewId}.`
      );
    if (retained.length === 1) {
      const item = retained[0];
      const error = openStructureInspection(item.request, item.view.selections, item.view);
      if (error) throw new MolViewSpecSceneError('VIEWER_NOT_FOUND', error);

      const currentInspection = () => {
        const panel = useCanvasStore.getState().panels[item.panelId];
        const inspection = panel?.tabs.find((tab) => tab.id === item.tabId)?.structureInspection;
        if (
          panel?.activeTabId !== item.tabId ||
          !inspection ||
          inspection.request.entityId !== item.request.entityId ||
          inspectionProteinKey(inspection.request) !== item.proteinKey ||
          inspection.candidateId !== item.view.candidateId ||
          inspection.savedViewReferenceId !== item.view.savedViewReferenceId
        )
          throw new MolViewSpecSceneError(
            'VIEW_CHANGED',
            'The selected protein or snapshot changed during activation.',
            true
          );
        return inspection;
      };
      const activated = await waitForStructureCondition({
        timeoutMs: ACTIVATE_VIEW_TIMEOUT_MS,
        pollIntervalMs: 50,
        signal: options.signal,
        initialWait: true,
        check: async () => {
          const inspection = currentInspection();
          const settings = inspection.viewSettings;
          if (
            !settings ||
            settings.candidateId !== item.view.candidateId ||
            !settings.structureViewId
          )
            return undefined;
          const [native] = await listRegisteredStructures({ target: settings.structureViewId });
          const latest = currentInspection();
          if (
            latest.viewSettings?.structureViewId === settings.structureViewId &&
            native?.viewerStatus === 'active' &&
            native.chains.length > 0
          ) {
            return toolSuccess({
              structureViewId: native.structureViewId,
              requestedStructureViewId: structureViewId,
              panelId: item.panelId,
              tabId: item.tabId,
              viewerStatus: 'active' as const,
              message: 'Retained inspection activated. Use the returned native structureViewId.',
            });
          }
          return undefined;
        },
      });
      if (activated) return activated;
      throw new MolViewSpecSceneError(
        'PLUGIN_NOT_READY',
        'The selected inspection is still preparing its native scene. Inspect mol_list_structures for its current view ID and readiness.',
        true
      );
    }
    const hosts = Object.values(useCanvasStore.getState().panels).flatMap((panel) =>
      panel.tabs
        .filter(
          (tab) =>
            tab.type === 'structure' &&
            (tab.entityId === structureViewId ||
              tab.initialStructureAttrs?.structureViewIdentity?.structureViewId === structureViewId)
        )
        .map((tab) => ({ panel, tab }))
    );
    if (hosts.length === 0) {
      const found = findRegisteredStructure(structureViewId);
      if (found) {
        const host = findStructureTabHost(found.registrationId, found.structureViewId);
        if (host) {
          useCanvasStore.getState().setActiveTab(host.panel.id, host.tab.id);
          return toolSuccess({
            structureViewId: found.structureViewId,
            panelId: host.panel.id,
            tabId: host.tab.id,
          });
        }
        const cacheKey = getViewerCacheKey(
          found.viewerId,
          `structure-panel:${found.registrationId}`
        );
        return await withActivePlugin(
          found.viewerId,
          (active) => {
            if (active.wrapper.dataset.proteinExperimentView !== structureViewId)
              throw new MolViewSpecSceneError(
                'VIEWER_NOT_FOUND',
                `No open structure tab matches ${structureViewId}.`
              );
            return toolSuccess({ structureViewId, surface: 'background-worker' });
          },
          { cacheKey }
        );
      }
    }
    if (hosts.length !== 1) {
      throw new MolViewSpecSceneError(
        hosts.length ? 'AMBIGUOUS_VIEWER' : 'VIEWER_NOT_FOUND',
        hosts.length
          ? `More than one open structure tab matches ${structureViewId}.`
          : `No open structure tab matches ${structureViewId}.`
      );
    }
    const { panel, tab } = hosts[0];
    useCanvasStore.getState().setActiveTab(panel.id, tab.id);
    if (!tab.structureInspection)
      return toolSuccess({ ...(await describeStructureOpen(tab.id)), panelId: panel.id });
    return toolSuccess({ structureViewId, panelId: panel.id, tabId: tab.id });
  } catch (error) {
    return sceneToolFailure(error);
  }
}

export async function handleMolGetScene(args: unknown, options: { signal?: AbortSignal } = {}) {
  try {
    const input = molGetSceneSchema.parse(args);
    const target = structureTargetRef(input)!;
    return await withSceneTarget(
      target,
      async (active) => {
        const registered = findRegisteredStructure(target)!;
        const { coordinates, pinnedAssets } = activeMolViewSpecCoordinateAssets(active.plugin);
        const binding = await inspectMolecularDocumentBinding(registered.entry.data, [
          coordinates,
          ...pinnedAssets,
        ]);
        const detailed =
          input.detail === 'full'
            ? getMolViewSpecScene(active.plugin, input.connectionQuery)
            : undefined;
        const scene = detailed ?? getMolViewSpecSceneDocument(active.plugin);
        const activeIndex = scene.story?.activeIndex ?? 0;
        const groups =
          detailed || input.includeColorGroupSelections
            ? nativeMolViewSpecColorGroups(active.plugin, scene.scene, activeIndex)
            : [];
        const hiddenChains = registered.entry.data.view?.hiddenChainInstanceIds ?? [];
        const connections =
          input.connectionQuery && !detailed
            ? readMolViewSpecNativeState(active.plugin, input.connectionQuery)
            : undefined;
        return toolSuccess({
          structureViewId: registered.structureViewId,
          ...binding,
          ...(input.includeParameterSchema
            ? {
                parameterSchema: await inspectMolecularDocumentParameters(scene.scene, {
                  offset: input.parameterOffset,
                  limit: input.parameterLimit,
                  nodeKind: input.parameterNodeKind,
                  snapshotIndex: input.parameterSnapshotIndex,
                }),
              }
            : {}),
          savedReferenceId: registered.entry.data.molViewSpecSavedReferenceId ?? null,
          ...(await summarizeScene(scene)),
          ...detailed,
          ...(input.includeScene ? { scene: scene.scene } : {}),
          ...(connections
            ? {
                molecularConnections: connections.molecularConnections,
                molecularConnectionSummary: connections.molecularConnectionSummary,
              }
            : {}),
          ...(detailed || input.includeColorGroupSelections
            ? {
                scientificReviewInventory: await molecularScientificReviewInventory(
                  scene.scene,
                  active.plugin,
                  { index: activeIndex, groups }
                ),
              }
            : {}),
          ...(input.includeColorGroupSelections
            ? {
                featureExposureNotes: FEATURE_EXPOSURE_NOTES,
                namedColorGroupSelections: groups.map((group) => {
                  if (!group.selectable)
                    return {
                      label: group.label,
                      color: `#${group.color.toString(16).padStart(6, '0')}`,
                      ...(group.presentationRole
                        ? { presentationRole: group.presentationRole }
                        : {}),
                      selectable: false,
                      frontmostAtSampledCenters: {
                        status: 'unavailable',
                        reason: 'The named feature has no exact atomic selector.',
                      },
                    };
                  try {
                    const selections = resolveMolViewSpecColorGroupLociByStructure(
                      active.plugin,
                      group,
                      hiddenChains
                    );
                    const residues = selections.flatMap(({ structureRef, loci }) =>
                      readMolstarLociResidues(loci).map((residue) => ({ ...residue, structureRef }))
                    );
                    return {
                      label: group.label,
                      color: `#${group.color.toString(16).padStart(6, '0')}`,
                      ...(group.presentationRole
                        ? { presentationRole: group.presentationRole }
                        : {}),
                      selectable: true,
                      atomCount: selections.reduce(
                        (sum, { loci }) => sum + StructureElement.Loci.size(loci),
                        0
                      ),
                      residueCount: residues.length,
                      residues: residues.slice(0, 32),
                      truncated: residues.length > 32,
                      frontmostAtSampledCenters: nativeFeatureExposure(
                        active.plugin,
                        selections,
                        Math.min(64, Math.floor(FEATURE_EXPOSURE_SAMPLE_BUDGET / groups.length))
                      ),
                    };
                  } catch (error) {
                    return {
                      label: group.label,
                      color: `#${group.color.toString(16).padStart(6, '0')}`,
                      ...(group.presentationRole
                        ? { presentationRole: group.presentationRole }
                        : {}),
                      selectable: false,
                      frontmostAtSampledCenters: {
                        status: 'unavailable',
                        reason: 'The exact named feature selection could not be resolved.',
                      },
                      error:
                        error instanceof Error
                          ? error.message
                          : 'The exact color group could not be resolved.',
                    };
                  }
                }),
              }
            : {}),
        });
      },
      { readOnly: true, inspectsDocumentBinding: true, signal: options.signal }
    );
  } catch (error) {
    return sceneToolFailure(error);
  }
}

export async function handleMolAlignStructures(
  args: unknown,
  options: { signal?: AbortSignal } = {}
) {
  try {
    const input = molAlignStructuresSchema.parse(args);
    const plan = await withSceneTarget(
      input.structureViewId,
      (active) => {
        const current = getMolViewSpecScene(active.plugin);
        return {
          expectedScene: current.scene,
          index: current.story?.activeIndex ?? 0,
          ...planMolecularAlignment(
            active.plugin,
            current.scene,
            current.story?.activeIndex ?? 0,
            input.referenceStructureRef,
            input.mobileStructureRef,
            input.referenceRegion,
            input.mobileRegion,
            input.maximumRmsd
          ),
        };
      },
      { signal: options.signal }
    );
    const applied = await handleMolApplyScene(
      { structureViewId: input.structureViewId, scene: plan.scene, viewAction: 'replace' },
      {
        expectedScene: plan.expectedScene,
        initialSnapshotIndex: plan.index,
        validateNative: plan.validateNative,
        nativeAlignmentChange: true,
      },
      undefined,
      { abortSignal: options.signal }
    );
    return applied.ok ? toolSuccess({ ...applied, alignment: plan.provenance }) : applied;
  } catch (error) {
    return sceneToolFailure(error);
  }
}

export async function handleMolShowInteractionContext(
  args: unknown,
  options: { signal?: AbortSignal } = {}
) {
  try {
    const input = molShowInteractionContextSchema.parse(args);
    const target = structureTargetRef(input)!;
    const plan = await withSceneTarget(
      target,
      (active) => prepareMolecularInteractionContext(active.plugin, input),
      { signal: options.signal }
    );
    const applied = await handleMolApplyScene(
      {
        structureViewId: input.structureViewId,
        bindingId: input.bindingId,
        viewerId: input.viewerId,
        renderProfile: input.renderProfile,
        scene: plan.scene,
        viewAction: 'edit-current',
        reapplyUnchanged: true,
      },
      {
        expectedScene: plan.expectedScene,
        initialSnapshotIndex: plan.snapshotIndex,
        validateNative: (plugin) =>
          requireDisplayedInteractionContext(
            plugin,
            plan.context.environmentAtomCount,
            plan.contextRef
          ),
      },
      undefined,
      { abortSignal: options.signal }
    );
    if (!applied.ok) return applied;
    return toolSuccess({
      structureViewId: applied.structureViewId,
      rendered: true,
      interactionContext: plan.context,
      renderProfile: applied.renderProfile,
      story: applied.story,
      camera: applied.native!.camera,
      message:
        'The interaction environment and native contact measurements are in the canonical saved scene. Use mol_get_scene to inspect or edit that scene, then inspect the screenshot before saving.',
    });
  } catch (error) {
    return sceneToolFailure(error);
  }
}

export async function handleMolApplyScene(
  args: unknown,
  conditions?: {
    expectedScene: string;
    initialSnapshotIndex: number;
    validateNative: (plugin: MolstarPlugin) => void;
    nativeAlignmentChange?: boolean;
  },
  userHydrogenRequest?: string,
  context: { folders?: WorkspaceFolder[]; abortSignal?: AbortSignal } = {}
) {
  let nativeApplied = false;
  try {
    const input = molApplySceneSchema.parse(args);
    const target = structureTargetRef(input)!;
    const before = findRegisteredStructure(target);
    if (!before)
      throw new MolViewSpecSceneError(
        'VIEWER_NOT_FOUND',
        `No open structure view matches ${target}.`
      );
    let fileScene: string | undefined;
    if (input.scenePath) {
      const folders = getUserFolders(context.folders ?? []);
      if (!folders.length) {
        throw new MolViewSpecSceneError(
          'MVS_WORKSPACE_REQUIRED',
          'Open an authorized workspace to import a scene file.'
        );
      }
      const resolved = resolveMultiRootPath(folders, input.scenePath);
      fileScene = await platform().fs.readAdmittedTextFile({
        path: resolved.absolutePath,
        projectRoots: folders.map((folder) => folder.path),
        grantedFiles: [],
        maxBytes: MAX_MOL_SCENE_BYTES,
      });
    }
    return await withSceneTarget(
      target,
      async (active) => {
        let scene: ReturnType<typeof getMolViewSpecSceneDocument> | undefined;
        let detailed: ReturnType<typeof getMolViewSpecScene> | undefined;
        const currentScene = getMolViewSpecSceneDocument(active.plugin);
        const activeIndex = currentScene.story?.activeIndex ?? 0;
        if (input.expectedActiveIndex !== undefined && input.expectedActiveIndex !== activeIndex)
          throw new MolViewSpecSceneError(
            'MVS_SCENE_STALE',
            'The active perspective changed. Read the current presentation before editing.'
          );
        if (input.expectedSceneSha256 && !input.parameterEdits)
          await requireMolecularSceneRevision(currentScene.scene, input.expectedSceneSha256);
        const inputScene = input.root
          ? authorMolViewSpecRoot(input.root, currentScene.resource.uri)
          : input.parameterEdits
            ? await editMolecularDocumentParameters(
                currentScene.scene,
                input.expectedSceneSha256!,
                input.parameterEdits
              )
            : (fileScene ?? input.scene);
        if (!inputScene)
          throw new MolViewSpecSceneError(
            'MVS_INVALID_SCENE',
            'Supply a complete scene, a workspace scene file, or an authored root.'
          );
        const edit = conditions
          ? {
              scene: inputScene,
              activeIndex: conditions.initialSnapshotIndex,
              action: input.viewAction,
            }
          : input.parameterEdits
            ? { scene: inputScene, activeIndex, action: 'replace' as const }
            : editMolViewSpecPresentation(
                currentScene.scene,
                inputScene,
                input.viewAction,
                activeIndex
              );
        if (!conditions) requireConstructedInteractionGuides(currentScene.scene, edit.scene);
        const compiledScene = resolveMolViewSpecAgentScene(
          active.plugin,
          edit.scene,
          currentScene.resources.map((resource) => resource.uri),
          input.renderProfile,
          conditions?.nativeAlignmentChange,
          userHydrogenRequest
        );
        let proposedScene = input.parameterEdits
          ? preserveUneditedParameterSnapshots(
              currentScene.scene,
              compiledScene,
              input.parameterEdits
            )
          : preserveUneditedMolViewSpecSnapshots(
              currentScene.scene,
              compiledScene,
              edit.action,
              activeIndex
            );
        if (conditions && edit.action === 'edit-current')
          proposedScene = preserveEquivalentGeneratedLegendEntries(
            currentScene.scene,
            proposedScene
          );
        requireUnchangedMolViewSpecBackground(
          currentScene.scene,
          proposedScene,
          currentScene.resources.map((resource) => resource.uri),
          activeIndex
        );
        if (!conditions) requireRetainedInteractionContacts(currentScene.scene, proposedScene);
        if (input.parameterEdits)
          requireAppliedMolecularParameterEdits(proposedScene, input.parameterEdits);
        const retainDataLayer = Boolean(
          input.parameterEdits &&
          before.entry.data.molecularData?.activeLayerId &&
          retainsMolecularDataColors(currentScene.scene, proposedScene)
        );
        const dataBaseScene =
          retainDataLayer && before.entry.data.molecularData?.baseScene
            ? await rebaseMolecularDataParameters(
                before.entry.data.molecularData.baseScene,
                currentScene.scene,
                input.parameterEdits!,
                proposedScene
              )
            : undefined;
        if (retainDataLayer && !dataBaseScene)
          throw Error(
            'The active data variation has no retained baseline. Reapply it before editing document parameters.'
          );
        if (
          !input.reapplyUnchanged &&
          currentScene.sceneOrigin === 'authored' &&
          sameMolViewSpecDisplayTree(
            proposedScene,
            currentScene.scene,
            currentScene.resources.map((resource) => resource.uri)
          )
        )
          throw new MolViewSpecSceneError(
            'MVS_SCENE_UNCHANGED',
            'The submitted MolViewSpec scene has the same display tree as the current view. Add or change the intended component, representation, color, or camera before applying.'
          );
        await applyMolViewSpecScene(
          active.plugin,
          proposedScene,
          () => {
            nativeApplied = true;
            const current = findRegisteredStructure(target);
            if (!current || current.viewerId !== before.viewerId) {
              throw new MolViewSpecSceneError(
                'VIEW_CHANGED',
                'The scene rendered, but its structure view changed before persistence.',
                'unknown'
              );
            }
            requireActiveStructureTab(current.registrationId, current.structureViewId, target);
            if (input.detail === 'full' || conditions) detailed = getMolViewSpecScene(active.plugin);
            scene = detailed ?? getMolViewSpecSceneDocument(active.plugin);
            const next = {
              ...current.entry.data,
              molecularData: current.entry.data.molecularData
                ? {
                    ...current.entry.data.molecularData,
                    activeLayerId: retainDataLayer
                      ? current.entry.data.molecularData.activeLayerId
                      : undefined,
                    baseScene: dataBaseScene,
                  }
                : undefined,
              activeMeasurementId: undefined,
              molViewSpec: scene.scene,
              molViewSpecSnapshotIndex: edit.activeIndex,
              cameraSnapshot: undefined,
              view: {
                ...clearStructureChainVisibilityMask(structureViewStateFromAttrs(current.entry.data)),
                cameraSnapshot: undefined,
              },
            };
            useStructure3dStore.getState().updateStructureData(current.registrationId, next);
            syncStructureTabs(current, next);
          },
          conditions
            ? {
                initialSnapshotIndex: conditions.initialSnapshotIndex,
                beforeApply: () => {
                  const latest = getMolViewSpecSceneDocument(active.plugin);
                  if (
                    !sameMolViewSpecDisplayTree(
                      latest.scene,
                      conditions.expectedScene,
                      latest.resources.map((resource) => resource.uri)
                    ) ||
                    (latest.story?.activeIndex ?? 0) !== conditions.initialSnapshotIndex
                  )
                    throw new MolViewSpecSceneError(
                      'VIEW_CHANGED',
                      'The scene changed before the interaction context could be applied.'
                    );
                },
                validateNative: () => conditions.validateNative(active.plugin),
              }
            : {
                initialSnapshotIndex: edit.activeIndex,
                beforeApply: () => {
                  const latestState = getMolViewSpecSceneDocument(active.plugin);
                  const latest = latestState.scene;
                  const revisionGuarded =
                    input.expectedSceneSha256 !== undefined ||
                    input.expectedActiveIndex !== undefined;
                  if (
                    (revisionGuarded || edit.action === 'edit-current' || edit.action === 'add') &&
                    (latest !== currentScene.scene ||
                      (latestState.story?.activeIndex ?? 0) !== activeIndex)
                  )
                    throw new MolViewSpecSceneError(
                      revisionGuarded ? 'MVS_SCENE_STALE' : 'VIEW_CHANGED',
                      'The presentation changed before this edit could be applied. Read the current presentation and retry.',
                      false
                    );

                  const authority = resolveMolViewSpecAgentScene(
                    active.plugin,
                    latest,
                    currentScene.resources.map((resource) => resource.uri),
                    input.renderProfile
                  );
                  requireConstructedInteractionGuides(authority, proposedScene);
                  requireRetainedInteractionContacts(latest, proposedScene);
                },
              }
        );
        if (!scene)
          throw new MolViewSpecSceneError(
            'MVS_PERSIST_FAILED',
            'The renderer did not confirm scene persistence.',
            'unknown'
          );
        return toolSuccess({
          structureViewId: before.structureViewId,
          rendered: true,
          ...(await summarizeScene(scene)),
          ...detailed,
        });
      },
      { signal: context.abortSignal }
    );
  } catch (error) {
    return sceneToolFailure(error, nativeApplied);
  }
}

export async function handleMolSelectStoryStep(
  args: unknown,
  options: { signal?: AbortSignal } = {}
) {
  let nativeApplied = false;
  try {
    const input = molSelectStoryStepSchema.parse(args);
    const target = structureTargetRef(input)!;
    const before = findRegisteredStructure(target);
    if (!before)
      throw new MolViewSpecSceneError(
        'VIEWER_NOT_FOUND',
        `No open structure view matches ${target}.`
      );
    return await withSceneTarget(
      target,
      async (active) => {
        const currentScene = getMolViewSpecScene(active.plugin);
        requireUnchangedMolViewSpecBackground(
          currentScene.scene,
          currentScene.scene,
          currentScene.resources.map((resource) => resource.uri),
          currentScene.story?.activeIndex ?? 0,
          input.index
        );
        const selected = await selectMolViewSpecSnapshot(active.plugin, input.index);
        nativeApplied = true;
        const current = findRegisteredStructure(target);
        if (!current || current.viewerId !== before.viewerId)
          throw new MolViewSpecSceneError(
            'VIEW_CHANGED',
            'The structure view changed during story selection.',
            'unknown'
          );
        const next = {
          ...current.entry.data,
          molViewSpecSnapshotIndex: selected.index,
          cameraSnapshot: undefined,
        };
        useStructure3dStore.getState().updateStructureData(current.registrationId, next);
        syncStructureTabs(current, next);
        return toolSuccess({
          structureViewId: current.structureViewId,
          rendered: true,
          ...selected,
          story: getMolViewSpecScene(active.plugin).story,
        });
      },
      { signal: options.signal }
    );
  } catch (error) {
    return sceneToolFailure(error, nativeApplied);
  }
}
