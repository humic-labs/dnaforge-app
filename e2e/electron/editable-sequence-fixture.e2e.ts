// @electron-lane linux
import { mkdirSync, writeFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { z } from 'zod';
import { expect, test } from './electron-fixtures';
import { enterSequenceEditMode, openEditableSequenceFixture } from './fixtures/editable-sequence';

const draftSchema = z.object({
  sequence: z.string(),
  cursor: z.number(),
  deletedRanges: z.array(z.object({ start: z.number(), end: z.number() })),
  dirty: z.boolean(),
});

async function activeDraft(page: Page) {
  return draftSchema.parse(
    await page.evaluate(() => {
      function record(value: unknown): value is Record<string, unknown> {
        return typeof value === 'object' && value !== null && !Array.isArray(value);
      }
      const bridge: unknown = Reflect.get(window, '__test');
      if (
        !record(bridge) ||
        typeof bridge.getLoadedSequences !== 'function' ||
        typeof bridge.getSequenceStore !== 'function'
      )
        throw new Error('Sequence inspection bridge is unavailable');
      const loaded: unknown = bridge.getLoadedSequences();
      const store: unknown = bridge.getSequenceStore();
      if (
        !record(loaded) ||
        typeof loaded.activeDocumentId !== 'string' ||
        !record(store) ||
        !record(store.sequences) ||
        !record(store.drafts) ||
        !record(store.dirtyPaths)
      )
        throw new Error('Active sequence document is unavailable');
      const documentId = loaded.activeDocumentId;
      const document = store.sequences[documentId];
      const draft = store.drafts[documentId];
      if (!record(document) || !record(draft))
        throw new Error('Active sequence draft is unavailable');
      return {
        sequence: document.sequence,
        cursor: draft.cursor,
        deletedRanges: draft.deletedRanges,
        dirty: store.dirtyPaths[documentId] === true,
      };
    })
  );
}

test('a sequence opened through the shared editable fixture accepts a native Delete', async ({
  page,
}, info) => {
  mkdirSync(info.outputDir, { recursive: true });
  const sourcePath = info.outputPath('editable-fixture.gb');
  writeFileSync(
    sourcePath,
    [
      'LOCUS       EDITABLE_FIXTURE          8 bp    DNA     linear   SYN 01-JAN-2026',
      'DEFINITION  Shared editable sequence fixture ownership.',
      'FEATURES             Location/Qualifiers',
      '     misc_feature    1..4',
      '                     /label="kept"',
      'ORIGIN',
      '        1 ACGTACGT',
      '//',
      '',
    ].join('\n')
  );
  await openEditableSequenceFixture(page, sourcePath);
  await enterSequenceEditMode(page);
  await expect.poll(async () => (await activeDraft(page)).sequence).toBe('ACGTACGT');
  await page.keyboard.press('Home');
  for (let index = 0; index < 6; index++) await page.keyboard.press('ArrowRight');
  await expect.poll(async () => (await activeDraft(page)).cursor).toBe(6);
  await page.keyboard.press('Delete');
  await expect.poll(async () => (await activeDraft(page)).sequence).toBe('ACGTACT');
  const edited = await activeDraft(page);
  expect(edited.deletedRanges).toEqual([{ start: 6, end: 7 }]);
  expect(edited.dirty).toBe(true);
});
