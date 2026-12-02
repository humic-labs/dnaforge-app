import { getCurrentWorkspaceScope, type WorkspaceFolder } from '../../../stores/workspaceStore';
import { platform } from '../../../platform';
import { inspectionMeasurementForLayer } from '../../structure-drawer/public/inspection-measurement-data';
import { loadMolecularDataPublication } from './molecular-data-source';
import { inspectMolecularDocumentBinding } from '../../molecular-documents/public/services';
import { coordinateDigest } from '../../page/public/embeds/structure3d/molecularView';
import { useStructure3dStore } from '../../page/public/embeds/structure3d/store';
import type { Structure3dAttrs } from '../../page/public/embeds/structure3d/types';
import { molDataSchema, structureTargetRef } from './contracts';
import {
  prepareMolecularDataPublication,
  compileMolecularDataColors,
  molecularDataViewSchema,
  molecularDataLayerSchema,
  type MolecularDataView,
} from '../../page/public/embeds/structure3d/molecularData';
import {
  molecularDataSceneForPlugin,
  resolveMolecularDataMapping,
  requireDisjointMolecularDataRows,
  molecularDataVisibility,
} from '../../page/public/embeds/structure3d/molstar/molecularDataScene';
import { toolSuccess } from '../tool-result';
import {
  applyMolViewSpecScene,
  getMolViewSpecDataScene,
  getMolViewSpecScene,
  getMolViewSpecCoordinates,
  resolveMolViewSpecDataAppearanceScene,
  MolViewSpecSceneError,
} from '../../page/public/embeds/structure3d/molstar/molViewSpec';
import { syncStructureTabs } from './tab-sync';
import { sceneToolFailure } from './tool-failure';
import {
  findRegisteredStructure,
  requireActiveStructureTab,
  withSceneTarget,
} from './viewer-runtime';

function persistMolecularDataTarget(target: string, next: Structure3dAttrs): void {
  const current = findRegisteredStructure(target);
  if (!current)
    throw new MolViewSpecSceneError(
      'VIEW_CHANGED',
      'The molecular view closed before persistence.'
    );
  requireActiveStructureTab(current.registrationId, current.structureViewId, target);
  useStructure3dStore.getState().updateStructureData(current.registrationId, next);
  syncStructureTabs(current, next);
}

export async function handleMolData(
  args: unknown,
  context: { folders?: WorkspaceFolder[]; abortSignal?: AbortSignal } = {}
) {
  let nativeApplied = false;
  try {
    const input = molDataSchema.parse(args);
    const target = structureTargetRef(input)!;
    return await withSceneTarget(
      target,
      async (active) => {
        const before = findRegisteredStructure(target)!;
        const currentScene = getMolViewSpecScene(active.plugin);
        const cameraBefore = JSON.stringify(active.plugin.canvas3d?.camera.getSnapshot());
        const coordinateSha256 = await coordinateDigest(
          getMolViewSpecCoordinates(active.plugin).text
        );
        const data: MolecularDataView = before.entry.data.molecularData ?? {
          version: 1,
          datasets: [],
          mappings: [],
          layers: [],
        };
        const current = () =>
          findRegisteredStructure(target)?.entry.data.molecularData ===
          before.entry.data.molecularData;
        if (!current())
          throw new MolViewSpecSceneError(
            'DATA_REVISION_CHANGED',
            'The data view changed during this request. Inspect its current revisions and retry.'
          );
        if (input.operation === 'inspect')
          return toolSuccess({
            structureViewId: before.structureViewId,
            ...(await inspectMolecularDocumentBinding(before.entry.data)),
            parameterAccess: { tool: 'mol_get_scene', includeParameterSchema: true },
            coordinateSha256,
            resource: currentScene.resource,
            datasets: data.datasets.map((dataset) =>
              input.includeRecords
                ? dataset
                : {
                    ...dataset,
                    records: undefined,
                    originalTable: undefined,
                    rowCount: dataset.records.length,
                    columns: [...new Set(dataset.records.flatMap((row) => Object.keys(row)))],
                  }
            ),
            mappings: data.mappings.map((mapping) => {
              const resolution = resolveMolecularDataMapping(active.plugin, mapping);
              return {
                ...mapping,
                resolution: {
                  mappedRows: resolution.mappedRows,
                  unresolved: resolution.unresolved,
                },
              };
            }),
            layers: data.layers,
            activeLayerId: data.activeLayerId,
          });
        if (input.operation === 'publish') {
          if (input.publication!.mapping.coordinateSha256 !== coordinateSha256)
            throw new MolViewSpecSceneError(
              'DATA_COORDINATE_MISMATCH',
              'The mapping names different coordinates. Inspect this exact view before publishing.'
            );
          const latest = [...data.datasets]
            .reverse()
            .find((dataset) => dataset.id === input.publication!.id);
          if (
            (latest && input.expectedRevision !== latest.revision) ||
            (!latest && input.expectedRevision)
          )
            throw new MolViewSpecSceneError(
              'DATA_REVISION_CHANGED',
              'The expected dataset revision does not match this view. Inspect its current revisions and retry.'
            );
          const publication = await loadMolecularDataPublication(
            input.publication!,
            context.folders ?? []
          );
          const prepared = await prepareMolecularDataPublication(publication);
          const resolution = resolveMolecularDataMapping(active.plugin, prepared.mapping);
          const workspaceScope =
            before.entry.data.molecularDocumentProjectId ?? getCurrentWorkspaceScope();
          if (!workspaceScope)
            throw new Error('Open a workspace before retaining molecular analysis.');
          const references = await platform().molecularData.retain({ workspaceScope, ...prepared });
          if (!current())
            throw new MolViewSpecSceneError(
              'DATA_REVISION_CHANGED',
              'A newer publication changed this view; this result was not installed.'
            );
          const next = molecularDataViewSchema.parse({
            ...data,
            datasets: data.datasets.some(
              (dataset) =>
                dataset.id === prepared.dataset.id && dataset.revision === prepared.dataset.revision
            )
              ? data.datasets
              : [...data.datasets, prepared.dataset],
            mappings: data.mappings.some(
              (mapping) => mapping.revision === prepared.mapping.revision
            )
              ? data.mappings
              : [...data.mappings, prepared.mapping],
            retained: [
              ...(data.retained ?? []).filter(
                (item) => item.mappingRevision !== prepared.mapping.revision
              ),
              {
                dataRevision: prepared.dataset.revision,
                mappingRevision: prepared.mapping.revision,
                ...references,
              },
            ],
          });
          persistMolecularDataTarget(target, {
            ...findRegisteredStructure(target)!.entry.data,
            molecularData: next,
          });
          return toolSuccess({
            structureViewId: before.structureViewId,
            datasetId: prepared.dataset.id,
            dataRevision: prepared.dataset.revision,
            mappingRevision: prepared.mapping.revision,
            rowCount: prepared.dataset.records.length,
            mappedRows: resolution.mappedRows,
            unresolved: resolution.unresolved,
            displayChanged: false,
            retained: references,
          });
        }
        const { revision, ...requestLayer } = input.layer!;
        const currentDataset =
          revision === 'current'
            ? [...data.datasets].reverse().find((dataset) => dataset.id === requestLayer.datasetId)
            : undefined;
        const currentMapping = currentDataset
          ? [...data.mappings]
              .reverse()
              .find(
                (mapping) =>
                  mapping.datasetId === currentDataset.id &&
                  mapping.dataRevision === currentDataset.revision &&
                  mapping.coordinateSha256 === coordinateSha256
              )
          : undefined;
        if (revision === 'current' && (!currentDataset || !currentMapping))
          throw new MolViewSpecSceneError(
            'DATA_REVISION_NOT_FOUND',
            'Publish this dataset and a mapping to the current coordinates before displaying it.'
          );
        const layer = molecularDataLayerSchema.parse({
          ...requestLayer,
          ...(revision === 'current'
            ? { dataRevision: currentDataset!.revision, mappingRevision: currentMapping!.revision }
            : {}),
        });
        if (input.expectedActiveLayerId && input.expectedActiveLayerId !== data.activeLayerId)
          throw new MolViewSpecSceneError(
            'DATA_REVISION_CHANGED',
            'A different visual layer is active. Inspect the view and retry.'
          );
        const dataset = data.datasets.find(
          (dataset) => dataset.id === layer.datasetId && dataset.revision === layer.dataRevision
        );
        const mapping = data.mappings.find((mapping) => mapping.revision === layer.mappingRevision);
        if (!dataset || !mapping)
          throw new MolViewSpecSceneError(
            'DATA_REVISION_NOT_FOUND',
            'Publish the exact data and mapping revisions before displaying them.'
          );
        const colors = compileMolecularDataColors(dataset, mapping, layer);
        const resolution = resolveMolecularDataMapping(active.plugin, mapping);
        requireDisjointMolecularDataRows(resolution, colors);
        if (!colors.some((row) => resolution.mappedRows.includes(row.row)))
          throw new MolViewSpecSceneError(
            'DATA_NO_COORDINATES',
            'The selected data has no mapped coordinates in this model. The previous view was retained.'
          );
        const visibility = molecularDataVisibility(active.plugin, resolution, colors);
        if (!visibility.renderedRows.length)
          throw new MolViewSpecSceneError(
            'DATA_TARGETS_NOT_DRAWN',
            'The selected targets have coordinates, but their atoms are not drawn in this view. Choose an appropriate representation before applying data. The previous view was retained.'
          );
        const dataScene = getMolViewSpecDataScene(active.plugin);
        const baseScene = data.baseScene ?? dataScene.scene;
        const scene = resolveMolViewSpecDataAppearanceScene(
          active.plugin,
          molecularDataSceneForPlugin(
            active.plugin,
            baseScene,
            colors,
            dataScene.scene,
            layer.backgroundSelector
              ? { selector: layer.backgroundSelector, color: layer.style.missingColor }
              : undefined
          )
        );
        const workspaceScope =
          before.entry.data.molecularDocumentProjectId ?? getCurrentWorkspaceScope();
        if (!workspaceScope)
          throw new Error('Open a workspace before retaining molecular analysis.');
        const references = await platform().molecularData.retain({
          workspaceScope,
          dataset,
          mapping,
        });
        if (!current())
          throw new Error('The molecular data changed before its variation could be applied.');
        const measurement = inspectionMeasurementForLayer(dataset, layer);
        const next = molecularDataViewSchema.parse({
          ...data,
          baseScene,
          layers: [...data.layers.filter((item) => item.id !== layer.id), layer],
          activeLayerId: layer.id,
          retained: [
            ...(data.retained ?? []).filter((item) => item.mappingRevision !== mapping.revision),
            {
              dataRevision: dataset.revision,
              mappingRevision: mapping.revision,
              ...references,
            },
          ],
        });
        const intent = useStructure3dStore.getState().nextDataApplyIntent(before.registrationId);
        await applyMolViewSpecScene(
          active.plugin,
          scene,
          () => {
            nativeApplied = true;
            const found = findRegisteredStructure(target);
            if (!found || found.viewerId !== before.viewerId || !current())
              throw new MolViewSpecSceneError(
                'VIEW_CHANGED',
                'The molecular view changed before the data display could be retained.',
                'unknown'
              );
            persistMolecularDataTarget(target, {
              ...found.entry.data,
              molecularData: next,
              molViewSpec: getMolViewSpecScene(active.plugin).scene,
              ...(measurement
                ? {
                    measurements: found.entry.data.measurements?.some(
                      (item) => item.id === measurement.id
                    )
                      ? found.entry.data.measurements.map((item) =>
                          item.id === measurement.id ? measurement : item
                        )
                      : [...(found.entry.data.measurements ?? []), measurement],
                    activeMeasurementId: measurement.id,
                  }
                : { activeMeasurementId: undefined }),
            });
          },
          {
            appearanceOnly: true,
            isCurrent: () =>
              current() &&
              useStructure3dStore.getState().dataApplyIntents[before.registrationId] === intent,
          }
        );
        return toolSuccess({
          structureViewId: before.structureViewId,
          rendered: true,
          datasetId: dataset.id,
          dataRevision: dataset.revision,
          mappingRevision: mapping.revision,
          activeLayer: layer,
          mappedRows: resolution.mappedRows,
          ...visibility,
          unresolved: resolution.unresolved,
          cameraChanged:
            cameraBefore !== JSON.stringify(active.plugin.canvas3d?.camera.getSnapshot()),
        });
      },
      { readOnly: input.operation === 'inspect', signal: context.abortSignal }
    );
  } catch (error) {
    return sceneToolFailure(error, nativeApplied);
  }
}
