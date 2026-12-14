// @electron-lane linux
import { resolveSequenceDocumentId } from './electron-fixtures';
import {
  nativeWorkflowPrivacy,
  nativeWorkflowResult,
  test as base,
  workflowConsent,
} from './helpers/native-workflow-telemetry';
import { expect, errors } from '@playwright/test';
import { createTestWorkspace } from './fixtures/git-workspace';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';

const FIXTURE = join(
  __dirname,
  '../../apps/desktop/resources/sample-workspaces/standard-samples/workspace',
  'sequences/kits/moclo-cidar/E1010m_CD/E1010m_CD.gb'
);

const SEQ_REL = 'sequences/E1010m_CD.gb';
const PACKAGE_REL = 'sequences/E1010m_CD';
const PRODUCT_NAME = basename(SEQ_REL);

const test = base.extend({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const ws = createTestWorkspace({ name: 'reference-survives-move' });
    const dest = join(ws.dir, SEQ_REL);
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(FIXTURE, dest);
    ws.git('add .');
    ws.git('commit -m "a sequence a scientist will reference"');
    await use(ws);
    ws.cleanup();
  },
});

async function createNotebook(page: import('@playwright/test').Page, root: string, name: string) {
  await page.evaluate(
    async ({ workspaceRoot, title }) => {
      const bridge = window.__test as typeof window.__test & {
        createNotebookArtifact: (context: {
          workspaceRoot: string;
          parentPath: string;
          artifactTitle: string;
          artifactFileName: string;
        }) => Promise<void>;
      };
      await bridge.createNotebookArtifact({
        workspaceRoot,
        parentPath: workspaceRoot,
        artifactTitle: title,
        artifactFileName: title,
      });
    },
    { workspaceRoot: root, title: name }
  );
  await expect(page.getByRole('tab', { name: new RegExp(name) })).toBeVisible({ timeout: 15_000 });
  await page.waitForSelector('.ProseMirror', { timeout: 15_000 });
}

async function waitForCatalogIndexed(
  page: import('@playwright/test').Page,
  workspaceDir: string
): Promise<void> {
  await expect
    .poll(
      async () => {
        const rows = await page.evaluate(
          (pattern) =>
            (
              window as unknown as {
                __test: {
                  queryCatalogFiles: (
                    p: string
                  ) => Promise<Array<{ path: string; status: string; object_uuid: string | null }>>;
                };
              }
            ).__test.queryCatalogFiles(pattern),
          `%/${PACKAGE_REL}`
        );
        const packageRoot = join(workspaceDir, PACKAGE_REL);
        return rows.filter((r) => r.status === 'current' && r.object_uuid && r.path === packageRoot)
          .length;
      },
      {
        timeout: 60_000,
        message:
          'the workspace catalog never indexed the sequence with a durable id, so the ' +
          'picker cannot list it and no reference could carry an objectUuid',
      }
    )
    .toBeGreaterThan(0);
}

async function insertSequenceReference(page: import('@playwright/test').Page) {
  await page.locator('.ProseMirror').click();
  await page.keyboard.type('We cut ');

  await page.keyboard.press('/');
  const slashMenu = page.getByRole('listbox', { name: 'Notebook commands', exact: true });
  await slashMenu.waitFor({ timeout: 10_000 });
  await slashMenu.locator('[role="option"][data-command-name="entity-link:type:sequence"]').click();

  const result = page
    .getByTestId('mention-menu')
    .getByTestId('mention-menu-item')
    .filter({ hasText: 'E1010m_CD' })
    .first();
  await result.waitFor({ timeout: 15_000 });
  await result.click();

  const chip = page.locator('[data-testid="mention-chip"]').first();
  await chip.waitFor({ timeout: 15_000 });
  return chip;
}

function mentionAttrsOf(packageRoot: string): Record<string, unknown>[] {
  const found: Record<string, unknown>[] = [];
  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    const n = node as { type?: string; attrs?: Record<string, unknown>; content?: unknown[] };
    if (n.type === 'mention' && n.attrs) found.push(n.attrs);
    (n.content ?? []).forEach(walk);
  };
  const metadataPath = join(packageRoot, '.forge', 'notebook.json');
  const metadata = JSON.parse(readFileSync(metadataPath, 'utf8')) as { content?: unknown };
  walk(metadata.content);

  const blocksDir = join(packageRoot, '.forge', 'blocks');
  if (existsSync(blocksDir)) {
    for (const name of readdirSync(blocksDir)) {
      if (!name.endsWith('.json')) continue;
      const payload = JSON.parse(readFileSync(join(blocksDir, name), 'utf8')) as { node?: unknown };
      walk(payload.node);
    }
  }
  return found;
}

test('a reference made through the real picker carries a DURABLE identity', async ({
  page,
  workspace,
}) => {
  test.setTimeout(180_000);

  await createNotebook(page, workspace.dir, 'Cloning log');
  await waitForCatalogIndexed(page, workspace.dir);

  const chip = await insertSequenceReference(page);
  await expect(chip).toContainText('E1010m_CD');

  const packageRoot = join(workspace.dir, 'Cloning log');
  const notebookJson = join(packageRoot, '.forge/notebook.json');
  await expect.poll(() => existsSync(notebookJson), { timeout: 20_000 }).toBe(true);
  await expect
    .poll(() => mentionAttrsOf(packageRoot).length, { timeout: 20_000 })
    .toBeGreaterThan(0);

  const [stored] = mentionAttrsOf(packageRoot);

  expect(
    stored.objectUuid,
    `the reference stored no durable id, so it cannot survive a move: ${JSON.stringify(stored)}`
  ).toBeTruthy();

  expect(stored.path, 'the reference must carry a portable path').toBe(PACKAGE_REL);
  expect(String(stored.contentHash ?? '')).toMatch(/^sha256:/);
});

test('a reference survives the workspace being reorganised', async ({
  page,
  workspace,
  workflowCollector,
}) => {
  test.setTimeout(180_000);

  await createNotebook(page, workspace.dir, 'Cloning log');
  await waitForCatalogIndexed(page, workspace.dir);
  const chip = await insertSequenceReference(page);

  const from = join(workspace.dir, PACKAGE_REL);
  const originalMaterial = readFileSync(join(from, PRODUCT_NAME));
  const actualPath = join(workspace.dir, 'sequences', 'kits', basename(PACKAGE_REL));
  mkdirSync(dirname(actualPath), { recursive: true });
  renameSync(from, actualPath);
  workspace.git('add -A');
  workspace.git('commit -m "Reorganise sequences into a kit folder"');

  await page.evaluate(
    (root) =>
      window.dispatchEvent(
        new CustomEvent('waypoint:workspace-files-changed', { detail: { workspaceRoot: root } })
      ),
    workspace.dir
  );

  await page.evaluate(async (root) => {
    await window.__test.waitForWorkspaceReconcileIdle(root);
  }, workspace.dir);
  await expect
    .poll(() =>
      page.evaluate(async (path) => {
        const rows = await window.electronAPI.db.select<Array<{ path: string }>>(
          "SELECT path FROM catalog_entity_files WHERE path = ? AND status = 'current'",
          [path]
        );
        return rows[0]?.path;
      }, actualPath)
    )
    .toBe(actualPath);

  await expect(page.locator('[data-testid="sequence-viewer-container"]')).toHaveCount(0);
  await workflowConsent(page);
  const after = workflowCollector.cursor();
  await chip.click();

  await expect(
    page.locator('[data-testid="sequence-viewer-container"]'),
    'the reference died when the workspace was reorganised — a stored path is an ' +
      'address, and addresses rot. The durable id must be what resolves it.'
  ).toHaveCount(1, { timeout: 20_000 });
  const opened = await nativeWorkflowResult(workflowCollector, after, {
    workflow: 'content',
    action: 'link',
    outcome: 'reference_file_presented',
  });
  const documentId = await resolveSequenceDocumentId(page, actualPath);
  await expect(page.getByTestId('sequence-loaded')).toHaveAttribute('data-document-id', documentId);
  expect(readFileSync(join(actualPath, PRODUCT_NAME))).toEqual(originalMaterial);
  const sequenceTabs = await page.evaluate(() =>
    Object.values(window.__canvasStore.getState().panels).flatMap((panel) =>
      panel.tabs.filter((tab) => tab.type === 'sequence').map((tab) => tab.id)
    )
  );
  expect(sequenceTabs).toHaveLength(1);
  await page.getByRole('tab', { name: /Cloning log/u }).click();
  await expect(chip).toBeVisible();
  const focusCursor = workflowCollector.cursor();
  await chip.click();
  const focused = await nativeWorkflowResult(workflowCollector, focusCursor, {
    workflow: 'content',
    action: 'link',
    outcome: 'reference_file_focused',
  });
  expect(focused.action_id).not.toBe(opened.action_id);
  expect(
    await page.evaluate(() =>
      Object.values(window.__canvasStore.getState().panels).flatMap((panel) =>
        panel.tabs.filter((tab) => tab.type === 'sequence').map((tab) => tab.id)
      )
    )
  ).toEqual(sequenceTabs);
  await expect(page.getByTestId('sequence-loaded')).toHaveAttribute('data-document-id', documentId);
  expect(readFileSync(join(actualPath, PRODUCT_NAME))).toEqual(originalMaterial);
  await nativeWorkflowPrivacy(workflowCollector, [
    workspace.dir,
    from,
    actualPath,
    documentId,
    'Cloning log',
  ]);
  const sourceTab = page.getByRole('tab', { name: /E1010m_CD/u });
  await sourceTab.getByRole('button', { name: /^Close /u }).click();
  await page.getByRole('tab', { name: /Cloning log/u }).click();
  await expect(chip).toBeVisible();
  rmSync(actualPath, { recursive: true });
  expect(existsSync(actualPath)).toBe(false);
  const deletedCursor = workflowCollector.cursor();
  await chip.click();
  const refusedTarget = await nativeWorkflowResult(workflowCollector, deletedCursor, {
    workflow: 'content',
    action: 'link',
    outcome: 'reference_refused',
  });
  expect(refusedTarget).toMatchObject({
    action_phase: 'error',
    workflow_status: 'blocked',
    error_class: 'reference_failed',
    success: false,
    usable_result: false,
    value_delivered: false,
  });
  await expect(page.getByTestId('toast-error').last()).toBeVisible();
  const loadedAfterDeletion = await page
    .getByTestId('sequence-loaded')
    .waitFor({ state: 'visible', timeout: 5_000 })
    .then(() => true)
    .catch((error: unknown) => {
      if (error instanceof errors.TimeoutError) return false;
      throw error;
    });
  expect(loadedAfterDeletion, 'the deleted real reference loaded scientific content').toBe(false);
  await nativeWorkflowPrivacy(workflowCollector, [workspace.dir, actualPath, documentId]);
});
