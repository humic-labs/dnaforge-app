import type {
  ChainSequence,
  StructureComplexMember,
  StructureMemberSelection,
  StructureScene,
  StructureViewState,
} from '../types';

export function defaultDetailMemberIds(scene: StructureScene | undefined): string[] {
  return scene?.queryAnchor.memberId ? [scene.queryAnchor.memberId] : [];
}

export function effectiveDetailMemberIds(
  scene: StructureScene | undefined,
  view: StructureViewState | undefined
): string[] {
  return view?.detailMemberIds === undefined
    ? defaultDetailMemberIds(scene)
    : sanitizeDetailIds(view.detailMemberIds);
}

export function setDetailMemberVisibility(
  view: StructureViewState,
  scene: StructureScene | undefined,
  memberId: string,
  visible: boolean
): StructureViewState {
  if (!isValidDetailId(memberId)) return sanitizeStructureViewDetailIds(view);
  const detailIds = new Set(effectiveDetailMemberIds(scene, view));
  if (visible) detailIds.add(memberId);
  else detailIds.delete(memberId);
  return {
    ...view,
    detailMemberIds: [...detailIds],
  };
}

export function effectiveDetailChainInstanceIds(
  view: StructureViewState | undefined
): string[] | undefined {
  return view?.detailChainInstanceIds === undefined
    ? undefined
    : sanitizeDetailIds(view.detailChainInstanceIds);
}

export function setDetailChainInstanceVisibility(
  view: StructureViewState,
  chainInstanceId: string,
  visible: boolean,
  currentVisibleChainInstanceIds: readonly string[]
): StructureViewState {
  if (!isValidDetailId(chainInstanceId)) return sanitizeStructureViewDetailIds(view);
  const detailIds = new Set(
    sanitizeDetailIds(view.detailChainInstanceIds ?? currentVisibleChainInstanceIds)
  );
  if (visible) detailIds.add(chainInstanceId);
  else detailIds.delete(chainInstanceId);
  return {
    ...view,
    detailChainInstanceIds: [...detailIds],
  };
}

export function isChainInDetailedMembers(input: {
  chain: ChainSequence;
  scene?: StructureScene;
  view?: StructureViewState;
}): boolean {
  const scene = input.scene;
  if (!scene) return true;
  const detailIds = new Set(effectiveDetailMemberIds(scene, input.view));
  if (detailIds.size === 0) return false;
  return scene.members.some(
    (member) => detailIds.has(member.memberId) && chainMatchesMember(input.chain, member)
  );
}

export function detailMemberForChain(
  chain: ChainSequence,
  scene: StructureScene | undefined
): StructureScene['members'][number] | undefined {
  if (!scene) return undefined;
  return scene.members.find(
    (member) => member.kind !== 'water' && chainMatchesMember(chain, member)
  );
}

export function chainMatchesMember(
  chain: ChainSequence,
  member: StructureScene['members'][number]
): boolean {
  return rankForSelection(member.selection, member)(chain) < 2;
}

export function orderChainsForStructureTable(
  chains: readonly ChainSequence[],
  scene: StructureScene | undefined
): ChainSequence[] {
  if (!scene) return [...chains];

  const queryMember = scene.members.find(
    (member) => member.memberId === scene.queryAnchor.memberId
  );
  const activeFocusMember =
    scene.activeFocus && scene.activeFocus.memberId !== scene.queryAnchor.memberId
      ? scene.members.find((member) => member.memberId === scene.activeFocus?.memberId)
      : undefined;

  const targetRank = rankForSelection(scene.queryAnchor.targetSelection);
  const queryRank = queryMember && rankForSelection(queryMember.selection, queryMember);
  const focusRank =
    activeFocusMember && rankForSelection(activeFocusMember.selection, activeFocusMember);
  const queryEntityIds = new Set([
    ...(scene.queryAnchor.targetSelection.entityIds ?? []),
    ...(queryMember?.selection.entityIds ?? []),
    ...(queryMember?.pdbEntityId ? [queryMember.pdbEntityId] : []),
  ]);
  const occurrences = new Map<ChainSequence, number>();
  for (const chain of chains) occurrences.set(chain, (occurrences.get(chain) ?? 0) + 1);
  const groups: ChainSequence[][] = [[], [], [], [], []];
  for (const [chain, count] of occurrences) {
    const group = groups[rank(chain)];
    for (let i = 0; i < count; i++) group.push(chain);
  }
  return groups.flat();

  function rank(chain: ChainSequence): number {
    const target = targetRank(chain);
    if (target < 2) return target;
    if (chain.entityId && queryEntityIds.has(chain.entityId)) return 1;
    if (queryRank && queryRank(chain) < 2) return 2;
    if (focusRank && focusRank(chain) < 2) return 3;
    return 4;
  }
}

function rankForSelection(
  selection: StructureMemberSelection,
  member?: StructureComplexMember
): (chain: ChainSequence) => 0 | 1 | 2 {
  const entityIds = new Set(
    selection.entityIds ?? (member?.pdbEntityId ? [member.pdbEntityId] : [])
  );
  const labelAsymIds = new Set(selection.labelAsymIds ?? member?.labelAsymIds ?? []);
  const authAsymIds = new Set(selection.authAsymIds ?? member?.authAsymIds ?? []);
  const chainIds = new Set(selection.chainIds ?? []);
  const hasExplicitScope = labelAsymIds.size > 0 || authAsymIds.size > 0;
  return (chain) => {
    if (labelAsymIds.has(chain.labelAsymId || chain.chainId)) return 0;
    const authCandidates = chain.authAsymId ? [chain.authAsymId] : [chain.baseChain, chain.chainId];
    if (authCandidates.some((id) => id && authAsymIds.has(id))) return 0;
    if (hasExplicitScope) return 2;
    if (chainIds.size) {
      return [chain.chainId, chain.labelAsymId, chain.authAsymId, chain.baseChain].some(
        (id) => id && chainIds.has(id)
      )
        ? 0
        : 2;
    }
    return chain.entityId && entityIds.has(chain.entityId) ? 1 : 2;
  };
}

function sanitizeDetailIds(ids: readonly unknown[] | undefined): string[] {
  if (!ids) return [];
  return ids.filter(isValidDetailId);
}

function isValidDetailId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function sanitizeStructureViewDetailIds(view: StructureViewState): StructureViewState {
  const detailMemberIds =
    view.detailMemberIds === undefined ? undefined : sanitizeDetailIds(view.detailMemberIds);
  const detailChainInstanceIds =
    view.detailChainInstanceIds === undefined
      ? undefined
      : sanitizeDetailIds(view.detailChainInstanceIds);
  return {
    ...view,
    ...(detailMemberIds === undefined ? {} : { detailMemberIds }),
    ...(detailChainInstanceIds === undefined ? {} : { detailChainInstanceIds }),
  };
}
