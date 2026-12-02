import { useCanvasStore } from '../../canvas/public/store';
import type { Tab } from '../../canvas/public/types';
import type { Structure3dAttrs } from '../../page/public/embeds/structure3d/types';

export interface StructureTabIdentity {
  registrationId: string;
  structureViewId: string;
}

export function matchesStructureTab(
  tab: Tab,
  identity: StructureTabIdentity,
  options: { excludeInspections?: boolean } = {}
): boolean {
  if (tab.type !== 'structure') return false;
  if (options.excludeInspections && tab.structureInspection) return false;
  return (
    tab.entityId === identity.registrationId ||
    tab.initialStructureAttrs?.structureViewIdentity?.structureViewId === identity.structureViewId
  );
}

export function syncStructureTabs(
  identity: StructureTabIdentity,
  next: Structure3dAttrs,
  options: {
    excludeInspections?: boolean;
    retarget?: { entityId: string; label: string };
  } = {}
): { retargetedEntityId?: string } {
  let retargetedEntityId: string | undefined;
  for (const panel of Object.values(useCanvasStore.getState().panels)) {
    for (const tab of panel.tabs) {
      if (!matchesStructureTab(tab, identity, options)) continue;
      if (options.retarget) {
        retargetedEntityId = options.retarget.entityId;
        useCanvasStore.getState().retargetTab(
          panel.id,
          tab.id,
          { type: 'structure', entityId: options.retarget.entityId },
          { label: options.retarget.label, initialStructureAttrs: next }
        );
      } else {
        useCanvasStore.getState().updateTab(panel.id, tab.id, { initialStructureAttrs: next });
      }
    }
  }
  return { retargetedEntityId };
}
