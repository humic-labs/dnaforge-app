import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const { parseLane, plan, readRoster, testIgnore } = require('./electron-e2e-roster.cjs');

function repository(specs, quarantine) {
  const root = mkdtempSync(path.join(tmpdir(), 'electron-roster-'));
  for (const [file, content] of Object.entries(specs)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), content);
  }
  if (quarantine)
    writeFileSync(
      path.join(root, 'e2e/electron/quarantine.json'),
      JSON.stringify({ version: 1, specs: quarantine })
    );
  return root;
}

test('every spec in the repository declares a valid lane and the plan has Linux shards', () => {
  const { counts, linux } = plan();
  assert.ok(counts.linux > 0);
  assert.ok(linux.length > 0);
});

test('a spec without a valid first-line lane is rejected with the fix', () => {
  assert.throws(() => parseLane("import { test } from './electron-fixtures';\n", 'a.e2e.ts'), {
    message: /Make the first line of the spec/,
  });
  assert.throws(() => parseLane('// @electron-lane windows\n', 'a.e2e.ts'), /no valid/);
  assert.throws(() => parseLane('// @electron-lane manual\n', 'a.e2e.ts'), /needs a reason/);
  assert.throws(() => parseLane('// @electron-lane linux: because\n', 'a.e2e.ts'), /takes no/);
  assert.equal(parseLane('// @electron-lane manual: needs a signed build\n', 'a.e2e.ts'), 'manual');
});

test('the suite skips quarantined and manual specs but a named run still reaches them', () => {
  const root = repository(
    {
      'e2e/electron/a.e2e.ts': '// @electron-lane linux\n',
      'e2e/electron/b.e2e.ts': '// @electron-lane linux\n',
      'e2e/electron/c.e2e.ts': '// @electron-lane macos-gpu\n',
      'e2e/electron/d.e2e.ts': '// @electron-lane manual: needs a signed build\n',
    },
    { 'e2e/electron/b.e2e.ts': { owner: '@someone', reason: 'fails on Linux', since: '2026-12-09' } }
  );
  try {
    assert.deepEqual(readRoster(root), {
      linux: ['e2e/electron/a.e2e.ts'],
      darwin: ['e2e/electron/c.e2e.ts'],
      manual: ['e2e/electron/d.e2e.ts'],
      quarantined: ['e2e/electron/b.e2e.ts'],
    });
    assert.deepEqual(testIgnore({ root, platform: 'linux', suite: true }).sort(), [
      '**/e2e/electron/b.e2e.ts',
      '**/e2e/electron/c.e2e.ts',
      '**/e2e/electron/d.e2e.ts',
    ]);
    assert.deepEqual(testIgnore({ root, platform: 'linux', suite: false }), [
      '**/e2e/electron/c.e2e.ts',
    ]);
  } finally {
    rmSync(root, { recursive: true });
  }
});

test('a quarantine entry needs an existing spec, an owner, a reason and a date', () => {
  const spec = { 'e2e/electron/a.e2e.ts': '// @electron-lane linux\n' };
  for (const [quarantine, message] of [
    [{ 'e2e/electron/gone.e2e.ts': { owner: 'x', reason: 'y', since: 'z' } }, /does not exist/],
    [{ 'e2e/electron/a.e2e.ts': { owner: 'x', since: 'z' } }, /needs a reason/],
  ]) {
    const root = repository(spec, quarantine);
    try {
      assert.throws(() => readRoster(root), message);
    } finally {
      rmSync(root, { recursive: true });
    }
  }
});
