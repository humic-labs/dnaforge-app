// @electron-lane linux
import type { Page } from '@playwright/test';
import { basename } from 'path';
import { expect, resolveSequenceDocumentId, test as base } from './electron-fixtures';
import { createTestWorkspace } from './fixtures/git-workspace';
import {
  resolveMigratedFixtureSequence,
  sequenceFixtureTreeItem,
} from './helpers/workspace-file-tree-readiness';
import { waitForStable } from '../helpers/wait-for-settled';

const test = base.extend({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({
      name: 'sequence-file-tree-open-identity',
      fixture: 'smallCircular',
      additionalFiles: ['linearReference'],
    });
    await use(workspace);
    workspace.cleanup();
  },
});

interface ActiveSequenceReceipt {
  readonly activeDocumentId: string | null;
  readonly activeTabLabel: string | null;
  readonly visibleSequenceInfo: string | null;
}

async function activeSequenceReceipt(page: Page): Promise<ActiveSequenceReceipt> {
  return page.evaluate(() => {
    const state = window.__test!.getCanvasState();
    const focused = state.panels.find((panel) => panel.id === state.focusedPanelId) ?? null;
    const active = focused?.tabs.find((tab) => tab.id === focused.activeTabId) ?? null;
    return {
      activeDocumentId: active?.type === 'sequence' ? active.entityId : null,
      activeTabLabel: active?.type === 'sequence' ? active.label : null,
      visibleSequenceInfo:
        document.querySelector<HTMLElement>('[data-testid="sequence-info-bar"]')?.innerText ?? null,
    };
  });
}

async function assertClickedSequenceIsRendered(args: {
  page: Page;
  filePath: string;
  expectedLength: number;
  workspaceRoot: string;
}): Promise<void> {
  const { page, filePath, expectedLength } = args;
  const productPath = resolveMigratedFixtureSequence(args.workspaceRoot, filePath);
  const expectedDocumentId = await resolveSequenceDocumentId(page, productPath, 'registered');
  const expectedFileName = basename(filePath);
  const row = sequenceFixtureTreeItem(page, args.workspaceRoot, filePath);

  await expect(row, `one file-tree row should own ${filePath}`).toHaveCount(1);
  await row.dblclick();

  await expect
    .poll(() => activeSequenceReceipt(page), {
      timeout: 20_000,
      message: `double-clicking ${expectedFileName} must render that exact document`,
    })
    .toEqual({
      activeDocumentId: expectedDocumentId,
      activeTabLabel: basename(filePath, '.gb'),
      visibleSequenceInfo: expect.stringContaining(`${expectedLength.toLocaleString('en-US')} bp`),
    });

  await expect(page.locator('[data-testid="sequence-loaded"]')).toBeVisible();
}

test('double-click renders the exact clicked sequence across consecutive opens', async ({
  page,
  workspace,
}) => {
  const pUC19 = workspace.gbFile;
  const mg1655Region = workspace.files.find(
    (filePath) => basename(filePath) === 'ecoli-mg1655-region.gb'
  );
  if (!mg1655Region) throw new Error('The two-sequence workspace is missing its MG1655 region.');

  await assertClickedSequenceIsRendered({
    page,
    workspaceRoot: workspace.dir,
    filePath: pUC19,
    expectedLength: 2_686,
  });
  await assertClickedSequenceIsRendered({
    page,
    workspaceRoot: workspace.dir,
    filePath: mg1655Region,
    expectedLength: 78_345,
  });
  await assertClickedSequenceIsRendered({
    page,
    workspaceRoot: workspace.dir,
    filePath: pUC19,
    expectedLength: 2_686,
  });
});

test('the latest double-click remains authoritative when two opens overlap', async ({
  page,
  workspace,
}) => {
  const firstPath = workspace.files.find(
    (filePath) => basename(filePath) === 'ecoli-mg1655-region.gb'
  );
  const latestPath = workspace.gbFile;
  if (!firstPath) throw new Error('The two-sequence workspace is missing its MG1655 region.');

  const latestDocumentId = await resolveSequenceDocumentId(page, latestPath, 'registered');
  const firstRow = sequenceFixtureTreeItem(page, workspace.dir, firstPath);
  const latestRow = sequenceFixtureTreeItem(page, workspace.dir, latestPath);
  await expect(firstRow).toHaveCount(1);
  await expect(latestRow).toHaveCount(1);

  await firstRow.dblclick();
  await latestRow.dblclick();

  await expect
    .poll(() => activeSequenceReceipt(page), {
      timeout: 20_000,
      message: 'an older asynchronous open must not steal focus from the latest double-click',
    })
    .toEqual({
      activeDocumentId: latestDocumentId,
      activeTabLabel: basename(latestPath, '.gb'),
      visibleSequenceInfo: expect.stringContaining('2,686 bp'),
    });

  await waitForStable(
    page,
    () => {
      const state = window.__test!.getCanvasState();
      const focused = state.panels.find((panel) => panel.id === state.focusedPanelId) ?? null;
      const tabCount = state.panels.reduce((total, panel) => total + panel.tabs.length, 0);
      const activeIndex = focused
        ? focused.tabs.findIndex((tab) => tab.id === focused.activeTabId)
        : -1;
      const label = focused?.tabs.find((tab) => tab.id === focused.activeTabId)?.label ?? '';
      let labelHash = 0;
      for (let index = 0; index < label.length; index += 1) {
        labelHash = (labelHash * 31 + label.charCodeAt(index)) % 1_000_003;
      }
      return tabCount * 1_000_000_000 + (activeIndex + 1) * 10_000_000 + labelHash;
    },
    { stableFrames: 40, timeout: 20_000 }
  );
  expect(await activeSequenceReceipt(page)).toEqual({
    activeDocumentId: latestDocumentId,
    activeTabLabel: basename(latestPath, '.gb'),
    visibleSequenceInfo: expect.stringContaining('2,686 bp'),
  });
});
