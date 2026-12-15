// @electron-lane macos-gpu
import { prepareAgentWorkspace } from './helpers/agent-caller-ready';
import {
  coordinateFixtureDigest,
  workspaceFileTreeReadinessEntry,
} from './helpers/workspace-file-tree-readiness';

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { showStructureSequence } from './helpers/structure-viewer-controls';

import {
  _electron,
  expect,
  test as base,
  type ElectronApplication,
  type Page,
} from '@playwright/test';

import {
  cleanupWebGLElectron,
  createWebGLElectronEnv,
  createWebGLUserData,
  ELECTRON_MAIN,
  prepareWebGLPage,
} from './fixtures/webgl-electron';
import {
  MOLSTAR_LIVE_WEBGL_LINUX_CI_SKIP_REASON,
  shouldSkipMolstarLiveWebglOnThisRunner,
} from './fixtures/molstar-live-webgl';
import { createTestWorkspace, fixturePath, type TestWorkspace } from './fixtures/git-workspace';

type MeasuredBox = {
  label: string;
  left: number;
  right: number;
  top: number;
  width: number;
  textWidth: number;
};

type ChainLabelFile = '1BNA.pdb' | '1FS0.pdb';

function coordinateFixtureTreeItem(page: Page, workspaceRoot: string, fileName: ChainLabelFile) {
  const original = fixturePath(fileName === '1BNA.pdb' ? 'structure1bnaPdb' : 'structure1fs0Pdb');
  const entry = workspaceFileTreeReadinessEntry(
    workspaceRoot,
    join(workspaceRoot, fileName),
    coordinateFixtureDigest(original)
  );
  return page.locator(
    `[data-testid="file-tree-item"][data-entry-path=${JSON.stringify(join(workspaceRoot, entry))}]`
  );
}

const test = base.extend<{
  mountedWorkspace: TestWorkspace;
  electronApp: ElectronApplication;
  page: Page;
}>({
  // eslint-disable-next-line no-empty-pattern
  mountedWorkspace: async ({}, use) => {
    const workspace = createTestWorkspace({
      name: 'structure-dna-chain-labels',
      fixture: 'structure1bnaPdb',

      additionalFiles: ['structure1fs0Pdb'],
    });
    try {
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
  electronApp: async ({ mountedWorkspace }, use, testInfo) => {
    const userData = createWebGLUserData(
      `electron-userdata-dna-chain-labels-${process.pid}-${testInfo.workerIndex}`
    );
    let app: ElectronApplication | null = null;
    try {
      const env = createWebGLElectronEnv();
      delete env.ELECTRON_DISABLE_GPU;
      if (process.env.CI && process.platform === 'linux') {
        env.WAYPOINT_E2E_FORCE_SWIFTSHADER = '1';
        env.LIBGL_ALWAYS_SOFTWARE ??= '1';
      }
      app = await _electron.launch({
        args: [
          ELECTRON_MAIN,
          '--e2e',
          `--user-data-dir=${userData}`,
          `--workspace=${mountedWorkspace.dir}`,
          ...(process.env.CI ? ['--no-sandbox'] : []),
        ],
        env,
        timeout: 30_000,
      });
      await use(app);
    } finally {
      await cleanupWebGLElectron(app, userData);
    }
  },
  page: async ({ electronApp, mountedWorkspace }, use) => {
    const page = await electronApp.firstWindow();
    await prepareWebGLPage(page);
    await prepareAgentWorkspace(page, mountedWorkspace.dir);
    const projectFiles = page.getByRole('tree', { name: 'Project files' });
    if (!(await projectFiles.isVisible())) {
      await page.getByTestId('files-button').click();
    }
    await coordinateFixtureTreeItem(page, mountedWorkspace.dir, '1BNA.pdb').waitFor({
      state: 'visible',
      timeout: 30_000,
    });
    await use(page);
  },
});

test.skip(shouldSkipMolstarLiveWebglOnThisRunner(), MOLSTAR_LIVE_WEBGL_LINUX_CI_SKIP_REASON);

async function measureBoxesByChain(page: Page): Promise<Map<string, MeasuredBox[]>> {
  const rows = await page.evaluate(() => {
    const boxes = [...document.querySelectorAll<HTMLElement>('[data-testid^="residue-"]')].filter(
      (box) => box.dataset.chainId && box.dataset.position
    );
    return boxes.map((box) => {
      const rect = box.getBoundingClientRect();
      const label = box.querySelector<HTMLElement>('[data-testid="residue-label"]');
      let textWidth = 0;
      if (label) {
        const range = document.createRange();
        range.selectNodeContents(label);
        textWidth = range.getBoundingClientRect().width;
      }
      return {
        chainId: box.dataset.chainId as string,
        label: (label?.textContent ?? '').trim(),
        left: rect.left,
        right: rect.right,
        top: Math.round(rect.top),
        width: rect.width,
        textWidth,
      };
    });
  });

  const byChain = new Map<string, MeasuredBox[]>();
  for (const { chainId, ...box } of rows) {
    byChain.set(chainId, [...(byChain.get(chainId) ?? []), box]);
  }
  return byChain;
}

function expectNoOverlapWithinLines(boxes: MeasuredBox[]): void {
  const byLine = new Map<number, MeasuredBox[]>();
  for (const box of boxes) {
    byLine.set(box.top, [...(byLine.get(box.top) ?? []), box]);
  }
  for (const [top, line] of byLine) {
    const ordered = [...line].sort((a, b) => a.left - b.left);
    for (let i = 1; i < ordered.length; i += 1) {
      expect(
        ordered[i].left,
        `on line y=${top}, "${ordered[i].label}" starts at ${ordered[i].left} but ` +
          `"${ordered[i - 1].label}" ends at ${ordered[i - 1].right}`
      ).toBeGreaterThanOrEqual(ordered[i - 1].right);
    }
  }
}

async function openStructureFile(
  page: Page,
  workspaceRoot: string,
  fileName: ChainLabelFile
): Promise<void> {
  await coordinateFixtureTreeItem(page, workspaceRoot, fileName).dblclick();
  await page
    .locator('.molstar-viewer-container')
    .first()
    .waitFor({ state: 'visible', timeout: 60_000 });
  await showStructureSequence(page.getByTestId('structure-3d-panel'));
  await page
    .locator('[data-testid^="residue-"]')
    .first()
    .waitFor({ state: 'visible', timeout: 60_000 });
}

test.describe('multi-character monomer labels in the real app', () => {
  test('a DNA chain renders dA/dT/dG/dC without overlapping', async ({
    page,
    mountedWorkspace,
  }) => {
    test.setTimeout(180_000);

    const fixture = readFileSync(
      join(__dirname, '../../test-fixtures/structure-complexes/rcsb/1BNA.pdb'),
      'utf8'
    );
    const compIds = new Set(
      fixture
        .split(/\r?\n/)
        .filter((line) => line.startsWith('ATOM  '))
        .map((line) => line.slice(17, 20).trim())
    );
    expect([...compIds].sort()).toEqual(['DA', 'DC', 'DG', 'DT']);

    await openStructureFile(page, mountedWorkspace.dir, '1BNA.pdb');

    await expect(page.locator('[data-testid^="chain-polymer-type-"]').first()).toHaveText('DNA');

    const byChain = await measureBoxesByChain(page);
    const allBoxes = [...byChain.values()].flat();
    expect(allBoxes.length).toBeGreaterThanOrEqual(12);

    expect(allBoxes.map((box) => box.label).filter((label) => !/^d[ACGT]$/.test(label))).toEqual(
      []
    );

    for (const box of allBoxes) {
      expect(
        box.width,
        `box for "${box.label}" is ${box.width}px but its text needs ${box.textWidth}px`
      ).toBeGreaterThanOrEqual(box.textWidth);
    }
    for (const boxes of byChain.values()) {
      expectNoOverlapWithinLines(boxes);
    }
  });

  test('a protein chain is still exactly 7px per residue', async ({ page, mountedWorkspace }) => {
    test.setTimeout(180_000);

    await openStructureFile(page, mountedWorkspace.dir, '1FS0.pdb');

    const byChain = await measureBoxesByChain(page);
    const allBoxes = [...byChain.values()].flat();
    expect(allBoxes.length).toBeGreaterThan(0);
    expect(allBoxes.map((box) => box.label).filter((label) => label.length !== 1)).toEqual([]);
    for (const box of allBoxes) {
      expect(box.width, `amino-acid box for "${box.label}" is ${box.width}px, expected 7`).toBe(7);
    }
    for (const boxes of byChain.values()) {
      expectNoOverlapWithinLines(boxes);
    }
  });
});
