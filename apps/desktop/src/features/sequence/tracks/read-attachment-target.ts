import { sequenceDocumentKey } from '../../../shared/managed-sequence-document';
import { useCanvasStore } from '../../canvas/public/store';

export function captureReadAttachmentTarget(documentId: string) {
  const canvas = useCanvasStore.getState();
  const panel = canvas.focusedPanelId ? canvas.panels[canvas.focusedPanelId] : undefined;
  const tab = panel?.tabs.find((item) => item.id === panel.activeTabId);
  const source = tab?.sequenceDocument && sequenceDocumentKey(tab.sequenceDocument);
  if (!tab || !source || (source !== documentId && tab.entityId !== documentId))
    return { ownerId: documentId, isOpen: () => true };
  return {
    ownerId: tab.id,
    isOpen: () =>
      Object.values(useCanvasStore.getState().panels).some((candidate) =>
        candidate.tabs.some(
          (item) =>
            item.id === tab.id &&
            item.sequenceDocument &&
            sequenceDocumentKey(item.sequenceDocument) === source
        )
      ),
  };
}
