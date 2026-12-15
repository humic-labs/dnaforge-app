// @electron-lane linux
import { expect } from '@playwright/test';
import {
  nativeWorkflowPrivacy,
  nativeWorkflowResult,
  test as base,
  workflowConsent,
} from './helpers/native-workflow-telemetry';
import { createTestWorkspace } from './fixtures/git-workspace';

const test = base.extend({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const ws = createTestWorkspace({ name: 'notebook-primer-reference' });
    await use(ws);
    ws.cleanup();
  },
});

async function createNotebook(
  page: import('@playwright/test').Page,
  _root: string,
  name: string
): Promise<void> {
  await page.evaluate(async (title) => {
    await window.__test!.seedNotebookReferencePage({ title, refs: [] });
  }, name);
  await expect(page.getByRole('tab', { name: new RegExp(name) })).toBeVisible({ timeout: 15_000 });
  await page.waitForSelector('.ProseMirror', { timeout: 15_000 });
}

test('the real Primer picker creates a chip that opens its exact expanded Registry record', async ({
  page,
  workspace,
  workflowCollector,
}) => {
  test.setTimeout(180_000);
  const primerName = 'Notebook_M13_F';

  await page.waitForFunction(() => Boolean(window.__test), undefined, { timeout: 20_000 });
  const seeded = await page.evaluate(
    async ({ workspaceRoot, name }) => {
      const bridge = window.__test as typeof window.__test & {
        seedNotebookPrimerArtifact: (input: {
          workspaceRoot: string;
          name: string;
          sequence: string;
        }) => Promise<{ primerId: string; registryEntityId: string; relativePath: string }>;
      };
      return bridge.seedNotebookPrimerArtifact({
        workspaceRoot,
        name,
        sequence: 'GTAAAACGACGGCCAGT',
      });
    },
    { workspaceRoot: workspace.dir, name: primerName }
  );

  await createNotebook(page, workspace.dir, 'Primer notebook');
  await page.locator('.ProseMirror').click();
  await page.keyboard.type(`Use @${primerName}`);
  const result = page
    .getByTestId('mention-menu')
    .getByTestId('mention-menu-item')
    .filter({ hasText: primerName })
    .first();
  await expect(result).toBeVisible({ timeout: 15_000 });
  await result.click();

  const mention = page.locator('[data-testid="mention-node"]', { hasText: primerName }).first();
  await expect(mention).toBeVisible({ timeout: 15_000 });
  await expect(mention).toHaveAttribute('data-entity-id', seeded.primerId);
  await expect(mention).toHaveAttribute('data-path', seeded.relativePath);
  const chip = mention.getByTestId('mention-chip');
  await expect(chip).not.toHaveAttribute('data-local-only', 'true');

  await workflowConsent(page);
  const after = workflowCollector.cursor();
  await chip.click();

  await expect(page.getByTestId('lims-panel')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('lims-registry-overlay')).toBeVisible({ timeout: 15_000 });
  const preview = page.getByTestId('lims-registry-preview');
  await expect(preview).toBeVisible({ timeout: 15_000 });
  await expect(preview).toHaveAttribute('data-entity-id', seeded.registryEntityId);
  await expect(preview).toContainText(primerName);
  const shown = await nativeWorkflowResult(workflowCollector, after, {
    workflow: 'content',
    action: 'link',
    outcome: 'reference_registry_presented',
  });
  expect(shown).toMatchObject({ workflow_status: 'viewed', usable_result: true, success: true });
  await expect(page.locator('[data-testid="sequence-viewer-container"]')).toHaveCount(0);
  await nativeWorkflowPrivacy(workflowCollector, [
    workspace.dir,
    primerName,
    seeded.primerId,
    seeded.registryEntityId,
    seeded.relativePath,
    'GTAAAACGACGGCCAGT',
  ]);
});
