import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import {
  buildNativeFixture,
  put,
  sha,
  writeNativeFixtureSources,
} from './native-renderer-build-fixture.mjs';

const { inspectNativeBuild } = createRequire(import.meta.url)('../dev-native-build-cache.cjs');
const project = resolve(import.meta.dirname, '../../../..');

async function fixture(t) {
  const repoRoot = realpathSync(mkdtempSync(join(tmpdir(), 'dna4154-renderer-native-')));
  t.after(() => rmSync(repoRoot, { recursive: true, force: true }));
  const appDir = join(repoRoot, 'apps/desktop');
  writeNativeFixtureSources(repoRoot, appDir);
  put(appDir, '.env.local', 'DESKTOP_DEV_PORT=1591\nAPI_PORT=8012\n');
  for (const name of ['electron', 'electron-vite', 'vite']) {
    const metadata = readFileSync(join(project, 'node_modules', name, 'package.json'));
    put(appDir, `node_modules/${name}/package.json`, metadata.toString());
  }
  const env = { NODE_ENV: 'development', DESKTOP_DEV_PORT: '1591', API_PORT: '8012' };
  const fixture = await buildNativeFixture(repoRoot, appDir, env);
  return { ...fixture, inspect: () => inspectNativeBuild({ appDir, repoRoot, env }) };
}

test('renderer-only source edits and commits preserve the real compiled native build', async (t) => {
  const f = await fixture(t);
  assert.equal(f.inspect().reusable, true);
  const before = ['main', 'preload'].map((target) =>
    sha(readFileSync(join(f.appDir, 'out', target, 'index.js')))
  );
  put(f.appDir, 'src/renderer/App.js', "export const title = 'renderer two';\n");
  const dirty = f.inspect();
  f.commit('renderer-only fixture edit');
  const committed = f.inspect();
  const after = ['main', 'preload'].map((target) =>
    sha(readFileSync(join(f.appDir, 'out', target, 'index.js')))
  );
  console.log(
    JSON.stringify({
      kind: 'real-vite-native-outputs-after-renderer-edit',
      dirty,
      committed,
      before,
      after,
    })
  );
  assert.deepEqual(after, before);
  assert.equal(
    dirty.reusable,
    true,
    `Renderer-only edit invalidated unchanged native outputs: ${dirty.reason}`
  );
  assert.equal(
    committed.reusable,
    true,
    `Renderer-only commit invalidated unchanged native outputs: ${committed.reason}`
  );
  assert.equal(dirty.nativeInputsCompatible, true);
  assert.equal(committed.nativeInputsCompatible, true);
  assert.equal(dirty.compiledSourceCommit, f.compiledSourceCommit);
  assert.equal(committed.compiledSourceCommit, f.compiledSourceCommit);
});

test('compiled native cache still rejects changed native inputs and invalid build artifacts', async (t) => {
  const f = await fixture(t);
  const controls = [
    ['imported main worker', join(f.appDir, 'src/main/worker.js')],
    ['shared main and preload input', join(f.appDir, 'src/shared/native.js')],
    ['imported workspace package', join(f.repoRoot, 'packages/core/native-fixture/src/index.js')],
    ['Electron build configuration', join(f.appDir, 'electron.vite.config.ts')],
    ['installed native build tool', join(f.appDir, 'node_modules/vite/package.json')],
    ['compiled main output', join(f.appDir, 'out/main/index.js')],
  ];
  for (const [name, file] of controls) {
    const original = readFileSync(file);
    try {
      writeFileSync(file, Buffer.concat([original, Buffer.from('\nchanged native dependency\n')]));
      const observation = f.inspect();
      assert.equal(
        observation.reusable,
        false,
        `${name} incorrectly reused: ${JSON.stringify(observation)}`
      );
    } finally {
      writeFileSync(file, original);
    }
    assert.equal(f.inspect().reusable, true, `${name} did not restore exact initial inputs`);
  }
  const changedEnv = inspectNativeBuild({
    appDir: f.appDir,
    repoRoot: f.repoRoot,
    env: { ...f.env, VITE_BUILD_CHANNEL: 'changed' },
  });
  assert.equal(changedEnv.reusable, false, 'Changed compile environment reused native build');
  const cacheFile = join(f.appDir, '.cache/dev-native-build.json');
  const cache = readFileSync(cacheFile);
  rmSync(cacheFile);
  assert.equal(f.inspect().reusable, false, 'Missing cache receipt reused native build');
  writeFileSync(cacheFile, cache);
  const legacy = JSON.parse(cache);
  legacy.schema = 'dnaforge.dev-native-build.legacy';
  writeFileSync(cacheFile, JSON.stringify(legacy));
  assert.equal(f.inspect().reusable, false, 'Legacy cache receipt reused native build');
  writeFileSync(cacheFile, cache);
  assert.equal(f.inspect().reusable, true, 'Exact original native cache was not reusable');
});

test('development builds expose the real main and preload import graph', async (t) => {
  const f = await fixture(t);
  for (const [target, expected] of [
    [
      'main',
      [
        'apps/desktop/src/main/index.js',
        'apps/desktop/src/main/worker.js',
        'apps/desktop/src/shared/native.js',
        'packages/core/native-fixture/src/index.js',
      ],
    ],
    ['preload', ['apps/desktop/src/preload/index.js', 'apps/desktop/src/shared/native.js']],
  ]) {
    const graphPath = join(f.appDir, 'out/module-graph', `${target}.json`);
    let graph;
    try {
      graph = JSON.parse(readFileSync(graphPath, 'utf8'));
    } catch (error) {
      assert.fail(
        `Normal development build did not emit its ${target} module graph: ${error.message}`
      );
    }
    assert.equal(graph.target, target);
    assert.equal(graph.mode, 'development');
    for (const file of expected)
      assert.ok(
        graph.modules.includes(file),
        `Compiled ${target} input absent from real graph: ${file}`
      );
    assert.ok(!graph.modules.includes('apps/desktop/src/renderer/App.js'));
  }
});
