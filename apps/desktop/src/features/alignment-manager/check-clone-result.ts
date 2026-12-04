import { z } from 'zod';
import { parseSequencePackageDocument, sequencePackagePaths } from '../../db/sequence-package';
import {
  getCatalogEntityForFilePath,
  inferCatalogFileKind,
  registerWorkspaceFile,
} from '../../db/workspace-catalog';
import { platform } from '../../platform';
import { withRendererWorkspaceMutation } from '../../services/workspace-mutation-transaction';
import type { AlignmentSample } from '../../shared/alignment-sample';
import { sequenceDocumentKey } from '../../shared/managed-sequence-document';
import { findContainingPathBoundary, pathRelativeToBoundary } from '../../shared/path-boundary';
import { sha256Hex } from '../../shared/sha256-sync';
import {
  TRACK_VIEW_SCHEMA,
  TRACK_VIEW_SUFFIX,
  type SequenceTrackViewState,
} from '../../shared/track-view';
import type { WorkspaceFolder } from '../../stores/workspaceStore';
import { openTrackView } from '../sequence/public/open-track-view';
import { saveTrackView, sequenceTrackViewSnapshot } from '../sequence/public/track-view-library';
import { useVerificationStore } from './store/store';
import { readSequenceFile } from './utils/alignment-api';
import { findSequencePackageRootForReference } from './utils/stage-alignment-query';

export const cloneCheckResultSchema = z.object({
  referencePath: z.string(),
  sessionId: z.string(),
  reused: z.boolean(),
  operation: z.object({
    id: z.string().nullable(),
    status: z.enum(['active', 'succeeded', 'failed', 'canceled', 'interrupted']),
  }),
  view: z.object({ documentId: z.string(), path: z.string(), tabId: z.string() }).nullable(),
  reads: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      status: z.string(),
      sample: z.object({ id: z.string(), label: z.string() }).optional(),
      identity: z.number(),
      coverageStart: z.number(),
      coverageEnd: z.number(),
      differenceCount: z.number(),
      differences: z.array(
        z.object({
          position: z.number(),
          type: z.enum(['substitution', 'insertion', 'deletion']),
          referenceBase: z.string(),
          alternateBase: z.string(),
          length: z.number(),
        })
      ),
    })
  ),
  warnings: z.array(z.string()),
});

export type CloneCheckResult = z.infer<typeof cloneCheckResultSchema>;
export interface CloneCheckInput {
  folders: WorkspaceFolder[];
  referencePath: string;
  reads: { path: string; sample?: AlignmentSample }[];
}

async function resolveReference(
  path: string,
  root: string,
  name: string
): Promise<SequenceTrackViewState['reference']> {
  const packageRoot = await findSequencePackageRootForReference(path);
  if (packageRoot) {
    const document = parseSequencePackageDocument(
      await platform().fs.readTextFile(sequencePackagePaths(packageRoot).metaPath)
    );
    return { kind: 'managed-sequence', packageRoot, packageId: document.id };
  }
  const entity =
    (await getCatalogEntityForFilePath(path)) ??
    (await withRendererWorkspaceMutation(root, (mutationToken) =>
      registerWorkspaceFile({
        workspaceRoot: root,
        path,
        name,
        fileKind: inferCatalogFileKind(path),
        entityType: 'sequence',
        mutationToken,
      })
    ));
  return { kind: 'catalog-sequence', entityId: entity.id };
}

const pending = new Map<string, Promise<CloneCheckResult>>();

export async function executeCloneCheck(input: CloneCheckInput): Promise<CloneCheckResult> {
  const { folders, referencePath } = input;
  const reads = [...input.reads].sort((a, b) => a.path.localeCompare(b.path));
  const folder = findContainingPathBoundary(folders, referencePath);
  if (
    !folder ||
    folder.pinned ||
    !reads.length ||
    reads.some((read) => findContainingPathBoundary(folders, read.path)?.path !== folder.path)
  )
    throw new Error('Select a writable project containing the reference and all reads.');
  const workspaceRoot = folder.path;
  const entries = await Promise.all(
    reads.map(async (read) => ({
      file: pathRelativeToBoundary(read.path, folder.path),
      hash: 'sha256:' + sha256Hex(await platform().fs.readFile(read.path)),
      sample: read.sample ?? null,
    }))
  );
  const referenceHash = 'sha256:' + sha256Hex(await platform().fs.readFile(referencePath));
  const expectedSourceHashes = new Map(reads.map((read, i) => [read.path, entries[i].hash]));
  expectedSourceHashes.set(referencePath, referenceHash);
  const name = referencePath.split(/[\\/]/).pop()!;
  const ref = await resolveReference(referencePath, folder.path, name);
  const documentId = sequenceDocumentKey(ref);
  const key = sha256Hex(JSON.stringify([documentId, referenceHash, entries]));
  const sessionId = 'clone-check-' + key;
  const current = pending.get(sessionId);
  if (current) return current;
  const run = check(sessionId);
  pending.set(sessionId, run);
  try {
    return await run;
  } finally {
    pending.delete(sessionId);
  }

  async function check(sessionId: string): Promise<CloneCheckResult> {
    const store = useVerificationStore.getState();
    store.registerReferenceSource(documentId, referencePath);
    if (!store.getVerificationState(documentId)) await store.loadSidecar(documentId);
    const getSession = () =>
      useVerificationStore
        .getState()
        .getVerificationState(documentId)
        ?.sessions.find((s) => s.id === sessionId);
    let session = getSession();
    const reused = Boolean(session);
    const warnings: string[] = [];
    if (!session) {
      store.createSession(documentId, {
        id: sessionId,
        name: 'Clone check · ' + name,
        mode: 'one-per-clone',
        queryPaths: reads.map((read) => read.path),
      });
    }
    if (!session?.alignmentOperation) {
      const samples = new Map(
        reads.flatMap((read) => (read.sample ? [[read.path, read.sample] as const] : []))
      );
      try {
        await store.runSessionAlignments(
          documentId,
          sessionId,
          reads.map((read) => read.path),
          samples,
          { preserveSourceFiles: true, expectedSourceHashes }
        );
      } catch (error) {
        if (!getSession()?.alignmentOperation) throw error;
        warnings.push(error instanceof Error ? error.message : 'The alignment job failed.');
      }
      await store.saveSidecar(documentId, { throwOnError: true, preserveStaleChecksum: true });
      session = getSession();
    }
    if (!session) throw new Error('The clone-check session is unavailable.');
    const op = session.alignmentOperation;
    if (op?.attachmentError) warnings.push(op.attachmentError);
    if (!op) warnings.push('The job was interrupted before the app recorded its identifier.');
    const result: CloneCheckResult = {
      sessionId,
      referencePath,
      reused,
      operation: { id: op?.id ?? null, status: op?.status ?? 'interrupted' },
      view: null,
      reads: session.tracks.map((track) => ({
        id: track.id,
        label: track.label,
        status: track.userStatus ?? track.status,
        sample: track.sample,
        identity: track.alignment.identity,
        coverageStart: track.alignment.coverageStart,
        coverageEnd: track.alignment.coverageEnd,
        differenceCount: track.mutations.length,
        differences: track.mutations
          .slice(0, 25)
          .map(({ position, type, referenceBase, alternateBase, length }) => ({
            position,
            type,
            referenceBase,
            alternateBase,
            length,
          })),
      })),
      warnings,
    };
    if (op?.status !== 'succeeded' || !session.tracks.length) return result;
    const viewId = 'track-view-' + key;
    const existing = (await platform().trackViews.list()).views.find(
      (v) => v.document.id === viewId && v.workspaceRoot === workspaceRoot
    );
    let path = existing?.path;
    if (!path) {
      const state: SequenceTrackViewState = {
        reference: ref,
        attachments: [],
        layout: { version: 1, rows: [], tracks: {} },
        alignment: {
          sessionId,
          viewMode: 'stacked',
          selectedTrackId: session.tracks[0].id,
          hiddenTrackIds: [],
          trackIds: session.tracks.map((t) => t.id),
          alignmentVisible: true,
        },
      };
      const saved = await saveTrackView({
        expectedRevision: null,
        destination: {
          workspaceRoot: workspaceRoot,
          path: workspaceRoot + '/Clone check ' + key.slice(0, 16) + TRACK_VIEW_SUFFIX,
        },
        document: {
          ...sequenceTrackViewSnapshot(state, name, (await readSequenceFile(referencePath)).length),
          id: viewId,
          kind: 'track-view',
          schema: TRACK_VIEW_SCHEMA,
          name: session.name,
          createdAt: session.createdAt,
          updatedAt: session.createdAt,
        },
      });
      if (saved.warning) warnings.push(saved.warning);
      path = saved.saved.path;
    }
    result.view = { documentId: viewId, path, tabId: await openTrackView(path) };
    return result;
  }
}
