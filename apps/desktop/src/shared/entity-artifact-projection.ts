import { sortJson } from './sorted-json';
import { contentFingerprint } from './content-fingerprint';

export function canonicalEntityArtifactProjection(input: {
  kind: string;
  name: string;
  fields: Record<string, unknown>;
  registrationStatus: string;
  domainStatus: string | null;
  schemaRevisionId: string | null;
  archived: boolean;
}): unknown {
  return sortJson({
    kind: input.kind,
    name: input.name,
    fields: input.fields,
    registrationStatus: input.registrationStatus,
    domainStatus: input.domainStatus,
    schemaRevisionId: input.schemaRevisionId,
    archived: input.archived,
  });
}

export function entityArtifactProjectionFingerprint(
  input: Parameters<typeof canonicalEntityArtifactProjection>[0]
): string {
  return contentFingerprint(JSON.stringify(canonicalEntityArtifactProjection(input)));
}

export function entityArtifactProjectionContent(
  input: Parameters<typeof canonicalEntityArtifactProjection>[0]
): string {
  return JSON.stringify(canonicalEntityArtifactProjection(input));
}

export { sortJson as canonicalEntityArtifactValue };
