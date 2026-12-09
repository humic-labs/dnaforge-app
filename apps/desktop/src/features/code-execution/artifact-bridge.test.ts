// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ARTIFACT_BRIDGE_MESSAGE_TYPE,
  artifactBridgeStatusLabel,
  buildMolResidueSelection,
  dispatchArtifactBridgeAction,
  openTabBesidePlot,
  parseArtifactBridgeMessage,
} from './artifact-bridge';
import { useCanvasStore } from '../canvas/store';
import { normalizeTableBridgePath, useTableBridgeFilterStore } from './table-bridge-store';
import { SEQUENCE_DATA_LAYERS_CHANGED } from '../../shared/sequence-data-layer';

describe('artifact-bridge parser and validation', () => {
  it('parses valid focus-residue messages with optional fields', () => {
    expect(
      parseArtifactBridgeMessage({
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'focus-residue',
        residueNumber: 42,
      })
    ).toEqual({
      action: 'focus-residue',
      residueNumber: 42,
    });

    expect(
      parseArtifactBridgeMessage({
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'focus-residue',
        residueNumber: 100_000,
        chain: 'A1',
        structureViewId: 'view-1',
        requestId: 'req-42',
      })
    ).toEqual({
      action: 'focus-residue',
      residueNumber: 100_000,
      chain: 'A1',
      structureViewId: 'view-1',
      requestId: 'req-42',
    });
  });

  it('rejects invalid focus-residue shapes and out-of-range values', () => {
    const invalidPayloads = [
      null,
      undefined,
      'string',
      [],
      { type: 'wrong:type', action: 'focus-residue', residueNumber: 10 },
      { type: ARTIFACT_BRIDGE_MESSAGE_TYPE, action: 'exec-shell', command: 'rm -rf /' },
      { type: ARTIFACT_BRIDGE_MESSAGE_TYPE, action: 'focus-residue', residueNumber: 0 },
      { type: ARTIFACT_BRIDGE_MESSAGE_TYPE, action: 'focus-residue', residueNumber: -5 },
      { type: ARTIFACT_BRIDGE_MESSAGE_TYPE, action: 'focus-residue', residueNumber: 100_001 },
      { type: ARTIFACT_BRIDGE_MESSAGE_TYPE, action: 'focus-residue', residueNumber: 12.5 },
      { type: ARTIFACT_BRIDGE_MESSAGE_TYPE, action: 'focus-residue', residueNumber: Number.NaN },
      { type: ARTIFACT_BRIDGE_MESSAGE_TYPE, action: 'focus-residue', residueNumber: '42' },
      { type: ARTIFACT_BRIDGE_MESSAGE_TYPE, action: 'focus-residue', residueNumber: 10, chain: '' },
      {
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'focus-residue',
        residueNumber: 10,
        chain: 'A;drop',
      },
      {
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'focus-residue',
        residueNumber: 10,
        chain: 'A'.repeat(17),
      },
      {
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'focus-residue',
        residueNumber: 10,
        structureViewId: '   ',
      },
      {
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'focus-residue',
        residueNumber: 10,
        structureViewId: 'x'.repeat(129),
      },
      {
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'focus-residue',
        residueNumber: 10,
        requestId: 123,
      },
    ];

    for (const payload of invalidPayloads) {
      expect(parseArtifactBridgeMessage(payload)).toBeNull();
    }
  });

  it('parses valid navigate-genome messages and rejects malformed coordinates', () => {
    expect(
      parseArtifactBridgeMessage({
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'navigate-genome',
        chrom: '  chr11_alt.1:foo-bar  ',
        start0: 0,
        end0: 1_000_000_000,
        requestId: 'nav-1',
      })
    ).toEqual({
      action: 'navigate-genome',
      chrom: 'chr11_alt.1:foo-bar',
      start0: 0,
      end0: 1_000_000_000,
      requestId: 'nav-1',
    });

    const invalidPayloads = [
      {
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'navigate-genome',
        chrom: '',
        start0: 0,
        end0: 10,
      },
      {
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'navigate-genome',
        chrom: 'chr 1',
        start0: 0,
        end0: 10,
      },
      {
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'navigate-genome',
        chrom: 'c'.repeat(129),
        start0: 0,
        end0: 10,
      },
      {
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'navigate-genome',
        chrom: 'chr1',
        start0: -1,
        end0: 10,
      },
      {
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'navigate-genome',
        chrom: 'chr1',
        start0: 100,
        end0: 100,
      },
      {
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'navigate-genome',
        chrom: 'chr1',
        start0: 100,
        end0: 50,
      },
      {
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'navigate-genome',
        chrom: 'chr1',
        start0: 0,
        end0: 1_000_000_001,
      },
      {
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'navigate-genome',
        chrom: 'chr1',
        start0: 1.5,
        end0: 10,
      },
    ];

    for (const payload of invalidPayloads) {
      expect(parseArtifactBridgeMessage(payload)).toBeNull();
    }
  });

  it('parses safe workspace-relative open-file paths and rejects traversal or absolute paths', () => {
    expect(
      parseArtifactBridgeMessage({
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'open-file',
        relativePath: 'scripts/.dnaforge-outputs/dms_plot/summary.csv',
        requestId: 'open-1',
      })
    ).toEqual({
      action: 'open-file',
      relativePath: 'scripts/.dnaforge-outputs/dms_plot/summary.csv',
      requestId: 'open-1',
    });

    const unsafePaths = [
      '',
      '/etc/passwd',
      'a\\b.csv',
      '../secret.csv',
      'dir/../secret.csv',
      './file.csv',
      'dir/./file.csv',
      'dir//file.csv',
      'dir/',
      'dir/bad\u0000name.csv',
      'dir/bad\nname.csv',
      'C:secret.csv',
      'a'.repeat(1025),
    ];

    for (const relativePath of unsafePaths) {
      expect(
        parseArtifactBridgeMessage({
          type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
          action: 'open-file',
          relativePath,
        })
      ).toBeNull();
    }
  });

  it('builds Mol* residue selections with and without a chain', () => {
    expect(buildMolResidueSelection(42)).toBe('residue 42');
    expect(buildMolResidueSelection(42, 'A')).toBe('chain A and residue 42');
  });

  it('parses focus-residue with optional structurePath and rejects unsafe or non-structure paths', () => {
    expect(
      parseArtifactBridgeMessage({
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'focus-residue',
        residueNumber: 42,
        chain: 'A',
        structurePath: 'structures/1abc.cif',
        requestId: 'fr-1',
      })
    ).toEqual({
      action: 'focus-residue',
      residueNumber: 42,
      chain: 'A',
      structurePath: 'structures/1abc.cif',
      requestId: 'fr-1',
    });

    for (const structurePath of ['../outside.pdb', '/abs/model.pdb', 'data/scores.csv', '']) {
      expect(
        parseArtifactBridgeMessage({
          type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
          action: 'focus-residue',
          residueNumber: 42,
          structurePath,
        })
      ).toBeNull();
    }
  });

  it('parses navigate-sequence messages and rejects invalid intervals or traversal paths', () => {
    expect(
      parseArtifactBridgeMessage({
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'navigate-sequence',
        start0: 0,
        end0: 120,
      })
    ).toEqual({
      action: 'navigate-sequence',
      start0: 0,
      end0: 120,
    });

    expect(
      parseArtifactBridgeMessage({
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'navigate-sequence',
        relativePath: 'constructs/plasmid.gb',
        start0: 250,
        end0: 500,
        requestId: 'seq-1',
      })
    ).toEqual({
      action: 'navigate-sequence',
      relativePath: 'constructs/plasmid.gb',
      start0: 250,
      end0: 500,
      requestId: 'seq-1',
    });

    const invalid = [
      { type: ARTIFACT_BRIDGE_MESSAGE_TYPE, action: 'navigate-sequence', start0: -1, end0: 10 },
      { type: ARTIFACT_BRIDGE_MESSAGE_TYPE, action: 'navigate-sequence', start0: 10, end0: 10 },
      { type: ARTIFACT_BRIDGE_MESSAGE_TYPE, action: 'navigate-sequence', start0: 10, end0: 5 },
      {
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'navigate-sequence',
        start0: 0,
        end0: 1_000_000_001,
      },
      {
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'navigate-sequence',
        relativePath: '../escape.gb',
        start0: 0,
        end0: 50,
      },
    ];
    for (const payload of invalid) {
      expect(parseArtifactBridgeMessage(payload)).toBeNull();
    }
  });

  it('parses color-residues for painting and clearing and rejects invalid colors or oversized batches', () => {
    expect(
      parseArtifactBridgeMessage({
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'color-residues',
        colors: [
          { residueNumber: 12, chain: 'A', color: '#ff00aa' },
          { residueNumber: 24, color: '#00AAff' },
        ],
        structurePath: 'models/fold.pdb',
        label: 'DMS scores',
        requestId: 'col-1',
      })
    ).toEqual({
      action: 'color-residues',
      colors: [
        { residueNumber: 12, chain: 'A', color: '#ff00aa' },
        { residueNumber: 24, color: '#00AAff' },
      ],
      structurePath: 'models/fold.pdb',
      label: 'DMS scores',
      requestId: 'col-1',
    });

    expect(
      parseArtifactBridgeMessage({
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'color-residues',
        clear: true,
        structureViewId: 'view-1',
      })
    ).toEqual({
      action: 'color-residues',
      clear: true,
      structureViewId: 'view-1',
    });

    const tooMany = Array.from({ length: 5_001 }, (_, i) => ({
      residueNumber: i + 1,
      color: '#112233',
    }));
    const invalid = [
      { type: ARTIFACT_BRIDGE_MESSAGE_TYPE, action: 'color-residues' },
      { type: ARTIFACT_BRIDGE_MESSAGE_TYPE, action: 'color-residues', colors: [] },
      { type: ARTIFACT_BRIDGE_MESSAGE_TYPE, action: 'color-residues', colors: tooMany },
      {
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'color-residues',
        colors: [{ residueNumber: 1, color: '#fff' }],
      },
      {
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'color-residues',
        colors: [{ residueNumber: 1, color: 'red' }],
      },
      {
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'color-residues',
        colors: [{ residueNumber: 0, color: '#112233' }],
      },
      {
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'color-residues',
        colors: [{ residueNumber: 1, chain: 'bad;chain', color: '#112233' }],
      },
      {
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'color-residues',
        clear: true,
        colors: [{ residueNumber: 1, color: '#112233' }],
      },
      {
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'color-residues',
        clear: true,
        structurePath: '../bad.pdb',
      },
    ];
    for (const payload of invalid) {
      expect(parseArtifactBridgeMessage(payload)).toBeNull();
    }
  });

  it('parses apply-data-layer with layerId or layerPath and validates colorScale and paths', () => {
    const validId = `layer-${'a'.repeat(64)}`;
    const validPath = `.dnaforge/sequence-data-layers/${validId}.dnalayer.json`;
    const colorScale = {
      kind: 'continuous' as const,
      domain: [0, 10] as [number, number],
      colors: ['#2b6cb0', '#f6ad55'],
      missingColor: '#888888',
      transform: 'linear' as const,
    };

    expect(
      parseArtifactBridgeMessage({
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'apply-data-layer',
        layerId: validId,
        layerPath: validPath,
        targetPath: 'sequences/plasmid.gb',
        trackViewPath: 'views/chr6.dnaforge-track-view.json',
        visible: true,
        annotationColors: true,
        signalVisible: false,
        sampleId: 'log2fc',
        colorScale,
        requestId: 'dl-1',
      })
    ).toEqual({
      action: 'apply-data-layer',
      layerId: validId,
      layerPath: validPath,
      targetPath: 'sequences/plasmid.gb',
      trackViewPath: 'views/chr6.dnaforge-track-view.json',
      visible: true,
      annotationColors: true,
      signalVisible: false,
      sampleId: 'log2fc',
      colorScale,
      requestId: 'dl-1',
    });

    const otherId = `layer-${'b'.repeat(64)}`;
    const invalid = [
      { type: ARTIFACT_BRIDGE_MESSAGE_TYPE, action: 'apply-data-layer' },
      { type: ARTIFACT_BRIDGE_MESSAGE_TYPE, action: 'apply-data-layer', layerId: 'not-a-layer' },
      {
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'apply-data-layer',
        layerPath: `.dnaforge/sequence-data-layers/${validId}.json`,
      },
      {
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'apply-data-layer',
        layerPath: `../${validId}.dnalayer.json`,
      },
      {
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'apply-data-layer',
        layerId: otherId,
        layerPath: validPath,
      },
      {
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'apply-data-layer',
        layerId: validId,
        trackViewPath: 'views/not-a-track-view.json',
      },
      {
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'apply-data-layer',
        layerId: validId,
        targetPath: '../outside.gb',
      },
      {
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'apply-data-layer',
        layerId: validId,
        colorScale: {
          kind: 'continuous',
          domain: [10, 0],
          colors: ['#000000', '#ffffff'],
          missingColor: '#888888',
          transform: 'linear',
        },
      },
    ];
    for (const payload of invalid) {
      expect(parseArtifactBridgeMessage(payload)).toBeNull();
    }
  });

  it('parses select-table-rows and rejects unbounded values, missing filter criteria, or traversal paths', () => {
    expect(
      parseArtifactBridgeMessage({
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'select-table-rows',
        relativePath: 'results/deseq2.csv',
        filterColumn: 'gene',
        values: ['TP53', 'BRCA1'],
        searchQuery: 'chr17',
        label: 'Cluster 1',
        requestId: 'tbl-1',
      })
    ).toEqual({
      action: 'select-table-rows',
      relativePath: 'results/deseq2.csv',
      filterColumn: 'gene',
      values: ['TP53', 'BRCA1'],
      searchQuery: 'chr17',
      label: 'Cluster 1',
      requestId: 'tbl-1',
    });

    expect(
      parseArtifactBridgeMessage({
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'select-table-rows',
        relativePath: 'results/deseq2.csv',
        clear: true,
      })
    ).toEqual({
      action: 'select-table-rows',
      relativePath: 'results/deseq2.csv',
      clear: true,
    });

    const invalid = [
      {
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'select-table-rows',
        relativePath: 'results/deseq2.csv',
      },
      {
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'select-table-rows',
        relativePath: '../escape.csv',
        searchQuery: 'foo',
      },
      {
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'select-table-rows',
        relativePath: 'results/deseq2.csv',
        values: [],
      },
      {
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'select-table-rows',
        relativePath: 'results/deseq2.csv',
        values: Array.from({ length: 501 }, (_, i) => `v${i}`),
      },
      {
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'select-table-rows',
        relativePath: 'results/deseq2.csv',
        values: ['x'.repeat(257)],
      },
      {
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'select-table-rows',
        relativePath: 'results/deseq2.csv',
        searchQuery: 'bad\nquery',
      },
    ];
    for (const payload of invalid) {
      expect(parseArtifactBridgeMessage(payload)).toBeNull();
    }
  });

  it('returns status labels for all supported bridge actions', () => {
    expect(artifactBridgeStatusLabel('focus-residue')).toBe('Focused structure residue');
    expect(artifactBridgeStatusLabel('navigate-genome')).toBe('Navigated genome view');
    expect(artifactBridgeStatusLabel('navigate-sequence')).toBe('Navigated sequence view');
    expect(artifactBridgeStatusLabel('color-residues')).toBe('Colored structure residues');
    expect(artifactBridgeStatusLabel('apply-data-layer')).toBe('Applied sequence data layer');
    expect(artifactBridgeStatusLabel('select-table-rows')).toBe('Filtered table rows');
    expect(artifactBridgeStatusLabel('open-file')).toBe('Opened workspace file');
  });
});

describe('dispatchArtifactBridgeAction', () => {
  it('selects and focuses a residue on the first active registered structure view', async () => {
    const listStructures = vi.fn().mockResolvedValue({
      ok: true,
      structures: [
        { structureViewId: 'view-inactive', viewerStatus: 'inactive' },
        { structureViewId: 'view-active', viewerStatus: 'active' },
      ],
    });
    const selectResidues = vi.fn().mockResolvedValue({ ok: true });
    const focusResidues = vi.fn().mockResolvedValue({ ok: true });

    const result = await dispatchArtifactBridgeAction(
      { action: 'focus-residue', residueNumber: 128, chain: 'B' },
      { workspaceRoot: '/ws' },
      { listStructures, selectResidues, focusResidues }
    );

    expect(result).toEqual({
      ok: true,
      action: 'focus-residue',
      summary: 'Focused chain B residue 128',
    });
    expect(selectResidues).toHaveBeenCalledWith({
      structureViewId: 'view-active',
      selection: 'chain B and residue 128',
    });
    expect(focusResidues).toHaveBeenCalledWith({
      structureViewId: 'view-active',
      selection: 'chain B and residue 128',
    });
  });

  it('honors an explicit structureViewId and returns NO_STRUCTURE_VIEW when none is open', async () => {
    const listStructures = vi.fn().mockResolvedValue({
      ok: true,
      structures: [
        { structureViewId: 'view-1', viewerStatus: 'active' },
        { structureViewId: 'view-2', viewerStatus: 'active' },
      ],
    });
    const selectResidues = vi.fn().mockResolvedValue({ ok: true });
    const focusResidues = vi.fn().mockResolvedValue({ ok: true });

    const targeted = await dispatchArtifactBridgeAction(
      { action: 'focus-residue', residueNumber: 7, structureViewId: 'view-2' },
      {},
      { listStructures, selectResidues, focusResidues }
    );
    expect(targeted.ok).toBe(true);
    expect(selectResidues).toHaveBeenCalledWith({
      structureViewId: 'view-2',
      selection: 'residue 7',
    });

    const empty = await dispatchArtifactBridgeAction(
      { action: 'focus-residue', residueNumber: 7 },
      {},
      {
        listStructures: vi.fn().mockResolvedValue({ ok: true, structures: [] }),
        selectResidues,
        focusResidues,
      }
    );
    expect(empty).toEqual({
      ok: false,
      action: 'focus-residue',
      code: 'NO_STRUCTURE_VIEW',
    });
  });

  it('dispatches navigate-genome and propagates failure codes', async () => {
    const navigateGenome = vi.fn().mockResolvedValue({ ok: true });

    const okResult = await dispatchArtifactBridgeAction(
      { action: 'navigate-genome', chrom: 'chr17', start0: 7668400, end0: 7687550 },
      {},
      { navigateGenome }
    );
    expect(okResult).toEqual({
      ok: true,
      action: 'navigate-genome',
      summary: 'Navigated to chr17:7668400-7687550',
    });
    expect(navigateGenome).toHaveBeenCalledWith({
      chrom: 'chr17',
      start0: 7668400,
      end0: 7687550,
    });

    const failResult = await dispatchArtifactBridgeAction(
      { action: 'navigate-genome', chrom: 'chr17', start0: 0, end0: 100 },
      {},
      { navigateGenome: vi.fn().mockResolvedValue({ ok: false, code: 'NO_INDEXED_VIEW' }) }
    );
    expect(failResult).toEqual({
      ok: false,
      action: 'navigate-genome',
      code: 'NO_INDEXED_VIEW',
    });
  });

  it('opens workspace-contained files and rejects missing roots or traversal attempts', async () => {
    const openFile = vi.fn();

    const okResult = await dispatchArtifactBridgeAction(
      { action: 'open-file', relativePath: 'data/scores.csv' },
      { workspaceRoot: '/ws/project' },
      { openFile }
    );
    expect(okResult).toEqual({
      ok: true,
      action: 'open-file',
      summary: 'Opened scores.csv',
    });
    expect(openFile).toHaveBeenCalledWith('/ws/project/data/scores.csv');

    const noRoot = await dispatchArtifactBridgeAction(
      { action: 'open-file', relativePath: 'data/scores.csv' },
      { workspaceRoot: null },
      { openFile }
    );
    expect(noRoot).toEqual({
      ok: false,
      action: 'open-file',
      code: 'NO_WORKSPACE_ROOT',
    });

    const traversal = await dispatchArtifactBridgeAction(
      { action: 'open-file', relativePath: '../other/secret.csv' },
      { workspaceRoot: '/ws/project' },
      { openFile }
    );
    expect(traversal).toEqual({
      ok: false,
      action: 'open-file',
      code: 'INVALID_RELATIVE_PATH',
    });
    expect(openFile).toHaveBeenCalledTimes(1);
  });

  it('catches unexpected dependency errors without throwing', async () => {
    const result = await dispatchArtifactBridgeAction(
      { action: 'navigate-genome', chrom: 'chr1', start0: 0, end0: 500 },
      {},
      { navigateGenome: vi.fn().mockRejectedValue(new Error('unexpected failure')) }
    );
    expect(result).toEqual({
      ok: false,
      action: 'navigate-genome',
      code: 'BRIDGE_EXECUTION_FAILED',
    });
  });

  it('auto-opens a companion Track View and retries navigation when no indexed view is open', async () => {
    const parsed = parseArtifactBridgeMessage({
      type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
      action: 'navigate-genome',
      chrom: 'chr6',
      start0: 31_892_993,
      end0: 31_950_461,
      trackViewPath: 'rnaseq/Human_Vd1.dnaforge-track-view.json',
      requestId: 'nav-companion-1',
    });
    expect(parsed).toEqual({
      action: 'navigate-genome',
      chrom: 'chr6',
      start0: 31_892_993,
      end0: 31_950_461,
      trackViewPath: 'rnaseq/Human_Vd1.dnaforge-track-view.json',
      requestId: 'nav-companion-1',
    });

    expect(
      parseArtifactBridgeMessage({
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'navigate-genome',
        chrom: 'chr6',
        start0: 10,
        end0: 20,
        trackViewPath: '../outside.dnaforge-track-view.json',
      })
    ).toBeNull();
    expect(
      parseArtifactBridgeMessage({
        type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
        action: 'navigate-genome',
        chrom: 'chr6',
        start0: 10,
        end0: 20,
        trackViewPath: 'rnaseq/not-a-track-view.json',
      })
    ).toBeNull();

    const navigateGenome = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, code: 'NO_INDEXED_VIEW' })
      .mockResolvedValueOnce({ ok: false, code: 'NO_INDEXED_VIEW' })
      .mockResolvedValueOnce({ ok: false, code: 'VIEW_NOT_APPLIED' })
      .mockResolvedValueOnce({ ok: true });
    const openTrackView = vi.fn().mockResolvedValue({ ok: true });

    const okResult = await dispatchArtifactBridgeAction(
      parsed!,
      { workspaceRoot: '/ws/project' },
      { navigateGenome, openTrackView, navigateRetryDelayMs: 0 }
    );
    expect(okResult).toEqual({
      ok: true,
      action: 'navigate-genome',
      summary: 'Navigated to chr6:31892993-31950461',
    });
    expect(openTrackView).toHaveBeenCalledWith(
      '/ws/project/rnaseq/Human_Vd1.dnaforge-track-view.json',
      {
        chrom: 'chr6',
        start0: 31_892_993,
        end0: 31_950_461,
      }
    );
    expect(navigateGenome).toHaveBeenCalledTimes(4);

    const noRoot = await dispatchArtifactBridgeAction(
      parsed!,
      { workspaceRoot: null },
      {
        navigateGenome: vi.fn().mockResolvedValue({ ok: false, code: 'NO_INDEXED_VIEW' }),
        openTrackView,
      }
    );
    expect(noRoot).toEqual({
      ok: false,
      action: 'navigate-genome',
      code: 'NO_WORKSPACE_ROOT',
    });

    const parsedReveal = parseArtifactBridgeMessage({
      type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
      action: 'navigate-genome',
      chrom: 'chr6',
      start0: 31_892_993,
      end0: 31_950_461,
      revealRawReads: true,
    });
    expect(parsedReveal).toMatchObject({ revealRawReads: true });
    const setDifferentialRawReadsExpanded = vi.fn();
    const revealRes = await dispatchArtifactBridgeAction(
      parsedReveal!,
      {},
      {
        navigateGenome: vi.fn().mockResolvedValue({ ok: true }),
        setDifferentialRawReadsExpanded,
      }
    );
    expect(revealRes.ok).toBe(true);
    expect(setDifferentialRawReadsExpanded).toHaveBeenCalledWith(true);
  });

  it('auto-opens structurePath beside the plot when focus-residue has no open structure view', async () => {
    const listStructures = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, structures: [] })
      .mockResolvedValueOnce({
        ok: true,
        structures: [{ structureViewId: 'view-opened', viewerStatus: 'inactive' }],
      })
      .mockResolvedValueOnce({
        ok: true,
        structures: [{ structureViewId: 'view-opened', viewerStatus: 'loading' }],
      })
      .mockResolvedValueOnce({
        ok: true,
        structures: [{ structureViewId: 'view-opened', viewerStatus: 'active' }],
      });
    const openStructureFile = vi.fn().mockResolvedValue({ ok: true });
    const selectResidues = vi.fn().mockResolvedValue({ ok: true });
    const focusResidues = vi.fn().mockResolvedValue({ ok: true });

    const result = await dispatchArtifactBridgeAction(
      {
        action: 'focus-residue',
        residueNumber: 88,
        chain: 'A',
        structurePath: 'models/enzyme.pdb',
      },
      { workspaceRoot: '/ws/project' },
      {
        listStructures,
        openStructureFile,
        selectResidues,
        focusResidues,
        navigateRetryDelayMs: 0,
      }
    );

    expect(result).toEqual({
      ok: true,
      action: 'focus-residue',
      summary: 'Focused chain A residue 88',
    });
    expect(openStructureFile).toHaveBeenCalledWith('/ws/project/models/enzyme.pdb');
    expect(selectResidues).toHaveBeenCalledWith({
      structureViewId: 'view-opened',
      selection: 'chain A and residue 88',
    });
    expect(focusResidues).toHaveBeenCalledWith({
      structureViewId: 'view-opened',
      selection: 'chain A and residue 88',
    });
  });

  it('dispatches color-residues for painting, clearing, auto-opening structurePath, and failure codes', async () => {
    const listStructures = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, structures: [] })
      .mockResolvedValueOnce({
        ok: true,
        structures: [{ structureViewId: 'struct-1', viewerStatus: 'active' }],
      });
    const openStructureFile = vi.fn().mockResolvedValue({ ok: true });
    const colorResidues = vi.fn().mockResolvedValue({ ok: true });
    const clearResidueColors = vi.fn().mockResolvedValue({ ok: true });

    const paintRes = await dispatchArtifactBridgeAction(
      {
        action: 'color-residues',
        colors: [
          { residueNumber: 10, chain: 'A', color: '#e53e3e' },
          { residueNumber: 20, chain: 'A', color: '#3182ce' },
        ],
        structurePath: 'structures/spike.cif',
        label: 'DMS effect',
      },
      { workspaceRoot: '/ws/project' },
      {
        listStructures,
        openStructureFile,
        colorResidues,
        clearResidueColors,
        navigateRetryDelayMs: 0,
      }
    );
    expect(paintRes).toEqual({
      ok: true,
      action: 'color-residues',
      summary: 'Colored 2 residues (DMS effect)',
    });
    expect(openStructureFile).toHaveBeenCalledWith('/ws/project/structures/spike.cif');
    expect(colorResidues).toHaveBeenCalledWith({
      structureViewId: 'struct-1',
      colors: [
        { residueNumber: 10, chain: 'A', color: '#e53e3e' },
        { residueNumber: 20, chain: 'A', color: '#3182ce' },
      ],
    });

    const clearRes = await dispatchArtifactBridgeAction(
      { action: 'color-residues', clear: true, structureViewId: 'struct-1' },
      { workspaceRoot: '/ws/project' },
      {
        listStructures: vi.fn().mockResolvedValue({
          ok: true,
          structures: [{ structureViewId: 'struct-1', viewerStatus: 'active' }],
        }),
        clearResidueColors,
      }
    );
    expect(clearRes).toEqual({
      ok: true,
      action: 'color-residues',
      summary: 'Cleared structure residue colors',
    });
    expect(clearResidueColors).toHaveBeenCalledWith({ structureViewId: 'struct-1' });

    const traversal = await dispatchArtifactBridgeAction(
      {
        action: 'color-residues',
        colors: [{ residueNumber: 1, color: '#112233' }],
        structurePath: '../secret.pdb',
      },
      { workspaceRoot: '/ws/project' },
      { listStructures: vi.fn().mockResolvedValue({ ok: true, structures: [] }) }
    );
    expect(traversal).toEqual({
      ok: false,
      action: 'color-residues',
      code: 'INVALID_RELATIVE_PATH',
    });
  });

  it('dispatches navigate-sequence with and without relativePath and enforces path safety', async () => {
    const navigateSequence = vi.fn().mockResolvedValue({ ok: true, label: 'pUC19.gb' });
    const withPath = await dispatchArtifactBridgeAction(
      {
        action: 'navigate-sequence',
        relativePath: 'plasmids/pUC19.gb',
        start0: 100,
        end0: 250,
        requestId: 'ns-1',
      },
      { workspaceRoot: '/ws/project' },
      { navigateSequence }
    );
    expect(withPath).toEqual({
      ok: true,
      action: 'navigate-sequence',
      summary: 'Navigated pUC19.gb to 101-250 bp',
    });
    expect(navigateSequence).toHaveBeenCalledWith({
      targetPath: '/ws/project/plasmids/pUC19.gb',
      start0: 100,
      end0: 250,
      requestId: 'ns-1',
    });

    const noRoot = await dispatchArtifactBridgeAction(
      {
        action: 'navigate-sequence',
        relativePath: 'plasmids/pUC19.gb',
        start0: 0,
        end0: 10,
      },
      { workspaceRoot: null },
      { navigateSequence }
    );
    expect(noRoot).toEqual({
      ok: false,
      action: 'navigate-sequence',
      code: 'NO_WORKSPACE_ROOT',
    });

    const traversal = await dispatchArtifactBridgeAction(
      {
        action: 'navigate-sequence',
        relativePath: '../escape.gb',
        start0: 0,
        end0: 10,
      },
      { workspaceRoot: '/ws/project' },
      { navigateSequence }
    );
    expect(traversal).toEqual({
      ok: false,
      action: 'navigate-sequence',
      code: 'INVALID_RELATIVE_PATH',
    });
  });

  it('dispatches apply-data-layer with presentation overrides, hide support, auto-open fallback, and event notification', async () => {
    const layerId = `layer-${'c'.repeat(64)}`;
    const defaultPresentation = {
      sampleId: 'replicate_1',
      style: {
        geometry: 'bars' as const,
        colorScale: {
          kind: 'continuous' as const,
          domain: [0, 1] as [number, number],
          colors: ['#edf2f7', '#2b6cb0'],
          missingColor: '#888888',
          transform: 'linear' as const,
        },
      },
      annotationColors: false,
      signalVisible: true,
    };
    const inspectDataLayer = vi.fn().mockResolvedValue({
      ok: true,
      layer: {
        id: layerId,
        label: 'Expression log2FC',
        targetDocumentId: 'doc-seq-1',
        presentation: defaultPresentation,
        sampleIds: ['replicate_1', 'replicate_2'],
      },
    });
    const captureDataLayerViews = vi
      .fn()
      .mockReturnValueOnce([])
      .mockReturnValueOnce([{ tabId: 'tab-seq-1', documentId: 'doc-seq-1', selection: null }]);
    const openTrackView = vi.fn().mockResolvedValue({ ok: true });
    const selectDataLayerView = vi.fn().mockReturnValue('updated');
    const notifyDataLayersChanged = vi.fn();

    const overrideScale = {
      kind: 'diverging' as const,
      domain: [-4, 4] as [number, number],
      midpoint: 0,
      colors: ['#2b6cb0', '#ffffff', '#c53030'],
      missingColor: '#888888',
    };

    const result = await dispatchArtifactBridgeAction(
      {
        action: 'apply-data-layer',
        layerPath: `.dnaforge/sequence-data-layers/${layerId}.dnalayer.json`,
        trackViewPath: 'views/exp.dnaforge-track-view.json',
        visible: true,
        annotationColors: true,
        signalVisible: false,
        sampleId: 'replicate_2',
        colorScale: overrideScale,
      },
      { workspaceRoot: '/ws/project' },
      {
        inspectDataLayer,
        captureDataLayerViews,
        openTrackView,
        selectDataLayerView,
        notifyDataLayersChanged,
        navigateRetryDelayMs: 0,
      }
    );

    expect(result).toEqual({
      ok: true,
      action: 'apply-data-layer',
      summary: 'Applied data layer Expression log2FC',
    });
    expect(openTrackView).toHaveBeenCalledWith('/ws/project/views/exp.dnaforge-track-view.json');
    expect(selectDataLayerView).toHaveBeenCalledWith(
      { tabId: 'tab-seq-1', documentId: 'doc-seq-1', selection: null },
      {
        project: '/ws/project',
        layerId,
        visibleLayerIds: [layerId],
        presentationByLayerId: {
          [layerId]: {
            sampleId: 'replicate_2',
            style: { geometry: 'bars', colorScale: overrideScale },
            annotationColors: true,
            signalVisible: false,
          },
        },
      }
    );
    expect(notifyDataLayersChanged).toHaveBeenCalledTimes(1);

    const hideSelect = vi.fn().mockReturnValue('updated');
    const hideResult = await dispatchArtifactBridgeAction(
      {
        action: 'apply-data-layer',
        layerId,
        visible: false,
      },
      { workspaceRoot: '/ws/project' },
      {
        inspectDataLayer,
        captureDataLayerViews: vi.fn().mockReturnValue([
          {
            tabId: 'tab-seq-1',
            documentId: 'doc-seq-1',
            selection: { project: '/ws/project', layerId, visibleLayerIds: [layerId] },
          },
        ]),
        selectDataLayerView: hideSelect,
        notifyDataLayersChanged,
      }
    );
    expect(hideResult).toEqual({
      ok: true,
      action: 'apply-data-layer',
      summary: 'Hid data layer Expression log2FC',
    });
    expect(hideSelect).toHaveBeenCalledWith(expect.objectContaining({ tabId: 'tab-seq-1' }), {
      project: '/ws/project',
      layerId: null,
      visibleLayerIds: [],
    });

    const badSample = await dispatchArtifactBridgeAction(
      { action: 'apply-data-layer', layerId, sampleId: 'missing_sample' },
      { workspaceRoot: '/ws/project' },
      { inspectDataLayer }
    );
    expect(badSample).toEqual({
      ok: false,
      action: 'apply-data-layer',
      code: 'INVALID_SAMPLE_ID',
    });

    const badPath = await dispatchArtifactBridgeAction(
      {
        action: 'apply-data-layer',
        layerPath: `../${layerId}.dnalayer.json`,
      },
      { workspaceRoot: '/ws/project' },
      { inspectDataLayer }
    );
    expect(badPath).toEqual({
      ok: false,
      action: 'apply-data-layer',
      code: 'INVALID_RELATIVE_PATH',
    });
  });

  it('dispatches select-table-rows and enforces workspace boundary', async () => {
    const selectTableRows = vi.fn();
    const res = await dispatchArtifactBridgeAction(
      {
        action: 'select-table-rows',
        relativePath: 'results/hits.csv',
        filterColumn: 'gene',
        values: ['TP53'],
        label: 'TP53 hits',
        requestId: 'str-1',
      },
      { workspaceRoot: '/ws/project' },
      { selectTableRows }
    );
    expect(res).toEqual({
      ok: true,
      action: 'select-table-rows',
      summary: 'Filtered hits.csv: TP53 hits',
    });
    expect(selectTableRows).toHaveBeenCalledWith({
      targetPath: '/ws/project/results/hits.csv',
      filterColumn: 'gene',
      values: ['TP53'],
      label: 'TP53 hits',
      requestId: 'str-1',
    });

    const cleared = await dispatchArtifactBridgeAction(
      {
        action: 'select-table-rows',
        relativePath: 'results/hits.csv',
        clear: true,
      },
      { workspaceRoot: '/ws/project' },
      { selectTableRows }
    );
    expect(cleared).toEqual({
      ok: true,
      action: 'select-table-rows',
      summary: 'Cleared filter on hits.csv',
    });

    const traversal = await dispatchArtifactBridgeAction(
      {
        action: 'select-table-rows',
        relativePath: '../secret.csv',
        searchQuery: 'foo',
      },
      { workspaceRoot: '/ws/project' },
      { selectTableRows }
    );
    expect(traversal).toEqual({
      ok: false,
      action: 'select-table-rows',
      code: 'INVALID_RELATIVE_PATH',
    });
  });
});

describe('artifact-bridge split-screen canvas and store integration', () => {
  beforeEach(() => {
    useCanvasStore.getState().reset();
    useTableBridgeFilterStore.getState().clearAll();
  });

  it('opens workspace CSVs and table filters beside the HTML plot without replacing the plot pane', async () => {
    const plotTabId = useCanvasStore
      .getState()
      .openInFocusedPanel('html', '/ws/project/plot.dnaforge-view.html', 'plot.dnaforge-view.html');

    const openResult = await dispatchArtifactBridgeAction(
      { action: 'open-file', relativePath: 'data/scores.csv' },
      { workspaceRoot: '/ws/project' }
    );
    expect(openResult).toEqual({
      ok: true,
      action: 'open-file',
      summary: 'Opened scores.csv',
    });

    const stateAfterFirst = useCanvasStore.getState();
    const panelIds = Object.keys(stateAfterFirst.panels);
    expect(panelIds).toHaveLength(2);
    expect(stateAfterFirst.panels['main'].activeTabId).toBe(plotTabId);
    const otherPanelId = panelIds.find((id) => id !== 'main')!;
    expect(stateAfterFirst.panels[otherPanelId].tabs.map((t) => t.entityId)).toEqual([
      '/ws/project/data/scores.csv',
    ]);

    const filterResult = await dispatchArtifactBridgeAction(
      {
        action: 'select-table-rows',
        relativePath: 'data/other.csv',
        filterColumn: 'gene',
        values: ['EGFR'],
        label: 'EGFR cluster',
      },
      { workspaceRoot: '/ws/project' }
    );
    expect(filterResult.ok).toBe(true);

    const stateAfterSecond = useCanvasStore.getState();
    expect(stateAfterSecond.panels['main'].activeTabId).toBe(plotTabId);
    expect(stateAfterSecond.panels[otherPanelId].tabs.map((t) => t.entityId)).toEqual([
      '/ws/project/data/scores.csv',
      '/ws/project/data/other.csv',
    ]);
    expect(
      useTableBridgeFilterStore.getState().filtersByPath[
        normalizeTableBridgePath('/ws/project/data/other.csv')
      ]
    ).toEqual({
      filterColumn: 'gene',
      values: ['EGFR'],
      label: 'EGFR cluster',
    });

    const reused = await openTabBesidePlot('table', '/ws/project/data/scores.csv', 'scores.csv');
    expect(reused.panelId).toBe(otherPanelId);
    expect(useCanvasStore.getState().panels['main'].activeTabId).toBe(plotTabId);
  });

  it('applies 0-based inclusive highlightRange and 1-based scrollPosition on an open non-indexed sequence tab', async () => {
    const plotTabId = useCanvasStore
      .getState()
      .openInFocusedPanel('html', '/ws/project/plot.dnaforge-view.html', 'plot.dnaforge-view.html');
    const otherPanelId = useCanvasStore.getState().splitPanel('main', 'vertical');
    const seqTabId = useCanvasStore.getState().openTab(otherPanelId, {
      type: 'sequence',
      entityId: 'seq-doc-1',
      label: 'pUC19',
      sequenceDocument: { kind: 'catalog-sequence', entityId: 'seq-doc-1' },
    });
    useCanvasStore.getState().focusPanel('main');

    const result = await dispatchArtifactBridgeAction(
      {
        action: 'navigate-sequence',
        start0: 99,
        end0: 200,
        requestId: 'nav-seq-req',
      },
      { workspaceRoot: '/ws/project' }
    );

    expect(result).toEqual({
      ok: true,
      action: 'navigate-sequence',
      summary: 'Navigated pUC19 to 100-200 bp',
    });
    const state = useCanvasStore.getState();
    expect(state.panels['main'].activeTabId).toBe(plotTabId);
    const seqTab = state.panels[otherPanelId].tabs.find((tab) => tab.id === seqTabId);
    expect(seqTab?.viewState).toMatchObject({
      highlightRange: { start: 99, end: 199 },
      scrollPosition: 100,
      sequenceNavigationRequestId: 'nav-seq-req',
    });
  });

  it('dispatches the window SEQUENCE_DATA_LAYERS_CHANGED event by default when applying a data layer', async () => {
    const listener = vi.fn();
    window.addEventListener(SEQUENCE_DATA_LAYERS_CHANGED, listener);
    try {
      const layerId = `layer-${'d'.repeat(64)}`;
      const res = await dispatchArtifactBridgeAction(
        { action: 'apply-data-layer', layerId },
        { workspaceRoot: '/ws/project' },
        {
          inspectDataLayer: vi.fn().mockResolvedValue({
            ok: true,
            layer: {
              id: layerId,
              label: 'Conservation',
              targetDocumentId: 'doc-1',
              presentation: {
                sampleId: 'score',
                style: {
                  geometry: 'bars',
                  colorScale: {
                    kind: 'continuous',
                    domain: [0, 1],
                    colors: ['#ffffff', '#000000'],
                    missingColor: '#888888',
                    transform: 'linear',
                  },
                },
                annotationColors: true,
                signalVisible: true,
              },
            },
          }),
          captureDataLayerViews: vi
            .fn()
            .mockReturnValue([{ tabId: 'tab-1', documentId: 'doc-1', selection: null }]),
          selectDataLayerView: vi.fn().mockReturnValue('updated'),
        }
      );
      expect(res.ok).toBe(true);
      expect(listener).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener(SEQUENCE_DATA_LAYERS_CHANGED, listener);
    }
  });
});
