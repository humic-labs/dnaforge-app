export function createdReferenceMetadata<Source extends 'ai' | 'user'>(source: Source, timestamp?: number) {
  return {
    source,
    status: 'created',
    created_at: timestamp ?? Date.now(),
    updated_at: timestamp ?? Date.now(),
  } as const;
}
