// @electron-lane linux
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'fs';
import { basename, extname, join } from 'path';
import type { Locator, Page } from '@playwright/test';

import { expect, test as base, fileTreeItemByName } from './electron-fixtures';
import { sequenceDisplayName } from '../../apps/desktop/src/shared/sequence-presentation';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { openRootAddPicker } from './helpers/explorer-add-picker';
import { sequenceFixtureTreeItem } from './helpers/workspace-file-tree-readiness';

const test = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const ws = createTestWorkspace({ name: 'file-explorer-new-menu' });
    const nestedDir = join(ws.dir, 'nested');
    mkdirSync(nestedDir);
    writeFileSync(join(nestedDir, 'inside.txt'), 'inside nested folder\n');
    writeFileSync(join(ws.dir, 'delete-me.txt'), 'delete me\n');
    const kitDir = join(ws.dir, '.forge', 'moclo-kits');
    mkdirSync(kitDir, { recursive: true });
    copyFileSync(
      join(
        __dirname,
        '../../apps/desktop/resources/sample-workspaces/standard-samples/workspace/.forge/moclo-kits/ytk.json'
      ),
      join(kitDir, 'ytk.json')
    );
    const deepDir = join(ws.dir, 'deep', 'level-1', 'level-2', 'level-3', 'level-4');
    mkdirSync(deepDir, { recursive: true });
    writeFileSync(join(deepDir, 'deep-target.txt'), 'deep target\n');

    for (let i = 0; i < 60; i++) {
      writeFileSync(join(deepDir, `aaa-filler-${String(i).padStart(3, '0')}.txt`), `filler ${i}\n`);
    }
    ws.git('add .');
    ws.git('commit -m "Add nested folder"');
    await use(ws);
    ws.cleanup();
  },
});

async function menuItemLabels(menu: Locator) {
  return menu
    .getByRole('menuitem')
    .evaluateAll((items) =>
      items.map(
        (item) =>
          item.getAttribute('data-menu-label') ??
          item.querySelector('.wp-menu-row-label')?.textContent?.trim() ??
          item.textContent?.trim() ??
          ''
      )
    );
}

async function rendererUsesAppleShortcutHints(page: Page) {
  const platformName = await page.evaluate(() => {
    const navigatorWithUserAgentData = navigator as Navigator & {
      userAgentData?: { platform?: string };
    };
    return navigatorWithUserAgentData.userAgentData?.platform ?? navigator.platform ?? '';
  });

  return /Mac|iPhone|iPad|iPod/i.test(platformName);
}

async function openAddPickerFromContext(page: Page, target: Locator) {
  await target.click({ button: 'right' });
  const newItem = page.getByRole('menuitem', { name: 'New…' });
  await expect(newItem).toBeVisible();
  await newItem.click();
  const picker = page.getByTestId('explorer-add-picker');
  await expect(picker).toBeVisible();
  return picker;
}

async function beginDnaSequenceCreate(page: Page, target: Locator) {
  const picker = await openAddPickerFromContext(page, target);
  await picker.getByRole('menuitem', { name: 'DNA sequences' }).click();
  await page
    .getByRole('menu', { name: 'DNA sequences actions' })
    .getByRole('menuitem', { name: 'Create' })
    .click();
}

async function clickContextMenuItem(page: Page, target: Locator, itemName: string) {
  await target.click({ button: 'right' });
  await page.getByRole('menuitem', { name: itemName }).click();
}

async function commitInlineFileTreeRename(page: Page, expectedValue: string) {
  const input = page.locator('[data-testid="file-tree-item"] input');
  await expect(input).toHaveValue(expectedValue);
  await input.press('Enter');
  await expect(input).toHaveCount(0, { timeout: 5000 });
}

async function expectPathExists(path: string, expected: boolean) {
  await expect.poll(() => existsSync(path), { timeout: 10000 }).toBe(expected);
}

async function pressWorkspaceSearchShortcut(page: Page) {
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+F' : 'Control+Shift+F');
}

async function pressLocalFindShortcut(page: Page) {
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+F' : 'Control+F');
}

async function pressNewFolderShortcut(page: Page) {
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+N' : 'Control+Shift+N');
}

async function showExplorerIfNeeded(page: Page, target: Locator) {
  if (await target.isVisible().catch(() => false)) return;
  await page.locator('[data-testid="files-button"]').click();
  await expect(target).toBeVisible({ timeout: 15000 });
}

async function expandNestedFolder(page: Page) {
  const nestedFolder = page.locator('[data-testid="file-tree-item"]').filter({ hasText: 'nested' });
  const insideFile = page
    .locator('[data-testid="file-tree-item"]')
    .filter({ hasText: 'inside.txt' });
  await expect(nestedFolder).toBeVisible({ timeout: 15000 });
  if (!(await insideFile.isVisible().catch(() => false))) {
    await nestedFolder.click();
  }
  await expect(insideFile).toBeVisible({ timeout: 5000 });
  return { nestedFolder, insideFile };
}

async function openSyntheticFileTab(page: Page, entityId: string, label: string) {
  await page.waitForFunction(() => {
    const w = window as unknown as {
      __test?: { getCanvasStore?: () => unknown };
    };
    return Boolean(w.__test?.getCanvasStore);
  });

  await page.evaluate(
    ({ entityId: tabEntityId, label: tabLabel }) => {
      const w = window as unknown as {
        __test?: {
          getCanvasStore?: () => {
            openInFocusedPanel: (type: 'file', entityId: string, label: string) => string;
          };
        };
      };
      const canvasStore = w.__test?.getCanvasStore?.();
      if (!canvasStore) throw new Error('window.__test.getCanvasStore is not available');
      canvasStore.openInFocusedPanel('file', tabEntityId, tabLabel);
    },
    { entityId, label }
  );
}

function fileTreeItemByPath(page: Page, path: string) {
  const cssPath = path.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return page.locator(`[data-testid="file-tree-item"][data-entry-path="${cssPath}"]`);
}

async function instrumentNativeScrollIntoView(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __e2eScrollIntoViewCalls: unknown[] };
    w.__e2eScrollIntoViewCalls = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (
      this: Element,
      ...args: Parameters<Element['scrollIntoView']>
    ) {
      w.__e2eScrollIntoViewCalls.push(args[0] ?? true);
      return original.apply(this, args);
    };
  });
}

async function nativeScrollIntoViewCalls(page: Page) {
  return page.evaluate(
    () => (window as unknown as { __e2eScrollIntoViewCalls?: unknown[] }).__e2eScrollIntoViewCalls
  );
}

test.describe('File explorer New menu', () => {
  test('from-schema drafts stay transient until a drawer schema choice makes them dirty', async ({
    page,
    workspace,
  }) => {
    const openSchemaDraft = async () => {
      const picker = await openRootAddPicker(page, workspace.dir);
      await picker.getByRole('menuitem', { name: 'Assembly' }).click();
      await page
        .getByRole('menu', { name: 'Assembly actions' })
        .getByRole('menuitem', { name: 'From schema…' })
        .click();
      await expect(page.getByText('Untitled Assembly', { exact: true }).last()).toBeVisible();

      const kit = page.getByRole('combobox', { name: 'Assembly kit' });
      await kit.click();
      await expect(
        page.getByRole('listbox', { name: 'Assembly kit' }).getByRole('option', {
          name: /^Yeast Toolkit \(YTK\)/,
        })
      ).toBeVisible();
      await kit.press('Escape');
      await expect(page.getByRole('combobox', { name: 'Assembly schema' })).toHaveCount(0);
      return kit;
    };

    const selectYtkSchema = async (kit: Locator) => {
      await kit.click();
      await page
        .getByRole('listbox', { name: 'Assembly kit' })
        .getByRole('option', { name: /^Yeast Toolkit \(YTK\)/ })
        .click();
      const schema = page.getByRole('combobox', { name: 'Assembly schema' });
      await expect(schema).toBeVisible();
      await expect(schema.getByRole('option', { name: 'Cassette vector' })).toBeAttached();
      await schema.selectOption({ label: 'Cassette vector' });

      const parts = page.getByTestId('assembly-part-card');
      const junctions = page.getByTestId('moclo-drawer-schema-junction');
      await expect(parts).toHaveCount(7);
      await expect(junctions).toHaveCount(7);
      await expect(page.locator('input[aria-label^="Junction after "]')).toHaveCount(0);
      expect(
        await junctions.evaluateAll((items) =>
          items.map((item) => ({
            label: item.getAttribute('aria-label'),
            strands: Array.from(item.children).map((strand) => strand.textContent),
          }))
        )
      ).toEqual([
        { label: 'Schema junction AACG', strands: ['AACG', 'TTGC'] },
        { label: 'Schema junction GCTG', strands: ['GCTG', 'CGAC'] },
        { label: 'Schema junction TACA', strands: ['TACA', 'ATGT'] },
        { label: 'Schema junction GAGT', strands: ['GAGT', 'CTCA'] },
        { label: 'Schema junction CCGA', strands: ['CCGA', 'GGCT'] },
        { label: 'Schema junction CAAT', strands: ['CAAT', 'GTTA'] },
        { label: 'Schema junction CCCT', strands: ['CCCT', 'GGGA'] },
      ]);
    };

    const untitledArtifact = join(workspace.dir, 'Untitled Assembly.wpdesign.json');
    await openSchemaDraft();
    expect(existsSync(untitledArtifact)).toBe(false);
    await page.getByRole('button', { name: 'Close Untitled Assembly' }).click();
    await expect(page.getByText('Do you want to save changes?')).toHaveCount(0);
    expect(existsSync(untitledArtifact)).toBe(false);

    const kit = await openSchemaDraft();
    await selectYtkSchema(kit);
    await expect(page.getByLabel('Unsaved changes')).toBeVisible();
    await page.getByTestId('design-rename-button').click();
    const nameInput = page.getByTestId('design-name-input');
    await nameInput.fill('Saved schema assembly');
    await nameInput.press('Enter');
    await expect(page.getByLabel('Unsaved changes')).toBeVisible();
    await page.getByRole('button', { name: 'Close Saved schema assembly' }).click();
    await page.getByRole('button', { name: 'Save', exact: true }).click();

    const savedArtifact = join(workspace.dir, 'Saved schema assembly.wpdesign.json');
    await expectPathExists(savedArtifact, true);
    const payload = JSON.parse(readFileSync(savedArtifact, 'utf8')) as {
      design?: {
        goldenGateSchema?: { name?: string };
        mocloFactory?: unknown;
      };
    };
    expect(payload.design?.goldenGateSchema?.name).toBe('Cassette vector');
    expect(payload.design?.mocloFactory).toBeUndefined();
    await expect(page.getByText('Do you want to save changes?')).toHaveCount(0);
  });

  test('files sidebar starts at the project header without the deprecated app header', async ({
    page,
  }) => {
    const sidebar = page.getByTestId('files-sidebar');
    await expect(sidebar).toBeVisible({ timeout: 15000 });
    await expect(sidebar.getByText('Desktop')).toHaveCount(0);
    await expect(sidebar.getByRole('heading', { name: 'DNAForge' })).toHaveCount(0);
    await expect(sidebar.getByRole('button', { name: 'New workspace item' })).toHaveCount(0);

    await expect(sidebar.getByText('WORKSPACE')).toHaveCount(0);
    await expect(sidebar.getByTestId('project-header-switcher')).toHaveCount(0);
    await expect(sidebar.getByText('Projects', { exact: true })).toBeVisible();
    await expect(sidebar.getByRole('button', { name: 'Manage projects' })).toBeVisible();

    await expect(sidebar.getByRole('button', { name: 'New…', exact: true })).toHaveCount(0);
  });

  test('folder context exposes New Folder, New File submenu, and Find in Folder...', async ({
    page,
    workspace,
  }) => {
    const rootFolder = page.locator(`button[role="treeitem"][data-entry-path="${workspace.dir}"]`);
    await expect(rootFolder).toBeVisible({ timeout: 15000 });

    await rootFolder.click({ button: 'right' });
    const rootMenu = page.getByRole('menu', {
      name: new RegExp(`File actions for ${basename(workspace.dir)}`),
    });
    await expect(rootMenu).toBeVisible();
    expect(await menuItemLabels(rootMenu)).toEqual(
      expect.arrayContaining(['New Folder', 'New…', 'Find in Folder...'])
    );
    await expect(rootMenu.getByRole('menuitem', { name: 'Notebook Entry' })).toHaveCount(0);
    await expect(rootMenu.getByRole('menuitem', { name: 'Assembly' })).toHaveCount(0);
    const rendererShortcutHintsAreApple = await rendererUsesAppleShortcutHints(page);
    const shortcutHint = (macHint: string, standardHint: string) =>
      rendererShortcutHintsAreApple ? macHint : standardHint;
    await expect(
      rootMenu.getByRole('menuitem', { name: 'New Folder' }).getByTestId('context-menu-shortcut')
    ).toHaveText(shortcutHint('⌘⇧N', 'Ctrl+Shift+N'));
    await expect(
      rootMenu
        .getByRole('menuitem', { name: 'Find in Folder...' })
        .getByTestId('context-menu-shortcut')
    ).toHaveCount(0);

    const newFileItem = page.getByRole('menuitem', { name: 'New…' });
    await expect(newFileItem.getByTestId('context-menu-shortcut')).toHaveCount(0);
    await newFileItem.click();
    const picker = page.getByTestId('explorer-add-picker');
    await expect(picker).toBeVisible();
    await expect(picker).toHaveAttribute('data-launch-source', 'context-menu');
    await expect(picker).toHaveAttribute('data-destination-path', workspace.dir);
    await expect(picker.getByTestId('explorer-add-picker-destination')).toContainText(
      `${basename(workspace.dir)}/`
    );
    expect(await menuItemLabels(picker)).toEqual(
      expect.arrayContaining([
        'Notebook Entry',
        'Assembly',
        'DNA sequences',
        'DNA oligos',
        'RNA oligos',
        'Strains',
        'Proteins',
        'More Registry types…',
      ])
    );
    await picker.getByRole('menuitem', { name: 'DNA sequences' }).click();
    expect(await menuItemLabels(page.getByRole('menu', { name: 'DNA sequences actions' }))).toEqual(
      ['Create', 'Import']
    );
  });

  test('Notebook creation uses the shared picker and persists in the selected folder', async ({
    page,
    workspace,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (
        message.type() === 'error' ||
        /Failed to (create notebook|start pending artifact)/i.test(message.text())
      ) {
        errors.push(message.text());
      }
    });

    const nestedPath = join(workspace.dir, 'nested');
    const { nestedFolder } = await expandNestedFolder(page);
    await nestedFolder.click({ button: 'right' });
    const contextMenu = page.getByRole('menu', { name: 'File actions for nested' });
    await expect(contextMenu.getByRole('menuitem', { name: 'Notebook Entry' })).toHaveCount(0);
    await expect(contextMenu.getByRole('menuitem', { name: 'Assembly' })).toHaveCount(0);
    await contextMenu.getByRole('menuitem', { name: 'New…' }).click();

    const picker = page.getByTestId('explorer-add-picker');
    await expect(picker).toHaveAttribute('data-destination-path', nestedPath);
    await expect(picker.getByRole('menuitem', { name: 'Assembly' })).toBeEnabled();
    const notebook = picker.getByRole('menuitem', { name: 'Notebook Entry' });
    await expect(notebook.locator('svg[data-tab-type-icon="page"]')).toBeVisible();
    await notebook.click();
    const actions = page.getByRole('menu', { name: 'Notebook Entry actions' });
    await expect(actions.locator('svg[data-tab-type-icon="page"]')).toBeVisible();
    await actions.getByRole('menuitem', { name: 'Create' }).click();

    const name = 'Picker notebook';
    const input = page.locator('[data-testid="file-tree-item"] input');
    await expect(input).toHaveValue('Untitled');
    await input.fill(name);
    await input.press('Enter');
    await expectPathExists(join(nestedPath, name, '.forge', 'notebook.json'), true);
    await expect(fileTreeItemByPath(page, join(nestedPath, name))).toBeVisible();
    await expect(
      page.locator('[role="tab"][data-tab-type="page"]').filter({ hasText: name })
    ).toBeVisible();
    expect(existsSync(join(workspace.dir, name))).toBe(false);
    expect(errors).toEqual([]);
  });

  test('top-level workspace folders stay collapsed when a selected child is inside them', async ({
    page,
    workspace,
  }) => {
    const rootFolder = page.locator(`button[role="treeitem"][data-entry-path="${workspace.dir}"]`);
    await expect(rootFolder).toBeVisible({ timeout: 15000 });
    const primaryFile = sequenceFixtureTreeItem(page, workspace.dir, workspace.gbFile);
    await expect(primaryFile).toBeVisible({ timeout: 15000 });

    await primaryFile.click();
    await rootFolder.click();

    await expect(rootFolder).toHaveAttribute('aria-expanded', 'false');
    await expect(primaryFile).toHaveCount(0);
  });

  test('file context Delete moves an item through the OS trash path and refreshes the tree', async ({
    page,
    workspace,
  }) => {
    const deletePath = join(workspace.dir, 'delete-me.txt');
    const deleteRow = fileTreeItemByPath(page, deletePath);
    await expect(deleteRow).toBeVisible({ timeout: 15000 });

    await deleteRow.click({ button: 'right' });
    const menu = page.getByRole('menu', { name: /File actions for delete-me\.txt/ });
    await expect(menu).toBeVisible();
    expect(await menuItemLabels(menu)).toContain('Delete');
    await menu.getByRole('menuitem', { name: 'Delete' }).click();

    await expectPathExists(deletePath, false);
    await expect(deleteRow).toHaveCount(0, { timeout: 10000 });
  });

  test('DNA sequence and Folder creation happen inside an expanded folder', async ({
    page,
    workspace,
  }) => {
    const nestedPath = join(workspace.dir, 'nested');
    const { nestedFolder } = await expandNestedFolder(page);

    await beginDnaSequenceCreate(page, nestedFolder);
    await commitInlineFileTreeRename(page, 'Untitled DNA sequence');
    await expectPathExists(
      join(nestedPath, 'Untitled DNA sequence', 'Untitled DNA sequence.gb'),
      true
    );

    await clickContextMenuItem(page, nestedFolder, 'New Folder');
    await commitInlineFileTreeRename(page, 'New Folder');
    expect(statSync(join(nestedPath, 'New Folder')).isDirectory()).toBe(true);

    await expect(
      page.locator('[data-testid="file-tree-item"]').filter({ hasText: 'inside.txt' })
    ).toBeVisible();
  });

  test('Cmd/Ctrl+Shift+N creates a folder only while the Files view is active', async ({
    page,
    workspace,
  }) => {
    const nestedPath = join(workspace.dir, 'nested');
    const { insideFile } = await expandNestedFolder(page);
    await insideFile.click();

    await pressNewFolderShortcut(page);
    const shortcutInput = page.locator('[data-testid="file-tree-rename-input"]');
    await expect(shortcutInput).toHaveValue('New Folder');
    await shortcutInput.fill('Shortcut Folder');
    await shortcutInput.press('Enter');
    await expectPathExists(join(nestedPath, 'Shortcut Folder'), true);

    await page.getByTestId('files-button').click();
    await expect(page.getByTestId('files-sidebar')).toHaveAttribute('aria-hidden', 'true');
    await pressNewFolderShortcut(page);
    await expect(page.locator('[data-testid="file-tree-rename-input"]')).toHaveCount(0);
    await expectPathExists(join(nestedPath, 'New Folder'), false);

    await page.getByTestId('files-button').click();
    await page.getByTestId('lims-button').click();
    await pressNewFolderShortcut(page);
    await expect(page.locator('[data-testid="file-tree-rename-input"]')).toHaveCount(0);
    await expectPathExists(join(nestedPath, 'New Folder'), false);
  });

  test('DNA sequence and Folder creation happen beside an existing file', async ({
    page,
    workspace,
  }) => {
    const nestedPath = join(workspace.dir, 'nested');
    const { insideFile } = await expandNestedFolder(page);

    await beginDnaSequenceCreate(page, insideFile);
    await commitInlineFileTreeRename(page, 'Untitled DNA sequence');
    await expectPathExists(
      join(nestedPath, 'Untitled DNA sequence', 'Untitled DNA sequence.gb'),
      true
    );

    await clickContextMenuItem(page, insideFile, 'New Folder');
    await commitInlineFileTreeRename(page, 'New Folder');
    expect(statSync(join(nestedPath, 'New Folder')).isDirectory()).toBe(true);
  });

  test('Show in Project OPENS the sidebar when it is closed', async ({ page, workspace }) => {
    const rootFolder = page.locator(`button[role="treeitem"][data-entry-path="${workspace.dir}"]`);
    await expect(rootFolder).toBeVisible({ timeout: 15000 });

    const rootName = basename(workspace.dir);
    const relativeEntityId = `${rootName}/deep/level-1/level-2/level-3/level-4/deep-target.txt`;
    await openSyntheticFileTab(page, relativeEntityId, 'deep-target.txt');
    const tab = page.getByRole('tab', { name: 'deep-target.txt' }).last();
    await expect(tab).toBeVisible({ timeout: 10000 });

    await page.getByTestId('files-button').click();
    const sidebar = page.getByTestId('files-sidebar');
    await expect(sidebar).toHaveClass(/invisible/, { timeout: 5000 });

    await tab.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Show in Project' }).click();

    await expect(sidebar, 'Show in Project must open the Explorer').not.toHaveClass(/invisible/, {
      timeout: 5000,
    });
    await expect(rootFolder).toBeVisible({ timeout: 5000 });
  });

  test('Show in Project expands every ancestor, selects the file, and scrolls to it', async ({
    page,
    workspace,
  }) => {
    const rootFolder = page.locator(`button[role="treeitem"][data-entry-path="${workspace.dir}"]`);
    await expect(rootFolder).toBeVisible({ timeout: 15000 });
    await page.addStyleTag({
      content: `
        [data-testid="file-browser-scroll-container"] {
          height: 96px !important;
          max-height: 96px !important;
          min-height: 0 !important;
          flex: 0 0 96px !important;
        }
      `,
    });

    const rootName = basename(workspace.dir);
    const absoluteDeepPath = join(
      workspace.dir,
      'deep',
      'level-1',
      'level-2',
      'level-3',
      'level-4',
      'deep-target.txt'
    );
    const relativeEntityId = `${rootName}/deep/level-1/level-2/level-3/level-4/deep-target.txt`;
    await expect(fileTreeItemByPath(page, absoluteDeepPath)).toHaveCount(0);
    await openSyntheticFileTab(page, relativeEntityId, 'deep-target.txt');

    const tab = page.getByRole('tab', { name: 'deep-target.txt' }).last();
    await expect(tab).toBeVisible({ timeout: 10000 });
    const scrollContainer = page.getByTestId('file-browser-scroll-container');
    await scrollContainer.evaluate((el) => {
      el.scrollTop = 0;
    });

    await instrumentNativeScrollIntoView(page);
    await tab.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Show in Project' }).click();

    for (const ancestor of [
      join(workspace.dir, 'deep'),
      join(workspace.dir, 'deep', 'level-1'),
      join(workspace.dir, 'deep', 'level-1', 'level-2'),
      join(workspace.dir, 'deep', 'level-1', 'level-2', 'level-3'),
      join(workspace.dir, 'deep', 'level-1', 'level-2', 'level-3', 'level-4'),
    ]) {
      await expect(fileTreeItemByPath(page, ancestor)).toBeVisible({ timeout: 10000 });
    }

    const deepFile = fileTreeItemByPath(page, absoluteDeepPath);
    await expect(deepFile).toBeVisible({ timeout: 10000 });
    await expect(deepFile).toHaveAttribute('aria-selected', 'true', { timeout: 5000 });
    await expect
      .poll(() => scrollContainer.evaluate((el) => el.scrollTop), { timeout: 5000 })
      .toBeGreaterThan(0);
    await expect
      .poll(
        async () => {
          const itemBox = await deepFile.boundingBox();
          const containerBox = await scrollContainer.boundingBox();
          if (!itemBox || !containerBox) return Number.POSITIVE_INFINITY;
          const itemCenter = itemBox.y + itemBox.height / 2;
          const containerCenter = containerBox.y + containerBox.height / 2;
          return Math.abs(itemCenter - containerCenter);
        },
        { timeout: 5000 }
      )
      .toBeLessThan(18);

    expect(await nativeScrollIntoViewCalls(page)).toEqual([]);

    const documentMetrics = await page.evaluate(() => ({
      documentHeight: document.documentElement.scrollHeight,
      viewportHeight: document.documentElement.clientHeight,
      windowScrollY: window.scrollY,
    }));
    expect(documentMetrics.documentHeight).toBe(documentMetrics.viewportHeight);
    expect(documentMetrics.windowScrollY).toBe(0);
  });

  test('Show in Project mounts the active library project that owns a closed tab target', async ({
    page,
    workspace,
  }) => {
    const closedSource = createTestWorkspace({ name: 'show-in-workspace-closed-owner' });
    try {
      const rootsBefore = await page.evaluate(() =>
        (
          window as unknown as {
            __test: { getWorkspaceRootPaths: () => string[] };
          }
        ).__test.getWorkspaceRootPaths()
      );
      await page.evaluate(async (sourcePath) => {
        const bridge = (
          window as unknown as {
            __test: { openWorkspaceFolder: (path: string) => Promise<void> };
          }
        ).__test;
        await bridge.openWorkspaceFolder(sourcePath);
      }, closedSource.dir);
      const managedRoot = await expect
        .poll(
          async () => {
            const roots = await page.evaluate(() =>
              (
                window as unknown as {
                  __test: { getWorkspaceRootPaths: () => string[] };
                }
              ).__test.getWorkspaceRootPaths()
            );
            return roots.find((root) => !rootsBefore.includes(root)) ?? null;
          },
          { timeout: 15000 }
        )
        .not.toBeNull()
        .then(async () => {
          const roots = await page.evaluate(() =>
            (
              window as unknown as {
                __test: { getWorkspaceRootPaths: () => string[] };
              }
            ).__test.getWorkspaceRootPaths()
          );
          return roots.find((root) => !rootsBefore.includes(root))!;
        });
      const productName = basename(closedSource.gbFile, extname(closedSource.gbFile));
      const targetPath = join(managedRoot, productName, basename(closedSource.gbFile));
      await expectPathExists(targetPath, true);

      await page.evaluate(async (mountedRoot) => {
        const bridge = (
          window as unknown as {
            __test: {
              setCompatibilityWorkspacePathForTest: (path: string) => Promise<void>;
              setWorkspaceFoldersForTest: (paths: string[]) => Promise<void>;
            };
          }
        ).__test;
        await bridge.setCompatibilityWorkspacePathForTest(mountedRoot);
        await bridge.setWorkspaceFoldersForTest([mountedRoot]);
      }, workspace.dir);
      await expect
        .poll(
          () =>
            page.evaluate(() =>
              (
                window as unknown as {
                  __test: { getWorkspaceRootPaths: () => string[] };
                }
              ).__test.getWorkspaceRootPaths()
            ),
          { timeout: 10000 }
        )
        .toEqual([workspace.dir]);

      await openSyntheticFileTab(page, targetPath, basename(targetPath));
      const tab = page.getByRole('tab', { name: basename(targetPath) }).last();
      await tab.click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Show in Project' }).click();

      await expect(
        page.locator(`button[role="treeitem"][data-entry-path="${managedRoot}"]`),
        'the catalog owner must be mounted before revealing its file'
      ).toBeVisible({ timeout: 15000 });
      const target = fileTreeItemByPath(page, join(managedRoot, productName));
      await expect(target).toBeVisible({ timeout: 10000 });
      await expect(target).toHaveAttribute('aria-selected', 'true', { timeout: 15000 });
    } finally {
      closedSource.cleanup();
    }
  });

  test('creating a new file explicitly reveals the pending node instead of relying on incidental focus scroll', async ({
    page,
  }) => {
    const { nestedFolder } = await expandNestedFolder(page);
    await page.addStyleTag({
      content: `
        [data-testid="file-browser-scroll-container"] {
          height: 60px !important;
          max-height: 60px !important;
          min-height: 0 !important;
          flex: 0 0 60px !important;
        }
      `,
    });
    const scrollContainer = page.getByTestId('file-browser-scroll-container');
    await scrollContainer.evaluate((el) => {
      el.scrollTop = 0;
    });
    await instrumentNativeScrollIntoView(page);

    await beginDnaSequenceCreate(page, nestedFolder);

    const pendingInput = page.locator('[data-testid="file-tree-item"] input');
    await expect(pendingInput).toHaveValue('Untitled DNA sequence');

    await expect
      .poll(() => scrollContainer.evaluate((el) => el.scrollTop), { timeout: 5000 })
      .toBeGreaterThan(0);

    expect(await nativeScrollIntoViewCalls(page)).toEqual([]);
  });

  test('file tree keyboard navigation selects with arrows and opens with Enter', async ({
    page,
    workspace,
  }) => {
    await expandNestedFolder(page);
    const nestedPath = join(workspace.dir, 'nested');
    const insidePath = join(nestedPath, 'inside.txt');
    const nestedFolder = fileTreeItemByPath(page, nestedPath);
    const insideFile = fileTreeItemByPath(page, insidePath);

    await expect(nestedFolder).toBeVisible();
    await expect(insideFile).toBeVisible();

    await insideFile.click();
    await expect(insideFile).toHaveAttribute('aria-selected', 'true');
    await insideFile.press('ArrowUp');
    await expect(nestedFolder).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('tab', { name: 'inside.txt' })).toHaveCount(0);

    await nestedFolder.press('Shift+ArrowDown');
    await expect(nestedFolder).toHaveAttribute('aria-selected', 'true');
    await expect(insideFile).toHaveAttribute('aria-selected', 'true');

    await insideFile.press('Enter');
    await expect(page.getByRole('tab', { name: 'inside.txt' })).toBeVisible({ timeout: 10000 });
  });

  test('workspace search shortcut routes from file tree and sequence tabs without opening AA find', async ({
    page,
    workspace,
  }) => {
    const primaryFileName = sequenceDisplayName(basename(workspace.gbFile));
    const primaryFile = fileTreeItemByName(page, basename(workspace.gbFile));
    await expect(primaryFile).toBeVisible({ timeout: 15000 });

    await primaryFile.click();
    await pressWorkspaceSearchShortcut(page);
    await expect(page.getByPlaceholder('Search pages, sequences, primers...')).toBeVisible();

    await showExplorerIfNeeded(page, primaryFile);
    await primaryFile.dblclick();
    await expect(page.getByRole('tab', { name: primaryFileName })).toBeVisible({ timeout: 10000 });

    await page.getByTestId('sequence-viewer-container').click();
    await pressLocalFindShortcut(page);
    await expect(page.getByPlaceholder('Search DNA bases...')).toBeVisible({ timeout: 10000 });
    await pressLocalFindShortcut(page);
    await expect(page.getByPlaceholder('Search AA or features...')).toBeVisible({
      timeout: 10000,
    });
    await page.keyboard.press('Escape');

    await showExplorerIfNeeded(page, primaryFile);
    await primaryFile.click();
    await pressLocalFindShortcut(page);
    await expect(page.getByPlaceholder('Search DNA bases...')).toHaveCount(0);

    await pressWorkspaceSearchShortcut(page);
    await expect(page.getByPlaceholder('Search pages, sequences, primers...')).toBeVisible();
    await expect(page.getByPlaceholder('Search AA or features...')).toHaveCount(0);
  });

  test('right-click dismissal restores the shared keyboard focus treatment', async ({
    page,
    workspace,
  }) => {
    const primaryFileName = sequenceDisplayName(basename(workspace.gbFile));
    const primaryFile = fileTreeItemByName(page, basename(workspace.gbFile));

    await expect(primaryFile).toBeVisible({ timeout: 15000 });
    await primaryFile.click({ button: 'right' });
    await expect(
      page.getByRole('menu', { name: new RegExp(`File actions for ${primaryFileName}`) })
    ).toBeVisible();

    await page.keyboard.press('Escape');

    await expect(primaryFile).toBeFocused();
    await expect(primaryFile).toHaveAttribute('aria-selected', 'true');
    await expect(primaryFile).toHaveClass(/wp-interactive/);

    const outline = await primaryFile.evaluate((node) => {
      const styles = window.getComputedStyle(node);
      return {
        color: styles.outlineColor,
        style: styles.outlineStyle,
        width: styles.outlineWidth,
      };
    });

    expect(outline.style).toBe('solid');
    expect(outline.width).toBe('2px');
    expect(outline.color).not.toBe('rgba(0, 0, 0, 0)');
  });
});
