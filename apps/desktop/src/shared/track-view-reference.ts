import { z } from 'zod';
import { SEQUENCE_FILE_EXTENSIONS } from '@waypoint/sequence-utils/sequence-file-types';

const sha256 = z.string().regex(/^[a-f0-9]{64}$/u);
export const fastaCompanionSuffixes = [
  '.fa',
  '.fa.gz',
  '.fasta',
  '.fasta.gz',
  '.fna',
  '.fna.gz',
] as const;
export const isGffReference = (path: string) => /\.gff3?(?:\.gz)?$/iu.test(path);
const id = z.string().min(1).max(2048);

export const trackViewReferenceBindingSchema = z
  .discriminatedUnion('kind', [
    z
      .object({
        kind: z.literal('project-file'),
        scope: id,
        companion: z
          .object({ sha256, extension: z.enum(fastaCompanionSuffixes) })
          .strict()
          .optional(),
        sourceId: id,
        sha256,
        extension: z
          .string()
          .regex(/^\.[a-z0-9]{1,12}(?:\.gz)?$/u)
          .refine(
            (value) =>
              SEQUENCE_FILE_EXTENSIONS.includes(value.slice(1).replace(/\.gz$/, '')) ||
              ['.gff', '.gff3', '.gff.gz', '.gff3.gz'].includes(value)
          ),
      })
      .strict(),
    z
      .object({
        kind: z.literal('prepared-assembly'),
        sourceId: id,
        sequenceIdentity: sha256,
        artifactsSha256: sha256,
        catalog: z.string().regex(/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/u),
        generation: z.string().regex(/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/u),
      })
      .strict(),
  ])
  .refine(
    (binding) =>
      binding.kind !== 'project-file' ||
      isGffReference(binding.extension) === Boolean(binding.companion),
    'GFF references require exactly one companion FASTA revision.'
  );

export type TrackViewReferenceBinding = z.infer<typeof trackViewReferenceBindingSchema>;
export type FileTrackViewReference = Extract<TrackViewReferenceBinding, { kind: 'project-file' }>;
export type TrackViewFileProof =
  | { sourcePath: string; sha256: string }
  | { sessionId: string; sha256: string };

export type PinTrackViewFileRequest = {
  workspaceRoot?: string;
  reference: import('./managed-sequence-document').SequenceDocumentRef;
};
export type PinnedTrackViewFile = { binding: FileTrackViewReference; sourcePath: string };
