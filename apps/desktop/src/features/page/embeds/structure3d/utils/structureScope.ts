import type {
  ChainSequence,
  HighlightGroup,
  LigandInfo,
  ResidueInteractionState,
  ResidueLocation,
  Structure3dAttrs,
} from '../types';

type ChainLike = {
  chain?: string;
  chainId?: string;
  baseChain?: string;
  labelAsymId?: string;
  authAsymId?: string;
  entityId?: string;
};

export function canonicalScopeTokens(values: readonly string[] | undefined): string[] {
  if (!values?.length) return [];
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))].sort();
}

export function hasStructureScope(attrs: Structure3dAttrs | undefined): boolean {
  return (
    canonicalScopeTokens(attrs?.labelAsymIds).length > 0 ||
    canonicalScopeTokens(attrs?.authAsymIds).length > 0 ||
    !!attrs?.pdbEntityId ||
    !!attrs?.assemblyId
  );
}

export function structureScopeKey(attrs: Structure3dAttrs | undefined): string {
  return [
    ...(attrs?.labelAsymIds ?? []).slice().sort(),
    ...(attrs?.authAsymIds ?? []).slice().sort(),
    attrs?.pdbEntityId,
    attrs?.assemblyId,
  ]
    .filter(Boolean)
    .join('|');
}

export function chainScopeMatcher(
  attrs: Structure3dAttrs | undefined
): (item: ChainLike) => boolean {
  if (isComplexScene(attrs)) return () => true;
  const labels = canonicalScopeTokens(attrs?.labelAsymIds);
  const authors = canonicalScopeTokens(attrs?.authAsymIds);
  const entity = attrs?.pdbEntityId?.trim();
  if (!entity && !labels.length && !authors.length) return () => true;
  function matches(scopes: string[], id: string | undefined, item: ChainLike): boolean {
    if (scopes.length === 0) return true;
    if (id) return scopes.includes(id.trim());
    return [item.chainId, item.baseChain, item.chain].some(
      (alias) => alias && scopes.includes(alias.trim())
    );
  }
  return (item) =>
    (!entity || item.entityId === entity) &&
    matches(labels, item.labelAsymId, item) &&
    matches(authors, item.authAsymId, item);
}

export function chainMatchesScopes(item: ChainLike, attrs: Structure3dAttrs | undefined): boolean {
  return chainScopeMatcher(attrs)(item);
}

export function scopedResidueOrNull(
  residue: ResidueLocation | null,
  attrs: Structure3dAttrs | undefined
): ResidueLocation | null {
  if (!residue) return null;
  return chainMatchesScopes(residue, attrs) ? residue : null;
}

export function filterInteractionStateForScopes(
  interactionState: ResidueInteractionState | undefined,
  attrs: Structure3dAttrs | undefined
): ResidueInteractionState {
  const matches = chainScopeMatcher(attrs);
  const hovered = interactionState?.hovered;
  return {
    hovered: hovered && matches(hovered) ? hovered : null,
    selected: (interactionState?.selected ?? []).filter(matches),
  };
}

export function filterSequenceDataForScopes(
  chains: ChainSequence[] | null,
  attrs: Structure3dAttrs | undefined
): ChainSequence[] | null {
  if (!chains) return null;
  if (isComplexScene(attrs)) return chains;
  if (!hasStructureScope(attrs)) return chains;
  return chains.filter(chainScopeMatcher(attrs));
}

export function filterLigandsForScopes(
  ligands: LigandInfo[],
  attrs: Structure3dAttrs | undefined
): LigandInfo[] {
  if (isComplexScene(attrs)) return ligands;
  if (!hasStructureScope(attrs)) return ligands;
  return ligands.filter(chainScopeMatcher(attrs));
}

export function filterHighlightGroupsForScopes(
  groups: readonly HighlightGroup[] | undefined,
  scopedChains: ChainSequence[] | null,
  attrs: Structure3dAttrs | undefined,
  scopedLigands: readonly LigandInfo[] = []
): HighlightGroup[] {
  const source = groups ?? [];
  if (isComplexScene(attrs)) return [...source];
  if (!hasStructureScope(attrs)) return [...source];
  const selectionChainByToken = new Map<string, string>();
  for (const row of [...(scopedChains ?? []), ...scopedLigands]) {
    const selectionChain = row.labelAsymId ?? row.baseChain ?? row.chainId;
    for (const alias of [row.chainId, row.baseChain, row.labelAsymId, row.authAsymId]) {
      const token = alias?.trim();
      if (token) selectionChainByToken.set(token, selectionChain);
    }
  }
  if (!selectionChainByToken.size) return [];

  return source
    .map((group) => ({
      ...group,
      selections: group.selections
        .filter((selection) => selectionChainByToken.has(selection.chain))
        .map((selection) => ({
          ...selection,
          chain: selectionChainByToken.get(selection.chain) ?? selection.chain,
        })),
    }))
    .filter((group) => group.selections.length > 0);
}

function isComplexScene(attrs: Structure3dAttrs | undefined): boolean {
  return attrs?.scene?.sceneKind === 'complex' && (attrs.scene.members?.length ?? 0) > 1;
}
