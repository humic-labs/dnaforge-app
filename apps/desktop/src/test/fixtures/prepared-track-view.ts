import { trackViewFixture } from '../../shared/track-view-fixture';
import { validateTrackViewDocument, type TrackViewDocument } from '../../shared/track-view';

const plasmid = 'local-1234567890abcdef12345678';
const assemblies = new Map([
  [plasmid, { chrom: 'pUC19', length: 2686, sequenceIdentity: 'a'.repeat(64) }],
  ['NC_000913.3', { chrom: 'NC_000913.3', length: 4_641_652, sequenceIdentity: 'c'.repeat(64) }],
  ['ref-a', { chrom: 'chr1', length: 100, sequenceIdentity: 'd'.repeat(64) }],
]);

function fixtureAssembly(id: string) {
  const assembly = assemblies.get(id);
  if (!assembly) throw Error('The fixture assembly is unavailable.');
  return assembly;
}

export function preparedTrackViewFixture(id?: string, assemblyId = plasmid) {
  const original = validateTrackViewDocument(trackViewFixture(id));
  const { chrom, length, sequenceIdentity } = fixtureAssembly(assemblyId);
  return validateTrackViewDocument({
    ...original,
    reference: {
      ...original.reference,
      assemblyId,
      chromosomes: [{ chrom, length }],
      sequenceIdentity,
      annotationIdentity: 'b'.repeat(64),
    },
    viewport: original.viewport.end0 <= length ? original.viewport : { start0: 0, end0: length },
  });
}

export function bindFixtureReference(reference: TrackViewDocument['reference']) {
  const { assemblyId, sequenceIdentity } = reference;
  const assembly = fixtureAssembly(assemblyId);
  if (!sequenceIdentity) throw Error('The saved view has no verified reference sequence identity.');
  if (sequenceIdentity !== assembly.sequenceIdentity)
    throw Error('The reference revision is unavailable.');
  return {
    binding: {
      kind: 'prepared-assembly' as const,
      sourceId: assemblyId,
      sequenceIdentity,
      catalog: 'test',
      generation: 'original',
      artifactsSha256: '1'.repeat(64),
    },
    entry: { id: assemblyId, members: [{ chrom: assembly.chrom, lengthBp: assembly.length }] },
  };
}
