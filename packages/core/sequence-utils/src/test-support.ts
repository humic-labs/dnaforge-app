import type { AnnotatedSequence } from './types';

type TestSequenceInput = Pick<AnnotatedSequence, 'id' | 'name' | 'sequence'> &
  Partial<Pick<AnnotatedSequence, 'length' | 'circular' | 'annotations'>>;

export function testSequenceRecord({
  id,
  name,
  sequence,
  length = sequence.length,
  circular = false,
  annotations = [],
}: TestSequenceInput) {
  return { id, name, sequence, length, circular, annotations };
}
