#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { compareStableVersions, isStableVersion } from '../lib/semver.mjs';

function requiredText(value, label) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${label} must be a non-empty string.`);
  }
  return value.trim();
}

function parsePositiveInteger(value, label) {
  const number = typeof value === 'number' ? value : Number(value);
  if (!Number.isSafeInteger(number) || number < 0) {
    throw new Error(`${label} must be a non-negative safe integer, got ${String(value)}.`);
  }
  return number;
}

function parseManifest(source, label) {
  const manifest = parse(source);
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error(`${label} must contain a YAML mapping.`);
  }
  const version = requiredText(manifest.version, `${label} version`);
  const path = requiredText(manifest.path, `${label} path`);
  const sha512 = requiredText(manifest.sha512, `${label} sha512`);
  if (!Array.isArray(manifest.files) || manifest.files.length === 0) {
    throw new Error(`${label} must declare at least one file.`);
  }
  const files = manifest.files.map((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`${label} files[${index}] must be a mapping.`);
    }
    return {
      url: requiredText(entry.url, `${label} files[${index}].url`),
      sha512: requiredText(entry.sha512, `${label} files[${index}].sha512`),
      size: parsePositiveInteger(entry.size, `${label} files[${index}].size`),
    };
  });
  const primary = files.find((entry) => entry.url === path);
  if (!primary) throw new Error(`${label} path ${path} is not present in files[].`);
  if (primary.sha512 !== sha512) {
    throw new Error(`${label} top-level sha512 does not match the primary files[] row.`);
  }
  return { version, files, path, sha512 };
}

export function readMacUpdateManifestVersion({ manifestPath }) {
  const resolvedManifestPath = resolve(requiredText(manifestPath, 'manifestPath'));
  return parseManifest(readFileSync(resolvedManifestPath, 'utf8'), resolvedManifestPath).version;
}

function assertExpectedVersion(manifest, expectedVersion, label) {
  const expected = requiredText(expectedVersion, 'expectedVersion');
  if (manifest.version !== expected) {
    throw new Error(`${label} is v${manifest.version}, expected v${expected}.`);
  }
}

export function assertCandidateNewer(candidateVersion, previousVersion) {
  const candidate = requiredText(candidateVersion, 'candidateVersion');
  const previous = requiredText(previousVersion, 'previousVersion');
  if (!isStableVersion(candidate)) {
    throw new Error(`candidateVersion must be valid semver, got ${candidate}.`);
  }
  if (!isStableVersion(previous)) {
    throw new Error(`previousVersion must be valid semver, got ${previous}.`);
  }
  if (compareStableVersions(candidate, previous) <= 0) {
    throw new Error(`candidate must be newer than previous: ${candidate} <= ${previous}.`);
  }
}

async function responseText(response, label) {
  if (!response.ok) throw new Error(`${label} returned HTTP ${response.status}.`);
  return response.text();
}

async function measureResponse(response, label) {
  if (!response.ok) throw new Error(`${label} returned HTTP ${response.status}.`);
  const contentLengthText = response.headers.get('content-length');
  if (contentLengthText === null) {
    throw new Error(`${label} omitted Content-Length.`);
  }
  const contentLength = parsePositiveInteger(contentLengthText, `${label} Content-Length`);
  if (!response.body) throw new Error(`${label} returned no response body.`);

  const hash = createHash('sha512');
  let size = 0;
  for await (const chunk of response.body) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    hash.update(bytes);
  }
  return { contentLength, size, sha512: hash.digest('base64') };
}

async function measureFile(path, label) {
  if (!existsSync(path) || !statSync(path).isFile()) {
    throw new Error(`${label} does not exist.`);
  }
  const hash = createHash('sha512');
  let size = 0;
  for await (const chunk of createReadStream(path)) {
    size += chunk.length;
    hash.update(chunk);
  }
  return { size, sha512: hash.digest('base64') };
}

async function fetchUpdateResponse(fetchImpl, url, phase) {
  try {
    return await fetchImpl(url, { redirect: 'follow', cache: 'no-store' });
  } catch (cause) {
    let code = 'UNKNOWN';
    try {
      const value = cause?.cause?.code ?? cause?.code;
      if (typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/u.test(value)) code = value;
    } catch {}
    throw new Error(`Update ${phase} fetch failed (${code}).`, { cause });
  }
}

async function verifyPublicArtifacts({
  manifest,
  artifactBaseUrl,
  manifestLabel,
  requireRelativeFilenames = false,
  allowedAbsoluteArtifactBaseUrl = '',
  fetchImpl = fetch,
}) {
  const baseText = requiredText(artifactBaseUrl, 'artifactBaseUrl');
  const resolvedBaseUrl = new URL(baseText.endsWith('/') ? baseText : `${baseText}/`);
  const allowedAbsoluteBaseUrl = allowedAbsoluteArtifactBaseUrl
    ? new URL(
        allowedAbsoluteArtifactBaseUrl.endsWith('/')
          ? allowedAbsoluteArtifactBaseUrl
          : `${allowedAbsoluteArtifactBaseUrl}/`
      )
    : null;
  if (
    allowedAbsoluteBaseUrl &&
    (allowedAbsoluteBaseUrl.protocol !== 'https:' ||
      allowedAbsoluteBaseUrl.search ||
      allowedAbsoluteBaseUrl.hash)
  ) {
    throw new Error('allowedAbsoluteArtifactBaseUrl must be an HTTPS directory URL.');
  }
  const artifacts = [];
  for (const entry of manifest.files) {
    const isAbsolute = /^[A-Za-z][A-Za-z0-9+.-]*:/u.test(entry.url);
    if (requireRelativeFilenames && isAbsolute && !allowedAbsoluteBaseUrl) {
      throw new Error(
        `${manifestLabel} artifact must be a feed-relative filename, got ${entry.url}.`
      );
    }
    const artifactUrl = new URL(entry.url, resolvedBaseUrl);
    if (isAbsolute && allowedAbsoluteBaseUrl) {
      const expected = new URL(basename(artifactUrl.pathname), allowedAbsoluteBaseUrl);
      if (
        artifactUrl.protocol !== 'https:' ||
        artifactUrl.search ||
        artifactUrl.hash ||
        artifactUrl.href !== expected.href
      ) {
        throw new Error(
          `${manifestLabel} absolute artifact URL is outside the allowed immutable release directory: ${artifactUrl.href}.`
        );
      }
    } else if (
      (requireRelativeFilenames &&
        (entry.url !== basename(entry.url) ||
          entry.url.includes('?') ||
          entry.url.includes('#'))) ||
      artifactUrl.origin !== resolvedBaseUrl.origin
    ) {
      throw new Error(
        `${manifestLabel} artifact must be a feed-relative filename on the manifest origin, got ${entry.url}.`
      );
    }
    const response = await fetchUpdateResponse(fetchImpl, artifactUrl.href, 'artifact');
    const measured = await measureResponse(response, `Declared update URL ${artifactUrl.href}`);
    if (measured.contentLength !== entry.size) {
      throw new Error(
        `Declared update URL ${artifactUrl.href} Content-Length is ${measured.contentLength}, expected ${entry.size}.`
      );
    }
    if (measured.size !== entry.size) {
      throw new Error(
        `Declared update URL ${artifactUrl.href} delivered ${measured.size} bytes, expected ${entry.size}.`
      );
    }
    if (measured.sha512 !== entry.sha512) {
      throw new Error(
        `Declared update URL ${artifactUrl.href} SHA-512 is ${measured.sha512}, expected ${entry.sha512}.`
      );
    }
    artifacts.push({ url: artifactUrl.href, size: measured.size, sha512: measured.sha512 });
  }
  return { version: manifest.version, manifestLabel, artifacts };
}

export async function verifyMacUpdateFeed({
  manifestUrl,
  expectedVersion,
  allowedAbsoluteArtifactBaseUrl = '',
  fetchImpl = fetch,
}) {
  const resolvedManifestUrl = new URL(requiredText(manifestUrl, 'manifestUrl'));
  const manifestResponse = await fetchUpdateResponse(
    fetchImpl,
    resolvedManifestUrl.href,
    'manifest'
  );
  const manifest = parseManifest(
    await responseText(manifestResponse, `Update manifest ${resolvedManifestUrl.href}`),
    resolvedManifestUrl.href
  );
  assertExpectedVersion(manifest, expectedVersion, `Update manifest ${resolvedManifestUrl.href}`);
  const result = await verifyPublicArtifacts({
    manifest,
    artifactBaseUrl: new URL('.', resolvedManifestUrl).href,
    manifestLabel: resolvedManifestUrl.href,
    requireRelativeFilenames: true,
    allowedAbsoluteArtifactBaseUrl,
    fetchImpl,
  });
  return { ...result, manifestUrl: resolvedManifestUrl.href };
}

export async function verifyMacUpdateFeedFileAgainstPublicArtifacts({
  manifestPath,
  artifactBaseUrl,
  expectedVersion,
  fetchImpl = fetch,
}) {
  const resolvedManifestPath = resolve(requiredText(manifestPath, 'manifestPath'));
  const manifest = parseManifest(readFileSync(resolvedManifestPath, 'utf8'), resolvedManifestPath);
  assertExpectedVersion(manifest, expectedVersion, `Update manifest ${resolvedManifestPath}`);
  const result = await verifyPublicArtifacts({
    manifest,
    artifactBaseUrl,
    manifestLabel: resolvedManifestPath,
    requireRelativeFilenames: true,
    fetchImpl,
  });
  return { ...result, manifestPath: resolvedManifestPath };
}

export async function verifyMacUpdateFeedDirectory({
  manifestPath,
  artifactDirectory,
  expectedVersion,
}) {
  const resolvedManifestPath = resolve(requiredText(manifestPath, 'manifestPath'));
  const resolvedArtifactDirectory = resolve(requiredText(artifactDirectory, 'artifactDirectory'));
  const manifest = parseManifest(readFileSync(resolvedManifestPath, 'utf8'), resolvedManifestPath);
  assertExpectedVersion(manifest, expectedVersion, `Update manifest ${resolvedManifestPath}`);

  const artifacts = [];
  for (const entry of manifest.files) {
    if (entry.url !== basename(entry.url) || entry.url.includes('?') || entry.url.includes('#')) {
      throw new Error(`Snapshot artifact must be a feed-relative filename, got ${entry.url}.`);
    }
    const artifactPath = join(resolvedArtifactDirectory, entry.url);
    const measured = await measureFile(artifactPath, `Snapshot artifact ${artifactPath}`);
    if (measured.size !== entry.size) {
      throw new Error(
        `Snapshot artifact ${artifactPath} contains ${measured.size} bytes, expected ${entry.size}.`
      );
    }
    if (measured.sha512 !== entry.sha512) {
      throw new Error(
        `Snapshot artifact ${artifactPath} SHA-512 is ${measured.sha512}, expected ${entry.sha512}.`
      );
    }
    artifacts.push({ path: artifactPath, size: measured.size, sha512: measured.sha512 });
  }

  return { version: manifest.version, manifestPath: resolvedManifestPath, artifacts };
}

function parseArgs(argv) {
  if (argv[0] === '--assert-newer') {
    if (argv.length !== 3 || !argv[1] || !argv[2]) {
      throw new Error('--assert-newer requires candidate and previous versions.');
    }
    return { candidateVersion: argv[1], previousVersion: argv[2] };
  }

  if (argv[0] === '--print-version-from') {
    if (argv.length !== 2 || !argv[1]) {
      throw new Error('--print-version-from requires exactly one manifest file.');
    }
    return { printVersionFrom: argv[1] };
  }

  const args = {
    manifestUrl: '',
    manifestPath: '',
    artifactDirectory: '',
    artifactBaseUrl: '',
    allowedAbsoluteArtifactBaseUrl: '',
    expectedVersion: '',
  };
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index];
    const value = argv[index + 1];
    if (!value) throw new Error(`Missing value for ${key || '<argument>'}.`);
    if (key === '--manifest-url') args.manifestUrl = value;
    else if (key === '--manifest-file') args.manifestPath = value;
    else if (key === '--artifact-directory') args.artifactDirectory = value;
    else if (key === '--artifact-base-url') args.artifactBaseUrl = value;
    else if (key === '--allowed-absolute-artifact-base-url')
      args.allowedAbsoluteArtifactBaseUrl = value;
    else if (key === '--expected-version') args.expectedVersion = value;
    else throw new Error(`Unknown argument: ${key}`);
  }
  const hasRemoteManifest = Boolean(args.manifestUrl);
  const hasLocalDirectory = Boolean(args.manifestPath && args.artifactDirectory);
  const hasOriginManifest = Boolean(args.manifestPath && args.artifactBaseUrl);
  const modeCount = [hasRemoteManifest, hasLocalDirectory, hasOriginManifest].filter(
    Boolean
  ).length;
  if (!args.expectedVersion || modeCount !== 1) {
    throw new Error(
      'Use --expected-version with --manifest-url, or --manifest-file plus exactly one of --artifact-directory/--artifact-base-url.'
    );
  }
  if (
    (!args.manifestPath && (args.artifactDirectory || args.artifactBaseUrl)) ||
    (args.manifestPath && !args.artifactDirectory && !args.artifactBaseUrl) ||
    (args.artifactDirectory && args.artifactBaseUrl)
  ) {
    throw new Error(
      '--manifest-file requires exactly one of --artifact-directory or --artifact-base-url.'
    );
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.candidateVersion) {
    assertCandidateNewer(args.candidateVersion, args.previousVersion);
    console.log(
      `[macos-update-feed] candidate v${args.candidateVersion} is newer than v${args.previousVersion}`
    );
    return;
  }
  if (args.printVersionFrom) {
    console.log(readMacUpdateManifestVersion({ manifestPath: args.printVersionFrom }));
    return;
  }
  const result = args.manifestUrl
    ? await verifyMacUpdateFeed(args)
    : args.artifactBaseUrl
      ? await verifyMacUpdateFeedFileAgainstPublicArtifacts(args)
      : await verifyMacUpdateFeedDirectory(args);
  console.log(
    `[macos-update-feed] verified v${result.version}: ${result.artifacts.length} declared artifact(s)`
  );
  for (const artifact of result.artifacts) {
    console.log(
      `  ${artifact.url ?? artifact.path} (${artifact.size} bytes, sha512=${artifact.sha512})`
    );
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error(`::error::${error.message}`);
    process.exit(1);
  });
}
