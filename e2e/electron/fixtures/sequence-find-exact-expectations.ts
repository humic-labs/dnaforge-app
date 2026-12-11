export const scientificBases = 'AACG' + 'T'.repeat(12) + 'CCGA' + 'T'.repeat(12) + 'GCTA';

export type ExpectedScientificHit = {
  start: number;
  end: number;
  strand: 'forward' | 'reverse';
  wraps?: boolean;
};

export const expectedCircularSearches: ReadonlyArray<{
  id: string;
  query: string;
  hits: ReadonlyArray<ExpectedScientificHit>;
}> = [
  {
    id: 'forward-and-reverse',
    query: 'AACG',
    hits: [
      { start: 0, end: 3, strand: 'forward' },
      { start: 2, end: 5, strand: 'reverse' },
    ],
  },
  { id: 'reverse-only', query: 'TCGG', hits: [{ start: 16, end: 19, strand: 'reverse' }] },
  {
    id: 'circular-origin',
    query: 'TAAAC',
    hits: [{ start: 34, end: 2, strand: 'forward', wraps: true }],
  },
  {
    id: 'iupac',
    query: 'AAYG',
    hits: [
      { start: 0, end: 3, strand: 'forward' },
      { start: 2, end: 5, strand: 'reverse' },
    ],
  },
];

export function scientificGenBank(topology: 'circular' | 'linear'): string {
  return `LOCUS       FIND_EXPECTED_${topology.toUpperCase()}        36 bp    DNA     ${topology} SYN 01-JAN-2000\nDEFINITION  Synthetic Find expected-match fixture.\nACCESSION   .\nVERSION     .\nFEATURES             Location/Qualifiers\nORIGIN\n        1 ${scientificBases.toLowerCase()}\n//\n`;
}
