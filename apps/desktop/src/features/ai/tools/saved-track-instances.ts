import { z } from 'zod';
import { trackStackSchema, trackInstanceCommandSchema } from '@waypoint/genome-data';
import { platform } from '../../../platform';
import { resolveExplicitProjectRoot } from '../../../shared/project-root-selection';
import type { WorkspaceFolder } from '../../../stores/workspaceStore';
import { resultTool, toolFailure } from '../../agent-bridge/tool-result';
import {
  editSavedTrackInstance,
  resolveSavedSequenceTrackDocument,
} from '../../sequence/sequence-track-view';

export const savedTrackInstancesRequest = z
  .object({
    project: z.string().min(1),
    path: z.string().min(1),
    operation: z.discriminatedUnion('type', [
      z.object({ type: z.literal('inspect') }).strict(),
      z
        .object({
          type: z.literal('edit'),
          expectedRevision: z.string().regex(/^[a-f0-9]{64}$/),
          command: trackInstanceCommandSchema,
        })
        .strict(),
    ]),
  })
  .strict();

export const savedTrackInstancesResult = z
  .object({
    ok: z.literal(true),
    id: z.string(),
    revision: z.string(),
    tracks: trackStackSchema,
  })
  .strict();

export function createSavedTrackInstancesTool(folders: WorkspaceFolder[]) {
  return resultTool({
    description:
      'Inspect or edit the track instances in a saved view. Removing a track changes only this view. Inspect first and supply its revision when editing.',
    inputSchema: savedTrackInstancesRequest,
    execute: async ({ project, path, operation }, options) => {
      let submitted = false;
      try {
        const root = resolveExplicitProjectRoot(folders, project);
        if (!root || (root.pinned && operation.type === 'edit'))
          throw new Error('Select a writable project for this edit.');
        const located = await platform().trackViews.command({
          operation: 'inspect',
          project: root.path,
          path,
        });
        if (located.operation !== 'inspect')
          throw new Error('The saved view could not be resolved.');
        let saved = await platform().trackViews.read(located.path);
        if (saved.workspaceRoot !== root.path)
          throw new Error('The saved view belongs to another workspace.');
        let { stack } = await resolveSavedSequenceTrackDocument(saved.document);
        if (operation.type === 'edit') {
          if (saved.revision !== operation.expectedRevision)
            throw new Error('The view changed. Inspect its current revision.');
          if (options.abortSignal?.aborted) throw new Error('The edit was cancelled.');
          submitted = true;
          saved = await editSavedTrackInstance(saved, stack, operation.command);
          ({ stack } = await resolveSavedSequenceTrackDocument(saved.document));
        }
        return {
          ok: true as const,
          id: saved.document.id,
          revision: saved.revision,
          tracks: [...stack],
        };
      } catch (error) {
        return toolFailure({
          code: 'TRACK_INSTANCE_COMMAND_FAILED',
          error: error instanceof Error ? error.message : 'Could not resolve the saved view.',
          stateChanged: submitted ? 'unknown' : false,
          retriable: false,
          partialEffects: [],
        });
      }
    },
  });
}
