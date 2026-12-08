import type { SequenceDesign } from './types';

export function designRecordedInArtifact(
  requested: SequenceDesign,
  recorded: SequenceDesign | undefined
): SequenceDesign {
  if (recorded && recorded.id === requested.id) return recorded;
  return requested;
}
