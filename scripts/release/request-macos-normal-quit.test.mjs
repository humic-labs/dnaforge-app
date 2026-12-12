import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  canonicalDarwinPath,
  normalQuitJxa,
  parseNormalQuitArguments,
  requestMacosNormalQuit,
} from './request-macos-normal-quit.mjs';

const bundlePath = '/Applications/DNAForge.app';
const executablePath = `${bundlePath}/Contents/MacOS/DNAForge`;

test('normal quit is bound to one PID, executable, and bundle before requesting termination', () => {
  assert.match(normalQuitJxa, /runningApplicationWithProcessIdentifier\(pid\)/u);
  assert.match(normalQuitJxa, /application\.executableURL/u);
  assert.match(normalQuitJxa, /application\.bundleURL/u);
  assert.match(normalQuitJxa, /actualExecutable !== expectedExecutable/u);
  assert.match(normalQuitJxa, /actualBundle !== expectedBundle/u);
  assert.match(normalQuitJxa, /application\.terminate/u);
  assert.doesNotMatch(normalQuitJxa, /forceTerminate/u);
});

test('normal quit refuses an executable outside the expected bundle', () => {
  assert.throws(
    () =>
      parseNormalQuitArguments(['123', '/Applications/Other.app/Contents/MacOS/Other', bundlePath]),
    /executable path must belong to the expected app bundle/u
  );
});

test('normal quit passes exact identity to AppKit and verifies its receipt', () => {
  let invocation;
  const receipt = requestMacosNormalQuit(['123', executablePath, bundlePath], {
    platform: 'darwin',
    spawn(file, args, options) {
      invocation = { file, args, options };
      return {
        status: 0,
        stdout: `${JSON.stringify({
          pid: 123,
          executablePath,
          bundlePath,
          request: 'normal-terminate',
        })}\n`,
        stderr: '',
      };
    },
  });
  assert.deepEqual(receipt, {
    pid: 123,
    executablePath,
    bundlePath,
    request: 'normal-terminate',
  });
  assert.equal(invocation.file, '/usr/bin/osascript');
  assert.deepEqual(invocation.args.slice(-4), ['--', '123', executablePath, bundlePath]);
  assert.equal(invocation.options.encoding, 'utf8');
});

test('normal quit accepts the /private-stripped spelling AppKit reports for temp paths', () => {
  const privateBundle =
    '/private/var/folders/ab/T/dnaforge-direct-install.X/Applications/DNAForge.app';
  const privateExecutable = `${privateBundle}/Contents/MacOS/DNAForge`;
  const receipt = requestMacosNormalQuit(['123', privateExecutable, privateBundle], {
    platform: 'darwin',
    spawn: () => ({
      status: 0,
      stdout: `${JSON.stringify({
        pid: 123,
        executablePath: privateExecutable.replace('/private', ''),
        bundlePath: privateBundle.replace('/private', ''),
        request: 'normal-terminate',
      })}\n`,
      stderr: '',
    }),
  });
  assert.equal(receipt.bundlePath, privateBundle.replace('/private', ''));
  assert.equal(canonicalDarwinPath(privateBundle), privateBundle.replace('/private', ''));
  assert.equal(canonicalDarwinPath('/private/Users/x'), '/private/Users/x');
});

test('normal quit still rejects a receipt for another bundle', () => {
  assert.throws(
    () =>
      requestMacosNormalQuit(['123', executablePath, bundlePath], {
        platform: 'darwin',
        spawn: () => ({
          status: 0,
          stdout: `${JSON.stringify({
            pid: 123,
            executablePath: '/Applications/Other.app/Contents/MacOS/DNAForge',
            bundlePath: '/Applications/Other.app',
            request: 'normal-terminate',
          })}\n`,
          stderr: '',
        }),
      }),
    /another executable/u
  );
});

test('normal quit preserves AppKit rejection details', () => {
  assert.throws(
    () =>
      requestMacosNormalQuit(['123', executablePath, bundlePath], {
        platform: 'darwin',
        spawn: () => ({ status: 1, stdout: '', stderr: 'running executable mismatch' }),
      }),
    /running executable mismatch/u
  );
});

test('the macOS update journey uses the shared exact-PID normal quit helper', () => {
  const source = readFileSync('scripts/release/verify-update-from-previous-version.sh', 'utf8');
  const shared = readFileSync('scripts/release/macos-acceptance-app.sh', 'utf8');
  assert.match(source, /^source scripts\/release\/macos-acceptance-app\.sh$/mu);
  assert.match(shared, /scripts\/release\/request-macos-normal-quit\.mjs/u);
  assert.doesNotMatch(source + shared, /tell application .* to quit/u);
});
