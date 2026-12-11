import { createHash } from 'node:crypto';
import { enclosingPackage, groupBy } from '../shared/workspace-package-folders';

import {
  decodeBundleFileContent,
  type WorkspaceSyncBundle,
  type WorkspaceSyncFile,
} from '@waypoint/share-bundle';
import { parseSequencePackageAdmissionDescriptor } from '@waypoint/share-bundle/sequence-package-admission';
import {
  WorkspaceSnapshotComparison,
  defineBlob,
  parseBlobHash,
  defineResourceState,
  parseMemberId,
  parseResourceId,
  parseResourcePath,
  parseWorkspaceId,
  parseWorkspacePath,
  type Conflict,
  type ResourceRevisionId,
  type ResourceState,
  type Result,
} from '@waypoint/workspace-revisions';

export type ReconcileResourceKind = 'file' | 'sequence-package' | 'notebook-package';

export interface ReconcileResource {
  id: string;
  kind: ReconcileResourceKind;
  path: string;
  files: WorkspaceSyncFile[];
  contentHash: string;
  memberIds?: ReadonlyMap<string, string>;
  placeholder?: boolean;
}

export type ReconcileConflictReason =
  | 'edit-edit'
  | 'rename-rename'
  | 'delete-edit'
  | 'move-delete'
  | 'membership-remove-edit'
  | 'identity-conflict'
  | 'path-conflict';

export interface ReconcileConflictItem {
  resourceId: string;
  kind: ReconcileResourceKind;
  reason: ReconcileConflictReason;
  path: string;
  base: ReconcileResource | null;
  local: ReconcileResource | null;
  remote: ReconcileResource | null;
  canKeepBoth: boolean;
}

export type ReconcileChoice = 'mine' | 'theirs' | 'both';

export interface ReconcileSummary {
  takenFromLocal: string[];
  takenFromRemote: string[];
  unchanged: string[];
  deleted: string[];
}

export type ReconcileOutcome =
  | { kind: 'merged'; files: WorkspaceSyncFile[]; summary: ReconcileSummary }
  | { kind: 'conflicts'; conflicts: ReconcileConflictItem[] }
  | { kind: 'failed'; reason: string };

export interface ReconcileInput {
  workspaceId: string;
  base: WorkspaceSyncBundle | null;
  local: WorkspaceSyncBundle;
  remote: WorkspaceSyncBundle;
  localCaptureComplete?: boolean;
  remoteAuthorLabel?: string | null;
  localAuthorLabel?: string | null;
}

const SENTINEL_ID = '__dnaforge_reconcile_root__';
const SENTINEL_PATH = '.dnaforge/reconcile-root';

function privateResourceReconciliationError(input: ReconcileInput): string | null {
  if (input.localCaptureComplete) {
    const excluded = input.local.excludedSummary;
    if (excluded && (excluded['file-too-large'].count || excluded['bundle-too-large'].count)) {
      return 'Local reconciliation capture is incomplete: some admitted project files could not be captured. Nothing was merged or deleted.';
    }
    return null;
  }
  if (
    [input.base, input.local, input.remote].some((bundle) =>
      bundle?.files.some((file) => file.kind === 'workspace-resource')
    )
  ) {
    return 'This desktop build cannot safely reconcile ordinary project files. Keep this local project and open the cloud version in the web app; their contents have been kept separate.';
  }
  return null;
}

export function reconcileWorkspaceBundles(input: ReconcileInput): ReconcileOutcome {
  const grouped = groupReconciliationInputs(input);
  if ('kind' in grouped) return grouped;
  return reconcileResources(grouped);
}

export function reconcileWithChoices(
  input: ReconcileInput,
  choices: Readonly<Record<string, ReconcileChoice>>
): ReconcileOutcome {
  const grouped = groupReconciliationInputs(input);
  if ('kind' in grouped) return grouped;
  const { base, local, remote } = grouped;
  const remoteLabel = safeLabel(input.remoteAuthorLabel ?? 'shared');
  const localLabel = safeLabel(input.localAuthorLabel ?? 'my');

  for (const [resourceId, choice] of Object.entries(choices)) {
    const baseResource = base.get(resourceId) ?? null;
    const mine = local.get(resourceId) ?? null;
    const theirs = remote.get(resourceId) ?? null;
    const hasContentConflict =
      mine !== null &&
      theirs !== null &&
      mine.contentHash !== theirs.contentHash &&
      (baseResource === null ||
        (mine.contentHash !== baseResource.contentHash &&
          theirs.contentHash !== baseResource.contentHash));
    const hasMoveConflict =
      mine !== null &&
      theirs !== null &&
      baseResource !== null &&
      mine.path !== theirs.path &&
      mine.path !== baseResource.path &&
      theirs.path !== baseResource.path;
    const hasDeleteEditConflict =
      baseResource !== null &&
      mine !== null &&
      theirs === null &&
      (mine.contentHash !== baseResource.contentHash || mine.path !== baseResource.path);
    const hasSelfConflict = hasContentConflict || hasMoveConflict || hasDeleteEditConflict;

    const rivalOfMine = mine ? occupantOfPath(remote, mine.path) : null;
    const rivalOfTheirs = theirs ? occupantOfPath(local, theirs.path) : null;
    if (
      mine &&
      rivalOfMine &&
      rivalOfMine.id !== mine.id &&
      (choice === 'mine' || (choice === 'both' && !hasSelfConflict))
    ) {
      replaceRelocatedResource(
        remote,
        rivalOfMine,
        labeledCopyPath(rivalOfMine.path, remoteLabel, local, remote)
      );
      if (!hasSelfConflict) continue;
    }
    if (mine && rivalOfMine && rivalOfMine.id !== mine.id && choice === 'theirs') {
      if (!hasSelfConflict) {
        replaceRelocatedResource(
          local,
          mine,
          labeledCopyPath(mine.path, localLabel, local, remote)
        );
        continue;
      }
    }
    const locallyDeletedRemoteChange =
      !mine && theirs && baseResource && !sameResource(theirs, baseResource);
    if (
      !mine &&
      theirs &&
      rivalOfTheirs &&
      rivalOfTheirs.id !== theirs.id &&
      !locallyDeletedRemoteChange
    ) {
      if (choice === 'theirs') {
        replaceRelocatedResource(
          local,
          rivalOfTheirs,
          labeledCopyPath(rivalOfTheirs.path, localLabel, local, remote)
        );
      } else {
        replaceRelocatedResource(
          remote,
          theirs,
          labeledCopyPath(theirs.path, remoteLabel, local, remote)
        );
      }
      continue;
    }

    if (choice === 'theirs') {
      if (theirs) {
        if (rivalOfTheirs && rivalOfTheirs.id !== theirs.id) {
          replaceRelocatedResource(
            local,
            rivalOfTheirs,
            labeledCopyPath(rivalOfTheirs.path, localLabel, local, remote)
          );
        }
        local.set(resourceId, theirs);
      } else {
        local.delete(resourceId);
      }
    } else if (choice === 'mine') {
      if (mine) {
        if (
          rivalOfMine &&
          rivalOfMine.id !== mine.id &&
          remote.get(rivalOfMine.id) === rivalOfMine
        ) {
          replaceRelocatedResource(
            remote,
            rivalOfMine,
            labeledCopyPath(rivalOfMine.path, remoteLabel, local, remote)
          );
        }
        remote.set(resourceId, mine);
      } else {
        remote.delete(resourceId);
      }
    } else if (choice === 'both') {
      if (!mine || !theirs || mine.kind !== 'file' || theirs.kind !== 'file') {
        return {
          kind: 'failed',
          reason: `Keeping both copies is only possible for a file present on both sides (${resourceId}).`,
        };
      }
      remote.set(resourceId, mine);
      const copy = renameLooseFile(
        theirs,
        labeledCopyPath(theirs.path, remoteLabel, local, remote)
      );
      local.set(copy.id, copy);
    }
  }

  return reconcileResources({ workspaceId: input.workspaceId, base, local, remote });
}

const SEQUENCE_MARKER = /^(.+)\/\.forge\/plasmid\.json$/;
const NOTEBOOK_MARKER = /^(.+)\/\.forge\/notebook\.json$/;

export function groupBundleResources(
  bundle: WorkspaceSyncBundle | null
): Map<string, ReconcileResource> {
  const resources = new Map<string, ReconcileResource>();
  if (!bundle) return resources;

  const paths = new Set<string>();
  for (const file of bundle.files) {
    if (paths.has(file.relativePath))
      throw new Error(`Duplicate captured path: ${file.relativePath}.`);
    paths.add(file.relativePath);
  }
  const roots: Array<{
    root: string;
    kind: ReconcileResourceKind;
    id: string;
    memberIds?: ReadonlyMap<string, string>;
  }> = [];
  for (const file of bundle.files) {
    const sequence = SEQUENCE_MARKER.exec(file.relativePath);
    const notebook = sequence ? null : NOTEBOOK_MARKER.exec(file.relativePath);
    const match = sequence ?? notebook;
    if (!match) continue;
    const kind: ReconcileResourceKind = sequence ? 'sequence-package' : 'notebook-package';
    const root = match[1];
    const marker = readMarkerDocument(file);
    const markerId = readMarkerId(marker, file.relativePath);
    const prefix = kind === 'sequence-package' ? 'seq' : 'nb';
    let memberIds: Map<string, string> | undefined;
    if (sequence) {
      const authority = parseSequencePackageAdmissionDescriptor(marker, file.relativePath);
      if (!authority.ok) {
        throw new Error(
          `Invalid sequence package ${root}: ${authority.errors.map((error) => error.message).join('; ')}`
        );
      }
      for (const path of authority.descriptor.requiredPaths) {
        if (!paths.has(path))
          throw new Error(`Sequence package ${root} is incomplete: missing ${path}.`);
      }
      memberIds = new Map([
        [file.relativePath.slice(root.length + 1), 'implicit:sequence-marker'],
        [authority.descriptor.productPath.slice(root.length + 1), 'implicit:sequence-product'],
        ...authority.descriptor.members.map((member): [string, string] => [
          member.path.slice(root.length + 1),
          `member:${member.memberId}`,
        ]),
      ]);
    }
    roots.push({ root, kind, id: `${prefix}:${markerId}`, ...(memberIds ? { memberIds } : {}) });
  }
  roots.sort((a, b) => b.root.length - a.root.length);

  const byRoot = new Map(roots.map((entry) => [entry.root, entry]));
  const identities = new Map<string, string>();
  for (const entry of roots) {
    const existing = identities.get(entry.id);
    if (existing !== undefined) {
      throw new Error(
        `Duplicate package identity ${entry.id}: ${existing}, ${entry.root}. A copied package needs a new identity.`
      );
    }
    identities.set(entry.id, entry.root);
    const nested = byRoot.get(entry.root) === entry ? enclosingPackage(entry.root, byRoot) : entry;
    if (nested) {
      throw new Error(`Overlapping package authorities: ${nested.root}, ${entry.root}.`);
    }
  }

  const grouped = groupBy(bundle.files, (file) => enclosingPackage(file.relativePath, byRoot));
  for (const [entry, files] of grouped) {
    if (!entry) continue;
    const root = entry.root;
    const sorted = files.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
    const resource: ReconcileResource = {
      id: entry.id,
      kind: entry.kind,
      path: root,
      files: sorted,
      contentHash: hashFiles(sorted, root),
      ...(entry.memberIds ? { memberIds: entry.memberIds } : {}),
    };
    resources.set(resource.id, resource);
  }
  for (const file of grouped.get(undefined) ?? []) {
    const resource: ReconcileResource = {
      id: `file:${file.relativePath}`,
      kind: 'file',
      path: file.relativePath,
      files: [file],
      contentHash: hashFiles([file], null),
    };
    resources.set(resource.id, resource);
  }
  return resources;
}

function readMarkerDocument(file: WorkspaceSyncFile): unknown {
  try {
    return JSON.parse(Buffer.from(decodeBundleFileContent(file)).toString('utf8'));
  } catch {
    throw new Error(`Package identity marker is unreadable: ${file.relativePath}.`);
  }
}

function readMarkerId(parsed: unknown, markerPath: string): string {
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const id = (parsed as Record<string, unknown>).id;
    if (typeof id === 'string' && id.trim()) return id.trim();
  }
  throw new Error(`Package marker is missing its stable id: ${markerPath}.`);
}

function hashFiles(files: readonly WorkspaceSyncFile[], root: string | null): string {
  const hash = createHash('sha256');
  for (const file of files) {
    const relative = root ? file.relativePath.slice(root.length + 1) : file.relativePath;
    hash.update(relative).update('\0').update(file.sha256).update('\n');
  }
  return hash.digest('hex');
}

interface ResourceSets {
  workspaceId: string;
  base: Map<string, ReconcileResource>;
  local: Map<string, ReconcileResource>;
  remote: Map<string, ReconcileResource>;
}

function groupReconciliationInputs(
  input: ReconcileInput
): ResourceSets | Extract<ReconcileOutcome, { kind: 'failed' }> {
  const unsupported = privateResourceReconciliationError(input);
  if (unsupported) return { kind: 'failed', reason: unsupported };
  try {
    return {
      workspaceId: input.workspaceId,
      base: groupBundleResources(input.base),
      local: groupBundleResources(input.local),
      remote: groupBundleResources(input.remote),
    };
  } catch (error) {
    return {
      kind: 'failed',
      reason:
        error instanceof Error ? error.message : 'Package identities could not be reconciled.',
    };
  }
}

function reconcileResources(sets: ResourceSets): ReconcileOutcome {
  try {
    must(parseWorkspaceId(sets.workspaceId));
    const comparison = new WorkspaceSnapshotComparison();
    const revisionContent = new Map<ResourceRevisionId, ReconcileResource>();
    const root: ReconcileResource = {
      id: SENTINEL_ID,
      kind: 'file',
      path: SENTINEL_PATH,
      files: [],
      contentHash: 'sentinel',
    };
    const seeded = seedBothCreated(sets);
    let base = comparison.empty();
    type Indexes = typeof base;
    const place = (
      indexes: Indexes,
      previous: ReconcileResource | null,
      next: ReconcileResource | null,
      label: string
    ) => {
      const resourceId = must(parseResourceId((next ?? previous)!.id));
      const changed = next && previous?.contentHash !== next.contentHash;
      const createdPath = !previous && next ? must(parseWorkspacePath(next.path)) : null;
      const state = changed ? resourceState(next) : undefined;
      const path = next ? (createdPath ?? must(parseWorkspacePath(next.path))) : null;
      const result = comparison.place(indexes, resourceId, path, state, label);
      if (next && !revisionContent.has(result.slot.revisionId))
        revisionContent.set(result.slot.revisionId, next);
      return result.indexes;
    };
    for (const resource of [
      root,
      ...[...seeded.values()].sort((a, b) => a.id.localeCompare(b.id)),
    ]) {
      base = place(base, null, resource, `base create ${resource.id}`);
    }
    const branch = (target: Map<string, ReconcileResource>, label: string) => {
      let indexes = base;
      const ids = [...new Set([...seeded.keys(), ...target.keys()])].sort();
      for (const id of ids.filter((id) => !target.has(id))) {
        indexes = place(indexes, seeded.get(id)!, null, `${label} delete-resource ${id}`);
      }
      for (const id of ids.filter((id) => seeded.has(id) && target.has(id))) {
        const previous = seeded.get(id)!,
          next = target.get(id)!;
        const changed = previous.contentHash !== next.contentHash;
        const moved = previous.path !== next.path;
        if (!changed && !moved) continue;
        const kind =
          changed && moved ? 'edit-and-move-resource' : changed ? 'edit-resource' : 'move-resource';
        indexes = place(indexes, previous, next, `${label} ${kind} ${id}`);
      }
      for (const id of ids.filter((id) => !seeded.has(id))) {
        indexes = place(indexes, null, target.get(id)!, `${label} create-resource ${id}`);
      }
      return indexes;
    };
    const { slots, conflicts } = comparison.merge(
      base,
      branch(sets.local, 'local'),
      branch(sets.remote, 'remote')
    );
    if (conflicts.length)
      return { kind: 'conflicts', conflicts: describeConflicts(conflicts, sets) };
    const files: WorkspaceSyncFile[] = [];
    const summary: ReconcileSummary = {
      takenFromLocal: [],
      takenFromRemote: [],
      unchanged: [],
      deleted: [],
    };
    for (const slot of slots) {
      if (slot.resourceId === SENTINEL_ID) continue;
      if (slot.tombstone || !slot.path) {
        const id = String(slot.resourceId);
        summary.deleted.push(
          (sets.base.get(id) ?? sets.local.get(id) ?? sets.remote.get(id))?.path ?? id
        );
        continue;
      }
      const revision = revisionContent.get(slot.revisionId);
      if (!revision) {
        return {
          kind: 'failed',
          reason: `Merged revision ${slot.revisionId} has no known content.`,
        };
      }
      const content = revision.placeholder
        ? (sets.local.get(String(slot.resourceId)) ??
          sets.remote.get(String(slot.resourceId)) ??
          revision)
        : revision;
      const placed = content.path === slot.path ? content : relocateResource(content, slot.path);
      files.push(...placed.files);
      const inLocal = sets.local.get(String(slot.resourceId));
      const inRemote = sets.remote.get(String(slot.resourceId));
      const inBase = sets.base.get(String(slot.resourceId));
      if (inBase && sameResource(inBase, placed)) summary.unchanged.push(placed.path);
      else if (inLocal && sameResource(inLocal, placed)) summary.takenFromLocal.push(placed.path);
      else if (inRemote && sameResource(inRemote, placed))
        summary.takenFromRemote.push(placed.path);
      else summary.takenFromLocal.push(placed.path);
    }
    files.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
    return { kind: 'merged', files, summary };
  } catch (error) {
    return {
      kind: 'failed',
      reason: error instanceof Error ? error.message : 'Reconciliation failed unexpectedly.',
    };
  }
}

function seedBothCreated(sets: ResourceSets): Map<string, ReconcileResource> {
  const seeded = new Map(sets.base);
  for (const [id, mine] of sets.local) {
    if (seeded.has(id) || !sets.remote.has(id)) continue;
    seeded.set(id, {
      id,
      kind: mine.kind,
      path: mine.path,
      files: [],
      contentHash: `placeholder:${id}`,
      placeholder: true,
    });
  }
  return seeded;
}

function describeConflicts(
  conflicts: readonly Conflict[],
  sets: ResourceSets
): ReconcileConflictItem[] {
  const items: ReconcileConflictItem[] = [];
  for (const conflict of conflicts) {
    if (conflict.kind === 'resource-conflict') {
      const id = String(conflict.resourceId);
      const base = sets.base.get(id) ?? null;
      const local = sets.local.get(id) ?? null;
      const remote = sets.remote.get(id) ?? null;
      const any = local ?? remote ?? base;
      if (!any) continue;
      items.push({
        resourceId: id,
        kind: any.kind,
        reason: conflict.reason,
        path: (local ?? remote ?? base)?.path ?? id,
        base,
        local,
        remote,
        canKeepBoth: Boolean(local && remote && local.kind === 'file' && remote.kind === 'file'),
      });
    } else if (conflict.kind === 'path-conflict') {
      for (const path of conflict.paths) {
        const local = occupantOfPath(sets.local, String(path));
        const remote = occupantOfPath(sets.remote, String(path));
        const owner = local ?? remote;
        if (!owner) continue;
        items.push({
          resourceId: owner.id,
          kind: owner.kind,
          reason: 'path-conflict',
          path: String(path),
          base: sets.base.get(owner.id) ?? null,
          local,
          remote,
          canKeepBoth: Boolean(local && remote),
        });
      }
    }
  }
  const seen = new Set<string>();
  return items
    .filter((item) => {
      const key = `${item.resourceId}:${item.reason}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => a.path.localeCompare(b.path));
}

function occupantOfPath(
  resources: ReadonlyMap<string, ReconcileResource>,
  path: string
): ReconcileResource | null {
  for (const resource of resources.values()) if (resource.path === path) return resource;
  return null;
}

function resourceState(resource: ReconcileResource): ResourceState {
  if (resource.placeholder) {
    if (resource.kind === 'file') {
      return must(
        defineResourceState({
          layout: 'file',
          resourceKind: 'dnaforge.placeholder',
          mediaType: 'application/octet-stream',
          blob: defineBlob(new Uint8Array(0)),
        })
      );
    }
    return must(
      defineResourceState({
        layout: 'directory',
        resourceKind: `dnaforge.${resource.kind}`,
        format:
          resource.kind === 'sequence-package'
            ? 'dnaforge.sequence-package/1'
            : 'dnaforge.notebook-package/1',
        members: [
          {
            memberId: must(parseMemberId('.dnaforge/placeholder')),
            relativePath: must(parseResourcePath('.dnaforge/placeholder')),
            mediaType: 'application/octet-stream',
            blob: defineBlob(new Uint8Array(0)),
          },
        ],
      })
    );
  }
  if (resource.id === SENTINEL_ID) {
    return must(
      defineResourceState({
        layout: 'file',
        resourceKind: 'dnaforge.reconcile-sentinel',
        mediaType: 'application/octet-stream',
        blob: defineBlob(new Uint8Array()),
      })
    );
  }
  if (resource.kind === 'file') {
    const file = resource.files[0];
    if (!file) throw new Error(`Loose file resource ${resource.id} has no file.`);
    return must(
      defineResourceState({
        layout: 'file',
        resourceKind: `dnaforge.${file.kind}`,
        mediaType: file.contentType || 'application/octet-stream',
        blob:
          file.encoding === 'blob'
            ? { hash: must(parseBlobHash(`sha256:${file.sha256}`)), byteLength: file.sizeBytes }
            : defineBlob(decodeBundleFileContent(file)),
      })
    );
  }
  const format =
    resource.kind === 'sequence-package'
      ? 'dnaforge.sequence-package/1'
      : 'dnaforge.notebook-package/1';
  return must(
    defineResourceState({
      layout: 'directory',
      resourceKind: `dnaforge.${resource.kind}`,
      format,
      members: resource.files.map((file) => {
        const relative = file.relativePath.slice(resource.path.length + 1);
        return {
          memberId: must(parseMemberId(resource.memberIds?.get(relative) ?? `path:${relative}`)),
          relativePath: must(parseResourcePath(relative)),
          mediaType: file.contentType || 'application/octet-stream',
          blob:
            file.encoding === 'blob'
              ? { hash: must(parseBlobHash(`sha256:${file.sha256}`)), byteLength: file.sizeBytes }
              : defineBlob(decodeBundleFileContent(file)),
        };
      }),
    })
  );
}

function replaceRelocatedResource(
  resources: Map<string, ReconcileResource>,
  previous: ReconcileResource,
  destination: string
): ReconcileResource {
  const relocated = relocateResource(previous, destination);
  if (relocated.id !== previous.id) resources.delete(previous.id);
  resources.set(relocated.id, relocated);
  return relocated;
}

function relocateResource(resource: ReconcileResource, path: string): ReconcileResource {
  const destination = String(path);
  if (resource.kind === 'file') return renameLooseFile(resource, destination);
  const files = resource.files.map((file) => {
    const relative = file.relativePath.slice(resource.path.length + 1);
    return {
      ...file,
      relativePath: `${destination}/${relative}`,
      name: relative.split('/').pop() ?? file.name,
    };
  });
  return { ...resource, path: destination, files };
}

function renameLooseFile(resource: ReconcileResource, destination: string): ReconcileResource {
  const file = resource.files[0];
  if (!file) return resource;
  const renamed: WorkspaceSyncFile = {
    ...file,
    relativePath: destination,
    name: destination.split('/').pop() ?? file.name,
  };
  return {
    ...resource,
    id: resource.id === `file:${resource.path}` ? `file:${destination}` : resource.id,
    path: destination,
    files: [renamed],
    contentHash: hashFiles([renamed], null),
  };
}

function labeledCopyPath(
  path: string,
  label: string,
  ...taken: ReadonlyArray<Map<string, ReconcileResource>>
): string {
  const slash = path.lastIndexOf('/');
  const directory = slash >= 0 ? path.slice(0, slash + 1) : '';
  const name = slash >= 0 ? path.slice(slash + 1) : path;
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const extension = dot > 0 ? name.slice(dot) : '';
  const used = new Set<string>();
  for (const set of taken) for (const resource of set.values()) used.add(resource.path);
  for (let attempt = 1; attempt < 1000; attempt += 1) {
    const suffix = attempt === 1 ? '' : ` ${attempt}`;
    const candidate = `${directory}${stem} (${label}'s version${suffix})${extension}`;
    if (!used.has(candidate)) return candidate;
  }
  throw new Error('Could not choose a name for the second copy.');
}

function safeLabel(label: string): string {
  const cleaned = label
    .replace(/[\\/:*?"<>|\p{Cc}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return (cleaned || 'shared').slice(0, 40);
}

function sameResource(a: ReconcileResource, b: ReconcileResource): boolean {
  return a.contentHash === b.contentHash && a.path === b.path;
}

function must<Value, ErrorValue>(result: Result<Value, ErrorValue>): Value {
  if (!result.ok) {
    throw new Error(`Revision model rejected input: ${JSON.stringify(result.error)}`);
  }
  return result.value;
}
