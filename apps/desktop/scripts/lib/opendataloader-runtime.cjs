const { lstatSync, readdirSync } = require('node:fs');
const { join } = require('node:path');
const { isDeepStrictEqual } = require('node:util');

function runtimeReceiptMetadata(manifest, target) {
  const image = manifest.runtime.image;
  return {
    target,
    parserName: manifest.parser.name,
    parserPackage: manifest.parser.package,
    parserVersion: manifest.parser.version,
    parserJarSha256: manifest.parser.jarSha256,
    parserMode: manifest.parser.mode,
    parserConfiguration: manifest.parser.configuration,
    parserContractMarker: manifest.parser.contractMarker,
    runtimeVendor: manifest.runtime.vendor,
    runtimeVersion: manifest.runtime.version,
    runtimeVersionOutput: manifest.runtime.versionOutput,
    runtimeImageMode: image.mode,
    runtimeToolchainSha256: manifest.runtime.targets[target].sha256,
    runtimeModuleRoots: image.moduleRoots,
    runtimeResolvedModules: image.resolvedModules,
    runtimeJlinkOptions: image.options,
  };
}

function runtimeReceiptDrift(receipt, metadata) {
  return Object.keys(metadata).filter((key) => !isDeepStrictEqual(receipt[key], metadata[key]));
}

function parseJavaModules(output) {
  return output
    .trim()
    .split(/\s+/u)
    .map((entry) => entry.split('@')[0])
    .filter(Boolean);
}

function treeFileBytes(root, label = 'OpenDataLoader runtime') {
  const metadata = lstatSync(root);
  if (metadata.isSymbolicLink()) return 0;
  if (metadata.isFile()) return metadata.size;
  if (!metadata.isDirectory()) {
    throw new Error(`${label} contains an unsupported filesystem entry: ${root}`);
  }
  return readdirSync(root).reduce(
    (total, entry) => total + treeFileBytes(join(root, entry), label),
    0
  );
}

module.exports = { parseJavaModules, runtimeReceiptDrift, runtimeReceiptMetadata, treeFileBytes };
