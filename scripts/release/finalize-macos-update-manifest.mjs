#!/usr/bin/env node
import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  readSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import { parse, Scalar, stringify } from 'yaml';

function requiredText(value, label) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${label} must be a non-empty string.`);
  }
  return value.trim();
}

function safeArtifactName(value, label) {
  const name = requiredText(value, label);
  if (name !== basename(name) || name.includes('?') || name.includes('#')) {
    throw new Error(`${label} must be a feed-relative artifact filename, got ${name}.`);
  }
  return name;
}

function parseManifest(source, label) {
  const manifest = parse(source);
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error(`${label} must contain a YAML mapping.`);
  }
  requiredText(manifest.version, `${label} version`);
  safeArtifactName(manifest.path, `${label} path`);
  if (!Array.isArray(manifest.files) || manifest.files.length === 0) {
    throw new Error(`${label} must declare at least one file.`);
  }
  return manifest;
}

function fileSha512(path) {
  const hash = createHash('sha512');
  const descriptor = openSync(path, 'r');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  try {
    for (;;) {
      const bytesRead = readSync(descriptor, buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally {
    closeSync(descriptor);
  }
  return hash.digest('base64');
}

export function finalizeMacUpdateManifest({ manifestPath, artifactDirectory }) {
  const resolvedManifestPath = requiredText(manifestPath, 'manifestPath');
  const resolvedArtifactDirectory = requiredText(artifactDirectory, 'artifactDirectory');
  const manifest = parseManifest(readFileSync(resolvedManifestPath, 'utf8'), resolvedManifestPath);
  const artifactName = safeArtifactName(manifest.path, `${resolvedManifestPath} path`);
  if (!artifactName.endsWith('.zip')) {
    throw new Error(
      `${resolvedManifestPath} primary update artifact must be a .zip, got ${artifactName}.`
    );
  }

  const artifactPath = join(resolvedArtifactDirectory, artifactName);
  if (!existsSync(artifactPath) || !statSync(artifactPath).isFile()) {
    throw new Error(`Primary update artifact does not exist: ${artifactPath}`);
  }

  const size = statSync(artifactPath).size;
  const sha512 = fileSha512(artifactPath);
  const primaryRow = manifest.files.find(
    (entry) =>
      entry && typeof entry === 'object' && !Array.isArray(entry) && entry.url === artifactName
  );
  if (!primaryRow) {
    throw new Error(`Primary update artifact ${artifactName} is absent from files[].`);
  }
  manifest.files = [{ ...primaryRow, url: artifactName, sha512, size }];
  manifest.path = artifactName;
  manifest.sha512 = sha512;
  if (typeof manifest.releaseDate === 'string') {
    const releaseDate = new Scalar(manifest.releaseDate);
    releaseDate.type = Scalar.QUOTE_SINGLE;
    manifest.releaseDate = releaseDate;
  }
  writeFileSync(resolvedManifestPath, stringify(manifest, { lineWidth: 0 }));

  return {
    version: manifest.version,
    manifestPath: resolvedManifestPath,
    artifactPath,
    size,
    sha512,
  };
}

function parseArgs(argv) {
  const args = { manifestPath: '', artifactDirectory: '' };
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index];
    const value = argv[index + 1];
    if (!value) throw new Error(`Missing value for ${key || '<argument>'}.`);
    if (key === '--manifest') args.manifestPath = value;
    else if (key === '--artifact-directory') args.artifactDirectory = value;
    else throw new Error(`Unknown argument: ${key}`);
  }
  if (!args.manifestPath || !args.artifactDirectory) {
    throw new Error('--manifest and --artifact-directory are required.');
  }
  return args;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const result = finalizeMacUpdateManifest(parseArgs(process.argv.slice(2)));
    console.log(
      `[macos-update-manifest] finalized v${result.version}: ` +
        `${basename(result.artifactPath)} (${result.size} bytes, sha512=${result.sha512})`
    );
  } catch (error) {
    console.error(`::error::${error.message}`);
    process.exit(1);
  }
}
