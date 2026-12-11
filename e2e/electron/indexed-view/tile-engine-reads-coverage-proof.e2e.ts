// @electron-lane manual: needs the local NA12718 and GRCh38 datasets under DNAFORGE_E2E_GENOME_ASSETS, WAYPOINT_FULLGENOME_PILEUP_E2E=1 and WAYPOINT_TILE_ENGINE=1
/* eslint-disable @typescript-eslint/no-explicit-any -- renderer diagnostics are untyped runtime globals */
import { expect, test } from '@playwright/test';
import { mkdirSync } from 'fs';
import { join } from 'path';
import { closeIndexedApp, launchIndexedApp, waitForViewerAlive, type IndexedApp } from './harness';
import {
  GENOME_ASSETS_ROOT,
  GENOME_ASSETS_SKIP_REASON,
  isFixtureMissing,
  requireFixturesFor,
} from './fixture-preconditions';
import type { DesktopTestWindow } from '../../helpers/desktop-test-window';

const ENABLED = process.env.WAYPOINT_FULLGENOME_PILEUP_E2E === '1';
const ENGINE_GATE_ON = process.env.WAYPOINT_TILE_ENGINE === '1';
const TRACK = 'pileup-genomewide-grch38';
const PRESET = process.env.E2E708_PILEUP_PRESET ?? 'assembly-grch38-local-na12718-cram';
const READ_WINDOW_BP = 6_000;
const READ_PRESENCE_MIN_FRACTION = 0.04;
const OUT_DIR = join(__dirname, '../../../test-results/e2e708-tile-engine-proof');

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function setVp(ia: IndexedApp, s: number, e: number): Promise<void> {
  await ia.page.evaluate(
    ({ s, e }) => {
      const w = window as {
        __test?: {
          workspaceViewer?: { setViewport?: (r: { start: number; end: number }) => void };
        };
        __webglFireCameraChange?: (k: string) => void;
      };
      w.__test?.workspaceViewer?.setViewport?.({ start: Math.round(s), end: Math.round(e) });
      w.__webglFireCameraChange?.('zoom');
    },
    { s, e }
  );
}

async function visBp(ia: IndexedApp): Promise<number | null> {
  return ia.page.evaluate(() => {
    const m = (
      window as {
        __webglRenderer?: {
          getCurrentPathMapper?: () => { model?: { viewStartBp?: number; viewEndBp?: number } };
        };
      }
    ).__webglRenderer?.getCurrentPathMapper?.()?.model;
    return m && Number.isFinite(m.viewStartBp) && Number.isFinite(m.viewEndBp)
      ? Math.round((m.viewEndBp as number) - (m.viewStartBp as number))
      : null;
  });
}

interface Diag {
  recordCount: number;
  rowsMeshVisible: boolean;
  readDisplayMode: string | null;
  activeCoverageBinSize: number | null;
}
async function diag(ia: IndexedApp): Promise<Diag> {
  return ia.page.evaluate((tid) => {
    const r = (window as { __webglRenderer?: any }).__webglRenderer;
    const snap = r?.getRendererDebugSnapshot?.();
    const d = snap?.laneContract?.trackDiagnostics?.[tid] ?? null;
    return {
      recordCount: d?.recordCount ?? 0,
      rowsMeshVisible: d?.rowsMeshVisible === true,
      readDisplayMode: d?.readDisplayMode ?? null,
      activeCoverageBinSize: d?.activeCoverageBinSize ?? null,
    };
  }, TRACK);
}

async function engineFeed(
  ia: IndexedApp
): Promise<{ feeds: number; lastRecords: number; lastCovBin: number | null } | null> {
  return ia.page.evaluate(() => {
    const w = window as unknown as {
      __tileEngineFeed?: { feeds: number; lastRecords: number; lastCovBin: number | null };
    };
    return w.__tileEngineFeed ?? null;
  });
}

async function engineDebug(ia: IndexedApp): Promise<unknown> {
  return ia.page.evaluate(() => {
    const f = (window as unknown as { __tileEngineDebug?: () => unknown }).__tileEngineDebug;
    return typeof f === 'function' ? f() : null;
  });
}

async function bandGeo(
  ia: IndexedApp,
  track: string
): Promise<{ x: number; y: number; w: number; h: number } | null> {
  return ia.page.evaluate((t) => {
    const r = (window as { __webglRenderer?: any }).__webglRenderer;
    const snap = r?.getRendererDebugSnapshot?.();
    const tsb = snap?.trackScreenBounds ?? snap?.laneContract?.trackScreenBounds ?? null;
    const b = tsb?.[t];
    const c = r?.app?.canvas;
    if (!b || !c) return null;
    const rect = c.getBoundingClientRect();
    return { x: rect.left, y: rect.top + Math.max(0, b.topPx), w: rect.width, h: b.heightPx };
  }, track);
}

async function paintedFraction(
  ia: IndexedApp,
  geo: { x: number; y: number; w: number; h: number }
): Promise<number> {
  const cap = (await ia.cdp.send('Page.captureScreenshot', {
    format: 'png',
    clip: {
      x: Math.floor(geo.x),
      y: Math.floor(geo.y),
      width: Math.floor(geo.w),
      height: Math.max(1, Math.ceil(geo.h)),
      scale: 1,
    },
    captureBeyondViewport: false,
  })) as { data: string };
  const sharp = (await import('sharp')).default;
  const { data, info } = await sharp(Buffer.from(cap.data, 'base64'))
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const stride = info.width * info.channels;
  let nonBg = 0;
  for (let y = 0; y < info.height; y++)
    for (let x = 0; x < info.width; x++) {
      const i = y * stride + x * info.channels;
      const r = data[i],
        g = data[i + 1],
        b = data[i + 2],
        a = data[i + 3];
      if (a > 32 && (Math.abs(r - 255) > 16 || Math.abs(g - 255) > 16 || Math.abs(b - 255) > 16))
        nonBg++;
    }
  return nonBg / (info.width * info.height);
}

async function saveFrame(ia: IndexedApp, name: string): Promise<string> {
  mkdirSync(OUT_DIR, { recursive: true });
  const cap = (await ia.cdp.send('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: false,
  })) as { data: string };
  const out = join(OUT_DIR, `${name}.png`);
  const { writeFileSync } = await import('fs');
  writeFileSync(out, Buffer.from(cap.data, 'base64'));
  return out;
}

async function waitReadsPresent(
  ia: IndexedApp,
  center: number,
  maxMs: number
): Promise<{
  best: number;
  d: Diag;
  feed: Awaited<ReturnType<typeof engineFeed>>;
  present: boolean;
}> {
  const s = center - READ_WINDOW_BP / 2;
  const e = center + READ_WINDOW_BP / 2;
  await setVp(ia, s, e);
  let best = 0;
  let d = await diag(ia);
  let feed = await engineFeed(ia);
  const deadline = Date.now() + maxMs;
  while (Date.now() < deadline) {
    await sleep(1200);
    const g = await bandGeo(ia, TRACK);
    const f = g ? await paintedFraction(ia, g) : 0;
    if (f > best) best = f;
    d = await diag(ia);
    feed = await engineFeed(ia);
    const readsMode = d.readDisplayMode === 'reads' || d.readDisplayMode === 'blend';
    if (best >= READ_PRESENCE_MIN_FRACTION && d.recordCount > 0 && d.rowsMeshVisible && readsMode)
      break;
  }
  const readsMode = d.readDisplayMode === 'reads' || d.readDisplayMode === 'blend';
  const present =
    best >= READ_PRESENCE_MIN_FRACTION && d.recordCount > 0 && d.rowsMeshVisible && readsMode;
  return { best, d, feed, present };
}

test.describe('tile-engine reads-at-new-locus + coverage proof', () => {
  test.skip(!ENABLED, 'opt-in: WAYPOINT_FULLGENOME_PILEUP_E2E=1');
  test.skip(!GENOME_ASSETS_ROOT, GENOME_ASSETS_SKIP_REASON);
  test.skip(!ENGINE_GATE_ON, 'engine-path proof: requires WAYPOINT_TILE_ENGINE=1 opt-in');
  test.describe.configure({ timeout: 900_000 });

  test(`reads paint at a re-zoomed NEW locus via the live engine (${PRESET})`, async () => {
    try {
      requireFixturesFor(PRESET);
    } catch (e) {
      if (isFixtureMissing(e)) throw e;
      throw e;
    }

    const app = await launchIndexedApp(`tile-engine-proof-${PRESET}`);
    app.page.on('requestfailed', (req) => {
      const f = req.failure();
      const u = req.url();
      if (f && /tiles\/|:8099|127\.0\.0\.1|localhost/.test(u))
        console.log(`[reqfail] ${u.slice(0, 120)} → ${f.errorText}`);
    });

    const opened = (await app.page.evaluate(async () => {
      const t = (window as unknown as DesktopTestWindow).__test;
      try {
        return await t?.openReferenceAssembly?.('grch38');
      } catch (e: any) {
        return { ok: false, reason: String(e?.message ?? e) };
      }
    })) as { ok?: boolean };
    expect(opened?.ok, 'openReferenceAssembly failed').toBe(true);
    const applied = await app.page.evaluate(async (p) => {
      const w = window as {
        __scenarios?: { applyDevScenarioPreset?: (id: string) => Promise<unknown> };
      };
      try {
        await w.__scenarios?.applyDevScenarioPreset?.(p);
        return true;
      } catch {
        return false;
      }
    }, PRESET);
    expect(applied, 'applyDevScenarioPreset failed').toBe(true);

    const cameAlive = await waitForViewerAlive(
      app.page,
      Number(process.env.E2E708_ALIVE_MS) || 180_000
    );
    expect(cameAlive, 'assembly never came alive').toBe(true);
    let ready = false;
    for (let i = 0; i < 120; i++) {
      if (
        (await app.page.evaluate(
          () => (window as { __webglRenderer?: any }).__webglRenderer?.genome?.length ?? 0
        )) > 1e9
      ) {
        ready = true;
        break;
      }
      await sleep(1000);
    }
    expect(ready, 'genome never resolved').toBe(true);
    const offsets = (await app.page.evaluate(() => {
      const cs = (
        window as { __canvasStore?: { getState?: () => any } }
      ).__canvasStore?.getState?.();
      let asm: any = null;
      if (cs?.panels)
        for (const p of Object.values(cs.panels) as any[])
          for (const t of p.tabs ?? [])
            if (t?.indexedGenome?.assembly) asm = t.indexedGenome.assembly;
      if (!asm?.chromosomes) return null;
      let acc = 0;
      const out: Record<string, { off: number; len: number }> = {};
      for (const c of asm.chromosomes) {
        const len = c.length ?? c.lengthBp ?? 0;
        out[c.chrom] = { off: acc, len };
        acc += len;
      }
      return out;
    })) as Record<string, { off: number; len: number }> | null;
    expect(offsets, 'no chrom offsets').toBeTruthy();
    const center = (chrom: string, within: number): number => {
      const c = offsets![chrom] ?? offsets![chrom.replace(/^chr/, '')];
      return c.off + Math.min(within, Math.max(0, c.len - 1));
    };

    const A = center('chr11', 5_226_000);
    const NEW = center('chr1', 100_000_000);
    const FULL = (await app.page.evaluate(
      () => (window as { __webglRenderer?: any }).__webglRenderer?.genome?.length ?? 0
    )) as number;

    const atA = await waitReadsPresent(app, A, 25_000);
    console.log(
      `[proof] locus A (chr11 HBB): present=${atA.present} band=${(atA.best * 100).toFixed(1)}% ` +
        `records=${atA.d.recordCount} engineFeeds=${atA.feed?.feeds} engineRecords=${atA.feed?.lastRecords}`
    );
    console.log(`[proof] engine cache @locusA: ${JSON.stringify(await engineDebug(app))}`);
    const frameA = await saveFrame(app, '01-reads-at-locusA-chr11-HBB');

    await setVp(app, 0, FULL);
    await sleep(1200);

    const atNew = await waitReadsPresent(app, NEW, 35_000);
    const newVisBp = await visBp(app);
    console.log(
      `[proof] NEW locus (chr1:100M): present=${atNew.present} band=${(atNew.best * 100).toFixed(1)}% ` +
        `records=${atNew.d.recordCount} rowsMesh=${atNew.d.rowsMeshVisible} mode=${atNew.d.readDisplayMode} ` +
        `covBin=${atNew.d.activeCoverageBinSize}bp visBp=${newVisBp} ` +
        `engineFeeds=${atNew.feed?.feeds} engineRecords=${atNew.feed?.lastRecords} engineCovBin=${atNew.feed?.lastCovBin}`
    );
    console.log(`[proof] engine cache @NEW locus: ${JSON.stringify(await engineDebug(app))}`);
    const frameNew = await saveFrame(app, '02-reads-at-NEW-locus-chr1-100M');

    await setVp(app, NEW - 10_000_000 / 2, NEW + 10_000_000 / 2);
    let wideBin: number | null = null;
    for (let t = 0; t < 9; t++) {
      await sleep(850);
      const d = await diag(app);
      if (d.activeCoverageBinSize && (wideBin == null || d.activeCoverageBinSize < wideBin))
        wideBin = d.activeCoverageBinSize;
    }
    const frameCovWide = await saveFrame(app, '03-coverage-wide-10Mb-chr1');
    await setVp(app, NEW - 120_000 / 2, NEW + 120_000 / 2);
    let narrowBin: number | null = null;
    let covBandMin = 1;
    for (let t = 0; t < 9; t++) {
      await sleep(850);
      const d = await diag(app);
      if (d.activeCoverageBinSize && (narrowBin == null || d.activeCoverageBinSize < narrowBin))
        narrowBin = d.activeCoverageBinSize;
      const g = await bandGeo(app, TRACK);
      const painted = g ? await paintedFraction(app, g) : 0;
      if (painted < covBandMin) covBandMin = painted;
    }
    const frameCovNarrow = await saveFrame(app, '04-coverage-narrow-120kb-chr1');
    const refineRatio = wideBin && narrowBin ? wideBin / narrowBin : null;
    console.log(
      `[proof] coverage refine: wide=${wideBin}bp narrow=${narrowBin}bp ratio=${refineRatio?.toFixed(1)}× ` +
        `bandPaintedMin=${(covBandMin * 100).toFixed(1)}%`
    );

    console.log(
      `[proof] SAVED FRAMES:\n  ${[frameA, frameNew, frameCovWide, frameCovNarrow].join('\n  ')}`
    );

    await closeIndexedApp(app);

    const fails: string[] = [];
    if (!atNew.present)
      fails.push(
        `reads ABSENT at NEW locus (band=${(atNew.best * 100).toFixed(1)}%, records=${atNew.d.recordCount}, ` +
          `mode=${atNew.d.readDisplayMode}) — engine did not paint reads at the re-zoomed locus`
      );
    if ((atNew.feed?.feeds ?? 0) === 0)
      fails.push(
        'engine produced ZERO feeds — the tile engine never ran (check sidecar fetch/runtime wiring)'
      );
    if (refineRatio != null && refineRatio < 4)
      fails.push(
        `coverage did NOT refine: wide=${wideBin}bp → narrow=${narrowBin}bp (${refineRatio.toFixed(1)}× — stuck bin)`
      );
    expect(fails, `tile-engine proof failures:\n  ${fails.join('\n  ')}`).toEqual([]);
  });
});
