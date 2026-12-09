import type { TrackViewCommand } from '@waypoint/domain-services';
import { describe, expect, it, vi } from 'vitest';
import { sequenceDataLayerIndexedTargetId } from '../shared/sequence-data-layer-indexed-target';
import { trackViewCommandResultSchema } from '../shared/track-view-commands';
import { TrackViewCommands } from './track-view-commands';
import type { PreparedReferenceAssemblyEntryV1 } from '../shared/reference-assets-ipc';
import {
  validateTrackViewDocument,
  type SavedTrackView,
  type SaveTrackViewRequest,
} from '../shared/track-view';

const reference = {
  id: 'test-assembly',
  name: 'Test reference',
  organism: 'Synthetic',
  description: '',
  assetCacheKey: 'test-assembly',
  members: [
    { chrom: 'chr1', lengthBp: 1000 },
    { chrom: 'chr2', lengthBp: 2000 },
  ],
} as PreparedReferenceAssemblyEntryV1;

function fixture(references: readonly PreparedReferenceAssemblyEntryV1[] = [reference]) {
  const files = new Map<string, SavedTrackView>();
  const save = vi.fn(async (input: SaveTrackViewRequest): Promise<SavedTrackView> => {
    const document = validateTrackViewDocument(input.document);
    if (files.has(document.id)) throw new Error('File exists');
    const saved = { document, ...input.destination!, revision: 'a'.repeat(64) };
    files.set(saved.document.id, saved);
    return saved;
  });
  const admit = vi.fn(async () => {
    throw new Error('Invalid signal source');
  });
  const assertWritable = vi.fn(async () => undefined);
  const commands = new TrackViewCommands({
    library: {
      save,
      read: async (id: string) => {
        const saved = files.get(id) ?? [...files.values()].find((entry) => entry.path === id);
        if (!saved) throw Object.assign(new Error('Missing'), { code: 'ENOENT' });
        return saved;
      },
    },
    resolveProject: async (project) => {
      if (project !== '/project') throw new Error('PROJECT_NOT_FOUND');
      return project;
    },
    references: async () => references,
    reference: async (id) => {
      const found = references.find((entry) => entry.id === id);
      if (!found) throw new Error('REFERENCE_NOT_FOUND');
      return found;
    },
    admit,
    assertWritable,
  });
  return { commands, files, save, admit, assertWritable };
}

const request = {
  operation: 'create' as const,
  project: '/project',
  referenceId: reference.id,
  requestId: 'cold-create',
  name: 'Native comparison',
  path: 'comparison.dnaforge-track-view.json',
  viewport: { chrom: 'chr2', start0: 0, end0: 100 },
  tracks: [],
};

describe('native Track View commands without a reference tab', () => {
  it('discovers canonical data-layer targets only from supported prepared native members', async () => {
    const referenceIdentity = {
      sequenceIdentity: 'a'.repeat(64),
      annotationIdentity: 'b'.repeat(64),
    };
    const manifest = { fastaPath: '/owned/reference.fa', faiPath: '/owned/reference.fa.fai' };
    const prepared = {
      ...reference,
      referenceIdentity,
      members: [
        { chrom: 'chr1', lengthBp: 1000, manifest },
        { chrom: 'chr2', lengthBp: 2000 },
        { chrom: 'large', lengthBp: 6_000_001, manifest },
      ],
    };
    const stub = { ...reference, id: 'hosted-stub' };
    const { commands, admit, save } = fixture([
      prepared,
      stub,
      { ...reference, id: 'unprepared', referenceIdentity },
    ]);
    const result = await commands.run({ operation: 'references' });
    const expected = [
      {
        chrom: 'chr1',
        targetDocumentId: sequenceDataLayerIndexedTargetId({
          referenceId: prepared.id,
          chrom: 'chr1',
          ...referenceIdentity,
        }),
      },
    ];
    expect(result).toMatchObject({
      operation: 'references',
      references: [
        { sequenceDataLayerTargets: expected },
        { id: 'hosted-stub' },
        { id: 'unprepared' },
      ],
    });
    if (result.operation !== 'references') throw new Error('Unexpected reference result.');
    expect(result.references[1]).not.toHaveProperty('sequenceDataLayerTargets');
    expect(result.references[2]).not.toHaveProperty('sequenceDataLayerTargets');
    expect(trackViewCommandResultSchema.parse(result)).toEqual(result);
    expect(JSON.stringify(result)).not.toContain('/owned/');
    expect(admit).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it('creates a durable view with assembly-relative coordinates and inspectable identity', async () => {
    const { commands, save } = fixture();
    const result = await commands.run(request);
    expect(result).toMatchObject({ ok: true, referenceId: reference.id, name: request.name });
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedRevision: null,
        destination: {
          workspaceRoot: '/project',
          path: '/project/comparison.dnaforge-track-view.json',
        },
        document: expect.objectContaining({
          viewport: { start0: 1000, end0: 1100 },
          scope: { kind: 'chromosome', chrom: 'chr2' },
        }),
      })
    );
    const inspected = await commands.run({
      operation: 'inspect',
      project: '/project',
      path: result.path!,
    });
    expect(inspected).toMatchObject({ documentId: result.documentId, revision: result.revision });
  });

  it('reattaches an identical retry and refuses changed input without another write', async () => {
    const { commands, save } = fixture();
    const first = await commands.run(request);
    expect(await commands.run(request)).toEqual(first);
    await expect(commands.run({ ...request, name: 'Different' })).rejects.toThrow(
      /request|conflict/i
    );
    expect(save).toHaveBeenCalledTimes(1);
  });

  const invalidScopes: Array<Partial<Extract<TrackViewCommand, { operation: 'create' }>>> = [
    { path: '../outside.dnaforge-track-view.json' },
    { referenceId: 'missing' },
    { viewport: { chrom: 'chr2', start0: 0, end0: 2001 } },
    { viewport: { chrom: 'missing', start0: 0, end0: 20 } },
    { tracks: [{ source: { kind: 'path', path: '/outside/signal.bw' }, format: 'bigwig' }] },
  ];

  it.each(invalidScopes)('refuses invalid scope without publishing: %j', async (patch) => {
    const { commands, save } = fixture();
    await expect(commands.run({ ...request, ...patch })).rejects.toThrow();
    expect(save).not.toHaveBeenCalled();
  });

  it('refuses a readonly project before source admission or persistence', async () => {
    const { commands, assertWritable, admit, save } = fixture();
    assertWritable.mockRejectedValue(new Error('PROJECT_NOT_WRITABLE'));
    await expect(commands.run(request)).rejects.toThrow('PROJECT_NOT_WRITABLE');
    expect(admit).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it('does not publish a partial document when source admission fails', async () => {
    const { commands, save } = fixture();
    await expect(
      commands.run({
        ...request,
        tracks: [
          { source: { kind: 'url', url: 'https://example.test/signal.bw' }, format: 'bigwig' },
        ],
      })
    ).rejects.toThrow('Invalid signal source');
    expect(save).not.toHaveBeenCalled();
  });

  it('reports cataloged local preparation status, contig naming style, and aliases without exposing private paths', async () => {
    const preparedWithAliases = {
      ...reference,
      id: 'grch38',
      name: 'GRCh38 (human)',
      organism: 'Homo sapiens',
      assembly: 'GRCh38',
      portableView: {
        generationRoot: '/owned/grch38',
        bundleFingerprint: 'c'.repeat(64),
        trackTypes: ['gene', 'mRNA'],
      },
      members: [
        {
          chrom: 'chr1',
          lengthBp: 248_956_422,
          aliases: { ensembl: '1', refseq: 'NC_000001.11' },
          manifest: {
            fastaPath: '/owned/chr1.fa',
            faiPath: '/owned/chr1.fa.fai',
            gffPath: '/owned/chr1.gff3.gz',
          },
        },
        {
          chrom: 'chr2',
          lengthBp: 242_193_529,
          aliases: { ensembl: '2', refseq: 'NC_000002.12' },
          manifest: {
            fastaPath: '/owned/chr2.fa',
            faiPath: '/owned/chr2.fa.fai',
          },
        },
      ],
    } as PreparedReferenceAssemblyEntryV1;
    const hostedOnly = {
      ...reference,
      id: 'mm39',
      name: 'GRCm39 (mouse)',
      organism: 'Mus musculus',
    };
    const { commands } = fixture([preparedWithAliases, hostedOnly]);
    const result = await commands.run({ operation: 'references' });
    expect(result.operation).toBe('references');
    if (result.operation !== 'references') throw new Error('Unexpected result');
    expect(result.references[0]).toMatchObject({
      id: 'grch38',
      assembly: 'GRCh38',
      preparedLocally: true,
      hasAnnotations: true,
      contigNaming: 'ucsc',
      chromosomes: [
        { chrom: 'chr1', length: 248_956_422, aliases: { ensembl: '1', refseq: 'NC_000001.11' } },
        { chrom: 'chr2', length: 242_193_529, aliases: { ensembl: '2', refseq: 'NC_000002.12' } },
      ],
    });
    expect(result.references[1]).toMatchObject({
      id: 'mm39',
      preparedLocally: false,
      hasAnnotations: false,
      contigNaming: 'ucsc',
    });
    expect(trackViewCommandResultSchema.parse(result)).toEqual(result);
    expect(JSON.stringify(result)).not.toContain('/owned/');
  });

  it('creates a durable Track View with styled local BAM read pileup tracks and RefSeq gene visibility', async () => {
    const refWithGenes = {
      ...reference,
      portableView: {
        generationRoot: '/owned/test-assembly',
        bundleFingerprint: 'd'.repeat(64),
        trackTypes: ['gene', 'mRNA'],
      },
    } as PreparedReferenceAssemblyEntryV1;
    const { commands, admit, save } = fixture([refWithGenes]);
    admit.mockImplementation(async (input) => {
      if (input.source.kind !== 'path') throw new Error('Expected local path');
      const bamPath = input.source.path;
      const indexPath = `${bamPath}.bai`;
      return {
        admissionVersion: 2,
        admittedAt: '2026-12-08T00:00:00.000Z',
        request: {
          contract: 'dnaforge.track-admission-request.v1',
          assemblyId: reference.id,
          source: { kind: 'local-file', path: bamPath },
          index: { kind: 'local-file', path: indexPath },
          formatId: 'bam',
          scientificKind: 'reads',
          label: input.label,
          ingress: { kind: 'automation' },
        },
        uri: `file://${bamPath}`,
        formatId: 'bam',
        input: { kind: 'path', path: bamPath },
        index: { kind: 'path', path: indexPath },
        recommendedTypes: ['pileup'],
        fingerprint: 'sha256:' + 'e'.repeat(64),
        readerKind: 'bam',
        scientificKind: 'reads',
        assemblyId: reference.id,
        referenceReceipt: {
          assemblyId: reference.id,
          referenceSignature: 'sha256:' + '1'.repeat(64),
          sourceSignature: 'sha256:' + '2'.repeat(64),
          contigMap: { chr1: 'chr1', chr2: 'chr2' },
          checkedContigs: 2,
          status: 'compatible',
          checkedAt: '2026-12-08T00:00:00.000Z',
        },
        provenance: { provider: 'local-file', sourceKind: 'local-file', label: input.label },
        alignedReadIndexState: 'present',
      };
    });

    const created = await commands.run({
      ...request,
      requestId: 'bam-pileup-create',
      tracks: [
        {
          source: { kind: 'path', path: 'bams/WT_Rep1.bam' },
          format: 'bam',
          label: 'WT_Rep1 (Control)',
          color: '#3b82f6',
          heightPx: 112,
          rowHeightPx: 3,
          maxRows: 30,
        },
        {
          source: { kind: 'path', path: 'bams/KO_Rep1.bam' },
          format: 'bam',
          label: 'KO_Rep1 (TCR-KO)',
          color: '#ef4444',
          heightPx: 112,
          rowHeightPx: 3,
          maxRows: 30,
        },
      ],
    });
    expect(created.operation).toBe('create');
    if (created.operation !== 'create') throw new Error('Unexpected result');
    expect(created.tracks).toHaveLength(2);
    expect(created.tracks[0]).toMatchObject({
      label: 'WT_Rep1 (Control)',
      color: '#3b82f6',
      heightPx: 112,
      family: 'reads',
    });
    expect(created.tracks[1]).toMatchObject({
      label: 'KO_Rep1 (TCR-KO)',
      color: '#ef4444',
      heightPx: 112,
      family: 'reads',
    });
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        document: expect.objectContaining({
          bamTracks: expect.arrayContaining([
            expect.objectContaining({
              label: 'WT_Rep1 (Control)',
              color: 0x3b82f6,
              trackPx: 112,
              laneHeightPx: 3,
              maxLanes: 30,
            }),
            expect.objectContaining({
              label: 'KO_Rep1 (TCR-KO)',
              color: 0xef4444,
              trackPx: 112,
            }),
          ]),
        }),
      })
    );
    expect(trackViewCommandResultSchema.parse(created)).toEqual(created);
  });

  it('creates composite differential signal views with zero-centered balance defaults and collapsed raw reads', async () => {
    const { commands, admit, save } = fixture([reference]);
    admit.mockImplementation(async (input) => {
      if (input.format === 'bam') {
        const bamPath = input.source.kind === 'path' ? input.source.path : '/workspace/project/sample.bam';
        const indexPath = `${bamPath}.bai`;
        return {
          admissionVersion: 2,
          admittedAt: '2026-12-08T00:00:00.000Z',
          request: {
            contract: 'dnaforge.track-admission-request.v1',
            assemblyId: reference.id,
            source: { kind: 'local-file', path: bamPath },
            index: { kind: 'local-file', path: indexPath },
            formatId: 'bam',
            scientificKind: 'reads',
            label: input.label,
            ingress: { kind: 'automation' },
          },
          uri: `file://${bamPath}`,
          formatId: 'bam',
          input: { kind: 'path', path: bamPath },
          index: { kind: 'path', path: indexPath },
          recommendedTypes: ['pileup'],
          fingerprint: 'sha256:' + 'e'.repeat(64),
          readerKind: 'bam',
          scientificKind: 'reads',
          assemblyId: reference.id,
          referenceReceipt: {
            assemblyId: reference.id,
            referenceSignature: 'sha256:' + '1'.repeat(64),
            sourceSignature: 'sha256:' + '2'.repeat(64),
            contigMap: { chr1: 'chr1', chr2: 'chr2' },
            checkedContigs: 2,
            status: 'compatible',
            checkedAt: '2026-12-08T00:00:00.000Z',
          },
          provenance: { provider: 'local-file', sourceKind: 'local-file', label: input.label },
          alignedReadIndexState: 'present',
        };
      }
      const bwPath = input.source.kind === 'path' ? input.source.path : '/workspace/project/signal.bw';
      return {
        admissionVersion: 1,
        uri: `file://${bwPath}`,
        formatId: 'bigwig',
        input: { kind: 'path', path: bwPath },
        recommendedTypes: ['quantitative'],
        fingerprint: 'sha256:' + 'c'.repeat(64),
        readerKind: 'bbi',
        scientificKind: 'quantitative',
        assemblyId: reference.id,
        referenceReceipt: {
          assemblyId: reference.id,
          referenceSignature: 'sha256:' + '1'.repeat(64),
          sourceSignature: 'sha256:' + '2'.repeat(64),
          contigMap: { chr1: 'chr1', chr2: 'chr2' },
          checkedContigs: 2,
          status: 'compatible',
          checkedAt: '2026-12-08T00:00:00.000Z',
        },
        provenance: { provider: 'local-file', sourceKind: 'local-file', label: input.label },
      };
    });

    const created = await commands.run({
      ...request,
      requestId: 'diff-signal-create',
      tracks: [
        {
          source: { kind: 'path', path: 'signals/KO_vs_WT_DESeq2_log2FC.bw' },
          format: 'bigwig',
          label: 'KO vs WT · DESeq2 log2FC',
        },
        {
          source: { kind: 'path', path: 'bams/WT_Rep1.bam' },
          format: 'bam',
          label: 'WT_Rep1',
          color: '#2166ac',
        },
        {
          source: { kind: 'path', path: 'bams/KO_Rep1.bam' },
          format: 'bam',
          label: 'KO_Rep1',
          color: '#b2182b',
        },
      ],
      differentialViews: [
        {
          id: 'ko-vs-wt-deseq',
          label: 'KO vs WT DESeq2',
          signalTrackIndex: 0,
          metric: 'log2FoldChange',
          conditionA: { label: 'WT', color: '#2166ac', sampleTrackIndices: [1] },
          conditionB: { label: 'KO', color: '#b2182b', sampleTrackIndices: [2] },
        },
      ],
    });
    expect(created.operation).toBe('create');
    if (created.operation !== 'create') throw new Error('Unexpected result');
    expect(created.tracks[0].visible).toBe(true);
    expect(created.tracks[1].visible).toBe(false);
    expect(created.tracks[2].visible).toBe(false);
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        document: expect.objectContaining({
          dataTracks: [
            expect.objectContaining({
              visible: true,
              quantitativePresentation: expect.objectContaining({
                palette: 'balance',
                colorByValue: true,
                zeroBaseline: true,
                scale: expect.objectContaining({ mode: 'symmetric-zero' }),
              }),
            }),
          ],
          bamTracks: [
            expect.objectContaining({ label: 'WT_Rep1', visible: false }),
            expect.objectContaining({ label: 'KO_Rep1', visible: false }),
          ],
          differentialSignalViews: [
            expect.objectContaining({
              contract: 'dnaforge.differential-signal-view.v1',
              id: 'ko-vs-wt-deseq',
              rawReadsExpanded: false,
            }),
          ],
        }),
      })
    );
  });
});
