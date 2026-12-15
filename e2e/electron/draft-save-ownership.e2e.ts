// @electron-lane linux
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test as base } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';

const DOCUMENT = 'Protocols/Save ownership/.forge/protocol.json';
const test = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'draft-save-ownership' });
    const rich = (text: string) => ({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
    });
    const filePath = join(workspace.dir, DOCUMENT);
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(
      filePath,
      JSON.stringify({
        schema: 'dnaforge.protocol.v1',
        kind: 'protocol',
        id: 'save-ownership',
        title: 'Save ownership',
        editable: true,
        overview: rich('Original overview'),
        steps: [{ id: 'step-a', ordinal: 1, title: 'Prepare', content: rich('Original step') }],
        inputs: [],
        outputs: [],
        links: [],
        version: {
          sourceVersionId: 'local-v1',
          pinnedVersionHash: `sha256:${'a'.repeat(64)}`,
          immutable: false,
          importedAt: '2026-11-02T00:00:00.000Z',
        },
        provenance: {
          immutableSource: false,
          provider: 'dnaforge',
          capturedAt: '2026-11-02T00:00:00.000Z',
        },
      })
    );
    workspace.git('add .');
    workspace.git('commit -m "draft save ownership fixture"');
    await use(workspace);
    workspace.cleanup();
  },
});

test('edits made during a native protocol save remain unsaved until the next save', async ({
  page,
  electronApp,
  workspace,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const parent = page
    .locator('[data-testid="file-tree-item"][data-entry-name="Protocols"]')
    .first();
  await expect(parent).toBeVisible();
  if ((await parent.getAttribute('aria-expanded')) !== 'true') await parent.click();
  await page
    .locator('[data-testid="file-tree-item"]', { hasText: 'Save ownership' })
    .first()
    .dblclick();
  await expect(page.getByTestId('scientific-document-tab')).toBeVisible();
  const title = page.getByLabel('Document title');
  await expect(title).toHaveValue('Save ownership');
  const path = join(workspace.dir, DOCUMENT);
  await electronApp.evaluate(({ ipcMain }, documentPath) => {
    type Handler = (...args: unknown[]) => Promise<unknown>;
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
      ._invokeHandlers;
    const channel = 'fs:writeWorkspaceTextFileAtomic';
    const original = handlers.get(channel);
    if (!original) throw new Error('Native scientific file write handler unavailable');
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const probe = {
      entered: false,
      completed: false,
      release,
      restore: () => {
        release();
        handlers.set(channel, original);
      },
    };
    (globalThis as unknown as { draftSaveOwnership: typeof probe }).draftSaveOwnership = probe;
    handlers.set(channel, async (...args) => {
      const input = args[1] as { path?: string };
      const hold = input?.path === documentPath && !probe.entered;
      if (hold) {
        probe.entered = true;
        await gate;
      }
      const result = await original(...args);
      if (hold) probe.completed = true;
      return result;
    });
  }, path);
  try {
    await title.fill('First saved snapshot');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect
      .poll(() =>
        electronApp.evaluate(
          () =>
            (globalThis as unknown as { draftSaveOwnership: { entered: boolean } })
              .draftSaveOwnership.entered
        )
      )
      .toBe(true);
    await title.fill('Newer unsaved title');
    await page.getByLabel('Protocol overview').fill('Newer unsaved overview');
    await test
      .info()
      .attach('edits-during-save', { body: await page.screenshot(), contentType: 'image/png' });
    await electronApp.evaluate(() =>
      (
        globalThis as unknown as { draftSaveOwnership: { release: () => void } }
      ).draftSaveOwnership.release()
    );
    await expect
      .poll(() =>
        electronApp.evaluate(
          () =>
            (globalThis as unknown as { draftSaveOwnership: { completed: boolean } })
              .draftSaveOwnership.completed
        )
      )
      .toBe(true);
    await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
    await expect(title).toHaveValue('Newer unsaved title');
    await expect(page.getByLabel('Protocol overview')).toHaveValue('Newer unsaved overview');
    await expect(page.getByText('Unsaved', { exact: true })).toBeVisible();
    await expect(page.getByText('Saved', { exact: true })).toHaveCount(0);
    const first = JSON.parse(readFileSync(path, 'utf8'));
    expect(first.title).toBe('First saved snapshot');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();
    await expect(page.getByText('Unsaved', { exact: true })).toHaveCount(0);
    const second = JSON.parse(readFileSync(path, 'utf8'));
    expect(second.title).toBe('Newer unsaved title');
    expect(JSON.stringify(second.overview)).toContain('Newer unsaved overview');
    expect(errors).toEqual([]);
    await test.info().attach('native-saved-snapshots', {
      body: Buffer.from(JSON.stringify({ first, second })),
      contentType: 'application/json',
    });
    await test
      .info()
      .attach('latest-draft-saved', { body: await page.screenshot(), contentType: 'image/png' });
  } finally {
    await electronApp.evaluate(() =>
      (
        globalThis as unknown as { draftSaveOwnership: { restore: () => void } }
      ).draftSaveOwnership.restore()
    );
  }
});
