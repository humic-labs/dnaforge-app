export interface ReferenceContentIdentity {
  readonly sequenceIdentity: string;
  readonly annotationIdentity: string;
}

export interface ReferenceVersionIdentity extends ReferenceContentIdentity {
  readonly bundleFingerprint: string;
  readonly assetGenerations: readonly Readonly<{
    sourceFingerprint: string;
    inventoryFingerprint: string;
  }>[];
}

export function savedReferenceContentIdentity(
  saved: Readonly<{
    sequenceIdentity?: string;
    annotationIdentity?: string;
    bundleFingerprint?: string | null;
    sourceFingerprint?: string | null;
    inventoryFingerprint?: string | null;
  }>,
  history: readonly ReferenceVersionIdentity[] = []
): ReferenceContentIdentity | null {
  if (saved.sequenceIdentity && saved.annotationIdentity)
    return {
      sequenceIdentity: saved.sequenceIdentity,
      annotationIdentity: saved.annotationIdentity,
    };
  const matches = history.filter(
    (version) =>
      version.bundleFingerprint === saved.bundleFingerprint &&
      version.assetGenerations.some(
        (generation) =>
          generation.sourceFingerprint === saved.sourceFingerprint &&
          generation.inventoryFingerprint === saved.inventoryFingerprint
      )
  );
  const first = matches[0];
  return first &&
    matches.every(
      (candidate) =>
        candidate.sequenceIdentity === first.sequenceIdentity &&
        candidate.annotationIdentity === first.annotationIdentity
    )
    ? first
    : null;
}
