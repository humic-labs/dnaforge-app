// @electron-lane linux
import { readFileSync } from 'node:fs';
import type { SequenceDesign } from '../../apps/desktop/src/features/design/types';
import { collectPageErrors, expect, test } from './electron-fixtures';
import {
  approveExpectedToolMutations,
  createTextSSE,
  createToolCallSSE,
  sendWhenReady,
  setupCapturingToolLLM,
} from './helpers/ai-tool-call-mock';
import { pngAttachment } from '../helpers/test-attachments';

test('a saved-file assembly card opens its canonical native design', async ({
  page,
  workspace,
}) => {
  test.setTimeout(120_000);
  const pageErrors = collectPageErrors(page);
  const saved = await page.evaluate(async (workspaceRoot) => {
    const app = window as unknown as {
      __test: {
        getDesignStore(): {
          createDesign(name: string): string;
          designs: Record<string, SequenceDesign>;
        };
        createDesignArtifactForTest(input: {
          workspaceRoot: string;
          design: SequenceDesign;
          fileName: string;
        }): Promise<{
          artifact: { path: string };
          binding: { path: string; status: string };
        }>;
      };
    };
    const id = app.__test.getDesignStore().createDesign('TamB expression construct');
    const design = app.__test.getDesignStore().designs[id];
    const created = await app.__test.createDesignArtifactForTest({
      workspaceRoot,
      design,
      fileName: 'TamB expression construct.wpdesign.json',
    });
    if (!created.artifact || created.binding.path !== created.artifact.path)
      throw Error('The saved assembly does not have its native file owner.');
    return { id, path: created.artifact.path, name: design.name, version: design.version };
  }, workspace.dir);
  const originalBytes = readFileSync(saved.path, 'utf8');
  await page.getByTestId('ai-tools-button').click();
  await setupCapturingToolLLM(page, [
    createToolCallSSE(
      [
        {
          name: 'create_reference',
          input: {
            entityType: 'assembly',
            displayLabel: saved.name,
            filePath: saved.path,
            locator: `entity://assembly/${saved.id}`,
            data: { designId: saved.id, name: saved.name, version: saved.version },
            deepLinkParams: { designId: saved.id },
          },
        },
      ],
      'Attaching the saved assembly.'
    ),
    createTextSSE('The saved assembly card is ready.'),
  ]);
  await sendWhenReady(page, 'Add the saved assembly as a native reference card here.');
  await approveExpectedToolMutations(page, ['create_reference']);
  const result = page
    .locator(
      '[data-testid="tool-result"][data-tool-name="create_reference"][data-tool-status="completed"]'
    )
    .first();
  await expect(result).toBeAttached({ timeout: 30_000 });
  const chip = page.locator('[data-testid^="ref-chip-"]').filter({ hasText: saved.name });
  await expect(chip).toHaveCount(1);
  await expect(chip).toContainText(saved.name);
  const referenceId = (await chip.getAttribute('data-testid'))?.replace('ref-chip-', '');
  expect(referenceId).toBeTruthy();
  const references = await page.evaluate(
    (id) =>
      window.electronAPI.db.select<Array<{ locator: string }>>(
        'SELECT locator FROM entity_references WHERE id = ?',
        [id]
      ),
    referenceId
  );
  expect(references).toEqual([{ locator: expect.stringMatching(/^git:\/\/.+\.wpdesign\.json$/u) }]);
  await test
    .info()
    .attach('saved-file-assembly-card-before-click', pngAttachment(await page.screenshot()));
  await chip.click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        Object.values(window.__test!.getCanvasStore().panels)
          .flatMap((panel) => panel.tabs)
          .filter((tab) => tab.type === 'design')
          .map((tab) => tab.entityId)
      )
    )
    .toEqual([saved.id]);
  expect(
    await page.evaluate((id) => window.__test!.getDesignStore().designs[id]?.name, saved.id)
  ).toBe(saved.name);
  await expect(page.getByText('Design not found', { exact: true })).toHaveCount(0);
  await expect(page.getByTestId('toast-error')).toHaveCount(0);
  await expect(page.getByTestId('ai-error')).toHaveCount(0);
  expect(readFileSync(saved.path, 'utf8')).toBe(originalBytes);
  expect(pageErrors).toEqual([]);
  await test
    .info()
    .attach('saved-file-assembly-card-opened', pngAttachment(await page.screenshot()));
});
