import { resolveTrackViewFile } from './track-view-file';
import { createHash, randomUUID } from 'node:crypto';
import { access, readdir, readFile, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { JSONContent } from '@tiptap/core';
import type Database from 'better-sqlite3';
import {
  NOTEBOOK_PACKAGE_SCHEMA,
  isNotebookPackageMetaPath,
  notebookPackagePaths,
  notebookPackageRootForMetaPath,
  parseNotebookPackageDocument,
} from '../db/notebook-package';
import { readNotebookProjectionSource } from '../db/notebook-projection-source';
import {
  fromPackageRelative,
  isSequencePackageMetaPath,
  parseSequencePackageDocument,
  sequencePackageMetaPaths,
  sequencePackageRootForMetaPath,
  type SequencePackageDocument,
} from '../db/sequence-package';
import { readSequenceProductSummary } from '../db/entity-substrate/sequence-product-summary-runtime';
import {
  isLegacyAcceptedPlasmidPackage,
  legacyAcceptedPlasmidProjectionId,
  matchesLegacyAcceptedPlasmidProjection,
  needsLegacyAcceptedPlasmidReconstruction,
} from '../shared/legacy-accepted-plasmid-reconstruction';
import { PAGE_LOCATOR_PREFIX } from '../shared/catalog-projection-refs';
import { contentFingerprint } from '../shared/content-fingerprint';
import { isDeveloperImportSourcePath } from '../shared/developer-import-sources';
import {
  ENTITY_ARTIFACT_CURRENT_SCHEMA,
  isEntityArtifactPath,
  parseEntityArtifact,
  type EntityArtifactV2,
} from '../shared/entity-artifact';
import { entityArtifactProjectionFingerprint } from '../shared/entity-artifact-projection';
import type { EntityProjectionSourceKey } from '../shared/entity-projection-source';
import type {
  WorkspaceEntityConflictReason,
  WorkspaceEntityReconcileRequest,
  WorkspaceEntityReconcileResponse,
} from '../shared/ipc/entity-reconcile.contract';
import {
  MANAGED_SEQUENCE_DOCUMENT_FIELD,
  readManagedSequenceDocumentRef,
} from '../shared/managed-sequence-document';
import {
  MANAGED_SEQUENCE_PROJECTION_VERSION,
  MANAGED_SEQUENCE_PROJECTION_VERSION_FIELD,
  managedSequenceProjectionVersionForExistingRecord,
  projectManagedSequenceRegistry,
  semanticManagedSequenceProjectionFields,
} from '../shared/managed-sequence-registry-projection';
import {
  MOLECULAR_DOCUMENT_FILE_KIND,
  MOLECULAR_DOCUMENT_SCHEMA,
  MOLECULAR_DOCUMENT_SUFFIX,
  parseMolecularDocument,
  serializeMolecularDocument,
  validateMolecularDocumentCoordinates,
} from '../shared/molecular-document';
import { molecularDocumentProjectionFields } from '../shared/molecular-document-projection';
import { notebookProjectionFingerprint } from '../shared/notebook-projection';
import {
  TRACK_VIEW_SUFFIX,
  serializeTrackViewDocument,
  hasNewerTrackViewProjection,
} from '../shared/track-view';
import {
  trackViewProjectionFields,
  trackViewProjectionOwnership,
  trackViewTrackCount,
} from '../shared/track-view-projection';
import { scopedProjectionId, workspaceScopeKey } from '../shared/workspace-scoped-identity';
import { registerCatalogEntityInDb } from './catalog-entity-registration';
import { bindCatalogEntityFileInDb } from './catalog-file-binding';
import { writeEntityProjectionReceiptInDb } from './entity-projection-receipt-store';
import { reconstructLegacyAcceptedPlasmidInMain } from './legacy-accepted-plasmid-reconstruction';
import { upgradeLegacyRegistryArtifactInMain } from './legacy-registry-artifact-upgrade';
import { assertLimsSafetyNotQuarantined } from './lims-safety-quarantine';
import { seedLimsBuiltinsInDb, updateLimsEntityInsideTx } from './lims-engine-core';
import {
  archiveLimsEntityInDb,
  getLimsRegistryPreviewInDb,
  queryLimsEntitiesInDb,
  registerLimsEntityInDb,
  repairLimsEntityProjectionFromAuditInDb,
  restoreLimsEntityInDb,
  updateLimsEntityInDb,
} from './lims';
import { reconcileMolecularDocumentSourceLinksInMain } from './molecular-document-projection-authority';
import { replaceNotebookReferenceProjectionInDb } from './notebook-reference-projection';
import { assertOrgRegistryRecordMutationAccount } from './org-registry-record-sync';
import { developerImportSourceRootsInDb } from './registry-source-eligibility';

const EXCLUDED_DIRS = new Set(['.git', 'node_modules']);
const MAX_DEPTH = 40;
const MAX_DIRS = 5000;
const NOTEBOOK_META_REL = '.forge/notebook.json';
const TRACK_VIEW_REGISTRY_KIND = 'track-view';

interface WorkspaceOwner {
  id: number | null;
  scope: string | null;
}

interface ProjectionState {
  fingerprint: string;
  eventSeq?: number;
  sourceBindingMatches?: boolean;
}

type EntityAdapterKind =
  | 'notebook'
  | 'lims-entity'
  | 'sequence'
  | 'track-view'
  | 'molecular-document';

const nodeNotebookFs = {
  exists: async (target: string): Promise<boolean> => {
    try {
      await access(target);
      return true;
    } catch {
      return false;
    }
  },
  readTextFile: (target: string): Promise<string> => readFile(target, 'utf8'),
};

function normalizePath(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+$/, '');
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, child]) => [key, canonicalValue(child)])
  );
}

function sequenceEntityFingerprint(entity: {
  kind: string;
  name: string;
  fields: Record<string, unknown>;
  registrationStatus: string;
  domainStatus: string | null;
}): string {
  return contentFingerprint(
    JSON.stringify(
      canonicalValue({
        kind: entity.kind,
        name: entity.name,
        fields: semanticManagedSequenceProjectionFields(entity.fields),
        registrationStatus: entity.registrationStatus,
        domainStatus: entity.domainStatus,
      })
    )
  );
}

function detectAdapterKind(path: string): EntityAdapterKind | null {
  if (isNotebookPackageMetaPath(path) || path.toLowerCase().endsWith('.wpnote.json')) {
    return 'notebook';
  }
  if (isSequencePackageMetaPath(path)) return 'sequence';
  if (isEntityArtifactPath(path)) return 'lims-entity';
  if (path.endsWith(TRACK_VIEW_SUFFIX)) return 'track-view';
  if (path.toLowerCase().endsWith(MOLECULAR_DOCUMENT_SUFFIX)) return 'molecular-document';
  return null;
}

function buildSourceKey(
  adapterKind: EntityAdapterKind,
  entityId: string,
  path: string,
  workspaceRoot: string,
  owner: WorkspaceOwner,
  projectionVersion = 1
): EntityProjectionSourceKey {
  const normalizedPath = normalizePath(path);
  const root = normalizePath(workspaceRoot);
  return {
    adapterKind,
    entityId,
    workspaceKey: owner.scope
      ? `scope:${owner.scope}`
      : owner.id != null
        ? `workspace:${owner.id}`
        : `root:${root}`,
    relativePath: normalizedPath.startsWith(`${root}/`)
      ? normalizedPath.slice(root.length + 1)
      : normalizedPath,
    projectionVersion,
  };
}

function readSynchronizedBase(db: Database.Database, key: EntityProjectionSourceKey): string | null {
  const row = db
    .prepare(
      `SELECT synchronized_fingerprint FROM entity_projection_sources
       WHERE adapter_kind = ? AND entity_id = ? AND workspace_key = ?
         AND relative_path = ? AND projection_version = ?`
    )
    .get(
      key.adapterKind,
      key.entityId,
      key.workspaceKey,
      key.relativePath,
      key.projectionVersion
    ) as { synchronized_fingerprint: string } | undefined;
  return row?.synchronized_fingerprint ?? null;
}

function decideSyncAction(
  db: Database.Database,
  key: EntityProjectionSourceKey,
  projection: ProjectionState | null,
  fileFingerprint: string
):
  | { action: 'write'; outcome: 'created' | 'updated-from-file' }
  | { action: 'in-sync' }
  | { action: 'conflict'; reason: WorkspaceEntityConflictReason } {
  if (!projection) return { action: 'write', outcome: 'created' };
  if (projection.sourceBindingMatches === false) {
    return { action: 'write', outcome: 'updated-from-file' };
  }
  if (projection.fingerprint === fileFingerprint) {
    return { action: 'in-sync' };
  }
  const base = readSynchronizedBase(db, key);
  if (base === projection.fingerprint) {
    return { action: 'write', outcome: 'updated-from-file' };
  }
  return {
    action: 'conflict',
    reason:
      base === null
        ? 'unknown-base'
        : base === fileFingerprint
          ? 'projection-only'
          : 'both-changed',
  };
}

function resolveWorkspaceOwner(db: Database.Database, workspaceRoot: string): WorkspaceOwner {
  const row = db
    .prepare(
      'SELECT id, repo_uuid FROM workspaces WHERE path = ? AND archived_at IS NULL AND trashed_at IS NULL'
    )
    .get(workspaceRoot) as { id: number; repo_uuid: string | null } | undefined;
  if (!row) return { id: null, scope: null };
  return { id: row.id, scope: workspaceScopeKey(row.repo_uuid, row.id) };
}

function ensureNotebookRegisteredInLimsInTx(
  db: Database.Database,
  input: {
    id: string;
    name: string;
    packagePath: string;
    workspaceId: number | null;
  }
): void {
  if (isDeveloperImportSourcePath(input.packagePath, developerImportSourceRootsInDb(db))) return;
  const [entity] = queryLimsEntitiesInDb(db, {
    id: input.id,
    includeArchived: true,
    limit: 1,
  });
  if (entity) {
    if (entity.kind !== 'notebook') {
      throw new Error(`Notebook Registry identity belongs to another kind: ${input.id}`);
    }
    if (
      entity.name === input.name &&
      entity.fields.packagePath === input.packagePath &&
      entity.workspaceId === input.workspaceId
    ) {
      return;
    }
    updateLimsEntityInDb(db, {
      id: input.id,
      name: input.name,
      fields: { packagePath: input.packagePath },
      workspaceId: input.workspaceId,
      actor: 'workspace-reconcile',
      expectedEventSeq: entity.eventSeq ?? undefined,
    });
    return;
  }
  registerLimsEntityInDb(db, {
    id: input.id,
    kind: 'notebook',
    name: input.name,
    fields: { packagePath: input.packagePath },
    workspaceId: input.workspaceId,
    registrationStatus: 'registered',
  });
}

function readNotebookProjectionInDb(db: Database.Database, id: string): ProjectionState | null {
  const row = db.prepare('SELECT title, content, updated_at FROM pages WHERE id = ?').get(id) as
    | { title: string; content: string; updated_at: number }
    | undefined;
  if (!row) return null;
  return {
    fingerprint: notebookProjectionFingerprint(row.title, row.content),
  };
}

async function reconcileNotebookFile(
  db: Database.Database,
  path: string,
  workspaceRoot: string,
  owner: WorkspaceOwner,
  result: WorkspaceEntityReconcileResponse,
  updatedNotebooks: string[],
  runDatabase: <T>(work: () => T) => T
): Promise<void> {
  const bytes = await readFile(path, 'utf8');
  const fileStat = await stat(path);
  let doc: ReturnType<typeof parseNotebookPackageDocument>;
  let mtimeMs = fileStat.mtimeMs;
  if (isNotebookPackageMetaPath(path)) {
    const source = await readNotebookProjectionSource(nodeNotebookFs, path);
    doc = source.document;
    const packageRoot = notebookPackageRootForMetaPath(path);
    if (packageRoot) {
      try {
        const mdPath = notebookPackagePaths(packageRoot).markdownPath;
        const mdStat = await stat(mdPath);
        mtimeMs = Math.max(mtimeMs, mdStat.mtimeMs);
      } catch {}
    }
  } else {
    doc = parseNotebookPackageDocument(bytes);
  }

  const id = scopedProjectionId(owner.scope, doc.id);
  const fileFingerprint = notebookProjectionFingerprint(doc.title, doc.content);
  const sourceKey = buildSourceKey('notebook', id, path, workspaceRoot, owner, 1);
  const packagePath = isNotebookPackageMetaPath(path)
    ? (notebookPackageRootForMetaPath(path) ?? dirname(dirname(path)))
    : path;

  const outcome = runDatabase(() =>
    db.transaction(() => {
      const locator = `${PAGE_LOCATOR_PREFIX}${id}`;
      const previous = db
        .prepare('SELECT locator, metadata FROM catalog_entities WHERE id = ?')
        .get(id) as { locator: string; metadata: string | null } | undefined;
      const metadata = previous?.metadata
        ? JSON.parse(previous.metadata)
        : { schema: NOTEBOOK_PACKAGE_SCHEMA };
      if (
        previous?.locator === `entity://notebook/${id}` &&
        metadata?.schema === NOTEBOOK_PACKAGE_SCHEMA &&
        readSynchronizedBase(db, sourceKey) !== null
      ) {
        db.prepare(
          `UPDATE catalog_entities SET locator = @locator, storage_type = 'database'
           WHERE id = @id AND type = 'notebook' AND workspace_id IS @workspaceId
             AND storage_type = 'file' AND locator = @previousLocator
             AND (@workspaceId IS NULL OR EXISTS (SELECT 1 FROM catalog_entity_files
               WHERE entity_id = @id AND workspace_id = @workspaceId AND path = @packagePath
                 AND file_kind = 'waypoint-notebook' AND status = 'current'))
             AND NOT EXISTS (SELECT 1 FROM catalog_entities WHERE locator = @locator)`
        ).run({
          id,
          locator,
          previousLocator: previous.locator,
          workspaceId: owner.id,
          packagePath,
        });
      }
      const existingCatalog = registerCatalogEntityInDb(db, {
        id,
        type: 'notebook',
        name: doc.title,
        locator,
        storageType: 'database',
        workspaceRoot: owner.id != null ? workspaceRoot : null,
        metadata,
      });
      if (owner.id != null) {
        bindCatalogEntityFileInDb(db, {
          entityId: id,
          path: packagePath,
          fileKind: 'waypoint-notebook',
          workspaceRoot,
          modifiedAt: Math.round(mtimeMs),
          status: 'current',
        });
      }

      const projection = readNotebookProjectionInDb(db, id);
      const decision = decideSyncAction(db, sourceKey, projection, fileFingerprint);
      if (decision.action === 'in-sync') {
        writeEntityProjectionReceiptInDb(db, sourceKey, fileFingerprint);
        return { outcome: 'in-sync' as const, catalogName: existingCatalog.name };
      }
      if (decision.action === 'conflict') {
        return {
          outcome: 'conflict' as const,
          reason: decision.reason,
          catalogName: existingCatalog.name,
        };
      }

      const now = Date.now();
      const contentJson = JSON.stringify(doc.content);
      const existingPage = db.prepare('SELECT id FROM pages WHERE id = ?').get(id);
      if (existingPage) {
        db.prepare('UPDATE pages SET title = ?, content = ?, updated_at = ? WHERE id = ?').run(
          doc.title,
          contentJson,
          now,
          id
        );
      } else {
        db.prepare(
          'INSERT INTO pages (id, title, content, date, created_at, updated_at) VALUES (?, ?, ?, NULL, ?, ?)'
        ).run(id, doc.title, contentJson, now, now);
      }
      replaceNotebookReferenceProjectionInDb(db, {
        documentId: id,
        sourceFingerprint: fileFingerprint,
        content: doc.content as JSONContent,
      });
      writeEntityProjectionReceiptInDb(db, sourceKey, fileFingerprint);
      return { outcome: decision.outcome, catalogName: existingCatalog.name };
    })()
  );

  if (outcome.outcome === 'created' || outcome.outcome === 'updated-from-file') {
    result.reconciled += 1;
    updatedNotebooks.push(id);
  } else if (outcome.outcome === 'conflict') {
    result.conflicts += 1;
    (result.conflictDetails ??= []).push({ id, path, reason: outcome.reason });
  }

  try {
    runDatabase(() =>
      db.transaction(() => {
        ensureNotebookRegisteredInLimsInTx(db, {
          id,
          name: outcome.catalogName || doc.title || 'Untitled',
          packagePath,
          workspaceId: owner.id,
        });
      })()
    );
  } catch (error) {
    result.errors.push({
      path,
      message: `lims: ${error instanceof Error ? error.message : String(error)}`,
    });
  }
}

async function reconcileSequencePackageFile(
  db: Database.Database,
  path: string,
  workspaceRoot: string,
  owner: WorkspaceOwner,
  result: WorkspaceEntityReconcileResponse,
  runDatabase: <T>(work: () => T) => T
): Promise<void> {
  if (owner.id == null) {
    throw new Error('A file-authoritative sequence projection requires a project owner.');
  }
  let bytes = await readFile(path, 'utf8');
  let document: SequencePackageDocument = parseSequencePackageDocument(bytes);
  const packageRoot = sequencePackageRootForMetaPath(path);
  if (!packageRoot) {
    throw new Error(`Cannot derive sequence package root from metadata path: ${path}`);
  }
  const productPath = fromPackageRelative(document.product.file, packageRoot);
  const productContent = await readFile(productPath, 'utf8');
  const productSummary = await readSequenceProductSummary(productContent);

  const id = document.id;
  const sourceKey = buildSourceKey('sequence', id, path, workspaceRoot, owner, 2);

  const [existing] = runDatabase(() =>
    queryLimsEntitiesInDb(db, { id, includeArchived: true, limit: 1 })
  );
  const legacyId = isLegacyAcceptedPlasmidPackage(document)
    ? legacyAcceptedPlasmidProjectionId(document)
    : null;
  const [legacyCandidate] = legacyId
    ? runDatabase(() =>
        queryLimsEntitiesInDb(db, { id: legacyId, includeArchived: true, limit: 1 })
      )
    : [];
  const legacy =
    legacyCandidate &&
    matchesLegacyAcceptedPlasmidProjection(document, packageRoot, legacyCandidate)
      ? legacyCandidate
      : null;
  const authoritySource = legacy ?? existing;
  if (authoritySource && needsLegacyAcceptedPlasmidReconstruction(document, authoritySource)) {
    const sha256 = (content: string) => createHash('sha256').update(content, 'utf8').digest('hex');
    const reconstruction = await reconstructLegacyAcceptedPlasmidInMain({
      db,
      runDatabase,
      input: {
        workspaceId: owner.id,
        packageId: id,
        metadataPath: path,
        expectedMetadataSha256: sha256(bytes),
        expectedProductSha256: sha256(productContent),
      },
    });
    if (reconstruction.kind === 'published') {
      const adoptedBytes = await readFile(path, 'utf8');
      if (sha256(adoptedBytes) !== reconstruction.metadataSha256)
        throw new Error('The reconstructed Plasmid source changed before its Registry projection.');
      const adopted = parseSequencePackageDocument(adoptedBytes);
      if (adopted.id !== id || adopted.product.file !== document.product.file)
        throw new Error(
          'The reconstructed Plasmid no longer matches its checked package identity.'
        );
      bytes = adoptedBytes;
      document = adopted;
    }
  }
  const projectionVersion = managedSequenceProjectionVersionForExistingRecord(
    authoritySource?.fields ?? {}
  );
  const projected = await projectManagedSequenceRegistry(
    document,
    productSummary,
    projectionVersion,
    bytes
  );
  const fileFingerprint = contentFingerprint(
    JSON.stringify(
      canonicalValue({
        kind: projected.kind,
        name: projected.name,
        fields: projected.fields,
        registrationStatus: projected.registrationStatus,
        domainStatus: projected.domainStatus,
      })
    )
  );

  const outcome = runDatabase(() =>
    db.transaction(() => {
      const [current] = queryLimsEntitiesInDb(db, { id, includeArchived: true, limit: 1 });
      let projection: ProjectionState | null = null;
      if (current && !current.tombstone) {
        const managedDocument = readManagedSequenceDocumentRef(
          current.fields[MANAGED_SEQUENCE_DOCUMENT_FIELD]
        );
        projection = {
          fingerprint: sequenceEntityFingerprint(current),
          sourceBindingMatches:
            current.workspaceId === owner.id &&
            managedDocument?.packageId === id &&
            managedDocument.packageRoot === packageRoot &&
            (current.fields[MANAGED_SEQUENCE_PROJECTION_VERSION_FIELD] === 2 ||
              current.fields[MANAGED_SEQUENCE_PROJECTION_VERSION_FIELD] ===
                MANAGED_SEQUENCE_PROJECTION_VERSION),
        };
      }

      const decision = decideSyncAction(db, sourceKey, projection, fileFingerprint);
      if (decision.action === 'in-sync') {
        writeEntityProjectionReceiptInDb(db, sourceKey, fileFingerprint);
        return { outcome: 'in-sync' as const };
      }
      if (decision.action === 'conflict') {
        return { outcome: 'conflict' as const, reason: decision.reason };
      }

      const fields = {
        ...projected.fields,
        [MANAGED_SEQUENCE_DOCUMENT_FIELD]: {
          kind: 'managed-sequence',
          packageId: id,
          packageRoot,
        },
      };
      if (!current) {
        registerLimsEntityInDb(db, {
          ...projected,
          id,
          fields,
          schemaRevisionId: projected.schemaRevisionId,
          schemaSnapshot: projected.schemaSnapshot,
          registrationStatus: projected.registrationStatus,
          domainStatus: projected.domainStatus,
          workspaceId: owner.id,
          actor: 'workspace-reconcile',
        });
      } else {
        seedLimsBuiltinsInDb(db);
        assertOrgRegistryRecordMutationAccount(db, { entityId: id, accountId: null });
        updateLimsEntityInsideTx(db, {
          id,
          name: projected.name,
          fields,
          replaceFields: true,
          projectionSchema: {
            kind: projected.kind,
            schemaRevisionId: projected.schemaRevisionId,
            schemaSnapshot: projected.schemaSnapshot,
          },
          registrationStatus: projected.registrationStatus,
          domainStatus: projected.domainStatus,
          workspaceId: owner.id,
          actor: 'workspace-reconcile',
        });
        if (current.tombstone && !document.entity.lifecycle?.archived) {
          restoreLimsEntityInDb(db, { id, actor: 'workspace-reconcile' });
        }
      }
      writeEntityProjectionReceiptInDb(db, sourceKey, fileFingerprint);
      return { outcome: decision.outcome };
    })()
  );

  if (outcome.outcome === 'created' || outcome.outcome === 'updated-from-file') {
    result.reconciled += 1;
  } else if (outcome.outcome === 'conflict') {
    result.conflicts += 1;
    (result.conflictDetails ??= []).push({ id, path, reason: outcome.reason });
  }
}

async function reconcileLimsArtifactFile(
  db: Database.Database,
  path: string,
  workspaceRoot: string,
  owner: WorkspaceOwner,
  result: WorkspaceEntityReconcileResponse,
  runDatabase: <T>(work: () => T) => T
): Promise<void> {
  const workspaceId = owner.id;
  if (workspaceId == null) {
    throw new Error('A file-authoritative Registry projection requires a project owner.');
  }
  const bytes = await readFile(path);
  const parsed = parseEntityArtifact(bytes.toString('utf8'));
  let doc: EntityArtifactV2;
  if (parsed.schema === ENTITY_ARTIFACT_CURRENT_SCHEMA) {
    doc = parsed;
  } else {
    const resolved = runDatabase(() => {
      let [existing] = queryLimsEntitiesInDb(db, {
        id: parsed.id,
        includeArchived: true,
        limit: 1,
      });
      if (!existing && repairLimsEntityProjectionFromAuditInDb(db, parsed.id)) {
        [existing] = queryLimsEntitiesInDb(db, {
          id: parsed.id,
          includeArchived: true,
          limit: 1,
        });
      }
      const preview = existing ? getLimsRegistryPreviewInDb(db, { entityId: parsed.id }) : null;
      return { existing, preview };
    });
    if (!resolved.preview || !resolved.existing || resolved.existing.kind !== parsed.kind) {
      throw new Error(
        'Legacy Registry record has no authoritative frozen schema revision. Restore its verified history or explicitly supply the reviewed definition before importing it.'
      );
    }
    doc = {
      ...parsed,
      schema: ENTITY_ARTIFACT_CURRENT_SCHEMA,
      schemaRevisionId: resolved.preview.schemaSnapshot.schemaRevisionId,
      schemaSnapshot: resolved.preview.schemaSnapshot,
      archived: resolved.preview.entity.tombstone,
    };
  }

  const id = doc.id;
  const fileFingerprint = entityArtifactProjectionFingerprint(doc);
  const sourceKey = buildSourceKey('lims-entity', id, path, workspaceRoot, owner, 1);

  const outcome = runDatabase(() =>
    db.transaction(() => {
      let [existing] = queryLimsEntitiesInDb(db, { id, includeArchived: true, limit: 1 });
      if (!existing && repairLimsEntityProjectionFromAuditInDb(db, id)) {
        [existing] = queryLimsEntitiesInDb(db, { id, includeArchived: true, limit: 1 });
      }
      const projection: ProjectionState | null = existing
        ? {
            fingerprint: entityArtifactProjectionFingerprint({
              ...existing,
              archived: existing.tombstone,
            }),
            eventSeq: existing.eventSeq ?? undefined,
            sourceBindingMatches: existing.workspaceId === owner.id,
          }
        : null;

      const decision = decideSyncAction(db, sourceKey, projection, fileFingerprint);
      if (decision.action === 'in-sync') {
        writeEntityProjectionReceiptInDb(db, sourceKey, fileFingerprint);
        return { outcome: 'in-sync' as const };
      }
      if (decision.action === 'conflict') {
        return { outcome: 'conflict' as const, reason: decision.reason };
      }

      if (!existing) {
        const created = registerLimsEntityInDb(db, {
          id,
          kind: doc.kind,
          schemaRevisionId: doc.schemaRevisionId,
          schemaSnapshot: doc.schemaSnapshot,
          name: doc.name,
          fields: doc.fields,
          registrationStatus: doc.registrationStatus,
          domainStatus: doc.domainStatus,
          workspaceId: owner.id,
          actor: 'workspace-reconcile',
        });
        if (doc.archived) {
          archiveLimsEntityInDb(db, {
            id,
            actor: 'workspace-reconcile',
            expectedEventSeq: created.eventSeq ?? undefined,
            operationId: randomUUID(),
          });
        }
      } else {
        const updated = updateLimsEntityInDb(db, {
          id,
          expectedEventSeq: projection?.eventSeq ?? existing.eventSeq ?? undefined,
          projectionSchema: {
            kind: doc.kind,
            schemaRevisionId: doc.schemaRevisionId,
            schemaSnapshot: doc.schemaSnapshot,
          },
          name: doc.name,
          fields: doc.fields,
          replaceFields: true,
          registrationStatus: doc.registrationStatus,
          domainStatus: doc.domainStatus,
          workspaceId: owner.id,
          actor: 'workspace-reconcile',
        });
        if (updated.tombstone !== doc.archived) {
          const mutate = doc.archived ? archiveLimsEntityInDb : restoreLimsEntityInDb;
          mutate(db, {
            id,
            actor: 'workspace-reconcile',
            expectedEventSeq: updated.eventSeq ?? undefined,
            operationId: randomUUID(),
          });
        }
      }
      writeEntityProjectionReceiptInDb(db, sourceKey, fileFingerprint);
      return { outcome: decision.outcome };
    })()
  );

  if (outcome.outcome === 'created' || outcome.outcome === 'updated-from-file') {
    result.reconciled += 1;
  } else if (outcome.outcome === 'conflict') {
    result.conflicts += 1;
    (result.conflictDetails ??= []).push({ id, path, reason: outcome.reason });
    return;
  }
  if (parsed.schema === ENTITY_ARTIFACT_CURRENT_SCHEMA) return;
  runDatabase(() => assertLimsSafetyNotQuarantined(db));
  await upgradeLegacyRegistryArtifactInMain({
    db,
    runDatabase,
    input: {
      workspaceId,
      workspaceRoot,
      path,
      entityId: id,
      expectedContentHash: createHash('sha256').update(bytes).digest('hex'),
    },
  });
}

async function reconcileTrackViewFile(
  db: Database.Database,
  path: string,
  workspaceRoot: string,
  owner: WorkspaceOwner,
  result: WorkspaceEntityReconcileResponse,
  runDatabase: <T>(work: () => T) => T
): Promise<void> {
  const active = await resolveTrackViewFile(path);
  const document = active.document;
  path = active.path;
  const fileStat = await stat(path);
  const archived = document.state?.archived === true;
  const id = document.id;
  const fileFingerprint = contentFingerprint(serializeTrackViewDocument(document));
  const sourceKey = buildSourceKey('track-view', id, path, workspaceRoot, owner, 1);

  const outcome = runDatabase(() =>
    db.transaction(() => {
      const catalogEntity = db
        .prepare('SELECT id, type, name, workspace_id, metadata, updated_at FROM catalog_entities WHERE id = ?')
        .get(id) as
        | {
            id: string;
            type: string;
            name: string;
            workspace_id: number | null;
            metadata: string | null;
            updated_at: number;
          }
        | undefined;
      const [registryEntity] = queryLimsEntitiesInDb(db, { id, includeArchived: true, limit: 1 });
      let projection: ProjectionState | null = null;
      if (catalogEntity?.type === 'track-view' && registryEntity?.kind === TRACK_VIEW_REGISTRY_KIND) {
        const ownership = trackViewProjectionOwnership(owner.id, registryEntity.workspaceId);
        const metadata = catalogEntity.metadata ? (JSON.parse(catalogEntity.metadata) as Record<string, unknown>) : null;
        if (hasNewerTrackViewProjection(document,metadata?.schema)) return {outcome:'in-sync' as const};
        if (
          metadata &&
          typeof metadata.fingerprint === 'string' &&
          Boolean(registryEntity.tombstone) === archived &&
          registryEntity.name === catalogEntity.name &&
          registryEntity.fields.artifactFingerprint === metadata.fingerprint &&
          registryEntity.fields.referenceAssemblyId === metadata.referenceId &&
          registryEntity.fields.referenceName === metadata.referenceName &&
          registryEntity.fields.trackCount === metadata.trackCount
        ) {
          projection = {
            fingerprint: metadata.fingerprint,
            sourceBindingMatches:
              catalogEntity.workspace_id === ownership.fileWorkspaceId &&
              registryEntity.workspaceId === ownership.registryWorkspaceId,
          };
        }
      }

      const decision = decideSyncAction(db, sourceKey, projection, fileFingerprint);
      if (decision.action === 'in-sync') {
        writeEntityProjectionReceiptInDb(db, sourceKey, fileFingerprint);
        return { outcome: 'in-sync' as const };
      }
      if (decision.action === 'conflict') {
        return { outcome: 'conflict' as const, reason: decision.reason };
      }

      registerCatalogEntityInDb(db, {
        id,
        type: 'track-view',
        name: document.name,
        locator: `entity://track-view/${id}`,
        storageType: 'file',
        workspaceRoot: owner.id != null ? workspaceRoot : null,
        metadata: {
          schema: document.schema, archived,
          ...(document.sequenceView?.alignment && {sessionId:document.sequenceView.alignment.sessionId}),
          referenceId: document.reference.assemblyId,
          referenceName: document.reference.name,
          trackCount: trackViewTrackCount(document),
          fingerprint: fileFingerprint,
        },
      });
      if (owner.id != null) {
        bindCatalogEntityFileInDb(db, {
          entityId: id,
          path,
          fileKind: 'dnaforge-track-view',
          workspaceRoot,
          modifiedAt: Math.round(fileStat.mtimeMs),
          status: 'current',
        });
      }
      const fields = trackViewProjectionFields(document);
      if (!registryEntity) {
        registerLimsEntityInDb(db, {
          id,
          kind: TRACK_VIEW_REGISTRY_KIND,
          name: document.name,
          fields,
          registrationStatus: 'registered',
          domainStatus: null,
          workspaceId: owner.id,
          actor: 'track-view-file',
          createdAt: Math.round(fileStat.mtimeMs),
        });
        if (archived) archiveLimsEntityInDb(db, {id,actor:'track-view-file'});
      } else {
        if (registryEntity.kind !== TRACK_VIEW_REGISTRY_KIND) {
          throw new Error(`Registry entity ${id} is not a Track view.`);
        }
        const ownership = trackViewProjectionOwnership(owner.id, registryEntity.workspaceId);
        updateLimsEntityInDb(db, {
          id,
          name: document.name,
          fields,
          replaceFields: true,
          registrationStatus: 'registered',
          domainStatus: null,
          workspaceId: ownership.registryWorkspaceId,
          actor: 'track-view-file',
        });
        if (Boolean(registryEntity.tombstone) !== archived) {
          (archived ? archiveLimsEntityInDb : restoreLimsEntityInDb)(db,{id,actor:'track-view-file'});
        }
      }
      writeEntityProjectionReceiptInDb(db, sourceKey, fileFingerprint);
      return { outcome: decision.outcome };
    })()
  );

  if (outcome.outcome === 'created' || outcome.outcome === 'updated-from-file') {
    result.reconciled += 1;
  } else if (outcome.outcome === 'conflict') {
    result.conflicts += 1;
    (result.conflictDetails ??= []).push({ id, path, reason: outcome.reason });
  }
}

async function reconcileMolecularDocumentFile(
  db: Database.Database,
  path: string,
  workspaceRoot: string,
  owner: WorkspaceOwner,
  result: WorkspaceEntityReconcileResponse,
  molecularRelationshipPass: Array<{ path: string; entityId: string; documentHash: string }>,
  runDatabase: <T>(work: () => T) => T
): Promise<void> {
  if (!owner.scope) {
    throw new Error('A molecular document projection requires its owning workspace scope.');
  }
  const [bytes, fileStat] = await Promise.all([readFile(path, 'utf8'), stat(path)]);
  const document = parseMolecularDocument(bytes);
  await validateMolecularDocumentCoordinates(document);
  const id = scopedProjectionId(owner.scope, document.id);
  const fields = molecularDocumentProjectionFields(document);
  const fileFingerprint = fields.artifactFingerprint as string;
  const canonicalBytes = serializeMolecularDocument(document);
  const documentHash = sha256Hex(canonicalBytes);
  const sourceKey = buildSourceKey('molecular-document', id, path, workspaceRoot, owner, 1);

  const outcome = runDatabase(() =>
    db.transaction(() => {
      const entity = db
        .prepare('SELECT id, type, name, workspace_id, metadata, updated_at FROM catalog_entities WHERE id = ?')
        .get(id) as
        | {
            id: string;
            type: string;
            name: string;
            workspace_id: number | null;
            metadata: string | null;
            updated_at: number;
          }
        | undefined;
      const binding = db
        .prepare('SELECT entity_id, status FROM catalog_entity_files WHERE path = ?')
        .get(path) as { entity_id: string; status: string } | undefined;
      const [registry] = queryLimsEntitiesInDb(db, { id, includeArchived: true, limit: 1 });
      let projection: ProjectionState | null = null;
      if (entity?.type === 'molecular-document' && registry?.kind === 'molecular-document') {
        try {
          const parsedMetadata = JSON.parse(entity.metadata ?? '{}') as Record<string, unknown>;
          if (
            typeof parsedMetadata.artifactFingerprint === 'string' &&
            !registry.tombstone &&
            entity.name === registry.name &&
            ['artifactFingerprint', 'currentReferenceId', 'revisionCount', 'sourceCount'].every(
              (key) => parsedMetadata[key] === registry.fields[key]
            )
          ) {
            projection = {
              fingerprint: parsedMetadata.artifactFingerprint,
              sourceBindingMatches:
                entity.workspace_id === owner.id &&
                registry.workspaceId === owner.id &&
                binding?.entity_id === id &&
                binding.status === 'current',
            };
          }
        } catch {}
      }

      const decision = decideSyncAction(db, sourceKey, projection, fileFingerprint);
      if (decision.action === 'in-sync') {
        writeEntityProjectionReceiptInDb(db, sourceKey, fileFingerprint);
        return { outcome: 'in-sync' as const };
      }
      if (decision.action === 'conflict') {
        return { outcome: 'conflict' as const, reason: decision.reason };
      }

      registerCatalogEntityInDb(db, {
        id,
        type: 'molecular-document',
        name: document.name,
        locator: `entity://molecular-document/${id}`,
        storageType: 'file',
        workspaceRoot: owner.id != null ? workspaceRoot : null,
        metadata: { schema: MOLECULAR_DOCUMENT_SCHEMA, documentId: document.id, ...fields },
      });
      if (owner.id != null) {
        bindCatalogEntityFileInDb(db, {
          entityId: id,
          path,
          fileKind: MOLECULAR_DOCUMENT_FILE_KIND,
          workspaceRoot,
          contentHash: `sha256:${documentHash}`,
          sizeBytes: Buffer.byteLength(canonicalBytes, 'utf8'),
          modifiedAt: Math.round(fileStat.mtimeMs),
          status: 'current',
        });
      }
      if (registry && registry.kind !== 'molecular-document') {
        throw new Error(`Registry entity ${id} is not a molecular visualization.`);
      }
      if (!registry) {
        registerLimsEntityInDb(db, {
          id,
          kind: 'molecular-document',
          name: document.name,
          fields,
          registrationStatus: 'registered',
          domainStatus: null,
          workspaceId: owner.id,
          actor: 'molecular-document-file',
          createdAt: Math.round(fileStat.mtimeMs),
        });
      } else {
        if (
          registry.name !== document.name ||
          registry.workspaceId !== owner.id ||
          Object.entries(fields).some(([key, value]) => registry.fields[key] !== value)
        ) {
          updateLimsEntityInDb(db, {
            id,
            name: document.name,
            fields,
            replaceFields: true,
            workspaceId: owner.id,
            registrationStatus: 'registered',
            domainStatus: null,
            actor: 'molecular-document-file',
          });
        }
        if (registry.tombstone) {
          restoreLimsEntityInDb(db, { id, actor: 'molecular-document-file' });
        }
      }
      writeEntityProjectionReceiptInDb(db, sourceKey, fileFingerprint);
      return { outcome: decision.outcome };
    })()
  );

  if (outcome.outcome === 'created' || outcome.outcome === 'updated-from-file') {
    result.reconciled += 1;
    molecularRelationshipPass.push({ path, entityId: id, documentHash });
  } else if (outcome.outcome === 'in-sync') {
    molecularRelationshipPass.push({ path, entityId: id, documentHash });
  } else if (outcome.outcome === 'conflict') {
    result.conflicts += 1;
    (result.conflictDetails ??= []).push({ id, path, reason: outcome.reason });
  }
}

export async function reconcileWorkspaceEntitiesInMain(
  db: Database.Database,
  request: WorkspaceEntityReconcileRequest,
  runDatabase: <T>(work: () => T) => T = (work) => work()
): Promise<WorkspaceEntityReconcileResponse> {
  const workspaceRoot = request.workspaceRoot;
  const developerRoots = runDatabase(() => developerImportSourceRootsInDb(db));
  if (isDeveloperImportSourcePath(workspaceRoot, developerRoots)) {
    return { scanned: 0, reconciled: 0, conflicts: 0, errors: [] };
  }

  const acceptedPaths = new Set(request.acceptedPaths ?? []);
  const owner = runDatabase(() => resolveWorkspaceOwner(db, workspaceRoot));
  const result: WorkspaceEntityReconcileResponse = {
    scanned: 0,
    reconciled: 0,
    conflicts: 0,
    errors: [],
  };
  const updatedNotebooks: string[] = [];
  const molecularRelationshipPass: Array<{ path: string; entityId: string; documentHash: string }> =
    [];

  const reconcilePath = async (targetPath: string): Promise<void> => {
    if (acceptedPaths.has(targetPath) || isDeveloperImportSourcePath(targetPath, developerRoots))
      return;
    const kind = detectAdapterKind(targetPath);
    if (!kind) return;
    result.scanned += 1;
    try {
      if (kind === 'notebook') {
        await reconcileNotebookFile(
          db,
          targetPath,
          workspaceRoot,
          owner,
          result,
          updatedNotebooks,
          runDatabase
        );
      } else if (kind === 'sequence') {
        await reconcileSequencePackageFile(
          db,
          targetPath,
          workspaceRoot,
          owner,
          result,
          runDatabase
        );
      } else if (kind === 'lims-entity') {
        await reconcileLimsArtifactFile(
          db,
          targetPath,
          workspaceRoot,
          owner,
          result,
          runDatabase
        );
      } else if (kind === 'track-view') {
        await reconcileTrackViewFile(db, targetPath, workspaceRoot, owner, result, runDatabase);
      } else if (kind === 'molecular-document') {
        await reconcileMolecularDocumentFile(
          db,
          targetPath,
          workspaceRoot,
          owner,
          result,
          molecularRelationshipPass,
          runDatabase
        );
      }
    } catch (error) {
      result.errors.push({
        path: targetPath,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };

  let dirsVisited = 0;
  let capped = false;
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > MAX_DEPTH) return;
    if (dirsVisited >= MAX_DIRS) {
      if (!capped) {
        capped = true;
        console.warn(
          `[entity-reconcile] MAX_DIRS (${MAX_DIRS}) reached under ${workspaceRoot}; coverage truncated`
        );
      }
      return;
    }
    dirsVisited += 1;
    let entries: Array<{ name: string; isDirectory: () => boolean; isFile: () => boolean }>;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      result.errors.push({
        path: dir,
        message: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    for (const entry of entries) {
      const entryPath = `${dir.replace(/\/+$/, '')}/${entry.name}`;
      if (entry.isDirectory()) {
        if (EXCLUDED_DIRS.has(entry.name) || entry.name.startsWith('.')) continue;
        const notebookMeta = `${entryPath}/${NOTEBOOK_META_REL}`;
        if (await nodeNotebookFs.exists(notebookMeta)) {
          await reconcilePath(notebookMeta);
          continue;
        }
        let sequenceMeta: string | null = null;
        for (const candidate of sequencePackageMetaPaths(entryPath)) {
          if (await nodeNotebookFs.exists(candidate)) {
            sequenceMeta = candidate;
            break;
          }
        }
        if (sequenceMeta) {
          await reconcilePath(sequenceMeta);
          continue;
        }
        await walk(entryPath, depth + 1);
      } else if (entry.isFile() && detectAdapterKind(entryPath)) {
        await reconcilePath(entryPath);
      }
    }
  };

  if (request.candidatePaths === undefined) {
    await walk(workspaceRoot, 0);
  } else {
    for (const candidatePath of request.candidatePaths) {
      await reconcilePath(candidatePath);
    }
  }

  for (const item of molecularRelationshipPass) {
    try {
      await reconcileMolecularDocumentSourceLinksInMain(
        db,
        {
          path: item.path,
          workspaceRoot,
          entityId: item.entityId,
          documentHash: item.documentHash,
        },
        runDatabase
      );
    } catch (error) {
      result.errors.push({
        path: item.path,
        message: `relationships: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  }

  if (updatedNotebooks.length > 0) {
    result.updatedNotebooks = [...new Set(updatedNotebooks)];
  }
  return result;
}
