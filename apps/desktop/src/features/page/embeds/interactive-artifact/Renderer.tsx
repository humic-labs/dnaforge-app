'use client';

import { findContainingPathBoundary } from '@waypoint/scientific-artifacts/shared/path-boundary';
import { toUserMessage, type UserMessage } from '@waypoint/user-messages';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Button, Notice, TextField } from '../../../../components/ui/controls';
import {
  navigationStatusClass,
  UI_SEQUENCE_INFO_ROW_CLASS,
} from '../../../../components/ui/styles';
import { useDarkMode } from '../../../../context/DarkModeContext';
import { resolveFilePathWithFallback } from '../../../../hooks/resolveFilePath';
import { platform } from '../../../../platform';
import { FRAME_TAB_NAME_PREFIX } from '../../../../shared/frame-tab-navigation';
import { useWorkspaceStore } from '../../../../stores/workspaceStore';
import { getFilename } from '../../../../utils/fileTypes';
import { useCanvasStore } from '../../../canvas/public/canvas-store';
import {
  ARTIFACT_BRIDGE_RESULT_TYPE,
  artifactBridgeStatusLabel,
  dispatchArtifactBridgeAction,
  findMatchingOutputRecord,
  isSelfContainedInteractiveHtml,
  parseArtifactBridgeMessage,
  parseCodeExecutionReceipt,
  runtimeBadgeLabel,
  siblingReceiptPath,
  verificationBadgeMeta,
  type ArtifactBridgeAction,
  type CodeExecutionReceipt,
} from '../../../code-execution';
import { EmbedWrapper } from '../components/EmbedWrapper';
import type { EmbedRendererProps } from '../types';
import { clampInteractiveArtifactHeight, type InteractiveArtifactEmbedAttrs } from './types';

type EmbedLoadState =
  | { readonly path: string; readonly phase: 'loading' }
  | {
      readonly path: string;
      readonly phase: 'ready';
      readonly html: string;
      readonly documentUrl: string | null;
      readonly frameName: string;
      readonly receipt: CodeExecutionReceipt | null;
    }
  | {
      readonly path: string;
      readonly phase: 'blocked';
      readonly receipt: CodeExecutionReceipt | null;
    }
  | {
      readonly path: string;
      readonly phase: 'failed';
      readonly message: UserMessage;
    };

async function readOptionalSiblingReceipt(
  resolvedPath: string
): Promise<CodeExecutionReceipt | null> {
  const fs = platform().fs;
  if (typeof fs.exists !== 'function') return null;
  const receiptPath = siblingReceiptPath(resolvedPath);
  try {
    if (!(await fs.exists(receiptPath))) return null;
    const raw = await fs.readTextFile(receiptPath);
    return parseCodeExecutionReceipt(raw);
  } catch {
    return null;
  }
}

export function InteractiveArtifactRenderer({
  attrs,
  selected,
  onRemove,
  onUpdateAttrs,
}: EmbedRendererProps) {
  const { darkMode } = useDarkMode();
  const data = attrs as InteractiveArtifactEmbedAttrs;
  const filePath = typeof data.filePath === 'string' ? data.filePath.trim() : '';
  const customTitle = typeof data.title === 'string' ? data.title.trim() : '';
  const height = clampInteractiveArtifactHeight(data.height);
  const workspaceFolders = useWorkspaceStore((state) => state.folders);
  const resolvedPath = filePath ? resolveFilePathWithFallback(filePath) : '';
  const workspaceFolderRoot = useMemo(
    () =>
      resolvedPath ? findContainingPathBoundary(workspaceFolders, resolvedPath)?.path : undefined,
    [resolvedPath, workspaceFolders]
  );
  const displayLabel =
    customTitle || (resolvedPath ? getFilename(resolvedPath) : 'Interactive plot');

  const [pathInput, setPathInput] = useState('');
  const [loadState, setLoadState] = useState<EmbedLoadState | null>(null);
  const [bridgeStatus, setBridgeStatus] = useState<{
    path: string;
    action: ArtifactBridgeAction['action'];
    summary?: string;
  } | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  const current: EmbedLoadState | null = resolvedPath
    ? loadState?.path === resolvedPath
      ? loadState
      : { path: resolvedPath, phase: 'loading' }
    : null;
  const matchedReceipt =
    current && (current.phase === 'ready' || current.phase === 'blocked') ? current.receipt : null;
  const workspaceRoot = workspaceFolderRoot ?? null;
  const verificationMeta = matchedReceipt
    ? verificationBadgeMeta(matchedReceipt.verificationStatus)
    : null;
  const activeBridgeStatus =
    resolvedPath && bridgeStatus?.path === resolvedPath
      ? bridgeStatus.summary || artifactBridgeStatusLabel(bridgeStatus.action)
      : null;

  useEffect(() => {
    if (!resolvedPath) {
      setLoadState(null);
      return;
    }
    let cancelled = false;
    let openedUrl: string | null = null;
    const documents = platform().htmlViewerDocuments;
    const closeDocument = (url: string) => void documents?.close(url).catch(() => undefined);
    setLoadState({ path: resolvedPath, phase: 'loading' });

    void (async () => {
      try {
        const html = await platform().fs.readTextFile(resolvedPath);
        if (cancelled) return;
        const siblingReceipt = await readOptionalSiblingReceipt(resolvedPath);
        if (cancelled) return;
        const matchedOutput = siblingReceipt
          ? findMatchingOutputRecord(siblingReceipt, resolvedPath)
          : null;
        const receipt = matchedOutput ? siblingReceipt : null;

        if (!isSelfContainedInteractiveHtml(html)) {
          setLoadState({ path: resolvedPath, phase: 'blocked', receipt });
          return;
        }

        const documentUrl = documents
          ? await documents.open(html, { offlineInteractive: true })
          : null;
        if (cancelled) {
          if (documentUrl) closeDocument(documentUrl);
          return;
        }
        openedUrl = documentUrl;
        setLoadState({
          path: resolvedPath,
          phase: 'ready',
          html,
          documentUrl,
          frameName: `${FRAME_TAB_NAME_PREFIX}${crypto.randomUUID()}`,
          receipt,
        });
      } catch (err) {
        if (cancelled) return;
        setLoadState({
          path: resolvedPath,
          phase: 'failed',
          message: toUserMessage(err, 'failure.failed-to-read-file'),
        });
      }
    })();

    return () => {
      cancelled = true;
      if (openedUrl) closeDocument(openedUrl);
    };
  }, [resolvedPath]);

  const bridgeEnabled = Boolean(resolvedPath) && current?.phase === 'ready';
  const readyFrameName = current?.phase === 'ready' ? current.frameName : null;

  const postIframeTheme = useCallback(() => {
    const frameWindow = iframeRef.current?.contentWindow;
    if (!frameWindow) return;
    try {
      frameWindow.postMessage(
        { type: 'dnaforge:theme', dark: darkMode, theme: darkMode ? 'dark' : 'light' },
        '*'
      );
    } catch {}
  }, [darkMode]);

  useEffect(() => {
    if (!readyFrameName) return;
    postIframeTheme();
  }, [readyFrameName, postIframeTheme]);

  useEffect(() => {
    if (!bridgeEnabled || !resolvedPath) return;
    let cancelled = false;
    const handleMessage = (event: MessageEvent) => {
      const frameWindow = iframeRef.current?.contentWindow;
      if (!frameWindow || event.source !== frameWindow) return;
      const action = parseArtifactBridgeMessage(event.data);
      if (!action) return;
      void dispatchArtifactBridgeAction(action, { workspaceRoot }).then((result) => {
        if (cancelled || iframeRef.current?.contentWindow !== frameWindow) return;
        try {
          frameWindow.postMessage(
            {
              type: ARTIFACT_BRIDGE_RESULT_TYPE,
              requestId: action.requestId,
              ok: result.ok,
              action: result.action,
              summary: result.ok ? result.summary : undefined,
              code: result.ok ? undefined : result.code,
            },
            '*'
          );
        } catch {}
        if (result.ok) {
          setBridgeStatus({ path: resolvedPath, action: result.action, summary: result.summary });
        }
      });
    };
    window.addEventListener('message', handleMessage);
    return () => {
      cancelled = true;
      window.removeEventListener('message', handleMessage);
    };
  }, [bridgeEnabled, resolvedPath, workspaceRoot]);

  const handleOpenInTab = useCallback(() => {
    if (!resolvedPath) return;
    useCanvasStore.getState().openInFocusedPanel('html', resolvedPath, displayLabel);
  }, [displayLabel, resolvedPath]);

  const handlePathSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const trimmed = pathInput.trim();
      if (!trimmed) return;
      onUpdateAttrs?.({ ...data, filePath: trimmed });
    },
    [data, onUpdateAttrs, pathInput]
  );

  const canBrowse = typeof platform().dialog?.open === 'function';

  const handleBrowseFile = useCallback(async () => {
    const dialog = platform().dialog;
    if (typeof dialog?.open !== 'function') return;
    try {
      const picked = await dialog.open({
        title: 'Select HTML artifact',
        filters: [{ name: 'HTML artifacts', extensions: ['html', 'htm'] }],
      });
      const selectedPath = Array.isArray(picked) ? picked[0] : picked;
      if (typeof selectedPath === 'string' && selectedPath.trim()) {
        onUpdateAttrs?.({ ...data, filePath: selectedPath.trim() });
      }
    } catch {}
  }, [data, onUpdateAttrs]);

  if (!filePath) {
    return (
      <EmbedWrapper
        type="interactive-artifact"
        label="Interactive plot"
        selected={selected}
        onRemove={onRemove}
      >
        <form
          onSubmit={handlePathSubmit}
          className="flex flex-col gap-2 p-3"
          data-testid="interactive-artifact-embed-picker"
        >
          <p className="text-xs text-fg-muted">
            Select an offline HTML artifact from your workspace to embed inline.
          </p>
          <div className="flex items-center gap-2">
            <div className="min-w-0 flex-1">
              <TextField
                type="text"
                value={pathInput}
                onChange={(event) => setPathInput(event.target.value)}
                onKeyDown={(event) => event.stopPropagation()}
                placeholder="Enter a workspace HTML artifact path"
                aria-label="Workspace HTML artifact path"
                data-testid="interactive-artifact-embed-path-input"
                monospace
              />
            </div>
            <Button
              variant="primary"
              type="submit"
              disabled={!pathInput.trim()}
              data-testid="interactive-artifact-embed-submit"
            >
              Embed
            </Button>
            {canBrowse && (
              <Button
                variant="secondary"
                onClick={() => void handleBrowseFile()}
                data-testid="interactive-artifact-embed-browse"
              >
                Browse…
              </Button>
            )}
          </div>
        </form>
      </EmbedWrapper>
    );
  }

  return (
    <EmbedWrapper
      type="interactive-artifact"
      label={displayLabel}
      selected={selected}
      onRemove={onRemove}
      onExpand={handleOpenInTab}
    >
      <div data-testid="interactive-artifact-embed">
        <div
          data-testid="interactive-artifact-embed-header"
          className={`${UI_SEQUENCE_INFO_ROW_CLASS} flex-wrap justify-between gap-y-1 py-1`}
        >
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <span className="min-w-0 truncate font-medium text-fg" title={resolvedPath}>
              {displayLabel}
            </span>
            {matchedReceipt && (
              <span
                data-testid="interactive-artifact-embed-runtime"
                className="rounded bg-bg-muted px-1.5 py-0.5 font-mono text-xs text-fg"
              >
                {runtimeBadgeLabel(matchedReceipt.runtime)}
              </span>
            )}
            {verificationMeta && (
              <span
                data-testid="interactive-artifact-embed-verification"
                className={navigationStatusClass(verificationMeta.tone)}
              >
                {verificationMeta.label}
              </span>
            )}
            {activeBridgeStatus && (
              <span
                data-testid="interactive-artifact-embed-bridge-status"
                className={navigationStatusClass('success')}
              >
                {activeBridgeStatus}
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button
              variant="compact-secondary"
              data-testid="interactive-artifact-embed-open-tab"
              onClick={handleOpenInTab}
            >
              Open in tab
            </Button>
          </div>
        </div>

        {current?.phase === 'loading' && (
          <div
            data-testid="interactive-artifact-embed-loading"
            className="flex items-center justify-center bg-bg-inset p-6 text-xs text-fg-muted"
          >
            Loading interactive plot…
          </div>
        )}

        {current?.phase === 'failed' && (
          <div className="p-3">
            <Notice tone="error" testId="interactive-artifact-embed-error">
              {current.message}
            </Notice>
          </div>
        )}

        {current?.phase === 'blocked' && (
          <div className="p-3">
            <Notice tone="warning" testId="interactive-artifact-embed-blocked">
              This HTML file references external network resources and cannot run inline inside a
              notebook. Open it in a tab to inspect it.
            </Notice>
          </div>
        )}

        {current?.phase === 'ready' && (
          <iframe
            key={current.frameName}
            ref={iframeRef}
            name={current.frameName}
            data-testid="interactive-artifact-embed-iframe"
            title={displayLabel}
            src={current.documentUrl || undefined}
            srcDoc={current.documentUrl ? undefined : current.html}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            onLoad={postIframeTheme}
            style={{ height, colorScheme: darkMode ? 'dark' : 'light' }}
            className="block w-full border-0 bg-bg"
          />
        )}
      </div>
    </EmbedWrapper>
  );
}
