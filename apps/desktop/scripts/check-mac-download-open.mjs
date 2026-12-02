// Start this loopback receiver before launching the compiled app with the printed URL.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const [profileArg, appArg] = process.argv.slice(2);
if (process.platform !== 'darwin' || !profileArg) {
  throw new Error(
    'Usage on macOS: node check-mac-download-open.mjs DISPOSABLE_PROFILE [Electron.app]'
  );
}
const profile = realpathSync(profileArg);
const bundle = realpathSync(appArg ?? resolve(require('electron'), '../../..'));
const code = randomUUID();
const url = 'dnaforge://download-open?code=' + code;
const receipts = [];
const server = createServer(async (request, response) => {
  if (request.method !== 'POST' || request.url !== '/api/diagnostics/download-open') {
    response.writeHead(404).end();
    return;
  }
  try {
    assert.ok(Number(request.headers['content-length']) <= 256);
    assert.equal(request.headers.authorization, undefined);
    assert.equal(request.headers.cookie, undefined);
    let body = '';
    for await (const chunk of request) {
      body += chunk;
      assert.ok(body.length <= 256);
    }
    receipts.push(JSON.parse(body));
    response.writeHead(204).end();
  } catch {
    receipts.push(null);
    response.writeHead(400).end();
  }
});
await new Promise((ready, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', ready);
});
try {
  const origin = 'http://127.0.0.1:' + server.address().port;
  console.log(JSON.stringify({ DIAGNOSTICS_URL: origin, coldOpenUrl: url }));
  async function waitForReceipt(count) {
    const until = Date.now() + 120_000;
    while (receipts.length < count && Date.now() < until) await delay(100);
    assert.equal(receipts.length, count, 'Expected a native download-open POST');
  }
  await waitForReceipt(1);
  const installId = readFileSync(join(profile, 'install-id'), 'utf8').trim();
  assert.match(installId, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  assert.deepEqual(receipts[0], { download_id: code, install_id: installId });

  const lock = readlinkSync(join(profile, 'SingletonLock'));
  const pid = Number(lock.split('-').pop());
  const command = execFileSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' });
  assert.ok(command.startsWith(join(bundle, 'Contents/MacOS/Electron') + ' '));
  assert.ok(command.includes('--user-data-dir=' + profile));
  const open = (link) => execFileSync('/usr/bin/open', ['-g', '-a', bundle, '-u', link]);
  open(url + '&unexpected=value');
  open('dnaforge://download-open');
  open(url);
  await waitForReceipt(2);
  await delay(500);
  assert.deepEqual(receipts, [receipts[0], receipts[0]]);
  assert.equal(readlinkSync(join(profile, 'SingletonLock')), lock);
  console.log(
    JSON.stringify({ result: 'passed', coldPosts: 1, warmPosts: 1, samePair: true, pid })
  );
} finally {
  server.closeAllConnections();
  server.close();
}
