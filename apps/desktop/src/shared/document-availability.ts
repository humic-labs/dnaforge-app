import { z } from 'zod';
import { documentReadFailureCode } from './document-read-failure';

// A path or catalog entry identifies what to try opening. Only the owning
// reader can return "ready". A readiness result applies to the bytes it read.
const literalDocumentKind = z.enum(['pdf', 'image', 'table', 'html']);
export type LiteralDocumentKind = z.infer<typeof literalDocumentKind>;

export function isLiteralDocumentKind(value: unknown): value is LiteralDocumentKind {
  return literalDocumentKind.safeParse(value).success;
}
const documentKind = z.enum([
  ...literalDocumentKind.options,
  'molecular-document',
  'structure',
  'sequence',
  'protein',
  'notebook',
  'design',
  'primer',
  'entity',
  'selection',
  'sequence-package',
  'table-package',
  'text',
  'protocol',
  'protocol-run',
  'track-view',
]);
export type TypedDocumentKind = z.infer<typeof documentKind>;

const sequencePackagePreview = z.object({
  documentId: z.string(),
  name: z.string(),
  productPath: z.string(),
  schemaName: z.string().optional(),
});

export const documentAvailabilitySchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('unchecked') }),
  z.object({
    state: z.literal('needs-index'),
    kind: z.literal('sequence'),
    revision: z.string(),
    paths: z.array(z.string()).optional(),
  }),
  z.object({
    state: z.literal('ready'),
    kind: documentKind,
    revision: z.string(),
    paths: z.array(z.string()).optional(),
    sequencePackage: sequencePackagePreview.optional(),
  }),
  z.object({
    state: z.literal('blocked'),
    code: documentReadFailureCode,
    reason: z.string(),
    recognized: z.boolean(),
    paths: z.array(z.string()).optional(),
  }),
]);
export type DocumentAvailability = z.infer<typeof documentAvailabilitySchema>;
export type DocumentAvailabilityProbe =
  | DocumentAvailability
  | {
      state: 'inspect-design-draft';
      designId: string;
      revision: string;
      paths: string[];
    }
  | {
      state: 'inspect';
      kind: LiteralDocumentKind;
      path: string;
      revision: string;
      paths: string[];
    };
export type DocumentAvailabilityRequest = Readonly<{
  workspaceRoot?: string;
  path: string;
  package?: boolean;
  literalKind?: LiteralDocumentKind;
  previewLargeFastq?: boolean;
}>;

export function opensWithReaderNotice(
  availability: DocumentAvailability | { state: 'checking' } | undefined,
  kind: string | null | undefined
): boolean {
  if (availability?.state !== 'blocked') return false;
  if (kind === 'table') return availability.code === 'malformed';
  return (
    kind === 'sequence' &&
    availability.recognized &&
    (availability.code === 'malformed' || availability.code === 'newer-format')
  );
}

export function canOpenDocument(
  availability: DocumentAvailability | { state: 'checking' } | undefined,
  kind?: string | null
) {
  return availability?.state !== 'blocked' || opensWithReaderNotice(availability, kind);
}
