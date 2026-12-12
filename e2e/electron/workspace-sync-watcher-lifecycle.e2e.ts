// @electron-lane macos-gpu
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test, expect } from './electron-fixtures';
import { captureProofSourceClosure } from './fixtures/proof-source-closure';
import type { AppScenario } from '../../apps/desktop/src/test/scenarios/types';
import {
  createRendererDefines,
  testRendererDefineValues,
} from '../../apps/desktop/src/shared/renderer-build-defines';

process.env.DNAFORGE_BACKGROUND_WINDOW = '1';
test.use({ electronLaunchConfig: { isolateOperationRuntime: true } });

const proofFiles = [
  'apps/desktop/src/main/workspace-sync-watcher.ts',
  'apps/desktop/src/main/workspace-sync-runtime.ts',
  'apps/desktop/src/main/ipc/git-read-executor.ts',
  'apps/desktop/src/test/scenarios/apply-dev.ts',
  'pnpm-lock.yaml',
  'e2e/electron/workspace-sync-watcher-lifecycle.e2e.ts',
  'e2e/electron/fixtures/workspace-sync-watcher-lifecycle-main.ts',
  'e2e/electron/fixtures/proof-source-closure.ts',
];

const expectedCases = [
  'eight concurrent native starts share one generation',
  'stop before deferred initialization acquires no native resources',
  'stop during native initialization prevents late timer',
  'replacement old-first detects a saved native edit',
  'replacement new-first detects a saved native edit',
  'retired native and timer callbacks cannot target replacement',
  'B initializes and detects a real edit while A is held',
  'one real polling fallback survives controlled native/initial-scan refusals',
  'public initialization stays owned by idle and stop',
  'startup manual Sync and disable drain one retired generation',
  'actual upload drain rechecks newly admitted watcher ownership',
  'default runtime startup detects real saved edits through its normal upload queue',
];

test('P16 native macOS lifecycle preserves ownership and the default startup upload route', async ({
  page,
  electronApp,
}, info) => {
  test.setTimeout(180_000);
  expect(process.platform).toBe('darwin');
  const repository = resolve(__dirname, '../..');
  const head = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: repository,
    encoding: 'utf8',
  }).trim();
  const source = await Promise.all(
    proofFiles.map(async (path) => {
      const bytes = await readFile(resolve(repository, path));
      const committed = execFileSync('git', ['show', `${head}:${path}`], { cwd: repository });
      expect(bytes.equals(committed), `${path} must belong to the proof source commit`).toBe(true);
      return { path, sha256: createHash('sha256').update(bytes).digest('hex') };
    })
  );
  await page.waitForFunction(() => {
    const windowWithScenario = window as unknown as {
      __scenarios?: { applyScenarioDev?: unknown };
      __test?: { getWorkspaceRootPaths?: unknown };
    };
    return (
      typeof windowWithScenario.__scenarios?.applyScenarioDev === 'function' &&
      typeof windowWithScenario.__test?.getWorkspaceRootPaths === 'function'
    );
  });
  const scenario: AppScenario = {
    dev: {
      scenarioId: 'p16-native-lifecycle',
      initializeGit: true,
      initialGitCommitMessage: 'Initialize P16 synthetic native projects',
    },
    workspace: {
      folders: [
        { path: '/mock/p16-native/A', name: 'P16 native A' },
        { path: '/mock/p16-native/B', name: 'P16 native B' },
      ],
      selectedPath: '/mock/p16-native/A',
    },
    sequenceSources: {
      'p16-native-sequence-a': {
        sourcePath: '/mock/p16-native/A/sequence-a.fa',
        name: 'P16 sequence A',
      },
      'p16-native-sequence-b': {
        sourcePath: '/mock/p16-native/B/sequence-b.fa',
        name: 'P16 sequence B',
      },
    },
    files: {
      '/mock/p16-native/A/sequence-a.fa': '>P16_A\nACGTACGTACGTACGTACGTACGT\n',
      '/mock/p16-native/B/sequence-b.fa': '>P16_B\nTGCATGCATGCATGCATGCATGCA\n',
      '/mock/p16-native/A/notes.txt': 'Synthetic project A notes.\n',
      '/mock/p16-native/B/notes.txt': 'Synthetic project B notes.\n',
    },
  };
  const roots = await page.evaluate(async (scenario) => {
    const bridge = window as unknown as {
      __scenarios: { applyScenarioDev: (input: AppScenario) => Promise<void> };
      __workspaceStore: { getState: () => { folders: Array<{ name: string; path: string }> } };
      __test: { getWorkspaceRootPaths: () => string[] };
    };
    await bridge.__scenarios.applyScenarioDev(scenario);
    return ['P16 native A', 'P16 native B'].map((name) => {
      const folders = bridge.__workspaceStore
        .getState()
        .folders.filter((folder) => folder.name === name);
      if (folders.length !== 1 || !bridge.__test.getWorkspaceRootPaths().includes(folders[0].path))
        throw new Error(`DevPanel product workspace loader did not mount ${name}`);
      return folders[0].path;
    });
  }, scenario);
  expect(roots).toHaveLength(2);
  expect(new Set(roots).size).toBe(2);
  await mkdir(info.outputDir, { recursive: true });
  const fixturePath = info.outputPath('workspace-sync-watcher-lifecycle-main.cjs');
  const built = await build({
    absWorkingDir: repository,
    entryPoints: ['e2e/electron/fixtures/workspace-sync-watcher-lifecycle-main.ts'],
    outfile: fixturePath,
    bundle: true,
    metafile: true,
    platform: 'node',
    format: 'cjs',
    external: ['electron', 'better-sqlite3', '@sentry/electron/main', 'dugite'],
    define: createRendererDefines(testRendererDefineValues({ appVersion: '1.0.0' })),
  });
  const closure = await captureProofSourceClosure({
    repository,
    moduleIds: Object.keys(built.metafile.inputs),
  });
  const bundleSha256 = createHash('sha256')
    .update(await readFile(fixturePath))
    .digest('hex');
  const identity = {
    head,
    source,
    bundleSha256,
    closureSha256: createHash('sha256').update(JSON.stringify(closure)).digest('hex'),
  };
  await writeFile(
    info.outputPath('source-closure.json'),
    JSON.stringify({ ...identity, closure }, null, 2)
  );
  try {
    const result = await electronApp.evaluate(
      async ({ app }, input) => {
        const requireFromMain = process.getBuiltinModule('module').createRequire(process.execPath);
        const fixture: typeof import('./fixtures/workspace-sync-watcher-lifecycle-main') =
          requireFromMain(input.fixturePath);
        const DatabaseConstructor: typeof import('better-sqlite3') =
          requireFromMain('better-sqlite3');
        const path = process.getBuiltinModule('path');
        return fixture.runNativeWatcherProof(
          {
            databasePath: path.join(app.getPath('userData'), 'dnaforge.db'),
            roots: input.roots,
            outputDir: input.outputDir,
            source: input.identity,
          },
          DatabaseConstructor
        );
      },
      {
        fixturePath,
        roots: [roots[0], roots[1]] as [string, string],
        outputDir: info.outputDir,
        identity,
      }
    );
    expect(result.cases).toEqual(expectedCases);
    expect(result.resourceCounts.every((owner) => owner.active === 0)).toBe(true);
    expect(result.scanCoalescingQualified).toBe(false);
    expect(result.cloudAccepted).toBe(false);
  } finally {
    for (const name of ['native-watcher-receipt.json', 'source-closure.json']) {
      const path = info.outputPath(name);
      if (existsSync(path)) await info.attach(name, { path, contentType: 'application/json' });
    }
  }
});
