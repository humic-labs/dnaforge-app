import { publishNotebookPackageV2 } from '../../db/notebook-package-migration';
import assert from 'node:assert/strict';
import { expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { temporaryDirectoryFixture } from '../../test/fixtures/temporary-directories';
import type { SourceObject } from '../../shared/benchling-migration';
import { buildProjectionPlan } from './projection';
import { notebookFixtureFiles, readNotebookFixture } from '../__tests__/notebook-file-fixture';
import { contentFingerprint } from '../../shared/content-fingerprint';
import { NotebookDocumentModel } from '../../shared/notebook-model/document';

const makeTemporaryDirectory = temporaryDirectoryFixture();
const marker = ' PUBLIC_FIRST_SAVE_MARKER';
const syntheticText = 'Synthetic first-save marker paragraph';
const html =
  '<html><body>' +
  Array.from({ length: 155 }, (_, index) =>
    index === 1
      ? `<p>${syntheticText}</p>`
      : index === 2
        ? '<table><tbody><tr><td>Scientific value 42</td></tr></tbody></table>'
        : index % 3 === 0
          ? `<ul><li>Item ${index}</li></ul>`
          : `<p>Public body ${index}</p>`
  ).join('') +
  '</body></html>';
const synthetic: SourceObject = {
  id: 'etr_PublicFirstSave',
  stableId: 'etr_PublicFirstSave',
  sourceType: 'notebook_entry',
  name: 'Public first-save notebook',
  aliases: [],
  sourceUrl: 'https://benchling.com/example/etr_PublicFirstSave',
  attachmentHashes: [],
  memberships: [],
  metadata: {},
  content: { html, attachments: [] },
  relationships: [],
};
async function importThenFirstSave(source: SourceObject, text: string) {
  const plan = buildProjectionPlan(source, {
    runId: 'raw-first-save',
    capturedAt: '2026-11-06T00:00:00.000Z',
    converterVersion: 'independent-raw-fidelity',
    destination: {
      kind: 'package',
      rootRelativePath: 'Notebook',
      primaryRelativePath: 'Notebook/.forge/notebook.json',
    },
    destinationEntityId: 'raw-first-save-notebook',
  });
  expect(plan.projection).toBe('native');
  const workspaceRoot = await makeTemporaryDirectory('notebook-first-save-');
  for (const file of plan.files) {
    const path = join(workspaceRoot, file.relativePath);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, file.bytes ?? file.text);
  }
  const root = join(workspaceRoot, 'Notebook');
  const before = await readNotebookFixture(root);
  expect(before.parsed.content.content?.length).toBe(155);
  const expected = structuredClone(before.parsed.content);
  const index = expected.content?.findIndex(
    (block) =>
      block.type === 'paragraph' && block.content?.map((node) => node.text ?? '').join('') === text
  );
  assert(index !== undefined && index >= 0);
  const block = expected.content?.[index];
  assert(block?.content?.length);
  const last = block.content.at(-1);
  assert(last && typeof last.text === 'string');
  last.text += marker;
  const model = new NotebookDocumentModel(before.parsed.content, before.parsed.title);
  model.execute({ kind: 'splice-blocks', index, deleteCount: 1, blocks: [block] });
  model.applySteps([]);
  await publishNotebookPackageV2(notebookFixtureFiles, {
    packageRoot: root,
    workspaceRoot,
    id: before.metadata.id,
    title: before.parsed.title,
    content: model.content,
    sourceShape: 'v2-package',
    existingMetadataRaw: await readFile(join(root, '.forge', 'notebook.json'), 'utf8'),
    expectedCanonicalFingerprint: contentFingerprint(before.markdown),
  });
  const after = await readNotebookFixture(root);
  console.info(
    JSON.stringify({
      event: 'first-save-raw-canonical-comparison',
      beforeBlocks: before.parsed.content.content?.length,
      afterBlocks: after.parsed.content.content?.length,
      expectedSha256: createHash('sha256').update(JSON.stringify(expected)).digest('hex'),
      actualSha256: createHash('sha256').update(JSON.stringify(after.parsed.content)).digest('hex'),
    })
  );
  expect(after.parsed.content).toEqual(expected);
}
it('preserves the entire raw canonical document except the intended marker on first Save after a generated public155-block import', async () => {
  await importThenFirstSave(synthetic, syntheticText);
});
