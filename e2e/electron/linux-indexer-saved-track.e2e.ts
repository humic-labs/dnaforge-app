// @electron-lane linux
import { execFileSync } from 'node:child_process';
import { constants } from 'node:fs';
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { INTERNAL_TRACK_FIXTURES } from '../../apps/desktop/src/shared/internal-track-fixtures';
import { captureElectronRuntimeDiagnostics, expect, test } from './electron-fixtures';

type Runtime = Window & {
  __test: {
    getCanvasStore(): {
      panels: Record<
        string,
        { activeTabId: string | null; tabs: Array<{ id: string; entityId: string }> }
      >;
    };
  };
  __ucscTrackDebug?: {
    status: string;
    trackIds: string[];
    recordCounts: Record<string, number>;
    recoveringTrackIds?: string[];
  };
};

const MISSING_LINUX_INDEXER = 'dna-indexer-x86_64-unknown-linux-musl ENOENT';

test('saved Figure 4N signals become ready', async ({
  page,
  electronApp,
  userDataProfile,
}) => {
  test.setTimeout(180_000);
  const viewId = 'track-view-pownall-2023-figure-4n';
  const fixtures = Object.values(INTERNAL_TRACK_FIXTURES).filter(({ relativePath }) =>
    relativePath.startsWith('test-fixtures/indexed/danRer11/pownall-figure-4n/')
  );
  expect(fixtures).toHaveLength(4);
  const originalDirectory = await electronApp.evaluate(() => process.cwd());
  const project = await mkdtemp(join(userDataProfile.path, 'figure-4n-'));
  try {
    execFileSync('git', ['init', '--quiet', project]);
    for (const { relativePath } of fixtures) {
      const target = join(project, relativePath);
      await mkdir(dirname(target), { recursive: true });
      await copyFile(
        resolve(__dirname, '../..', relativePath),
        target,
        constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE
      );
    }
    await electronApp.evaluate((_electron, path) => process.chdir(path), project);
    expect(await page.evaluate(() => window.electronAPI.path.projectRoot())).toBe(project);
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+.' : 'Control+Shift+.');
    await page.getByLabel('Filter scenarios').fill('Pownall Figure 4N');
    await page.getByTestId('devpanel-pownall-2023-figure-4n-klf17').focus();
    await page.keyboard.press('Enter');
    await expect(
      page.getByRole('tab', { name: 'Pownall 2023 — Figure 4N recreation' })
    ).toBeVisible({
      timeout: 90_000,
    });
  } finally {
    await electronApp.evaluate((_electron, path) => process.chdir(path), originalDirectory);
    await rm(project, { recursive: true, force: true });
  }
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect
    .poll(
      () =>
        page.evaluate((viewId) => {
          const panels = Object.values((window as Runtime).__test.getCanvasStore().panels);
          if (
            !panels.some((panel) =>
              panel.tabs.some((tab) => tab.id === panel.activeTabId && tab.entityId === viewId)
            )
          )
            return false;
          const debug = (window as Runtime).__ucscTrackDebug;
          return (
            debug?.status === 'ready' &&
            debug.trackIds.length === 4 &&
            debug.trackIds.every((id) => debug.recordCounts[id] > 0) &&
            !debug.recoveringTrackIds?.length
          );
        }, viewId),
      { timeout: 90_000 }
    )
    .toBe(true);
  const saved = await page.evaluate((id) => window.electronAPI.trackViews.read(id), viewId);
  const paths = saved.document.dataTracks.map(({ source }) =>
    source.input?.kind === 'path' ? source.input.path : null
  );
  expect(paths.sort()).toEqual(
    fixtures
      .map(({ relativePath, sha256 }) =>
        join(userDataProfile.path, 'Track assets', sha256, basename(relativePath))
      )
      .sort()
  );
  const signals = await page.evaluate(() => {
    const debug = (window as Runtime).__ucscTrackDebug!;
    return debug.trackIds.map((id) => ({ id, records: debug.recordCounts[id] }));
  });
  await test.info().attach('figure-4n-signals', {
    body: JSON.stringify({ viewId, fixtures, signals }),
    contentType: 'application/json',
  });
  const diagnostics = captureElectronRuntimeDiagnostics(electronApp);
  await test.info().attach('main-log', {
    body: diagnostics,
    contentType: 'text/plain',
  });
  try {
    await test.info().attach('opened-view', {
      body: await page.screenshot({ timeout: 5_000 }),
      contentType: 'image/png',
    });
  } catch (error) {
    await test.info().attach('opened-view-error', {
      body: String(error),
      contentType: 'text/plain',
    });
  }
  expect(diagnostics).not.toContain(MISSING_LINUX_INDEXER);
  expect(diagnostics).not.toContain('Reference asset lock helper could not start');
});
