import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { reloadNativePage } from '../../apps/desktop/scripts/lib/native-journey-readiness.mjs';
import { watchTrackReload } from '../../apps/desktop/scripts/lib/track-reload-observer.mjs';

function setup(t) {
  const profile = realpathSync(mkdtempSync(join(tmpdir(), 'track-reload-')));
  t.after(() => rmSync(profile, { recursive: true, force: true }));
  mkdirSync(join(profile, 'logs'));
  const file = join(profile, 'logs', 'main-boot.log');
  writeFileSync(file, '');
  const previous = randomUUID();
  const fresh = randomUUID();
  const observations = [];
  const blocked = Promise.withResolvers();
  let reads = 0;
  const page = {
    async evaluate() {
      if (++reads === 1) return { loadId: previous, pageLoaded: true, shellReady: true };
      if (reads === 2) return { loadId: fresh, pageLoaded: true, shellReady: false };
      blocked.resolve();
      return new Promise(() => {});
    },
    async reload() {},
  };
  return {
    fresh,
    previous,
    observations,
    blocked: blocked.promise,
    emit(event, id = fresh, at = Date.now()) {
      appendFileSync(file, `${new Date(at).toISOString()} renderer_${event} load=${id}\n`);
    },
    reload(timeoutMs) {
      return reloadNativePage(page, {
        timeoutMs,
        watchMain: (options) => watchTrackReload(profile, options),
        observe: (sample) => observations.push(sample),
      });
    },
  };
}

test('the driver receives live readiness for its fresh load while the renderer read is pending', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 0, 1) });
  const f = setup(t);
  const attempt = f.reload(30000);
  await f.blocked;
  t.mock.timers.tick(90);
  f.emit('load_started');
  t.mock.timers.tick(26026);
  f.emit('did_finish_load');
  t.mock.timers.tick(3723);
  f.emit('shell_ready');
  const startup = await attempt;
  assert.deepEqual(startup, { loadId: f.fresh, pageLoaded: true, shellReady: true });
  assert.deepEqual(f.observations.at(-1), {
    phase: 'after',
    startup,
    mainObservation: { eventElapsedMs: 29839, observedElapsedMs: 29839 },
  });
});

for (const scenario of [
  'wrong load',
  'prior load',
  'missing page load',
  'invalidated',
  'arrived at deadline',
  'historical record',
]) {
  test(`Track refuses a main signal with ${scenario}`, async (t) => {
    const start = Date.UTC(2026, 0, 1);
    t.mock.timers.enable({ apis: ['Date'], now: start });
    const f = setup(t);
    const id =
      scenario === 'wrong load' ? randomUUID() : scenario === 'prior load' ? f.previous : f.fresh;
    function publish() {
      f.emit('load_started', id);
      if (scenario !== 'missing page load') f.emit('did_finish_load', id);
      f.emit('shell_ready', id);
      if (scenario === 'invalidated') f.emit('shell_invalidated', randomUUID());
    }
    if (scenario === 'historical record') publish();
    const attempt = f.reload(250);
    const rejected = assert.rejects(attempt, /Native reload readiness timed out/);
    await f.blocked;
    if (scenario === 'arrived at deadline') {
      t.mock.timers.tick(250);
      f.emit('load_started', id, start);
      f.emit('did_finish_load', id, start + 100);
      f.emit('shell_ready', id, start + 249);
    } else if (scenario !== 'historical record') publish();
    await rejected;
    assert.equal(f.observations.at(-1).phase, 'failed');
    assert.equal(f.observations.at(-1).startup.shellReady, false);
  });
}
