import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'vite';

const appSource = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const project = resolve(appSource, '../..');
const require = createRequire(import.meta.url);
const { recordNativeBuild, nativeBuildCachePlugin } = require(
  join(project, 'apps/desktop/scripts/dev-native-build-cache.cjs')
);
const { createElectronModuleGraph } = await import(
  pathToFileURL(join(appSource, 'scripts/lib/electron-module-graph.ts'))
);
export const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

export function put(root, file, value) {
  const path = join(root, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value));
  return path;
}

export function writeNativeFixtureSources(repoRoot, appDir) {
  put(repoRoot, 'package.json', { name: 'native-reuse-fixture', private: true, type: 'module' });
  put(repoRoot, '.gitignore', 'node_modules/\nout/\n.cache/\n');
  put(repoRoot, 'pnpm-lock.yaml', "lockfileVersion: '9.0'\n");
  put(repoRoot, 'pnpm-workspace.yaml', "packages:\n  - 'apps/*'\n  - 'packages/**'\n");
  put(appDir, 'package.json', { name: '@fixture/desktop', private: true, type: 'module' });
  put(
    appDir,
    'electron.vite.config.ts',
    "import { createHash } from 'node:crypto';\nimport { execFileSync } from 'node:child_process';\nimport { readFileSync } from 'node:fs';\nimport { createRequire } from 'node:module';\nimport { fileURLToPath } from 'node:url';\nconst root = fileURLToPath(new URL('../..', import.meta.url));\nconst require = createRequire(import.meta.url);\nconst sourceCommit = execFileSync('/usr/bin/git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();\nconst nativeFiles = ['src/main/index.js', 'src/main/worker.js', 'src/shared/native.js', 'src/preload/index.js', '../../packages/core/native-fixture/src/index.js'];\nconst fingerprint = createHash('sha256').update(JSON.stringify(nativeFiles.map(file => [file, readFileSync(new URL(file, import.meta.url), 'utf8')]))).digest('hex');\nconst sidecar = require('../../scripts/sidecar-build-receipt.cjs').computeSidecarSourceHash(root).sourceHash;\nconst nativeDefines = { __WAYPOINT_BUILD_SOURCE_FINGERPRINT__: JSON.stringify(fingerprint), __WAYPOINT_SIDECAR_SOURCE_FINGERPRINT__: JSON.stringify(sidecar), __DNAFORGE_APP_BUILD__: JSON.stringify({ sourceCommit }) };\nconst rendererFingerprint = createHash('sha256').update(readFileSync(new URL('src/renderer/App.js', import.meta.url))).digest('hex');\nexport default { main: { define: nativeDefines }, preload: { define: nativeDefines }, renderer: { root: fileURLToPath(new URL('src/renderer', import.meta.url)), define: { __WAYPOINT_BUILD_SOURCE_FINGERPRINT__: JSON.stringify(rendererFingerprint), __DNAFORGE_APP_BUILD__: JSON.stringify({ sourceCommit }) }, server: { host: '127.0.0.1', port: Number(process.env.DESKTOP_DEV_PORT) || 1591, strictPort: true, hmr: { host: '127.0.0.1', port: Number(process.env.DESKTOP_HMR_PORT) || 1592 } } } };\n"
  );
  put(appDir, 'tsconfig.json', { compilerOptions: { target: 'ES2022' } });
  put(
    appDir,
    'src/main/index.js',
    "import { worker } from './worker.js'; import { native } from '@fixture/native'; export const value = worker + native;\n"
  );
  put(
    appDir,
    'src/main/worker.js',
    "import { shared } from '../shared/native.js'; export const worker = 'worker-' + shared;\n"
  );
  put(
    appDir,
    'src/preload/index.js',
    "import { shared } from '../shared/native.js'; globalThis.fixtureNative = shared;\n"
  );
  put(appDir, 'src/shared/native.js', "export const shared = 'shared';\n");
  put(appDir, 'src/renderer/App.js', "export const title = 'renderer one';\n");
  put(repoRoot, 'packages/core/native-fixture/package.json', {
    name: '@fixture/native',
    type: 'module',
    exports: './src/index.js',
  });
  put(
    repoRoot,
    'packages/core/native-fixture/src/index.js',
    "export const native = 'native-package';\n"
  );
  mkdirSync(join(appDir, 'node_modules/@fixture'), { recursive: true });
  symlinkSync(
    join(repoRoot, 'packages/core/native-fixture'),
    join(appDir, 'node_modules/@fixture/native'),
    'dir'
  );
  const sidecarInputs = JSON.parse(
    readFileSync(join(project, 'apps/api/src/sidecar-source-inputs.json'), 'utf8')
  );
  const sidecarDirectories = new Set([
    'apps/api/src',
    'packages/core/agent-tools',
    'packages/core/compute-endpoints/manifests',
    'packages/annotation/src',
  ]);
  for (const file of sidecarInputs.paths) {
    if (sidecarDirectories.has(file)) put(repoRoot, `${file}/fixture.py`, 'fixture = True\n');
    else if (file.startsWith('scripts/') || file.startsWith('.ci/'))
      put(repoRoot, file, readFileSync(join(project, file), 'utf8'));
    else put(repoRoot, file, 'fixture = true\n');
  }
  put(repoRoot, 'apps/api/src/sidecar-source-inputs.json', sidecarInputs);
  for (const file of ['dev-native-build-cache.cjs', 'lib/electron-module-graph.ts'])
    put(appDir, `scripts/${file}`, readFileSync(join(appSource, 'scripts', file), 'utf8'));
}

export async function buildNativeFixture(repoRoot, appDir, env) {
  const git = (...args) =>
    execFileSync(
      '/usr/bin/git',
      ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', '-C', repoRoot, ...args],
      { encoding: 'utf8', stdio: 'pipe' }
    );
  git('init', '--quiet');
  const commit = (message) => {
    git('add', '.');
    git(
      '-c',
      'user.name=Native Reuse Contract',
      '-c',
      'user.email=native-reuse@example.invalid',
      'commit',
      '--quiet',
      '--no-gpg-sign',
      '-m',
      message
    );
  };
  commit('initial fixture');
  const nativeFiles = [
    'src/main/index.js',
    'src/main/worker.js',
    'src/shared/native.js',
    'src/preload/index.js',
    '../../packages/core/native-fixture/src/index.js',
  ];
  const nativeFingerprint = sha(
    JSON.stringify(nativeFiles.map((file) => [file, readFileSync(join(appDir, file), 'utf8')]))
  );
  const sidecarFingerprint = require(
    join(repoRoot, 'scripts/sidecar-build-receipt.cjs')
  ).computeSidecarSourceHash(repoRoot).sourceHash;
  const define = {
    __WAYPOINT_BUILD_SOURCE_FINGERPRINT__: JSON.stringify(nativeFingerprint),
    __WAYPOINT_SIDECAR_SOURCE_FINGERPRINT__: JSON.stringify(sidecarFingerprint),
    __DNAFORGE_APP_BUILD__: JSON.stringify({ sourceCommit: git('rev-parse', 'HEAD').trim() }),
  };
  const moduleGraph = createElectronModuleGraph({
    repoRoot,
    outDir: join(appDir, 'out/module-graph'),
    mode: 'development',
  });
  for (const target of ['main', 'preload'])
    await build({
      configFile: false,
      root: appDir,
      mode: 'development',
      logLevel: 'silent',
      define,
      plugins: [
        moduleGraph(target),
        ...(target === 'preload' ? [nativeBuildCachePlugin({ appDir, repoRoot })] : []),
      ],
      build: {
        outDir: join(appDir, 'out', target),
        minify: false,
        emptyOutDir: true,
        lib: {
          entry: join(appDir, 'src', target, 'index.js'),
          formats: ['es'],
          fileName: () => 'index.js',
        },
      },
    });
  recordNativeBuild({ appDir, repoRoot, env });
  return {
    repoRoot,
    appDir,
    env,
    commit,
    nativeFingerprint,
    sidecarFingerprint,
    compiledSourceCommit: git('rev-parse', 'HEAD').trim(),
  };
}
