import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';

import type Database from 'better-sqlite3';

import {
  NATIVE_WORKSPACE_MANIFEST_PATH,
  NATIVE_WORKSPACE_MANIFEST_V2_SCHEMA,
  parseNativeWorkspaceManifest,
  serializeNativeWorkspaceManifest,
  type NativeWorkspaceManifestV2,
} from '../shared/native-workspace-manifest';
import {
  isSafeWorkspaceRelativePath,
  pathIsAtOrUnder,
} from '@waypoint/scientific-artifacts/shared/path-boundary';
import { materializeLimsGitExportForWorkspaceIds } from './lims-export-sync';

const RECOVERY_RELATIVE_PATH =
  '.dnaforge/migration/native-workspace-manifest-move.v1.json' as const;

type NativeWorkspaceManifestMoveRecovery = Readonly<{
  schema: 'dnaforge.native-workspace-manifest-move.v1';
  state: 'prepared' | 'manifest_written';
  entityId: string;
  portableId: string;
  oldRelativePath: string;
  newRelativePath: string;
  beforeManifestSha256: `sha256:${string}`;
  afterManifestSha256: `sha256:${string}`;
  createdAt: string;
  nativeActionId?: string;
  workspaceId?: number;
  physicalRoot?: string;
}>;

export type PreparedNativeWorkspaceManifestMove = Readonly<{
  workspaceRoot: string;
  manifestPath: string;
  recoveryPath: string;
  beforeBytes: Buffer;
  afterBytes: Buffer;
  recovery: NativeWorkspaceManifestMoveRecovery;
}>;

export async function prepareNativeWorkspaceDirectFileMove(input: {
  db: Database.Database;
  workspaceRoot: string;
  oldPath: string;
  newPath: string;
}): Promise<PreparedNativeWorkspaceManifestMove | null> {
  const row = input.db
    .prepare(
      `SELECT entity.id, entity.metadata, workspace.id AS workspaceId
       FROM catalog_entity_files AS file
       JOIN catalog_entities AS entity ON entity.id = file.entity_id
       JOIN workspaces AS workspace ON workspace.id = file.workspace_id
       WHERE file.path = ?
         AND file.status IN ('current', 'missing')
         AND workspace.path = ?`
    )
    .all(input.oldPath, input.workspaceRoot) as Array<{
    id: string;
    metadata: string | null;
    workspaceId: number;
  }>;
  if (row.length > 1) {
    throw new Error(
      'NATIVE_MANIFEST_MOVE_AMBIGUOUS: the source path has multiple current entities.'
    );
  }
  const binding = row[0];
  if (!binding) return null;
  const portableId = portableIdFromMetadata(binding.metadata);
  if (!portableId) return null;

  const manifestPath = join(input.workspaceRoot, NATIVE_WORKSPACE_MANIFEST_PATH);
  let beforeBytes: Buffer;
  try {
    beforeBytes = await readFile(manifestPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  const manifest = parseNativeWorkspaceManifest(beforeBytes.toString('utf8'));
  if (manifest.schema !== NATIVE_WORKSPACE_MANIFEST_V2_SCHEMA) return null;

  const oldRelativePath = workspaceRelativePath(input.workspaceRoot, input.oldPath);
  const newRelativePath = workspaceRelativePath(input.workspaceRoot, input.newPath);
  const updated = relocateNativeWorkspaceDirectFilePlacement({
    manifest,
    portableId,
    oldRelativePath,
    newRelativePath,
  });
  if (!updated) return null;
  const afterBytes = Buffer.from(serializeNativeWorkspaceManifest(updated), 'utf8');
  const recoveryPath = join(input.workspaceRoot, RECOVERY_RELATIVE_PATH);
  return {
    workspaceRoot: input.workspaceRoot,
    manifestPath,
    recoveryPath,
    beforeBytes,
    afterBytes,
    recovery: {
      schema: 'dnaforge.native-workspace-manifest-move.v1',
      state: 'prepared',
      entityId: binding.id,
      portableId,
      oldRelativePath,
      newRelativePath,
      beforeManifestSha256: sha256(beforeBytes),
      afterManifestSha256: sha256(afterBytes),
      createdAt: new Date().toISOString(),
      nativeActionId: randomUUID(),
      workspaceId: binding.workspaceId,
      physicalRoot: await realpath(input.workspaceRoot),
    },
  };
}

export async function recoverSettledNativeWorkspaceManifestMove(input: {
  db: Database.Database;
  workspaceRoot: string;
}): Promise<void> {
  const recoveryPath = join(input.workspaceRoot, RECOVERY_RELATIVE_PATH);
  let bytes: Buffer;
  try {
    bytes = await readFile(recoveryPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  const recovery = record(JSON.parse(bytes.toString('utf8')));
  const invalid = () =>
    new Error(
      'NATIVE_MANIFEST_MOVE_RECOVERY_REQUIRED: The retained move does not match the current project.'
    );
  if (
    !recovery ||
    recovery.schema !== 'dnaforge.native-workspace-manifest-move.v1' ||
    !['prepared', 'manifest_written'].includes(String(recovery.state)) ||
    typeof recovery.entityId !== 'string' ||
    typeof recovery.portableId !== 'string' ||
    typeof recovery.oldRelativePath !== 'string' ||
    typeof recovery.newRelativePath !== 'string' ||
    !isSafeWorkspaceRelativePath(recovery.oldRelativePath) ||
    !isSafeWorkspaceRelativePath(recovery.newRelativePath) ||
    !/^sha256:[a-f0-9]{64}$/u.test(String(recovery.beforeManifestSha256)) ||
    !/^sha256:[a-f0-9]{64}$/u.test(String(recovery.afterManifestSha256))
  )
    throw invalid();
  const rows = input.db
    .prepare(
      `SELECT file.path, entity.metadata, workspace.id AS workspaceId
    FROM catalog_entity_files file JOIN catalog_entities entity ON entity.id=file.entity_id
    JOIN workspaces workspace ON workspace.id=file.workspace_id
    WHERE entity.id=? AND workspace.path=? AND file.status IN ('current','missing')
    AND workspace.archived_at IS NULL AND workspace.trashed_at IS NULL`
    )
    .all(recovery.entityId, input.workspaceRoot) as Array<{
    path: string;
    metadata: string | null;
    workspaceId: number;
  }>;
  const owner = rows.length === 1 ? rows[0] : undefined;
  if (
    !owner ||
    portableIdFromMetadata(owner.metadata) !== recovery.portableId ||
    (recovery.workspaceId !== undefined && recovery.workspaceId !== owner.workspaceId) ||
    (recovery.physicalRoot !== undefined &&
      recovery.physicalRoot !== (await realpath(input.workspaceRoot)))
  )
    throw invalid();
  const oldPath = join(input.workspaceRoot, recovery.oldRelativePath);
  const newPath = join(input.workspaceRoot, recovery.newRelativePath);
  const inspect = async (path: string) =>
    lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
  const [oldFile, newFile] = await Promise.all([inspect(oldPath), inspect(newPath)]);
  const manifestHash = sha256(
    await readFile(join(input.workspaceRoot, NATIVE_WORKSPACE_MANIFEST_PATH))
  );
  const committed =
    owner.path === newPath &&
    !oldFile &&
    newFile?.isFile() &&
    manifestHash === recovery.afterManifestSha256;
  const compensated =
    owner.path === oldPath &&
    oldFile?.isFile() &&
    !newFile &&
    manifestHash === recovery.beforeManifestSha256;
  if (!committed && !compensated) throw invalid();
  if (committed)
    materializeLimsGitExportForWorkspaceIds(input.db, [owner.workspaceId], {
      throwOnFailure: true,
    });
  if (!(await readFile(recoveryPath)).equals(bytes)) throw invalid();
  await rm(recoveryPath);
}

export function relocateNativeWorkspaceDirectFilePlacement(input: {
  manifest: NativeWorkspaceManifestV2;
  portableId: string;
  oldRelativePath: string;
  newRelativePath: string;
}): NativeWorkspaceManifestV2 | null {
  const index = input.manifest.entities.findIndex((entity) => entity.id === input.portableId);
  if (index < 0) {
    throw new Error(
      `NATIVE_MANIFEST_MOVE_ENTITY_MISSING: portable entity ${input.portableId} is absent.`
    );
  }
  const entity = input.manifest.entities[index];
  if (!entity) throw new Error('NATIVE_MANIFEST_MOVE_ENTITY_MISSING');
  if (entity.placement.kind !== 'file') return null;
  if (entity.placement.relativePath !== input.oldRelativePath) {
    throw new Error(
      `NATIVE_MANIFEST_MOVE_PATH_CHANGED: ${input.portableId} no longer owns ${input.oldRelativePath}.`
    );
  }

  const fields = entity.lims ? structuredClone(entity.lims.fields) : null;
  const sequence = record(fields?.sequence);
  if (
    sequence?.mode === 'file' &&
    sequence.pathBase === 'workspace' &&
    sequence.relPath === input.oldRelativePath
  ) {
    sequence.relPath = input.newRelativePath;
  }
  const nextEntity = {
    ...entity,
    placement: { ...entity.placement, relativePath: input.newRelativePath },
    ...(entity.lims && fields ? { lims: { ...entity.lims, fields } } : {}),
  };
  const entities = [...input.manifest.entities];
  entities[index] = nextEntity;
  return { ...input.manifest, entities };
}

export async function beginNativeWorkspaceManifestMove(
  move: PreparedNativeWorkspaceManifestMove
): Promise<void> {
  try {
    await readFile(move.recoveryPath);
    throw new Error(
      'NATIVE_MANIFEST_MOVE_RECOVERY_REQUIRED: Finish the pending move refresh first.'
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  await atomicWrite(
    move.recoveryPath,
    Buffer.from(`${JSON.stringify(move.recovery, null, 2)}\n`, 'utf8')
  );
}

export async function writeMovedNativeWorkspaceManifest(
  move: PreparedNativeWorkspaceManifestMove
): Promise<void> {
  if (sha256(await readFile(move.manifestPath)) !== move.recovery.beforeManifestSha256)
    throw new Error('NATIVE_MANIFEST_MOVE_CONTENT_CHANGED');
  await atomicWrite(move.manifestPath, move.afterBytes);
  await atomicWrite(
    move.recoveryPath,
    Buffer.from(
      `${JSON.stringify({ ...move.recovery, state: 'manifest_written' }, null, 2)}\n`,
      'utf8'
    )
  );
}

export async function restoreNativeWorkspaceManifestMove(
  move: PreparedNativeWorkspaceManifestMove
): Promise<void> {
  const current = sha256(await readFile(move.manifestPath));
  if (current === move.recovery.beforeManifestSha256) return;
  if (current !== move.recovery.afterManifestSha256)
    throw new Error('NATIVE_MANIFEST_MOVE_CONTENT_CHANGED');
  await atomicWrite(move.manifestPath, move.beforeBytes);
}

export async function completeNativeWorkspaceManifestMove(
  move: PreparedNativeWorkspaceManifestMove
): Promise<void> {
  let bytes: Buffer;
  try {
    bytes = await readFile(move.recoveryPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  const current: unknown = JSON.parse(bytes.toString('utf8'));
  const recovery = record(current);
  if (
    !recovery ||
    !['prepared', 'manifest_written'].includes(String(recovery.state)) ||
    JSON.stringify({ ...recovery, state: 'prepared' }) !== JSON.stringify(move.recovery)
  )
    throw new Error('NATIVE_MANIFEST_MOVE_RECOVERY_CHANGED');
  const manifestHash = sha256(await readFile(move.manifestPath));
  if (
    manifestHash !== move.recovery.beforeManifestSha256 &&
    manifestHash !== move.recovery.afterManifestSha256
  )
    throw new Error('NATIVE_MANIFEST_MOVE_CONTENT_CHANGED');
  await rm(move.recoveryPath, { force: true });
}

function workspaceRelativePath(workspaceRoot: string, absolutePath: string): string {
  const root = resolve(workspaceRoot);
  const target = resolve(absolutePath);
  if (!pathIsAtOrUnder(target, root)) {
    throw new Error('NATIVE_MANIFEST_MOVE_OUTSIDE_WORKSPACE');
  }
  const value = relative(root, target).replace(/\\/g, '/');
  if (!isSafeWorkspaceRelativePath(value)) {
    throw new Error('NATIVE_MANIFEST_MOVE_UNSAFE_PATH');
  }
  return value;
}

function portableIdFromMetadata(value: string | null): string | null {
  if (!value) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  const portableId = record(parsed)?.portableId;
  return typeof portableId === 'string' && portableId.trim() ? portableId : null;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function sha256(bytes: Buffer): `sha256:${string}` {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

async function atomicWrite(path: string, bytes: Buffer): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporaryPath = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporaryPath, bytes);
    await rename(temporaryPath, path);
  } finally {
    await rm(temporaryPath, { force: true }).catch(() => undefined);
  }
}
