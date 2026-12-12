import type { JSONContent } from '@tiptap/core';
import { isAbsolutePathLike } from '@waypoint/scientific-artifacts/shared/path-boundary';
import { canonicalNotebookJson } from '../db/notebook-markdown-codec';
import { deleteUnsavedDraftIfUnchanged, readAllUnsavedDrafts } from '../lib/unsaved-draft-recovery';
import { platform } from '../platform';
import { legacyFileDraftSchema } from '../shared/file-document-legacy-recovery';
import { legacySequenceDraftSchema } from '../shared/sequence-document';
import {
  deleteUnsavedSequenceEntryIfUnchanged,
  readAllUnsavedSequenceEntries,
} from '../features/sequence/unsaved-sequence-recovery';

async function transferDrafts<Entry>(
  entries: Entry[],
  identify: (entry: Entry) => string | null,
  retain: (entry: Entry, id: string) => Promise<void>,
  removeUnchanged: (entry: Entry, serialized: string) => Promise<boolean>,
  complete: (pending: string[]) => Promise<void>
): Promise<void> {
  const pending = new Set<string>();
  for (const entry of entries) {
    const id = identify(entry);
    if (id === null) continue;
    try {
      const serialized = JSON.stringify(entry);
      await retain(entry, id);
      if (!(await removeUnchanged(entry, serialized))) pending.add(id);
    } catch (error) {
      pending.add(id);
      console.warn('[Native recovery] The earlier draft remains in its original store:', error);
    }
  }
  await complete([...pending]);
}

let migration = Promise.resolve();
export function migrateLegacyDocumentDrafts(): Promise<void> {
  const run = migration.then(async () => {
    await transferDrafts(
      await readAllUnsavedDrafts(),
      ({ key }) => {
        if (!key.startsWith('text:') && !key.startsWith('table:')) return null;
        const path = key.slice(key.indexOf(':') + 1);
        if (!isAbsolutePathLike(path))
          throw new Error(
            'A legacy file draft has no unambiguous native path; its original recovery entry is retained.'
          );
        return path;
      },
      async (entry, path) => {
        if (entry.version !== 1)
          throw new Error('The earlier file draft uses an unsupported recovery version.');
        const draft = legacyFileDraftSchema.parse({
          kind: entry.key.startsWith('text:') ? 'text' : 'table',
          path,
          baseline: entry.baseline,
          payload: entry.payload,
        });
        const receipt = await platform().fs.retainLegacyFileDraft(draft);
        if (receipt.retained !== true || !receipt.documentId || !receipt.recoveryId)
          throw new Error('The native owner did not acknowledge the retained draft.');
      },
      (entry, serialized) => deleteUnsavedDraftIfUnchanged(entry.key, serialized),
      (pending) => platform().fs.completeLegacyFileDraftMigration(pending)
    );
    await transferDrafts(
      await readAllUnsavedSequenceEntries(),
      (entry) => entry.documentId,
      async ({ documentId, version, baseline, name, content }) => {
        const draft = legacySequenceDraftSchema.parse({
          documentId,
          version,
          baseline,
          name,
          content,
        });
        const receipt = await platform().fs.retainLegacySequenceDraft(draft);
        if (!receipt.retained || receipt.documentId !== documentId || !receipt.recoveryId)
          throw new Error('The native owner did not acknowledge this retained sequence draft.');
      },
      (entry, serialized) => deleteUnsavedSequenceEntryIfUnchanged(entry.documentId, serialized),
      (pending) => platform().fs.completeLegacySequenceDraftMigration(pending)
    );
    await transferDrafts(
      await readAllUnsavedDrafts(),
      (entry) => (entry.key.startsWith('page:') ? entry.key.slice(5) : null),
      async (entry, documentId) => {
        if (entry.version !== 1 || !entry.payload || typeof entry.payload !== 'object')
          throw new Error('The earlier notebook recovery record is invalid.');
        const snapshot = await platform().notebook.execute({
          documentId,
          operation: { kind: 'inspect-copy' },
        });
        const retained = await platform().notebook.execute({
          documentId,
          expectedRevision: snapshot.revision,
          requestId: crypto.randomUUID(),
          operation: {
            kind: 'retain-legacy-recovery',
            baseline: entry.baseline,
            content: entry.payload as JSONContent,
          },
        });
        if (
          !retained.recovery ||
          canonicalNotebookJson(retained.recovery.content) !== canonicalNotebookJson(entry.payload)
        )
          throw new Error('The native owner did not acknowledge the earlier notebook draft.');
      },
      (entry, serialized) => deleteUnsavedDraftIfUnchanged(entry.key, serialized),
      (pending) => platform().notebook.completeLegacyDraftMigration(pending)
    );
  });
  migration = run.catch(() => {});
  return run;
}
