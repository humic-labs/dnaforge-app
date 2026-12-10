// @electron-lane manual: WebGL diagnostic harness; needs WAYPOINT_WEBGL_DIAGNOSTIC_E2E=1 and the MG1655 genome
import {
  test as base,
  expect,
  _electron,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { writeFileSync } from 'fs';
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
      `electron-userdata-webgl-layout-diag-${process.pid}-${testInfo.workerIndex}`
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
  process.env.WAYPOINT_WEBGL_DIAGNOSTIC_E2E !== '1',
  'WebGL layout diagnostic is opt-in; run with WAYPOINT_WEBGL_DIAGNOSTIC_E2E=1'
);

const MG1655_PATH = process.env.WAYPOINT_MG1655_PATH ?? fixturePath('mg1655Complete');

test('layout diagnostic: lane spacing, ruler chars, backbone curve', async ({ page }) => {
  test.setTimeout(300_000);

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
  await page.evaluate(async (p) => {
    await (window as unknown as DesktopTestWindow).__test.openSequenceTab(p);
  }, MG1655_PATH);
  await expect(page.locator('[data-testid="sequence-viewer-container"]')).toBeVisible({
    timeout: 60_000,
  });
  await page.waitForFunction(
    () => (window as unknown as DesktopTestWindow).__webglReady === true,
    null,
    {
      timeout: 90_000,
    }
  );

  const zooms = [1, 2, 5, 15, 60, 400, 3000, 15000, 50000];
  const viewOffset = 0.25;

  const results: Array<Record<string, unknown>> = [];

  for (const z of zooms) {
    await page.evaluate(
      ([zz, oo]) => {
        (window as unknown as DesktopTestWindow).__webglSetZoom(zz);
        (window as unknown as DesktopTestWindow).__webglSetViewOffset(oo);
      },
      [z, viewOffset]
    );
    await waitForPaintFlush(page, 3);

    const snap = await page.evaluate(() => {
      const r = (window as unknown as DesktopTestWindow).__webglRenderer;
      const state = (window as unknown as DesktopTestWindow).__webglState;
      const genome = (window as unknown as DesktopTestWindow).__webglGenome;
      const path = r?._layout;
      if (!r || !state || !genome || !path) return null;
      const L = path.inputs.layout;
      const overlay =
        r.annotationOverlay ||
        r.overlayRegistry?.overlays?.find((o: any) => o.id === 'annotations');
      const maxAnn = overlay?.maxAnnotationLane ?? -1;
      const maxCds = overlay?.maxCdsLane ?? -1;
      const W = state.width;
      const H = state.height;
      const topMidFrac =
        path.inputs.dims.straightLength > 0
          ? path.inputs.dims.straightLength / path.inputs.dims.totalLength / 2
          : 0;
      const centerBp = ((((topMidFrac + state.viewOffset) % 1) + 1) % 1) * genome.length;

      const outerAnnOffset = maxAnn >= 0 ? L.annotationOffset - maxAnn * L.annotationStep : 0;
      const innerAnnOffset = L.annotationOffset;
      const spineOffset = 0;
      const revOffset = L.revStrandOffset;
      const outerCdsOffset = maxCds >= 0 ? L.cdsLaneOffset - maxCds * L.cdsLaneStep : null;
      const innerCdsOffset = maxCds >= 0 ? L.cdsLaneOffset : null;

      const atCenter = (offset: number) => path.featureLabelPosAt(centerBp, offset).y;
      const laneY = {
        outerAnn: maxAnn >= 0 ? atCenter(outerAnnOffset) : null,
        innerAnn: maxAnn >= 0 ? atCenter(innerAnnOffset) : null,
        outerCds: outerCdsOffset !== null ? atCenter(outerCdsOffset) : null,
        innerCds: innerCdsOffset !== null ? atCenter(innerCdsOffset) : null,
        spine: atCenter(spineOffset),
        rev: atCenter(revOffset),
        ruler: path.rulerAt(centerBp).y,
      };

      const dBp = Math.max(1, Math.floor(genome.length / 4096));
      const capBp = ((((0.25 - state.viewOffset) % 1) + 1) % 1) * genome.length;
      const straightBp = centerBp;

      const sampleDists = (startBp: number) => {
        const dists: number[] = [];
        const prev = path.rulerAt(startBp);
        let prevX = prev.x,
          prevY = prev.y;
        for (let i = 1; i <= 20; i++) {
          const p = path.rulerAt(startBp + i * dBp);
          const dx = p.x - prevX,
            dy = p.y - prevY;
          dists.push(Math.sqrt(dx * dx + dy * dy));
          prevX = p.x;
          prevY = p.y;
        }
        return dists;
      };
      const strDists = sampleDists(straightBp);
      const capDists = sampleDists(capBp);

      const N = 512;
      const bpStep = genome.length / N;
      const pts: { x: number; y: number }[] = [];
      for (let i = 0; i < N; i++) {
        const bp = i * bpStep;
        const q = path.featureLabelPosAt(bp, 0);
        pts.push({ x: q.x, y: q.y });
      }
      const countCrossSigns = (ps: { x: number; y: number }[]) => {
        let posCross = 0;
        let negCross = 0;
        let signChanges = 0;
        let prevSign = 0;
        for (let i = 0; i < ps.length; i++) {
          const a = ps[i];
          const b = ps[(i + 1) % ps.length];
          const c = ps[(i + 2) % ps.length];
          const v1x = b.x - a.x;
          const v1y = b.y - a.y;
          const v2x = c.x - b.x;
          const v2y = c.y - b.y;
          const cross = v1x * v2y - v1y * v2x;
          if (cross > 0.0001) posCross++;
          else if (cross < -0.0001) negCross++;
          const sign = cross > 0.0001 ? 1 : cross < -0.0001 ? -1 : 0;
          if (sign !== 0 && prevSign !== 0 && sign !== prevSign) signChanges++;
          if (sign !== 0) prevSign = sign;
        }
        return { posCross, negCross, signChanges };
      };
      const { posCross, negCross, signChanges } = countCrossSigns(pts);

      const rulerPts: { x: number; y: number }[] = [];
      for (let i = 0; i < N; i++) {
        const bp = i * bpStep;
        const q = path.rulerAt(bp);
        rulerPts.push({ x: q.x, y: q.y });
      }
      const rulerCross = countCrossSigns(rulerPts);

      return {
        zoom: state.zoom,
        viewOffset: state.viewOffset,
        W,
        H,
        topMidFrac,
        centerBp,
        capBp,
        maxAnn,
        maxCds,
        layout: {
          annotationOffset: L.annotationOffset,
          annotationStep: L.annotationStep,
          cdsLaneOffset: L.cdsLaneOffset,
          cdsLaneStep: L.cdsLaneStep,
          rulerOffset: L.rulerOffset,
          revStrandOffset: L.revStrandOffset,
          rowHeight: L.rowHeight,
          compactScale: L.compactScale,
          sequenceVisible: L.sequenceVisible,
        },
        stadiumDims: {
          width: path.inputs.dims.width,
          height: path.inputs.dims.height,
          straightLength: path.inputs.dims.straightLength,
          totalLength: path.inputs.dims.totalLength,
        },
        laneY,
        deltas: {
          outerAnnToInnerAnn:
            laneY.outerAnn !== null && laneY.innerAnn !== null
              ? laneY.innerAnn - laneY.outerAnn
              : null,
          innerAnnToOuterCds:
            laneY.innerAnn !== null && laneY.outerCds !== null
              ? laneY.outerCds - laneY.innerAnn
              : null,
          outerCdsToInnerCds:
            laneY.outerCds !== null && laneY.innerCds !== null
              ? laneY.innerCds - laneY.outerCds
              : null,
          innerCdsToSpine: laneY.innerCds !== null ? laneY.spine - laneY.innerCds : null,
          innerAnnToSpine: laneY.innerAnn !== null ? laneY.spine - laneY.innerAnn : null,
          spineToRev: laneY.rev - laneY.spine,
          revToRuler: laneY.ruler - laneY.rev,
          spineToRuler: laneY.ruler - laneY.spine,
        },
        chardistStraight: strDists,
        chardistCap: capDists,
        chardistStraightMean: strDists.reduce((a, b) => a + b, 0) / strDists.length,
        chardistCapMean: capDists.reduce((a, b) => a + b, 0) / capDists.length,
        backbone: {
          posCross,
          negCross,
          signChanges,
          looksConvex:
            signChanges < 4 &&
            (posCross === 0 || negCross === 0 || Math.min(posCross, negCross) < 8),
        },
        ruler: {
          posCross: rulerCross.posCross,
          negCross: rulerCross.negCross,
          signChanges: rulerCross.signChanges,
          looksConvex:
            rulerCross.signChanges < 4 &&
            (rulerCross.posCross === 0 ||
              rulerCross.negCross === 0 ||
              Math.min(rulerCross.posCross, rulerCross.negCross) < 8),
        },
        labelRotations: (() => {
          const samples: Array<{
            bp: number;
            tangent: number;
            predicted: number;
            tiltedPastHalf: boolean;
          }> = [];
          const Ns = 120;
          for (let i = 0; i < Ns; i++) {
            const bp = (i / Ns) * genome.length;
            const q = path.rulerAt(bp);
            const tangent = q.angle;
            let a = tangent;
            while (a > Math.PI) a -= 2 * Math.PI;
            while (a < -Math.PI) a += 2 * Math.PI;
            const flip = a > Math.PI / 2 || a < -Math.PI / 2;
            let rot = tangent + (flip ? Math.PI : 0);
            while (rot > Math.PI) rot -= 2 * Math.PI;
            while (rot < -Math.PI) rot += 2 * Math.PI;
            if (rot > Math.PI / 2) rot -= Math.PI;
            else if (rot < -Math.PI / 2) rot += Math.PI;
            samples.push({
              bp,
              tangent,
              predicted: rot,
              tiltedPastHalf: Math.abs(rot) > Math.PI / 2 + 1e-6,
            });
          }
          return samples;
        })(),
        actualCharRotations: (() => {
          const pool: any[] = (r as any).rulerCharPool ?? [];
          const rots: number[] = [];
          for (const t of pool) {
            if (t && t.visible) rots.push(t.rotation);
          }
          let worst = 0;
          let past = 0;
          for (const rot of rots) {
            let nr = rot;
            while (nr > Math.PI) nr -= 2 * Math.PI;
            while (nr < -Math.PI) nr += 2 * Math.PI;
            if (Math.abs(nr) > worst) worst = Math.abs(nr);
            if (Math.abs(nr) > Math.PI / 2 + 1e-6) past++;
          }
          return { count: rots.length, worstAbsRad: worst, pastCount: past };
        })(),
      };
    });

    results.push({ zoom: z, snap });

    const canvas = page
      .locator('[data-testid="sequence-minimap"][data-minimap-type="webgl"]')
      .first();
    await canvas.screenshot({ path: `/tmp/layout-diag-z${z}.png` });
  }

  writeFileSync('/tmp/layout-diag.json', JSON.stringify(results, null, 2));
  console.log('Wrote /tmp/layout-diag.json and per-zoom screenshots.');
});
