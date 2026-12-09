import { findContainingPathBoundary } from '@waypoint/scientific-artifacts/shared/path-boundary';
import { INTERACTION_CLASS } from '@waypoint/ui-components';
import { toUserMessage, type UserMessage } from '@waypoint/user-messages';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getFilename } from '../utils/fileTypes';
import { getTabTypeForFile } from '../shared/file-tab-type';
import { platform } from '../platform';
import { resolveFilePathWithFallback } from '../hooks/resolveFilePath';
import { commitReadableContent, failReadableContent } from '../lib/readable-content-telemetry';
import { FRAME_TAB_NAME_PREFIX } from '../shared/frame-tab-navigation';
import { useInitialLiteralOpenSnapshot } from '../features/document-opening/literal-open-snapshot';
import { useDarkMode } from '../context/DarkModeContext';
import { useCanvasStore } from '../features/canvas/store';
import { useWorkspaceStore } from '../stores/workspaceStore';
import {
  ARTIFACT_BRIDGE_RESULT_TYPE,
  artifactBridgeStatusLabel,
  dispatchArtifactBridgeAction,
  findMatchingOutputRecord,
  isNamedInteractiveArtifactFile,
  isSelfContainedInteractiveHtml,
  parseArtifactBridgeMessage,
  parseCodeExecutionReceipt,
  runCodeArtifact,
  runtimeBadgeLabel,
  siblingReceiptPath,
  verificationBadgeMeta,
  type ArtifactBridgeAction,
  type CodeExecutionReceipt,
} from '../features/code-execution';
import { Button } from './ui/controls';
import { navigationStatusClass, UI_SEQUENCE_INFO_ROW_CLASS } from './ui/styles';

type ViewMode = 'rendered' | 'source';
type HtmlReadState =
  | { filePath: string; phase: 'loading' }
  | {
      filePath: string;
      phase: 'ready';
      html: string;
      documentUrl: string | null;
      receipt: CodeExecutionReceipt | null;
      autoOfflineInteractive: boolean;
    }
  | { filePath: string; phase: 'failed'; message: string };

interface HtmlViewerTabProps {
  filePath: string;
}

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

export function HtmlViewerTab({ filePath }: HtmlViewerTabProps) {
  const { darkMode } = useDarkMode();
  const readInitialSnapshot = useInitialLiteralOpenSnapshot(filePath, 'html');
  const [read, setRead] = useState<HtmlReadState>({ filePath, phase: 'loading' });
  const current: HtmlReadState = read.filePath === filePath ? read : { filePath, phase: 'loading' };
  const html = current.phase === 'ready' ? current.html : null;
  const documentUrl = current.phase === 'ready' ? current.documentUrl : null;
  const matchedReceipt = current.phase === 'ready' ? current.receipt : null;
  const autoOfflineInteractive = current.phase === 'ready' ? current.autoOfflineInteractive : false;
  const loading = current.phase === 'loading';
  const error = current.phase === 'failed' ? current.message : null;
  const [mode, setMode] = useState<ViewMode>('rendered');
  const [allowScripts, setAllowScripts] = useState(false);
  const [reloadRequest, setReloadRequest] = useState<{ filePath: string; count: number }>({
    filePath,
    count: 0,
  });
  const reloadCount = reloadRequest.filePath === filePath ? reloadRequest.count : 0;
  const [rerunState, setRerunState] = useState<{
    filePath: string;
    running: boolean;
    error: UserMessage | null;
  }>({ filePath, running: false, error: null });
  const rerunning = rerunState.filePath === filePath && rerunState.running;
  const rerunError = rerunState.filePath === filePath ? rerunState.error : null;
  const [bridgeStatus, setBridgeStatus] = useState<{
    filePath: string;
    action: ArtifactBridgeAction['action'];
    summary?: string;
  } | null>(null);
  const activeBridgeStatus =
    bridgeStatus !== null && bridgeStatus.filePath === filePath
      ? bridgeStatus.summary || artifactBridgeStatusLabel(bridgeStatus.action)
      : null;
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const mountedRef = useRef(true);
  const activeFilePathRef = useRef(filePath);
  activeFilePathRef.current = filePath;

  const workspaceFolderRoot = useWorkspaceStore(
    (s) =>
      findContainingPathBoundary(s.folders, filePath)?.path ??
      findContainingPathBoundary(s.folders, resolveFilePathWithFallback(filePath))?.path
  );
  const workspaceRoot = workspaceFolderRoot ?? null;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!autoOfflineInteractive || mode !== 'rendered') return;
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
          setBridgeStatus({ filePath, action: result.action, summary: result.summary });
        }
      });
    };
    window.addEventListener('message', handleMessage);
    return () => {
      cancelled = true;
      window.removeEventListener('message', handleMessage);
    };
  }, [autoOfflineInteractive, filePath, mode, workspaceRoot]);

  const scriptsEnabled = autoOfflineInteractive || allowScripts;
  const frameName = useMemo(
    () => `${FRAME_TAB_NAME_PREFIX}${crypto.randomUUID()}`,
    [filePath, scriptsEnabled, reloadCount]
  );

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
    if (mode !== 'rendered') return;
    postIframeTheme();
  }, [mode, frameName, postIframeTheme]);

  const filename = useMemo(() => getFilename(filePath), [filePath]);

  useEffect(() => {
    let cancelled = false;
    let openedUrl: string | null = null;
    const documents = platform().htmlViewerDocuments;
    const closeDocument = (url: string) => void documents?.close(url).catch(() => undefined);
    setRead({ filePath, phase: 'loading' });
    setAllowScripts(false);

    (async () => {
      try {
        const resolved = resolveFilePathWithFallback(filePath);
        const content = await ((reloadCount === 0 ? readInitialSnapshot()?.text : undefined) ??
          platform().fs.readTextFile(resolved));
        if (cancelled) return;
        const siblingReceipt = await readOptionalSiblingReceipt(resolved);
        if (cancelled) return;
        const matchedOutput = siblingReceipt
          ? findMatchingOutputRecord(siblingReceipt, resolved)
          : null;
        const receipt = matchedOutput ? siblingReceipt : null;
        const selfContained = isSelfContainedInteractiveHtml(content);
        const nextAutoOfflineInteractive =
          selfContained &&
          (Boolean(matchedOutput?.interactiveOfflineSafe) ||
            isNamedInteractiveArtifactFile(filePath));
        const url = documents
          ? nextAutoOfflineInteractive
            ? await documents.open(content, { offlineInteractive: true })
            : await documents.open(content)
          : null;
        if (cancelled) {
          if (url) closeDocument(url);
          return;
        }
        openedUrl = url;
        setAllowScripts(nextAutoOfflineInteractive);
        setRead({
          filePath,
          phase: 'ready',
          html: content,
          documentUrl: url,
          receipt,
          autoOfflineInteractive: nextAutoOfflineInteractive,
        });
        commitReadableContent(filePath);
      } catch (err) {
        if (cancelled) return;
        failReadableContent(filePath);
        console.error('[HtmlViewerTab] Failed to read HTML file:', err);
        setRead({
          filePath,
          phase: 'failed',
          message: toUserMessage(err, 'failure.failed-to-read-file'),
        });
      }
    })();

    return () => {
      cancelled = true;
      if (openedUrl) closeDocument(openedUrl);
    };
  }, [filePath, readInitialSnapshot, reloadCount]);

  const handleCopyPath = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(filePath);
    } catch (err) {
      console.error('Failed to copy path:', err);
    }
  }, [filePath]);

  const handleOpenScript = useCallback(() => {
    if (!matchedReceipt) return;
    const scriptPath = matchedReceipt.scriptPath;
    useCanvasStore
      .getState()
      .openInFocusedPanel(getTabTypeForFile(scriptPath), scriptPath, getFilename(scriptPath));
  }, [matchedReceipt]);

  const handleRerun = useCallback(async () => {
    if (!matchedReceipt || rerunning) return;
    const targetFilePath = filePath;
    setRerunState({ filePath: targetFilePath, running: true, error: null });
    try {
      await runCodeArtifact({
        workspaceRoot: matchedReceipt.workspaceRoot,
        scriptPath: matchedReceipt.scriptPath,
        workingDir: matchedReceipt.workingDir,
        outputDir: matchedReceipt.outputDir,
        inputPaths: matchedReceipt.inputs.map((item) => item.relativePath),
        lockMode:
          matchedReceipt.runtime.lockStatus === 'locked' ? 'require_lock' : 'lock_if_missing',
      });
      if (!mountedRef.current || activeFilePathRef.current !== targetFilePath) return;
      setRerunState({ filePath: targetFilePath, running: false, error: null });
      setReloadRequest((prev) => ({
        filePath: targetFilePath,
        count: (prev.filePath === targetFilePath ? prev.count : 0) + 1,
      }));
    } catch (err) {
      if (!mountedRef.current || activeFilePathRef.current !== targetFilePath) return;
      setRerunState({
        filePath: targetFilePath,
        running: false,
        error: toUserMessage(err, 'operation.failed'),
      });
    }
  }, [filePath, matchedReceipt, rerunning]);

  const sandbox = scriptsEnabled ? 'allow-scripts' : '';
  const verificationMeta = matchedReceipt
    ? verificationBadgeMeta(matchedReceipt.verificationStatus)
    : null;

  if (loading && html === null) {
    return (
      <div className="h-full flex items-center justify-center bg-bg-inset">
        <div className="text-center">
          <div className="animate-spin w-8 h-8 border-2 border-accent border-t-transparent rounded-full mx-auto mb-2" />
          <p className="text-sm text-fg-muted">Loading HTML…</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="h-full flex items-center justify-center bg-bg-inset p-4">
        <div className="text-center max-w-md">
          <div className="text-4xl mb-4">🌐</div>
          <div className="text-lg font-medium text-fg mb-2">Failed to open HTML</div>
          <div className="text-sm text-fg-muted">{toUserMessage(error, 'document.openFailed')}</div>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col bg-bg-inset" data-testid="html-viewer">
      {}
      <div className="tab-chrome-surface flex items-center justify-between px-3 py-2 border-b border-border">
        <span className="font-medium text-sm text-fg truncate min-w-0" title={filePath}>
          {filename}
        </span>

        <div className="flex items-center gap-2 flex-shrink-0">
          {}
          <div className="flex items-center rounded overflow-hidden border border-border">
            {(['rendered', 'source'] as const).map((m) => (
              <button
                key={m}
                onClick={() => setMode(m)}
                data-testid={`html-viewer-mode-${m}`}
                aria-pressed={mode === m}
                data-selected={mode === m}
                className={`${INTERACTION_CLASS} px-2 py-1 text-xs transition-colors ${
                  mode === m ? 'bg-accent/10 text-accent' : 'text-fg-muted '
                }`}
              >
                {m === 'rendered' ? 'Rendered' : 'Source'}
              </button>
            ))}
          </div>

          {}
          {mode === 'rendered' && !autoOfflineInteractive && (
            <label
              className="flex items-center gap-1 text-xs text-fg-muted cursor-pointer select-none"
              title="Run scripts inside the page. The page stays sandboxed in an opaque origin and cannot access the app, your files, or the network origin."
            >
              <input
                type="checkbox"
                data-testid="html-viewer-enable-scripts"
                checked={allowScripts}
                onChange={(e) => setAllowScripts(e.target.checked)}
                className="accent-accent"
              />
              Enable scripts
            </label>
          )}

          {mode === 'rendered' && autoOfflineInteractive && (
            <span
              data-testid="html-viewer-offline-interactive-badge"
              className="rounded bg-success/10 px-2 py-0.5 text-xs font-medium text-success"
              title="Offline interactive artifact running in a sandboxed opaque origin with network access blocked."
            >
              Offline interactive
            </span>
          )}

          <button
            onClick={handleCopyPath}
            className={`${INTERACTION_CLASS} px-2 py-1 text-xs text-fg-muted rounded transition-colors`}
            title={filePath}
          >
            Copy Path
          </button>
        </div>
      </div>

      {matchedReceipt && verificationMeta && (
        <div
          data-testid="interactive-artifact-provenance"
          className={`${UI_SEQUENCE_INFO_ROW_CLASS} flex-wrap justify-between gap-y-1 py-1`}
        >
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <span className="shrink-0">Generated by</span>
            <Button
              variant="link"
              data-testid="interactive-artifact-open-script"
              title={matchedReceipt.scriptPath}
              onClick={handleOpenScript}
            >
              {getFilename(matchedReceipt.scriptPath)}
            </Button>
            <span
              data-testid="interactive-artifact-runtime"
              className="rounded bg-bg-muted px-1.5 py-0.5 font-mono text-xs text-fg"
            >
              {runtimeBadgeLabel(matchedReceipt.runtime)}
            </span>
            <span
              data-testid="interactive-artifact-verification-status"
              className={navigationStatusClass(verificationMeta.tone)}
            >
              {verificationMeta.label}
            </span>
            {rerunError && (
              <span
                data-testid="interactive-artifact-rerun-error"
                className={navigationStatusClass('error')}
                title={rerunError}
              >
                {rerunError}
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button
              variant="compact-secondary"
              data-testid="interactive-artifact-rerun"
              disabled={rerunning}
              onClick={() => void handleRerun()}
              title={`Rerun ${getFilename(matchedReceipt.scriptPath)}`}
            >
              {rerunning ? 'Rerunning…' : 'Rerun'}
            </Button>
          </div>
        </div>
      )}

      {}
      {mode === 'rendered' ? (
        <iframe
          key={frameName}
          ref={iframeRef}
          name={frameName}
          data-testid="html-viewer-iframe"
          title={filename}
          src={documentUrl || undefined}
          srcDoc={documentUrl ? undefined : (html ?? '')}
          sandbox={sandbox}
          referrerPolicy="no-referrer"
          onLoad={postIframeTheme}
          style={{ colorScheme: darkMode ? 'dark' : 'light' }}
          className="flex-1 w-full border-0 bg-bg"
        />
      ) : (
        <pre
          data-testid="html-viewer-source"
          className="flex-1 overflow-auto p-4 text-xs font-mono text-fg whitespace-pre-wrap break-words"
        >
          {html}
        </pre>
      )}

      {}
      <div className="flex items-center justify-center gap-3 px-3 py-1.5 border-t border-border bg-bg-subtle text-xs text-fg-muted text-center">
        <span>
          {mode === 'rendered'
            ? autoOfflineInteractive
              ? 'Offline interactive artifact (sandboxed, network blocked) — safe interactive plots with zero access to the app, files, or network.'
              : scriptsEnabled
                ? 'Sandboxed (scripts enabled, opaque origin) — the page cannot access the app or your files.'
                : 'Sandboxed preview — scripts are disabled. Enable scripts for interactive pages.'
            : 'Raw HTML source.'}
        </span>
        {mode === 'rendered' && autoOfflineInteractive && activeBridgeStatus && (
          <span
            data-testid="html-viewer-bridge-status"
            className={navigationStatusClass('success')}
          >
            {activeBridgeStatus}
          </span>
        )}
      </div>
    </div>
  );
}
