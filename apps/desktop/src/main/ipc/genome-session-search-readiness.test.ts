import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import type {
  AssemblyReferenceAssetGenerationV1,
  GenomeOpenSource,
  IndexedGenomeManifest,
  IndexedGenomeTabState,
} from '../../shared/indexed-genome';
import {
  assertGenomeOpenIntent,
  prepareGenomeSessionSearchReadiness,
} from './genome-session-search-readiness';

const MANIFEST: IndexedGenomeManifest = {
  chrom: 'chr11',
  fastaPath: '/workspace/index/chr11.fa',
  faiPath: '/workspace/index/chr11.fa.fai',
  gffPath: '/workspace/index/chr11.gff3.gz',
  tbiPath: '/workspace/index/chr11.gff3.gz.tbi',
  length: 135_086_622,
  circular: false,
};

const TAB_STATE: IndexedGenomeTabState = {
  sourcePath: MANIFEST.gffPath!,
  sourceExt: 'gff3.gz',
  chrom: MANIFEST.chrom,
  manifest: MANIFEST,
  metadata: { length: MANIFEST.length!, circular: false },
};

const ASSET_GENERATION: AssemblyReferenceAssetGenerationV1 = {
  contract: 'assembly-reference-asset-generation.v1',
  sourceFingerprint: 'a'.repeat(24),
  inventoryFingerprint: 'b'.repeat(64),
  themeMode: 'light',
};
const REFERENCE_ASSET_CACHE_ROOT = '/reference-assets';
const SEARCH_METADATA = { annotationFeatureCount: 42_731 } as const;

function standaloneSource(): GenomeOpenSource {
  return {
    sourcePath: MANIFEST.gffPath!,
    workspaceRoot: '/workspace',
    chrom: MANIFEST.chrom,
    manifest: MANIFEST,
    intent: { kind: 'reference-single' },
  };
}

describe('main genome-session search readiness', () => {
  it('keeps a standalone user reference non-ready until ingestion ensures both search indexes', async () => {
    let release!: (value: typeof SEARCH_METADATA) => void;
    const verification = new Promise<typeof SEARCH_METADATA>((resolve) => {
      release = resolve;
    });
    const ensureImportedReferenceSearchIndexes = vi.fn(() => verification);
    const verifyPreparedReferenceSearchIndexes = vi.fn();
    const verifyReferenceAssetGeneration = vi.fn(async () => undefined);
    let settled = false;
    const pending = prepareGenomeSessionSearchReadiness({
      source: standaloneSource(),
      preparedTabState: TAB_STATE,
      referenceAssetCacheRoot: REFERENCE_ASSET_CACHE_ROOT,
      deps: {
        ensureImportedReferenceSearchIndexes,
        verifyPreparedReferenceSearchIndexes,
        verifyReferenceAssetGeneration,
      },
    }).finally(() => {
      settled = true;
    });

    await Promise.resolve();
    expect(settled).toBe(false);
    release(SEARCH_METADATA);

    const readiness = await pending;
    expect(readiness.status).toBe('ready');
    if (readiness.status !== 'ready') throw new Error('Expected ready search source');
    expect(readiness.annotationFeatureCount).toBe(42_731);
    expect(readiness.source.chromosomes).toEqual([
      {
        chrom: MANIFEST.chrom,
        sourcePath: MANIFEST.gffPath,
        manifest: MANIFEST,
        length: MANIFEST.length,
      },
    ]);
    expect(ensureImportedReferenceSearchIndexes).toHaveBeenCalledOnce();
    expect(verifyPreparedReferenceSearchIndexes).not.toHaveBeenCalled();
    expect(verifyReferenceAssetGeneration).not.toHaveBeenCalled();
  });

  it('binds a first standalone open to the manifest produced during preparation', async () => {
    const source = standaloneSource();
    delete source.manifest;
    source.sourcePath = '/workspace/chr11.gbff';
    const ensureImportedReferenceSearchIndexes = vi.fn(async () => SEARCH_METADATA);

    await expect(
      prepareGenomeSessionSearchReadiness({
        source,
        preparedTabState: TAB_STATE,
        referenceAssetCacheRoot: REFERENCE_ASSET_CACHE_ROOT,
        deps: {
          ensureImportedReferenceSearchIndexes,
          verifyPreparedReferenceSearchIndexes: vi.fn(),
          verifyReferenceAssetGeneration: vi.fn(async () => undefined),
        },
      })
    ).resolves.toMatchObject({
      status: 'ready',
      source: { chromosomes: [{ manifest: MANIFEST }] },
    });
    expect(ensureImportedReferenceSearchIndexes).toHaveBeenCalledOnce();
  });

  it('rejects a standalone reference when ingestion-time search preparation fails', async () => {
    await expect(
      prepareGenomeSessionSearchReadiness({
        source: standaloneSource(),
        preparedTabState: TAB_STATE,
        referenceAssetCacheRoot: REFERENCE_ASSET_CACHE_ROOT,
        deps: {
          ensureImportedReferenceSearchIndexes: vi.fn(async () => {
            throw new Error('protein index verification failed');
          }),
          verifyPreparedReferenceSearchIndexes: vi.fn(),
          verifyReferenceAssetGeneration: vi.fn(async () => undefined),
        },
      })
    ).rejects.toThrow('protein index verification failed');
  });

  it('never invokes a search writer for a relabeled source canonically inside the prepared cache', async () => {
    const temporaryRoot = await mkdtemp(join(tmpdir(), 'dnaforge-reference-search-ownership-'));
    try {
      const referenceAssetCacheRoot = join(temporaryRoot, 'reference-assets');
      const preparedWorkspace = join(referenceAssetCacheRoot, 'grch38');
      const rendererAlias = join(temporaryRoot, 'renderer-declared-workspace');
      await mkdir(preparedWorkspace, { recursive: true });
      await symlink(
        preparedWorkspace,
        rendererAlias,
        process.platform === 'win32' ? 'junction' : 'dir'
      );
      const manifest: IndexedGenomeManifest = {
        chrom: 'chr11',
        fastaPath: join(rendererAlias, 'prepared', 'chr11.fa'),
        faiPath: join(rendererAlias, 'prepared', 'chr11.fa.fai'),
        gffPath: join(rendererAlias, 'prepared', 'chr11.gff3.gz'),
        tbiPath: join(rendererAlias, 'prepared', 'chr11.gff3.gz.tbi'),
        length: MANIFEST.length,
      };
      const source: GenomeOpenSource = {
        sourcePath: manifest.gffPath!,
        workspaceRoot: rendererAlias,
        chrom: manifest.chrom,
        manifest,
        intent: { kind: 'reference-single' },
      };
      const ensureImportedReferenceSearchIndexes = vi.fn();
      const verifyPreparedReferenceSearchIndexes = vi.fn();
      const verifyReferenceAssetGeneration = vi.fn();

      await expect(
        prepareGenomeSessionSearchReadiness({
          source,
          preparedTabState: {
            ...TAB_STATE,
            sourcePath: manifest.gffPath!,
            chrom: manifest.chrom,
            manifest,
          },
          referenceAssetCacheRoot,
          deps: {
            ensureImportedReferenceSearchIndexes,
            verifyPreparedReferenceSearchIndexes,
            verifyReferenceAssetGeneration,
          },
        })
      ).rejects.toThrow(
        'Prepared reference cache requires exact reference-assembly generation authority.'
      );
      expect(ensureImportedReferenceSearchIndexes).not.toHaveBeenCalled();
      expect(verifyPreparedReferenceSearchIndexes).not.toHaveBeenCalled();
      expect(verifyReferenceAssetGeneration).not.toHaveBeenCalled();
    } finally {
      await rm(temporaryRoot, { recursive: true, force: true });
    }
  });

  it('keeps a prepared assembly read-only by verifying rather than ensuring search indexes', async () => {
    const exactReadiness = await prepareGenomeSessionSearchReadiness({
      source: standaloneSource(),
      preparedTabState: TAB_STATE,
      referenceAssetCacheRoot: REFERENCE_ASSET_CACHE_ROOT,
      deps: {
        ensureImportedReferenceSearchIndexes: vi.fn(async () => SEARCH_METADATA),
        verifyPreparedReferenceSearchIndexes: vi.fn(),
        verifyReferenceAssetGeneration: vi.fn(),
      },
    });
    expect(exactReadiness.status).toBe('ready');
    if (exactReadiness.status !== 'ready') throw new Error('Expected ready search source');
    const exact = exactReadiness.source;

    const ensureImportedReferenceSearchIndexes = vi.fn();
    const verifyPreparedReferenceSearchIndexes = vi.fn(async () => SEARCH_METADATA);
    const verifyReferenceAssetGeneration = vi.fn(async () => undefined);
    const source: GenomeOpenSource = {
      ...standaloneSource(),
      intent: {
        kind: 'reference-assembly',
        searchSource: exact,
        annotationProductsReadiness: 'ready',
        searchReadiness: 'ready',
        assetGeneration: ASSET_GENERATION,
      },
    };

    await expect(
      prepareGenomeSessionSearchReadiness({
        source,
        preparedTabState: TAB_STATE,
        referenceAssetCacheRoot: '/workspace',
        deps: {
          ensureImportedReferenceSearchIndexes,
          verifyPreparedReferenceSearchIndexes,
          verifyReferenceAssetGeneration,
        },
      })
    ).resolves.toEqual({
      status: 'ready',
      source: exact,
      annotationFeatureCount: 42_731,
    });
    expect(verifyReferenceAssetGeneration).toHaveBeenCalledWith(exact, ASSET_GENERATION, {
      signal: undefined,
    });
    expect(verifyPreparedReferenceSearchIndexes).toHaveBeenCalledWith(exact, {
      signal: undefined,
    });
    expect(ensureImportedReferenceSearchIndexes).not.toHaveBeenCalled();
  });

  it('propagates session cancellation through prepared-reference search admission', async () => {
    const exactReadiness = await prepareGenomeSessionSearchReadiness({
      source: standaloneSource(),
      preparedTabState: TAB_STATE,
      referenceAssetCacheRoot: REFERENCE_ASSET_CACHE_ROOT,
      deps: {
        ensureImportedReferenceSearchIndexes: vi.fn(async () => SEARCH_METADATA),
        verifyPreparedReferenceSearchIndexes: vi.fn(),
        verifyReferenceAssetGeneration: vi.fn(async () => undefined),
      },
    });
    if (exactReadiness.status !== 'ready') throw new Error('Expected ready search source');
    const controller = new AbortController();
    let observedSignal: AbortSignal | undefined;
    const verifyPreparedReferenceSearchIndexes = vi.fn(
      async (_source: unknown, options?: { signal?: AbortSignal }) => {
        observedSignal = options?.signal;
        return new Promise<typeof SEARCH_METADATA>((_resolve, reject) => {
          options?.signal?.addEventListener(
            'abort',
            () => reject(options.signal?.reason ?? new Error('cancelled')),
            { once: true }
          );
        });
      }
    );
    const pending = prepareGenomeSessionSearchReadiness({
      source: {
        ...standaloneSource(),
        intent: {
          kind: 'reference-assembly',
          searchSource: exactReadiness.source,
          annotationProductsReadiness: 'ready',
          searchReadiness: 'ready',
          assetGeneration: ASSET_GENERATION,
        },
      },
      referenceAssetCacheRoot: '/workspace',
      deps: {
        ensureImportedReferenceSearchIndexes: vi.fn(),
        verifyPreparedReferenceSearchIndexes,
        verifyReferenceAssetGeneration: vi.fn(async () => undefined),
      },
      signal: controller.signal,
    });
    await vi.waitFor(() => expect(verifyPreparedReferenceSearchIndexes).toHaveBeenCalledOnce());

    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(observedSignal).toBe(controller.signal);
  });

  it('admits a reference assembly with search pending without invoking search verification', async () => {
    const ensureImportedReferenceSearchIndexes = vi.fn();
    const verifyPreparedReferenceSearchIndexes = vi.fn();
    const verifyReferenceAssetGeneration = vi.fn();
    const source: GenomeOpenSource = {
      ...standaloneSource(),
      intent: {
        kind: 'reference-assembly',
        annotationProductsReadiness: 'pending',
        searchReadiness: 'pending',
      },
    };

    await expect(
      prepareGenomeSessionSearchReadiness({
        source,
        preparedTabState: TAB_STATE,
        referenceAssetCacheRoot: REFERENCE_ASSET_CACHE_ROOT,
        deps: {
          ensureImportedReferenceSearchIndexes,
          verifyPreparedReferenceSearchIndexes,
          verifyReferenceAssetGeneration,
        },
      })
    ).resolves.toEqual({ status: 'pending' });
    expect(ensureImportedReferenceSearchIndexes).not.toHaveBeenCalled();
    expect(verifyPreparedReferenceSearchIndexes).not.toHaveBeenCalled();
    expect(verifyReferenceAssetGeneration).not.toHaveBeenCalled();
  });

  it('publishes sequence-only annotation search as not-applicable without invoking a writer', async () => {
    const sequenceManifest: IndexedGenomeManifest = {
      chrom: 'contig-1',
      fastaPath: '/workspace/index/contig-1.fa',
      faiPath: '/workspace/index/contig-1.fa.fai',
      gffPath: null,
      tbiPath: null,
      length: 12_345,
    };
    const ensureImportedReferenceSearchIndexes = vi.fn();
    const verifyPreparedReferenceSearchIndexes = vi.fn();
    const verifyReferenceAssetGeneration = vi.fn();

    await expect(
      prepareGenomeSessionSearchReadiness({
        source: {
          sourcePath: sequenceManifest.fastaPath,
          workspaceRoot: '/workspace',
          chrom: sequenceManifest.chrom,
          manifest: sequenceManifest,
          intent: {
            kind: 'reference-assembly',
            annotationProductsReadiness: 'not-applicable',
            searchReadiness: 'not-applicable',
          },
        },
        preparedTabState: {
          sourcePath: sequenceManifest.fastaPath,
          sourceExt: 'fa',
          chrom: sequenceManifest.chrom,
          manifest: sequenceManifest,
          metadata: { length: sequenceManifest.length!, circular: false },
        },
        referenceAssetCacheRoot: REFERENCE_ASSET_CACHE_ROOT,
        deps: {
          ensureImportedReferenceSearchIndexes,
          verifyPreparedReferenceSearchIndexes,
          verifyReferenceAssetGeneration,
        },
      })
    ).resolves.toEqual({ status: 'not-applicable' });
    expect(ensureImportedReferenceSearchIndexes).not.toHaveBeenCalled();
    expect(verifyPreparedReferenceSearchIndexes).not.toHaveBeenCalled();
    expect(verifyReferenceAssetGeneration).not.toHaveBeenCalled();
  });

  it('rejects not-applicable when the exact opened manifest contains annotations', () => {
    expect(() =>
      assertGenomeOpenIntent({
        ...standaloneSource(),
        intent: {
          kind: 'reference-assembly',
          annotationProductsReadiness: 'not-applicable',
          searchReadiness: 'not-applicable',
        },
      })
    ).toThrow('invalid annotation capability contract');
  });

  it.each([
    { gffPath: MANIFEST.gffPath, tbiPath: null },
    { gffPath: null, tbiPath: MANIFEST.tbiPath },
  ])('rejects a partial annotation source pair', ({ gffPath, tbiPath }) => {
    expect(() =>
      assertGenomeOpenIntent({
        ...standaloneSource(),
        sourcePath: gffPath ?? MANIFEST.fastaPath,
        manifest: {
          ...MANIFEST,
          gffPath,
          tbiPath,
        },
        intent: {
          kind: 'reference-assembly',
          annotationProductsReadiness: 'pending',
          searchReadiness: 'pending',
        },
      })
    ).toThrow('invalid annotation capability contract');
  });

  it('rejects a reference assembly that collapses absent annotation into mixed readiness', () => {
    expect(() =>
      assertGenomeOpenIntent({
        ...standaloneSource(),
        intent: {
          kind: 'reference-assembly',
          annotationProductsReadiness: 'not-applicable',
          searchReadiness: 'pending',
        },
      })
    ).toThrow('invalid product/search readiness contract');
  });

  it('lets only explicitly internal segment sessions skip user-reference search readiness', async () => {
    const ensureImportedReferenceSearchIndexes = vi.fn();
    const verifyPreparedReferenceSearchIndexes = vi.fn();
    const verifyReferenceAssetGeneration = vi.fn();
    const result = await prepareGenomeSessionSearchReadiness({
      source: {
        ...standaloneSource(),
        intent: { kind: 'internal-assembly-segment' },
      },
      preparedTabState: TAB_STATE,
      referenceAssetCacheRoot: REFERENCE_ASSET_CACHE_ROOT,
      deps: {
        ensureImportedReferenceSearchIndexes,
        verifyPreparedReferenceSearchIndexes,
        verifyReferenceAssetGeneration,
      },
    });
    expect(result).toEqual({ status: 'not-required' });
    expect(ensureImportedReferenceSearchIndexes).not.toHaveBeenCalled();
    expect(verifyPreparedReferenceSearchIndexes).not.toHaveBeenCalled();
    expect(verifyReferenceAssetGeneration).not.toHaveBeenCalled();
  });

  it('rejects an assembly intent whose authority is not bound to the opened exact manifest', async () => {
    const exactReadiness = await prepareGenomeSessionSearchReadiness({
      source: standaloneSource(),
      preparedTabState: TAB_STATE,
      referenceAssetCacheRoot: REFERENCE_ASSET_CACHE_ROOT,
      deps: {
        ensureImportedReferenceSearchIndexes: vi.fn(async () => SEARCH_METADATA),
        verifyPreparedReferenceSearchIndexes: vi.fn(),
        verifyReferenceAssetGeneration: vi.fn(async () => undefined),
      },
    });
    expect(exactReadiness.status).toBe('ready');
    if (exactReadiness.status !== 'ready') throw new Error('Expected ready search source');
    const exact = exactReadiness.source;
    const source: GenomeOpenSource = {
      ...standaloneSource(),
      manifest: { ...MANIFEST, fastaPath: '/workspace/other/chr11.fa' },
      intent: {
        kind: 'reference-assembly',
        searchSource: exact,
        annotationProductsReadiness: 'ready',
        searchReadiness: 'ready',
        assetGeneration: ASSET_GENERATION,
      },
    };
    expect(() => assertGenomeOpenIntent(source)).toThrow('opened exact manifest');
  });

  it('rejects an assembly intent that omits the opened chromosome manifest', async () => {
    const exactReadiness = await prepareGenomeSessionSearchReadiness({
      source: standaloneSource(),
      preparedTabState: TAB_STATE,
      referenceAssetCacheRoot: REFERENCE_ASSET_CACHE_ROOT,
      deps: {
        ensureImportedReferenceSearchIndexes: vi.fn(async () => SEARCH_METADATA),
        verifyPreparedReferenceSearchIndexes: vi.fn(),
        verifyReferenceAssetGeneration: vi.fn(async () => undefined),
      },
    });
    expect(exactReadiness.status).toBe('ready');
    if (exactReadiness.status !== 'ready') throw new Error('Expected ready search source');
    const exact = exactReadiness.source;
    const source: GenomeOpenSource = {
      sourcePath: MANIFEST.gffPath!,
      workspaceRoot: '/workspace',
      chrom: MANIFEST.chrom,
      intent: {
        kind: 'reference-assembly',
        searchSource: exact,
        annotationProductsReadiness: 'ready',
        searchReadiness: 'ready',
        assetGeneration: ASSET_GENERATION,
      },
    };

    expect(() => assertGenomeOpenIntent(source)).toThrow('exact opened chromosome manifest');
  });
});
