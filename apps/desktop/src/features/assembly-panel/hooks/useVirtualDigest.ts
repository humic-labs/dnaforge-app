import { useMemo } from 'react';
import type { RestrictionEnzyme } from '@waypoint/sequence-utils';
import {
  computeVirtualDigest,
  VirtualDigestLimitError,
  type VirtualDigestOptions,
  type VirtualDigestResult,
} from '../../design/virtual-digest';
export * from '../../design/virtual-digest';

export type VirtualDigestCalculation =
  | { result: VirtualDigestResult | null; error?: never; errorClass?: never }
  | { result: null; error: unknown; errorClass: 'limit' | 'unknown' };

export function useVirtualDigestCalculation(
  sequence: string | undefined,
  enzyme: RestrictionEnzyme | RestrictionEnzyme[] | undefined,
  annotations?: Array<{ name: string; start: number; end: number }>,

  options?: VirtualDigestOptions
): VirtualDigestCalculation {
  const { circular, maxFragments } = options ?? {};
  return useMemo<VirtualDigestCalculation>(() => {
    if (!sequence || !enzyme || (Array.isArray(enzyme) && enzyme.length === 0)) {
      return { result: null };
    }

    try {
      return {
        result: computeVirtualDigest(sequence, enzyme, annotations, { circular, maxFragments }),
      };
    } catch (error) {
      return {
        result: null,
        error,
        errorClass: error instanceof VirtualDigestLimitError ? 'limit' : 'unknown',
      };
    }
  }, [sequence, enzyme, annotations, circular, maxFragments]);
}

export function useVirtualDigest(
  sequence: string | undefined,
  enzyme: RestrictionEnzyme | RestrictionEnzyme[] | undefined,
  annotations?: Array<{ name: string; start: number; end: number }>,
  options?: VirtualDigestOptions
): VirtualDigestResult | null {
  const calculation = useVirtualDigestCalculation(sequence, enzyme, annotations, options);
  if (calculation.errorClass) throw calculation.error;
  return calculation.result;
}
