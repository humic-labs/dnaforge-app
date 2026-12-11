import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page } from '@playwright/test';
import { canonicalJson } from '../../../apps/desktop/src/shared/canonical-json';
import {
  MOLECULAR_DOCUMENT_SUFFIX,
  parseMolecularDocument,
} from '../../../apps/desktop/src/shared/molecular-document';
import {
  molecularDocumentReferenceSchema,
  molecularDocumentRevision,
} from '../../../apps/desktop/src/shared/molecular-document-reference';

export function readSavedMolecularSnapshot(
  workspaceRoot: string | readonly string[],
  target: unknown
) {
  const reference = molecularDocumentReferenceSchema.parse(target);
  const roots = typeof workspaceRoot === 'string' ? [workspaceRoot] : [...new Set(workspaceRoot)];
  const documents = roots
    .flatMap((root) =>
      readdirSync(root, { recursive: true, encoding: 'utf8' })
        .filter((file) => file.endsWith(MOLECULAR_DOCUMENT_SUFFIX))
        .map((file) => parseMolecularDocument(readFileSync(join(root, file), 'utf8')))
    )
    .filter((document) => document.id === reference.documentId);
  expect(documents, 'The reference must identify exactly one owning document file').toHaveLength(1);
  const document = documents[0];
  const snapshot = molecularDocumentRevision(document, reference.revisionId);
  expect(createHash('sha256').update(canonicalJson(snapshot)).digest('hex')).toBe(
    reference.revisionSha256
  );
  return snapshot;
}

export async function readSavedMolecularSnapshotForReference(
  page: Page,
  workspaceRoot: string | readonly string[],
  referenceId: string
) {
  const reference = await page.evaluate(async (id) => {
    const row = await window.__test.getEntityReferenceForTest(id);
    if (!row?.data) throw Error('The saved document reference is unavailable.');
    return JSON.parse(row.data);
  }, referenceId);
  return readSavedMolecularSnapshot(workspaceRoot, reference);
}
