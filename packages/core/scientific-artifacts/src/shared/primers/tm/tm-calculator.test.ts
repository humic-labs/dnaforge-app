import { describe, expect, it } from 'vitest';
import { calculateGcContent, calculateTmNN, calculateTmWallace, estimateTm } from './tm-calculator';
import { validatePrimerSequence } from '../primer-validation';
import { computeTm } from './compute-tm';

describe('scientific-artifacts primers and thermodynamics', () => {
  it('validates DNA and RNA IUPAC primer sequences', () => {
    expect(validatePrimerSequence('ACGTMRWSYKVHDBN')).toEqual({
      valid: true,
      trimmed: 'ACGTMRWSYKVHDBN',
    });
    expect(validatePrimerSequence('ACG U').valid).toBe(false);
    expect(validatePrimerSequence('ACGU').valid).toBe(false);
    expect(validatePrimerSequence('ACGU', { orderType: 'rna' })).toEqual({
      valid: true,
      trimmed: 'ACGU',
    });
  });

  it('computes nearest-neighbor, Wallace, and GC metrics consistently', () => {
    const primer = 'GTTGTAAAACGACGGCCAGT';
    expect(calculateGcContent(primer)).toBe(50);
    expect(calculateTmWallace(primer)).toBe(60);
    const nn = calculateTmNN(primer);
    expect(nn).toBeGreaterThan(50);
    expect(nn).toBeLessThan(70);
    expect(estimateTm(primer)).toBe(nn);
  });

  it('returns local provenance from computeTm under local model', async () => {
    const result = await computeTm(
      { kind: 'local', algorithm: 'santalucia98' },
      'GTTGTAAAACGACGGCCAGT',
      {
        localFn: estimateTm,
      }
    );
    expect(result.verified).toBe(false);
    expect(result.provenance.source).toBe('local');
    expect(result.tm).toBe(estimateTm('GTTGTAAAACGACGGCCAGT'));
  });
});
