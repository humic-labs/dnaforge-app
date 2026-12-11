#!/usr/bin/env node

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { predecessorPolicyModule } from './lib/updater-predecessor-policy.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const electronBinary = require(join(repoRoot, 'node_modules', 'electron'));
const outputRoot = join(repoRoot, 'test-results', 'updater-network');
mkdirSync(outputRoot, { recursive: true });
const runRoot = mkdtempSync(join(outputRoot, 'run-'));
const cli = process.argv.slice(2);
if (cli.length && (cli.length !== 2 || cli[0] !== '--predecessor-ref')) {
  throw new Error('Usage: updater-network-probe.mjs [--predecessor-ref vN.N.N]');
}
const predecessorModule = join(runRoot, 'predecessor-policy.cjs');
writeFileSync(
  predecessorModule,
  cli.length ? predecessorPolicyModule(cli[1], repoRoot) : 'module.exports = null;'
);
writeFileSync(
  join(runRoot, 'package.json'),
  JSON.stringify({ name: 'dnaforge-updater-network-probe', version: '1.0.0', main: 'main.cjs' })
);
await build({
  entryPoints: [join(repoRoot, 'tools/devops/fixtures/tiny-native-updater/network.cjs')],
  outfile: join(runRoot, 'main.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external: ['electron'],
  alias: { '@dnaforge-test/predecessor-policy': predecessorModule },
  define: { __PROBE_ROOT__: JSON.stringify(runRoot) },
  logLevel: 'warning',
});

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const startedAt = Date.now();
const args = process.platform === 'linux' ? ['--no-sandbox', runRoot] : [runRoot];
const child = spawn(electronBinary, args, { cwd: repoRoot, env, stdio: 'inherit' });
const timer = setTimeout(() => {
  process.stderr.write('FAIL: real updater network probe exceeded 30 seconds\n');
  child.kill('SIGKILL');
}, 30_000);
try {
  const code = await new Promise((resolveExit, reject) => {
    child.once('error', reject);
    child.once('exit', (status) => resolveExit(status ?? 1));
  });
  process.stdout.write(`Updater network probe: ${Date.now() - startedAt}ms; evidence ${runRoot}\n`);
  if (code !== 0 && !existsSync(join(runRoot, 'failure.json'))) {
    writeFileSync(
      join(runRoot, 'failure.json'),
      JSON.stringify(
        {
          status: 'failed',
          stage: 'electron-launch-or-runtime',
          exitCode: code,
          elapsedMs: Date.now() - startedAt,
        },
        null,
        2
      )
    );
  }
  process.exitCode = code;
} finally {
  clearTimeout(timer);
}
