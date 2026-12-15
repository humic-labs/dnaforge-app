// @electron-lane manual: needs prepared assembly data and WAYPOINT_ASSEMBLY_E2E=1
import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { rmSync } from 'fs';
import { join } from 'path';
import {
  ELECTRON_MAIN,
  cleanupWebGLElectron,
  createWebGLElectronEnv,
  createWebGLUserData,
  prepareWebGLPage,
} from './fixtures/webgl-electron';

const REPO_ROOT = join(__dirname, '../..');
const TEST_FIXTURES_ROOT = join(REPO_ROOT, 'test-fixtures');
const EXPECTED_CHROMS = 24;

interface UnifiedDebug {
  hits: number;
  misses: number;
  fallbacks: number;
  indexedCount: number;
  unifiedReadMs?: number;
  processMs?: number;
}

test.describe('assembly unified-overview warm-load HIT gate', () => {
  test.skip(
    process.env.WAYPOINT_ASSEMBLY_E2E !== '1',
    'Assembly warm-load HIT gate is opt-in (needs the real 24-chrom fixtures); run with WAYPOINT_ASSEMBLY_E2E=1'
  );
  test.setTimeout(120_000);

  let app: ElectronApplication | null = null;
  let userData: string | null = null;

  test.afterEach(async () => {
    await cleanupWebGLElectron(app, userData);
    app = null;
    userData = null;
  });

  test('unified read HITS every chromosome cache — zero session fallbacks', async () => {
    rmSync(join(TEST_FIXTURES_ROOT, '.waypoint', 'genome-index', 'assembly-overview'), {
      recursive: true,
      force: true,
    });
    userData = createWebGLUserData('assembly-warm-open');
    app = await _electron.launch({
      args: [
        ELECTRON_MAIN,
        `--workspace=${TEST_FIXTURES_ROOT}`,
        `--user-data-dir=${userData}`,
        '--e2e',
        ...(process.env.CI ? ['--no-sandbox'] : []),
      ],
      env: createWebGLElectronEnv(),
      timeout: 30_000,
    });

    const page: Page = await app.firstWindow();
    await prepareWebGLPage(page);

    await app.evaluate(async ({ BrowserWindow }, wsPath) => {
      BrowserWindow.getAllWindows()[0]?.webContents.send('workspace:set-path', wsPath);
    }, TEST_FIXTURES_ROOT);
    await expect
      .poll(
        async () => {
          const folders = await page.evaluate(async () => {
            const t = window as unknown as {
              __test?: { getWorkspaceFoldersForTest?: () => Promise<Array<{ path: string }>> };
            };
            return t.__test?.getWorkspaceFoldersForTest?.() ?? [];
          });
          return folders.some((folder) => folder.path === TEST_FIXTURES_ROOT);
        },
        { timeout: 15_000 }
      )
      .toBe(true);

    const opened = await page.evaluate(async () => {
      const t = (
        window as unknown as { __test?: { openReferenceAssembly?: (id: string) => unknown } }
      ).__test;
      if (!t?.openReferenceAssembly)
        return { ok: false, reason: 'no __test.openReferenceAssembly' };
      try {
        return { ok: true, result: await t.openReferenceAssembly('grch38') };
      } catch (e) {
        return { ok: false, reason: String((e as Error)?.message ?? e) };
      }
    });
    expect(opened, JSON.stringify(opened)).toMatchObject({ ok: true });

    const openedAt = Date.now();
    await expect
      .poll(
        () =>
          page.evaluate(
            () =>
              (window as unknown as { __assemblyAnnDebug?: { unified?: UnifiedDebug } })
                .__assemblyAnnDebug?.unified ?? null
          ),
        { timeout: 90_000, message: 'waiting for __assemblyAnnDebug.unified' }
      )
      .not.toBeNull();

    const unified = (await page.evaluate(
      () =>
        (window as unknown as { __assemblyAnnDebug?: { unified?: UnifiedDebug } })
          .__assemblyAnnDebug?.unified ?? null
    )) as UnifiedDebug;
    const perChromSources = await page.evaluate(() => {
      const pc =
        (
          window as unknown as {
            __assemblyAnnDebug?: { perChrom?: Record<string, { source?: string }> };
          }
        ).__assemblyAnnDebug?.perChrom ?? {};
      const counts: Record<string, number> = {};
      for (const v of Object.values(pc)) {
        const s = v?.source ?? 'unknown';
        counts[s] = (counts[s] ?? 0) + 1;
      }
      return counts;
    });
    const unifiedWallMs = Date.now() - openedAt;

    console.log(
      `[assembly-warm-open] unified=${JSON.stringify(unified)} perChromSources=${JSON.stringify(
        perChromSources
      )} unifiedReadMs=${unified.unifiedReadMs} processMs=${unified.processMs} endToEndWallMs=${unifiedWallMs}`
    );

    expect(unified.indexedCount).toBe(EXPECTED_CHROMS);
    expect(unified.hits).toBe(EXPECTED_CHROMS);
    expect(unified.fallbacks).toBe(0);
    expect(unified.misses).toBe(0);
    expect(perChromSources['session-fallback'] ?? 0).toBe(0);
    expect(perChromSources['unified-cache'] ?? 0).toBe(EXPECTED_CHROMS);
  });
});
