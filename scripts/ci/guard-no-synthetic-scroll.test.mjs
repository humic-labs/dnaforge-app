import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  checkNoSyntheticScroll,
  scanSourceForSyntheticScroll,
} from '../guard-no-synthetic-scroll.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('rejects synthetic CDP mouseWheel, Playwright mouse.wheel, and DOM WheelEvent in scripts and E2E', () => {
  const cdpFindings = scanSourceForSyntheticScroll(
    'apps/desktop/scripts/profile-scroll.mjs',
    "await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', deltaY: -40 });"
  );
  assert.equal(cdpFindings.length, 1);
  assert.equal(cdpFindings[0].rule, 'cdp-mouse-wheel');

  const pwFindings = scanSourceForSyntheticScroll(
    'e2e/electron/pileup-pan.e2e.ts',
    'await page.mouse.wheel(120, 0);'
  );
  assert.equal(pwFindings.length, 1);
  assert.equal(pwFindings[0].rule, 'playwright-mouse-wheel');

  const domFindings = scanSourceForSyntheticScroll(
    'scripts/verify-scroll.mjs',
    "canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: -12 }));"
  );
  assert.equal(domFindings.length, 1);
  assert.equal(domFindings[0].rule, 'synthetic-wheel-event');
});

test('allows isolated DOM WheelEvent usage in pure unit tests', () => {
  const unitFindings = scanSourceForSyntheticScroll(
    'apps/desktop/scripts/lib/helper.test.mjs',
    "new WheelEvent('wheel', { deltaY: 10 });"
  );
  assert.equal(unitFindings.length, 0);
});

test('rejects growth beyond the legacy quarantine count', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'guard-no-synthetic-scroll-'));
  try {
    const file = path.join(dir, 'apps/desktop/scripts/lib/legacy.mjs');
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "const a = { type: 'mouseWheel' };\nconst b = { type: 'mouseWheel' };\n");
    const result = checkNoSyntheticScroll(dir, {
      'apps/desktop/scripts/lib/legacy.mjs': 1,
    });
    assert.equal(result.violations.length, 1);
    assert.equal(result.violations[0].line, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('repository scripts and E2E files contain no new synthetic scroll or wheel calls', () => {
  const result = checkNoSyntheticScroll(REPO_ROOT);
  assert.deepEqual(result.violations, []);
});
