import { useCallback, useState, type MouseEvent, type MutableRefObject } from 'react';
import type { MolstarPlugin } from '../molstar';
import { useStructure3dStore } from '../store';
import type { ResidueLocation, Structure3dAttrs } from '../types';
import { residueFromContextMenuTarget } from '../utils/contextMenuResidue';
import {
  canonicalResidueLocationForStructureLink,
  type ResidueSelectionLink,
} from '../utils/residueSelectionBridge';
import { filterInteractionStateForScopes, scopedResidueOrNull } from '../utils/structureScope';
import {
  useClickDetection,
  classifyMolstarCanvasPoint,
  residueAtMolstarCanvasPoint,
} from '../hooks';

interface ViewerContextMenuOptions {
  plugin: MolstarPlugin | null;
  attrsRef: MutableRefObject<Structure3dAttrs | undefined>;
  interactionKey: string;
  structureLink: ResidueSelectionLink | undefined | null;
  hasHoveredResidue: boolean;
  selectTarget: (target: ResidueLocation) => void;
  onBlankPrimaryCanvasClick: () => void;
}

export function useViewerContextMenu({
  plugin,
  attrsRef,
  interactionKey,
  structureLink,
  hasHoveredResidue,
  selectTarget,
  onBlankPrimaryCanvasClick,
}: ViewerContextMenuOptions) {
  const [menu, setMenu] = useState<{ x: number; y: number; target: ResidueLocation | null } | null>(
    null
  );
  const closeMenu = useCallback(() => setMenu(null), []);
  const liveInteraction = () =>
    filterInteractionStateForScopes(
      useStructure3dStore.getState().interactionState[interactionKey],
      attrsRef.current
    );

  function openMenu(x: number, y: number, residue: ResidueLocation | null) {
    const scoped = scopedResidueOrNull(residue, attrsRef.current);
    const target =
      (scoped &&
        structureLink &&
        canonicalResidueLocationForStructureLink(structureLink, scoped)) ??
      scoped;
    if (target && liveInteraction().selected.length === 0) selectTarget(target);
    setMenu({ x, y, target });
  }

  function onContextMenuCapture(event: MouseEvent<HTMLDivElement>) {
    const element = event.target instanceof Element ? event.target : null;
    if (element?.closest('[data-testid="structure-context-menu"]')) return;
    event.preventDefault();
    event.stopPropagation();
    if (element?.tagName !== 'CANVAS') {
      openMenu(event.clientX, event.clientY, residueFromContextMenuTarget(event.target));
    }
  }

  const clickHandlers = useClickDetection({
    onRightClick: ({ x, y, target }) =>
      openMenu(x, y, residueAtMolstarCanvasPoint(plugin, target, x, y)),
    onBlankPrimaryCanvasClick,
    classifyPrimaryCanvasClick: ({ target, clientX, clientY }) =>
      classifyMolstarCanvasPoint(plugin, target, clientX, clientY),
    hasHoveredResidue,
    getHasHoveredResidue: () => !!liveInteraction().hovered,
  });
  return { menu, closeMenu, onContextMenuCapture, clickHandlers };
}
