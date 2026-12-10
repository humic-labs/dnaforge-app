import { onTestFinished } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { JSONContent } from '@tiptap/core';
import type { NativeNotebookRequest } from '../../shared/notebook-document';
import { NativeDocumentCommandError } from '../../shared/native-document-error';
import { NotebookDocumentModel } from '../../shared/notebook-model/document';
import { contentFingerprint } from '../../shared/content-fingerprint';
import {
  NativeNotebookWorkingCopyOwner,
  type NativeNotebookOptions,
  type NativeNotebookRecord,
  type NativeNotebookSource,
} from '../notebook-document-owner';
import {
  publishNotebookPackageV2,
  type SerializablePublishNotebookPackageInput,
} from '../../db/notebook-package-migration';
import { notebookFixtureFiles, readNotebookFixture } from './notebook-file-fixture';

type PackagePublisher = (
  input: SerializablePublishNotebookPackageInput,
  assertCurrent?: () => void
) => Promise<unknown>;

export async function createNotebookPackageFixture(
  id: string,
  title: string,
  content: JSONContent,
  publisherFor: (workspaceRoot: string) => PackagePublisher = () => (input) =>
    publishNotebookPackageV2(
      { ...notebookFixtureFiles, writeWorkspaceTextFileAtomic: undefined },
      input
    ),
  pausePublish?: () => Promise<void>
) {
  const root = mkdtempSync(join(tmpdir(), 'native-notebook-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const publish = publisherFor(root);
  const path = join(root, title);
  const recordPath = join(root, 'recovery.json');
  await publish({
    workspaceRoot: root,
    packageRoot: path,
    id,
    title,
    content,
    sourceShape: 'new-package',
  });
  let enrolled = true,
    writable = true,
    publishes = 0;
  const scope = () => ({
    documentId: id,
    path,
    workspaceRoot: root,
    readOnly: !writable,
    assertCurrent() {
      if (!enrolled)
        throw new NativeDocumentCommandError(
          'WORKSPACE_CHANGED',
          'The project enrollment changed.',
          false
        );
    },
  });
  const load = async (): Promise<NativeNotebookSource> => {
    const current = await readNotebookFixture(path);
    return {
      content: new NotebookDocumentModel(current.parsed.content, current.parsed.title).content,
      title: current.parsed.title,
      fingerprint: contentFingerprint(current.markdown),
      metadataRaw: JSON.stringify(current.metadata),
      preservedPreamble: current.parsed.preservedPreamble,
      preservedTitleProjection: current.parsed.preservedTitleProjection,
      sourceShape: 'v2-package',
    };
  };
  const options: NativeNotebookOptions = {
    resolve: async () => scope(),
    load,
    async publish(current, source, content, title) {
      await pausePublish?.();
      current.assertCurrent();
      const fresh = await load();
      if (fresh.fingerprint !== source.fingerprint)
        throw new NativeDocumentCommandError(
          'NOTEBOOK_EXTERNAL_CONFLICT',
          'The package changed on disk.',
          false
        );
      publishes++;
      await publish(
        {
          workspaceRoot: root,
          packageRoot: path,
          id,
          title,
          content,
          sourceShape: 'v2-package',
          existingMetadataRaw: fresh.metadataRaw,
          expectedCanonicalFingerprint: source.fingerprint,
          preservedPreamble: fresh.preservedPreamble,
          preservedTitleProjection: fresh.preservedTitleProjection,
        },
        current.assertCurrent
      );
      return { source: await load() };
    },
    async loadRecord() {
      try {
        return JSON.parse(readFileSync(recordPath, 'utf8')) as NativeNotebookRecord;
      } catch {
        return undefined;
      }
    },
    async storeRecord(record) {
      writeFileSync(recordPath, JSON.stringify(record));
    },
    async retainedDirty() {
      try {
        const record = JSON.parse(readFileSync(recordPath, 'utf8')) as NativeNotebookRecord;
        return record.dirty ? [{ documentId: id, path }] : [];
      } catch {
        return [];
      }
    },
    normalizePath: (path) => path,
    prepareInsertion: async () => {
      throw new Error('unused');
    },
    search: async () => [],
    list: async () => [],
    create: async () => {
      throw new Error('unused');
    },
  };
  const owner = new NativeNotebookWorkingCopyOwner(options);
  const command = (expectedRevision: string, operation: NativeNotebookRequest['operation']) =>
    owner.execute({ documentId: id, expectedRevision, operation });
  const inspect = () => owner.execute({ documentId: id, operation: { kind: 'inspect-copy' } });
  const awaitSave = (saveCaptureId: string) =>
    owner.execute({ documentId: id, operation: { kind: 'await-save', saveCaptureId } });
  async function captureSaveId(revision: string) {
    const capture = await command(revision, { kind: 'capture-save' });
    if (!capture.saveCaptureId) throw new Error('Expected a Save capture identity');
    return capture.saveCaptureId;
  }
  return {
    root,
    path,
    recordPath,
    inspect,
    command,
    captureSaveId,
    awaitSave,
    options,
    load,
    owner,
    get publishes() {
      return publishes;
    },
    setEnrolled(value: boolean) {
      enrolled = value;
    },
    setWritable(value: boolean) {
      writable = value;
    },
  };
}
