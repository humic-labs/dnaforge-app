import { isSourceDocumentMarkerPath } from '../../shared/source-document-package';
import { isFastaSource, isPreservedFasta } from '../../shared/preserved-fasta';
import {
  getTabTypeForFile,
  isMolecularDocumentFile,
  typedDocumentKindForPath,
} from '../../utils/fileTypes';
import { isAdoptableMarkdownPath } from '../../shared/markdown-notebook';
import { platform } from '../../platform';
import { findWorkspaceRootForPath } from '../../db/workspace-catalog';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { inferCatalogFileKind } from '../../shared/catalog-file-kind';
import { resolveNativeFastaSourceAuthority } from '../../services/native-catalog-destination';
import { isEntityArtifactPath } from '../../shared/entity-artifact';
import { presentDocument } from '../canvas/present-document';
import { useCanvasStore } from '../canvas/store';
import {
  cancelledDocumentOpen,
  type DocumentOpenResult,
} from '../canvas/document-presentation';
import type { TabType } from '../canvas/types';
import type { OpenDocumentRequest, OpenFileDocumentRequest } from './types';
import { registerPendingReadableContent } from '../../lib/readable-content-telemetry';
import { beginPdfRead } from '../pdf/public/telemetry';
import { TRACK_VIEW_SUFFIX } from '../../shared/track-view';
import { isLiteralDocumentKind, opensWithReaderNotice } from '../../shared/document-availability';
import {
  documentReadError,
  documentReadReason,
  isDocumentReadReason,
} from '../../shared/document-read-failure';
import { requestGenomeViewFileOpen } from '../sequence/public/genome-view-open-request';
import { beginImageOpenRequest, admitImageOpen } from './image-view-lifecycle';
import { resolveFilesystemDocumentTarget } from './filesystem-target';
import { prepareDocumentOpen } from './check-document-open';
import { stageLiteralOpenSnapshot, type LiteralOpenSnapshot } from './literal-open-snapshot';

type FileHandler = (request: OpenFileDocumentRequest) => Promise<DocumentOpenResult>;
type TrackViewOpenRequest = Pick<OpenDocumentRequest, 'signal' | 'placement' | 'label'>;
type FileDocumentKind =
  | 'fasta-collection'
  | 'legacy-fasta'
  | 'track-view'
  | 'molecular-document'
  | 'entity'
  | 'sequence'
  | 'structure'
  | 'page'
  | 'design'
  | 'primer'
  | 'protein'
  | 'text'
  | 'file'
  | 'pdf'
  | 'scientific-document'
  | 'image'
  | 'html'
  | 'table';

const openWorkspace: FileHandler = async (request) =>
  (await import('../page/open-workspace-document')).openWorkspaceDocument(request);

async function openLiteral(
  request: OpenFileDocumentRequest,
  admittedKind?: 'protein'
): Promise<DocumentOpenResult> {
  if (request.signal?.aborted) return cancelledDocumentOpen();
  const type = admittedKind ?? resolveFileDocumentKind(request.target);
  if (
    type === null ||
    type === 'entity' ||
    type === 'track-view' ||
    type === 'molecular-document' ||
    type === 'fasta-collection' ||
    type === 'legacy-fasta'
  )
    return { status: 'unsupported', message: 'Unsupported document view.' };
  const rollback =
    request.initialLiteral?.kind === type
      ? stageLiteralOpenSnapshot(request.target.path, request.initialLiteral)
      : undefined;
  let result: DocumentOpenResult;
  try {
    result = presentDocument(
      { type, entityId: request.target.path, label: request.label },
      request.placement
    );
  } catch (error) {
    rollback?.();
    throw error;
  }
  if (result.status !== 'presented') rollback?.();
  if (result.status === 'presented' && admittedKind === 'protein') {
    const tab = useCanvasStore
      .getState()
      .panels[result.panelId]?.tabs.find((candidate) => candidate.id === result.tabId);
    if (tab?.legacyFasta)
      useCanvasStore.getState().updateTab(result.panelId, result.tabId, { legacyFasta: undefined });
  }
  if (result.status === 'presented' && type !== 'image') {
    registerPendingReadableContent({ contentKey: request.target.path, tabId: result.tabId });
    if (type === 'pdf') {
      try {
        beginPdfRead(result.tabId);
      } catch {}
    }
  }
  return result;
}

async function openTrackViewTarget(
  id: string,
  request: TrackViewOpenRequest
): Promise<DocumentOpenResult> {
  if (request.signal?.aborted) return cancelledDocumentOpen();
  const previousIds = new Set(
    Object.values(useCanvasStore.getState().panels).flatMap((panel) =>
      panel.tabs.map((tab) => tab.id)
    )
  );
  return awaitTrackViewPresentation(
    requestGenomeViewFileOpen(id, request.placement, request.signal, request.label),
    previousIds
  );
}

export async function awaitTrackViewPresentation(
  opening: Promise<string | null>,
  previousIds: ReadonlySet<string>
): Promise<DocumentOpenResult> {
  const tabId = await opening;
  if (!tabId) return cancelledDocumentOpen();
  const panel = Object.values(useCanvasStore.getState().panels).find((candidate) =>
    candidate.tabs.some((tab) => tab.id === tabId)
  );
  return panel
    ? {
        status: 'presented',
        tabId,
        panelId: panel.id,
        tabType: 'sequence',
        disposition: previousIds.has(tabId) ? 'reused' : 'created',
        content: 'loading',
      }
    : cancelledDocumentOpen();
}

const openSequence: FileHandler = async (request) =>
  (await import('../sequence/openSequenceFile')).openSequenceFileResult({
    ...request.sequenceOptions,
    filePath: request.target.path,
    label: request.label,
    strategy: request.placement,
    signal: request.signal,
    sourceSurface: request.source,
  });

const fileHandlers = {
  'fasta-collection': async (request) => {
    const { openProjectFastaCollection } = await import('../../lib/open-external-preview');
    if (request.signal?.aborted) return cancelledDocumentOpen();
    return openProjectFastaCollection(request.target.path, request.placement);
  },
  'legacy-fasta': async (request) => {
    const authority = await resolveNativeFastaSourceAuthority(request.target.path);
    if (!authority || authority.status === 'declared')
      throw new Error('The FASTA kind changed while opening. Open its current source again.');
    if (request.signal?.aborted) return cancelledDocumentOpen();
    if (authority.legacyReadView === 'sequence') {
      const result = await openSequence({
        ...request,
        sequenceOptions: { ...request.sequenceOptions, readOnly: true },
      });
      if (result.status === 'presented' && !request.signal?.aborted)
        useCanvasStore
          .getState()
          .updateTab(result.panelId, result.tabId, { readOnly: true, legacyFasta: authority });
      return result;
    }
    const result = presentDocument(
      {
        type: authority.legacyReadView,
        entityId: request.target.path,
        label: request.label,
        readOnly: true,
        legacyFasta: authority,
      },
      request.placement
    );
    if (result.status === 'presented') {
      useCanvasStore
        .getState()
        .updateTab(result.panelId, result.tabId, { readOnly: true, legacyFasta: authority });
      registerPendingReadableContent({ contentKey: request.target.path, tabId: result.tabId });
    }
    return result;
  },
  'molecular-document': async (request) =>
    (await import('../molecular-documents/open')).openMolecularDocument(
      request.target.path,
      request
    ),
  'track-view': async (request) => openTrackViewTarget(request.target.path, request),
  entity: async (request) =>
    (await import('../lims/open-entity-artifact')).openEntityArtifact(request),
  sequence: openSequence,
  structure: async (request) =>
    (await import('../structure-files/openStructureFile')).openStructureFileResult({
      ...request.structureOptions,
      filePath: request.target.path,
      label: request.label,
      strategy: request.placement,
      signal: request.signal,
    }),
  page: openWorkspace,
  design: openWorkspace,
  primer: async (request) =>
    (await import('../primers/open-primer-document')).openPrimerDocument(request),
  protein: (request) => openLiteral(request, 'protein'),
  text: openLiteral,
  file: openLiteral,
  pdf: openLiteral,
  'scientific-document': openLiteral,
  image: openLiteral,
  html: openLiteral,
  table: openLiteral,
} satisfies Record<FileDocumentKind, FileHandler>;

export function resolveFileDocumentKind(
  target: OpenFileDocumentRequest['target']
): FileDocumentKind | null {
  if (isMolecularDocumentFile(target.path)) return 'molecular-document';
  if (target.tabType === 'page') return 'page';
  if (target.tabType === 'text' && inferCatalogFileKind(target.path) === 'fastq') return 'text';
  if (target.path.endsWith(TRACK_VIEW_SUFFIX)) return 'track-view';
  if (isEntityArtifactPath(target.path)) return 'entity';
  const recognized = getTabTypeForFile(target.path);

  const type = recognized === 'text' ? (target.tabType ?? recognized) : recognized;
  return Object.prototype.hasOwnProperty.call(fileHandlers, type)
    ? (type as FileDocumentKind)
    : null;
}

export async function resolveFileDocumentKindFromSource(
  target: OpenFileDocumentRequest['target']
): Promise<FileDocumentKind | null> {
  const kind = resolveFileDocumentKind(target);
  if (isFastaSource(target.path) && (await isPreservedFasta(target.path, platform().fs)))
    return 'fasta-collection';
  if ((kind !== 'sequence' && kind !== 'protein') || inferCatalogFileKind(target.path) !== 'fasta')
    return kind;
  const authority = await resolveNativeFastaSourceAuthority(target.path);
  if (!authority) return kind;
  return authority.status === 'declared' ? authority.kind : 'legacy-fasta';
}

let navigationRequestId = 0;

type FocusedTab = { panelId: string; tabId: string };

function focusedTab(state = useCanvasStore.getState()): FocusedTab | null {
  const panelId = state.focusedPanelId;
  const tabId = panelId ? state.panels[panelId]?.activeTabId : null;
  return panelId && tabId ? { panelId, tabId } : null;
}

function sameTab(a: FocusedTab | null | undefined, b: FocusedTab | null | undefined) {
  return a?.panelId === b?.panelId && a?.tabId === b?.tabId;
}

function trackFocusHandoffs() {
  const handoffs: Array<{ from: FocusedTab | null; to: FocusedTab | null }> = [];
  const stop = useCanvasStore.subscribe((state, previous) => {
    const from = focusedTab(previous);
    const to = focusedTab(state);
    if (!sameTab(from, to)) handoffs.push({ from, to });
  });
  const returnFocusFrom = (presented: FocusedTab) => {
    let taken = handoffs.length - 1;
    while (taken >= 0 && !sameTab(handoffs[taken].to, presented)) taken -= 1;
    const newer = handoffs[taken]?.from;
    if (!newer || !sameTab(focusedTab(), presented)) return;
    if (!handoffs.slice(0, taken).some(({ to }) => sameTab(to, newer))) return;
    useCanvasStore.getState().setActiveTab(newer.panelId, newer.tabId);
  };
  return { stop, returnFocusFrom };
}

export async function openDocument(request: OpenDocumentRequest): Promise<DocumentOpenResult> {
  if (request.signal?.aborted) return cancelledDocumentOpen();
  const imageRequest =
    (request.target.kind === 'file' && resolveFileDocumentKind(request.target) === 'image') ||
    (request.target.kind === 'record' && request.target.tabType === 'image')
      ? beginImageOpenRequest(
          {
            filePath:
              request.target.kind === 'file'
                ? request.target.path
                : request.target.kind === 'record'
                  ? request.target.entityId
                  : '',
          },
          request.signal
        )
      : null;
  const focus = request.superseded ? trackFocusHandoffs() : null;
  try {
    const previewLargeFastq =
      request.source === 'file_tree' &&
      request.target.kind === 'file' &&
      (request.target.tabType === undefined ||
        request.target.tabType === 'sequence' ||
        request.target.tabType === 'text');
    let resolvedRequest = request;
    let packageRoot: string | undefined;
    let initialLiteral: LiteralOpenSnapshot | undefined;
    if (request.target.kind === 'file') {
      const target = request.target;
      const resolution = await resolveFilesystemDocumentTarget(
        request.target,
        platform().fs,
        useWorkspaceStore.getState().folders,
        request.signal,
        previewLargeFastq
      ).catch(async (error) => {
        const kind = resolveFileDocumentKind(target);
        const { availability } = await prepareDocumentOpen(
          target.path,
          false,
          isLiteralDocumentKind(kind) ? kind : undefined,
          previewLargeFastq
        );
        if (availability.state === 'blocked')
          throw new Error(availability.reason, { cause: error });
        throw error;
      });
      if (request.signal?.aborted || resolution.status === 'cancelled') {
        const result = cancelledDocumentOpen();
        admitImageOpen(imageRequest, result);
        return result;
      }
      if (resolution.status === 'unsupported') {
        admitImageOpen(imageRequest, resolution);
        return resolution;
      }
      resolvedRequest = { ...request, target: resolution.target };
      packageRoot = resolution.packageRoot;
    }
    const target = resolvedRequest.target;
    if (target.kind === 'file' || target.kind === 'sequence-package') {
      const path = packageRoot ?? target.path;
      // This opener reads and validates the molecular revision it presents.
      if (!isMolecularDocumentFile(path)) {
        const kind = target.kind === 'file' ? resolveFileDocumentKind(target) : undefined;
        const { availability, snapshot } = await prepareDocumentOpen(
          path,
          Boolean(packageRoot) || target.kind === 'sequence-package',
          isLiteralDocumentKind(kind) ? kind : undefined,
          previewLargeFastq
        );
        if (request.signal?.aborted) return cancelledDocumentOpen();
        if (
          availability.state === 'blocked' &&
          !(target.kind === 'file' && !packageRoot && opensWithReaderNotice(availability, kind))
        ) {
          const result = { status: 'blocked', message: availability.reason } as const;
          admitImageOpen(imageRequest, result);
          return result;
        }
        if (
          previewLargeFastq &&
          kind &&
          inferCatalogFileKind(path) === 'fastq' &&
          availability.state === 'ready' &&
          (availability.kind === 'text') !== (kind === 'text')
        )
          return { status: 'blocked', message: documentReadReason('changed') };
        initialLiteral = snapshot;
      }
    }
    const result = await dispatchDocument(resolvedRequest, initialLiteral);
    admitImageOpen(imageRequest, result);
    if (focus && result.status === 'presented' && request.superseded?.())
      focus.returnFocusFrom(result);
    if (result.status === 'presented' && request.navigation && !request.signal?.aborted) {
      useCanvasStore.getState().setTabViewState(result.panelId, result.tabId, {
        ...request.navigation,
        sequenceNavigationRequestId: ++navigationRequestId,
      });
    }
    return result;
  } catch (error) {
    const path = request.target.kind === 'file' ? request.target.path : undefined;
    const typed = path ? typedDocumentKindForPath(path) : undefined;
    const message = error instanceof Error ? error.message : String(error);
    const result: DocumentOpenResult = request.signal?.aborted
      ? cancelledDocumentOpen()
      : typed && isDocumentReadReason(message)
        ? { status: 'blocked', message }
        : typed
          ? { status: 'failed', message: documentReadReason(documentReadError(error).code) }
          : { status: 'failed', message };
    admitImageOpen(imageRequest, result);
    return result;
  } finally {
    focus?.stop();
  }
}

async function dispatchDocument(
  request: OpenDocumentRequest,
  initialLiteral?: LiteralOpenSnapshot
): Promise<DocumentOpenResult> {
  const { target } = request;
  if (target.kind === 'legacy-migration-file') {
    const { resolveLegacyMigrationFastaRead } =
      await import('../../services/legacy-migration-fasta-read');
    const read = await resolveLegacyMigrationFastaRead(target);
    if (request.signal?.aborted) return cancelledDocumentOpen();
    const result = presentDocument(
      {
        type: 'file',
        entityId: read.destinationId,
        label: read.title,
        readOnly: true,
        legacyMigrationRead: read,
        loadStatus: 'loaded',
      },
      request.placement
    );
    if (result.status === 'presented') {
      useCanvasStore
        .getState()
        .updateTab(result.panelId, result.tabId, { readOnly: true, legacyMigrationRead: read });
      registerPendingReadableContent({ contentKey: read.destinationId, tabId: result.tabId });
    }
    return result;
  }
  if (target.kind === 'file') {
    if (isSourceDocumentMarkerPath(target.path)) {
      const { openProjectSourcePackage } = await import('../../lib/open-external-preview');
      return openProjectSourcePackage(target.path, request.placement, request.signal);
    }
    if (/\.(md|markdown)$/i.test(target.path) && platform().notebook.adoptMarkdown) {
      const root = findWorkspaceRootForPath(useWorkspaceStore.getState().folders, target.path);
      if (root && isAdoptableMarkdownPath(target.path.slice(root.length + 1))) {
        const adopted = await platform().notebook.adoptMarkdown!({
          workspaceRoot: root,
          path: target.path,
        });
        if (adopted) {
          useWorkspaceStore.getState().bumpFileTreeRefresh();
          return openWorkspace({
            ...request,
            target: { kind: 'file', path: adopted.path, tabType: 'page' },
            label: adopted.title,
          });
        }
      }
    }
    const inferredKind = resolveFileDocumentKind(target);
    const kind = isFastaSource(target.path)
      ? await resolveFileDocumentKindFromSource(target)
      : inferredKind;
    if (!kind)
      return { status: 'unsupported', message: `Unsupported document view: ${target.tabType}` };
    return fileHandlers[kind]({
      ...request,
      target,
      initialLiteral,
      label: request.label?.trim() || target.path.split(/[\\/]/).pop() || 'Untitled',
    });
  }
  if (target.kind === 'sequence-document' || target.kind === 'sequence-package') {
    const opener = await import('../sequence/openSequenceFile');
    if (request.signal?.aborted) return cancelledDocumentOpen();
    const options = {
      ...request.sequenceOptions,
      label: request.label || 'Sequence',
      strategy: request.placement,
      signal: request.signal,
      sourceSurface: request.source,
    };
    return target.kind === 'sequence-document'
      ? opener.openSequenceDocumentResult(target.document, options)
      : opener.openSequencePackageResult(target.path, options);
  }
  if (target.kind === 'track-view') {
    return openTrackViewTarget(target.id, request);
  }
  if (target.kind === 'record') {
    if (
      target.tabType === 'structure' &&
      /^(?:saved-view:|molecular-document:)/.test(target.entityId)
    )
      return {
        status: 'failed',
        message:
          'Molecular results must open through their verified document reference or document file.',
      };
    if (target.tabType === 'record') {
      return (await import('../lims/open-entity-artifact')).openSavedEntityRecord(
        target.entityId,
        request
      );
    }
    if (!recordKinds.has(target.tabType))
      return { status: 'unsupported', message: `Unsupported record view: ${target.tabType}` };
    return presentDocument(
      {
        type: target.tabType,
        entityId: target.entityId,
        label: request.label || target.entityId,
        ...request.view,
      },
      request.placement
    );
  }
  return { status: 'unsupported', message: 'Unsupported document target.' };
}

const recordKinds = new Set<TabType>([
  'page',
  'design',
  'protein',
  'structure',
  'file',
  'text',
  'pdf',
  'scientific-document',
  'image',
  'html',
  'table',
]);
