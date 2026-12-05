// @vitest-environment node

import { describe, expect, it, vi } from 'vitest';
import { createAssemblyDispatcher } from './assembly-engine/dispatcher';
import { useDesignStore } from './store';
import type { GoldenGateJunction, SequenceDesign } from './types';

function makeDesign(overrides: Partial<SequenceDesign> = {}): SequenceDesign {
  return {
    id: 'design-1',
    name: 'Test Assembly',
    assemblyMethod: 'gibson',
    topology: 'circular',
    regions: [
      {
        id: 'r1',
        sourceSequenceId: 's1',
        sourceSequenceName: 'Part 1',
        sourceStart: 0,
        sourceEnd: 120,
        sequence: 'ATGCGTACGTTAGCTAGCTAGCATGCGTACGTTAGCTAGCTAGCATGCGTACGTTAGCTAGCTAGCATGCGTACGTTAGCTAGCTAGCATGCGTACGTTAGCTAGCTAGCATGCGTACGT',
        annotations: [],
      },
      {
        id: 'r2',
        sourceSequenceId: 's2',
        sourceSequenceName: 'Part 2',
        sourceStart: 0,
        sourceEnd: 120,
        sequence: 'GCTAGCTAGCATGCGTACGTTAGCTAGCTAGCATGCGTACGTTAGCTAGCTAGCATGCGTACGTTAGCTAGCTAGCATGCGTACGTTAGCTAGCTAGCATGCGTACGTTAGCTAGCTAGC',
        annotations: [],
      },
    ],
    spacers: [],
    homologyRegions: [],
    designPrimers: [],
    validationErrors: [],
    assemblyState: 'drafting',
    status: 'draft',
    version: 1,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...overrides,
  };
}

describe('assembly feature layering and SequenceDesign dispatcher invariants', () => {
  it('evicts aborted or refused idempotency entries and bounds the idempotency cache', async () => {
    let current = makeDesign();
    let releaseValidate!: () => void;
    let calls = 0;

    const dispatcher = createAssemblyDispatcher(
      {
        getDesign: (id) => (id === current.id ? current : undefined),
        updateDesign: (id, updater) => {
          if (id === current.id) current = updater(current);
        },
        setPendingDispatchId: vi.fn(),
      },
      {
        validate: async () => {
          calls += 1;
          if (calls === 1) {
            await new Promise<void>((resolve) => {
              releaseValidate = resolve;
            });
          }
          return { validationErrors: [] };
        },
      }
    );

    const first = dispatcher.dispatch({
      type: 'validate',
      designId: current.id,
      idempotencyKey: 'retry-after-abort',
    });
    await Promise.resolve();
    first.abort();
    releaseValidate();
    const firstOutcome = await first.result;
    expect(firstOutcome.ok).toBe(false);

    const retry = dispatcher.dispatch({
      type: 'validate',
      designId: current.id,
      idempotencyKey: 'retry-after-abort',
    });
    const retryOutcome = await retry.result;
    expect(retryOutcome.ok).toBe(true);
    expect(calls).toBe(2);

    for (let index = 0; index < 300; index += 1) {
      const outcome = await dispatcher.dispatch({
        type: 'setEnzymeStrategy',
        designId: current.id,
        strategy: index % 2 === 0 ? { method: 'nebuilder' } : { method: 'gibson' },
        idempotencyKey: `k-${index}`,
      }).result;
      expect(outcome.ok).toBe(true);
    }
    const versionBeforeEvictedKey = current.version;
    const replayEvicted = await dispatcher.dispatch({
      type: 'setEnzymeStrategy',
      designId: current.id,
      strategy: { method: 'nebuilder' },
      idempotencyKey: 'k-0',
    }).result;
    expect(replayEvicted.ok).toBe(true);
    expect(current.version).toBeGreaterThan(versionBeforeEvictedKey);
  });

  it('refuses stale async validate commits when the design mutated concurrently', async () => {
    let current = makeDesign({ version: 1 });
    let releaseValidate!: () => void;

    const dispatcher = createAssemblyDispatcher(
      {
        getDesign: (id) => (id === current.id ? current : undefined),
        updateDesign: (id, updater) => {
          if (id === current.id) current = updater(current);
        },
        setPendingDispatchId: vi.fn(),
      },
      {
        validate: async () => {
          await new Promise<void>((resolve) => {
            releaseValidate = resolve;
          });
          return {
            validationErrors: [],
            updates: { name: 'stale-overwrite' },
          };
        },
      }
    );

    const pending = dispatcher.dispatch({ type: 'validate', designId: current.id });
    await Promise.resolve();
    current = { ...current, name: 'fresh-user-edit', version: 2 };
    releaseValidate();

    const outcome = await pending.result;
    expect(outcome.ok).toBe(false);
    expect(current.name).toBe('fresh-user-edit');
    expect(current.version).toBe(2);
  });

  it('preserves intrinsic restriction-digest validation errors when updating Golden Gate junction offsets', () => {
    const rdError = 'Restriction-digest overhang mismatch at boundary.';
    const junctions: GoldenGateJunction[] = [
      {
        junctionIndex: 0,
        junctionPosition: 120,
        offset: 0,
        overhangStart: 118,
        overhangEnd: 122,
        overhang: 'ACGT',
        source: { type: 'pcr-designed' },
        isValid: true,
      },
      {
        junctionIndex: 1,
        junctionPosition: 240,
        offset: 0,
        overhangStart: 238,
        overhangEnd: 242,
        overhang: 'TGCA',
        isValid: false,
        validationError: rdError,
        source: {
          type: 'rd-fixed',
          fromRegionIndex: 1,
        },
      },
    ];
    const design = makeDesign({
      id: 'gg-rd-design',
      assemblyMethod: 'goldengate',
      goldenGateConfig: { enzyme: 'BsaI' },
      goldenGateJunctions: junctions,
    });
    useDesignStore.setState({ designs: { [design.id]: design } });

    useDesignStore.getState().updateGoldenGateOffset(design.id, 0, 2);

    const updated = useDesignStore.getState().designs[design.id];
    expect(updated.goldenGateJunctions?.[0]?.offset).toBe(2);
    expect(updated.goldenGateJunctions?.[1]?.isValid).toBe(false);
    expect(updated.goldenGateJunctions?.[1]?.validationError).toBe(rdError);
  });
});
