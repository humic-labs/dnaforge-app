import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { alive, sha, startRendererRecovery } from './renderer-recovery-fixture.mjs';

async function runRecovery(t, mode) {
  const { appDir, ports, config, api, unrelated, native, recover } = await startRendererRecovery(
    t,
    mode,
    { publicHealth: true }
  );
  const publicHealthResponse = await fetch(`http://127.0.0.1:${ports.api}/health`);
  const publicHealth = {
    status: publicHealthResponse.status,
    body: await publicHealthResponse.json(),
  };
  assert.equal(publicHealth.status, 200);
  assert.deepEqual(publicHealth.body, { status: 'healthy', service: 'molbio-api' });
  assert.equal(Object.hasOwn(publicHealth.body, 'sidecar_source_fingerprint'), false);
  const nativeOutputPaths = ['out/main/index.js', 'out/preload/index.js'];
  const nativeOutputsBefore = nativeOutputPaths.map((file) => [
    file,
    sha(readFileSync(join(appDir, file))),
  ]);
  const { done, expectedCommit, output } = await recover();
  const fact = {
    mode,
    ...done,
    nativePid: native.pid,
    nativeAlive: alive(native.pid),
    apiPid: api.pid,
    apiAlive: alive(api.pid),
    unrelatedAlive: alive(unrelated.pid),
    expectedCommit,
    publicHealth,
    fixtureRuntime: 'owned Node processes and CDP protocol, real Vite renderer, no Electron or API',
    output,
  };
  console.log(`DNA4244_PUBLIC_HEALTH_RECOVERY ${JSON.stringify(fact)}`);
  assert.equal(fact.nativeAlive, true, output);
  assert.equal(fact.apiAlive, true, output);
  assert.equal(fact.unrelatedAlive, true, output);
  assert.deepEqual(
    nativeOutputPaths.map((file) => [file, sha(readFileSync(join(appDir, file)))]),
    nativeOutputsBefore,
    'Renderer recovery changed compiled native output bytes'
  );
  if (mode === 'normal') {
    assert.equal(
      done.code,
      0,
      `Default launcher did not recover only the owned renderer:\n${output}`
    );
    assert.match(output, /ELECTRON_DEV_READY/);
    const reload = JSON.parse(readFileSync(config.reloadFile, 'utf8'));
    assert.notEqual(reload.loadId, 'old-native-load');
    assert.equal(reload.sourceCommit, expectedCommit);
    assert.equal(reload.sourceFingerprint, sha(readFileSync(config.rendererFile)));
  } else {
    assert.equal(
      done.timeout,
      undefined,
      `Recovery did not terminate within its bounded deadline:\n${output}`
    );
    assert.notEqual(done.code, 0, `Stale ${mode} was declared ready:\n${output}`);
    assert.doesNotMatch(output, /ELECTRON_DEV_READY/);
    assert.match(
      output,
      /RECOVERY_UNAVAILABLE Native or sidecar ownership and compilation identity differs/
    );
    assert.doesNotMatch(output, /"phase":"renderer-recovery"/);
    assert.equal(
      existsSync(config.reloadFile),
      false,
      'Rejected native identity caused a renderer reload'
    );
  }
}

test(
  'default CLI recovers an owned renderer with matching native provenance and the actual redacted public health body',
  { timeout: 16000 },
  async (t) => runRecovery(t, 'normal')
);

test(
  'redacted public health does not excuse a mismatched authenticated native sidecar fingerprint',
  { timeout: 16000 },
  async (t) => runRecovery(t, 'authenticated-mismatch')
);
