import { spawn } from 'node:child_process';
import {
  closeSync,
  fsyncSync,
  linkSync,
  lstatSync,
  openSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, basename, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

function validateReceiptDestination(snapshotId, receiptPath) {
  if (typeof snapshotId !== 'string' || !/^[0-9a-f-]{36}$/.test(snapshotId))
    throw new Error('Invalid clipboard snapshot identity');
  if (
    typeof receiptPath !== 'string' ||
    resolve(receiptPath) !== receiptPath ||
    basename(receiptPath) !== 'receipt.json'
  )
    throw new Error('Invalid clipboard receipt destination');
  const directory = dirname(receiptPath);
  const stat = lstatSync(directory);
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    realpathSync(directory) !== directory ||
    (stat.mode & 0o777) !== 0o700 ||
    (process.getuid && stat.uid !== process.getuid())
  )
    throw new Error('Clipboard receipt requires its private owned directory');
  if (lstatSync(receiptPath, { throwIfNoEntry: false }))
    throw new Error('Clipboard receipt destination already exists');
}

function publishReceipt(receiptPath, receipt) {
  const pending = receiptPath + '.' + receipt.snapshotId + '.pending';
  writeFileSync(pending, JSON.stringify(receipt) + '\n', { flag: 'wx', mode: 0o600 });
  const file = openSync(pending, 'r');
  try {
    fsyncSync(file);
  } finally {
    closeSync(file);
  }
  linkSync(pending, receiptPath);
  unlinkSync(pending);
  const directory = openSync(dirname(receiptPath), 'r');
  try {
    fsyncSync(directory);
  } finally {
    closeSync(directory);
  }
}

export async function runClipboardCustodyOwner({
  snapshotId,
  receiptPath,
  nativeArgs,
  pasteboardName = 'Apple CFPasteboard general',
  nativeCommand = 'swift',
}) {
  validateReceiptDestination(snapshotId, receiptPath);
  if (!Array.isArray(nativeArgs) || nativeArgs.some((arg) => typeof arg !== 'string'))
    throw new Error('Invalid native clipboard arguments');
  const named = nativeArgs.filter((arg) => arg.startsWith('--pasteboard-name='));
  const routedName =
    named.length === 0 ? 'Apple CFPasteboard general' : named[0].slice('--pasteboard-name='.length);
  if (
    named.length > 1 ||
    routedName !== pasteboardName ||
    nativeArgs.some((arg) => arg.startsWith('--expected-pasteboard='))
  )
    throw new Error('Native clipboard route does not match the intended pasteboard');
  let outputClosed = false;
  process.stdout.on('error', () => {
    outputClosed = true;
  });
  process.stderr.on('error', () => {});
  const report = (value) => {
    if (!outputClosed) process.stdout.write(JSON.stringify(value) + '\n');
  };
  const native = spawn(nativeCommand, [...nativeArgs, '--expected-pasteboard=' + pasteboardName], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let outcome;
  let nativeReady = false;
  let observedPasteboardName = null;
  let generalPasteboardAccessed = null;
  let controllerEof = false;
  let restoreRequested = false;
  let protocolFailure = false;
  let nativeSpawnError;
  const commands = createInterface({ input: process.stdin });
  const lines = createInterface({ input: native.stdout });
  const finishInput = () => {
    if (!native.stdin.destroyed && !native.stdin.writableEnded) native.stdin.end();
  };
  const handleStop = () => {
    controllerEof = true;
    commands.close();
    finishInput();
  };
  process.on('SIGTERM', handleStop);
  process.on('SIGINT', handleStop);
  native.stdin.on('error', () => {});
  native.once('error', (error) => {
    nativeSpawnError = error.code ?? error.name;
  });
  native.stderr.on('data', (data) => {
    if (!process.stderr.destroyed) process.stderr.write(data);
  });
  commands.on('line', (line) => {
    try {
      restoreRequested ||= line === 'restore' || JSON.parse(line).operation === 'restore';
    } catch {}
    if (!native.stdin.destroyed && !native.stdin.writableEnded) native.stdin.write(line + '\n');
  });
  commands.once('close', () => {
    controllerEof = true;
    finishInput();
  });
  process.stdin.once('error', handleStop);
  lines.on('line', (line) => {
    let value;
    try {
      value = JSON.parse(line);
    } catch {
      protocolFailure = true;
      finishInput();
      return;
    }
    if (value && typeof value === 'object' && typeof value.ready === 'boolean') {
      observedPasteboardName =
        typeof value.pasteboardName === 'string' ? value.pasteboardName : null;
      generalPasteboardAccessed =
        typeof value.generalPasteboardAccessed === 'boolean'
          ? value.generalPasteboardAccessed
          : null;
      nativeReady =
        value.ready &&
        value.pid === native.pid &&
        value.processGroupId === process.pid &&
        observedPasteboardName === pasteboardName &&
        generalPasteboardAccessed === (pasteboardName === 'Apple CFPasteboard general');
      report({
        ready: nativeReady,
        reason: nativeReady ? undefined : (value.reason ?? 'native-generation-binding'),
        ownerPid: process.pid,
        nativePid: native.pid ?? null,
        nativeProcessGroupId: value.processGroupId ?? null,
        snapshotId,
        receiptPath,
        pasteboardName: observedPasteboardName,
        generalPasteboardAccessed,
      });
      if (!nativeReady) finishInput();
    } else if (value && typeof value.claimed === 'boolean') {
      report({ claimed: value.claimed, reason: value.reason });
    } else if (
      value &&
      typeof value.restored === 'boolean' &&
      typeof value.preservedNewCopy === 'boolean'
    ) {
      outcome = {
        restored: value.restored,
        preservedNewCopy: value.preservedNewCopy,
        ...(typeof value.reason === 'string' ? { reason: value.reason } : {}),
      };
    } else {
      protocolFailure = true;
      finishInput();
    }
  });
  return await new Promise((accept) =>
    native.once('close', () => {
      const nativeProcess = {
        pid: native.pid ?? null,
        exitCode: native.exitCode,
        signal: native.signalCode,
        reaped: true,
        stdioClosed: [native.stdin.closed, native.stdout.closed, native.stderr.closed],
      };
      const receipt = {
        schema: 'dnaforge.clipboard-custody.v1',
        snapshotId,
        ownerPid: process.pid,
        pasteboardName: observedPasteboardName,
        expectedPasteboardName: pasteboardName,
        generalPasteboardAccessed,
        completion: restoreRequested
          ? 'restore-command'
          : controllerEof
            ? 'controller-eof'
            : 'native-exit',
        nativeReady,
        protocolFailure,
        nativeSpawnError: nativeSpawnError ?? null,
        outcome: outcome ?? null,
        nativeProcess,
      };
      let receiptWritten = false;
      try {
        publishReceipt(receiptPath, receipt);
        receiptWritten = true;
      } catch (error) {
        if (!process.stderr.destroyed)
          process.stderr.write('Clipboard receipt publication failed: ' + error.message + '\n');
      }
      report({
        ...(outcome ?? {
          restored: false,
          preservedNewCopy: false,
          reason: 'missing-native-result',
        }),
        nativeProcess,
        snapshotId,
        receiptPath,
        receiptWritten,
      });
      process.removeListener('SIGTERM', handleStop);
      process.removeListener('SIGINT', handleStop);
      commands.close();
      lines.close();
      process.stdin.destroy();
      process.stdout.end();
      process.stderr.end();
      accept(
        receiptWritten && nativeReady && !protocolFailure && outcome ? (native.exitCode ?? 1) : 1
      );
    })
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const config = JSON.parse(process.argv[2]);
    const script = fileURLToPath(new URL('./terminal-clipboard-snapshot.swift', import.meta.url));
    if (config.nativeArgs?.[0] !== script)
      throw new Error('Use the owning native clipboard helper');
    process.exitCode = await runClipboardCustodyOwner(config);
  } catch (error) {
    process.stdout.write(JSON.stringify({ ready: false, reason: 'owner-startup-refused' }) + '\n');
    process.stderr.write(error.message + '\n');
    process.exitCode = 1;
  }
}
