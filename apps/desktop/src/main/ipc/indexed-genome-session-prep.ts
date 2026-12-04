import { access, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import {
  isGffReference,
  fastaCompanionSuffixes,
  type PinnedTrackViewFile,
} from '../../shared/track-view-reference';
import { readPreparedFaiLength } from '../reference-assets/reference-preparation-file-integrity';
import { stableFileDigest } from '../stable-file-digest';
import { syncDirectory } from '../fs-durability';
import { canonicalWorkspacePath } from '../primer-artifact-files';
import { basename, dirname, join, relative, sep } from 'node:path';

import type {
  IndexedGenomeManifest,
  IndexedGenomeMetadata,
  IndexedGenomeTabState,
  GenomeOpenSource,
} from '../../shared/indexed-genome';
import { documentReadError } from '../../shared/document-read-failure';
import {
  buildIndexedGenomePaths,
  CURRENT_INDEXED_GENOME_SCHEMA,
  extensionForPath,
  isAnnotationBearingExtension,
  type IndexedGenomePathInput,
} from '../../features/sequence/indexed-genome-paths';
import type { GenomeSourceStat } from './genome-session';
import {
  bgzfFastaProductPaths,
  migrateUncompressedFastaBundle,
  readValidBgzfFastaMigrationReceipt,
  uncompressedFastaPathFor,
  type BgzfFastaMigrationResult,
  type MigrateUncompressedFastaBundleInput,
} from '../reference-assets/bgzf-fasta-migration';
import { PREPARED_REFERENCE_DEFINITION_FILE } from '../reference-assets/reference-preparation-manifest';
import { runManagedGenomeIndex } from '../managed-genome-index-operation';

export interface PreparedIndexedGenome {
  tabState: IndexedGenomeTabState;
  reusedExistingIndex: boolean;
}

export function retainedIndexSource(cacheRoot: string, sourcePath: string) {
  const parts = relative(cacheRoot, sourcePath).split(sep);
  const file = parts.at(-1) ?? '';
  const sha256 = parts.at(-2) ?? '';
  const gff = isGffReference(file);
  if (!/^reference\.[a-z0-9]+(?:\.gz)?$/.test(file) || !/^[0-9a-f]{64}$/.test(sha256))
    return undefined;
  if (gff) {
    if (parts.length !== 3 || !/^[0-9a-f]{64}$/.test(parts[0]))
      throw Error('A retained GFF requires its original companion FASTA.');
    return { sha256, companionSha256: parts[0], root: dirname(sourcePath) };
  }
  return parts.length === 2 ? { sha256, root: dirname(sourcePath) } : undefined;
}

async function verifyIndexedSource(path: string, sha256: string, companionSha256?: string) {
  if ((await stableFileDigest(path)) !== sha256)
    throw Error('The retained reference failed content verification.');
  if (!companionSha256) {
    if (isGffReference(path)) throw Error('A retained GFF requires its companion FASTA.');
    return;
  }
  const root = dirname(path);
  const names = new Set(await readdir(root));
  const companions = fastaCompanionSuffixes
    .map((ext) => 'reference' + ext)
    .filter((name) => names.has(name));
  if (!companions.length) throw Error('The retained reference is missing its companion FASTA.');
  for (const companion of companions) {
    const member = join(root, companion);
    await canonicalWorkspacePath({
      workspaceRoot: root,
      path: member,
      artifactNoun: 'retained FASTA',
    });
    if ((await stableFileDigest(member)) !== companionSha256)
      throw Error('The companion FASTA failed content verification.');
  }
}

export async function readPinnedIndexedCoordinates(
  source: PinnedTrackViewFile,
  options: { prepareIfMissing?: boolean } = {}
) {
  const workspaceRoot = dirname(source.sourcePath);
  const pinnedSha256 = source.binding.sha256;
  const companionSha256 = source.binding.companion?.sha256;
  if (companionSha256 && basename(dirname(workspaceRoot)) !== companionSha256)
    throw Error('The retained GFF does not belong to its companion FASTA.');
  await verifyIndexedSource(source.sourcePath, pinnedSha256, companionSha256);
  const input: PrepareIndexedGenomeSessionInput = {
    workspaceRoot,
    pinnedSha256,
    companionSha256,
    stat: await stat(source.sourcePath),
    source: { sourcePath: source.sourcePath, intent: { kind: 'reference-single' } },
    loadChromosomeLength: (manifest) => readPreparedFaiLength(manifest.faiPath, manifest.chrom),
  };
  if (options.prepareIfMissing) {
    const result = await prepareIndexedGenomeSession(input);
    const manifest = result.tabState.manifest;
    if (!manifest?.length) throw Error('The retained index has no verified coordinates.');
    return { chrom: manifest.chrom, length: manifest.length };
  }
  const cached = await readCurrentIndexedGenomeCache(input);
  if (!cached) return null;
  const length = await readPreparedFaiLength(cached.manifest.faiPath, cached.manifest.chrom);
  if (length !== cached.persisted.length)
    throw Error('The retained index does not match its coordinates.');
  return { chrom: cached.manifest.chrom, length };
}

function generationManifest(template: IndexedGenomeManifest, directory: string) {
  const path = (value: string) => join(directory, basename(value));
  return {
    ...template,
    fastaPath: path(template.fastaPath),
    faiPath: path(template.faiPath),
    gziPath: template.gziPath ? path(template.gziPath) : null,
    gffPath: template.gffPath ? path(template.gffPath) : null,
    tbiPath: template.tbiPath ? path(template.tbiPath) : null,
  };
}

async function indexedProductDigest(
  root: string,
  manifest: IndexedGenomeManifest,
  metadata: PersistedIndexMetadata,
  sha256: string,
  companionSha256?: string
) {
  const digests: string[] = [];
  for (const path of [
    manifest.fastaPath,
    manifest.faiPath,
    manifest.gziPath,
    manifest.gffPath,
    manifest.tbiPath,
  ]) {
    if (path) {
      await canonicalWorkspacePath({
        workspaceRoot: root,
        path,
        artifactNoun: 'indexed reference',
      });
      digests.push(await stableFileDigest(path));
    }
  }
  return createHash('sha256')
    .update(
      JSON.stringify([
        sha256,
        companionSha256,
        metadata.chrom,
        metadata.length,
        metadata.circular,
        metadata.featureCount,
        metadata.annotationTypes,
        metadata.annotationRasterReady,
        metadata.generation,
        metadata.annotationIndex,
        digests,
      ])
    )
    .digest('hex');
}

interface PersistedIndexMetadata extends IndexedGenomeMetadata {
  chrom: string;
  sourcePath: string;
  sourceSizeBytes?: number;
  sourceMtimeMs?: number;
  sourceCtimeMs?: number;
  sourceExt: string;
  indexedAt: number;
  schemaVersion?: number;
  generation?: string;
  productsSha256?: string;
  annotationIndex?: 'csi';
}

type IndexedGenomeCacheInput = Pick<
  PrepareIndexedGenomeSessionInput,
  | 'stat'
  | 'workspaceRoot'
  | 'migrateUncompressedFasta'
  | 'indexerBinary'
  | 'pinnedSha256'
  | 'companionSha256'
> & { source: Pick<GenomeOpenSource, 'sourcePath' | 'sourceExt'> };

/** Use the same source identity as normal Open. An observer requests a read-only cache lookup. */
export async function readCurrentIndexedGenomeCache(
  input: IndexedGenomeCacheInput,
  observer?: {
    observe(path: string): Promise<void>;
    readText(path: string, limit: number): Promise<string>;
  }
) {
  const paths = buildIndexedGenomePaths(createPathInput(input));
  await observer?.observe(paths.metadataPath);
  const persisted = await readPersistedMetadata(paths.metadataPath, observer?.readText);
  const sourceExt = input.source.sourceExt ?? extensionForPath(input.source.sourcePath);
  if (
    !persisted ||
    (persisted.schemaVersion ?? 0) < CURRENT_INDEXED_GENOME_SCHEMA ||
    !persistedMetadataMatchesSource(persisted, input, sourceExt)
  ) {
    return null;
  }
  let template = paths.manifest;
  if (input.pinnedSha256) {
    if (
      !persisted.generation ||
      !/^products-[a-f0-9-]{36}$/.test(persisted.generation) ||
      !persisted.productsSha256
    )
      return null;
    template = generationManifest(paths.manifest, join(paths.outputDir, persisted.generation));
    if (persisted.annotationIndex === 'csi' && template.gffPath)
      template.tbiPath = template.gffPath + '.csi';
  }
  if (observer) {
    const { fastaPath, faiPath, gziPath, gffPath, tbiPath } = template;
    await Promise.all(
      [fastaPath, faiPath, gziPath, ...(persisted.featureCount === 0 ? [] : [gffPath, tbiPath])]
        .filter((path): path is string => Boolean(path))
        .map((path) => observer.observe(path))
    );
  }
  const manifest = await completeIndexedGenomeManifest(template, {
    sourceExt: persisted.sourceExt,
    featureCount: persisted.featureCount,
    migrateUncompressedFasta: input.migrateUncompressedFasta,
    indexerBinary: input.indexerBinary,
    requireExistingBgzf: Boolean(observer || input.pinnedSha256),
  });
  if (
    input.pinnedSha256 &&
    manifest &&
    (await indexedProductDigest(
      paths.outputDir,
      manifest,
      persisted,
      input.pinnedSha256,
      input.companionSha256
    )) !== persisted.productsSha256
  )
    return null;
  return manifest ? { manifest, persisted } : null;
}

export interface PrepareIndexedGenomeSessionInput {
  source: GenomeOpenSource;
  pinnedSha256?: string;
  companionSha256?: string;
  stat: GenomeSourceStat;
  workspaceRoot: string;
  signal?: AbortSignal;
  loadChromosomeLength(manifest: IndexedGenomeManifest, signal: AbortSignal): Promise<number>;
  onProgress?(update: { tabState: IndexedGenomeTabState; reusedExistingIndex: boolean }): void;
  migrateUncompressedFasta?: (
    input: MigrateUncompressedFastaBundleInput
  ) => Promise<BgzfFastaMigrationResult>;
  indexerBinary?: string;
}

const MAX_SHARED_PREPARATION_WAITERS = 32;
const MAX_OPPORTUNISTIC_BGZF_MIGRATE_BYTES = 32 * 1024 * 1024;
interface InflightPreparation {
  controller: AbortController;
  promise: Promise<PreparedIndexedGenome>;
  progress: PreparationProgressState;
}

type IndexedGenomePreparationProgress = Parameters<
  NonNullable<PrepareIndexedGenomeSessionInput['onProgress']>
>[0];

interface PreparationProgressState {
  waiters: Map<symbol, PrepareIndexedGenomeSessionInput['onProgress']>;
  latest?: IndexedGenomePreparationProgress;
}

type PhysicalPreparationInput = Omit<PrepareIndexedGenomeSessionInput, 'signal' | 'onProgress'> & {
  signal: AbortSignal;
  onProgress(update: IndexedGenomePreparationProgress): void;
};

const inflight = new Map<string, InflightPreparation>();

export function clearIndexedGenomeSessionPrepInflightForTests(): void {
  for (const preparation of inflight.values()) preparation.controller.abort();
  inflight.clear();
}

export async function prepareIndexedGenomeSession(
  input: PrepareIndexedGenomeSessionInput
): Promise<PreparedIndexedGenome> {
  if (input.signal?.aborted) throw createAbortError();
  const pathInput = createPathInput(input);
  const paths = buildIndexedGenomePaths(pathInput);
  const key = `${pathInput.sourcePath}\n${paths.outputDir}`;
  for (;;) {
    let preparation = inflight.get(key);
    if (preparation?.controller.signal.aborted) {
      await waitForPreparationSettlement(preparation, input.signal);
      continue;
    }
    if (!preparation) {
      const controller = new AbortController();
      const progress: PreparationProgressState = { waiters: new Map() };
      const promise = prepareIndexedGenomeSessionUncached(
        {
          ...input,
          signal: controller.signal,
          onProgress: (update) => publishPreparationProgress(progress, update),
        },
        pathInput
      ).finally(() => {
        if (inflight.get(key)?.promise === promise) inflight.delete(key);
      });
      preparation = {
        controller,
        promise,
        progress,
      };
      inflight.set(key, preparation);
    }
    return waitForPreparation(preparation, input.signal, input.onProgress);
  }
}

async function waitForPreparation(
  preparation: InflightPreparation,
  signal?: AbortSignal,
  onProgress?: PrepareIndexedGenomeSessionInput['onProgress']
): Promise<PreparedIndexedGenome> {
  if (signal?.aborted) throw createAbortError();
  if (preparation.progress.waiters.size >= MAX_SHARED_PREPARATION_WAITERS) {
    throw new Error('Indexed genome preparation waiter queue is full.');
  }
  const waiter = Symbol('indexed-genome-preparation-waiter');
  preparation.progress.waiters.set(waiter, onProgress);
  if (preparation.progress.latest && onProgress) {
    notifyPreparationObserver(onProgress, preparation.progress.latest);
  }
  let removeAbortListener: (() => void) | undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    if (!signal) return;
    const onAbort = (): void => reject(createAbortError());
    signal.addEventListener('abort', onAbort, { once: true });
    removeAbortListener = () => signal.removeEventListener('abort', onAbort);
  });
  try {
    return await (signal ? Promise.race([preparation.promise, aborted]) : preparation.promise);
  } finally {
    removeAbortListener?.();
    preparation.progress.waiters.delete(waiter);
  }
}

function publishPreparationProgress(
  progress: PreparationProgressState,
  update: IndexedGenomePreparationProgress
): void {
  progress.latest = update;
  for (const observer of progress.waiters.values()) {
    if (observer) notifyPreparationObserver(observer, update);
  }
}

function notifyPreparationObserver(
  observer: NonNullable<PrepareIndexedGenomeSessionInput['onProgress']>,
  update: IndexedGenomePreparationProgress
): void {
  try {
    observer(update);
  } catch (error) {
    console.error('[indexed-genome-session-prep] progress observer failed', error);
  }
}

async function waitForPreparationSettlement(
  preparation: InflightPreparation,
  signal?: AbortSignal
): Promise<void> {
  if (signal?.aborted) throw createAbortError();
  if (preparation.progress.waiters.size >= MAX_SHARED_PREPARATION_WAITERS) {
    throw new Error('Indexed genome preparation waiter queue is full.');
  }
  const waiter = Symbol('indexed-genome-preparation-settlement-waiter');
  preparation.progress.waiters.set(waiter, undefined);
  let removeAbortListener: (() => void) | undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    if (!signal) return;
    const onAbort = (): void => reject(createAbortError());
    signal.addEventListener('abort', onAbort, { once: true });
    removeAbortListener = () => signal.removeEventListener('abort', onAbort);
  });
  const settled = preparation.promise.then(
    () => undefined,
    () => undefined
  );
  try {
    await (signal ? Promise.race([settled, aborted]) : settled);
  } finally {
    removeAbortListener?.();
    preparation.progress.waiters.delete(waiter);
  }
}

function createAbortError(): Error {
  const error = new Error('Indexed genome preparation was cancelled');
  error.name = 'AbortError';
  return error;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw createAbortError();
}

export function createPendingIndexedGenomeTabState(input: {
  source: GenomeOpenSource;
  stat: GenomeSourceStat;
  workspaceRoot: string;
  error?: string;
}): IndexedGenomeTabState {
  const pathInput = createPathInput(input);
  const paths = buildIndexedGenomePaths(pathInput);
  return {
    sourcePath: input.source.sourcePath,
    sourceSizeBytes: input.stat.size,
    sourceMtimeMs: input.stat.mtimeMs,
    sourceCtimeMs: input.stat.ctimeMs,
    sourceExt: input.source.sourceExt ?? extensionForPath(input.source.sourcePath),
    chrom: input.source.chrom ?? paths.chrom,
    ...(input.error ? { error: input.error } : {}),
  };
}

async function prepareIndexedGenomeSessionUncached(
  input: PhysicalPreparationInput,
  pathInput: IndexedGenomePathInput
): Promise<PreparedIndexedGenome> {
  throwIfAborted(input.signal);
  const sourceExt = input.source.sourceExt ?? extensionForPath(input.source.sourcePath);
  const paths = buildIndexedGenomePaths(pathInput);
  if (input.pinnedSha256)
    await verifyIndexedSource(input.source.sourcePath, input.pinnedSha256, input.companionSha256);
  const providedManifest =
    !input.pinnedSha256 && input.source.manifest
      ? await completeIndexedGenomeManifest(input.source.manifest, {
          sourceExt,
          migrateUncompressedFasta: input.migrateUncompressedFasta,
          indexerBinary: input.indexerBinary,
        })
      : null;

  if (input.source.manifest) {
    if (!providedManifest) {
      input.onProgress?.({
        tabState: createPendingIndexedGenomeTabState({
          source: input.source,
          stat: input.stat,
          workspaceRoot: input.workspaceRoot,
        }),
        reusedExistingIndex: false,
      });
    }
  }

  if (providedManifest) {
    throwIfAborted(input.signal);
    const length = await input.loadChromosomeLength(providedManifest, input.signal);
    throwIfAborted(input.signal);
    const manifest = { ...providedManifest, length };
    return {
      reusedExistingIndex: true,
      tabState: {
        sourcePath: input.source.sourcePath,
        sourceSizeBytes: input.stat.size,
        sourceMtimeMs: input.stat.mtimeMs,
        sourceCtimeMs: input.stat.ctimeMs,
        sourceExt,
        chrom: manifest.chrom,
        outputDir: paths.outputDir,
        manifest,
        metadata: {
          length,
          circular: manifest.circular ?? false,
        },
      },
    };
  }

  const cached = await readCurrentIndexedGenomeCache(input);
  if (cached) {
    const { manifest: existingManifest, persisted } = cached;
    throwIfAborted(input.signal);
    const length = await input.loadChromosomeLength(existingManifest, input.signal);
    throwIfAborted(input.signal);
    const featureCount =
      typeof persisted.featureCount === 'number' ? persisted.featureCount : undefined;
    return {
      reusedExistingIndex: true,
      tabState: {
        sourcePath: input.source.sourcePath,
        sourceSizeBytes: input.stat.size,
        sourceMtimeMs: input.stat.mtimeMs,
        sourceCtimeMs: input.stat.ctimeMs,
        sourceExt,
        chrom: paths.chrom,
        outputDir: paths.outputDir,
        manifest: { ...existingManifest, length },
        metadata: {
          length,
          circular: persisted.circular,
          ...(featureCount !== undefined ? { featureCount } : {}),
          ...(persisted.annotationTypes ? { annotationTypes: persisted.annotationTypes } : {}),
          ...(persisted.annotationRasterReady !== undefined
            ? { annotationRasterReady: persisted.annotationRasterReady }
            : {}),
        },
        indexedAt: persisted.indexedAt,
      },
    };
  }

  throwIfAborted(input.signal);
  const generation = input.pinnedSha256 ? 'products-' + randomUUID() : undefined;
  const outputDir = generation ? join(paths.outputDir, generation) : paths.outputDir;
  const response = await runManagedGenomeIndex(
    {
      input: input.source.sourcePath,
      outputDir,
      name: paths.chrom,
      workspaceRoot: input.workspaceRoot,
    },
    input.signal
  );
  throwIfAborted(input.signal);

  const metadata: IndexedGenomeMetadata = {
    length: response.metadata.length,
    circular: response.metadata.circular,
    featureCount: response.metadata.featureCount,
    annotationTypes: response.metadata.annotationTypes,
    annotationRasterReady: response.metadata.annotationRasterReady,
  };
  let manifest: IndexedGenomeManifest = {
    chrom: paths.chrom,
    fastaPath: response.fastaPath,
    faiPath: response.faiPath,
    gffPath: response.gffPath ?? null,
    tbiPath: response.tbiPath ?? null,
    length: metadata.length,
    circular: metadata.circular,
  };

  const persisted: PersistedIndexMetadata = {
    ...metadata,
    chrom: paths.chrom,
    sourcePath: input.source.sourcePath,
    sourceSizeBytes: input.stat.size,
    sourceMtimeMs: input.stat.mtimeMs,
    sourceCtimeMs: input.stat.ctimeMs,
    sourceExt,
    indexedAt: Date.now(),
    schemaVersion: CURRENT_INDEXED_GENOME_SCHEMA,
    generation,
  };
  if (input.pinnedSha256) {
    const expected = generationManifest(paths.manifest, outputDir);
    if (expected.gffPath && manifest.tbiPath === expected.gffPath + '.csi') {
      expected.tbiPath = manifest.tbiPath;
      persisted.annotationIndex = 'csi';
    }
    if (
      manifest.fastaPath !== expected.fastaPath ||
      manifest.faiPath !== expected.faiPath ||
      (metadata.featureCount &&
        (manifest.gffPath !== expected.gffPath || manifest.tbiPath !== expected.tbiPath))
    )
      throw Error('The indexer returned files outside the retained reference generation.');
    manifest = {
      ...manifest,
      gziPath: expected.gziPath,
      ...(metadata.featureCount === 0 && { gffPath: null, tbiPath: null }),
    };
    persisted.productsSha256 = await indexedProductDigest(
      outputDir,
      manifest,
      persisted,
      input.pinnedSha256,
      input.companionSha256
    );
    await verifyIndexedSource(input.source.sourcePath, input.pinnedSha256, input.companionSha256);
  }
  throwIfAborted(input.signal);
  const length = await input.loadChromosomeLength(manifest, input.signal);
  if (input.pinnedSha256 && length !== metadata.length)
    throw Error('The generated index does not match its reference coordinates.');
  await writePersistedMetadata(paths.metadataPath, persisted);
  throwIfAborted(input.signal);

  return {
    reusedExistingIndex: false,
    tabState: {
      sourcePath: input.source.sourcePath,
      sourceSizeBytes: input.stat.size,
      sourceMtimeMs: input.stat.mtimeMs,
      sourceCtimeMs: input.stat.ctimeMs,
      sourceExt,
      chrom: paths.chrom,
      outputDir: paths.outputDir,
      manifest,
      metadata,
      indexedAt: Date.now(),
    },
  };
}

function createPathInput(input: {
  source: Pick<GenomeOpenSource, 'sourcePath'>;
  stat: GenomeSourceStat;
  workspaceRoot: string;
}): IndexedGenomePathInput {
  return {
    sourcePath: input.source.sourcePath,
    workspaceRoot: input.workspaceRoot,
    sizeBytes: input.stat.size,
    sourceMtimeMs: input.stat.mtimeMs,
    sourceCtimeMs: input.stat.ctimeMs,
  };
}

function persistedMetadataMatchesSource(
  persisted: PersistedIndexMetadata,
  input: IndexedGenomeCacheInput,
  sourceExt: string
): boolean {
  return (
    persisted.sourcePath === input.source.sourcePath &&
    persisted.sourceExt === sourceExt &&
    persisted.sourceSizeBytes === input.stat.size &&
    persisted.sourceMtimeMs === input.stat.mtimeMs &&
    persisted.sourceCtimeMs === input.stat.ctimeMs
  );
}

async function resolveIndexedGenomeSequenceManifest(
  manifest: IndexedGenomeManifest,
  options: {
    migrateUncompressedFasta?: PrepareIndexedGenomeSessionInput['migrateUncompressedFasta'];
    indexerBinary?: string;
  }
): Promise<IndexedGenomeManifest | null> {
  if ((await exists(manifest.fastaPath)) && (await exists(manifest.faiPath))) {
    if (isGzipFastaPath(manifest.fastaPath)) return manifest;
    const uncompressedFastaPath = uncompressedFastaPathFor(manifest.fastaPath);
    if (!uncompressedFastaPath) return manifest;
    return (
      (await migrateUncompressedSequenceManifest(manifest, uncompressedFastaPath, options)) ??
      manifest
    );
  }
  const uncompressedFastaPath = uncompressedFastaPathFor(manifest.fastaPath);
  if (!uncompressedFastaPath) return null;
  const products = bgzfFastaProductPaths(uncompressedFastaPath);
  const validReceipt = await readValidBgzfFastaMigrationReceipt(dirname(products.receiptPath));
  if (validReceipt) {
    return {
      ...manifest,
      fastaPath: products.fastaPath,
      faiPath: products.faiPath,
      gziPath: products.gziPath,
    };
  }
  if (!(await exists(uncompressedFastaPath)) || !(await exists(products.uncompressedFaiPath))) {
    return null;
  }
  return migrateUncompressedSequenceManifest(manifest, uncompressedFastaPath, options);
}

async function migrateUncompressedSequenceManifest(
  manifest: IndexedGenomeManifest,
  uncompressedFastaPath: string,
  options: {
    migrateUncompressedFasta?: PrepareIndexedGenomeSessionInput['migrateUncompressedFasta'];
    indexerBinary?: string;
  }
): Promise<IndexedGenomeManifest | null> {
  const migrate = options.migrateUncompressedFasta ?? migrateUncompressedFastaBundle;
  try {
    if (await isInsidePreparedReferenceGeneration(uncompressedFastaPath)) {
      return manifest;
    }
    if ((await stat(uncompressedFastaPath)).size > MAX_OPPORTUNISTIC_BGZF_MIGRATE_BYTES) {
      return manifest;
    }
    const migrated = await migrate({
      uncompressedFastaPath,
      indexerBinary: options.indexerBinary,
    });
    return {
      ...manifest,
      fastaPath: migrated.product.fastaPath,
      faiPath: migrated.product.faiPath,
      gziPath: migrated.product.gziPath,
    };
  } catch {
    if (await exists(uncompressedFastaPath)) return manifest;
    return null;
  }
}

function isGzipFastaPath(path: string): boolean {
  const lower = path.toLowerCase();
  return lower.endsWith('.fa.gz') || lower.endsWith('.fasta.gz') || lower.endsWith('.fna.gz');
}

async function completeIndexedGenomeManifest(
  manifest: IndexedGenomeManifest,
  options: {
    sourceExt?: string;
    featureCount?: number;
    migrateUncompressedFasta?: PrepareIndexedGenomeSessionInput['migrateUncompressedFasta'];
    indexerBinary?: string;
    requireExistingBgzf?: boolean;
  } = {}
): Promise<IndexedGenomeManifest | null> {
  const sequenceManifest = options.requireExistingBgzf
    ? manifest
    : await resolveIndexedGenomeSequenceManifest(manifest, options);
  if (!sequenceManifest) return null;
  manifest = sequenceManifest;
  const hasFasta = await exists(manifest.fastaPath);
  const hasFai = await exists(manifest.faiPath);
  if (!hasFasta || !hasFai) return null;
  const gziPath =
    manifest.gziPath ?? (isGzipFastaPath(manifest.fastaPath) ? `${manifest.fastaPath}.gzi` : null);
  if (gziPath && !(await exists(gziPath))) return null;
  if (gziPath) manifest = { ...manifest, gziPath };

  if (options.featureCount === 0) {
    return { ...manifest, gffPath: null, tbiPath: null };
  }

  const expectsAnnotations =
    Boolean(manifest.gffPath || manifest.tbiPath) ||
    isAnnotationBearingExtension(options.sourceExt);
  if (!expectsAnnotations) {
    return { ...manifest, gffPath: null, tbiPath: null };
  }

  if (!manifest.gffPath || !manifest.tbiPath) return null;

  const hasGff = await exists(manifest.gffPath);
  const hasTbi = await exists(manifest.tbiPath);

  if (!hasGff || !hasTbi) return null;
  return {
    ...manifest,
    gffPath: manifest.gffPath,
    tbiPath: manifest.tbiPath,
  };
}

async function readPersistedMetadata(
  path: string,
  readText?: (path: string, limit: number) => Promise<string>
): Promise<PersistedIndexMetadata | null> {
  try {
    const text = readText ? await readText(path, 1024 * 1024) : await readFile(path, 'utf8');
    const parsed = JSON.parse(text) as Partial<PersistedIndexMetadata> | null;
    if (
      typeof parsed?.length !== 'number' ||
      typeof parsed.circular !== 'boolean' ||
      typeof parsed.chrom !== 'string' ||
      typeof parsed.sourcePath !== 'string' ||
      typeof parsed.sourceExt !== 'string' ||
      typeof parsed.indexedAt !== 'number'
    ) {
      return null;
    }
    return {
      length: parsed.length,
      circular: parsed.circular,
      ...(typeof parsed.featureCount === 'number' ? { featureCount: parsed.featureCount } : {}),
      ...(Array.isArray(parsed.annotationTypes) &&
      parsed.annotationTypes.every((value) => typeof value === 'string')
        ? { annotationTypes: parsed.annotationTypes }
        : {}),
      ...(typeof parsed.annotationRasterReady === 'boolean'
        ? { annotationRasterReady: parsed.annotationRasterReady }
        : {}),
      chrom: parsed.chrom,
      sourcePath: parsed.sourcePath,
      ...(typeof parsed.sourceSizeBytes === 'number'
        ? { sourceSizeBytes: parsed.sourceSizeBytes }
        : {}),
      ...(typeof parsed.sourceMtimeMs === 'number' ? { sourceMtimeMs: parsed.sourceMtimeMs } : {}),
      ...(typeof parsed.sourceCtimeMs === 'number' ? { sourceCtimeMs: parsed.sourceCtimeMs } : {}),
      sourceExt: parsed.sourceExt,
      indexedAt: parsed.indexedAt,
      annotationIndex: parsed.annotationIndex === 'csi' ? 'csi' : undefined,
      generation: typeof parsed.generation === 'string' ? parsed.generation : undefined,
      productsSha256: typeof parsed.productsSha256 === 'string' ? parsed.productsSha256 : undefined,
      ...(typeof parsed.schemaVersion === 'number' ? { schemaVersion: parsed.schemaVersion } : {}),
    };
  } catch (error) {
    if (readText && !(error instanceof SyntaxError)) {
      const { code } = documentReadError(error);
      if (code !== 'missing' && code !== 'missing-asset') throw error;
    }
    return null;
  }
}

async function writePersistedMetadata(
  path: string,
  metadata: PersistedIndexMetadata
): Promise<void> {
  if (metadata.productsSha256) {
    const temporary = path + '.' + randomUUID();
    try {
      await writeFile(temporary, JSON.stringify(metadata, null, 2), {
        flag: 'wx',
        mode: 0o600,
        flush: true,
      });
      await rename(temporary, path);
      await syncDirectory(dirname(path));
    } finally {
      await rm(temporary, { force: true });
    }
    return;
  }
  try {
    await writeFile(path, JSON.stringify(metadata, null, 2), 'utf8');
  } catch {}
}

async function isInsidePreparedReferenceGeneration(startPath: string): Promise<boolean> {
  let directory = dirname(startPath);
  const seen = new Set<string>();
  while (!seen.has(directory)) {
    seen.add(directory);
    if (await exists(join(directory, PREPARED_REFERENCE_DEFINITION_FILE))) return true;
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  return false;
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
