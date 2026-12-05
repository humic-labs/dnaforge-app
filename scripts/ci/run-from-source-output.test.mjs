import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const producer = new URL('../../apps/desktop/scripts/run-from-source-check.mjs', import.meta.url);
const fixtureFile = fileURLToPath(import.meta.url);
const queuedOutput = 'x'.repeat(1024 * 1024) + '\n';
const renderer = 'http://127.0.0.1:1422/';
const debuggerSocket = 'ws://127.0.0.1:9222/fixture';
const startup = {
  state: { loadId: 'fixture-load', pageLoaded: true, shellReady: true },
  title: 'Fixture',
};

async function driveProducer(mode, directory) {
  const launcher = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill(signal) {
      assert.equal(signal, 'SIGTERM');
      launcher.stdout.end();
      launcher.stderr.end();
      launcher.emit('exit', null, signal);
      launcher.emit('close', null, signal);
      return true;
    },
  });
  globalThis.fixtureModules = {
    spawn(command, args) {
      assert.deepEqual([command, ...args], ['pnpm', 'run', 'dev']);
      return launcher;
    },
    spawnSync(command, args) {
      assert.deepEqual([command, ...args], ['pnpm', 'run', 'dev', '--', '--stop']);
      const stream = mode === 'failure' ? process.stderr : process.stdout;
      stream.write(queuedOutput);
      writeFileSync(join(directory, 'stopping'), '');
      return { status: 0, signal: null };
    },
    existsSync: () => true,
    readFileSync: () => 'DESKTOP_DEV_PORT=1422\nAPI_PORT=8002\nDESKTOP_DEBUG_PORT=9222\n',
    chromium: {
      connectOverCDP: async () => ({
        contexts: () => [{ pages: () => [{ url: () => renderer }] }],
        close: async () => {},
      }),
    },
    runPileupPerformanceJourney: async () => ({}),
    classifyPileupPerformance: () => ({ status: mode === 'success' ? 'pass' : 'fail' }),
    sourceCheckPileupBlockers: () => (mode === 'failure' ? ['journey'] : []),
  };
  globalThis.fetch = async (url) => {
    if (url === 'http://127.0.0.1:9222/json/list')
      return Response.json([{ type: 'page', url: renderer, webSocketDebuggerUrl: debuggerSocket }]);
    assert.equal(url, 'http://127.0.0.1:8002/health');
    return new Response();
  };
  globalThis.WebSocket = class extends EventTarget {
    constructor(url) {
      super();
      assert.equal(url, debuggerSocket);
      queueMicrotask(() => this.dispatchEvent(new Event('open')));
    }
    send() {
      const data = JSON.stringify({
        id: 1,
        result: { result: { value: JSON.stringify(startup) } },
      });
      this.dispatchEvent(new MessageEvent('message', { data }));
    }
    close() {}
  };
  const replacements = {
    'node:child_process': 'export const { spawn, spawnSync } = globalThis.fixtureModules;',
    'node:fs': 'export const { existsSync, readFileSync } = globalThis.fixtureModules;',
    playwright: 'export const { chromium } = globalThis.fixtureModules;',
    './lib/pileup-performance-journey.mjs':
      'export const { runPileupPerformanceJourney } = globalThis.fixtureModules;',
    './lib/pileup-performance.mjs':
      'export const { classifyPileupPerformance, sourceCheckPileupBlockers } = globalThis.fixtureModules;',
    './lib/pileup-native-trace.mjs': 'export const createPileupNativeTrace = null;',
    './dev-single-instance-guard.cjs': 'export default {};',
  };
  registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL === producer.href && Object.hasOwn(replacements, specifier)) {
        return {
          url: 'data:text/javascript,' + encodeURIComponent(replacements[specifier]),
          shortCircuit: true,
        };
      }
      return next(specifier, context);
    },
  });
  await import(producer);
}

async function readSlowly(path, mode, directory) {
  const command = path === 'direct' ? '--producer-fixture' : '--inherited-fixture';
  const child = spawn(process.execPath, [fixtureFile, command, mode, directory], {
    env: {
      PILEUP_PERFORMANCE_OUTPUT: join(directory, 'evidence'),
      GITHUB_ENV: join(directory, 'github-env'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 6000,
    killSignal: 'SIGKILL',
  });
  const closed = once(child, 'close');
  let stdout = '';
  let stderr = '';
  child.stdout
    .pause()
    .setEncoding('utf8')
    .on('data', (chunk) => {
      stdout += chunk;
    });
  child.stderr
    .pause()
    .setEncoding('utf8')
    .on('data', (chunk) => {
      stderr += chunk;
    });
  const stopping = join(directory, 'stopping');
  const deadline = Date.now() + 4000;
  try {
    while (!existsSync(stopping) && Date.now() < deadline) await delay(10);
    if (existsSync(stopping)) await Promise.race([closed, delay(100)]);
  } finally {
    child.stdout.resume();
    child.stderr.resume();
  }
  const [status, signal] = await closed;
  assert.ok(existsSync(stopping), 'The fixture never reached producer cleanup');
  return { status, signal, stdout, stderr };
}

const [fixture, mode, directory] = process.argv.slice(2);
if (fixture === '--producer-fixture') {
  await driveProducer(mode, directory);
} else if (fixture === '--inherited-fixture') {
  const child = spawnSync(process.execPath, [fixtureFile, '--producer-fixture', mode, directory], {
    stdio: 'inherit',
    timeout: 5000,
    killSignal: 'SIGKILL',
  });
  assert.ifError(child.error);
  process.exitCode = child.status === 0 ? 0 : 1;
} else {
  for (const path of ['direct', 'inherited stdio']) {
    for (const mode of ['success', 'failure', 'timing-only']) {
      test(path + ' preserves the producer ' + mode + ' record behind queued output', async (t) => {
        const directory = mkdtempSync(join(tmpdir(), 'run-from-source-output-'));
        t.after(() => rmSync(directory, { recursive: true, force: true }));
        const { status, signal, stdout, stderr } = await readSlowly(path, mode, directory);
        const failed = mode === 'failure';
        assert.equal(signal, null);
        assert.equal(status, failed ? 1 : 0);
        const prefix = failed
          ? 'RUN_FROM_SOURCE_FAILED The dense saved-pileup performance journey did not pass. '
          : 'RUN_FROM_SOURCE_OK ';
        const stream = failed ? stderr : stdout;
        const records = [...(stdout + stderr).matchAll(/^RUN_FROM_SOURCE_(?:OK|FAILED) .+\n/gmu)];
        assert.equal(records.length, 1, 'Expected one complete terminal result');
        const record = records[0][0];
        assert.ok(record.startsWith(prefix));
        assert.ok(
          stream.includes(queuedOutput + record),
          'The result must follow the queued output'
        );
        const { seconds, ...summary } = JSON.parse(record.slice(prefix.length));
        assert.ok(Number.isInteger(seconds));
        assert.deepEqual(summary, {
          window: startup.state,
          title: startup.title,
          sidecarHealthStatus: 200,
          pileupPerformanceStatus: mode === 'success' ? 'pass' : 'fail',
          evidenceDirectory: join(directory, 'evidence'),
        });
        const githubEnv = join(directory, 'github-env');
        if (mode === 'success') {
          assert.equal(existsSync(githubEnv), false);
        } else {
          assert.equal(readFileSync(githubEnv, 'utf8'), 'PILEUP_PERFORMANCE_FAILED=1\n');
        }
      });
    }
  }
}
