export interface AlignmentSample {
  id: string;
  label: string;
}

export function readAlignmentSample(value: unknown): AlignmentSample | undefined {
  if (value === undefined) return undefined;
  if (
    !value ||
    typeof value !== 'object' ||
    !('id' in value) ||
    typeof value.id !== 'string' ||
    !value.id.trim() ||
    value.id.length > 256 ||
    !('label' in value) ||
    typeof value.label !== 'string' ||
    !value.label.trim() ||
    value.label.length > 256
  )
    throw new Error('Invalid alignment sample.');
  return { id: value.id, label: value.label };
}
