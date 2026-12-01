import type Database from 'better-sqlite3';
import { publishTypedSavedText } from './saved-file-publication';
import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import {
  MOLECULAR_DOCUMENT_SCHEMA,
  molecularDocumentSchema,
  serializeMolecularDocument,
  type MolecularDocumentLocation,
  type SaveMolecularDocumentRequest,
  type SavedMolecularDocument,
} from '../shared/molecular-document';
import {
  assertMolecularDocumentSize,
  MOLECULAR_DOCUMENT_MAX_BYTES,
} from '../shared/molecular-storage';
import { supportsMolecularDocumentExtension } from '../shared/molecular-document-extensions';
import { readMolecularDocumentContent } from '../shared/molecular-document-reader';
import { DocumentReadError } from '../shared/document-read-failure';
import { isMolecularDocumentFile } from '../shared/document-availability';
import { inspectBoundedWorkspaceFile } from './benchling-migration/bounded-workspace-file';
import {
  canonicalWorkspacePath,
  writeWorkspaceTextFileAtomicInMain,
} from './primer-artifact-files';
import { withWorkspaceMutation } from './workspace-sync-mutation-lease';

const locationSchema = z
  .object({ path: z.string().min(1), workspaceRoot: z.string().min(1) })
  .strict();
const saveSchema = z
  .object({
    document: molecularDocumentSchema,
    destination: locationSchema,
    expectedRevision: z
      .string()
      .regex(/^[a-f0-9]{64}$/u)
      .nullable(),
  })
  .strict();

async function preservePreUpgradeFile(
  destination: MolecularDocumentLocation,
  expectedRevision: string
): Promise<void> {
  const { candidate } = await canonicalWorkspacePath({
    ...destination,
    allowMissing: false,
    artifactNoun: 'molecular document',
  });
  const bytes = await readFile(candidate, 'utf8');
  if (createHash('sha256').update(bytes).digest('hex') !== expectedRevision)
    throw Error('The molecular document changed before its upgrade. Reload it before saving.');
  if (JSON.parse(bytes).schema === MOLECULAR_DOCUMENT_SCHEMA) return;
  const path = join(
    dirname(destination.path),
    `.${basename(destination.path)}.before-${expectedRevision}`
  );
  try {
    const existing = await canonicalWorkspacePath({
      ...destination,
      path,
      allowMissing: false,
      artifactNoun: 'molecular document upgrade backup',
    });
    if (!(await lstat(existing.candidate)).isFile())
      throw Error('The molecular document upgrade backup is not a regular file.');
    if ((await readFile(existing.candidate, 'utf8')) !== bytes)
      throw Error('The molecular document upgrade backup differs from its original.');
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  await writeWorkspaceTextFileAtomicInMain(
    {
      workspaceRoot: destination.workspaceRoot,
      path,
      content: bytes,
      artifactNoun: 'molecular document upgrade backup',
      mode: 'create',
    },
    { durable: true }
  );
}

export async function readMolecularDocumentFile(
  input: MolecularDocumentLocation
): Promise<SavedMolecularDocument> {
  const location = locationSchema.parse(input);
  if (!isMolecularDocumentFile(location.path))
    throw new Error('This file is not a molecular document.');
  const { root, candidate } = await canonicalWorkspacePath({
    ...location,
    allowMissing: false,
    artifactNoun: 'molecular document',
  });
  const stat = await lstat(candidate);
  if (!stat.isFile()) throw new DocumentReadError('unsupported-format');
  assertMolecularDocumentSize(stat.size);
  return inspectBoundedWorkspaceFile(
    root,
    relative(root, candidate)
      .split(/[\\\\/]/u)
      .join('/'),
    MOLECULAR_DOCUMENT_MAX_BYTES,
    async (bytes) => {
      let text: string;
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch (error) {
        throw new DocumentReadError('malformed', false, { cause: error });
      }
      const document = await readMolecularDocumentContent(text, bytes.byteLength);
      return {
        ...location,
        document,
        revision: createHash('sha256').update(bytes).digest('hex'),
        sizeBytes: bytes.byteLength,
      };
    }
  );
}

export class MolecularDocumentLibrary {
  constructor(
    private readonly store?: {
      db(): Database.Database;
      blobRoot?: string;
      mutationLease?: () => void;
    }
  ) {}

  private withMutation<T>(root: string, operation: () => Promise<T>): Promise<T> {
    return withWorkspaceMutation(root, operation, this.store?.mutationLease);
  }

  async read(input: MolecularDocumentLocation): Promise<SavedMolecularDocument> {
    const location = locationSchema.parse(input);
    return this.withMutation(location.workspaceRoot, () => readMolecularDocumentFile(location));
  }

  async save(input: SaveMolecularDocumentRequest): Promise<SavedMolecularDocument> {
    const request = saveSchema.parse(input);
    const { document, destination, expectedRevision } = request;
    if (!isMolecularDocumentFile(destination.path))
      throw new Error('Choose a molecular document destination.');
    const content = serializeMolecularDocument(document);
    const savedDocument = await readMolecularDocumentContent(
      content,
      Buffer.byteLength(content, 'utf8')
    );
    return this.withMutation(destination.workspaceRoot, async () => {
      if (expectedRevision !== null) {
        const previous = await readMolecularDocumentFile(destination);
        if (previous.revision !== expectedRevision)
          throw new Error(
            'The molecular document changed since it was opened. Reload it before saving.'
          );
        if (previous.document.id !== document.id)
          throw new Error('This file belongs to another molecular document identity.');
        const nextResults = new Map(
          document.history.map((entry) => [entry.referenceId, entry.snapshot])
        );
        for (const entry of previous.document.history) {
          if (!isDeepStrictEqual(nextResults.get(entry.referenceId), entry.snapshot))
            throw new Error('Saved molecular result history cannot be removed or rewritten.');
        }
        const nextSelections = new Map(
          (document.selections ?? []).map((selection) => [selection.id, selection])
        );
        for (const selection of previous.document.selections ?? []) {
          const next = nextSelections.get(selection.id);
          if (!next)
            throw new Error('Saved selections cannot be removed from a molecular document.');
          for (const [index, revision] of selection.revisions.entries())
            if (JSON.stringify(next.revisions[index]) !== JSON.stringify(revision))
              throw new Error('Saved selection revision history cannot be rewritten.');
        }
        for (const [name, extension] of Object.entries(previous.document.extensions ?? {})) {
          if (
            !supportsMolecularDocumentExtension(name, extension.version) &&
            !isDeepStrictEqual(document.extensions?.[name], extension)
          )
            throw Error(`The unsupported extension ${name} must be preserved without changes.`);
        }
        await preservePreUpgradeFile(destination, expectedRevision);
      }
      const db = this.store?.db() ?? (await import('./ipc/database')).getDb();
      const result = await publishTypedSavedText(
        db,
        {
          workspaceRoot: destination.workspaceRoot,
          entityId: document.id,
          workspaceScoped: true,
          path: destination.path,
          content,
          expectedSha256: expectedRevision,
          blobRoot: this.store?.blobRoot,
        },
        (mark) =>
          writeWorkspaceTextFileAtomicInMain(
            {
              workspaceRoot: destination.workspaceRoot,
              path: destination.path,
              content,
              artifactNoun: 'molecular document',
              mode: expectedRevision === null ? 'create' : 'replace',
              ...(expectedRevision === null ? {} : { expectedContentHash: expectedRevision }),
            },
            { durable: true, beforePublish: mark }
          )
      );
      return {
        ...destination,
        document: savedDocument,
        revision: result.contentHash,
        sizeBytes: Buffer.byteLength(content, 'utf8'),
        ...(result.cleanupWarning ? { warning: result.cleanupWarning } : {}),
      };
    });
  }
}
