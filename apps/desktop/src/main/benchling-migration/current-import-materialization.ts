import type Database from 'better-sqlite3';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { groupBy } from '../../shared/workspace-package-folders';
import type { MigrationRun, SourceObject } from '../../shared/benchling-migration';
import { inspectBenchlingMigrationActionJournal } from './action-journal';
import type { MigrationStore } from './store';
import { scientificSourceObjectSha256 } from './recovered-source-object';
import { collectionDestinationId } from './collection-projection';
import { scopedProjectionId } from '../../shared/workspace-scoped-identity';
import { readNativeSourceFolderMemberships } from './native-source-memberships';

export async function readCurrentImportMaterialization(input: {
  db?: Database.Database;
  run: MigrationRun;
  store: MigrationStore;
  actionId?: string;
  sources: readonly SourceObject[];
  mapSource?: (source: SourceObject) => SourceObject;
}) {
  const historicalHeads = input.store.listProjectionReceipts(input.run.id);
  const captures = input.store.listLinkedItemRecoveryCaptures(input.run.id);
  const incomingCaptures = captures.filter((capture) => capture.attemptId === input.actionId);
  const incomingBySource = groupBy(incomingCaptures, (capture) => capture.sourceObjectId);
  const completedAttemptIds = new Set(
    input.store
      .listLinkedItemRecoveryAttempts(input.run.id)
      .filter((attempt) => attempt.state === 'completed')
      .map((attempt) => attempt.id)
  );
  const installedSourceIds = new Set([
    ...(input.store.getSourceSnapshot(input.run.id)?.initialSourceObjectIds ?? []),
    ...captures
      .filter((capture) => completedAttemptIds.has(capture.attemptId))
      .map((capture) => capture.sourceObjectId),
  ]);
  const receiptBySource = new Map(
    historicalHeads.map((receipt) => [receipt.sourceObjectId, receipt])
  );
  const uninstalledCapturedIds = new Set(
    captures
      .map((capture) => capture.sourceObjectId)
      .filter(
        (id) => !incomingBySource.has(id) && !installedSourceIds.has(id) && !receiptBySource.has(id)
      )
  );
  const history = {
    receipts: historicalHeads,
    installedSourceIds,
    uninstalledCapturedSourceIds: uninstalledCapturedIds,
  };
  if (!input.db || !input.run.workspaceDbId)
    return {
      sources: input.sources.filter((source) => !uninstalledCapturedIds.has(source.id)),
      ...history,
      selectedFolderIds: new Set<string>(),
      materializedSourceIds: new Set<string>(),
      nativeMembershipAuthority: undefined,
    };
  const currentAttempt = input.actionId
    ? input.store.getLinkedItemRecoveryAttempt(input.run.id, input.actionId)
    : null;
  const currentArtifactIds = new Set(currentAttempt?.artifactIds ?? []);
  const hierarchyHistory = input.store.listWorkspaceAppendHierarchyCaptures(input.run.id);
  const sourcesById = groupBy(input.sources, (source) => source.id);
  type Folders = {
    historical: Set<string>;
    incoming: Set<string>;
    capturedNative: ReturnType<typeof readNativeSourceFolderMemberships>;
  };
  const foldersBySource = new Map<string, Folders>();
  function foldersFor(id: string): Folders {
    let folders = foldersBySource.get(id);
    if (!folders) {
      folders = { historical: new Set(), incoming: new Set(), capturedNative: [] };
      foldersBySource.set(id, folders);
    }
    return folders;
  }
  const incomingFolderIds = new Set<string>();
  for (const capture of hierarchyHistory) {
    const incoming = currentArtifactIds.has(capture.artifactId);
    if (incoming) {
      incomingFolderIds.add(collectionDestinationId(capture.destinationRootSourceId));
      for (const folder of capture.folders)
        incomingFolderIds.add(collectionDestinationId(folder.sourceId));
    }
    for (const { sourceObjectId, folderSourceId } of capture.memberships) {
      const folders = foldersFor(sourceObjectId);
      folders.historical.add(folderSourceId);
      if (incoming) folders.incoming.add(folderSourceId);
    }
  }
  for (const capture of captures) {
    const folders = foldersFor(capture.sourceObjectId);
    for (const membership of capture.sourceFolderMemberships ?? [])
      folders.capturedNative.push(membership);
    if (capture.attemptId !== input.actionId) continue;
    const source = sourcesById.get(capture.sourceObjectId)?.[0];
    for (const membership of capture.sourceFolderMemberships ??
      (source ? readNativeSourceFolderMemberships(source, input.run.id) : []))
      folders.incoming.add(membership.sourceFolderId);
  }
  const liveMemberships = new Set(
    input.db
      .prepare(
        `SELECT link.source_entity_id,link.target_entity_id FROM catalog_entity_links AS link
         JOIN catalog_entities AS source ON source.id=link.source_entity_id
         JOIN catalog_entities AS target ON target.id=link.target_entity_id
         WHERE link.relation='contains' AND source.type='folder'
           AND source.workspace_id=? AND target.workspace_id=?`
      )
      .all(input.run.workspaceDbId, input.run.workspaceDbId)
      .map((row) => {
        const link = z
          .object({ source_entity_id: z.string(), target_entity_id: z.string() })
          .parse(row);
        return JSON.stringify([link.source_entity_id, link.target_entity_id]);
      })
  );
  if (input.actionId) {
    const journal = await inspectBenchlingMigrationActionJournal(
      input.run.workspacePath,
      input.actionId
    );
    for (const allocation of journal?.allocations ?? []) {
      if (allocation.installState === 'reserved' || allocation.installState === 'staged') continue;
      const receipt = receiptBySource.get(allocation.sourceObjectId);
      if (!receipt || receipt.destinationObjectId !== allocation.destinationEntityId) continue;
      const captured = incomingBySource.get(receipt.sourceObjectId)?.[0];
      const pinned = captured
        ? input.store.getProjectionReceiptSource(input.run.id, receipt.id)
        : null;
      if (
        !captured ||
        !pinned ||
        scientificSourceObjectSha256(pinned) !== captured.sourceScientificContentSha256
      )
        continue;
      if (!isDeepStrictEqual(receipt.destination, allocation.destination))
        throw new Error('Current import installation receipt changed.');
    }
  }
  const sources: SourceObject[] = [];
  const liveEntityIds = new Set(
    input.db
      .prepare("SELECT id FROM catalog_entities WHERE workspace_id=? AND status='active'")
      .all(input.run.workspaceDbId)
      .map((row) => z.object({ id: z.string() }).parse(row).id)
  );
  const scoped = (id: string) =>
    scopedProjectionId(input.run.projectionScopeId ?? input.run.workspaceId, id);
  const materializedSourceIds = new Set(
    historicalHeads
      .filter((receipt) => liveEntityIds.has(scoped(receipt.destinationObjectId)))
      .map((receipt) => receipt.sourceObjectId)
  );
  for (const source of input.sources) {
    if (uninstalledCapturedIds.has(source.id)) continue;
    const receipt = receiptBySource.get(source.id);
    if (!receipt || incomingBySource.has(source.id)) {
      sources.push(source);
      continue;
    }
    const snapshot = input.store.getProjectionReceiptSource(input.run.id, receipt.id);
    if (!snapshot) throw new Error('Current import source snapshot is unavailable.');
    sources.push(input.mapSource ? input.mapSource(snapshot) : snapshot);
  }
  const publishedNativeWorkspace =
    input.run.state === 'unlocked' &&
    (input.run.externalZipSource || input.run.baseline?.kind === 'adopted_workspace');
  const currentSources = sources.map((source) => {
    const destinationId = receiptBySource.get(source.id)?.destinationObjectId;
    const latest = sourcesById.get(source.id)?.at(-1);
    const folders = foldersBySource.get(source.id);
    const nativeMemberships = new Map(
      [
        ...readNativeSourceFolderMemberships(source, input.run.id),
        ...(latest && latest !== source
          ? readNativeSourceFolderMemberships(latest, input.run.id)
          : []),
        ...(folders?.capturedNative ?? []),
      ].map((membership) => [membership.sourceFolderId, membership])
    );
    const candidates = new Set([
      ...source.memberships,
      ...(latest?.memberships ?? []),
      ...(folders?.historical ?? []),
      ...nativeMemberships.keys(),
    ]);
    const authored = new Set(source.memberships);
    const memberships = new Set(folders?.incoming);
    for (const folder of candidates) {
      const id = collectionDestinationId(folder);
      const linked =
        destinationId !== undefined &&
        liveMemberships.has(JSON.stringify([scoped(id), scoped(destinationId)]));
      if (linked || (!publishedNativeWorkspace && authored.has(folder))) memberships.add(folder);
    }
    const metadataMemberships = [...nativeMemberships.values()].filter((membership) =>
      memberships.has(membership.sourceFolderId)
    );
    const appendMetadata = source.metadata?.workspaceAppend;
    return {
      ...source,
      memberships: [...memberships].sort(),
      ...(nativeMemberships.size
        ? {
            metadata: {
              ...source.metadata,
              workspaceAppend: {
                ...(appendMetadata &&
                typeof appendMetadata === 'object' &&
                !Array.isArray(appendMetadata)
                  ? appendMetadata
                  : {}),
                sourceFolderMemberships: metadataMemberships,
              },
            },
          }
        : {}),
    };
  });
  return {
    sources: currentSources,
    ...history,
    materializedSourceIds,
    selectedFolderIds: incomingFolderIds,
    nativeMembershipAuthority: currentSources.map((source) => ({
      sourceObjectId: source.id,
      folderSourceIds: source.memberships,
    })),
  };
}
