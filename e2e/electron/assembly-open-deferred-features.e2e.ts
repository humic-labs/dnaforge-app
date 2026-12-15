// @electron-lane manual: needs prepared assembly data and WAYPOINT_ASSEMBLY_E2E=1
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import {
  assertFixtureLaunchCustody,
  closeAndVerifyExited,
  launchFixtureElectron,
} from './electron-fixtures';
import {
  ELECTRON_MAIN,
  cleanupWebGLElectron,
  createWebGLElectronEnv,
  createWebGLUserData,
  prepareWebGLPage,
} from './fixtures/webgl-electron';
import { waitForAnimationWindow, waitForPaintFlush } from '../helpers/wait-for-settled';

const REPO_ROOT = join(__dirname, '../..');
const TEST_FIXTURES_ROOT = join(REPO_ROOT, 'test-fixtures');
const OVERVIEW_CACHE_DIR = join(
  TEST_FIXTURES_ROOT,
  '.waypoint',
  'genome-index',
  'assembly-overview'
);
const RESULTS_DIR = join(REPO_ROOT, 'test-results');
const EXPECTED_CHROMS = 24;
const DETAIL_WINDOW_BP = 50_000;
const PHASE = (process.env.ASSEMBLY_OPEN_PHASE ?? 'warm') as 'cold' | 'warm';

interface UnifiedDebug {
  hits: number;
  misses: number;
  fallbacks: number;
  indexedCount: number;
  unifiedReadMs?: number;
  processMs?: number;
}

test.describe('assembly open — deferred features + texture overview', () => {
  test.skip(
    process.env.WAYPOINT_ASSEMBLY_E2E !== '1',
    'opt-in (needs the real 24-chrom fixtures); WAYPOINT_ASSEMBLY_E2E=1'
  );
  test.setTimeout(300_000);

  let app: ElectronApplication | null = null;
  let userData: string | null = null;

  test.afterEach(async () => {
    if (app) await closeAndVerifyExited(app);
    assertFixtureLaunchCustody();
    await cleanupWebGLElectron(null, userData);
    app = null;
    userData = null;
  });

  test(`open timing + overview-not-blank + zoom-in (phase=${PHASE})`, async () => {
    if (PHASE === 'cold') {
      rmSync(OVERVIEW_CACHE_DIR, { recursive: true, force: true });
    }

    assertFixtureLaunchCustody();
    userData = createWebGLUserData('assembly-open-deferred');
    app = await launchFixtureElectron(userData, {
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

    page.on('console', (msg) => {
      const t = msg.text();
      if (t.includes('[assembly-') || t.includes('texture') || msg.type() === 'error') {
        console.log(`[page:${msg.type()}] ${t}`);
      }
    });

    await prepareWebGLPage(page);

    await page.evaluate(() => {
      (window as unknown as { __webglExposeForTests?: boolean }).__webglExposeForTests = true;
    });
    await app.evaluate(async ({ BrowserWindow }, wsPath) => {
      const win = BrowserWindow.getAllWindows()[0];
      win?.setContentSize?.(1680, 1500);
      win?.webContents.send('workspace:set-path', wsPath);
    }, TEST_FIXTURES_ROOT);
    await waitForPaintFlush(page, 2);

    const openAssembly = async () =>
      page.evaluate(async () => {
        const t = (
          window as unknown as { __test?: { openReferenceAssembly?: (id: string) => unknown } }
        ).__test;
        if (!t?.openReferenceAssembly) return { ok: false, reason: 'no bridge' };
        try {
          return { ok: true, result: await t.openReferenceAssembly('grch38') };
        } catch (e) {
          return { ok: false, reason: String((e as Error)?.message ?? e) };
        }
      });
    const closeAllTabs = async () =>
      page.evaluate(() =>
        (window as unknown as { __test?: { closeAllTabs?: () => void } }).__test?.closeAllTabs?.()
      );
    const texturePngCount = () =>
      existsSync(OVERVIEW_CACHE_DIR)
        ? readdirSync(OVERVIEW_CACHE_DIR).filter((f) => f.endsWith('.png')).length
        : 0;
    const requestMapRender = async () =>
      page.evaluate(() => {
        const c = document.querySelector('[data-testid="indexed-genome-webgl-map"] canvas');
        if (!c) return false;
        const w = window as unknown as {
          __webglFireCameraChange?: (reason: 'scroll' | 'zoom') => void;
          __webglRequestRender?: () => void;
        };
        w.__webglFireCameraChange?.('scroll');
        w.__webglRequestRender?.();
        return true;
      });

    if (PHASE === 'warm' && texturePngCount() === 0) {
      console.log('[assembly-open] warm: no texture yet — priming open to generate-on-miss');
      await page.evaluate(() => {
        (window as unknown as { __assemblyAnnDebug?: unknown }).__assemblyAnnDebug = undefined;
      });
      const prime = await openAssembly();
      expect(prime, JSON.stringify(prime)).toMatchObject({ ok: true });
      await expect
        .poll(
          async () => {
            if (texturePngCount() > 0) return texturePngCount();
            await page.evaluate(() => {
              document
                .querySelector('[data-testid="indexed-genome-visible-viewer"]')
                ?.scrollIntoView({ block: 'center' });
            });
            await requestMapRender();
            return texturePngCount();
          },
          {
            timeout: 180_000,
            intervals: [500, 1000],
            message: 'prewarm did not generate a texture PNG',
          }
        )
        .toBeGreaterThan(0);
      console.log(`[assembly-open] warm prime: texture PNGs now = ${texturePngCount()}`);
      await closeAllTabs();
      await page
        .waitForFunction(
          () => !document.querySelector('[data-testid="indexed-genome-visible-viewer"]'),
          null,
          { timeout: 10_000 }
        )
        .catch(() => waitForPaintFlush(page, 2));
      await page.evaluate(() => {
        (window as unknown as { __assemblyAnnDebug?: unknown }).__assemblyAnnDebug = undefined;
      });
    }

    const t0 = Date.now();
    const opened = await openAssembly();
    expect(opened, JSON.stringify(opened)).toMatchObject({ ok: true });

    await expect
      .poll(
        () =>
          page.evaluate(() =>
            Boolean((window as unknown as { __assemblyAnnDebug?: unknown }).__assemblyAnnDebug)
          ),
        { timeout: 180_000, message: 'waiting for assembly tab to mount (hook ran)' }
      )
      .toBe(true);
    const tabMountedMs = Date.now() - t0;
    const interactiveMs = tabMountedMs;

    const featuresLoadedMs = await page
      .waitForFunction(
        () => {
          const d = (
            window as unknown as {
              __assemblyAnnDebug?: {
                indexedCount?: number;
                perChrom?: Record<string, { phase?: string }>;
                unified?: unknown;
                featuresCache?: { hit?: boolean };
                deferred?: boolean;
              };
            }
          ).__assemblyAnnDebug;
          if (!d) return false;
          if (d.deferred) return true;
          const pc = d.perChrom ?? {};
          const states = Object.values(pc).map((v) => v?.phase);
          const finished = states.filter((s) => s === 'done' || s === 'error').length;
          return (d.indexedCount ?? 0) > 0 && finished >= (d.indexedCount ?? 0);
        },
        null,
        { timeout: 180_000, polling: 120 }
      )
      .then(() => Date.now() - t0)
      .catch(() => -1);

    const axisMountedMs = await page
      .waitForFunction(
        () => {
          const snap = (
            window as unknown as {
              __webglStateSnapshot?: () => {
                instances?: Array<{ genome?: { length?: number } | null }>;
              };
            }
          ).__webglStateSnapshot?.();
          let max = 0;
          for (const i of snap?.instances ?? []) {
            const len = i.genome?.length ?? 0;
            if (len > max) max = len;
          }
          return max >= 3_000_000_000;
        },
        null,
        { timeout: 5_000, polling: 250 }
      )
      .then(() => Date.now() - t0)
      .catch(() => -1);

    const annDebug = await page.evaluate(() => {
      const d = (
        window as unknown as {
          __assemblyAnnDebug?: {
            unified?: UnifiedDebug;
            featuresCache?: { hit?: boolean; featureCount?: number };
            deferred?: boolean;
            perChrom?: Record<string, { source?: string; phase?: string }>;
          };
        }
      ).__assemblyAnnDebug;
      const sources: Record<string, number> = {};
      for (const v of Object.values(d?.perChrom ?? {})) {
        const s = v?.source ?? 'none';
        sources[s] = (sources[s] ?? 0) + 1;
      }
      return {
        unified: d?.unified ?? null,
        featuresCacheHit: d?.featuresCache?.hit ?? false,
        deferred: d?.deferred ?? false,
        sources,
      };
    });

    console.log(
      `\n[assembly-open] PHASE=${PHASE}\n` +
        `  tab mounted (hook ran) at:     ${tabMountedMs}ms\n` +
        `  axis mounted at:               ${axisMountedMs}ms\n` +
        `  interactive at:                ${interactiveMs}ms\n` +
        `  features resolved at:          ${featuresLoadedMs}ms\n` +
        `  unified:                       ${JSON.stringify(annDebug.unified)}\n` +
        `  featuresCacheHit:              ${annDebug.featuresCacheHit}\n` +
        `  deferred:                      ${annDebug.deferred}\n` +
        `  perChrom sources:              ${JSON.stringify(annDebug.sources)}\n`
    );

    await page.evaluate(() => {
      document
        .querySelector('[data-testid="indexed-genome-visible-viewer"]')
        ?.scrollIntoView({ block: 'center' });
    });
    let overviewInk = 0;
    await expect
      .poll(
        async () => {
          await requestMapRender();
          await waitForPaintFlush(page, 2);
          overviewInk = await page.evaluate(() => {
            const c = document.querySelector(
              '[data-testid="indexed-genome-webgl-map"] canvas'
            ) as HTMLCanvasElement | null;
            if (!c) return -1;
            const off = new OffscreenCanvas(c.width, c.height);
            const ctx = off.getContext('2d');
            if (!ctx) return -1;
            ctx.drawImage(c, 0, 0);
            const { data } = ctx.getImageData(0, 0, c.width, c.height);
            let nonBg = 0;
            const total = c.width * c.height;
            for (let i = 0; i < data.length; i += 4) {
              if (data[i] < 235 || data[i + 1] < 235 || data[i + 2] < 235) nonBg += 1;
            }
            return nonBg / total;
          });
          return overviewInk;
        },
        { timeout: 30_000, intervals: [250, 500] }
      )
      .toBeGreaterThan(0.001)
      .catch(() => undefined);

    mkdirSync(RESULTS_DIR, { recursive: true });
    const framePath = join(RESULTS_DIR, `assembly-overview-${PHASE}.png`);
    const dataUrl = await page.evaluate(() => {
      const c = document.querySelector(
        '[data-testid="indexed-genome-webgl-map"] canvas'
      ) as HTMLCanvasElement | null;
      return c ? c.toDataURL('image/png') : null;
    });
    if (dataUrl) {
      writeFileSync(framePath, Buffer.from(dataUrl.split(',')[1], 'base64'));
      console.log(`[assembly-open] saved overview frame: ${framePath}`);
    }
    console.log(`[assembly-open] OVERVIEW-INK nonBgShare=${overviewInk}`);

    const readVisibleBp = () =>
      page.evaluate(() => {
        const snap = (
          window as unknown as {
            __webglStateSnapshot?: () => {
              instances?: Array<{
                state?: { viewportRange?: [number, number] | null };
                genome?: { length?: number } | null;
              }>;
            };
          }
        ).__webglStateSnapshot?.();
        for (const i of snap?.instances ?? []) {
          const vr = i.state?.viewportRange;
          if (vr && vr[1] > vr[0]) return vr[1] - vr[0];
        }
        return Infinity;
      });

    const assemblyLength = await page.evaluate(() => {
      const snap = (
        window as unknown as {
          __webglStateSnapshot?: () => {
            instances?: Array<{ genome?: { length?: number } | null }>;
          };
        }
      ).__webglStateSnapshot?.();
      return Math.max(0, ...(snap?.instances ?? []).map((i) => i.genome?.length ?? 0));
    });
    expect(assemblyLength).toBeGreaterThan(DETAIL_WINDOW_BP);
    await page.getByLabel('Window size').selectOption(String(DETAIL_WINDOW_BP), { force: true });
    const coordinate = page.getByLabel('Go to coordinate');
    await coordinate.fill(String(Math.floor(assemblyLength / 2) - DETAIL_WINDOW_BP / 2 + 1));
    await coordinate.press('Enter');

    let detail = { detailChroms: [] as string[], total: 0, activeChrom: null as string | null };
    let lastVisibleBp = Infinity;
    await expect
      .poll(
        async () => {
          await waitForAnimationWindow(page, { minFrames: 4, minDurationMs: 250 });
          lastVisibleBp = await readVisibleBp();
          if (lastVisibleBp < 480_000) {
            await page
              .waitForFunction(
                () => {
                  const counts = (
                    window as unknown as {
                      __assemblyDetailDebug?: { detailCounts?: Record<string, number> };
                    }
                  ).__assemblyDetailDebug?.detailCounts;
                  return Object.values(counts ?? {}).reduce((a, b) => a + b, 0) > 0;
                },
                null,
                { timeout: 1_500, polling: 100 }
              )
              .catch(() => undefined);
          }
          detail = await page.evaluate(() => {
            const d = (
              window as unknown as {
                __assemblyDetailDebug?: {
                  detailCounts?: Record<string, number>;
                  activeChrom?: string | null;
                };
              }
            ).__assemblyDetailDebug;
            const counts = d?.detailCounts ?? {};
            const chroms = Object.keys(counts).filter((c) => (counts[c] ?? 0) > 0);
            const total = Object.values(counts).reduce((a, b) => a + b, 0);
            return { detailChroms: chroms, total, activeChrom: d?.activeChrom ?? null };
          });
          return detail.total;
        },
        { timeout: 90_000, intervals: [300, 600] }
      )
      .toBeGreaterThan(0)
      .catch(() => undefined);
    console.log(
      `[assembly-open] ZOOM-IN DETAIL ${JSON.stringify(detail)} visibleBp=${Math.round(
        lastVisibleBp
      )}`
    );

    if (PHASE === 'cold') {
      console.log(
        `[assembly-open] COLD BASELINE recorded: tabMounted=${tabMountedMs}ms ` +
          `axisMounted=${axisMountedMs}ms featuresResolved=${featuresLoadedMs}ms ` +
          `unifiedReadMs=${annDebug.unified?.unifiedReadMs} overviewInk=${overviewInk} ` +
          `detailTotal=${detail.total}`
      );
      expect(annDebug.unified?.indexedCount ?? 0).toBe(EXPECTED_CHROMS);
      return;
    }

    expect(overviewInk, 'overview canvas blank (no annotation ink)').toBeGreaterThan(0.001);
    expect(detail.total, 'no detail features streamed on zoom-in').toBeGreaterThan(0);

    {
      const pngs = existsSync(OVERVIEW_CACHE_DIR)
        ? readdirSync(OVERVIEW_CACHE_DIR).filter((f) => f.endsWith('.png'))
        : [];
      console.log(`[assembly-open] texture PNGs on disk: ${JSON.stringify(pngs)}`);
      expect(pngs.length, 'no overview texture PNG generated/cached').toBeGreaterThan(0);

      expect(annDebug.deferred, 'measured warm open did NOT defer the feature read').toBe(true);
      expect(annDebug.unified, 'the 333MB unified read ran on a deferred open').toBeNull();
      expect(annDebug.sources['session-fallback'] ?? 0).toBe(0);

      expect(
        featuresLoadedMs,
        `deferred open took ${featuresLoadedMs}ms (target < 1500ms)`
      ).toBeLessThan(1500);
    }
  });
});
