import { createHash } from 'node:crypto';
import { isBinarySequencePath, parseSequenceFileAsDocument } from '../shared/parse-sequence-file';
import { fingerprintSequenceDataLayerAnnotations } from '../shared/sequence-data-layer-annotations';
import type { SequenceDataLayerTargetSnapshot } from '../shared/sequence-data-layer';

export async function sequenceDataLayerTargetFromBytes(
  documentId: string,
  sourcePath: string,
  bytes: Uint8Array
): Promise<SequenceDataLayerTargetSnapshot> {
  const input = isBinarySequencePath(sourcePath)
    ? bytes
    : new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const sequence = parseSequenceFileAsDocument(input, sourcePath).sequence;
  const annotations = sequence.annotations.flatMap((annotation) => {
    const id =
      annotation.canonicalIdentity ??
      annotation.sourceId ??
      annotation.qualifiers?.locus_tag?.[0] ??
      annotation.qualifiers?.ID?.[0];
    return id
      ? [
          {
            id,
            start0: annotation.start - 1,
            end0: annotation.end,
            qualifiers: annotation.qualifiers,
            ...(annotation.name ? { featureName: annotation.name } : {}),
            ...(annotation.type ? { featureType: annotation.type } : {}),
          },
        ]
      : [];
  });
  return {
    documentId,
    sequenceFingerprint: `sha256:${createHash('sha256').update(sequence.sequence.toUpperCase()).digest('hex')}`,
    annotationFingerprint: await fingerprintSequenceDataLayerAnnotations(annotations),
    length: sequence.sequence.length,
    annotations,
  };
}
