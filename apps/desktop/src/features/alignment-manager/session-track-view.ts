import { resolveSequenceDocument } from '../sequence/sequence-document-repository';
import { sequenceDisplayName } from '@waypoint/sequence-utils/sequence-file-types';
import { platform } from '../../platform';
import { hasRetainedSessionView, legacySessionViewRequestKey } from '../../shared/track-view';
import { isPathInsideBoundary } from '../../shared/path-boundary';
import { withRendererWorkspaceMutation } from '../../services/workspace-mutation-transaction';
import {
  getCatalogEntityForFilePath,
  getCatalogEntityForWorkspaceRoot,
  registerWorkspaceFile,
  resolveWorkspaceScope,
  inferCatalogFileKind,
} from '../../db/workspace-catalog';
import {
  sequenceDocumentKey,
  type SequenceDocumentRef,
} from '../../shared/managed-sequence-document';
import { openTrackView } from '../sequence/public/open-track-view';
import { saveCurrentSequenceTrackView } from '../sequence/sequence-track-view';
import { readSequenceFile } from './utils/alignment-api';
import type { VerificationSession } from './types';

export async function openSessionTrackView(input: {
  reference: SequenceDocumentRef;
  referencePath: string;
  workspaceRoot?: string;
  session: VerificationSession;
  cloneCheckKey?: string;
  originalReadPaths?: readonly string[];
  referenceLength?: number;
  openView?: (path: string, expectedDocumentId: string) => Promise<string>;
}) {
  const { reference, referencePath, workspaceRoot, session } = input;
  const open = (saved: { path: string; document: { id: string } }) =>
    input.openView
      ? input.openView(saved.path, saved.document.id)
      : openTrackView(saved.path, { expectedDocumentId: saved.document.id });
  const scope = workspaceRoot ? await resolveWorkspaceScope(workspaceRoot) : 'personal';
  if (!scope)
    throw new Error('The project could not be identified. Reopen it before saving this view.');
  const referenceId = sequenceDocumentKey(reference);
  const library = await platform().trackViews.list();
  const existing = library.views.filter(
    ({ document, workspaceRoot: root }) =>
      (root ?? null) === (workspaceRoot ?? null) &&
      document.reference.assemblyId === referenceId &&
      document.sequenceView?.alignment?.sessionId === session.id
  );
  const expectedKey =
    input.cloneCheckKey ?? legacySessionViewRequestKey(scope, referenceId, session.id);
  const recorded =
    existing.find(({ document }) => document.creationRequest?.id === expectedKey) ??
    (existing.length === 1 ? existing[0] : undefined);
  if (recorded)
    return {
      view: {
        documentId: recorded.document.id,
        path: recorded.path,
        tabId: await open(recorded),
      },
      warning: recorded.warning,
    };
  if (existing.length)
    throw new Error('This alignment has several saved views. Choose one from Saved Track Views.');
  if (hasRetainedSessionView(library, scope, referenceId, session.id))
    throw new Error('This view was removed. Restore its saved file to reopen it.');
  if (library.errors.length)
    throw new Error(
      'The saved view library could not verify whether this alignment already has a view.'
    );
  const paths = [...new Set(input.originalReadPaths ?? [])];
  const inputs = await Promise.all(
    paths.map(async (path) => {
      if (!workspaceRoot || !isPathInsideBoundary(path, workspaceRoot)) return null;
      const known = await getCatalogEntityForFilePath(path);
      if (known) return getCatalogEntityForWorkspaceRoot(known.id, workspaceRoot);
      const fileKind = inferCatalogFileKind(path);
      return withRendererWorkspaceMutation(workspaceRoot, (mutationToken) =>
        registerWorkspaceFile({
          workspaceRoot,
          path,
          name: path.split(/[\\/]/).pop() ?? path,
          fileKind,
          entityType: fileKind === 'trace' ? 'trace' : 'sequence',
          mutationToken,
        })
      );
    })
  );
  const resolved = await resolveSequenceDocument(reference);
  const saved = await saveCurrentSequenceTrackView({
    reference,
    referenceName: sequenceDisplayName(resolved.name ?? resolved.sourcePath),
    length: input.referenceLength ?? (await readSequenceFile(referencePath)).length,
    workspaceRoot,
    name: session.name,
    archived: session.archived,
    sessionId: session.id,
    requestKey: expectedKey,
    requestScope: scope,
    inputSequenceIds: input.originalReadPaths
      ? [...new Set(inputs.flatMap((entity) => (entity ? [entity.id] : [])))]
      : undefined,
  });
  return {
    view: {
      documentId: saved.document.id,
      path: saved.path,
      tabId: await open(saved),
    },
    warning: saved.warning,
  };
}
