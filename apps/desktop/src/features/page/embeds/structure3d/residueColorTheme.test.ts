// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { StateTransforms } from 'molstar/lib/mol-plugin-state/transforms';

const molstarMocks = vi.hoisted(() => ({
  getStructureSelection: vi.fn(),
  toLociWithSourceUnits: vi.fn(),
  fromLoci: vi.fn(),
}));

vi.mock('molstar/lib/mol-script/script', () => ({
  Script: {
    getStructureSelection: molstarMocks.getStructureSelection,
  },
}));

vi.mock('molstar/lib/mol-model/structure', async (importOriginal) => {
  const actual = await importOriginal<typeof import('molstar/lib/mol-model/structure')>();
  return {
    ...actual,
    StructureSelection: {
      ...actual.StructureSelection,
      toLociWithSourceUnits: molstarMocks.toLociWithSourceUnits,
    },
  };
});

vi.mock('molstar/lib/mol-model/structure/structure/element/bundle', () => ({
  Bundle: {
    fromLoci: molstarMocks.fromLoci,
  },
}));

import {
  applyExplicitResidueColors,
  clearResidueColorLayer,
  groupExplicitResidueColors,
} from './residueColorTheme';

function createMockPlugin(
  options: {
    components?: Array<{ label: string; reprRef: string }>;
    childrenByRepr?: Record<string, string[]>;
    transformerIdByRef?: Record<string, string>;
  } = {}
) {
  const apply = vi.fn();
  const update = vi.fn();
  const del = vi.fn();
  const commit = vi.fn().mockResolvedValue(undefined);
  const to = vi.fn(() => ({ apply, update }));
  const components = (options.components ?? [{ label: 'Polymer', reprRef: 'repr-1' }]).map(
    ({ label, reprRef }) => ({
      cell: { obj: { label } },
      representations: [{ cell: { transform: { ref: reprRef } } }],
    })
  );
  const childrenMap = new Map(Object.entries(options.childrenByRepr ?? {}));
  const cellsMap = new Map(
    Object.entries(options.transformerIdByRef ?? {}).map(([ref, id]) => [
      ref,
      { transform: { transformer: { id } } },
    ])
  );

  const plugin = {
    managers: {
      structure: {
        hierarchy: {
          current: {
            structures: [
              {
                cell: { obj: { data: { kind: 'mock-structure' } } },
                components,
              },
            ],
          },
        },
      },
    },
    state: {
      data: {
        build: vi.fn(() => ({ to, delete: del, commit })),
        select: vi.fn((ref: string) => [{ transform: { transformer: { id: ref } } }]),
        tree: {
          children: {
            get: vi.fn((ref: string) => childrenMap.get(ref)),
          },
        },
        cells: {
          get: vi.fn((ref: unknown) => (typeof ref === 'string' ? cellsMap.get(ref) : undefined)),
        },
      },
    },
  };

  return { plugin, to, apply, update, del, commit };
}

describe('residueColorTheme explicit residue coloring', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    molstarMocks.getStructureSelection.mockImplementation((expression: unknown) => ({
      expression,
    }));
    molstarMocks.toLociWithSourceUnits.mockImplementation((selection: { expression: unknown }) => ({
      elements: [{ unit: 'u1', expression: selection.expression }],
    }));
    molstarMocks.fromLoci.mockImplementation((loci: unknown) => ({ loci }));
  });

  it('groups explicit entries by (chain, color) and resolves duplicate residues to latest color', () => {
    expect(
      groupExplicitResidueColors([
        { residueNumber: 10, color: 0xff0000 },
        { residueNumber: 12, color: 0xff0000 },
        { residueNumber: 10, color: 0x00ff00 },
        { residueNumber: 10, chain: 'A', color: 0x0000ff },
        { residueNumber: 15, chain: 'A', color: 0x0000ff },
        { residueNumber: 10, chain: 'B', color: 0x0000ff },
        { residueNumber: 0, color: 0x112233 },
        { residueNumber: 5, color: 0x1_000_000 },
      ])
    ).toEqual([
      { color: 0x00ff00, residueNums: [10] },
      { color: 0xff0000, residueNums: [12] },
      { chain: 'A', color: 0x0000ff, residueNums: [10, 15] },
      { chain: 'B', color: 0x0000ff, residueNums: [10] },
    ]);
  });

  it('builds MolScript expressions with label_seq_id and chain label_asym_id/auth_asym_id and applies overpaint layers', async () => {
    const { plugin, to, apply, commit } = createMockPlugin({
      components: [
        { label: 'Query Polymer', reprRef: 'repr-query' },
        { label: 'Structure Context', reprRef: 'repr-context' },
      ],
    });

    const ok = await applyExplicitResidueColors(plugin, [
      { residueNumber: 10, color: 0xd9383a },
      { residueNumber: 12, color: 0xd9383a },
      { residueNumber: 42, chain: 'B', color: 0x2b6cb0 },
    ]);

    expect(ok).toBe(true);
    expect(molstarMocks.getStructureSelection).toHaveBeenCalledTimes(2);

    const firstExpr = JSON.stringify(molstarMocks.getStructureSelection.mock.calls[0][0]);
    expect(firstExpr).toContain('label_seq_id');
    expect(firstExpr).not.toContain('label_asym_id');
    expect(firstExpr).not.toContain('auth_asym_id');

    const secondExpr = JSON.stringify(molstarMocks.getStructureSelection.mock.calls[1][0]);
    expect(secondExpr).toContain('label_seq_id');
    expect(secondExpr).toContain('label_asym_id');
    expect(secondExpr).toContain('auth_asym_id');
    expect(secondExpr).toContain('"B"');

    expect(to).toHaveBeenCalledWith('repr-query');
    expect(to).toHaveBeenCalledWith('repr-context');
    expect(apply).toHaveBeenCalledTimes(2);
    expect(apply).toHaveBeenCalledWith(
      StateTransforms.Representation.OverpaintStructureRepresentation3DFromBundle,
      expect.objectContaining({
        layers: [
          expect.objectContaining({ color: 0xd9383a, clear: false }),
          expect.objectContaining({ color: 0x2b6cb0, clear: false }),
        ],
      })
    );
    expect(commit).toHaveBeenCalledTimes(2);
  });

  it('updates an existing overpaint node in place instead of stacking duplicates', async () => {
    const { plugin, to, update, apply, commit } = createMockPlugin({
      components: [{ label: 'Custom MVS Chain', reprRef: 'repr-mvs' }],
      childrenByRepr: { 'repr-mvs': ['child-other', 'child-overpaint'] },
      transformerIdByRef: {
        'child-other': 'ms-plugin.transparency-structure-representation-3d-from-bundle',
        'child-overpaint': 'ms-plugin.overpaint-structure-representation-3d-from-bundle',
      },
    });

    const ok = await applyExplicitResidueColors(plugin, [
      { residueNumber: 7, chain: 'A', color: 0x123456 },
    ]);

    expect(ok).toBe(true);
    expect(to).toHaveBeenCalledWith('child-overpaint');
    expect(update).toHaveBeenCalledTimes(1);
    expect(apply).not.toHaveBeenCalled();
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it('clears overpaint nodes across polymer and fallback components without deleting unrelated children', async () => {
    const { plugin, del, commit } = createMockPlugin({
      components: [
        { label: 'Query Polymer', reprRef: 'repr-1' },
        { label: 'Structure Context', reprRef: 'repr-2' },
      ],
      childrenByRepr: {
        'repr-1': ['child-keep', 'child-overpaint-1'],
        'repr-2': ['child-overpaint-2'],
      },
      transformerIdByRef: {
        'child-keep': 'ms-plugin.clipping',
        'child-overpaint-1': 'ms-plugin.overpaint-structure-representation-3d-from-bundle',
        'child-overpaint-2': 'ms-plugin.overpaint-structure-representation-3d-from-bundle',
      },
    });

    await clearResidueColorLayer(plugin);

    expect(del).toHaveBeenCalledTimes(2);
    expect(del).toHaveBeenCalledWith('child-overpaint-1');
    expect(del).toHaveBeenCalledWith('child-overpaint-2');
    expect(commit).toHaveBeenCalledTimes(2);
  });

  it('returns false when given no valid entries or empty selections', async () => {
    const { plugin } = createMockPlugin();
    expect(await applyExplicitResidueColors(plugin, [])).toBe(false);

    molstarMocks.toLociWithSourceUnits.mockReturnValue({ elements: [] });
    expect(await applyExplicitResidueColors(plugin, [{ residueNumber: 1, color: 0xff0000 }])).toBe(
      false
    );
    expect(await applyExplicitResidueColors(null, [{ residueNumber: 1, color: 0xff0000 }])).toBe(
      false
    );
  });
});
