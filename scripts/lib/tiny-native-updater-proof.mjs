const RECEIPT_SCHEMA = 'dnaforge.tiny-native-updater-proof.v1';

function requireObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value;
}

function requireExact(receipt, field, expected) {
  if (receipt[field] !== expected) {
    throw new Error(`${field} mismatch: expected ${expected}, received ${String(receipt[field])}`);
  }
}

function findOrderedEvent(events, startIndex, type, version) {
  const index = events.findIndex(
    (event, candidateIndex) =>
      candidateIndex >= startIndex && event.type === type && event.version === version
  );
  if (index === -1) {
    throw new Error(`missing ordered event: ${type}@${version}`);
  }
  return index + 1;
}

export function validateTinyNativeUpdaterReceipt(value, expected) {
  const receipt = requireObject(value, 'receipt');
  requireExact(receipt, 'schema', RECEIPT_SCHEMA);
  requireExact(receipt, 'runId', expected.runId);
  requireExact(receipt, 'platform', expected.platform);
  requireExact(receipt, 'arch', expected.arch);
  requireExact(receipt, 'fromVersion', expected.fromVersion);
  requireExact(receipt, 'toVersion', expected.toVersion);
  requireExact(receipt, 'status', 'success');

  if (!Number.isFinite(receipt.elapsedMs) || receipt.elapsedMs < 0) {
    throw new Error('elapsedMs must be a non-negative finite number');
  }
  if (expected.maxElapsedMs !== undefined && receipt.elapsedMs > expected.maxElapsedMs) {
    throw new Error(
      `native updater proof exceeded ${expected.maxElapsedMs}ms fast-loop budget: ${receipt.elapsedMs}ms`
    );
  }
  if (expected.platform === 'win32') {
    const rescue = requireObject(
      receipt.windowsLegacyUninstallerRescue,
      'windowsLegacyUninstallerRescue'
    );
    if (!Number.isInteger(rescue.poisonExitCode) || rescue.poisonExitCode === 0) {
      throw new Error('Windows proof must record a nonzero predecessor poison exit code');
    }
    if (rescue.predecessorTreeRemoved !== true) {
      throw new Error('Windows proof must remove the poisoned predecessor installation tree');
    }
  }
  if (!Array.isArray(receipt.events)) {
    throw new Error('events must be an array');
  }
  for (const event of receipt.events) {
    requireObject(event, 'event');
    if (
      typeof event.type !== 'string' ||
      typeof event.version !== 'string' ||
      typeof event.at !== 'string' ||
      !Number.isInteger(event.pid) ||
      event.pid <= 0
    ) {
      throw new Error('every event must contain type, version, at, and a positive pid');
    }
  }

  let cursor = 0;
  cursor = findOrderedEvent(receipt.events, cursor, 'launched', expected.fromVersion);
  cursor = findOrderedEvent(receipt.events, cursor, 'product-start-failed', expected.fromVersion);
  cursor = findOrderedEvent(receipt.events, cursor, 'recovery-launched', expected.fromVersion);
  cursor = findOrderedEvent(receipt.events, cursor, 'checking', expected.fromVersion);
  cursor = findOrderedEvent(receipt.events, cursor, 'primary-unavailable', expected.fromVersion);
  if (receipt.events[cursor - 1].details !== 'net::ERR_CONNECTION_REFUSED') {
    throw new Error('primary-unavailable must record the real Chromium connection refusal');
  }
  cursor = findOrderedEvent(receipt.events, cursor, 'fallback-selected', expected.fromVersion);
  cursor = findOrderedEvent(receipt.events, cursor, 'update-available', expected.toVersion);
  cursor = findOrderedEvent(receipt.events, cursor, 'downloaded', expected.toVersion);
  if (expected.platform === 'darwin') {
    cursor = findOrderedEvent(receipt.events, cursor, 'status-shown', expected.toVersion);
  }
  cursor = findOrderedEvent(receipt.events, cursor, 'install-started', expected.toVersion);
  cursor = findOrderedEvent(receipt.events, cursor, 'launched', expected.toVersion);
  findOrderedEvent(receipt.events, cursor, 'completed', expected.toVersion);

  const predecessorPid = receipt.events.find(
    (event) => event.type === 'launched' && event.version === expected.fromVersion
  )?.pid;
  const successorPid = receipt.events.find(
    (event) => event.type === 'launched' && event.version === expected.toVersion
  )?.pid;
  const recoveryPid = receipt.events.find(
    (event) => event.type === 'recovery-launched' && event.version === expected.fromVersion
  )?.pid;
  if (predecessorPid === recoveryPid) {
    throw new Error('boot recovery must relaunch outside the failed product process');
  }
  if (predecessorPid === successorPid) {
    throw new Error('successor must relaunch in a different process');
  }
  if (recoveryPid === successorPid) {
    throw new Error('installed successor must relaunch outside the recovery process');
  }

  return receipt;
}

export { RECEIPT_SCHEMA as TINY_NATIVE_UPDATER_RECEIPT_SCHEMA };
import { win32 } from 'node:path';

export function tinyNativeWindowsPaths(localAppData, packageName, productName) {
  if (!localAppData || !win32.isAbsolute(localAppData))
    throw new Error('LOCALAPPDATA must be absolute');
  const installRoot = win32.join(localAppData, 'Programs', packageName);
  return { installRoot, executable: win32.join(installRoot, `${productName}.exe`) };
}
