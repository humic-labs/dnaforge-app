// @electron-lane manual: WebGL diagnostic harness; needs WAYPOINT_WEBGL_DIAGNOSTIC_E2E=1 and the MG1655 genome
import {
  test as base,
  expect,
  _electron,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { join } from 'path';
import { writeFileSync, mkdirSync } from 'fs';
import { fixturePath } from './fixtures/git-workspace';
import {
  cleanupWebGLElectron,
  createWebGLElectronEnv,
  createWebGLUserData,
  ELECTRON_MAIN,
  prepareWebGLPage,
} from './fixtures/webgl-electron';

const OUT_DIR = join(__dirname, '../../.evidence/webgl-perf-profiler');

const test = base.extend<{ electronApp: ElectronApplication; page: Page }>({
  // eslint-disable-next-line no-empty-pattern
  electronApp: async ({}, use, testInfo) => {
    const userData = createWebGLUserData(
      `electron-userdata-webgl-perf-profiler-${process.pid}-${testInfo.workerIndex}`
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
      app.process().stdout?.on('data', (chunk) => {
        const s = chunk.toString();
        if (s.includes('[main ')) process.stdout.write(s);
      });
      app.process().stderr?.on('data', (chunk) => {
        const s = chunk.toString();
        if (s.includes('[main ')) process.stdout.write(s);
      });
      await use(app);
    } finally {
      await cleanupWebGLElectron(app, userData);
    }
  },
  page: async ({ electronApp }, use) => {
    const page = await electronApp.firstWindow();
    page.on('console', (msg) => {
      const t = msg.type();
      if (t === 'error' || t === 'warning') console.log(`[renderer ${t}]`, msg.text());
    });
    page.on('pageerror', (err) => console.error('[PAGE ERR]', err.stack || err.message));
    await prepareWebGLPage(page);
    await use(page);
  },
});

test.skip(
  process.env.WAYPOINT_WEBGL_DIAGNOSTIC_E2E !== '1',
  'WebGL profiler diagnostic is opt-in; run with WAYPOINT_WEBGL_DIAGNOSTIC_E2E=1'
);

const MG1655_PATH = process.env.WAYPOINT_MG1655_PATH ?? fixturePath('mg1655Complete');

type ProfilerEntry = { name: string; t: number; dt: number; detail?: unknown };
type OpStat = {
  op: string;
  count: number;
  totalMs: number;
  meanMs: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
};

async function snapshotProfiler(page: Page): Promise<ProfilerEntry[]> {
  return page.evaluate(() => {
    const w = window as unknown as { __perfEntries?: () => ProfilerEntry[] };
    return w.__perfEntries ? w.__perfEntries() : [];
  });
}

async function clearProfiler(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __perfClear?: () => void };
    w.__perfClear?.();
  });
}

function summarize(entries: ProfilerEntry[]): OpStat[] {
  const buckets = new Map<string, number[]>();
  for (const e of entries) {
    if (e.dt <= 0) continue;
    let arr = buckets.get(e.name);
    if (!arr) {
      arr = [];
      buckets.set(e.name, arr);
    }
    arr.push(e.dt);
  }
  const stats: OpStat[] = [];
  for (const [op, arr] of buckets) {
    arr.sort((a, b) => a - b);
    const total = arr.reduce((s, v) => s + v, 0);
    const pick = (p: number) => arr[Math.min(arr.length - 1, Math.floor((arr.length - 1) * p))];
    stats.push({
      op,
      count: arr.length,
      totalMs: +total.toFixed(2),
      meanMs: +(total / arr.length).toFixed(2),
      p50Ms: +pick(0.5).toFixed(2),
      p95Ms: +pick(0.95).toFixed(2),
      p99Ms: +pick(0.99).toFixed(2),
      maxMs: +arr[arr.length - 1].toFixed(2),
    });
  }
  stats.sort((a, b) => b.totalMs - a.totalMs);
  return stats;
}

function writeScenario(name: string, entries: ProfilerEntry[]): void {
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(join(OUT_DIR, `${name}.json`), JSON.stringify(entries, null, 2));
  const stats = summarize(entries);
  writeFileSync(join(OUT_DIR, `${name}-stats.json`), JSON.stringify(stats, null, 2));
  console.log(`\n=== ${name} — top 15 by total time ===`);
  for (const s of stats.slice(0, 15)) {
    console.log(
      `  ${s.op.padEnd(40)} n=${String(s.count).padStart(4)} total=${String(
        s.totalMs.toFixed(1)
      ).padStart(8)}ms mean=${String(s.meanMs.toFixed(2)).padStart(7)}ms p95=${String(
        s.p95Ms.toFixed(2)
      ).padStart(7)}ms max=${String(s.maxMs.toFixed(2)).padStart(7)}ms`
    );
  }
}

test.describe('WebGL map profiler diagnostic', () => {
  test('IPC readFile size scaling', async ({ page }) => {
    test.setTimeout(180_000);
    await page.waitForFunction(() => !!(window as { __test?: unknown }).__test, null, {
      timeout: 30_000,
    });
    const sizes = [10 * 1024, 1024 * 1024, 5 * 1024 * 1024, 20 * 1024 * 1024];
    const appDataDir = await page.evaluate(async () => {
      const api = (window as { electronAPI: { path: { appDataDir: () => Promise<string> } } })
        .electronAPI;
      return api.path.appDataDir();
    });
    const tmpBase = `${appDataDir}/ipc-bench`;
    for (const n of sizes) {
      const path = `${tmpBase}-${n}.bin`;
      await page.evaluate(
        async ([p, sz]) => {
          const content = 'A'.repeat(sz);
          await (
            window as {
              electronAPI: { fs: { writeTextFile: (p: string, c: string) => Promise<void> } };
            }
          ).electronAPI.fs.writeTextFile(p, content);
        },
        [path, n]
      );
      const t = await page.evaluate(async (p) => {
        const t0 = performance.now();
        const bytes = await (
          window as { electronAPI: { fs: { readFile: (p: string) => Promise<Uint8Array> } } }
        ).electronAPI.fs.readFile(p);
        const t1 = performance.now();
        return { ms: t1 - t0, len: bytes.length };
      }, path);
      console.log(
        `[IPC bench] readFile(${n.toString().padStart(10)} B) => ${t.ms.toFixed(1)}ms, ${(n / t.ms / 1024).toFixed(0)} KB/ms`
      );
    }
  });

  test('profile MG1655 load + click lifecycle', async ({ page }) => {
    test.setTimeout(300_000);

    await page.waitForFunction(() => !!(window as { __test?: unknown }).__test, null, {
      timeout: 30_000,
    });
    await page.evaluate(() => {
      const w = window as {
        __webglExposeForTests?: boolean;
        __skipWelcome?: boolean;
        __perfEnabled?: boolean;
      };
      w.__webglExposeForTests = true;
      w.__skipWelcome = true;
      w.__perfEnabled = true;
    });

    await clearProfiler(page);
    const loadT0 = Date.now();
    await page.evaluate(async (p) => {
      await (
        window as { __test: { openSequenceTab: (path: string) => Promise<void> } }
      ).__test.openSequenceTab(p);
    }, MG1655_PATH);
    await expect(page.locator('[data-testid="sequence-viewer-container"]')).toBeVisible({
      timeout: 60_000,
    });
    await page.waitForFunction(
      () => (window as { __webglReady?: boolean }).__webglReady === true,
      null,
      { timeout: 90_000 }
    );
    const loadWall = Date.now() - loadT0;
    console.log(`\n[WALL] load MG1655 end-to-end: ${loadWall}ms`);
    const loadEntries = await snapshotProfiler(page);
    writeScenario('01-load-mg1655', loadEntries);

    await clearProfiler(page);
    await page.evaluate(async () => {
      for (let i = 0; i < 10; i++) {
        await new Promise<void>((res) => requestAnimationFrame(() => res()));
      }
    });
    const idleEntries = await snapshotProfiler(page);
    writeScenario('02-idle-frames', idleEntries);

    await clearProfiler(page);
    await page.evaluate(async () => {
      const s = (
        window as {
          __webglState: { highlightRange: [number, number] | null; selectedIds: Set<number> };
        }
      ).__webglState;
      s.highlightRange = [1_000_000, 1_500_000];
      s.selectedIds.clear();
      s.selectedIds.add(1);
      for (let i = 0; i < 3; i++) {
        await new Promise<void>((res) => requestAnimationFrame(() => res()));
      }
      s.highlightRange = null;
      s.selectedIds.clear();
      for (let i = 0; i < 3; i++) {
        await new Promise<void>((res) => requestAnimationFrame(() => res()));
      }
    });
    const highlightEntries = await snapshotProfiler(page);
    writeScenario('03-highlight-set-clear', highlightEntries);

    await clearProfiler(page);
    await page.evaluate(async () => {
      const s = (window as { __webglState: { zoom: number } }).__webglState;
      for (const z of [1, 5, 10, 30, 100, 300, 1000]) {
        s.zoom = z;
        for (let i = 0; i < 2; i++) {
          await new Promise<void>((res) => requestAnimationFrame(() => res()));
        }
      }
    });
    const zoomEntries = await snapshotProfiler(page);
    writeScenario('04-zoom-sweep', zoomEntries);

    console.log(`\n✅ Profiler dumps written to ${OUT_DIR}`);
  });
});
