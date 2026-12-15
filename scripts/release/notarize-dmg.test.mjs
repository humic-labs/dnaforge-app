import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const script = join(import.meta.dirname, 'notarize-dmg.sh');
const OFFLINE =
  'Error: HTTPError(statusCode: nil, error: Error Domain=NSURLErrorDomain Code=-1009 "The Internet connection appears to be offline.")';
const ID = 'a2b30e62-d057-49c2-a4e0-3072c4dd4236';

function run(submits) {
  const root = mkdtempSync(join(tmpdir(), 'notarize-dmg-'));
  const bin = join(root, 'bin');
  const tool = (name, body) => {
    writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  spawnSync('mkdir', ['-p', bin]);
  writeFileSync(join(root, 'plan.json'), JSON.stringify(submits));
  tool(
    'xcrun',
    `if [ "$1" = stapler ]; then echo "The $2 action worked!"; exit 0; fi
n=$(cat "${root}/count" 2>/dev/null || echo 0); n=$((n + 1)); echo $n > "${root}/count"
node -e 'const s = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))[process.argv[2] - 1];
if (s.stdout) process.stdout.write(s.stdout); if (s.stderr) process.stderr.write(s.stderr); process.exit(s.exit);' "${root}/plan.json" $n`
  );
  tool('codesign', 'exit 0');
  tool('spctl', 'echo "source=Notarized Developer ID" >&2');
  tool('sleep', `echo "$1" >> "${root}/sleeps"`);
  const dmg = join(root, 'DNAForge.dmg');
  writeFileSync(dmg, 'dmg');
  const result = spawnSync('bash', [script, dmg], {
    encoding: 'utf8',
    env: {
      PATH: `${bin}:${process.env.PATH}`,
      APPLE_ID: 'dev@example.com',
      APPLE_APP_SPECIFIC_PASSWORD: 'app-password',
      APPLE_TEAM_ID: 'TEAM123456',
      NOTARY_DIAGNOSTIC_DIR: join(root, 'diagnostics'),
    },
  });
  const read = (name) => {
    try {
      return readFileSync(join(root, name), 'utf8').trim().split('\n');
    } catch {
      return [];
    }
  };
  return { ...result, submits: Number(read('count')[0] ?? 0), sleeps: read('sleeps') };
}

const offline = { exit: 1, stderr: `${OFFLINE}\n` };
const accepted = { exit: 0, stdout: JSON.stringify({ id: ID, status: 'Accepted' }) };

test('a DMG upload that loses its connection is submitted again', () => {
  const result = run([offline, offline, accepted]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.submits, 3);
  assert.deepEqual(result.sleeps, ['60', '120']);
  assert.match(result.stderr, /lost the connection to Apple's notary service .*attempt 1\/4/);
  assert.match(result.stdout, new RegExp(`Apple accepted submission ${ID}`));
});

test('a connection that never returns is not reported as a rejection', () => {
  const result = run([offline, offline, offline, offline]);
  assert.equal(result.status, 1);
  assert.equal(result.submits, 4);
  assert.match(result.stderr, /lost the connection to Apple's notary service on all 4 attempts/);
  assert.doesNotMatch(result.stderr, /did not accept|rejected/);
});

test('a failure that is not a lost connection is not submitted again', () => {
  const result = run([{ exit: 1, stderr: 'Error: HTTP status code: 401. Invalid credentials.\n' }]);
  assert.equal(result.status, 1);
  assert.equal(result.submits, 1);
  assert.match(result.stderr, /notarytool failed .* without a submission id/);
});
