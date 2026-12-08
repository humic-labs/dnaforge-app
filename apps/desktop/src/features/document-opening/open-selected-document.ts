import { isFastaSource } from '../../shared/preserved-fasta';
import {
  toUserMessage,
  userMessage,
  userMessageWithValues,
  userMessageValue,
} from '@waypoint/user-messages';
import { isBrowserOnly, isHostedBrowserRuntime } from '../../utils/environment';
import { useToastStore } from '../../stores/toast-store';
import type { TabType } from '../canvas/types';
import { useCanvasStore } from '../canvas/store';
import {
  cancelledDocumentOpen,
  type DocumentOpenResult,
  type OpenStrategy,
} from '../canvas/document-presentation';
import {
  bindElectronWorkspaceSessionTab,
  closeElectronWorkspaceSessionFile,
  openElectronWorkspaceSessionFile,
} from '../workspace-session/public/electron-session';
import {
  awaitTrackViewPresentation,
  openDocument,
  resolveFileDocumentKindFromSource,
} from './open-document';
import { inferCatalogFileKind } from '../../shared/catalog-file-kind';
import { TRACK_VIEW_SUFFIX } from '../../shared/track-view';
import { isLargeFastqForTextPreview } from '../../shared/text-file-limits';
import { checkDocumentBeforeOpen } from './check-document-open';
import { platform } from '../../platform';
import {
  admitGenomeViewFileOpen,
  finishGenomeViewFileOpen,
  pendingGenomeViewFileOpen,
  requestGenomeViewFileOpen,
} from '../sequence/public/genome-view-open-request';

const latestOpenByPlacement = new Map<string, number>();
let nextOpenId = 0;

function placementKey(placement: OpenStrategy): string {
  return placement.kind === 'panel' ? `panel:${placement.panelId}` : placement.kind;
}

export async function openSelectedDocument(
  path: string,
  tabType: TabType,
  label?: string,
  signal?: AbortSignal,
  placement: OpenStrategy = { kind: 'focused' }
): Promise<DocumentOpenResult> {
  if (signal?.aborted) return cancelledDocumentOpen();
  const openId = ++nextOpenId;
  const placementOwner = placementKey(placement);
  latestOpenByPlacement.set(placementOwner, openId);
  const superseded = () => latestOpenByPlacement.get(placementOwner) !== openId;
  let sessionPath: string | null = null;
  let pendingTrackView: ReturnType<typeof pendingGenomeViewFileOpen> = null;
  let trackViewOpening: { promise: Promise<string | null>; previousIds: Set<string> } | null = null;
  let acceptedTabType: TabType = path.endsWith(TRACK_VIEW_SUFFIX) ? 'sequence' : tabType;
  let legacyFasta = false;
  const name = userMessageValue(label || path.split(/[\\/]/).at(-1) || 'This file');
  try {
    if (isFastaSource(path)) {
      const sourceKind = await resolveFileDocumentKindFromSource({ kind: 'file', path, tabType });
      if (sourceKind === 'protein' || sourceKind === 'sequence') acceptedTabType = sourceKind;
      if (sourceKind === 'fasta-collection') acceptedTabType = 'file';
      legacyFasta = sourceKind === 'legacy-fasta';
    }
    if (acceptedTabType === 'sequence' && inferCatalogFileKind(path) === 'fastq') {
      const stat = await platform().fs.stat(path).catch(() => undefined);
      if (stat?.isFile && isLargeFastqForTextPreview(path, stat.size)) acceptedTabType = 'text';
    }
    if (signal?.aborted) return cancelledDocumentOpen();
    if (acceptedTabType === 'sequence' && path.endsWith(TRACK_VIEW_SUFFIX)) {
      const previousIds = new Set(
        Object.values(useCanvasStore.getState().panels).flatMap((panel) =>
          panel.tabs.map((tab) => tab.id)
        )
      );
      trackViewOpening = {
        promise: requestGenomeViewFileOpen(path, placement, signal, label, 'pending'),
        previousIds,
      };
      pendingTrackView = pendingGenomeViewFileOpen();
      if (platform().workspace?.checkDocument) {
        const availability = await checkDocumentBeforeOpen(path);
        if (signal?.aborted) {
          if (pendingTrackView) finishGenomeViewFileOpen(null, pendingTrackView.id);
          return cancelledDocumentOpen();
        }
        if (availability.state === 'blocked') {
          if (pendingTrackView) finishGenomeViewFileOpen(null, pendingTrackView.id);
          return { status: 'blocked', message: availability.reason };
        }
      }
    }
    const shouldOpenWorkspaceSession =
      !legacyFasta &&
      !isBrowserOnly() &&
      (isHostedBrowserRuntime() || acceptedTabType === 'sequence');
    if (shouldOpenWorkspaceSession) sessionPath = await openElectronWorkspaceSessionFile(path);
  } catch (error) {
    if (pendingTrackView) finishGenomeViewFileOpen(null, pendingTrackView.id);
    if (signal?.aborted) return cancelledDocumentOpen();
    const message =
      error instanceof Error ? error.message : 'The project file could not be verified.';
    console.error('[openSelectedDocument] Project verification failed:', {
      path,
      message,
      stack: error instanceof Error ? error.stack : undefined,
    });
    useToastStore
      .getState()
      .addToast(userMessageWithValues('document.verificationFailed', { name }), {
        definition: 'app-the-project-file-could-not-be-verified',
      });
    return { status: 'blocked', message };
  }
  if (signal?.aborted || (pendingTrackView && !admitGenomeViewFileOpen(pendingTrackView))) {
    if (sessionPath) closeElectronWorkspaceSessionFile(sessionPath, path);
    return cancelledDocumentOpen();
  }
  const result = trackViewOpening
    ? await awaitTrackViewPresentation(trackViewOpening.promise, trackViewOpening.previousIds)
    : await openDocument({
        signal,
        superseded,
        target: { kind: 'file', path, tabType: acceptedTabType },
        label,
        placement,
        source: 'file_tree',
      });
  if (pendingTrackView)
    finishGenomeViewFileOpen(
      result.status === 'presented' ? result.tabId : null,
      pendingTrackView.id
    );
  if (result.status === 'presented') {
    if (sessionPath) bindElectronWorkspaceSessionTab(result.tabId, sessionPath, path);
    return result;
  }
  if (sessionPath) closeElectronWorkspaceSessionFile(sessionPath, path);
  if (result.status === 'blocked') return result;
  if ('message' in result) {
    console.error('[openSelectedDocument] Document opening failed:', {
      path,
      status: result.status,
      message: result.message,
    });
    const message = toUserMessage(result.message, 'operation.failed');
    useToastStore
      .getState()
      .addToast(
        message === userMessage('operation.failed')
          ? userMessageWithValues('document.namedOpenFailed', { name })
          : message,
        {
          definition: 'project-verification-failed',
        }
      );
  }
  return result;
}
