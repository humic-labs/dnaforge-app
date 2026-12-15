// @electron-lane macos-gpu
import {
  _electron,
  expect,
  test as base,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { readFileSync, writeFileSync } from 'fs';
import { join } from 'path';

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
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { nativeSelectionGreenPixelStats } from './helpers/molstar-native-selection-photons';

const PDB_3OAA = readFileSync(
  join(__dirname, '../../test-fixtures/structure-complexes/rcsb/3OAA.pdb'),
  'utf8'
);
const PDB_3OAA_CHAIN_A = [
  'HEADER    3OAA CHAIN A — RAW DEFAULT MOLSTAR CONTROL',
  ...PDB_3OAA.split(/\r?\n/).filter(
    (line) => (line.startsWith('ATOM  ') || line.startsWith('HETATM')) && line[21] === 'A'
  ),
  'TER',
  'END',
  '',
].join('\n');

const test = base.extend<{
  mountedWorkspace: TestWorkspace;
  electronApp: ElectronApplication;
  page: Page;
}>({
  // eslint-disable-next-line no-empty-pattern
  mountedWorkspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'raw-default-molstar-control' });
    try {
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
  electronApp: async ({ mountedWorkspace }, use, testInfo) => {
    const userData = createWebGLUserData(
      `electron-userdata-default-molstar-${process.pid}-${testInfo.workerIndex}`
    );
    let app: ElectronApplication | null = null;
    try {
      const env = createWebGLElectronEnv();
      delete env.ELECTRON_DISABLE_GPU;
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
  page: async ({ electronApp }, use) => {
    const page = await electronApp.firstWindow();
    await prepareWebGLPage(page);
    await use(page);
  },
});

test.skip(shouldSkipMolstarLiveWebglOnThisRunner(), MOLSTAR_LIVE_WEBGL_LINUX_CI_SKIP_REASON);

test('raw DefaultPluginSpec renders its native green selection @evidence', async ({ page }) => {
  test.setTimeout(120_000);
  const diagnostics = await page.evaluate(
    async ({ pdb }) =>
      (
        window as typeof window & {
          __test: {
            mountDefaultMolstarControlForTest: (
              data: string,
              chain: string,
              authSeqId: number
            ) => Promise<{
              antialiasing: unknown;
              transparency: unknown;
              markerAverage: number | null;
              renderObjectMarkerAverages: number[];
              selectionElementCount: number | null;
            }>;
          };
        }
      ).__test.mountDefaultMolstarControlForTest(pdb, 'A', 57),
    { pdb: PDB_3OAA_CHAIN_A }
  );

  expect(diagnostics.transparency).toBe('wboit');
  expect(diagnostics.antialiasing).toMatchObject({ name: 'smaa' });
  expect(diagnostics.selectionElementCount).toBeGreaterThan(0);

  const canvas = page.getByTestId('default-molstar-control-canvas');
  await expect(canvas).toBeVisible();
  await expect
    .poll(async () => (await nativeSelectionGreenPixelStats(await canvas.screenshot())).count, {
      timeout: 15_000,
      intervals: [100, 250, 500],
    })
    .toBeGreaterThan(100);
  const stats = await nativeSelectionGreenPixelStats(await canvas.screenshot());
  expect(
    stats.count,
    `Raw default Mol* rendered no native green selection: ${JSON.stringify(stats)}`
  ).toBeGreaterThan(100);

  const png = await canvas.screenshot();
  const screenshotPath = test.info().outputPath('raw-default-molstar-A57.png');
  const statsPath = test.info().outputPath('raw-default-molstar-A57-stats.json');
  writeFileSync(screenshotPath, png);
  writeFileSync(statsPath, JSON.stringify(stats, null, 2));
  await test.info().attach('raw-default-molstar-A57.png', {
    path: screenshotPath,
    contentType: 'image/png',
  });
  await test.info().attach('raw-default-molstar-A57-stats.json', {
    path: statsPath,
    contentType: 'application/json',
  });
  console.log(`[Mol* default control] ${JSON.stringify({ diagnostics, photonStats: stats })}`);
});
