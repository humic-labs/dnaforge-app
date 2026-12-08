export function sequenceReadBaseAt(
  read: { readonly sequence: string; readonly mixedCalls?: ReadonlyMap<number, string> },
  index: number
): string | undefined {
  return read.sequence[index] ?? read.mixedCalls?.get(index);
}

export function isAlignmentPadding(referenceBase: string, queryBase: string): boolean {
  return referenceBase === '-' && queryBase === '-';
}

export function applyAlignmentGaps(aligned: string, sequence: string): string {
  if (aligned === sequence) return sequence;
  if (aligned.replace(/-/g, '').toUpperCase() !== sequence.toUpperCase()) return aligned;
  let index = 0;
  return aligned.replace(/[^-]/g, () => sequence[index++]);
}
