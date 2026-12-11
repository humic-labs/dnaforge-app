// @electron-lane manual: needs prepared assembly data and WAYPOINT_ASSEMBLY_E2E=1
import type { RendererTestWindow } from '../../apps/desktop/src/test/renderer-test-bridge';
import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { join } from 'path';
import {
  ELECTRON_MAIN,
  cleanupWebGLElectron,
  createWebGLElectronEnv,
  createWebGLUserData,
  prepareWebGLPage,
} from './fixtures/webgl-electron';
import { waitForPaintFlush } from '../helpers/wait-for-settled';

const REPO_ROOT = join(__dirname, '../..');
const TEST_FIXTURES_ROOT = join(REPO_ROOT, 'test-fixtures');

test.describe('texture prewarm diagnostic', () => {
  test.skip(process.env.WAYPOINT_ASSEMBLY_E2E !== '1', 'opt-in; WAYPOINT_ASSEMBLY_E2E=1');
  test.setTimeout(240_000);
  let app: ElectronApplication | null = null;
  let userData: string | null = null;
  test.afterEach(async () => {
    await cleanupWebGLElectron(app, userData);
    app = null;
    userData = null;
  });

  test('probe extract path', async () => {
    userData = createWebGLUserData('texture-prewarm-diag');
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
    page.on('console', (msg) => {
      const t = msg.text();
      if (t.includes('texture') || t.includes('precompute') || msg.type() === 'error') {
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

    await page.evaluate(async () => {
      await (window as unknown as RendererTestWindow).__test?.openReferenceAssembly?.('grch38');
    });

    await expect
      .poll(
        () =>
          page.evaluate(
            () =>
              (window as unknown as { __assemblyAnnDebug?: { perChrom?: object } })
                .__assemblyAnnDebug?.perChrom != null
          ),
        { timeout: 120_000 }
      )
      .toBe(true);

    const probe = async () =>
      page.evaluate(async () => {
        document
          .querySelector('[data-testid="indexed-genome-visible-viewer"]')
          ?.scrollIntoView({ block: 'center' });
        const c = document.querySelector(
          '[data-testid="indexed-genome-webgl-map"] canvas'
        ) as HTMLCanvasElement | null;
        const w = window as unknown as {
          __webglFireCameraChange?: (reason: 'scroll' | 'zoom') => void;
          __webglRequestRender?: () => void;
          __webglExtractGenomeWideTexture?: () => Promise<unknown>;
          __webglStateSnapshot?: () => {
            instanceCount?: number;
            instances?: Array<{
              app?: { alive?: boolean; stageChildren?: number | null };
              genome?: { length?: number; featureCount?: number } | null;
              renderer?: {
                rendererDebug?: {
                  annotationOverlay?: { retainedLinearTranscriptBlockCount?: number };
                } | null;
              };
            }>;
          };
        };
        if (c) {
          w.__webglFireCameraChange?.('scroll');
          w.__webglRequestRender?.();
        }
        const snap = w.__webglStateSnapshot?.();
        let extractOk = false;
        let extractShape: string | null = null;
        let extractErr: string | null = null;
        if (typeof w.__webglExtractGenomeWideTexture === 'function') {
          try {
            const out = (await w.__webglExtractGenomeWideTexture()) as Record<
              string,
              unknown
            > | null;
            extractOk = out != null;
            extractShape = out ? Object.keys(out).join(',') : null;
          } catch (e) {
            extractErr = String((e as Error)?.message ?? e);
          }
        }
        const blocks = (snap?.instances ?? []).map(
          (i) =>
            i.renderer?.rendererDebug?.annotationOverlay?.retainedLinearTranscriptBlockCount ?? 0
        );
        return {
          hasExtractHook: typeof w.__webglExtractGenomeWideTexture === 'function',
          canvasPresent: Boolean(c),
          canvasSize: c ? { w: c.width, h: c.height } : null,
          instanceCount: snap?.instanceCount ?? 0,
          alive: (snap?.instances ?? []).map((i) => i.app?.alive ?? false),
          stageChildren: (snap?.instances ?? []).map((i) => i.app?.stageChildren ?? null),
          genomeLengths: (snap?.instances ?? []).map((i) => i.genome?.length ?? 0),
          featureCounts: (snap?.instances ?? []).map((i) => i.genome?.featureCount ?? 0),
          blockCounts: blocks,
          extractOk,
          extractShape,
          extractErr,
          prewarm:
            (window as unknown as { __assemblyTexturePrewarm?: unknown })
              .__assemblyTexturePrewarm ?? null,
        };
      });

    let last: Awaited<ReturnType<typeof probe>> | null = null;
    await expect
      .poll(
        async () => {
          last = await probe();
          console.log(`[diag] ${JSON.stringify(last)}`);
          return last.extractOk;
        },
        { timeout: 60_000, intervals: [500, 1_000, 2_000] }
      )
      .toBe(true)
      .catch(() => undefined);
    console.log(`[diag] FINAL ${JSON.stringify(last)}`);
  });
});
