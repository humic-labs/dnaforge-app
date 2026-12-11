// @electron-lane linux
import { pngAttachment } from '../helpers/test-attachments';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildSequencePackageDocument,
  serializeSequencePackageDocument,
} from '../../apps/desktop/src/db/sequence-package';
import type { AppScenario } from '../../apps/desktop/src/test/scenarios/types';
import { test, expect } from './electron-fixtures';
import { mountedScenarioFolder } from './helpers/mounted-scenario-folder';

type IndexGate = { held: number; completed: number; release: () => void; restore: () => void };

test('Files activates the existing sequence while native project indexing is unfinished', async ({
  page,
  electronApp,
}) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const root = '/mock/test/workspace/existing-sequence-navigation';
  const packageRoot = `${root}/sequences/pUC19`;
  const packageId = `navigation-${randomUUID()}`;
  const document = buildSequencePackageDocument({
    id: packageId,
    name: 'Saved pUC19',
    product: { file: 'source.gb', topology: 'circular' },
  });
  const bases = readFileSync('test-fixtures/sequences/circular/pUC19.gb', 'utf8');
  const scenario: AppScenario = {
    dev: { scenarioId: `sequence-navigation-${randomUUID()}`, initializeGit: true },
    workspace: {
      folders: [{ path: root, name: 'Sequence navigation' }],
      selectedPath: packageRoot,
    },
    files: {
      [`${packageRoot}/source.gb`]: bases,
      [`${packageRoot}/.forge/plasmid.json`]: serializeSequencePackageDocument(document),
      [`${root}/navigation-notes.txt`]: 'Saved navigation notes.\n',
    },
    canvas: {
      tabs: [
        {
          type: 'sequence',
          entityId: packageId,
          label: 'Saved pUC19',
          sequenceDocument: { kind: 'managed-sequence', packageId, packageRoot },
        },
        { type: 'text', entityId: `${root}/navigation-notes.txt`, label: 'Navigation notes' },
      ],
      activeTabIndex: 0,
      layout: 'single',
    },
  };
  await page.waitForFunction(() => typeof window.__scenarios?.applyScenarioDev === 'function');
  await page.evaluate(async (input) => {
    await window.__scenarios!.applyScenarioDev(input);
  }, scenario);
  const actualRoot = (await mountedScenarioFolder(page, 'Sequence navigation')).path;
  expect(actualRoot).toContain('/managed-workspaces/');
  const actualPackage = join(actualRoot, 'sequences', 'pUC19');
  const product = join(actualPackage, 'source.gb');
  const originalFile = readFileSync(product, 'utf8');
  await expect(page.getByTestId('sequence-loaded')).toBeVisible();
  const existing = await page.evaluate(
    (notesPath) => {
      const state = window.__test!.getCanvasStore();
      const panel = state.panels[state.focusedPanelId!];
      const tab = panel.tabs.find((candidate) => candidate.id === panel.activeTabId)!;
      const notes = panel.tabs.find(
        (candidate) => candidate.type === 'text' && candidate.entityId === notesPath
      );
      if (!notes) throw new Error('Saved navigation notes tab is missing');
      return { tabId: tab.id, documentId: tab.entityId, notesTabId: notes.id };
    },
    join(actualRoot, 'navigation-notes.txt')
  );
  const sequenceTab = page.locator(`[role="tab"][data-tab-id=${JSON.stringify(existing.tabId)}]`);
  const notesTab = page.locator(`[role="tab"][data-tab-id=${JSON.stringify(existing.notesTabId)}]`);
  await notesTab.click();
  await expect(notesTab).toHaveAttribute('aria-selected', 'true');
  const sidebar = page.getByTestId('files-sidebar');
  if ((await sidebar.getAttribute('aria-hidden')) === 'true') {
    await page.getByTestId('files-button').click();
  }
  await expect(sidebar).toHaveAttribute('aria-hidden', 'false');
  await expect(page.getByRole('tree', { name: 'Project files' })).toBeVisible();
  const sequenceFolder = page.locator(
    `[role="treeitem"][data-entry-path=${JSON.stringify(join(actualRoot, 'sequences'))}]`
  );
  if ((await sequenceFolder.getAttribute('aria-expanded')) !== 'true') await sequenceFolder.click();
  const row = page.locator(
    `[data-testid="file-tree-item"][data-entry-path=${JSON.stringify(actualPackage)}]`
  );
  await expect(row).toBeVisible();
  await electronApp.evaluate(({ ipcMain }, workspaceRoot) => {
    type Handler = (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>;
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
      ._invokeHandlers;
    const channel = 'workspace:indexManagedCatalogHead';
    const original = handlers.get(channel);
    if (!original) throw new Error('Native workspace index handler is missing');
    let resolve!: () => void;
    let released = false;
    const pending = new Promise<void>((done) => {
      resolve = done;
    });
    const state: IndexGate = {
      held: 0,
      completed: 0,
      release: () => {
        released = true;
        resolve();
      },
      restore: () => handlers.set(channel, original),
    };
    (globalThis as unknown as { __E2E4541: IndexGate }).__E2E4541 = state;
    handlers.set(channel, async (event, ...args) => {
      const request = args[0] as { repoPath?: string; healWorkingTree?: boolean } | undefined;
      const selected = request?.repoPath === workspaceRoot && request.healWorkingTree === false;
      if (selected && !released) {
        state.held++;
        await pending;
      }
      const result = await original(event, ...args);
      if (selected) state.completed++;
      return result;
    });
  }, actualRoot);
  try {
    await row.dblclick();
    await expect
      .poll(() =>
        electronApp.evaluate(
          () => (globalThis as unknown as { __E2E4541: IndexGate }).__E2E4541.held
        )
      )
      .toBeGreaterThan(0);
    await expect(sequenceTab).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('sequence-loaded')).toBeVisible();
    await expect(page.getByTestId('sequence-info-bar')).toContainText('2,686 bp');
    expect(
      await page.evaluate((id) => {
        const state = window.__test!.getCanvasStore();
        return Object.values(state.panels)
          .flatMap((panel) => panel.tabs)
          .filter((tab) => tab.type === 'sequence' && tab.entityId === id).length;
      }, existing.documentId)
    ).toBe(1);
    expect(
      await electronApp.evaluate(
        () => (globalThis as unknown as { __E2E4541: IndexGate }).__E2E4541.completed
      )
    ).toBe(0);
    expect(readFileSync(product, 'utf8')).toBe(originalFile);
    await expect(page.getByTestId('toast-error')).toHaveCount(0);
    expect(errors).toEqual([]);
    await test
      .info()
      .attach(
        'existing-sequence-visible-before-index-finishes',
        pngAttachment(await page.screenshot())
      );
  } finally {
    await electronApp.evaluate(() =>
      (globalThis as unknown as { __E2E4541: IndexGate }).__E2E4541.release()
    );
  }
  await expect
    .poll(() =>
      electronApp.evaluate(
        () => (globalThis as unknown as { __E2E4541: IndexGate }).__E2E4541.completed
      )
    )
    .toBeGreaterThan(0);
  await notesTab.click();
  await row.dblclick();
  await expect(sequenceTab).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('sequence-loaded')).toBeVisible();
  expect(readFileSync(product, 'utf8')).toBe(originalFile);
  await expect(page.getByTestId('toast-error')).toHaveCount(0);
  expect(errors).toEqual([]);
  await electronApp.evaluate(() =>
    (globalThis as unknown as { __E2E4541: IndexGate }).__E2E4541.restore()
  );
});
