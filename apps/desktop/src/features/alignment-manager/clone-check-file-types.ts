export const traceFile = /\.(ab1|abi)$/i;
export const referenceFile = /\.(gb|gbk|genbank|dna|fa|fna|fasta)$/i;

export function manualCloneCheckKind(entry: {
  path: string;
  packageKind?: string;
  isDirectory: boolean;
}) {
  if (entry.packageKind === 'sequence') return 'reference';
  if (entry.isDirectory) return null;
  if (traceFile.test(entry.path)) return 'read';
  return referenceFile.test(entry.path) ? 'reference' : null;
}
