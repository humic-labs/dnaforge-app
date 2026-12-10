// @electron-lane linux
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test as base } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { openRootAddPicker } from './helpers/explorer-add-picker';

import { openProtocol, protocolPath, seedProtocolEditor } from './helpers/protocol-editor-fixture';

const test = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'document-lifecycle-authority' });
    for (const name of ['First protocol', 'Second protocol']) {
      seedProtocolEditor(workspace.dir, name);
    }
    workspace.git('add .');
    workspace.git('commit -m "document lifecycle acceptance fixture"');
    await use(workspace);
    workspace.cleanup();
  },
});

test('protein edit participates in cancel and save before closing', async ({
  page,
  workspace,
}) => {
  const picker = await openRootAddPicker(page);
  await picker.getByRole('menuitem', { name: 'Proteins' }).click();
  await page
    .getByRole('menu', { name: 'Proteins actions' })
    .getByRole('menuitem', { name: 'Create' })
    .click();
  const creation = page.getByTestId('protein-creation-tab');
  await creation.getByTestId('protein-draft-name').fill('Lifecycle protein');
  await creation.getByTestId('protein-draft-sequence').fill('MPEPTIDE');
  await creation.getByTestId('protein-draft-save').click();
  const protein = page.getByTestId('protein-sequence-tab');
  await expect(protein).toBeVisible();
  await protein.getByTestId('protein-edit-sequence').click();
  const editor = protein.getByRole('textbox', { name: 'Amino-acid sequence' });
  await editor.fill('MPEPTIDEAC');
  const tab = page.locator('[role="tab"][data-tab-label="Lifecycle protein"]');
  await tab.getByRole('button', { name: 'Close Lifecycle protein' }).click();
  const dialog = page.getByRole('dialog', { name: 'Do you want to save changes?' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(editor).toHaveValue('MPEPTIDEAC');
  await tab.getByRole('button', { name: 'Close Lifecycle protein' }).click();
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(tab).toHaveCount(0);
  const rows = await page.evaluate(() =>
    window.electronAPI.lims.queryEntities({ kind: 'protein', nameLike: 'Lifecycle protein' })
  );
  expect(rows).toHaveLength(1);
  const artifact = rows[0].fields.artifact as { relativePath: string };
  const saved = JSON.parse(readFileSync(join(workspace.dir, artifact.relativePath), 'utf8'));
  expect(saved.fields.sequence.aminoAcids).toBe('MPEPTIDEAC');
  await test.info().attach('protein-save-close-native-file', {
    body: Buffer.from(JSON.stringify(saved)),
    contentType: 'application/json',
  });
});

test('protocol Save in the close dialog persists then closes', async ({
  page,
  workspace,
}) => {
  const document = await openProtocol(page, 'First protocol');
  await document.getByLabel('Document title').fill('Saved by close');
  await page
    .locator('[role="tab"][data-tab-type="scientific-document"][aria-selected="true"]')
    .getByRole('button', { name: /^Close / })
    .click();
  const dialog = page.getByRole('dialog', { name: 'Do you want to save changes?' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('[role="tab"][data-tab-type="scientific-document"]')).toHaveCount(0);
  expect(
    JSON.parse(readFileSync(join(workspace.dir, protocolPath('First protocol')), 'utf8')).title
  ).toBe('Saved by close');
  const reopened = await openProtocol(page, 'First protocol');
  await expect(reopened.getByLabel('Document title')).toHaveValue('Saved by close');
});

test('focused Save leaves the hidden protocol draft unsaved', async ({
  page,
  workspace,
}) => {
  const first = await openProtocol(page, 'First protocol');
  await first.getByLabel('Document title').fill('Hidden unsaved draft');
  const second = await openProtocol(page, 'Second protocol');
  await second.getByLabel('Document title').fill('Focused saved draft');
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
  await expect
    .poll(
      () =>
        JSON.parse(readFileSync(join(workspace.dir, protocolPath('Second protocol')), 'utf8')).title
    )
    .toBe('Focused saved draft');
  expect(
    JSON.parse(readFileSync(join(workspace.dir, protocolPath('First protocol')), 'utf8')).title
  ).toBe('First protocol');
  await openProtocol(page, 'First protocol');
  await expect(
    page.locator('[data-testid="scientific-document-tab"]:visible').getByLabel('Document title')
  ).toHaveValue('Hidden unsaved draft');
  await expect(
    page
      .locator('[data-testid="scientific-document-tab"]:visible')
      .getByText('Unsaved', { exact: true })
  ).toBeVisible();
});

test('a protocol edit made during a native reload survives its result', async ({
  page,
  electronApp,
  workspace,
}) => {
  const document = await openProtocol(page, 'First protocol');
  const path = join(workspace.dir, protocolPath('First protocol'));
  await electronApp.evaluate(({ ipcMain }) => {
    type Handler = (...args: unknown[]) => Promise<unknown>;
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
      ._invokeHandlers;
    const channel = 'scientificDocuments:read';
    const original = handlers.get(channel);
    if (!original) throw new Error('Native scientific document read handler unavailable');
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
    (globalThis as unknown as { documentLifecycleReload: typeof probe }).documentLifecycleReload =
      probe;
    handlers.set(channel, async (...args) => {
      const hold = !probe.entered;
      const result = await original(...args);
      if (hold) {
        probe.entered = true;
        await gate;
        probe.completed = true;
      }
      return result;
    });
  });
  try {
    const external = JSON.parse(readFileSync(path, 'utf8'));
    external.title = 'External revision';
    writeFileSync(`${path}.next`, JSON.stringify(external));
    renameSync(`${path}.next`, path);
    await expect
      .poll(() =>
        electronApp.evaluate(
          () =>
            (globalThis as unknown as { documentLifecycleReload: { entered: boolean } })
              .documentLifecycleReload.entered
        )
      )
      .toBe(true);
    await document.getByLabel('Document title').fill('New local edit');
    await document.getByLabel('Protocol overview').fill('New local overview');
    await electronApp.evaluate(() =>
      (
        globalThis as unknown as { documentLifecycleReload: { release: () => void } }
      ).documentLifecycleReload.release()
    );
    await expect
      .poll(() =>
        electronApp.evaluate(
          () =>
            (globalThis as unknown as { documentLifecycleReload: { completed: boolean } })
              .documentLifecycleReload.completed
        )
      )
      .toBe(true);
    await expect(document.getByLabel('Document title')).toHaveValue('New local edit');
    await expect(document.getByLabel('Protocol overview')).toHaveValue('New local overview');
    await expect(document.getByText('Unsaved', { exact: true })).toBeVisible();
    await document.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(() => JSON.parse(readFileSync(path, 'utf8')).title).toBe('New local edit');
    expect(JSON.stringify(JSON.parse(readFileSync(path, 'utf8')).overview)).toContain(
      'New local overview'
    );
  } finally {
    await electronApp.evaluate(() =>
      (
        globalThis as unknown as { documentLifecycleReload: { restore: () => void } }
      ).documentLifecycleReload.restore()
    );
  }
});
