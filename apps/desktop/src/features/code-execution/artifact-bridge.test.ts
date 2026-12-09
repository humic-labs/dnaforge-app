// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
  ARTIFACT_BRIDGE_MESSAGE_TYPE,
  buildMolResidueSelection,
  dispatchArtifactBridgeAction,
  parseArtifactBridgeMessage,
} from './artifact-bridge';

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
      { type: ARTIFACT_BRIDGE_MESSAGE_TYPE, action: 'navigate-genome', chrom: '', start0: 0, end0: 10 },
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
      { navigateGenome: vi.fn().mockResolvedValue({ ok: false, code: 'NO_INDEXED_VIEW' }), openTrackView }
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
});
