/**
 * Deterministic-synthetic TypeScript fixture for the language-aware code
 * viewer. Exercises the CodeMirror TS grammar: interfaces,
 * generics, unions, template literals, exports. Not lab-derived.
 */

export interface Codon {
  readonly triplet: string;
  readonly aminoAcid: string;
}

export type CodonTable = Readonly<Record<string, string>>;

export function translate(sequence: string, table: CodonTable): string {
  const residues: string[] = [];
  for (let i = 0; i + 3 <= sequence.length; i += 3) {
    const codon = sequence.slice(i, i + 3).toUpperCase();
    residues.push(table[codon] ?? 'X');
  }
  return residues.join('');
}

const STANDARD: CodonTable = { ATG: 'M', TTT: 'F', TAA: '*' };
console.log(`protein = ${translate('ATGTTTTAA', STANDARD)}`);
