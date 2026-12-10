// @electron-lane manual: full WebGL map suite; needs WAYPOINT_WEBGL_FULL_E2E=1 and the MG1655 genome
import {
  test as base,
  expect,
  _electron,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { fixturePath } from './fixtures/git-workspace';
import { waitForPaintFlush } from '../helpers/wait-for-settled';
import {
  cleanupWebGLElectron,
  createWebGLElectronEnv,
  createWebGLUserData,
  ELECTRON_MAIN,
  prepareWebGLPage,
} from './fixtures/webgl-electron';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

const test = base.extend<{ electronApp: ElectronApplication; page: Page }>({
  // eslint-disable-next-line no-empty-pattern
  electronApp: async ({}, use, testInfo) => {
    const userData = createWebGLUserData(
      `electron-userdata-webgl-map-regressions-${process.pid}-${testInfo.workerIndex}`
    );
    let app: ElectronApplication | null = null;
    try {
      app = await _electron.launch({
        args: [
          ELECTRON_MAIN,
          '--e2e',
          `--user-data-dir=${userData}`,
          ...(process.env.CI ? ['--no-sandbox'] : []),
        ],
        env: createWebGLElectronEnv(),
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

test.skip(
  process.env.WAYPOINT_WEBGL_FULL_E2E !== '1',
  'MG1655 zoom-sweep regression is opt-in; run with WAYPOINT_WEBGL_FULL_E2E=1'
);

const MG1655_PATH = process.env.WAYPOINT_MG1655_PATH ?? fixturePath('mg1655Complete');

interface RulerOverlap {
  px: number;
  a: string;
  b: string;
}

interface MapSnapshot {
  zoom: number;
  viewOffset: number;
  centerBp: number;
  maxAnn: number;
  maxCds: number;
  renderedFeatureCount: number;
  expectedFeatureCount: number;
  rulerLabelCount: number;
  rulerOverlaps: RulerOverlap[];
  outermostAnnScreenY: number | null;
  rulerScreenY: number | null;
  fwdStrandTopScreenY: number | null;
  clippedTop: boolean;
  clippedBottom: boolean;
  featCountQ0: number;
  featCountQ1: number;
  featCountQ2: number;
  featCountQ3: number;
  sequenceVisible: boolean;
  sequenceXMin: number | null;
  sequenceXMax: number | null;
  viewportWidth: number;
  viewportHeight: number;
}

async function openMG1655(page: Page): Promise<void> {
  await page.waitForFunction(
    () => !!(window as unknown as DesktopTestWindow).__test?.openSequenceTab,
    null,
    {
      timeout: 30_000,
    }
  );

  await page.evaluate(() => {
    (window as unknown as DesktopTestWindow).__webglExposeForTests = true;
    (window as unknown as DesktopTestWindow).__skipWelcome = true;
  });

  const open = await page.evaluate(async (path) => {
    try {
      await (window as unknown as DesktopTestWindow).__test?.openSequenceTab?.(path);
      return { ok: true };
    } catch (err: unknown) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }, MG1655_PATH);
  if (!open.ok) throw new Error(`openSequenceTab failed: ${open.error}`);

  await expect(page.locator('[data-testid="sequence-viewer-container"]')).toBeVisible({
    timeout: 60_000,
  });
  await page.waitForFunction(
    () =>
      document.querySelector('[data-testid="sequence-minimap"][data-minimap-type="webgl"]') !==
      null,
    null,
    { timeout: 30_000 }
  );
  await page
    .waitForFunction(() => (window as unknown as DesktopTestWindow).__webglReady === true, null, {
      timeout: 90_000,
    })
    .catch(async () => {
      const diag = await page.evaluate(() => ({
        exposeFlag: !!(window as unknown as DesktopTestWindow).__webglExposeForTests,
        ready: !!(window as unknown as DesktopTestWindow).__webglReady,
        renderer: typeof (window as unknown as DesktopTestWindow).__webglRenderer,
        state: typeof (window as unknown as DesktopTestWindow).__webglState,
        genome: typeof (window as unknown as DesktopTestWindow).__webglGenome,
        minimapType: document
          .querySelector('[data-testid="sequence-minimap"]')
          ?.getAttribute('data-minimap-type'),
      }));
      throw new Error(`__webglReady never true; diag=${JSON.stringify(diag)}`);
    });
}

test.describe('WebGL minimap — MG1655 regression sweep', () => {
  test('MG1655: no clipping, no vanishing, no jumps, ruler ticks ok', async ({ page }) => {
    test.setTimeout(180_000);
    await openMG1655(page);

    const zooms = [1, 1.3, 1.7, 2, 3, 5, 8, 15, 30, 60, 150, 400, 1000, 3000, 8000];
    const offsets = [0, 0.13, 0.31, 0.5, 0.73, 0.91];

    const snapshots: MapSnapshot[] = [];
    for (const z of zooms) {
      for (const off of offsets) {
        await page.evaluate(
          ([zz, oo]) => {
            (window as unknown as DesktopTestWindow).__webglSetZoom(zz);
            (window as unknown as DesktopTestWindow).__webglSetViewOffset(oo);
          },
          [z, off]
        );
        await waitForPaintFlush(page, 3);

        const snap = await page.evaluate(() => {
          const r = (window as unknown as DesktopTestWindow).__webglRenderer;
          const state = (window as unknown as DesktopTestWindow).__webglState;
          const genome = (window as unknown as DesktopTestWindow).__webglGenome;
          if (!r || !state || !genome) return null;
          const path = (r as any)._layout;
          if (!path) return null;
          const inputs = path.inputs;
          const L = inputs.layout;
          const overlay =
            (r as any).annotationOverlay ||
            (r as any).overlayRegistry?.overlays?.find((o: any) => o.id === 'annotations');
          const maxAnn = overlay?.maxAnnotationLane ?? -1;
          const maxCds = overlay?.maxCdsLane ?? -1;

          const polyExtent = (pts: number[]) => {
            let yMin = Infinity,
              yMax = -Infinity,
              xMin = Infinity,
              xMax = -Infinity;
            for (let i = 0; i < pts.length; i += 2) {
              if (pts[i] < xMin) xMin = pts[i];
              if (pts[i] > xMax) xMax = pts[i];
              if (pts[i + 1] < yMin) yMin = pts[i + 1];
              if (pts[i + 1] > yMax) yMax = pts[i + 1];
            }
            return { xMin, xMax, yMin, yMax };
          };

          const compactScale = L.compactScale ?? 1;
          const BAR_H = 16 * compactScale;

          const W = inputs.viewportWidth;
          const H = inputs.viewportHeight;

          const topMidFrac =
            inputs.dims.straightLength > 0
              ? inputs.dims.straightLength / inputs.dims.totalLength / 2
              : 0;
          const centerBp = ((((topMidFrac + inputs.viewOffset) % 1) + 1) % 1) * genome.length;

          const visibleFrac = Math.min(1, (1 / state.zoom) * 1.5);
          const visibleBp = Math.max(1, Math.ceil(genome.length * visibleFrac));
          const visStart = centerBp - visibleBp / 2;
          const visEnd = centerBp + visibleBp / 2;

          const inWindow = (a: number, b: number) => {
            if (visEnd - visStart >= genome.length) return true;
            const norm = (x: number) => ((x % genome.length) + genome.length) % genome.length;
            const va = norm(visStart);
            const vb = norm(visEnd);
            const fa = norm(a);
            const fb = norm(b);
            const overlap = (s1: number, e1: number, s2: number, e2: number) => s1 < e2 && s2 < e1;
            const fSegs: Array<[number, number]> =
              fb < fa
                ? [
                    [fa, genome.length],
                    [0, fb],
                  ]
                : [[fa, fb]];
            const vSegs: Array<[number, number]> =
              vb < va
                ? [
                    [va, genome.length],
                    [0, vb],
                  ]
                : [[va, vb]];
            for (const [fs, fe] of fSegs)
              for (const [vs, ve] of vSegs) if (overlap(fs, fe, vs, ve)) return true;
            return false;
          };

          const hitCache: Array<{
            id: number;
            xMin: number;
            xMax: number;
            yMin: number;
            yMax: number;
          }> = overlay?.hitCache ?? [];
          const renderedFeatureCount = hitCache.length;

          let expectedFeatureCount = 0;
          const featCenters: Array<{ x: number; bp: number }> = [];
          for (const f of genome.features) {
            const len = f.end > f.start ? f.end - f.start : genome.length - f.start + f.end;
            const px = len * path.pixelsPerBp;
            if (px < 0.3) continue;
            if (!inWindow(f.start, f.end)) continue;
            expectedFeatureCount++;
          }

          for (const rec of hitCache) {
            const cx = (rec.xMin + rec.xMax) / 2;
            if (Number.isFinite(cx) && cx >= 0 && cx <= W) {
              featCenters.push({ x: cx, bp: 0 });
            }
          }

          const featCountQ0 = featCenters.filter((c) => c.x < W / 4).length;
          const featCountQ1 = featCenters.filter((c) => c.x >= W / 4 && c.x < W / 2).length;
          const featCountQ2 = featCenters.filter((c) => c.x >= W / 2 && c.x < (3 * W) / 4).length;
          const featCountQ3 = featCenters.filter((c) => c.x >= (3 * W) / 4).length;

          let outermostAnnScreenY: number | null = null;
          if (maxAnn >= 0) {
            const offset = L.annotationOffset - maxAnn * L.annotationStep;
            const pts = path.featurePolygonAt(centerBp, centerBp + 50, offset, BAR_H / 2);
            outermostAnnScreenY = polyExtent(pts).yMin;
          }
          const rulerScreenY = path.rulerAt(centerBp).y;
          const fwdStrandTopScreenY = path.fwdStrandAt(centerBp).y;

          const rawLabels: any[] = (r as any).rulerLabelsMeta ?? [];
          interface LabelMeta {
            text: string;
            x: number;
            y: number;
            w: number;
          }
          const labels: LabelMeta[] = [];
          for (const t of rawLabels) {
            if (t.x >= -2 && t.x <= W + 2 && t.y >= -2 && t.y <= H + 2) {
              labels.push({ text: String(t.text ?? ''), x: t.x, y: t.y, w: t.w ?? 0 });
            }
          }
          const rulerOverlaps: RulerOverlap[] = [];
          for (let i = 0; i < labels.length; i++) {
            for (let j = i + 1; j < labels.length; j++) {
              const a = labels[i],
                b = labels[j];
              if (Math.abs(a.y - b.y) > 6) continue;
              const ax0 = a.x - a.w / 2,
                ax1 = a.x + a.w / 2;
              const bx0 = b.x - b.w / 2,
                bx1 = b.x + b.w / 2;
              const ov = Math.min(ax1, bx1) - Math.max(ax0, bx0);
              if (ov > 1) {
                rulerOverlaps.push({ px: ov, a: a.text, b: b.text });
              }
            }
          }

          let sequenceXMin: number | null = null;
          let sequenceXMax: number | null = null;
          const sequenceVisible = !!L.sequenceVisible;
          if (sequenceVisible) {
            const STEPS = 200;
            for (let i = 0; i <= STEPS; i++) {
              const bp =
                (((centerBp + (i - STEPS / 2) * (visibleBp / STEPS)) % genome.length) +
                  genome.length) %
                genome.length;
              const p = path.fwdStrandAt(bp);
              if (p.x < 0 || p.x > W) continue;
              if (sequenceXMin === null || p.x < sequenceXMin) sequenceXMin = p.x;
              if (sequenceXMax === null || p.x > sequenceXMax) sequenceXMax = p.x;
            }
          }

          return {
            zoom: state.zoom,
            viewOffset: state.viewOffset,
            centerBp,
            maxAnn,
            maxCds,
            renderedFeatureCount,
            expectedFeatureCount,
            rulerLabelCount: labels.length,
            rulerOverlaps,
            outermostAnnScreenY,
            rulerScreenY,
            fwdStrandTopScreenY,
            clippedTop: outermostAnnScreenY !== null && outermostAnnScreenY < -0.5,
            clippedBottom: rulerScreenY > H + 0.5,
            featCountQ0,
            featCountQ1,
            featCountQ2,
            featCountQ3,
            sequenceVisible,
            sequenceXMin,
            sequenceXMax,
            viewportWidth: W,
            viewportHeight: H,
          };
        });

        let attempts = 0;
        let finalSnap: unknown = snap;
        while (!finalSnap && attempts < 5) {
          await waitForPaintFlush(page, 3);
          finalSnap = await page.evaluate(() => {
            const r = (window as unknown as DesktopTestWindow).__webglRenderer;
            const state = (window as unknown as DesktopTestWindow).__webglState;
            const genome = (window as unknown as DesktopTestWindow).__webglGenome;
            if (!r || !state || !genome || !(r as any)._layout) return null;
            return { _retry: true };
          });
          attempts++;
        }
        if (!snap) {
          const retrySnap = await page.evaluate(() => {
            const r = (window as unknown as DesktopTestWindow).__webglRenderer;
            return r ? 'has-renderer' : 'no-renderer';
          });
          throw new Error(
            `renderer not available at zoom=${z} off=${off} (after ${attempts} retries; current: ${retrySnap})`
          );
        }
        snapshots.push(snap as MapSnapshot);
      }
    }

    console.log('\n===== APP SWEEP (MG1655) =====');
    console.log(
      'zoom\toffset\tannL\tcdsL\tfeats(rend/exp)\trulLab\trulOv\tannTop\trulY\tQ0\tQ1\tQ2\tQ3\tseqW\tvpH'
    );
    for (const s of snapshots) {
      const seqWidth =
        s.sequenceXMin !== null && s.sequenceXMax !== null
          ? (s.sequenceXMax - s.sequenceXMin).toFixed(0)
          : '-';
      console.log(
        `${s.zoom}\t${s.viewOffset.toFixed(2)}\t${s.maxAnn}\t${s.maxCds}\t` +
          `${s.renderedFeatureCount}/${s.expectedFeatureCount}\t${s.rulerLabelCount}\t${s.rulerOverlaps.length}\t` +
          `${s.outermostAnnScreenY?.toFixed(0) ?? '-'}\t${s.rulerScreenY?.toFixed(0) ?? '-'}\t` +
          `${s.featCountQ0}\t${s.featCountQ1}\t${s.featCountQ2}\t${s.featCountQ3}\t${seqWidth}\t${s.viewportHeight}`
      );
    }

    const fails: string[] = [];

    const byOffset = new Map<number, MapSnapshot[]>();
    for (const s of snapshots) {
      const key = Math.round(s.viewOffset * 1000) / 1000;
      const arr = byOffset.get(key) ?? [];
      arr.push(s);
      byOffset.set(key, arr);
    }
    for (const arr of byOffset.values()) {
      arr.sort((a, b) => a.zoom - b.zoom);
    }

    for (const s of snapshots) {
      const tag = `zoom=${s.zoom} off=${s.viewOffset.toFixed(2)}`;

      if (s.expectedFeatureCount > 0 && s.renderedFeatureCount === 0) {
        fails.push(`${tag}: expected ${s.expectedFeatureCount} features in window, rendered 0`);
      }
      if (s.expectedFeatureCount >= 8) {
        const left = s.featCountQ0 + s.featCountQ1;
        const right = s.featCountQ2 + s.featCountQ3;
        if (left + right >= 8 && Math.min(left, right) === 0) {
          fails.push(
            `${tag}: feature density wiped (Q0..Q3 = ${s.featCountQ0},${s.featCountQ1},${s.featCountQ2},${s.featCountQ3})`
          );
        }
      }

      if (s.clippedTop) {
        fails.push(
          `${tag}: outermost annotation clipped off top (y=${s.outermostAnnScreenY?.toFixed(1)})`
        );
      }
      if (s.clippedBottom) {
        fails.push(
          `${tag}: ruler clipped off bottom (y=${s.rulerScreenY?.toFixed(1)} vp=${s.viewportHeight})`
        );
      }

      if (s.rulerOverlaps.length > 0) {
        const o = s.rulerOverlaps[0];
        fails.push(
          `${tag}: ${s.rulerOverlaps.length} ruler-label overlaps (worst ${o.px.toFixed(1)}px: "${o.a}" vs "${o.b}")`
        );
      }

      if (s.sequenceVisible && s.sequenceXMin !== null && s.sequenceXMax !== null) {
        const span = s.sequenceXMax - s.sequenceXMin;
        if (span < s.viewportWidth * 0.7) {
          fails.push(
            `${tag}: sequence row spans ${span.toFixed(0)}px, viewport is ${s.viewportWidth} (<70%)`
          );
        }
      }
    }

    for (const arr of byOffset.values()) {
      for (let i = 1; i < arr.length; i++) {
        const prev = arr[i - 1];
        const cur = arr[i];
        const yA = prev.fwdStrandTopScreenY;
        const yB = cur.fwdStrandTopScreenY;
        if (yA === null || yB === null) continue;
        const dy = Math.abs(yB - yA);
        if (dy > 15) {
          fails.push(
            `off=${cur.viewOffset.toFixed(2)} zoom ${prev.zoom}→${cur.zoom}: fwd-strand jumped ${dy.toFixed(1)}px`
          );
        }
      }
    }

    expect(fails, `MG1655 regression failures (${fails.length}):\n${fails.join('\n')}`).toEqual([]);
  });

  test('MG1655: annotations stay present during continuous zoom frames', async ({ page }) => {
    test.setTimeout(180_000);
    await openMG1655(page);

    const failures = await page.evaluate(async () => {
      const waitFrame = () => new Promise<void>((res) => requestAnimationFrame(() => res()));
      const out: string[] = [];
      const zooms: number[] = [];

      for (let i = 0; i <= 48; i++) {
        const t = i / 48;
        zooms.push(Math.exp(Math.log(1) + (Math.log(3000) - Math.log(1)) * t));
      }
      for (let i = 47; i >= 0; i--) zooms.push(zooms[i]);

      const w = window as unknown as DesktopTestWindow;
      const s = w.__webglState;
      s.viewOffset = 0;

      for (const z of zooms) {
        s.zoom = z;
        await waitFrame();

        const r = w.__webglRenderer;
        const genome = w.__webglGenome;
        const path = r?._layout;
        const overlay =
          r?.annotationOverlay ||
          r?.overlayRegistry?.overlays?.find((o: any) => o.id === 'annotations');
        const rendered = overlay?.hitCache?.length ?? 0;
        if (!r || !genome || !path || !overlay) {
          out.push(`zoom=${z.toFixed(2)}: renderer state unavailable`);
          continue;
        }

        const visibleBp = Math.max(1, Math.ceil(genome.length * Math.min(1, (1 / z) * 1.5)));
        const topMidFrac =
          path.inputs.dims.straightLength > 0
            ? path.inputs.dims.straightLength / path.inputs.dims.totalLength / 2
            : 0;
        const centerBp = ((((topMidFrac + s.viewOffset) % 1) + 1) % 1) * genome.length;
        const visStart = centerBp - visibleBp / 2;
        const visEnd = centerBp + visibleBp / 2;

        const norm = (x: number) => ((x % genome.length) + genome.length) % genome.length;
        const overlap = (s1: number, e1: number, s2: number, e2: number) => s1 < e2 && s2 < e1;
        const inWindow = (a: number, b: number) => {
          if (visEnd - visStart >= genome.length) return true;
          const va = norm(visStart);
          const vb = norm(visEnd);
          const fa = norm(a);
          const fb = norm(b);
          const fSegs: Array<[number, number]> =
            fb < fa
              ? [
                  [fa, genome.length],
                  [0, fb],
                ]
              : [[fa, fb]];
          const vSegs: Array<[number, number]> =
            vb < va
              ? [
                  [va, genome.length],
                  [0, vb],
                ]
              : [[va, vb]];
          for (const [fs, fe] of fSegs)
            for (const [vs, ve] of vSegs) if (overlap(fs, fe, vs, ve)) return true;
          return false;
        };

        let expected = 0;
        for (const f of genome.features) {
          const len = f.end > f.start ? f.end - f.start : genome.length - f.start + f.end;
          if (len * path.pixelsPerBp < 0.3) continue;
          if (inWindow(f.start, f.end)) expected++;
        }

        if (expected > 0 && rendered === 0) {
          out.push(`zoom=${z.toFixed(2)}: expected ${expected} annotations, rendered 0`);
        }
      }

      return out;
    });

    expect(
      failures,
      `Annotation overlay disappeared during continuous zoom:\n${failures.join('\n')}`
    ).toEqual([]);
  });
});
