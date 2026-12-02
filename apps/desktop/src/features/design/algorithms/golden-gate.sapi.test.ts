import { beforeEach, describe, expect, it } from 'vitest';
import {
  buildGoldenGateOverhang,
  computeGoldenGateJunctions,
  computeGoldenGatePrimers,
} from './golden-gate';
import { ENZYME_SPECS, type DesignRegion } from '../types';
import { useDesignStore } from '../store';

function makeRegion(id: string, sequence: string, extra?: Partial<DesignRegion>): DesignRegion {
  return {
    id,
    sourceSequenceId: `src-${id}`,
    sourceSequenceName: id,
    sourceStart: 0,
    sourceEnd: sequence.length,
    sequence,
    annotations: [],
    sourceType: 'pcr',
    ...extra,
  };
}

describe('SapI Golden Gate 3-bp overhang support and offset validation', () => {
  beforeEach(() => {
    useDesignStore.setState({ designs: {}, activeDesignId: null });
  });

  it('uses a 1-bp spacer for SapI GCTCTTC(1/4) primers', () => {
    expect(ENZYME_SPECS.SapI.cutOffset).toBe(1);
    expect(ENZYME_SPECS.SapI.overhangLength).toBe(3);
    expect(ENZYME_SPECS.SapI.spacer).toBe('A');
    expect(ENZYME_SPECS.SapI.spacer.length).toBe(ENZYME_SPECS.SapI.cutOffset);

    const overhang = buildGoldenGateOverhang('ATG', '', 'SapI');
    expect(overhang.fullSequence).toBe('GCGCGCTCTTCAATG');
  });

  it('computes 3-bp overhangs and validates SapI RD fragments without spurious mismatch errors', () => {
    const rdRegion = makeRegion('rd-1', 'CAGTTTTTTTTTTTTTTTTTTTTTATG', {
      sourceType: 'rd',
      rdSourceEnzyme: 'SapI',
      rdOverhangs: { upstream: 'CAG', downstream: 'ATG' },
    });
    const pcrRegion = makeRegion('pcr-1', 'ATGGGGGGGGGGGGGGGGGGGGGGG');

    const junctions = computeGoldenGateJunctions([rdRegion, pcrRegion], 'linear', [], 'SapI');
    expect(junctions).toHaveLength(1);
    expect(junctions[0]).toMatchObject({
      overhang: 'ATG',
      overhangStart: rdRegion.sequence.length,
      overhangEnd: rdRegion.sequence.length + 3,
      isValid: true,
      validationError: undefined,
    });

    const pcrA = makeRegion('pcr-a', 'AAAAAAAAAAAAAAAAAAAATAG');
    const pcrB = makeRegion('pcr-b', 'ATGGCCCCCCCCCCCCCCCCCCC');
    const pcrJunctions = computeGoldenGateJunctions([pcrA, pcrB], 'linear', [], 'SapI');
    expect(pcrJunctions).toHaveLength(1);
    expect(pcrJunctions[0].overhang).toHaveLength(3);
    expect(pcrJunctions[0].overhangEnd - pcrJunctions[0].overhangStart).toBe(3);

    const primers = computeGoldenGatePrimers([pcrA, pcrB], pcrJunctions, 'linear', 'SapI');
    expect(primers[0].reverse.goldenGateOverhang?.spacer).toBe('A');
    expect(primers[0].reverse.overhang.length).toBe(3);
    expect(primers[1].forward.overhang.length).toBe(3);
    expect(primers[0].reverse.cognate4bpLength).toBeLessThanOrEqual(3);
    expect(primers[1].forward.cognate4bpLength).toBeLessThanOrEqual(3);
  });

  it('updateGoldenGateOffset extracts 3-bp SapI overhangs and preserves fatal RD errors on other junctions', () => {
    const store = useDesignStore.getState();
    const id = store.createDesign('SapI Mixed', 'linear', 'goldengate');
    store.setAssemblyMethod(id, 'goldengate', 'SapI');
    const pcr1 = makeRegion('pcr-1', 'ACTGACTGACTGACTGACTGGTA');
    const pcr2 = makeRegion('pcr-2', 'CCAACTGACTGACTGACTGACTG');
    const badRd = makeRegion('bad-rd', 'TTTTTTTTTTTTTTTTTTTTTTT', {
      sourceType: 'rd',
      rdSourceEnzyme: 'BsaI',
      rdOverhangs: { upstream: 'AAAA', downstream: 'GGGG' },
    });
    store.addRegion(id, pcr1);
    store.addRegion(id, pcr2);
    store.addRegion(id, badRd);

    const initialJunctions = computeGoldenGateJunctions([pcr1, pcr2, badRd], 'linear', [], 'SapI');
    expect(initialJunctions[0].isValid).toBe(true);
    expect(initialJunctions[1].isValid).toBe(false);
    expect(initialJunctions[1].validationError).toContain('BsaI');

    useDesignStore.setState((state) => ({
      designs: {
        ...state.designs,
        [id]: {
          ...state.designs[id],
          goldenGateJunctions: initialJunctions,
          designPrimers: computeGoldenGatePrimers(
            [pcr1, pcr2, badRd],
            initialJunctions,
            'linear',
            'SapI'
          ),
        },
      },
    }));

    store.updateGoldenGateOffset(id, 0, 1);
    const updated = useDesignStore.getState().designs[id].goldenGateJunctions!;
    expect(updated[0].offset).toBe(1);
    expect(updated[0].overhang).toHaveLength(3);
    expect(updated[0].overhangEnd - updated[0].overhangStart).toBe(3);
    expect(updated[1].isValid).toBe(false);
    expect(updated[1].validationError).toContain('BsaI');
  });
});
