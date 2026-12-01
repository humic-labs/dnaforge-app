import { UserMessageError } from '@waypoint/user-messages';
import { getCurrentWorkspaceScope, useWorkspaceStore } from '../../stores/workspaceStore';
import { createEntityReference, getEntityReference } from '../../db/entity-references';
import type { Structure3dAttrs } from '../page/public/embeds/structure3d/types';
import { useCanvasStore } from '../canvas/public/store';
import { useChatStore } from './hooks/useChat';
import { createAskAiSelectionReference, type AskAiSelectionInput } from './ask-ai-about-selection';
import { resolveMolecularViewerSubject } from '../../shared/molecular-reference';

async function referenceForViewer({
  structureViewId,
  attrs,
  selection,
  workspaceRoot,
}: {
  structureViewId: string;
  attrs: Structure3dAttrs;
  selection: AskAiSelectionInput | null;
  workspaceRoot: string | null;
}) {
  const subject = resolveMolecularViewerSubject(structureViewId, attrs);
  const sourceFolder = useWorkspaceStore
    .getState()
    .folders.find((folder) => folder.path === workspaceRoot);
  if (subject.kind === 'structure' && (attrs.source === 'file' || sourceFolder?.pinned)) {
    if (selection)
      return createAskAiSelectionReference({ ...selection, workspaceRootPath: workspaceRoot });
    return createEntityReference({
      entityType: 'structure',
      displayLabel: attrs.label?.trim() || attrs.title?.trim() || 'Current structure',
      locator: `entity://structure/${subject.structureId}`,
      data: null,
      deepLinkParams: null,
      source: 'user',
      workspaceScope: getCurrentWorkspaceScope(),
      workspaceRootPath: workspaceRoot,
    });
  }
  if (sourceFolder?.pinned) throw new UserMessageError('molecular.readOnlyViewChat');
  const { handleMolSaveView } = await import('../agent-bridge/public/structure-tools');
  const captured = await handleMolSaveView({
    structureViewId,
    title: attrs.label?.trim() || attrs.title?.trim() || 'Current molecular view',
    caption: attrs.description ?? '',
    evidence: [],
    ...(workspaceRoot ? { destinationProject: workspaceRoot } : {}),
  });
  if (!captured.ok) throw Error(captured.error);
  const documentReference = captured.activeViewReference ?? captured.documentReference;
  if (selection) {
    if (selection.entityType !== 'structure')
      throw Error('A molecular document selection requires native residue identities.');
    return createAskAiSelectionReference({
      ...selection,
      molecularViewTarget: undefined,
      molecularDocumentReference: documentReference,
      workspaceRootPath: workspaceRoot,
    });
  }
  const { molecularDocumentReferenceRecord } =
    await import('../../shared/molecular-document-reference');
  return (
    (captured.referenceId ? await getEntityReference(captured.referenceId) : null) ??
    molecularDocumentReferenceRecord(
      captured.documentReference,
      captured.title,
      crypto.randomUUID(),
      workspaceRoot
    )
  );
}

export async function askAiAboutStructureView({
  structureViewId,
  attrs,
  selection,
  workspaceRoot,
  sourcePanelId,
}: {
  structureViewId: string;
  attrs: Structure3dAttrs;
  selection: AskAiSelectionInput | null;
  workspaceRoot: string | null;
  sourcePanelId?: string;
}) {
  const sourcePane = sourcePanelId ?? useCanvasStore.getState().focusedPanelId ?? undefined;
  const reference = await referenceForViewer({ structureViewId, attrs, selection, workspaceRoot });
  useChatStore.getState().setPendingAskAiPicker({
    contextKind: selection
      ? 'selection'
      : reference.entity_type === 'structure'
        ? 'structure'
        : 'view',
    reference,
    chatWorkspacePath: workspaceRoot,
    sourcePanelId: sourcePane,
  });
  return reference;
}
