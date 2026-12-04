import { platform } from '../../platform';
import { isPathInsideBoundary } from '../../shared/path-boundary';
import type { TrackViewDocument } from '../../shared/track-view';
import { getCurrentSequenceFileForDocumentId } from '../../db/workspace-catalog';
import {
  fromPackageRelative,
  parseSequencePackageDocument,
  sequencePackageMembersWithRole,
  sequenceAlignmentHistoryRelPath,
  sequencePackagePaths,
} from '../../db/sequence-package';
import { locateSequencePackageMetaPath } from '../../db/sequence-package-io';
import { parseSidecar } from '../alignment-manager/store/sidecar';
import { resolveAlignmentQueryPath } from '../alignment-manager/utils/alignment-query-path';

interface Participant {
  path?: string;
  hash?: string;
  fingerprint?: string;
}
interface Binding {
  entity_id: string;
  path: string;
  content_hash: string | null;
  sequence_fingerprint: string | null;
}

export async function resolveRecordedInputIds(
  root: string,
  participants: Participant[]
): Promise<string[]> {
  const result = new Set<string>();
  for (const input of participants) {
    const path = input.path && isPathInsideBoundary(input.path, root) ? input.path : null;
    if (!path && !input.hash) continue;
    const bindings = await platform().db.select<Binding[]>(
      `SELECT f.entity_id, f.path, f.content_hash, f.sequence_fingerprint
       FROM catalog_entity_files f JOIN workspaces w ON f.workspace_id = w.id
       JOIN catalog_entities e ON e.id = f.entity_id AND e.workspace_id = w.id
       WHERE w.path = ? AND w.trashed_at IS NULL AND w.archived_at IS NULL
         AND e.type IN ('sequence','trace') AND e.status = 'active' AND f.status = 'current'
         AND (f.path = ? OR f.content_hash IN (?, ?))`,
      [root, path, input.hash ?? null, input.hash?.replace(/^sha256:/, '') ?? null]
    );
    const matches = bindings.filter(
      (b) =>
        isPathInsideBoundary(b.path, root) &&
        !(
          input.hash &&
          b.content_hash?.replace(/^sha256:/, '') !== input.hash.replace(/^sha256:/, '')
        ) &&
        !(!input.hash && input.fingerprint && b.sequence_fingerprint !== input.fingerprint)
    );
    const exact = matches.filter((b) => b.path === path);
    const ids = new Set((exact.length ? exact : matches).map((b) => b.entity_id));
    if (ids.size === 1) {
      const [id] = ids;
      result.add(id);
    }
  }
  return [...result];
}

export async function legacyTrackViewInputIds(
  document: TrackViewDocument,
  root?: string
): Promise<string[]> {
  const seq = document.sequenceView;
  if (!seq || document.state || !root) return [];
  const fs = platform().fs;
  const ref = seq.reference;
  let source: string;
  const sidecars: string[] = [];
  const queries = new Map<string, Participant>();
  const alignment = seq.alignment;
  if (ref.kind === 'managed-sequence') {
    let packageRoot = ref.packageRoot;
    if (!isPathInsideBoundary(packageRoot, root) || !(await fs.exists(packageRoot))) {
      const binding = await getCurrentSequenceFileForDocumentId(ref.packageId);
      if (!binding || !isPathInsideBoundary(binding.path, root)) return [];
      packageRoot = binding.path;
    }
    const marker = await locateSequencePackageMetaPath(packageRoot, fs.exists);
    if (!marker || !isPathInsideBoundary(marker, root)) return [];
    if (
      !(await fs.validateWorkspacePath({
        workspaceRoot: root,
        path: marker,
        artifactNoun: 'sequence history',
      }))
    )
      return [];
    const pkg = parseSequencePackageDocument(await fs.readTextFile(marker));
    if (pkg.id !== ref.packageId) return [];
    source = sequencePackagePaths(packageRoot, { productFile: pkg.product.file }).productPath;
    if (alignment) {
      const runs = (pkg.evidenceRuns ?? []).filter(
        (run) => run.sessionId === alignment.sessionId && run.status === 'completed'
      );
      const hashes = new Map<string, Set<string>>();
      for (const run of runs) {
        for (const query of run.queries) {
          const seen = hashes.get(query.id) ?? new Set<string>();
          seen.add(query.artifact.sha256);
          hashes.set(query.id, seen);
        }
      }
      const selected = alignment.trackIds ?? runs.at(-1)?.queries.map((query) => query.id) ?? [];
      for (const id of selected) {
        const seen = hashes.get(id);
        if (seen?.size === 1) queries.set(id, { hash: [...seen][0] });
      }
      for (const member of sequencePackageMembersWithRole(pkg.members, 'alignment'))
        sidecars.push(fromPackageRelative(member.path, packageRoot));
      sidecars.push(
        fromPackageRelative(sequenceAlignmentHistoryRelPath(pkg.product.file), packageRoot)
      );
    }
  } else if (ref.kind === 'catalog-sequence') {
    const binding = await getCurrentSequenceFileForDocumentId(ref.entityId);
    if (!binding) return [];
    source = binding.path;
  } else source = ref.sourcePath;
  if (!isPathInsideBoundary(source, root)) return [];
  if (alignment) {
    sidecars.push(source + '.waypoint.json');
    for (const path of new Set(sidecars)) {
      if (!(await fs.exists(path))) continue;
      if (
        !(await fs.validateWorkspacePath({
          workspaceRoot: root,
          path,
          artifactNoun: 'sequence history',
        }))
      )
        return [];
      const sidecar = parseSidecar(await fs.readTextFile(path));
      if (
        sidecar.reference.documentId &&
        sidecar.reference.documentId !== document.reference.assemblyId
      )
        break;
      const session = sidecar.sessions.find((s) => s.id === alignment.sessionId);
      for (const track of session?.tracks ?? []) {
        queries.set(track.id, {
          ...queries.get(track.id),
          path: resolveAlignmentQueryPath(track.queryPath, source),
          fingerprint: track.queryFingerprint,
        });
      }
      break;
    }
  }
  const selected = alignment?.trackIds && new Set(alignment.trackIds);
  const participants = [...queries]
    .filter(([id]) => !selected || selected.has(id))
    .map(([, p]) => p);
  participants.push(
    ...seq.attachments.map((a) => ({ path: resolveAlignmentQueryPath(a.path, source) }))
  );
  return resolveRecordedInputIds(root, participants);
}
