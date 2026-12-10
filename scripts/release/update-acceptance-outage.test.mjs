import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { updateAcceptanceOutage } from '../lib/update-acceptance-outage.mjs';

test('only the exact immutable legacy predecessor gets the declared DNS outage', () => {
  assert.deepEqual(updateAcceptanceOutage('0.8.3', 'https://primary.example/path'), {
    name: 'dns-not-found',
    expectedError: 'net::ERR_NAME_NOT_RESOLVED',
    resolverRules: 'MAP primary.example ~NOTFOUND',
    knownSourceSha: 'e902f3c21807547c1872e4a2022355ca41cb9ad3',
  });
  for (const version of ['0.8.6', '0.8.7', '0.8.8', '1.0.0']) {
    assert.equal(
      updateAcceptanceOutage(version, 'https://primary.example').name,
      'connection-refused'
    );
  }
});

test('legacy acceptance leaves the app and authority URLs unchanged and records the outage', () => {
  for (const path of [
    'scripts/release/verify-update-from-previous-version.sh',
    'apps/desktop/scripts/verify-windows-public-update-from-previous-version.ps1',
  ]) {
    const source = readFileSync(path, 'utf8');
    assert.match(source, /update-acceptance-outage\.mjs/);
    assert.match(source, /host-resolver-rules/);
    assert.match(source, /fallback_fault=/);
    assert.match(source, /candidate_connection_refused_verified/);
  }
});
