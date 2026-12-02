import { useStructureLinkRegistry } from '../../structure-drawer/public/state/use-structure-link-registry';
import { inspectionProteinKey } from '../../structure-drawer/public/structure-inspection';
import { requireMolViewSpecSurfaceOwnership } from '../../page/public/embeds/structure3d/molstar/molViewSpec';
import { useCanvasStore } from '../../canvas/public/store';
import { loadCatalogStructure } from '../../compute/public/molecular-catalog';
import { assertMolecularDocumentStorage } from '../../../shared/molecular-document';
import { MolecularStorageError } from '../../../shared/molecular-storage';
import { saveMolecularDocumentSnapshot } from '../../molecular-documents/public/services';
import { molecularDocumentReferenceLinks } from './document-targets';
import { getEntityReference, getEntityReferenceByLocator } from '../../../db/entity-references';
import {
  coordinateDigest,
  molecularViewSchema,
  validateMolecularViewCoordinates,
  molecularViewFromReferenceData,
  molecularViewAttrs,
  molecularViewSourceForCoordinates,
} from '../../page/public/embeds/structure3d/molecularView';
import { useStructure3dStore } from '../../page/public/embeds/structure3d/store';
import type { Structure3dAttrs } from '../../page/public/embeds/structure3d/types';
import {
  ActiveMolstarViewerError,
  withActivePlugin,
} from '../../page/public/embeds/structure3d/viewerCache';
import { hasAgentStructureRenderer } from '../../page/public/embeds/structure3d/agentStructureRenderers';
import { prepareMolecularScientificReviewForSave } from '../../page/public/embeds/structure3d/molstar/molecularScientificReview';
import { structureViewStateFromAttrs } from '../../page/public/embeds/structure3d/utils/viewRecipe';
import { molSaveViewSchema, structureTargetRef } from './contracts';
import type { MolecularDocumentReference } from '../../../shared/molecular-document-reference';
import { toolSuccess } from '../tool-result';
import { requireNamedMolecularViews } from '../../page/public/embeds/structure3d/molstar/molecularViewNames';
import {
  activeMolViewSpecScene,
  acceptSavedMolViewSpecView,
  captureMolViewSpecView,
  validateMolViewSpecViewGeometry,
  waitForMolViewSpecViewReady,
  getMolViewSpecScene,
  activeMolViewSpecCoordinateAssets,
  samePinnedMolViewSpecAssets,
  sameLoadedMolViewSpecScene,
  requireSerializableMolViewSpecVisibility,
  MolViewSpecSceneError,
  type MolViewSpecCameraPolicy,
  type MolViewSpecCaptureOptions,
} from '../../page/public/embeds/structure3d/molstar/molViewSpec';
import { screenshotDataUri } from './screenshot';
import { syncStructureTabs } from './tab-sync';
import { sceneToolFailure } from './tool-failure';
import { waitForStructureCondition } from './wait';
import {
  findRegisteredStructure,
  findStructureTabHost,
  rendererSlot,
  rendersInBackground,
  requireActiveStructureTab,
  structureTabRendererCacheKey,
  withSceneTarget,
} from './viewer-runtime';

const SAVED_DOCUMENT_VIEWER_TIMEOUT_MS = 30_000;

export async function waitForSavedDocumentViewer(
  expected: {
    structureViewId: string;
    panelId: string;
    tabId: string;
    documentId: string;
    revisionId: string;
    scene: string;
  },
  signal?: AbortSignal
): Promise<boolean> {
  const requireDestination = () => {
    const panel = useCanvasStore.getState().panels[expected.panelId];
    const tab = panel?.tabs.find((candidate) => candidate.id === expected.tabId);
    if (
      !tab ||
      tab.entityId !== expected.structureViewId ||
      tab.initialStructureAttrs?.molecularDocumentId !== expected.documentId ||
      tab.initialStructureAttrs.molecularDocumentSavedReferenceId !== expected.revisionId
    )
      throw new MolViewSpecSceneError('VIEW_CHANGED', 'The saved document tab changed.');
    const host = { panel, tab };
    if (
      panel.activeTabId !== tab.id &&
      !(rendersInBackground(host) && hasAgentStructureRenderer(rendererSlot(host)))
    )
      throw new MolViewSpecSceneError('VIEW_NOT_ACTIVE', 'The saved document tab is not active.');
    return host;
  };
  const ready = await waitForStructureCondition<true>({
    timeoutMs: SAVED_DOCUMENT_VIEWER_TIMEOUT_MS,
    pollIntervalMs: 50,
    signal,
    check: async () => {
      const destination = requireDestination();
      const current = findRegisteredStructure(expected.structureViewId);
      if (!current) return undefined;
      if (
        current.entry.data.molecularDocumentId !== expected.documentId ||
        current.entry.data.molecularDocumentSavedReferenceId !== expected.revisionId
      )
        throw new MolViewSpecSceneError('VIEW_CHANGED', 'The saved document viewer changed.');
      try {
        await withActivePlugin(
          current.viewerId,
          async (active) => {
            if (!sameLoadedMolViewSpecScene(activeMolViewSpecScene(active.plugin), expected.scene))
              throw new MolViewSpecSceneError('PLUGIN_NOT_READY', 'The saved scene is loading.');
            await waitForMolViewSpecViewReady(active.plugin);
          },
          {
            cacheKey: structureTabRendererCacheKey(destination),
            registrationId: current.registrationId,
          }
        );
        requireDestination();
        return true;
      } catch (error) {
        if (
          !(error instanceof ActiveMolstarViewerError || error instanceof MolViewSpecSceneError) ||
          (error.code !== 'VIEWER_NOT_FOUND' && error.code !== 'PLUGIN_NOT_READY')
        )
          throw error;
        return undefined;
      }
    },
  });
  return ready === true;
}

export async function handleMolSaveView(
  args: unknown,
  options: { cameraPolicy?: MolViewSpecCameraPolicy; signal?: AbortSignal } = {}
) {
  let writeAttempted = false;
  let savedDocument: MolecularDocumentReference | undefined;
  try {
    const input = molSaveViewSchema.parse(args);
    const { retainPinnedInspectionView } =
      await import('../../structure-drawer/public/state/structure-inspection-sessions');
    const target = structureTargetRef(input)!;
    return await withSceneTarget(
      target,
      async (active) => {
        const before = findRegisteredStructure(target)!;
        const { coordinates, pinnedAssets } = activeMolViewSpecCoordinateAssets(active.plugin);
        assertMolecularDocumentStorage([coordinates, ...pinnedAssets]);
        const currentScene = getMolViewSpecScene(active.plugin);
        const captureOptions: MolViewSpecCaptureOptions = {
          cameraPolicy: options.cameraPolicy ?? 'capture-current',
          authoredCameraSnapshot: before.entry.data.cameraSnapshot,
        };
        if (
          options.cameraPolicy === 'preserve-authored' &&
          currentScene.sceneOrigin === 'authored'
        ) {
          const baseline = before.entry.data.molViewSpecSavedReferenceId
            ? await getEntityReference(before.entry.data.molViewSpecSavedReferenceId)
            : before.registrationId.startsWith('saved-view:')
              ? await getEntityReferenceByLocator(`entity://structure/${before.registrationId}`)
              : null;
          const saved = baseline && molecularViewFromReferenceData(baseline.data);
          if (saved)
            captureOptions.savedCameraBaseline = {
              scene: saved.scene,
              cameraSnapshot: saved.cameraSnapshot,
            };
        }
        requireNamedMolecularViews(currentScene.scene, input.title);
        if (currentScene.sceneOrigin === 'authored')
          requireSerializableMolViewSpecVisibility(before.entry.data.view?.hiddenChainInstanceIds);
        await waitForMolViewSpecViewReady(active.plugin);
        await validateMolViewSpecViewGeometry(active.plugin, () => {
          const current = findRegisteredStructure(target);
          if (!current || current.viewerId !== before.viewerId) return false;
          try {
            requireActiveStructureTab(current.registrationId, current.structureViewId, target);
            return true;
          } catch {
            return false;
          }
        });
        const captured = captureMolViewSpecView(active.plugin, captureOptions);
        const catalogObservation =
          !before.entry.data.catalogProvenance && before.entry.data.catalogSource
            ? (await loadCatalogStructure(before.entry.data.catalogSource.observationId))
                .observation
            : before.entry.data.catalogProvenance;
        const preview = await screenshotDataUri(active, 0.25);
        const after = findRegisteredStructure(target);
        if (currentScene.sceneOrigin === 'authored')
          requireSerializableMolViewSpecVisibility(after?.entry.data.view?.hiddenChainInstanceIds);
        const latest = captureMolViewSpecView(active.plugin, captureOptions);
        if (
          !after ||
          after.viewerId !== before.viewerId ||
          after.entry.data.structureLinkOwnerId !== before.entry.data.structureLinkOwnerId ||
          latest.scene !== captured.scene ||
          latest.cameraSnapshot !== captured.cameraSnapshot ||
          latest.coordinates.format !== captured.coordinates.format ||
          latest.coordinates.text !== captured.coordinates.text ||
          !samePinnedMolViewSpecAssets(latest.pinnedAssets, captured.pinnedAssets)
        )
          throw new MolViewSpecSceneError(
            'VIEW_CHANGED',
            'The view moved while its preview was being captured. Stop camera animation and retry.',
            false
          );
        if (captured.pinnedAssets.length && !before.entry.data.molViewSpecPrimarySourceReferenceId)
          throw new MolViewSpecSceneError(
            'MVS_COMPARISON_PROVENANCE_MISSING',
            'This comparison is missing its primary pinned reference.'
          );
        requireMolViewSpecSurfaceOwnership(active.plugin, captured.scene);
        const reviewed = await prepareMolecularScientificReviewForSave(
          active.plugin,
          input.scientificReview,
          getMolViewSpecScene(active.plugin).scene,
          captured.scene,
          captured.initialSnapshotIndex ?? 0,
          active.plugin.canvas3d?.camera.getSnapshot() ?? null
        );
        const scientificReview = reviewed.scientificReview;
        const savedCoordinates = {
          ...captured.coordinates,
          sha256: await coordinateDigest(captured.coordinates.text),
        };
        const snapshot = molecularViewSchema.parse({
          kind: 'molecular-view',
          version: captured.pinnedAssets.length ? 2 : 1,
          title: input.title,
          caption: input.caption,
          scene: reviewed.scene,
          cameraSnapshot: captured.cameraSnapshot,
          initialSnapshotIndex: captured.initialSnapshotIndex,
          coordinates: savedCoordinates,
          ...(captured.pinnedAssets.length
            ? {
                primarySourceReferenceId: before.entry.data.molViewSpecPrimarySourceReferenceId,
                pinnedAssets: captured.pinnedAssets,
              }
            : {}),
          source: molecularViewSourceForCoordinates(before.entry.data, savedCoordinates, {
            source: before.entry.data.source,
            ...(before.entry.data.source !== 'file'
              ? { sourceId: before.entry.data.sourceId }
              : {}),
            providerIdentityKey: before.entry.data.providerIdentityKey,
            coordinateModel: before.entry.data.coordinateModel,
            catalogObservation,
            prediction: before.entry.data.predictionProvenance,
            allele: before.entry.data.alleleProvenance,
            comparison: before.entry.data.comparisonProvenance,
            ...(before.entry.data.structureArtifactRef
              ? {
                  artifactEntityId: before.entry.data.structureArtifactRef.entityId,
                  artifactRevisionId: before.entry.data.structureArtifactRef.revisionId,
                }
              : {}),
          }),
          evidence: input.evidence,
          measurements: before.entry.data.measurements,
          activeMeasurementId: before.entry.data.activeMeasurementId,
          molecularData: before.entry.data.molecularData,
          ...(scientificReview ? { scientificReview } : {}),
          preview: preview.dataUri,
          createdAt: Date.now(),
        });
        await validateMolecularViewCoordinates(snapshot);
        const currentBeforeCommit = findRegisteredStructure(target);
        const savedDataIdentity = (data: Structure3dAttrs) =>
          JSON.stringify({
            measurements: data.measurements ?? [],
            activeMeasurementId: data.activeMeasurementId,
            molecularData: data.molecularData ?? null,
          });
        if (
          !currentBeforeCommit ||
          currentBeforeCommit.viewerId !== before.viewerId ||
          currentBeforeCommit.entry.data.structureLinkOwnerId !==
            before.entry.data.structureLinkOwnerId ||
          savedDataIdentity(currentBeforeCommit.entry.data) !== savedDataIdentity(before.entry.data)
        )
          throw new MolViewSpecSceneError(
            'VIEW_CHANGED',
            'The protein or its data changed while saving. Save its current view again.',
            false
          );
        requireActiveStructureTab(
          currentBeforeCommit.registrationId,
          currentBeforeCommit.structureViewId,
          target
        );
        writeAttempted = true;
        const projectSave = await saveMolecularDocumentSnapshot(snapshot, before.entry.data, {
          copy: input.newPresentation,
          changeSummary: input.changeSummary,
          destinationProject: input.destinationProject,
        });
        const reference = projectSave.revisionReference;
        savedDocument = projectSave.documentReference;
        const savedSnapshot = molecularViewFromReferenceData(reference.data)!;
        const documentBinding = projectSave
          ? {
              molecularDocumentId: projectSave.document.id,
              molecularDocumentReference: projectSave.documentReference,
              molecularDocumentProjectId: projectSave.documentReference.projectId,
              molecularDocumentPath: projectSave.path,
              molecularDocumentRevision: projectSave.revision,
              molecularDocumentSavedReferenceId: reference.id,
              molecularDocumentDraftId: undefined,
              molecularDocumentHistoricalRevisionId: undefined,
            }
          : {};
        let savedStructureViewId = before.structureViewId;

        for (const panel of Object.values(useCanvasStore.getState().panels)) {
          for (const tab of panel.tabs) {
            if (
              tab.structureInspection &&
              before.entry.data.structureLinkOwnerId?.endsWith(`\u0000${tab.id}`) &&
              panel.activeTabId === tab.id &&
              findRegisteredStructure(target)?.viewerId === before.viewerId &&
              Object.values(useStructureLinkRegistry.getState().links).some(
                (link) =>
                  link.ownerId === before.entry.data.structureLinkOwnerId &&
                  link.structureViewId === before.structureViewId &&
                  link.translation === tab.structureInspection!.request.translation &&
                  link.sequenceDocumentId === tab.structureInspection!.request.entityId
              )
            ) {
              const { saveInspectionContinuation } =
                await import('../../structure-drawer/public/inspection-continuation');
              await saveInspectionContinuation({
                ...tab.structureInspection,
                savedViewReferenceId: reference.id,
              });
              const latestInspection = useCanvasStore
                .getState()
                .panels[
                  panel.id
                ]?.tabs.find((candidate) => candidate.id === tab.id)?.structureInspection;
              if (
                !latestInspection ||
                inspectionProteinKey(latestInspection.request) !==
                  inspectionProteinKey(tab.structureInspection.request) ||
                latestInspection.candidateId !== tab.structureInspection.candidateId
              )
                throw new MolViewSpecSceneError(
                  'VIEW_CHANGED',
                  'The document was saved, but the selected protein changed before its inspection was retained.'
                );
              retainPinnedInspectionView(
                tab.id,
                inspectionProteinKey(latestInspection.request),
                reference.id,
                before.structureViewId
              );
              useCanvasStore.getState().updateTab(panel.id, tab.id, {
                structureInspection: {
                  ...latestInspection,
                  savedViewReferenceId: reference.id,
                },
              });
            }
          }
        }

        const current = findRegisteredStructure(target);
        const adoptedAppearance =
          current?.viewerId === before.viewerId &&
          current.entry.data.molViewSpec === before.entry.data.molViewSpec &&
          acceptSavedMolViewSpecView(active.plugin, captured, savedSnapshot.scene, captureOptions);
        const adoptingHost =
          current && adoptedAppearance
            ? findStructureTabHost(current.registrationId, current.structureViewId, target)
            : null;
        const adoptedDocumentViewId =
          projectSave && adoptingHost && !adoptingHost.tab.structureInspection
            ? `molecular-document:${projectSave.catalogEntityId}`
            : undefined;
        if (current?.viewerId === before.viewerId && (adoptedAppearance || projectSave)) {
          const next = {
            ...current.entry.data,
            ...(projectSave &&
            adoptedAppearance &&
            (adoptingHost || !current.entry.data.structureLinkOwnerId)
              ? {
                  ...molecularViewAttrs(
                    adoptedDocumentViewId ?? current.registrationId,
                    savedSnapshot,
                    undefined,
                    reference.id
                  ),
                  coordinateFilePath: undefined,
                  structureArtifactRef: undefined,
                  structureBinding: adoptingHost?.tab.structureInspection
                    ? current.entry.data.structureBinding
                    : undefined,
                  catalogSource: undefined,
                  label: projectSave.document.name,
                  structureViewIdentity: adoptingHost?.tab.structureInspection
                    ? current.entry.data.structureViewIdentity
                    : undefined,
                }
              : {}),
            ...(adoptedAppearance
              ? {
                  molViewSpec: savedSnapshot.scene,
                  molViewSpecSnapshotIndex: savedSnapshot.initialSnapshotIndex,
                  cameraSnapshot: savedSnapshot.cameraSnapshot,
                  view: {
                    ...structureViewStateFromAttrs(current.entry.data),
                    cameraSnapshot: savedSnapshot.cameraSnapshot,
                    ...(currentScene.sceneOrigin === 'starter'
                      ? { hiddenChainInstanceIds: [] }
                      : {}),
                  },
                }
              : {}),
            molViewSpecSavedReferenceId: reference.id,
            ...(current.entry.data.molecularViewSnapshot
              ? { molecularViewSnapshot: savedSnapshot }
              : {}),
            ...documentBinding,
          };
          const structureStore = useStructure3dStore.getState();
          if (adoptedDocumentViewId && adoptedDocumentViewId !== current.registrationId) {
            structureStore.registerStructure(
              adoptedDocumentViewId,
              next,
              projectSave.document.name
            );
          } else {
            structureStore.updateStructureData(current.registrationId, next);
          }
          const synced = syncStructureTabs(current, next, {
            excludeInspections: true,
            ...(adoptedDocumentViewId
              ? { retarget: { entityId: adoptedDocumentViewId, label: projectSave.document.name } }
              : {}),
          });
          if (synced.retargetedEntityId) {
            savedStructureViewId = synced.retargetedEntityId;
          }
        }
        let warning = projectSave.warning;
        if (adoptingHost && !adoptingHost.tab.structureInspection) {
          const viewerReady = await waitForSavedDocumentViewer(
            {
              structureViewId: savedStructureViewId,
              panelId: adoptingHost.panel.id,
              tabId: adoptingHost.tab.id,
              documentId: projectSave.document.id,
              revisionId: reference.id,
              scene: savedSnapshot.scene,
            },
            options.signal
          );
          if (!viewerReady)
            warning = [
              warning,
              'The document was saved. Its viewer is still loading. Use the returned document reference to reopen it.',
            ]
              .filter(Boolean)
              .join(' ');
        }
        return toolSuccess({
          referenceId: projectSave.reference?.id,
          revisionId: reference.id,
          documentReference: projectSave.documentReference,
          ...documentBinding,
          structureViewId: savedStructureViewId,
          ...molecularDocumentReferenceLinks(
            projectSave.documentReference,
            reference.id,
            savedSnapshot
          ),
          title: snapshot.title,
          caption: snapshot.caption,
          evidence: snapshot.evidence,
          coordinateDigestSha256: snapshot.coordinates.sha256,
          ...(scientificReview
            ? {
                scientificReview: {
                  sceneDigestSha256: scientificReview.sceneDigestSha256,
                  savedSceneDigestSha256: scientificReview.savedSceneDigestSha256,
                  stepCount: scientificReview.steps.length,
                },
              }
            : {}),
          format: 'mvsj',
          ...(warning ? { warning } : {}),
          message: projectSave
            ? 'Saved the molecular document in the project and preserved this exact result. Earlier chat and notebook results remain unchanged.'
            : 'Retained a clickable molecular result with pinned coordinates, appearance and camera in this chat. No project document or notebook was created; do not print its private locator or reference token.',
        });
      },
      {
        copy: input.newPresentation,
        savedDocumentReference: () => savedDocument,
        signal: options.signal,
      }
    );
  } catch (error) {
    const failure = sceneToolFailure(error);
    return savedDocument
      ? {
          ...failure,
          stateChanged: true as const,
          partialEffects: [{ kind: 'saved-molecular-view', referenceId: savedDocument.revisionId }],
        }
      : writeAttempted && !(error instanceof MolecularStorageError)
        ? { ...failure, stateChanged: 'unknown' as const }
        : failure;
  }
}
