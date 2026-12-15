// @electron-lane manual: runs against a packaged app build named by WAYPOINT_APP_PATH

import { expect, test } from '@playwright/test';
import type { ElectronApplication } from '@playwright/test';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

import { launchPackagedElectronOverCdp } from './helpers/packaged-electron-cdp';

const APP_PATH = process.env.WAYPOINT_APP_PATH ? resolve(process.env.WAYPOINT_APP_PATH) : null;

test.skip(
  process.platform !== 'darwin' || !APP_PATH,
  'packaged PDF parser proof requires WAYPOINT_APP_PATH on macOS'
);

test('bundled OpenDataLoader runtime parses semantic PDF elements through production IPC', async () => {
  test.setTimeout(180_000);
  if (!APP_PATH) throw new Error('WAYPOINT_APP_PATH is required');
  const testRoot = join(homedir(), '.waypoint-test');
  mkdirSync(testRoot, { recursive: true });
  const workspace = mkdtempSync(join(testRoot, 'packaged-pdf-parser-workspace-'));
  const userData = mkdtempSync(join(testRoot, 'packaged-pdf-parser-userdata-'));
  const pdfPath = join(workspace, 'paper-protocol-synthetic.pdf');
  copyFileSync(resolve('test-fixtures/documents/paper-protocol-synthetic.pdf'), pdfPath);
  writeFileSync(join(userData, '.welcome-seen'), new Date().toISOString());
  let running: ElectronApplication | null = null;

  try {
    const launched = await launchPackagedElectronOverCdp({
      executablePath: join(APP_PATH, 'Contents', 'MacOS', 'DNAForge'),
      args: [
        `--workspace=${workspace}`,
        `--user-data-dir=${userData}`,
        ...(process.env.CI ? ['--no-sandbox'] : []),
      ],
      env: {
        ...process.env,
        WAYPOINT_TEST: '1',
        ELECTRON_DISABLE_GPU: '1',
        NODE_ENV: 'test',
      },
      timeoutMs: 60_000,
    });
    running = launched.app;
    await launched.page.waitForLoadState('domcontentloaded');
    await launched.page.getByTestId('appbar-right-controls').waitFor({ timeout: 30_000 });

    const extracted = await launched.page.evaluate(
      (path) =>
        window.electronAPI.pdf.extractStructured({
          path,
          pages: [1, 2],
          maxCharacters: 50_000,
        }),
      pdfPath
    );

    expect(extracted.parser).toEqual({
      name: 'opendataloader-pdf',
      version: '2.5.1',
      mode: 'deterministic-local',
      configuration: 'xycut-cluster-safety-on-images-off',
    });
    expect(extracted.pageCount).toBe(2);
    expect(extracted.truncated).toBe(false);
    expect(extracted.pages[0].elements).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          blockId: 'p1-b3',
          kind: 'heading',
          text: 'Protein Purification',
        }),
        expect.objectContaining({
          blockId: 'p1-b4',
          kind: 'paragraph',
          text: expect.stringContaining('Cells were lysed in 20 mM Tris'),
        }),
      ])
    );
    expect(extracted.pages[1].elements).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          blockId: 'p2-b1',
          kind: 'heading',
          text: 'Supplementary Table S3',
        }),
      ])
    );
  } finally {
    await running?.close().catch(() => undefined);
    rmSync(workspace, { recursive: true, force: true });
    rmSync(userData, { recursive: true, force: true });
    rmSync(`${userData}-dev`, { recursive: true, force: true });
  }
});
