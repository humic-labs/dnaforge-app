import type Database from 'better-sqlite3';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { lstat, readFile, readdir } from 'node:fs/promises';
import { inferCatalogFileKind, isSavedEntityMember } from '../shared/catalog-file-kind';
import {
  retainedEntityMessage,
  type DesignWorkingCopyRetirementRequest,
} from '../shared/workspace-file-trash';
import {
  fromPackageRelative,
  parseSequencePackageDocument,
  sequencePackageMetaPaths,
  type SequencePackageDocument,
} from '../shared/sequence-package';
import { nativeWorkspaceEntityPhysicalRoot } from '../shared/native-workspace-manifest';
import { ASSEMBLY_WORKING_COPY_RELATIVE_PATH } from '../db/sequence-package-working-copy';
import { pathIsAtOrUnder } from '@waypoint/scientific-artifacts/shared/path-boundary';
import {
  findCatalogManifestEntity,
  readCatalogManifestSource,
  type CatalogSourceOwner,
} from './catalog-source-authority';
import { ScientificObjectStore, hasAcceptedScientificWorkspace } from './scientific-object-store';
import {
  findKnownWorkspaceRoot,
  workspaceMutationRootIdentity,
} from './workspace-sync-mutation-lease';

function overlaps(a: string, b: string): boolean {
  return pathIsAtOrUnder(a, b) || pathIsAtOrUnder(b, a);
}

export function workspaceEntityOwnsPath(
  db: Database.Database,
  root: string | null,
  path: string,
  exceptEntityId: string | null = null
): boolean {
  const target = workspaceMutationRootIdentity(path);
  const canonicalRoot = root && workspaceMutationRootIdentity(root);
  const owners = canonicalRoot
    ? (
        db.prepare('SELECT * FROM workspaces WHERE path IS NOT NULL').all() as CatalogSourceOwner[]
      ).filter((owner) => workspaceMutationRootIdentity(owner.path) === canonicalRoot)
    : [];
  if (canonicalRoot && owners.length !== 1)
    throw new Error('RETENTION_OWNER_UNKNOWN: The project owner could not be verified.');
  const owner: CatalogSourceOwner | undefined = owners[0];
  const workspaceId = owner?.id ?? null;
  const owns = (candidate: string) => overlaps(target, workspaceMutationRootIdentity(candidate));
  const bindings = db
    .prepare(
      `SELECT f.path, f.workspace_id, f.relative_path, e.type, f.entity_id FROM catalog_entity_files f
       JOIN catalog_entities e ON e.id = f.entity_id WHERE e.type NOT IN ('file','folder')
       AND (@id IS NULL OR f.workspace_id = @id OR f.workspace_id IS NULL)
     UNION ALL SELECT r.source_path,r.workspace_id,NULL,'retained-source',r.entity_id FROM retained_file_source_revisions r
       WHERE (@id IS NULL OR r.workspace_id=@id OR r.workspace_id IS NULL) AND r.status='committed'
         AND r.entity_id NOT LIKE 'file-document:%'
         AND NOT EXISTS(SELECT 1 FROM catalog_entities plain WHERE plain.id=r.entity_id AND plain.type IN ('file','folder'))
         AND r.rowid=(SELECT latest.rowid FROM retained_file_source_revisions latest WHERE latest.workspace_id IS r.workspace_id
           AND latest.entity_id=r.entity_id AND latest.status='committed' ORDER BY latest.created_at DESC,latest.rowid DESC LIMIT 1)
     UNION ALL SELECT substr(locator, 8), workspace_id, NULL, type, id FROM catalog_entities
       WHERE type NOT IN ('file','folder') AND (@id IS NULL OR workspace_id = @id OR workspace_id IS NULL)
       AND locator LIKE 'file://%'
     UNION ALL SELECT json_extract(origin_details, '$.artifactPath'), workspace_id, NULL, 'primer', id
       FROM primers WHERE (@id IS NULL OR workspace_id = @id) AND json_type(origin_details, '$.artifactPath') = 'text'
     UNION ALL SELECT NULL, workspace_id, json_extract(fields, '$.artifact.relativePath'), kind, id
       FROM lims_entity WHERE (@id IS NULL OR workspace_id = @id) AND json_type(fields, '$.artifact.relativePath') = 'text'
     UNION ALL SELECT json_extract(fields, '$.sequence.relPath'), json_extract(fields, '$.sequence.workspaceId'), NULL, kind, id
       FROM lims_entity WHERE json_extract(fields, '$.sequence.mode') = 'file'
       AND json_type(fields, '$.sequence.relPath') = 'text'`
    )
    .all({ id: workspaceId }) as {
    path: string | null;
    workspace_id: number | null;
    relative_path: string | null;
    type: string;
    entity_id: string;
  }[];
  if (
    bindings.some((row) => {
      if (row.type === 'folder' || row.entity_id === exceptEntityId) return false;
      if (row.path && isAbsolute(row.path) && owns(row.path)) return true;
      if (!owner || row.workspace_id !== owner.id) return false;
      const relativePath = row.relative_path || row.path;
      return relativePath !== null && owns(resolve(owner.path, relativePath));
    })
  )
    return true;
  if (!owner) return false;
  const manifest = readCatalogManifestSource(owner);
  if (
    manifest?.entities.some((entity) => {
      if (exceptEntityId && findCatalogManifestEntity(owner, exceptEntityId, [entity]))
        return false;
      const physical = nativeWorkspaceEntityPhysicalRoot(entity);
      return physical !== null && owns(join(owner.path, physical));
    })
  )
    return true;
  if (!hasAcceptedScientificWorkspace(db, owner.id)) return false;
  return new ScientificObjectStore(db, owner.id)
    .catalog()
    .entries.some((slot) => slot.path && owns(join(owner.path, slot.path)));
}

export function workspaceContainsSavedRecords(db: Database.Database, workspaceId: number): boolean {
  return !!db
    .prepare(
      `SELECT 1 FROM lims_entity WHERE workspace_id=@id
    UNION ALL SELECT 1 FROM lims_link WHERE workspace_id=@id
    UNION ALL SELECT 1 FROM lims_audit WHERE workspace_id=@id
    UNION ALL SELECT 1 FROM primers WHERE workspace_id=@id
    UNION ALL SELECT 1 FROM catalog_entities WHERE workspace_id=@id AND type NOT IN ('file','folder')
    UNION ALL SELECT 1 FROM catalog_entity_files f JOIN catalog_entities e ON e.id=f.entity_id
      WHERE f.workspace_id=@id AND e.type NOT IN ('file','folder')
    UNION ALL SELECT 1 FROM catalog_workspace_placements WHERE workspace_id=@id
    UNION ALL SELECT 1 FROM scientific_revision_refs WHERE workspace_id=@id AND head IS NOT NULL
    UNION ALL SELECT 1 FROM retained_file_source_revisions WHERE workspace_id=@id AND status='committed' LIMIT 1`
    )
    .get({ id: workspaceId });
}

export async function assertWorkspaceTreeCanEnterTrash(
  db: Database.Database,
  root: string,
  path: string
) {
  const isOwned = () => workspaceEntityOwnsPath(db, root, path);
  if (isOwned()) throw new Error(retainedEntityMessage);
  const inspect = async (entry: string): Promise<void> => {
    if (isSavedEntityMember(entry)) throw new Error(retainedEntityMessage);
    if (basename(entry) === '.git') return;
    const stat = await lstat(entry);
    if (stat.isDirectory())
      for (const child of await readdir(entry)) await inspect(join(entry, child));
  };
  await inspect(resolve(path));
  if (isOwned()) throw new Error(retainedEntityMessage);
}

export function assertProjectHasNoSavedOwners(db: Database.Database, id: number, root: string) {
  if (workspaceContainsSavedRecords(db, id) || workspaceEntityOwnsPath(db, root, root))
    throw new Error(retainedEntityMessage);
}

export async function assertProjectTrashAllowed(db: Database.Database, id: number, root: string) {
  if (workspaceContainsSavedRecords(db, id)) throw new Error(retainedEntityMessage);
  try {
    await assertWorkspaceTreeCanEnterTrash(db, root, root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    try {
      await lstat(root);
    } catch (missing) {
      if ((missing as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw missing;
    }
    throw error;
  }
  if (workspaceContainsSavedRecords(db, id)) throw new Error(retainedEntityMessage);
}

export async function assertSystemTrashAllowed(db: Database.Database, path: string): Promise<void> {
  const root = findKnownWorkspaceRoot(db, path);
  const target = workspaceMutationRootIdentity(path);
  const projects = (
    db.prepare('SELECT id,path FROM workspaces WHERE path IS NOT NULL').all() as {
      id: number;
      path: string;
    }[]
  ).filter((row) => pathIsAtOrUnder(workspaceMutationRootIdentity(row.path), target));
  for (const project of projects) await assertProjectTrashAllowed(db, project.id, project.path);
  if (root) await assertWorkspaceTreeCanEnterTrash(db, root, path);
  else if (workspaceEntityOwnsPath(db, null, path)) throw new Error(retainedEntityMessage);
}

async function readPublishedPackageDocument(
  packageRoot: string
): Promise<SequencePackageDocument | null> {
  for (const metaPath of sequencePackageMetaPaths(packageRoot)) {
    try {
      return parseSequencePackageDocument(await readFile(metaPath, 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return null;
}

export async function assertDesignWorkingCopyRetirementAllowed(
  db: Database.Database,
  request: DesignWorkingCopyRetirementRequest
): Promise<void> {
  const refuse = (reason: string) =>
    new Error(`DESIGN_WORKING_COPY_RETAINED: ${reason} The working copy was kept.`);
  const root = findKnownWorkspaceRoot(db, request.draftPath);
  if (!root || findKnownWorkspaceRoot(db, request.packageRoot) !== root)
    throw refuse('The design and its published construct must belong to one open project.');
  if (
    inferCatalogFileKind(request.draftPath) !== 'waypoint-design' ||
    !(await lstat(request.draftPath)).isFile()
  )
    throw refuse('Only a design working-copy file can be retired.');
  const published = await readPublishedPackageDocument(request.packageRoot);
  if (published?.id !== request.constructId)
    throw refuse('The construct package was not published from this design.');
  if (await consumedPackageWorkingCopy(request, published)) return;
  if (published.assembly?.accepted?.designId === request.designId) {
    const target = workspaceMutationRootIdentity(request.draftPath);
    const bindings = db
      .prepare(
        `SELECT path FROM catalog_entity_files
       WHERE entity_id=? AND file_kind='waypoint-design' AND status='current'`
      )
      .all(request.designId) as { path: string }[];
    if (!bindings.some((row) => workspaceMutationRootIdentity(row.path) === target))
      throw refuse('The file is not the current working copy of this design.');
  } else if (!(await supersededByPackageWorkingCopy(request, published))) {
    throw refuse('The construct package was not published from this design.');
  }
  if (workspaceEntityOwnsPath(db, root, request.draftPath, request.designId))
    throw new Error(retainedEntityMessage);
}

async function readAssemblyDesign(path: string): Promise<Record<string, unknown> | null> {
  try {
    const artifact = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown> | null;
    const design = artifact?.design;
    return artifact?.kind === 'assembly-design' && design && typeof design === 'object'
      ? (design as Record<string, unknown>)
      : null;
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

async function consumedPackageWorkingCopy(
  request: DesignWorkingCopyRetirementRequest,
  published: SequencePackageDocument
): Promise<boolean> {
  const draftPath = resolve(request.draftPath);
  if (
    draftPath !==
    resolve(fromPackageRelative(ASSEMBLY_WORKING_COPY_RELATIVE_PATH, request.packageRoot))
  )
    return false;
  if (published.assembly?.accepted?.designId !== request.designId) return false;
  if (
    published.members.some(
      (member) => resolve(fromPackageRelative(member.path, request.packageRoot)) === draftPath
    )
  )
    return false;
  const draft = await readAssemblyDesign(draftPath);
  return Boolean(
    draft && draft.id === request.designId && draft.constructId === request.constructId
  );
}

async function supersededByPackageWorkingCopy(
  request: DesignWorkingCopyRetirementRequest,
  published: SequencePackageDocument
): Promise<boolean> {
  if (resolve(dirname(request.draftPath)) !== resolve(dirname(request.packageRoot))) return false;
  const members = published.members.filter((member) => member.role === 'assembly-working-copy');
  if (members.length !== 1) return false;
  const [draft, workingCopy] = await Promise.all([
    readAssemblyDesign(request.draftPath),
    readAssemblyDesign(fromPackageRelative(members[0].path, request.packageRoot)),
  ]);
  return Boolean(
    draft &&
      workingCopy &&
      draft.id === request.designId &&
      draft.id !== workingCopy.id &&
      draft.constructId === request.constructId &&
      workingCopy.constructId === request.constructId &&
      typeof draft.parentAcceptedAssemblyVersionId === 'string' &&
      draft.parentAcceptedAssemblyVersionId === workingCopy.parentAcceptedAssemblyVersionId
  );
}
