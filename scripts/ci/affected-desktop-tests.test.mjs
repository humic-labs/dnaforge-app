import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { selectAffectedDesktopTests } from './affected-desktop-tests.mjs';

function createFixture(t, files) {
  const root = mkdtempSync(path.join(tmpdir(), 'dnaforge-affected-tests-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [relPath, content] of Object.entries(files)) {
    const full = path.join(root, relPath);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  return root;
}

test('traces relative, ESM .js, index, alias, dynamic, require, vi.mock, URL, and query imports', (t) => {
  const root = createFixture(t, {
    'apps/desktop/vitest.config.ts': `
      import path from 'path';
      export default {
        resolve: {
          alias: {
            '@': path.resolve(__dirname, './src'),
            '@custom/helper': path.resolve(
              __dirname,
              './src/shared/custom-helper.ts'
            ),
          },
        },
      };
    `,
    'apps/desktop/src/shared/leaf.ts': 'export const leaf = 1;\n',
    'apps/desktop/src/shared/mid.ts': "export { leaf } from './leaf.js';\n",
    'apps/desktop/src/shared/dir/index.tsx':
      "import { leaf } from '../mid';\nexport const Dir = () => leaf;\n",
    'apps/desktop/src/shared/custom-helper.ts':
      "import { leaf } from '@/shared/leaf';\nexport const h = leaf;\n",
    'apps/desktop/src/shared/worker-entry.ts': 'export const worker = true;\n',
    'apps/desktop/src/shared/raw-source.ts': 'export const raw = 1;\n',
    'apps/desktop/src/features/a.test.tsx':
      "import { Dir } from '../shared/dir';\nexport { Dir };\n",
    'apps/desktop/src/features/b.test.ts': "import { h } from '@custom/helper';\nexport { h };\n",
    'apps/desktop/src/features/c.test.ts':
      "async function run() { return import('../shared/leaf'); }\nexport { run };\n",
    'apps/desktop/src/features/d.test.ts': "const x = require('../shared/leaf');\nexport { x };\n",
    'apps/desktop/src/features/e.test.ts': "vi.mock('../shared/leaf', () => ({ leaf: 2 }));\n",
    'apps/desktop/src/features/f.test.ts':
      "async function g() { return vi.importActual<typeof import('../shared/leaf')>('../shared/leaf'); }\nexport { g };\n",
    'apps/desktop/src/features/g.test.ts': "import '../shared/leaf';\n",
    'apps/desktop/src/features/worker.test.ts':
      "vi.mock('../shared/worker-entry?nodeWorker', () => ({}));\n",
    'apps/desktop/src/features/url.test.ts':
      "export const u = new URL('../shared/worker-entry.ts', import.meta.url);\n",
    'apps/desktop/src/features/raw.test.ts':
      "import src from '../shared/raw-source.ts?raw';\nexport { src };\n",
    'apps/desktop/src/features/unrelated.test.ts': 'export const untouched = true;\n',
    'e2e/helpers/bridge.test.ts':
      "import { leaf } from '../../apps/desktop/src/shared/leaf';\nexport { leaf };\n",
  });

  const leafResult = selectAffectedDesktopTests({
    root,
    changedPaths: ['apps/desktop/src/shared/leaf.ts'],
    maxShards: 4,
  });
  assert.equal(leafResult.mode, 'affected');
  assert.deepEqual(leafResult.shards, [1]);
  assert.deepEqual(leafResult.files, [
    '../../e2e/helpers/bridge.test.ts',
    'src/features/a.test.tsx',
    'src/features/b.test.ts',
    'src/features/c.test.ts',
    'src/features/d.test.ts',
    'src/features/e.test.ts',
    'src/features/f.test.ts',
    'src/features/g.test.ts',
  ]);

  const workerResult = selectAffectedDesktopTests({
    root,
    changedPaths: ['apps/desktop/src/shared/worker-entry.ts'],
    maxShards: 4,
  });
  assert.equal(workerResult.mode, 'affected');
  assert.deepEqual(workerResult.files, ['src/features/url.test.ts', 'src/features/worker.test.ts']);

  const rawResult = selectAffectedDesktopTests({
    root,
    changedPaths: ['apps/desktop/src/shared/raw-source.ts'],
    maxShards: 4,
  });
  assert.equal(rawResult.mode, 'affected');
  assert.deepEqual(rawResult.files, ['src/features/raw.test.ts']);
});

test('follows the unit-test aliases declared by the desktop workspace', (t) => {
  const root = createFixture(t, {
    'apps/desktop/source-aliases.json': JSON.stringify({
      paths: { '@module': './src/unit.ts', '@renderer': './src/renderer.ts' },
      exclude: { unit: ['@renderer'] },
    }),
    'apps/desktop/src/unit.ts': 'export const value = 1;',
    'apps/desktop/src/renderer.ts': 'export const value = 2;',
    'apps/desktop/src/uses-module.test.ts': "import '@module';",
    'apps/desktop/src/uses-renderer.test.ts': "import '@renderer';",
  });

  const result = selectAffectedDesktopTests({
    root,
    changedPaths: ['apps/desktop/src/unit.ts', 'apps/desktop/src/renderer.ts'],
  });
  assert.deepEqual(result.files, ['src/uses-module.test.ts']);
});

test('resolves workspace package exact subpaths, wildcards, root fallbacks, and package-test-only isolation', (t) => {
  const root = createFixture(t, {
    'packages/core/bio/package.json': JSON.stringify({
      name: '@waypoint/bio',
      main: './src/index.ts',
      exports: {
        '.': {
          types: './src/index.ts',
          'dnaforge-node-runtime': './dist/index.js',
          import: './src/index.ts',
          default: './src/index.ts',
        },
        './iupac': {
          types: './src/iupac.ts',
          import: './src/iupac.ts',
          default: './src/iupac.ts',
        },
        './shared/*': {
          types: './src/shared/*.ts',
          import: './src/shared/*.ts',
          default: './src/shared/*.ts',
        },
      },
    }),
    'packages/core/bio/src/index.ts': "export * from './iupac';\n",
    'packages/core/bio/src/iupac.ts': 'export const bases = "ACGT";\n',
    'packages/core/bio/src/internal.ts': 'export const hidden = 42;\n',
    'packages/core/bio/src/shared/alpha.ts': 'export const alpha = 1;\n',
    'packages/core/bio/src/shared/beta.ts': 'export const beta = 2;\n',
    'packages/core/bio/src/iupac.test.ts': "import { bases } from './iupac';\nexport { bases };\n",
    'packages/core/bio/src/__tests__/helper.ts': 'export const fixture = 1;\n',
    'apps/desktop/src/uses-root.test.ts': "import '@waypoint/bio';\n",
    'apps/desktop/src/uses-iupac.test.ts':
      "import { bases } from '@waypoint/bio/iupac';\nexport { bases };\n",
    'apps/desktop/src/uses-alpha.test.ts':
      "import { alpha } from '@waypoint/bio/shared/alpha';\nexport { alpha };\n",
    'apps/desktop/src/uses-beta.test.ts':
      "import { beta } from '@waypoint/bio/shared/beta';\nexport { beta };\n",
    'apps/desktop/src/uses-unknown-sub.test.ts': "import '@waypoint/bio/unresolvable';\n",
  });

  const exactSubpath = selectAffectedDesktopTests({
    root,
    changedPaths: ['packages/core/bio/src/shared/alpha.ts'],
    maxShards: 4,
  });
  assert.equal(exactSubpath.mode, 'affected');
  assert.deepEqual(exactSubpath.files, [
    'src/uses-alpha.test.ts',
    'src/uses-root.test.ts',
    'src/uses-unknown-sub.test.ts',
  ]);

  const unexportedInternal = selectAffectedDesktopTests({
    root,
    changedPaths: ['packages/core/bio/src/internal.ts'],
    maxShards: 4,
  });
  assert.equal(unexportedInternal.mode, 'affected');
  assert.deepEqual(unexportedInternal.files, [
    'src/uses-root.test.ts',
    'src/uses-unknown-sub.test.ts',
  ]);

  const pkgTestOnly = selectAffectedDesktopTests({
    root,
    changedPaths: [
      'packages/core/bio/src/iupac.test.ts',
      'packages/core/bio/src/__tests__/helper.ts',
    ],
    maxShards: 4,
  });
  assert.deepEqual(pkgTestOnly, {
    mode: 'none',
    reason: 'package-test-only',
    files: [],
    shards: [],
  });
});

test('includes sibling stem tests, changed tests, main/preload bundling test, and respects Vitest exclusions', (t) => {
  const root = createFixture(t, {
    'apps/desktop/src/features/widget.ts': 'export const widget = 1;\n',
    'apps/desktop/src/features/widget.test.ts': 'export const a = 1;\n',
    'apps/desktop/src/features/widget.layout.test.tsx': 'export const b = 2;\n',
    'apps/desktop/src/features/__tests__/widget-extra.test.ts': 'export const c = 3;\n',
    'apps/desktop/src/features/other.test.ts': 'export const d = 4;\n',
    'apps/desktop/src/main/ipc.ts': 'export const ipc = 1;\n',
    'apps/desktop/src/main/__tests__/bundling.test.ts': 'export const bundle = 1;\n',
    'apps/desktop/src/preload/bridge.ts': 'export const bridge = 1;\n',
    'apps/desktop/src/features/ai/__tests__/integration/live.test.ts':
      "import { widget } from '../../../widget';\nexport { widget };\n",
    'apps/desktop/src/features/assembly-graph/__tests__/inference/generate-browser-data.test.ts':
      "import { widget } from '../../../../widget';\nexport { widget };\n",
  });

  const rendererResult = selectAffectedDesktopTests({
    root,
    changedPaths: ['apps/desktop/src/features/widget.ts'],
    maxShards: 4,
  });
  assert.equal(rendererResult.mode, 'affected');
  assert.deepEqual(rendererResult.files, [
    'src/features/__tests__/widget-extra.test.ts',
    'src/features/widget.layout.test.tsx',
    'src/features/widget.test.ts',
  ]);

  const mainResult = selectAffectedDesktopTests({
    root,
    changedPaths: ['apps/desktop/src/main/ipc.ts'],
    maxShards: 4,
  });
  assert.equal(mainResult.mode, 'affected');
  assert.deepEqual(mainResult.files, ['src/main/__tests__/bundling.test.ts']);

  const preloadResult = selectAffectedDesktopTests({
    root,
    changedPaths: ['apps/desktop/src/preload/bridge.ts'],
    maxShards: 4,
  });
  assert.equal(preloadResult.mode, 'affected');
  assert.deepEqual(preloadResult.files, ['src/main/__tests__/bundling.test.ts']);
});

test('falls back conservatively to full on global config, harness, assets, deleted sources, unmapped sources, and threshold', (t) => {
  const root = createFixture(t, {
    'apps/desktop/src/orphan.ts': 'export const orphan = 1;\n',
    'apps/desktop/src/shared.ts': 'export const shared = 1;\n',
    'apps/desktop/src/a.test.ts': "import { shared } from './shared';\nexport { shared };\n",
    'apps/desktop/src/b.test.ts': "import { shared } from './shared';\nexport { shared };\n",
    'apps/desktop/src/c.test.ts': "import { shared } from './shared';\nexport { shared };\n",
    'apps/desktop/src/features/ai/__tests__/integration/live.test.ts': 'export const x = 1;\n',
  });

  const fullCases = [
    ['package.json', 'global-or-non-desktop-config'],
    ['pnpm-lock.yaml', 'global-or-non-desktop-config'],
    ['pnpm-workspace.yaml', 'global-or-non-desktop-config'],
    ['.nvmrc', 'global-or-non-desktop-config'],
    ['.npmrc', 'global-or-non-desktop-config'],
    ['tsconfig.base.json', 'global-or-non-desktop-config'],
    ['.github/workflows/pr-preflight.yml', 'global-or-non-desktop-config'],
    ['.ci/desktop-skips.json', 'global-or-non-desktop-config'],
    ['scripts/ci/preflight.mjs', 'global-or-non-desktop-config'],
    ['test-fixtures/sample.gb', 'global-or-non-desktop-config'],
    ['e2e/electron/smoke.spec.ts', 'global-or-non-desktop-config'],
    ['apps/desktop/package.json', 'desktop-config-or-harness'],
    ['apps/desktop/vitest.config.ts', 'desktop-config-or-harness'],
    ['apps/desktop/tsconfig.json', 'desktop-config-or-harness'],
    ['apps/desktop/electron.vite.config.ts', 'desktop-config-or-harness'],
    ['apps/desktop/scripts/run-tests.mjs', 'desktop-config-or-harness'],
    ['apps/desktop/drizzle/0001.sql', 'desktop-config-or-harness'],
    ['apps/desktop/src/test/setup.ts', 'desktop-test-harness'],
    ['apps/desktop/src/styles/app.css', 'non-ts-asset'],
    ['apps/desktop/src/data/manifest.json', 'non-ts-asset'],
    ['packages/core/foo/package.json', 'package-config-change'],
    ['packages/core/foo/vitest.config.ts', 'package-config-change'],
    ['packages/core/foo/src/schema.json', 'non-ts-asset'],
    ['apps/desktop/src/deleted-module.ts', 'deleted-source-file'],
    ['packages/core/foo/src/deleted-lib.ts', 'deleted-source-file'],
    ['apps/desktop/src/orphan.ts', 'unmapped-source-fallback'],
    ['apps/desktop/src/features/ai/__tests__/integration/live.test.ts', 'unmapped-source-fallback'],
  ];

  for (const [changedPath, expectedReason] of fullCases) {
    const result = selectAffectedDesktopTests({
      root,
      changedPaths: [changedPath],
      maxShards: 4,
    });
    assert.deepEqual(
      result,
      { mode: 'full', reason: expectedReason, files: null, shards: [1, 2, 3, 4] },
      `Unexpected result for ${changedPath}`
    );
  }

  const deletedTestWithLiveTest = selectAffectedDesktopTests({
    root,
    changedPaths: ['apps/desktop/src/deleted.test.ts', 'apps/desktop/src/a.test.ts'],
    maxShards: 4,
  });
  assert.deepEqual(deletedTestWithLiveTest, {
    mode: 'affected',
    reason: 'reverse-import-graph',
    files: ['src/a.test.ts'],
    shards: [1],
  });

  const exceeded = selectAffectedDesktopTests({
    root,
    changedPaths: ['apps/desktop/src/shared.ts'],
    maxShards: 4,
    maxAffectedFiles: 2,
  });
  assert.deepEqual(exceeded, {
    mode: 'full',
    reason: 'exceeded-affected-threshold',
    files: null,
    shards: [1, 2, 3, 4],
  });
});

test('ignores docs and Python paths alongside desktop TS changes and scales shard count dynamically', (t) => {
  const files = {
    'apps/desktop/src/core.ts': 'export const core = 1;\n',
  };
  for (let index = 1; index <= 45; index += 1) {
    files[`apps/desktop/src/t${String(index).padStart(2, '0')}.test.ts`] =
      "import { core } from './core';\nexport { core };\n";
  }
  const root = createFixture(t, files);

  const mixed = selectAffectedDesktopTests({
    root,
    changedPaths: [
      'docs/notes.md',
      'apps/api/server.py',
      'packages/annotation/src/main.py',
      'apps/desktop/src/core.ts',
    ],
    maxShards: 4,
  });
  assert.equal(mixed.mode, 'affected');
  assert.equal(mixed.files.length, 45);
  assert.deepEqual(mixed.shards, [1, 2, 3]);

  const capped = selectAffectedDesktopTests({
    root,
    changedPaths: ['apps/desktop/src/core.ts'],
    maxShards: 2,
  });
  assert.deepEqual(capped.shards, [1, 2]);

  const nonDesktopOnly = selectAffectedDesktopTests({
    root,
    changedPaths: ['docs/notes.md', 'apps/api/server.py', 'packages/annotation/src/main.py'],
    maxShards: 4,
  });
  assert.deepEqual(nonDesktopOnly, {
    mode: 'none',
    reason: 'no-desktop-changes',
    files: [],
    shards: [],
  });
});

test('rejects invalid inputs fail closed', (t) => {
  const root = createFixture(t, {});
  assert.throws(() => selectAffectedDesktopTests({ root: '', changedPaths: ['a.ts'] }));
  assert.throws(() => selectAffectedDesktopTests({ root, changedPaths: [] }));
  assert.throws(() => selectAffectedDesktopTests({ root, changedPaths: ['/abs.ts'] }));
  assert.throws(() => selectAffectedDesktopTests({ root, changedPaths: ['../escape.ts'] }));
  assert.throws(() => selectAffectedDesktopTests({ root, changedPaths: ['a.ts'], maxShards: 0 }));
});
