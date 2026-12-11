'use strict';

const assert = require('node:assert/strict');
const { createServer: createHttpServer } = require('node:http');
const { createServer: createTcpServer } = require('node:net');
const { mkdirSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { app } = require('electron');
const { autoUpdater } = require('electron-updater');
const predecessor = require('@dnaforge-test/predecessor-policy');
const { updateAcceptanceOutage } = require('../../../../scripts/lib/update-acceptance-outage.mjs');
const {
  checkAndDownloadStartupUpdate,
} = require('../../../../apps/desktop/src/main/startup-update-downloader');

const root = __PROBE_ROOT__;
const profile = join(root, 'profile');
mkdirSync(profile, { recursive: true });
app.setPath('userData', profile);
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('host-resolver-rules', 'MAP primary-unavailable.invalid ~NOTFOUND');
const observations = [];
const errors = [];
const requests = [];

async function listen(server) {
  await new Promise((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  return `http://127.0.0.1:${server.address().port}`;
}

async function traverse(feedUrls) {
  const attempts = [];
  const result = await checkAndDownloadStartupUpdate({
    updater: autoUpdater,
    feedUrls,
    onAuthorityAttempt: (index) => attempts.push(index),
  });
  return { result, attempts };
}

app.whenReady().then(async () => {
  const configPath = join(root, 'dev-app-update.yml');
  writeFileSync(configPath, 'provider: generic\nurl: http://127.0.0.1\n');
  autoUpdater.forceDevUpdateConfig = true;
  autoUpdater.updateConfigPath = configPath;
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.allowDowngrade = false;
  autoUpdater.on('error', (error) => errors.push(error.message));
  autoUpdater.logger = { info() {}, warn() {}, error() {}, debug() {} };

  const closed = createTcpServer();
  const refusedUrl = await listen(closed);
  await new Promise((resolveClose) => closed.close(resolveClose));
  const resetUrl = await listen(createTcpServer((socket) => socket.resetAndDestroy()));
  const healthyUrl = await listen(createHttpServer((request, response) => {
    requests.push(request.url);
    if (request.url.startsWith('/unavailable/')) {
      response.writeHead(503).end('Service unavailable');
      return;
    }
    assert.match(request.url, /\/latest(?:-mac|-linux)?(?:-arm64)?\.yml(?:\?|$)/);
    const sha512 = Buffer.alloc(64).toString('base64');
    response.writeHead(200, { 'content-type': 'text/yaml' });
    response.end(`version: ${app.getVersion()}\nfiles:\n  - url: unused.zip\n    sha512: ${sha512}\n    size: 1\n`);
  }));

  for (const [name, primary, expectedError] of [
    ['connection-refused', refusedUrl, /net::ERR_CONNECTION_REFUSED/],
    ['connection-reset', resetUrl, /^net::ERR_(?:CONNECTION_RESET|SOCKET_NOT_CONNECTED)$/],
    ['http-unavailable', `${healthyUrl}/unavailable`, /503/],
    ['dns-not-found', 'http://primary-unavailable.invalid', /net::ERR_NAME_NOT_RESOLVED/],
  ]) {
    errors.length = 0;
    requests.length = 0;
    const { result, attempts } = await traverse([primary, `${healthyUrl}/fallback`]);
    assert.deepEqual(attempts, [0, 1]);
    assert.deepEqual(result, { kind: 'no-update', authorityIndex: 1, version: app.getVersion() });
    assert.equal(errors.length, 1, 'exactly the injected primary failure must be emitted');
    assert.match(errors[0], expectedError, 'the error must come from real Electron transport');
    assert.equal(requests.filter((url) => url.startsWith('/fallback/')).length, 1);
    observations.push({ scenario: name, errors: [...errors], attempts, result });
    process.stdout.write(`PASS ${name}: ${errors[0].split('\n')[0]} -> real fallback response\n`);
  }

  if (predecessor) {
    const policy = updateAcceptanceOutage(predecessor.version, 'http://primary-unavailable.invalid');
    const observed = observations.find((entry) => entry.scenario === policy.name);
    assert.ok(observed, 'declared acceptance fault must have real transport evidence');
    assert.equal(predecessor.isUpdateOriginFailoverEligible(new Error(observed.errors[0])), true,
      `public predecessor ${predecessor.version} cannot handle ${policy.name}; stop before packaging`);
    observations.push({ scenario: 'predecessor-compatibility', version: predecessor.version,
      sourceSha: predecessor.sourceSha, fault: policy.name, observedError: observed.errors[0] });
    process.stdout.write(`PASS exact public predecessor ${predecessor.version}: ${policy.name}\n`);
  }

  errors.length = 0;
  requests.length = 0;
  const healthy = await traverse([`${healthyUrl}/primary`, `${healthyUrl}/must-not-query`]);
  assert.deepEqual(healthy.attempts, [0]);
  assert.equal(healthy.result.authorityIndex, 0);
  assert.equal(errors.length, 0);
  assert.equal(requests.length, 1);
  assert.ok(requests[0].startsWith('/primary/'));
  observations.push({ scenario: 'healthy-no-update-stops', ...healthy });

  const attempts = [];
  errors.length = 0;
  let terminalError;
  await assert.rejects(checkAndDownloadStartupUpdate({
    updater: autoUpdater,
    feedUrls: [refusedUrl, resetUrl],
    onAuthorityAttempt: (index) => attempts.push(index),
  }), (error) => {
    terminalError = error.message;
    return /^net::ERR_(?:CONNECTION_RESET|SOCKET_NOT_CONNECTED)$/.test(terminalError);
  });
  assert.deepEqual(attempts, [0, 1]);
  assert.equal(errors.length, 2);
  assert.equal(terminalError, errors[1], 'exhaustion must preserve the actual final transport failure');
  observations.push({ scenario: 'all-authorities-fail', attempts, errors: [...errors] });
  writeFileSync(join(root, 'receipt.json'), JSON.stringify({
    status: 'success',
    electron: process.versions.electron,
    platform: process.platform,
    arch: process.arch,
    observations,
  }, null, 2));
  process.stdout.write('PASS healthy-primary short circuit and terminal all-authority failure\n');
}).then(() => app.exit(0), (error) => {
  process.stderr.write(`${error.stack}\n`);
  writeFileSync(join(root, 'failure.json'), JSON.stringify({ error: error.message, errors, observations }, null, 2));
  app.exit(1);
});
