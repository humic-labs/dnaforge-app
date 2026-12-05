import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { alive, sha, startRendererRecovery } from './renderer-recovery-fixture.mjs';

async function runRecovery(t, mode) {
  const { config, api, unrelated, native, recover } = await startRendererRecovery(t, mode);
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
    output,
  };
  console.log(`DNA4154_RENDERER_RECOVERY ${JSON.stringify(fact)}`);
  assert.equal(fact.nativeAlive, true, output);
  assert.equal(fact.apiAlive, true, output);
  assert.equal(fact.unrelatedAlive, true, output);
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
  }
}

test(
  'default launch restores an owned dead renderer after renderer-only commit without replacing native or sidecar',
  { timeout: 16000 },
  async (t) => runRecovery(t, 'normal')
);

test('recovery refuses the previous renderer load acknowledgement', { timeout: 16000 }, async (t) =>
  runRecovery(t, 'stale-load')
);
test('recovery refuses an obsolete renderer source identity', { timeout: 16000 }, async (t) =>
  runRecovery(t, 'stale-source')
);
