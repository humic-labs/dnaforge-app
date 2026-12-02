import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { observation } from '../../apps/desktop/scripts/lib/pileup-performance-journey.mjs';

const lane = { trackId: 'reads', generationKey: 'generation' };
const rendererTiming = { clock: 'rendererMonotonicMs', startMs: 120, endMs: 123.25 };

function rendererPage(window) {
  const marks = [];
  const times = [rendererTiming.startMs, rendererTiming.endMs];
  let calls = 0;
  return {
    page: {
      async evaluate(callback, input) {
        calls += 1;
        return structuredClone(
          runInNewContext(`(${callback})(input)`, {
            document: { querySelector: () => null },
            input,
            performance: { now: () => times.shift(), mark: (name) => marks.push(name) },
            window,
          })
        );
      },
    },
    marks,
    calls: () => calls,
  };
}

test('retains renderer time for the existing stock viewport evaluation', async () => {
  const renderer = rendererPage({
    __webglRenderer: {
      getCurrentPathMapper: () => ({ model: { viewStartBp: 1, viewEndBp: 100 }, pixelsPerBp: 1 }),
      getTrackDiagnostics: () => ({ renderedReadDensityAlpha: 0 }),
    },
    __tileEngineDebug: () => ({ reads: {} }),
    __test: { getCanvasStore: () => ({ panels: {} }) },
  });
  const poll = { index: 1 };

  const viewport = await observation(renderer.page, lane, 150, poll);

  assert.equal(viewport.viewport.startBp, 1);
  assert.equal(viewport.viewport.endBp, 100);
  assert.equal(poll.evaluation.outcome, 'fulfilled');
  assert.deepEqual(poll.evaluation.rendererTiming, rendererTiming);
  assert.ok(poll.evaluation.endMs >= poll.evaluation.startMs);
  assert.equal(renderer.calls(), 1);
  assert.deepEqual(renderer.marks, []);
});

test('retains renderer time when the viewport is absent and preserves selected trace marks', async () => {
  const renderer = rendererPage({});
  const poll = { index: 3 };

  assert.equal(await observation(renderer.page, lane, 150, poll, 'gesture'), null);
  assert.equal(poll.evaluation.outcome, 'fulfilled');
  assert.equal(poll.evaluation.rendererMarker, 'gesture-readiness-3');
  assert.deepEqual(poll.evaluation.rendererTiming, rendererTiming);
  assert.equal(renderer.calls(), 1);
  assert.deepEqual(renderer.marks, ['gesture-readiness-3-start', 'gesture-readiness-3-end']);
});

test('records no renderer timestamps when the evaluation rejects', async () => {
  const error = new Error('renderer closed');
  const page = {
    async evaluate() {
      throw error;
    },
  };
  const poll = { index: 1 };

  await assert.rejects(observation(page, lane, 150, poll), error);
  assert.equal(poll.evaluation.outcome, 'rejected');
  assert.equal(poll.evaluation.rendererTiming, null);
  assert.ok(poll.evaluation.endMs >= poll.evaluation.startMs);
});
