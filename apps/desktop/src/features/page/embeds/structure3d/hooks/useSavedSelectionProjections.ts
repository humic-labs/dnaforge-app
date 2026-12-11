'use client';

import { useEffect, useMemo, useState } from 'react';
import type {
  ChainSequence,
  HighlightGroup,
  LigandInfo,
  Structure3dAttrs,
  SavedSelectionViewRef,
  StructureCoordinateArtifactRef,
} from '../types';
import { loadSavedSelectionProjectionsFromFolders } from '../utils/savedSelectionPersistence';

import { filterHighlightGroupsForScopes } from '../utils/structureScope';

const EMPTY_PROJECTION: { groups: HighlightGroup[]; errors: string[] } = { groups: [], errors: [] };

export function useSavedSelectionProjections(
  workspaceFolders: ReadonlyArray<{ path: string }>,
  refs: ReadonlyArray<SavedSelectionViewRef> | undefined,
  structureArtifactRef: StructureCoordinateArtifactRef | undefined
) {
  const [state, setState] = useState(EMPTY_PROJECTION);

  useEffect(() => {
    const currentRefs = refs ?? [];
    if (currentRefs.length === 0) {
      setState(EMPTY_PROJECTION);
      return;
    }
    if (workspaceFolders.length === 0) {
      setState({
        groups: EMPTY_PROJECTION.groups,
        errors: currentRefs.map(
          (ref) => `${ref.selectionId}: project unavailable for saved selection`
        ),
      });
      return;
    }
    let cancelled = false;
    void loadSavedSelectionProjectionsFromFolders(
      workspaceFolders,
      currentRefs,
      structureArtifactRef
    ).then((result) => {
      if (cancelled) return;
      setState({
        groups: result.groups,
        errors: result.errors.map(({ ref, error }) => `${ref.selectionId}: ${error}`),
      });
    });
    return () => {
      cancelled = true;
    };
  }, [workspaceFolders, refs, structureArtifactRef]);

  return state;
}

export function useViewerHighlightGroups(
  attrs: Structure3dAttrs | undefined,
  savedGroups: readonly HighlightGroup[],
  chains: ChainSequence[] | null,
  ligands: LigandInfo[],
  extraGroups?: readonly HighlightGroup[]
) {
  const mergedHighlightGroups = useMemo(
    () => [...(attrs?.highlightGroups ?? []), ...savedGroups, ...(extraGroups ?? [])],
    [attrs?.highlightGroups, savedGroups, extraGroups]
  );
  const activeGroups = useMemo(() => {
    const savedIds = new Set(attrs?.savedSelectionRefs?.map((ref) => ref.selectionId));
    return mergedHighlightGroups.filter((group) => !savedIds.has(group.id));
  }, [attrs?.savedSelectionRefs, mergedHighlightGroups]);
  const scopedHighlightGroups = useMemo(
    () => filterHighlightGroupsForScopes(activeGroups, chains, attrs, ligands),
    [activeGroups, chains, attrs, ligands]
  );
  return { mergedHighlightGroups, scopedHighlightGroups };
}
