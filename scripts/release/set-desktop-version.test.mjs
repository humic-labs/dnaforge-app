import assert from 'node:assert/strict';
import test from 'node:test';

import { resolveDesktopVersion, stampDesktopPackageVersion } from './set-desktop-version.mjs';

test('a release takes X.Y.Z and a dry run takes X.Y.Z-rc.N', () => {
  assert.equal(resolveDesktopVersion('0.10.3'), '0.10.3');
  assert.equal(resolveDesktopVersion('0.10.3-rc.1'), '0.10.3-rc.1');
});

test('anything else is refused', () => {
  for (const bad of ['', undefined, 'v0.10.3', '0.10.3-beta.1', '0.10.3-rc.01', '0.10', '01.10.3']) {
    assert.throws(() => resolveDesktopVersion(bad), /version must be/);
  }
});

test('stamping changes only the version', () => {
  const source = `${JSON.stringify({ name: '@waypoint/desktop', version: '0.9.3', main: 'x' }, null, 2)}\n`;
  const stamped = JSON.parse(stampDesktopPackageVersion(source, '0.10.3'));
  assert.deepEqual(stamped, { name: '@waypoint/desktop', version: '0.10.3', main: 'x' });
  assert.equal(stampDesktopPackageVersion(source, '0.9.3'), source);
});
