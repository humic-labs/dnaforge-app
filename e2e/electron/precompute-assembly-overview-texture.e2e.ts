// @electron-lane manual: needs prepared assembly data and WAYPOINT_ASSEMBLY_E2E=1
import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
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

interface PrecomputeSummary {
  chromosomes: Array<{ chrom: string; sourcePath: string | null; length: number }>;
  layout: { maxAnnotationLane: number; maxCdsLane: number; layerTypes: string[] };
  featureCount: number;
  rawFeatureCount: number;
}

interface ExtractedTexture {
  dataUrl: string;
  widthPx: number;
  heightPx: number;
  resolution: number;
  spineOffsetPx: number;
  genomeLength: number;
}

test.describe('assembly overview texture precompute', () => {
  test.skip(
    process.env.WAYPOINT_ASSEMBLY_E2E !== '1',
    'opt-in; requires GRCh38 indexed fixtures and an electron-vite --mode test build'
  );
  test.setTimeout(300_000);

  let app: ElectronApplication | null = null;
  let userData: string | null = null;

  test.afterEach(async () => {
    await cleanupWebGLElectron(app, userData);
    app = null;
    userData = null;
  });

  test('builds, writes, reads, and presents the GRCh38 prebuilt annotation texture', async () => {
    userData = createWebGLUserData('assembly-overview-texture-precompute');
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
      const text = msg.text();
      if (msg.type() === 'error' || text.includes('[precompute]')) {
        console.log(`[page:${msg.type()}] ${text}`);
      }
    });

    await prepareWebGLPage(page);
    await page.evaluate(() => {
      (window as unknown as { __webglExposeForTests?: boolean }).__webglExposeForTests = true;
    });
    await app.evaluate(async ({ BrowserWindow }, workspacePath) => {
      const win = BrowserWindow.getAllWindows()[0];
      win?.setContentSize?.(1680, 1500);
      win?.webContents.send('workspace:set-path', workspacePath);
    }, TEST_FIXTURES_ROOT);

    const opened = await page.evaluate(async () => {
      const bridge = (
        window as unknown as { __test?: { openReferenceAssembly?: (id: string) => unknown } }
      ).__test;
      if (!bridge?.openReferenceAssembly) return { ok: false, reason: 'missing test bridge' };
      return bridge.openReferenceAssembly('grch38');
    });
    expect(opened, JSON.stringify(opened)).toMatchObject({ ok: true });

    await page.evaluate(() => {
      document
        .querySelector('[data-testid="indexed-genome-visible-viewer"]')
        ?.scrollIntoView({ block: 'center' });
    });
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const snap = (
              window as unknown as { __webglStateSnapshot?: () => { instances?: unknown[] } }
            ).__webglStateSnapshot?.();
            return (snap?.instances ?? []).length;
          }),
        { timeout: 30_000, message: 'waiting for active WebGL renderer' }
      )
      .toBeGreaterThan(0);

    const precompute = (await page.evaluate(async (workspaceRoot) => {
      const bridge = (
        window as unknown as {
          __test?: {
            buildAssemblyOverviewTexturePrecomputeGenome?: (
              assemblyId: string,
              workspaceRoot: string
            ) => Promise<unknown>;
          };
          __assemblyOverviewTexturePrecompute?: unknown;
        }
      ).__test;
      const result = await bridge?.buildAssemblyOverviewTexturePrecomputeGenome?.(
        'grch38',
        workspaceRoot
      );
      (
        window as unknown as { __assemblyOverviewTexturePrecompute?: unknown }
      ).__assemblyOverviewTexturePrecompute = result;
      const typed = result as PrecomputeSummary | null;
      return typed
        ? {
            chromosomes: typed.chromosomes,
            layout: typed.layout,
            featureCount: typed.featureCount,
            rawFeatureCount: typed.rawFeatureCount,
          }
        : null;
    }, TEST_FIXTURES_ROOT)) as PrecomputeSummary | null;

    expect(precompute, 'precompute helper returned null').not.toBeNull();
    expect(precompute!.chromosomes).toHaveLength(24);
    expect(precompute!.featureCount).toBeGreaterThan(0);
    expect(precompute!.layout.layerTypes).toEqual(['mRNA']);
    expect(precompute!.layout.maxAnnotationLane).toBeGreaterThanOrEqual(0);
    console.log(`[precompute] SUMMARY ${JSON.stringify(precompute)}`);

    const extracted = (await page.evaluate(async () => {
      const w = window as unknown as {
        __assemblyOverviewTexturePrecompute?: { genome?: unknown };
        __webglExtractGenomeWideTextureForGenome?: (genome: unknown) => Promise<unknown>;
      };
      const genome = w.__assemblyOverviewTexturePrecompute?.genome;
      if (!genome) return { error: 'missing precompute genome' };
      if (typeof w.__webglExtractGenomeWideTextureForGenome !== 'function') {
        return { error: 'missing explicit genome texture extractor' };
      }
      return (
        (await w.__webglExtractGenomeWideTextureForGenome(genome)) ?? {
          error: 'extractor returned null',
        }
      );
    })) as ExtractedTexture | { error: string };

    expect('error' in extracted ? extracted.error : '', JSON.stringify(extracted)).toBe('');
    if ('error' in extracted) throw new Error(extracted.error);

    const inkReport = await page.evaluate(async (dataUrl) => {
      const blob = await (await fetch(dataUrl)).blob();
      const bitmap = await createImageBitmap(blob);
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(bitmap, 0, 0);
      const { data } = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
      let inked = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] > 16) inked += 1;
      }
      return {
        width: bitmap.width,
        height: bitmap.height,
        inkedShare: inked / (bitmap.width * bitmap.height),
      };
    }, extracted.dataUrl);
    console.log(`[precompute] INK ${JSON.stringify(inkReport)}`);
    expect(inkReport.width).toBeGreaterThan(1000);
    expect(inkReport.inkedShare).toBeGreaterThan(0.001);

    const cacheRoundTrip = await page.evaluate(
      async ({ texture, workspaceRoot }) => {
        const w = window as unknown as {
          __assemblyOverviewTexturePrecompute?: PrecomputeSummary;
          electronAPI?: {
            genome?: {
              writeAssemblyOverviewTexture?: (input: unknown) => Promise<unknown>;
              readAssemblyOverviewTexture?: (input: unknown) => Promise<unknown>;
            };
          };
        };
        const precomputed = w.__assemblyOverviewTexturePrecompute;
        if (!precomputed) return { error: 'missing precompute summary' };
        const write = w.electronAPI?.genome?.writeAssemblyOverviewTexture;
        const read = w.electronAPI?.genome?.readAssemblyOverviewTexture;
        if (!write || !read) return { error: 'missing texture cache IPC' };
        const pngBase64 = texture.dataUrl.replace(/^data:image\/png;base64,/, '');
        const request = {
          assemblyId: 'grch38',
          chromosomes: precomputed.chromosomes,
          workspaceRoot,
          pngBase64,
          layout: {
            widthPx: texture.widthPx,
            heightPx: texture.heightPx,
            resolution: texture.resolution,
            spineOffsetPx: texture.spineOffsetPx,
            genomeLength: texture.genomeLength,
            maxAnnotationLane: precomputed.layout.maxAnnotationLane,
            maxCdsLane: precomputed.layout.maxCdsLane,
            layerTypes: precomputed.layout.layerTypes,
          },
        };
        const written = await write(request);
        const readBack = await read({
          assemblyId: 'grch38',
          chromosomes: precomputed.chromosomes,
          workspaceRoot,
        });
        return { written, readBack };
      },
      { texture: extracted, workspaceRoot: TEST_FIXTURES_ROOT }
    );
    expect(
      'error' in cacheRoundTrip ? cacheRoundTrip.error : '',
      JSON.stringify(cacheRoundTrip)
    ).toBe('');
    expect((cacheRoundTrip as { written: unknown }).written).toBeTruthy();
    expect(
      (cacheRoundTrip as { readBack: { manifest?: unknown } }).readBack?.manifest
    ).toMatchObject({
      assemblyId: 'grch38',
      maxAnnotationLane: precompute!.layout.maxAnnotationLane,
      maxCdsLane: precompute!.layout.maxCdsLane,
      layerTypes: ['mRNA'],
    });

    const loaded = await page.evaluate(async (texture) => {
      const load = (
        window as unknown as {
          __webglLoadPrebuiltGenomeWideTexture?: (input: unknown) => Promise<boolean>;
        }
      ).__webglLoadPrebuiltGenomeWideTexture;
      if (!load) return false;
      return load(texture);
    }, extracted);
    expect(loaded).toBe(true);

    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const snap = (
              window as unknown as { __webglStateSnapshot?: () => { instances?: unknown[] } }
            ).__webglStateSnapshot?.();
            let loaded = false;
            let composites = 0;
            for (const instance of snap?.instances ?? []) {
              const overlay = (
                instance as {
                  renderer?: {
                    rendererDebug?: {
                      annotationOverlay?: {
                        prebuiltGenomeWideTextureLoaded?: boolean;
                        prebuiltGenomeWideComposites?: number;
                      };
                    };
                  };
                }
              ).renderer?.rendererDebug?.annotationOverlay;
              loaded = loaded || Boolean(overlay?.prebuiltGenomeWideTextureLoaded);
              composites = Math.max(composites, overlay?.prebuiltGenomeWideComposites ?? 0);
            }
            return loaded && composites > 0;
          }),
        { timeout: 20_000, message: 'waiting for prebuilt texture to composite' }
      )
      .toBe(true);
  });
});
