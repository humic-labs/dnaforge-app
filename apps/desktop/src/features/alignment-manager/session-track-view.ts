import { sha256Hex } from '../../shared/sha256-sync';
import { isPathInsideBoundary } from '../../shared/path-boundary';
import { withRendererWorkspaceMutation } from '../../services/workspace-mutation-transaction';
import {
  getCatalogEntityForFilePath,
  registerWorkspaceFile,
  inferCatalogFileKind,
} from '../../db/workspace-catalog';
import type { SequenceDocumentRef } from '../../shared/managed-sequence-document';
import { openTrackView } from '../sequence/public/open-track-view';
import { saveCurrentSequenceTrackView } from '../sequence/sequence-track-view';
import { readSequenceFile } from './utils/alignment-api';
import { resolveAlignmentQueryPath } from './utils/alignment-query-path';
import type { VerificationSession } from './types';

export async function openSessionTrackView(input: {
  reference: SequenceDocumentRef;
  referencePath: string;
  workspaceRoot?: string;
  session: VerificationSession;
  cloneCheckKey?: string;
  referenceLength?: number;
}) {
  const { reference, referencePath, workspaceRoot, session } = input;
  const paths = [
    ...new Set(
      session.tracks.map((track) => resolveAlignmentQueryPath(track.queryPath, referencePath))
    ),
  ];
  const inputs = await Promise.all(
    paths.map(async (path) => {
      const known = await getCatalogEntityForFilePath(path);
      if (
        known ||
        !input.cloneCheckKey ||
        !workspaceRoot ||
        !isPathInsideBoundary(path, workspaceRoot)
      )
        return known;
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
  const saved = await saveCurrentSequenceTrackView({
    reference,
    referenceName: referencePath.split(/[\\/]/).pop() ?? 'Reference',
    length: input.referenceLength ?? (await readSequenceFile(referencePath)).length,
    workspaceRoot,
    name: session.name,
    archived: session.archived,
    sessionId: session.id,
    requestKey:
      input.cloneCheckKey ?? sha256Hex(JSON.stringify([workspaceRoot, reference, session.id])),
    inputSequenceIds: [...new Set(inputs.flatMap((entity) => (entity ? [entity.id] : [])))],
  });
  return {
    view: {
      documentId: saved.document.id,
      path: saved.path,
      tabId: await openTrackView(saved.path),
    },
    warning: saved.warning,
  };
}
