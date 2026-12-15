import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import {
  parsePreparedReferenceDefinition,
  PREPARED_REFERENCE_DEFINITION_FILE,
} from '../../../apps/desktop/src/main/reference-assets/reference-preparation-manifest';

const PUBLICATION_FILE_PREFIX = 'current-reference-assets.v1';
const PRODUCT_MANIFEST_SUFFIX = '.annotation-product-set.v2.json';
const RASTER_DIRECTORY_SUFFIX = '.broad-raster.v1';
const RASTER_MANIFEST_FILE = 'compiled-broad-raster-artifact.v1.json';
const SOURCE_RECEIPT_FILE = 'reference-source-materialization.v1.json';

type ImmutableFileBaseline = {
  readonly path: string;
  readonly digest: string;
  readonly size: number;
  readonly mtimeMs: number;
};

type ProductIdentity = {
  readonly sourceFingerprint: string;
  readonly inventoryFingerprint: string;
};

export type PublishedCacheBaseline = {
  readonly assemblyCacheRoot: string;
  readonly publicationFileNames: readonly string[];
  readonly immutableFiles: readonly ImmutableFileBaseline[];
};

export function readPublishedCacheBaseline(input: {
  readonly assemblyId: string;
  readonly assemblyLengthBp: number;
  readonly memberCount: number;
  readonly themeMode: 'light' | 'dark';
}): PublishedCacheBaseline {
  if (process.env.DNAFORGE_REFERENCE_ASSET_ROOT) {
    throw new Error(
      'Use DNAFORGE_REFERENCE_ASSET_CACHE_ROOT for this test. ' +
        'DNAFORGE_REFERENCE_ASSET_ROOT would let the test own the shared pointer.'
    );
  }
  const configuredRoot = process.env.DNAFORGE_REFERENCE_ASSET_CACHE_ROOT;
  if (!configuredRoot) {
    throw new Error(
      'DNAFORGE_REFERENCE_ASSET_CACHE_ROOT is required for the prepared-reference E2E.'
    );
  }

  const assemblyCacheRoot = join(resolve(configuredRoot), input.assemblyId);
  const publicationPath = join(assemblyCacheRoot, `${PUBLICATION_FILE_PREFIX}.json`);
  const publication = readJson(publicationPath) as {
    contract?: unknown;
    assetCacheKey?: unknown;
    publicationId?: unknown;
    productLayout?: {
      storage?: unknown;
      requiredAnnotationProducts?: Array<{
        assemblyId?: unknown;
        themeMode?: unknown;
        sourceFingerprint?: unknown;
        inventoryFingerprint?: unknown;
      }>;
    };
  };
  if (
    publication.contract !== 'reference-asset-publication.v1' ||
    publication.assetCacheKey !== input.assemblyId ||
    typeof publication.publicationId !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(publication.publicationId)
  ) {
    throw new Error(`Published reference pointer is malformed: ${publicationPath}`);
  }

  const sourceGenerationRoot = join(assemblyCacheRoot, 'generations', publication.publicationId);
  const definitionPath = join(sourceGenerationRoot, PREPARED_REFERENCE_DEFINITION_FILE);
  const definition = parsePreparedReferenceDefinition(readJson(definitionPath), input.assemblyId);
  const members = definition.members;
  const totalLength = members.reduce((sum, member) => sum + member.lengthBp, 0);
  if (
    definition.id !== input.assemblyId ||
    members.length !== input.memberCount ||
    totalLength !== input.assemblyLengthBp
  ) {
    throw new Error(`Published reference definition is incomplete: ${definitionPath}`);
  }

  const sourceReceiptPaths = members.map((member) => {
    if (typeof member.manifest?.fastaPath !== 'string') {
      throw new Error(
        `Published reference member is missing its source manifest: ${definitionPath}`
      );
    }
    const receiptPath = join(
      dirname(resolve(sourceGenerationRoot, member.manifest.fastaPath)),
      SOURCE_RECEIPT_FILE
    );
    if (!existsSync(receiptPath)) {
      throw new Error(`Published reference source receipt is missing: ${receiptPath}`);
    }
    return receiptPath;
  });

  const requiredProduct = publication.productLayout?.requiredAnnotationProducts?.find(
    (product) => product.assemblyId === input.assemblyId && product.themeMode === input.themeMode
  );
  const expectedProduct: ProductIdentity | null =
    typeof requiredProduct?.sourceFingerprint === 'string' &&
    typeof requiredProduct.inventoryFingerprint === 'string'
      ? {
          sourceFingerprint: requiredProduct.sourceFingerprint,
          inventoryFingerprint: requiredProduct.inventoryFingerprint,
        }
      : null;
  const generationProductRoot = join(
    sourceGenerationRoot,
    '.waypoint',
    'genome-index',
    'assembly-overview'
  );
  const sharedProductRoot = join(
    assemblyCacheRoot,
    '.waypoint',
    'genome-index',
    'assembly-overview'
  );
  const productRoots =
    publication.productLayout?.storage === 'assembly-cache-root.v1'
      ? [sharedProductRoot]
      : publication.productLayout?.storage === 'publication-generation-root.v1'
        ? [generationProductRoot]
        : [generationProductRoot, sharedProductRoot];
  const activeManifest = findActiveProductManifest(
    productRoots,
    input.assemblyId,
    input.themeMode,
    expectedProduct,
    input.memberCount
  );
  const representativeRasterPath = findExactRasterArtifact(
    activeManifest.productRoot,
    activeManifest.firstProduct
  );
  const publicationFileNames = publicationFiles(assemblyCacheRoot);

  return {
    assemblyCacheRoot,
    publicationFileNames,
    immutableFiles: [
      publicationPath,
      definitionPath,
      ...sourceReceiptPaths,
      activeManifest.path,
      representativeRasterPath,
    ].map(fileBaseline),
  };
}

export function assertPublishedCacheBaselineUnchanged(baseline: PublishedCacheBaseline): void {
  const currentPublicationFiles = publicationFiles(baseline.assemblyCacheRoot);
  if (JSON.stringify(currentPublicationFiles) !== JSON.stringify(baseline.publicationFileNames)) {
    throw new Error(
      `Shared reference pointer family changed: ${JSON.stringify({
        before: baseline.publicationFileNames,
        after: currentPublicationFiles,
      })}`
    );
  }
  for (const file of baseline.immutableFiles) {
    const current = fileBaseline(file.path);
    if (JSON.stringify(current) !== JSON.stringify(file)) {
      throw new Error(`Shared reference cache file changed: ${file.path}`);
    }
  }
}

function findActiveProductManifest(
  productRoots: readonly string[],
  assemblyId: string,
  themeMode: 'light' | 'dark',
  expected: ProductIdentity | null,
  memberCount: number
): {
  readonly path: string;
  readonly productRoot: string;
  readonly firstProduct: {
    readonly sourceFingerprint: string;
    readonly surfaceManifestFingerprint: string;
    readonly catalogFingerprint: string;
  };
} {
  for (const productRoot of productRoots) {
    if (!existsSync(productRoot)) continue;
    const matches = readdirSync(productRoot)
      .filter((name) => name.endsWith(PRODUCT_MANIFEST_SUFFIX))
      .flatMap((name) => {
        const path = join(productRoot, name);
        const manifest = readJson(path) as {
          contract?: unknown;
          assemblyId?: unknown;
          themeMode?: unknown;
          sourceFingerprint?: unknown;
          inventoryFingerprint?: unknown;
          scope?: { kind?: unknown };
          chromosomes?: unknown[];
          products?: Array<{
            artifactStatus?: unknown;
            sourceFingerprint?: unknown;
            surfaceManifestFingerprint?: unknown;
            catalogFingerprint?: unknown;
          }>;
        };
        const identityMatches =
          !expected ||
          (manifest.sourceFingerprint === expected.sourceFingerprint &&
            manifest.inventoryFingerprint === expected.inventoryFingerprint);
        const firstProduct = manifest.products?.find(
          (product) =>
            product.artifactStatus === 'published' &&
            typeof product.sourceFingerprint === 'string' &&
            typeof product.surfaceManifestFingerprint === 'string' &&
            typeof product.catalogFingerprint === 'string'
        );
        return manifest.contract === 'assembly-annotation-product-set-manifest.v2' &&
          manifest.assemblyId === assemblyId &&
          manifest.themeMode === themeMode &&
          manifest.scope?.kind === 'complete-assembly' &&
          manifest.chromosomes?.length === memberCount &&
          identityMatches &&
          firstProduct
          ? [{ path, productRoot, firstProduct }]
          : [];
      });
    if (matches.length === 1) return matches[0]!;
    if (matches.length > 1) {
      throw new Error(`Published reference has ambiguous active ${themeMode} product manifests.`);
    }
  }
  throw new Error(`Published reference is missing its exact active ${themeMode} product manifest.`);
}

function findExactRasterArtifact(
  productRoot: string,
  product: {
    readonly sourceFingerprint: string;
    readonly surfaceManifestFingerprint: string;
    readonly catalogFingerprint: string;
  }
): string {
  const suffix = `-${product.surfaceManifestFingerprint}${RASTER_DIRECTORY_SUFFIX}`;
  const matches = readdirSync(productRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.endsWith(suffix))
    .flatMap((entry) => {
      const path = join(productRoot, entry.name, RASTER_MANIFEST_FILE);
      if (!existsSync(path)) return [];
      const artifact = readJson(path) as {
        contract?: unknown;
        catalogFingerprint?: unknown;
        surfaceManifest?: { manifestFingerprint?: unknown };
      };
      return artifact.contract === 'compiled-broad-raster-artifact.v1' &&
        artifact.catalogFingerprint === product.catalogFingerprint &&
        artifact.surfaceManifest?.manifestFingerprint === product.surfaceManifestFingerprint &&
        entry.name.includes(`-${product.sourceFingerprint}-`)
        ? [path]
        : [];
    });
  if (matches.length !== 1) {
    throw new Error('Published reference active raster artifact is missing or ambiguous.');
  }
  return matches[0]!;
}

function publicationFiles(assemblyCacheRoot: string): string[] {
  return readdirSync(assemblyCacheRoot)
    .filter((name) => name.startsWith(PUBLICATION_FILE_PREFIX))
    .sort();
}

function readJson(path: string): unknown {
  if (!existsSync(path)) throw new Error(`Published reference file is missing: ${path}`);
  return JSON.parse(readFileSync(path, 'utf8')) as unknown;
}

function fileBaseline(path: string): ImmutableFileBaseline {
  const metadata = statSync(path);
  return {
    path,
    digest: createHash('sha256').update(readFileSync(path)).digest('hex'),
    size: metadata.size,
    mtimeMs: metadata.mtimeMs,
  };
}
