#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

async function sha256File(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

export async function verifyWindowsInstallerCacheBaseline({ cacheDirectory, expectedInstaller }) {
  const cacheStat = await lstat(cacheDirectory).catch(() => null);
  if (!cacheStat?.isDirectory() || cacheStat.isSymbolicLink()) {
    throw new Error(`Updater cache is missing or is not a real directory: ${cacheDirectory}`);
  }

  const entries = await readdir(cacheDirectory, { withFileTypes: true });
  if (entries.length !== 1 || entries[0].name !== 'installer.exe') {
    const found =
      entries
        .map((entry) => entry.name)
        .sort()
        .join(', ') || '<empty>';
    throw new Error(`Updater cache must contain exactly installer.exe; found: ${found}`);
  }

  const cachedInstaller = resolve(cacheDirectory, 'installer.exe');
  const cachedStat = await lstat(cachedInstaller);
  if (!cachedStat.isFile() || cachedStat.isSymbolicLink()) {
    throw new Error(
      'Cached installer.exe must be a regular file, not a directory or symbolic link.'
    );
  }

  const expectedStat = await lstat(expectedInstaller).catch(() => null);
  if (!expectedStat?.isFile() || expectedStat.isSymbolicLink()) {
    throw new Error(`Expected previous installer is not a regular file: ${expectedInstaller}`);
  }

  const [cachedSha256, expectedSha256] = await Promise.all([
    sha256File(cachedInstaller),
    sha256File(expectedInstaller),
  ]);
  if (cachedStat.size !== expectedStat.size || cachedSha256 !== expectedSha256) {
    throw new Error('Cached installer.exe does not match the expected previous installer.');
  }

  return { bytes: cachedStat.size, sha256: cachedSha256 };
}

function parseArgs(argv) {
  const args = { cacheDirectory: '', expectedInstaller: '' };
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index];
    const value = argv[index + 1];
    if (!value) throw new Error(`Missing value for ${key || '<argument>'}.`);
    if (key === '--cache-directory') args.cacheDirectory = resolve(value);
    else if (key === '--expected-installer') args.expectedInstaller = resolve(value);
    else throw new Error(`Unknown argument: ${key}`);
  }
  if (!args.cacheDirectory || !args.expectedInstaller) {
    throw new Error('--cache-directory and --expected-installer are required.');
  }
  return args;
}

async function main() {
  const result = await verifyWindowsInstallerCacheBaseline(parseArgs(process.argv.slice(2)));
  console.log(
    `[windows-installer-cache] PASS: exact previous-installer cache baseline (${result.bytes} bytes, sha256=${result.sha256})`
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`::error::${error.message}`);
    process.exit(1);
  });
}
