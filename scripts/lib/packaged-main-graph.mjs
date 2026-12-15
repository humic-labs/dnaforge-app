import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { extractFile, listPackage } = require('@electron/asar');
const {
  resolveAsarEntryPath,
  verifyMainJavaScriptGraph,
} = require('../../apps/desktop/scripts/lib/verify-package-helpers.cjs');

const RELEASE_TAG = /^v[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$/u;
const BUILD_TAG_STAMP =
  /DNAFORGE_BUILD_TAG=(v[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?)::TELEMETRY_PROVENANCE_V1::END/gu;

const canonicalAsarPath = (entry) => entry.replace(/^[\\/]+/u, '').replace(/\\/gu, '/');

export function readPackagedMainGraph(appAsar) {
  const archiveEntries = listPackage(appAsar, { isPack: false });
  const packageMetadata = JSON.parse(
    extractFile(appAsar, resolveAsarEntryPath(archiveEntries, 'package.json')).toString('utf8')
  );
  const files = archiveEntries
    .map(canonicalAsarPath)
    .filter((path) => path.startsWith('out/main/') && /\.(?:cjs|mjs|js)$/u.test(path))
    .map((path) => ({
      path,
      content: extractFile(appAsar, resolveAsarEntryPath(archiveEntries, path)),
    }));
  return verifyMainJavaScriptGraph({ packageMain: packageMetadata.main, files });
}

export function readReleaseBuildTag(mainBundle) {
  const text = Buffer.isBuffer(mainBundle) ? mainBundle.toString('utf8') : String(mainBundle);
  const unique = [...new Set([...text.matchAll(BUILD_TAG_STAMP)].map((match) => match[1]))];
  if (unique.length !== 1 || !RELEASE_TAG.test(unique[0])) {
    throw new Error('packaged main bundle does not carry one exact release build tag');
  }
  return unique[0];
}
