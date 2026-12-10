#!/usr/bin/env node

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { isAbsolute, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const normalQuitJxa = String.raw`
ObjC.import('AppKit');
ObjC.import('Foundation');

function standardizedPath(value) {
  return ObjC.unwrap($(String(value)).stringByStandardizingPath);
}

function run(argv) {
  if (argv.length !== 3) throw new Error('expected PID, executable path, and bundle path');
  const pidText = String(argv[0]);
  if (!/^[1-9][0-9]*$/.test(pidText)) throw new Error('PID must be a positive integer');
  const pid = Number(pidText);
  const expectedExecutable = standardizedPath(argv[1]);
  const expectedBundle = standardizedPath(argv[2]);
  const application = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid);
  if (!application || application.isNil()) {
    throw new Error('no running macOS application has PID ' + pid);
  }
  const executableURL = application.executableURL;
  if (!executableURL || executableURL.isNil()) {
    throw new Error('running application has no executable URL for PID ' + pid);
  }
  const actualExecutable = standardizedPath(ObjC.unwrap(executableURL.path));
  if (actualExecutable !== expectedExecutable) {
    throw new Error(
      'running executable mismatch for PID ' + pid + ': expected ' +
        expectedExecutable + ', found ' + actualExecutable
    );
  }
  const bundleURL = application.bundleURL;
  if (!bundleURL || bundleURL.isNil()) {
    throw new Error('running application has no bundle URL for PID ' + pid);
  }
  const actualBundle = standardizedPath(ObjC.unwrap(bundleURL.path));
  if (actualBundle !== expectedBundle) {
    throw new Error(
      'running bundle mismatch for PID ' + pid + ': expected ' +
        expectedBundle + ', found ' + actualBundle
    );
  }
  if (!application.terminate) {
    throw new Error('macOS rejected the normal termination request for PID ' + pid);
  }
  return JSON.stringify({
    pid: pid,
    executablePath: actualExecutable,
    bundlePath: actualBundle,
    request: 'normal-terminate'
  });
}
`;

export function canonicalDarwinPath(value) {
  return normalize(resolve(String(value))).replace(/^\/private(?=\/(?:etc|tmp|var)(?:\/|$))/u, '');
}

export function parseNormalQuitArguments(argv) {
  assert.equal(argv.length, 3, 'usage: request-macos-normal-quit.mjs PID EXECUTABLE APP_BUNDLE');
  assert.match(argv[0], /^[1-9][0-9]*$/u, 'PID must be a positive integer');
  const pid = Number(argv[0]);
  assert.ok(Number.isSafeInteger(pid), 'PID is outside the safe integer range');
  const executablePath = normalize(resolve(argv[1]));
  const bundlePath = normalize(resolve(argv[2]));
  assert.ok(isAbsolute(executablePath), 'executable path must be absolute');
  assert.ok(isAbsolute(bundlePath), 'bundle path must be absolute');
  assert.equal(
    executablePath.startsWith(bundlePath.replace(/\/+$/u, '') + '/Contents/MacOS/'),
    true,
    'executable path must belong to the expected app bundle'
  );
  return { pid, executablePath, bundlePath };
}

export function requestMacosNormalQuit(
  argv,
  { platform = process.platform, spawn = spawnSync } = {}
) {
  const identity = parseNormalQuitArguments(argv);
  assert.equal(platform, 'darwin', 'normal macOS quit requests require darwin');
  const result = spawn(
    '/usr/bin/osascript',
    [
      '-l',
      'JavaScript',
      '-e',
      normalQuitJxa,
      '--',
      String(identity.pid),
      identity.executablePath,
      identity.bundlePath,
    ],
    { encoding: 'utf8', maxBuffer: 1024 * 1024 }
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = [result.stderr, result.stdout]
      .map((value) => String(value ?? '').trim())
      .filter(Boolean)
      .join('\n');
    throw new Error(
      `normal macOS quit request failed for PID ${identity.pid}${detail ? `: ${detail}` : ''}`
    );
  }
  const receiptText = String(result.stdout ?? '').trim();
  const receipt = JSON.parse(receiptText);
  assert.deepEqual(Object.keys(receipt).sort(), ['bundlePath', 'executablePath', 'pid', 'request']);
  assert.equal(receipt.pid, identity.pid, 'AppKit receipt names another PID');
  assert.equal(receipt.request, 'normal-terminate', 'AppKit receipt is not a normal termination');
  assert.equal(
    canonicalDarwinPath(receipt.executablePath),
    canonicalDarwinPath(identity.executablePath),
    'AppKit receipt names another executable'
  );
  assert.equal(
    canonicalDarwinPath(receipt.bundlePath),
    canonicalDarwinPath(identity.bundlePath),
    'AppKit receipt names another bundle'
  );
  return receipt;
}

async function main() {
  const receipt = requestMacosNormalQuit(process.argv.slice(2));
  process.stdout.write(JSON.stringify(receipt) + '\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`normal-quit: ${error.message}`);
    process.exit(1);
  });
}
