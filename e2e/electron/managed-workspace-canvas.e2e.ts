// @electron-lane linux
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { assertCanvasHasContentEventually } from '../helpers/canvas-pixel-assertions';
import { expect, fileTreeItemByName, test } from './electron-fixtures';

const recordingDir = join(homedir(), '.waypoint-test', 'e2e-4388-video');
const launchEnvironment: Record<string, string | undefined> = {
  WAYPOINT_E2E_FORCE_SWIFTSHADER: undefined,
  LIBGL_ALWAYS_SOFTWARE: undefined,
  PLAYWRIGHT_GPU_AVAILABLE: '1',
  ELECTRON_DISABLE_GPU: '1',
  DNAFORGE_E2E_RECORD_VIDEO_DIR: recordingDir,
};
const inheritedEnvironment = new Map<string, string | undefined>();
const setEnvironment = (name: string, value: string | undefined): void => {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
};

test.beforeAll(() => {
  mkdirSync(recordingDir, { recursive: true });
  for (const [name, value] of Object.entries(launchEnvironment)) {
    inheritedEnvironment.set(name, process.env[name]);
    setEnvironment(name, value);
  }
});

test.afterAll(() => {
  for (const [name, value] of inheritedEnvironment) setEnvironment(name, value);
});

const PUC19 = readFileSync(
  join(__dirname, '../../test-fixtures/sequences/circular/pUC19.gb'),
  'utf8'
);
const BCIF_BYTES = readFileSync(
  join(__dirname, '../../test-fixtures/structure-complexes/rcsb/1FS0.bcif')
);
const VIEW_NAME = '1FS0.dnaforge-molecular.json';

type TestBridge = { openWorkspaceFolder?: (path: string) => Promise<unknown> };

test.describe('managed workspace canvas', () => {
  test('an imported sequence paints and its molecular view draws', async ({
    page,
    electronApp,
  }) => {
    test.setTimeout(120_000);
    const sourceDir = mkdtempSync(join(homedir(), '.waypoint-test', 'e2e-4388-src-'));
    writeFileSync(join(sourceDir, 'pUC19.gb'), PUC19);
    writeFileSync(join(sourceDir, '1FS0.bcif'), BCIF_BYTES);
    try {
      await page.waitForFunction(
        () => Boolean((window as unknown as { __test?: TestBridge }).__test?.openWorkspaceFolder),
        null,
        { timeout: 20_000 }
      );
      await page.evaluate(
        (src) => (window as unknown as { __test: TestBridge }).__test.openWorkspaceFolder!(src),
        sourceDir
      );
      const realUserData = (await electronApp.evaluate(({ app }) =>
        app.getPath('userData')
      )) as string;
      const managedRoot = join(realUserData, 'managed-workspaces');
      await expect
        .poll(() => (existsSync(managedRoot) ? readdirSync(managedRoot).length : 0), {
          timeout: 20_000,
          message: 'managed repo was not created on mount',
        })
        .toBeGreaterThan(0);
      const repoPath = join(managedRoot, readdirSync(managedRoot)[0], 'repo');
      await expect
        .poll(() => existsSync(join(repoPath, VIEW_NAME)), {
          timeout: 30_000,
          message: 'binary CIF was not converted into a molecular view',
        })
        .toBe(true);

      const projectTree = page.locator(`[data-workspace-root-path="${repoPath}"]`);
      if (!(await projectTree.isVisible())) await page.getByTestId('files-button').click();
      await expect(projectTree).toBeVisible();
      const projectHeader = projectTree.getByRole('treeitem').first();
      if ((await projectHeader.getAttribute('aria-expanded')) !== 'true') {
        await projectHeader.click();
      }

      const sequenceRow = projectTree.locator(
        '[data-testid="file-tree-item"][data-entry-name="pUC19"]'
      );
      await expect(sequenceRow).toHaveCount(1);
      await sequenceRow.dblclick();
      await page.waitForSelector('[data-testid="sequence-viewer-container"]', { timeout: 15_000 });
      await page.waitForSelector('[data-testid="sequence-wrap-mode"]');

      const sequenceCanvas = page.locator(
        '[data-testid="sequence-viewer-container"] canvas[data-testid="sequence-canvas-main"]'
      );
      await test.info().attach('sequence-canvas', {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
      const renderStatus = await sequenceCanvas
        .first()
        .evaluate((el) => ({
          renderer: el.getAttribute('data-renderer'),
          renderStatus: (el as HTMLElement).dataset.renderStatus ?? null,
        }))
        .catch((error: unknown) => ({ error: String(error) }));
      await test.info().attach('sequence-render-status', {
        body: JSON.stringify(renderStatus, null, 2),
        contentType: 'application/json',
      });

      await assertCanvasHasContentEventually(
        page,
        'sequence-viewer-container',
        {
          canvasSelector: 'canvas[data-testid="sequence-canvas-main"]',
          minNonBackground: 500,
        },
        { timeout: 15_000 }
      );

      const viewRow = fileTreeItemByName(page, VIEW_NAME).first();
      await expect(viewRow).toBeVisible({ timeout: 20_000 });
      await viewRow.dblclick();
      await expect(
        page.getByTestId(/^tab-content-container-(?:structure-view|molecular-document):/).first()
      ).toBeVisible({ timeout: 20_000 });
      await test.info().attach('molecular-canvas', {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
      await expect(page.locator('.molstar-viewer-container canvas:visible').first()).toBeVisible({
        timeout: 20_000,
      });
    } finally {
      rmSync(sourceDir, { recursive: true, force: true });
    }
  });
});
