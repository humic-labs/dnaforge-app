import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('a failing Electron test compilation returns its file, location and diagnostic', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'electron-type-health-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'diagnostic.test.ts'), 'export const value: number = "invalid";\n');
  writeFileSync(
    join(dir, 'tsconfig.json'),
    JSON.stringify({ compilerOptions: { strict: true, types: [] }, files: ['diagnostic.test.ts'] })
  );
  const script = new URL('../electron-type-health.mjs', import.meta.url).href;
  const command =
    'import { checkTestDiagnostics } from ' +
    JSON.stringify(script) +
    '; checkTestDiagnostics(process.argv[1]);';
  const result = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', command, join(dir, 'tsconfig.json')],
    { encoding: 'utf8' }
  );
  assert.notEqual(result.status, 0);
  assert.match(result.stdout, /diagnostic\.test\.ts\(1,14\): error TS2322/);
});
