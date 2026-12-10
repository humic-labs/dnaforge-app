#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-rc\.(0|[1-9]\d*))?$/;

export function resolveDesktopVersion(requested) {
  if (!VERSION.test(requested ?? '')) {
    throw new Error(`version must be X.Y.Z or X.Y.Z-rc.N: ${requested}`);
  }
  return requested;
}

export function stampDesktopPackageVersion(source, requested) {
  const version = resolveDesktopVersion(requested);
  const pkg = JSON.parse(source);
  if (version === pkg.version) return source;
  pkg.version = version;
  return `${JSON.stringify(pkg, null, 2)}\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const requested = resolveDesktopVersion(process.argv[2]);
    const path = new URL('../../apps/desktop/package.json', import.meta.url);
    const source = readFileSync(path, 'utf8');
    const stamped = stampDesktopPackageVersion(source, requested);
    if (stamped !== source) writeFileSync(path, stamped);
    console.log(`desktop version ${requested}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
