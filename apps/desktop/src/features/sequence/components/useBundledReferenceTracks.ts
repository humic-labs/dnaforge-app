import { useEffect, useMemo, useRef, useState } from 'react';

import type { AlignmentReferenceIdentity } from '../alignment-header-client';
import {
  attachBundledReferenceTracks,
  bundledReferenceTracksForAssembly,
} from '../bundled-reference-tracks';
import type { DataTrackRestoreIssue } from './usePersistedUcscTracks';

export function useBundledReferenceTracks(input: {
  readonly laneOwnerId: string;
  readonly assemblyId: string;
  readonly assemblyDisplayName?: string;
  readonly datasetVersion?: string;
  readonly references: ReadonlyArray<AlignmentReferenceIdentity>;
  readonly enabled: boolean;
  readonly hasPersistedDataTracks: boolean;
}): { readonly issues: readonly DataTrackRestoreIssue[] } {
  const [issues, setIssues] = useState<readonly DataTrackRestoreIssue[]>([]);
  const attachedScopeRef = useRef<string | null>(null);
  const referencesSignature = useMemo(
    () => JSON.stringify(input.references.map(({ name, length }) => [name, length])),
    [input.references]
  );
  const referencesRef = useRef(input.references);
  referencesRef.current = input.references;
  const hasPersistedDataTracksRef = useRef(input.hasPersistedDataTracks);
  hasPersistedDataTracksRef.current = input.hasPersistedDataTracks;

  const hasBundledTracks = useMemo(
    () =>
      bundledReferenceTracksForAssembly({
        assemblyId: input.assemblyId,
        assemblyDisplayName: input.assemblyDisplayName,
        datasetVersion: input.datasetVersion,
        references: referencesRef.current,
      }).length > 0,
    [input.assemblyDisplayName, input.assemblyId, input.datasetVersion, referencesSignature]
  );

  useEffect(() => {
    if (!input.enabled || hasPersistedDataTracksRef.current || !hasBundledTracks) return;
    if (referencesRef.current.length === 0) return;
    const scopeKey = `${input.laneOwnerId}\u0000${input.assemblyId}`;
    if (attachedScopeRef.current === scopeKey) return;
    attachedScopeRef.current = scopeKey;

    const controller = new AbortController();
    let settled = false;
    void attachBundledReferenceTracks({
      laneOwnerId: input.laneOwnerId,
      assemblyId: input.assemblyId,
      assemblyDisplayName: input.assemblyDisplayName,
      datasetVersion: input.datasetVersion,
      references: referencesRef.current,
      signal: controller.signal,
    }).then((result) => {
      if (controller.signal.aborted) return;
      settled = true;
      setIssues(result.errors);
    });

    return () => {
      controller.abort();
      if (!settled && attachedScopeRef.current === scopeKey) {
        attachedScopeRef.current = null;
      }
    };
  }, [
    hasBundledTracks,
    input.assemblyDisplayName,
    input.assemblyId,
    input.datasetVersion,
    input.enabled,
    input.laneOwnerId,
    referencesSignature,
  ]);

  return { issues };
}
