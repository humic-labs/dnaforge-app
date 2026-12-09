import { INTERACTION_CLASS, MenuTrigger } from '@waypoint/ui-components';
import { useFileEditorSession } from './use-file-editor-session';
import { useDocumentLifecycle } from '../hooks/use-document-lifecycle';
import { toUserMessage, type UserMessage } from '@waypoint/user-messages';
import { useState, useEffect, useMemo, useCallback, useRef, lazy, Suspense } from 'react';
import { getLanguageForFile, isBinaryContent, getFilename } from '../utils/fileTypes';
import { getTabTypeForFile } from '../shared/file-tab-type';
import { resolveFilePathWithFallback } from '../hooks/resolveFilePath';
import type { HashedFileRecord } from '@waypoint/api-client';
import {
  cancelCodeExecutionOperation,
  defaultReceiptPathForScript,
  extractCodeExecutionErrorDetail,
  formatExecutionDuration,
  isRunnableCodeArtifactFile,
  parseCodeExecutionReceipt,
  runCodeArtifact,
  runtimeBadgeLabel,
  sortOutputArtifacts,
  verificationBadgeMeta,
  type CodeExecutionReceipt,
} from '../features/code-execution';
import { useCanvasStore } from '../features/canvas/store';
import { useDarkMode } from '../context/DarkModeContext';
import { findPreservedMigrationRawSource } from '@waypoint/scientific-artifacts/shared/benchling-migration-raw-source';
import { platform } from '../platform';
import { isBrowserOnly, isHostedBrowserRuntime } from '../utils/environment';
import { preservedMigrationRawSourceTabType } from '../shared/benchling-migration-preserved-source-routing';
import { commitReadableContent, failReadableContent } from '../lib/readable-content-telemetry';
import { fingerprintText, useUnsavedDraftRecovery } from '../lib/unsaved-draft-recovery';
import { useToastStore } from '../stores/toast-store';
import { useWorkspaceStore } from '../stores/workspaceStore';
import { findContainingPathBoundary } from '@waypoint/scientific-artifacts/shared/path-boundary';
import { formatFileSize } from '../shared/oversized-guard';
import { parseSequenceDataLayerPath } from '../shared/sequence-data-layer-path';
import type { EditorView } from '@codemirror/view';
import {
  FileDocumentDraft,
  waitForFileDocumentSaves,
} from '../features/workspace/public/file-document-draft';
import {
  FileDocumentClient,
  getFileDocumentClient,
} from '../features/workspace/file-document-client';
import { terminalTextFromEditor } from '../features/terminal/terminal-editor-input';
import { runInIntegratedTerminal } from '../features/terminal/terminal-events';
import { COMMAND_IDS, COMMAND_SCOPES, useCommandHandler } from '../commands';

import {
  isLargeFastqForTextPreview,
  MAX_FULL_TEXT_FILE_SIZE,
  MAX_LARGE_PREVIEW_SOURCE_BYTES,
} from '../shared/text-file-limits';
import { ActionMenu, type ActionMenuEntry } from './ActionMenu';
import { SequenceSourceText } from './SequenceSourceText';
import { Button } from './ui/controls';
import { navigationStatusClass, UI_SEQUENCE_INFO_ROW_CLASS } from './ui/styles';

const CodeEditor = lazy(() => import('./CodeEditor'));

const LARGE_PREVIEW_BYTES = 128 * 1024;
const MAX_PRESERVED_RAW_SOURCE_VERIFICATION_BYTES = 64 * 1024 * 1024;

interface TextViewerTabProps {
  filePath: string;
  canvasTabId?: string;

  sourceFileName?: string;

  readOnly?: boolean;

  textCursor?: { line: number; column: number; requestId: string };

  onCloseRequest?: (options: {
    save: () => Promise<void>;
    discard: () => void;
    cancel: () => void;
  }) => void;
}

interface LargeTextPreview {
  fileSizeBytes: number;
  previewText: string | null;
  previewBytes: number;
  previewSkipped: boolean;
  previewError?: string;
}

type PreservedRawSourceVerification =
  | { status: 'none' }
  | { status: 'checking' }
  | { status: 'ready' }
  | { status: 'invalid'; message: string };

interface CodeArtifactRunState {
  readonly filePath: string;
  readonly running: boolean;
  readonly startedAtMs: number | null;
  readonly activeOperationId: string | null;
  readonly canceling: boolean;
  readonly lastRun: CodeExecutionReceipt | null;
  readonly error: UserMessage | null;
  readonly errorDetail: string | null;
  readonly logsOpen: boolean;
}

function emptyCodeRunState(filePath: string): CodeArtifactRunState {
  return {
    filePath,
    running: false,
    startedAtMs: null,
    activeOperationId: null,
    canceling: false,
    lastRun: null,
    error: null,
    errorDetail: null,
    logsOpen: false,
  };
}

function EditorLoading() {
  return (
    <div className="h-full flex items-center justify-center">
      <div className="text-center">
        <div className="animate-spin w-8 h-8 border-2 border-accent border-t-transparent rounded-full mx-auto mb-2" />
        <p className="text-sm text-fg-muted">Loading file...</p>
      </div>
    </div>
  );
}

export function TextViewerTab({
  filePath,
  canvasTabId,
  sourceFileName,
  readOnly: requestedReadOnly = false,
  textCursor,
}: TextViewerTabProps) {
  const workspaceRoot = useWorkspaceStore(
    (state) => findContainingPathBoundary(state.folders, filePath)?.path
  );
  const [originalContent, setOriginalContent] = useState<string | null>(null);
  const [editedContent, setEditedContent] = useState<string | null>(null);
  const [largePreview, setLargePreview] = useState<LargeTextPreview | null>(null);
  const [sequenceSource, setSequenceSource] = useState<{
    filePath: string;
    workspaceRoot: string;
    size: number;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isBinary, setIsBinary] = useState(false);
  const [showLineNumbers, setShowLineNumbers] = useState(true);
  const [wordWrap, setWordWrap] = useState(true);
  const [copied, setCopied] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const lastNativeError = useRef<string | null>(null);
  const [nativeReadOnly, setNativeReadOnly] = useState(false);
  const sequenceDataLayer = useMemo(() => parseSequenceDataLayerPath(filePath), [filePath]);
  const streamingSource =
    sequenceSource?.filePath === filePath && sequenceSource.workspaceRoot === workspaceRoot
      ? sequenceSource
      : null;
  const readOnly =
    requestedReadOnly || nativeReadOnly || Boolean(sequenceDataLayer) || Boolean(streamingSource);
  const document = useMemo(
    () =>
      sequenceDataLayer ||
      isBrowserOnly() ||
      isHostedBrowserRuntime() ||
      (requestedReadOnly && Boolean(sourceFileName))
        ? new FileDocumentDraft(filePath)
        : getFileDocumentClient(filePath),
    [filePath, requestedReadOnly, sequenceDataLayer, sourceFileName]
  );
  const session = useFileEditorSession(document, 'text');
  useEffect(() => {
    setNativeReadOnly(
      document instanceof FileDocumentClient && document.snapshot?.readOnly === true
    );
    if (!(document instanceof FileDocumentClient)) return;
    return document.subscribe(() => {
      setNativeReadOnly(document.snapshot?.readOnly === true);
      setOriginalContent(document.persistedContent);
      setEditedContent(document.content);
      setSaving(document.saving);
      if (document.error && document.error !== lastNativeError.current) {
        lastNativeError.current = document.error;
        useToastStore.getState().addToast(toUserMessage(document.error, 'document.openFailed'), {
          definition: 'text-viewer-tab-save-failed',
        });
      }
      session.offerRecovery();
    });
  }, [document, session]);
  const updateEditedContent = useCallback(
    (content: string | null) => {
      document.change(content);
      setEditedContent(content);
      setSaveSuccess(false);
    },
    [document]
  );
  const updateOriginalContent = useCallback(
    (content: string | null) => {
      setOriginalContent(content);
    },
    [document]
  );
  const [cursorLine, setCursorLine] = useState(1);
  const [editorView, setEditorView] = useState<EditorView | null>(null);
  const terminalAvailable = Boolean(platform().terminal);
  const terminalFileAvailable =
    terminalAvailable &&
    (filePath.startsWith('/') || /^[a-z]:[\\/]/i.test(filePath) || filePath.startsWith('\\\\'));
  const activeTextEditor = useCanvasStore((state) => {
    const panel = state.focusedPanelId ? state.panels[state.focusedPanelId] : undefined;
    return (
      panel?.tabs.some(
        (tab) => tab.id === panel.activeTabId && tab.type === 'text' && tab.entityId === filePath
      ) ?? false
    );
  });
  const activeTextTab = useCanvasStore(
    (state) =>
      !canvasTabId || Object.values(state.panels).some((panel) => panel.activeTabId === canvasTabId)
  );
  const runSelection = useCallback(
    (fresh = false) => {
      if (!editorView || !terminalAvailable) return;
      runInIntegratedTerminal({
        text: terminalTextFromEditor(editorView.state),
        cwd: filePath.replace(/[\\/][^\\/]*$/, '') || '/',
        fresh,
      });
    },
    [editorView, terminalAvailable, filePath]
  );
  useCommandHandler(COMMAND_IDS.terminalRunSelection, () => runSelection(), {
    scope: COMMAND_SCOPES.tabText,
    active: activeTextEditor && terminalAvailable,
  });
  const runFile = useCallback(() => {
    if (terminalFileAvailable) runInIntegratedTerminal({ filePath });
  }, [terminalFileAvailable, filePath]);
  useCommandHandler(COMMAND_IDS.terminalRunActiveFile, runFile, {
    scope: COMMAND_SCOPES.tabText,
    active:
      activeTextEditor &&
      terminalFileAvailable &&
      !loading &&
      !error &&
      !isBinary &&
      !streamingSource,
    label: 'Run Saved File in Active Terminal',
  });
  const [preservedRawSourceVerification, setPreservedRawSourceVerification] =
    useState<PreservedRawSourceVerification>({ status: 'none' });

  const filename = useMemo(
    () => getFilename(sourceFileName ?? filePath),
    [filePath, sourceFileName]
  );
  const language = useMemo(
    () => getLanguageForFile(sourceFileName ?? filePath),
    [filePath, sourceFileName]
  );
  const { darkMode } = useDarkMode();

  const openInFocusedPanel = useCanvasStore((s) => s.openInFocusedPanel);
  const preservedRawSource = useMemo(
    () => (originalContent ? findPreservedMigrationRawSource(originalContent) : null),
    [originalContent]
  );
  const preservedRawSourcePath = useMemo(
    () =>
      preservedRawSource
        ? preservedRawSourceAbsolutePath(filePath, preservedRawSource.relativePath)
        : null,
    [filePath, preservedRawSource]
  );

  useEffect(() => {
    let cancelled = false;
    if (!preservedRawSource) {
      setPreservedRawSourceVerification({ status: 'none' });
      return () => {
        cancelled = true;
      };
    }
    if (!preservedRawSourcePath) {
      setPreservedRawSourceVerification({
        status: 'invalid',
        message: 'Preserved source metadata is outside this migrated project.',
      });
      return () => {
        cancelled = true;
      };
    }

    setPreservedRawSourceVerification({ status: 'checking' });
    void (async () => {
      try {
        const bytes = await platform().fs.readFileBounded(
          preservedRawSourcePath,
          MAX_PRESERVED_RAW_SOURCE_VERIFICATION_BYTES
        );
        const digest = await crypto.subtle.digest('SHA-256', bytes);
        const sha256 = Array.from(new Uint8Array(digest), (byte) =>
          byte.toString(16).padStart(2, '0')
        ).join('');
        if (sha256 !== preservedRawSource.sha256) {
          throw new Error('Preserved source failed SHA-256 verification.');
        }
        if (!cancelled) setPreservedRawSourceVerification({ status: 'ready' });
      } catch (verificationError) {
        if (!cancelled) {
          setPreservedRawSourceVerification({
            status: 'invalid',
            message: toUserMessage(
              verificationError,
              'failure.preserved-source-verification-failed'
            ),
          });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [preservedRawSource, preservedRawSourcePath]);

  const handleOpenPreservedRawSource = useCallback(() => {
    if (!preservedRawSource || !preservedRawSourcePath) return;
    openInFocusedPanel(
      preservedMigrationRawSourceTabType(preservedRawSource.fileName),
      preservedRawSourcePath,
      preservedRawSource.fileName,
      { sourceFileName: preservedRawSource.fileName, readOnly: true }
    );
  }, [openInFocusedPanel, preservedRawSource, preservedRawSourcePath]);

  const isDirty = useMemo(() => {
    if (originalContent === null || editedContent === null) return false;
    return !readOnly && originalContent !== editedContent;
  }, [editedContent, originalContent, readOnly]);

  const recoveryBaseline = useMemo(
    () => (originalContent === null ? null : fingerprintText(originalContent)),
    [originalContent]
  );
  const { flushDraft } = useUnsavedDraftRecovery<string>({
    key: readOnly || document instanceof FileDocumentClient ? null : `text:${filePath}`,
    name: (sourceFileName ?? filePath).split(/[\\/]/).filter(Boolean).pop() ?? 'This file',
    baseline: recoveryBaseline,
    dirty: isDirty,
    payload: editedContent ?? '',
    onRestore: updateEditedContent,
    discardTarget: { kind: 'file', filePath },
  });

  useEffect(() => {
    let cancelled = false;

    async function loadFile() {
      setLoading(true);
      setError(null);
      setIsBinary(false);
      setLargePreview(null);
      setSequenceSource(null);

      await waitForFileDocumentSaves(filePath);
      if (cancelled) return;

      const loadFromPlatform = async ({
        emptyFileIsReal,
      }: {
        emptyFileIsReal: boolean;
      }): Promise<boolean> => {
        const fileStat = await platform().fs.stat(filePath);
        if (cancelled) return true;
        if (!emptyFileIsReal && fileStat.size === 0) {
          return false;
        }

        if (
          workspaceRoot &&
          !sourceFileName &&
          !isBrowserOnly() &&
          !isHostedBrowserRuntime() &&
          fileStat.isFile &&
          isLargeFastqForTextPreview(filePath, fileStat.size)
        ) {
          updateOriginalContent(null);
          updateEditedContent(null);
          setSequenceSource({ filePath, workspaceRoot, size: fileStat.size });
          setLoading(false);
          return true;
        }

        if (fileStat.size > MAX_FULL_TEXT_FILE_SIZE) {
          if (!cancelled) {
            if (fileStat.size > MAX_LARGE_PREVIEW_SOURCE_BYTES) {
              updateOriginalContent(null);
              updateEditedContent(null);
              setLargePreview({
                fileSizeBytes: fileStat.size,
                previewText: null,
                previewBytes: 0,
                previewSkipped: true,
              });
              setLoading(false);
              return true;
            }

            try {
              const bytes = await platform().fs.readFile(filePath);
              if (cancelled) return true;
              const previewBytes = bytes.slice(0, Math.min(bytes.byteLength, LARGE_PREVIEW_BYTES));
              if (isBinaryContent(previewBytes)) {
                setIsBinary(true);
                updateOriginalContent(null);
                updateEditedContent(null);
                setLoading(false);
                return true;
              }
              const decoder = new TextDecoder('utf-8');
              const previewText = decoder.decode(previewBytes);
              updateOriginalContent(null);
              updateEditedContent(null);
              setLargePreview({
                fileSizeBytes: fileStat.size,
                previewText,
                previewBytes: previewBytes.byteLength,
                previewSkipped: false,
              });
            } catch (previewErr) {
              updateOriginalContent(null);
              updateEditedContent(null);
              setLargePreview({
                fileSizeBytes: fileStat.size,
                previewText: null,
                previewBytes: 0,
                previewSkipped: false,
                previewError:
                  previewErr instanceof Error ? previewErr.message : 'Failed to read preview',
              });
            }
            setLoading(false);
          }
          return true;
        }

        const bytes = await platform().fs.readFile(filePath);

        if (cancelled) return true;

        if (!emptyFileIsReal && fileStat.size === 0 && bytes.byteLength === 0) {
          return false;
        }

        if (isBinaryContent(bytes)) {
          setIsBinary(true);
          updateOriginalContent(null);
          updateEditedContent(null);
          setLoading(false);
          return true;
        }

        const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
        const text = decoder.decode(bytes);

        await document.load(text);
        if (cancelled) return true;
        updateOriginalContent(document.persistedContent);
        updateEditedContent(document.content);
        setLargePreview(null);
        setLoading(false);
        return true;
      };

      try {
        if (sequenceDataLayer) {
          const saved = await platform().sequenceDataLayers.run({
            operation: 'inspect',
            project: sequenceDataLayer.workspaceRoot,
            id: sequenceDataLayer.id,
          });
          if (cancelled) return;
          if (
            saved.status !== 'published' ||
            saved.path !== filePath ||
            saved.document.id !== sequenceDataLayer.id
          )
            throw new Error('The saved sequence data layer could not be verified.');
          const text = `${JSON.stringify(saved.document, null, 2)}\n`;
          const bytes = new TextEncoder().encode(text);
          if (bytes.byteLength > MAX_FULL_TEXT_FILE_SIZE) {
            const previewSkipped = bytes.byteLength > MAX_LARGE_PREVIEW_SOURCE_BYTES;
            const previewBytes = previewSkipped
              ? 0
              : Math.min(bytes.byteLength, LARGE_PREVIEW_BYTES);
            updateOriginalContent(null);
            updateEditedContent(null);
            setLargePreview({
              fileSizeBytes: bytes.byteLength,
              previewText: previewSkipped
                ? null
                : new TextDecoder().decode(bytes.slice(0, previewBytes)),
              previewBytes,
              previewSkipped,
            });
          } else {
            await document.load(text);
            if (cancelled) return;
            updateOriginalContent(document.persistedContent);
            updateEditedContent(document.content);
          }
          setLoading(false);
          return;
        }
        if (isBrowserOnly()) {
          try {
            const loaded = await loadFromPlatform({ emptyFileIsReal: false });
            if (loaded) return;
          } catch {}

          await new Promise((r) => setTimeout(r, 300));
          if (!cancelled) {
            const mockContent = `// Mock content for ${filename}\n// Running in browser mode\n\nfunction hello() {\n  console.log("Hello, world!");\n}\n`;
            await document.load(mockContent);
            updateOriginalContent(mockContent);
            updateEditedContent(mockContent);
            setLoading(false);
          }
          return;
        }

        await loadFromPlatform({ emptyFileIsReal: true });
      } catch (err) {
        if (!cancelled) {
          console.error('[TextViewerTab] Failed to load file:', err);
          setError(toUserMessage(err, 'failure.failed-to-load-file'));
          setLoading(false);
        }
      }
    }

    loadFile();

    return () => {
      cancelled = true;
    };
  }, [
    document,
    filePath,
    filename,
    sequenceDataLayer,
    sourceFileName,
    updateEditedContent,
    updateOriginalContent,
    workspaceRoot,
  ]);

  useEffect(() => {
    if (loading || streamingSource) return;
    if (error || isBinary || (editedContent === null && largePreview?.previewText == null)) {
      failReadableContent(filePath);
      return;
    }
    commitReadableContent(filePath);
  }, [editedContent, error, filePath, isBinary, largePreview, loading, streamingSource]);

  const handleSequenceSourceReadable = useCallback(
    (readable: boolean) => {
      if (readable) commitReadableContent(filePath);
      else failReadableContent(filePath);
    },
    [filePath]
  );

  const handleSave = useCallback(async (): Promise<boolean> => {
    if (readOnly) return true;
    if (document.content === null) return false;
    setSaving(true);
    setSaveSuccess(false);
    try {
      await session.publish(async () => {
        await flushDraft(
          document.content !== null && document.content !== document.persistedContent
            ? {
                baseline: fingerprintText(document.persistedContent!),
                payload: document.content,
              }
            : null
        );
        if (session.isCurrent()) {
          updateOriginalContent(document.persistedContent);
          setSaveSuccess(!document.dirty);
          setTimeout(() => {
            if (session.isCurrent()) {
              setSaveSuccess(false);
            }
          }, 2000);
        }
      });
      return true;
    } catch (error) {
      session.reportFailure(filePath, canvasTabId, error);
      if (session.isCurrent()) {
        useToastStore.getState().addToast(toUserMessage(error, 'failure.failed-to-save-file'), {
          definition: 'text-viewer-tab-save-failed',
        });
      }
      return false;
    } finally {
      if (session.isCurrent()) setSaving(document.saving);
    }
  }, [canvasTabId, document, filePath, flushDraft, readOnly, session, updateOriginalContent]);

  const handleDiscard = useCallback(() => {
    if (document.persistedContent === null) return;
    document.discard();
    setEditedContent(document.persistedContent);
  }, [document]);

  const handleEditorChange = useCallback(
    (next: string) => {
      if (!readOnly) updateEditedContent(next);
    },
    [readOnly, updateEditedContent]
  );

  useDocumentLifecycle(session.lifecycle(filePath, canvasTabId, readOnly, handleSave));

  const handleCopyPath = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(filePath);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      console.error('Failed to copy path:', err);
    }
  }, [filePath]);

  const lineCount = useMemo(() => {
    if (!editedContent) return 0;
    let lines = 1;
    for (let i = 0; i < editedContent.length; i++) {
      if (editedContent.charCodeAt(i) === 10) lines++;
    }
    return lines;
  }, [editedContent]);

  const resolvedPath = useMemo(() => resolveFilePathWithFallback(filePath), [filePath]);
  const canRunCodeArtifact =
    Boolean(workspaceRoot) &&
    isRunnableCodeArtifactFile(filePath) &&
    !readOnly &&
    !isBinary &&
    !streamingSource;
  const [codeRunState, setCodeRunState] = useState<CodeArtifactRunState>(() =>
    emptyCodeRunState(filePath)
  );
  const currentCodeRun =
    codeRunState.filePath === filePath ? codeRunState : emptyCodeRunState(filePath);
  const [runElapsedMs, setRunElapsedMs] = useState(0);
  const runAbortRef = useRef<AbortController | null>(null);
  const runGenerationRef = useRef(0);

  useEffect(() => {
    if (!currentCodeRun.running || currentCodeRun.startedAtMs === null) {
      setRunElapsedMs(0);
      return;
    }
    const startedAt = currentCodeRun.startedAtMs;
    setRunElapsedMs(Math.max(0, Date.now() - startedAt));
    const timer = window.setInterval(() => {
      setRunElapsedMs(Math.max(0, Date.now() - startedAt));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [currentCodeRun.running, currentCodeRun.startedAtMs]);

  useEffect(() => {
    let cancelled = false;
    runAbortRef.current?.abort();
    runAbortRef.current = null;
    runGenerationRef.current += 1;
    setCodeRunState(emptyCodeRunState(filePath));

    if (!canRunCodeArtifact) {
      return () => {
        cancelled = true;
      };
    }

    void (async () => {
      try {
        const fs = platform().fs;
        const receiptPath = defaultReceiptPathForScript(resolvedPath);
        if (typeof fs.exists === 'function') {
          const present = await fs.exists(receiptPath).catch(() => false);
          if (!present || cancelled) return;
        }
        const raw = await fs.readTextFile(receiptPath);
        if (cancelled) return;
        const parsed = parseCodeExecutionReceipt(raw);
        if (!parsed) return;
        setCodeRunState((prev) =>
          prev.filePath === filePath && !prev.running && prev.lastRun === null
            ? { ...prev, lastRun: parsed }
            : prev
        );
      } catch {}
    })();

    return () => {
      cancelled = true;
      runAbortRef.current?.abort();
      runAbortRef.current = null;
      runGenerationRef.current += 1;
    };
  }, [canRunCodeArtifact, filePath, resolvedPath]);

  const handleExecuteCodeArtifact = useCallback(
    async (lockMode: 'lock_if_missing' | 'require_lock') => {
      if (!workspaceRoot || !canRunCodeArtifact) return;
      if (isDirty) {
        const saved = await handleSave();
        if (!saved) return;
      }
      const generation = ++runGenerationRef.current;
      runAbortRef.current?.abort();
      const controller = new AbortController();
      runAbortRef.current = controller;
      const startedAtMs = Date.now();
      setCodeRunState((prev) => ({
        filePath,
        running: true,
        startedAtMs,
        activeOperationId: null,
        canceling: false,
        lastRun: prev.filePath === filePath ? prev.lastRun : null,
        error: null,
        errorDetail: null,
        logsOpen: prev.filePath === filePath ? prev.logsOpen : false,
      }));
      try {
        const result = await runCodeArtifact(
          {
            workspaceRoot,
            scriptPath: resolvedPath,
            runtime: 'auto',
            lockMode,
          },
          {
            signal: controller.signal,
            onStarted: (snapshot) => {
              if (runGenerationRef.current !== generation) return;
              setCodeRunState((prev) =>
                prev.filePath === filePath ? { ...prev, activeOperationId: snapshot.id } : prev
              );
            },
          }
        );
        if (runGenerationRef.current !== generation) return;
        setCodeRunState((prev) => ({
          filePath,
          running: false,
          startedAtMs: null,
          activeOperationId: null,
          canceling: false,
          lastRun: result,
          error: null,
          errorDetail: null,
          logsOpen: prev.filePath === filePath ? prev.logsOpen : false,
        }));
      } catch (runError) {
        if (runGenerationRef.current !== generation || controller.signal.aborted) return;
        const errorDetail = extractCodeExecutionErrorDetail(runError);
        setCodeRunState((prev) => ({
          filePath,
          running: false,
          startedAtMs: null,
          activeOperationId: null,
          canceling: false,
          lastRun: prev.filePath === filePath ? prev.lastRun : null,
          error: toUserMessage(runError, 'operation.failed'),
          errorDetail,
          logsOpen: Boolean(errorDetail),
        }));
      }
    },
    [canRunCodeArtifact, filePath, handleSave, isDirty, resolvedPath, workspaceRoot]
  );

  const handleCancelCodeArtifact = useCallback(async () => {
    const operationId = currentCodeRun.activeOperationId;
    if (!operationId) return;
    setCodeRunState((prev) => (prev.filePath === filePath ? { ...prev, canceling: true } : prev));
    try {
      await cancelCodeExecutionOperation(operationId);
    } catch (cancelError) {
      setCodeRunState((prev) =>
        prev.filePath === filePath
          ? {
              ...prev,
              canceling: false,
              error: toUserMessage(cancelError, 'operation.failed'),
            }
          : prev
      );
    }
  }, [currentCodeRun.activeOperationId, filePath]);

  const handleOpenOutputArtifact = useCallback((output: HashedFileRecord) => {
    useCanvasStore
      .getState()
      .openInFocusedPanel(
        getTabTypeForFile(output.absolutePath),
        output.absolutePath,
        getFilename(output.absolutePath)
      );
  }, []);

  const handleToggleCodeRunLogs = useCallback(() => {
    setCodeRunState((prev) =>
      prev.filePath === filePath ? { ...prev, logsOpen: !prev.logsOpen } : prev
    );
  }, [filePath]);

  const [runMenuOpen, setRunMenuOpen] = useState(false);
  const runMenuTriggerRef = useRef<HTMLButtonElement>(null);
  const canVerifyCodeRerun =
    canRunCodeArtifact &&
    !currentCodeRun.running &&
    currentCodeRun.lastRun?.runtime.lockStatus === 'locked';

  useEffect(() => {
    setRunMenuOpen(false);
  }, [filePath, currentCodeRun.running]);

  const runMenuEntries = useMemo<ActionMenuEntry[]>(() => {
    const entries: ActionMenuEntry[] = [];
    if (canVerifyCodeRerun) {
      entries.push({
        id: 'verify-rerun',
        label: 'Verify rerun',
        description: 'Rerun with existing lockfile and verify byte-identical outputs',
        testId: 'code-artifact-verify-rerun',
        disabled: saving,
        onSelect: () => {
          void handleExecuteCodeArtifact('require_lock');
        },
      });
    }
    if (terminalAvailable) {
      if (entries.length > 0) {
        entries.push({ id: 'terminal-separator', separator: true, label: 'Terminal' });
      }
      if (terminalFileAvailable) {
        entries.push({
          id: 'terminal-run-file',
          label: 'Run saved file in terminal',
          disabled: loading || Boolean(error) || isBinary,
          testId: 'text-editor-run-terminal-file',
          onSelect: runFile,
        });
      }
      entries.push(
        {
          id: 'terminal-run-selection',
          label: 'Run selection in terminal',
          disabled: !editorView,
          testId: 'text-editor-run-terminal-selection',
          onSelect: () => runSelection(),
        },
        {
          id: 'terminal-run-new-terminal',
          label: 'Run selection in new terminal',
          disabled: !editorView,
          testId: 'text-editor-run-terminal-new',
          onSelect: () => runSelection(true),
        }
      );
    }
    return entries;
  }, [
    canVerifyCodeRerun,
    editorView,
    error,
    handleExecuteCodeArtifact,
    isBinary,
    loading,
    runFile,
    runSelection,
    saving,
    terminalAvailable,
    terminalFileAvailable,
  ]);

  const sortedCodeRunOutputs = useMemo(
    () => (currentCodeRun.lastRun ? sortOutputArtifacts(currentCodeRun.lastRun.outputs) : []),
    [currentCodeRun.lastRun]
  );
  const codeRunVerificationMeta = currentCodeRun.lastRun
    ? verificationBadgeMeta(currentCodeRun.lastRun.verificationStatus)
    : null;
  const codeRunLogText = useMemo(() => {
    if (currentCodeRun.error && currentCodeRun.errorDetail) {
      return currentCodeRun.errorDetail;
    }
    if (!currentCodeRun.lastRun) return '';
    const stdout = currentCodeRun.lastRun.stdoutTail.trim();
    const stderr = currentCodeRun.lastRun.stderrTail.trim();
    return [stdout || null, stderr ? `[stderr]\n${stderr}` : null].filter(Boolean).join('\n\n');
  }, [currentCodeRun.error, currentCodeRun.errorDetail, currentCodeRun.lastRun]);
  const hasCodeRunLogs = codeRunLogText.length > 0;
  const showCodeRunStrip =
    canRunCodeArtifact &&
    (currentCodeRun.running || currentCodeRun.error !== null || currentCodeRun.lastRun !== null);

  if (loading) {
    return <EditorLoading />;
  }

  if (error) {
    return (
      <div className="h-full flex items-center justify-center p-4">
        <div className="text-center max-w-md">
          <div className="text-4xl mb-4">⚠️</div>
          <div className="text-lg font-medium text-fg mb-2">Failed to load file</div>
          <div className="text-sm text-fg-muted">{toUserMessage(error, 'document.openFailed')}</div>
        </div>
      </div>
    );
  }

  if (isBinary) {
    return (
      <div className="h-full flex items-center justify-center p-4">
        <div className="text-center max-w-md">
          <div className="text-4xl mb-4">📦</div>
          <div className="text-lg font-medium text-fg mb-2">Binary File</div>
          <div className="text-sm text-fg-muted">
            This file contains binary data and cannot be displayed as text.
          </div>
          <button
            onClick={handleCopyPath}
            className={`${INTERACTION_CLASS} mt-4 px-3 py-1.5 text-sm bg-bg-muted rounded transition-colors`}
          >
            Copy Path
          </button>
        </div>
      </div>
    );
  }

  if (streamingSource) {
    return (
      <div data-testid="sequence-text-tab" className="flex h-full flex-col bg-bg">
        <div className="tab-chrome-surface flex items-center justify-between gap-3 border-b border-border px-3 py-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate text-sm font-medium text-fg" title={filePath}>
              {filename}
            </span>
            <span className="shrink-0 text-xs text-fg-muted">
              {formatFileSize(streamingSource.size)} · Read-only
            </span>
          </div>
          <Button variant="appbar" onClick={handleCopyPath} title={filePath}>
            {copied ? 'Copied!' : 'Copy Path'}
          </Button>
        </div>
        <SequenceSourceText
          {...streamingSource}
          active={activeTextTab}
          onReadable={handleSequenceSourceReadable}
        />
      </div>
    );
  }

  if (largePreview) {
    return (
      <LargeTextPreviewView
        filename={filename}
        filePath={filePath}
        preview={largePreview}
        copied={copied}
        onCopyPath={handleCopyPath}
      />
    );
  }

  return (
    <div data-testid="text-viewer-tab" className="h-full flex flex-col bg-bg">
      {}
      <div className="tab-chrome-surface flex items-center justify-between px-3 py-2 border-b border-border">
        <div className="flex items-center gap-2 min-w-0">
          <span data-testid="text-editor-filename" className="font-medium text-sm text-fg truncate">
            {filename}
          </span>
          <span data-testid="text-editor-language" className="text-xs text-fg-muted uppercase">
            {language}
          </span>
          {isDirty && <span className="text-xs text-warning font-medium">Modified</span>}
          {saveSuccess && <span className="text-xs text-success font-medium">Saved!</span>}
        </div>

        <div className="flex items-center gap-2">
          {}
          {isDirty && (
            <>
              <button
                onClick={handleSave}
                disabled={saving}
                className="px-2 py-1 text-xs bg-accent text-white hover:bg-accent/90 rounded transition-colors disabled:opacity-50"
                title="Save (Cmd+S)"
              >
                {saving ? 'Saving...' : 'Save'}
              </button>
              <button
                onClick={handleDiscard}
                className={`${INTERACTION_CLASS} px-2 py-1 text-xs text-fg-muted rounded transition-colors`}
                title="Discard changes"
              >
                Discard
              </button>
              <div className="w-px h-4 bg-border" />
            </>
          )}

          {(canRunCodeArtifact || runMenuEntries.length > 0) && (
            <>
              <div className="flex items-center gap-0.5">
                {canRunCodeArtifact && currentCodeRun.running ? (
                  <Button
                    variant="danger"
                    data-testid="code-artifact-cancel"
                    disabled={!currentCodeRun.activeOperationId || currentCodeRun.canceling}
                    onClick={() => void handleCancelCodeArtifact()}
                  >
                    {currentCodeRun.canceling ? 'Canceling…' : 'Cancel'}
                  </Button>
                ) : (
                  <>
                    {canRunCodeArtifact && (
                      <Button
                        variant="primary"
                        data-testid="code-artifact-run"
                        disabled={saving}
                        onClick={() => void handleExecuteCodeArtifact('lock_if_missing')}
                        title="Run script reproducibly and record verified outputs"
                      >
                        Run
                      </Button>
                    )}
                    {runMenuEntries.length > 0 && (
                      <MenuTrigger
                        ref={runMenuTriggerRef}
                        density="compact"
                        variant="toolbar"
                        iconOnly={canRunCodeArtifact}
                        open={runMenuOpen}
                        aria-label={canRunCodeArtifact ? 'More run options' : 'Run in terminal'}
                        aria-haspopup="menu"
                        title={canRunCodeArtifact ? 'More run options' : 'Run in terminal'}
                        data-testid="text-editor-run-menu-trigger"
                        onClick={() => setRunMenuOpen((current) => !current)}
                        onKeyDown={(event) => {
                          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                            event.preventDefault();
                            setRunMenuOpen(true);
                          }
                        }}
                      >
                        {canRunCodeArtifact ? null : 'Run'}
                      </MenuTrigger>
                    )}
                  </>
                )}
              </div>
              <ActionMenu
                open={runMenuOpen && runMenuEntries.length > 0 && !currentCodeRun.running}
                label={canRunCodeArtifact ? 'More run options' : 'Run in terminal'}
                entries={runMenuEntries}
                anchorRef={runMenuTriggerRef}
                testId="text-editor-run-menu"
                onClose={() => setRunMenuOpen(false)}
              />
              <div className="w-px h-4 bg-border" />
            </>
          )}
          <button
            onClick={handleCopyPath}
            className={`${INTERACTION_CLASS} px-2 py-1 text-xs text-fg-muted rounded transition-colors`}
            title={filePath}
          >
            {copied ? 'Copied!' : 'Copy Path'}
          </button>

          {preservedRawSourceVerification.status === 'checking' && (
            <span data-testid="preserved-raw-source-checking" className="text-xs text-fg-muted">
              Checking legacy preserved source…
            </span>
          )}

          {preservedRawSourceVerification.status === 'invalid' && (
            <span
              data-testid="preserved-raw-source-invalid"
              className="text-xs text-error"
              title={toUserMessage(preservedRawSourceVerification.message, 'operation.failed')}
            >
              Legacy preserved source unavailable
            </span>
          )}

          {preservedRawSourceVerification.status === 'ready' && preservedRawSourcePath && (
            <button
              data-testid="open-preserved-raw-source"
              onClick={handleOpenPreservedRawSource}
              className="px-2 py-1 text-xs text-accent hover:bg-accent/10 rounded transition-colors"
              title={`Open captured ${preservedRawSource?.fileName ?? 'source'}`}
            >
              Open legacy preserved source
            </button>
          )}

          {}
          <button
            onClick={() => setShowLineNumbers(!showLineNumbers)}
            data-selected={showLineNumbers}
            className={`${INTERACTION_CLASS} px-2 py-1 text-xs rounded transition-colors ${
              showLineNumbers ? 'bg-accent/10 text-accent' : 'text-fg-muted '
            }`}
            title="Toggle line numbers"
          >
            #
          </button>

          {}
          <button
            onClick={() => setWordWrap(!wordWrap)}
            data-selected={wordWrap}
            className={`${INTERACTION_CLASS} px-2 py-1 text-xs rounded transition-colors ${
              wordWrap ? 'bg-accent/10 text-accent' : 'text-fg-muted '
            }`}
            title="Toggle word wrap"
          >
            ↩
          </button>
        </div>
      </div>

      {showCodeRunStrip && (
        <div data-testid="code-artifact-run-strip" className="shrink-0">
          <div className={`${UI_SEQUENCE_INFO_ROW_CLASS} flex-wrap justify-between gap-y-1 py-1`}>
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              {currentCodeRun.running ? (
                <span
                  data-testid="code-artifact-running-status"
                  className={navigationStatusClass('neutral')}
                >
                  {currentCodeRun.canceling
                    ? 'Canceling run…'
                    : runElapsedMs >= 1000
                      ? `Running reproducible script… (${formatExecutionDuration(runElapsedMs)})`
                      : 'Running reproducible script…'}
                </span>
              ) : currentCodeRun.error ? (
                <span
                  data-testid="code-artifact-run-error"
                  className={navigationStatusClass('error')}
                  title={currentCodeRun.errorDetail ?? toUserMessage(currentCodeRun.error, 'operation.failed')}
                >
                  {toUserMessage(currentCodeRun.error, 'operation.failed')}
                </span>
              ) : (
                currentCodeRun.lastRun &&
                codeRunVerificationMeta && (
                  <>
                    <span
                      data-testid="code-artifact-verification-status"
                      className={navigationStatusClass(codeRunVerificationMeta.tone)}
                    >
                      {codeRunVerificationMeta.label}
                    </span>
                    <span
                      data-testid="code-artifact-runtime"
                      className="rounded bg-bg-muted px-1.5 py-0.5 font-mono text-xs text-fg"
                    >
                      {runtimeBadgeLabel(currentCodeRun.lastRun.runtime)}
                    </span>
                    <span
                      data-testid="code-artifact-duration"
                      className="shrink-0 text-xs text-fg-subtle"
                    >
                      {formatExecutionDuration(currentCodeRun.lastRun.durationMs)}
                    </span>
                  </>
                )
              )}
            </div>

            {(currentCodeRun.lastRun || hasCodeRunLogs) && (
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                {sortedCodeRunOutputs.map((output) => (
                  <Button
                    key={output.relativePath}
                    variant="compact-secondary"
                    data-testid="code-artifact-output-chip"
                    data-output-kind={output.kind}
                    title={
                      output.kind === 'interactive_view'
                        ? `Open interactive view: ${output.absolutePath}`
                        : `Open output: ${output.absolutePath}`
                    }
                    onClick={() => handleOpenOutputArtifact(output)}
                  >
                    {output.relativePath}
                  </Button>
                ))}
                {hasCodeRunLogs && (
                  <Button
                    variant="compact-secondary"
                    data-testid="code-artifact-logs-toggle"
                    aria-expanded={currentCodeRun.logsOpen}
                    onClick={handleToggleCodeRunLogs}
                  >
                    {currentCodeRun.logsOpen ? 'Hide logs' : 'Logs'}
                  </Button>
                )}
              </div>
            )}
          </div>
          {hasCodeRunLogs && currentCodeRun.logsOpen && (
            <pre
              data-testid="code-artifact-logs"
              className="max-h-40 overflow-auto border-b border-border bg-bg-inset px-3 py-2 font-mono text-xs text-fg whitespace-pre-wrap break-words"
            >
              {codeRunLogText}
            </pre>
          )}
        </div>
      )}

      {}
      <div className="flex-1 overflow-hidden">
        <Suspense fallback={<EditorLoading />}>
          <CodeEditor
            value={editedContent ?? ''}
            onChange={handleEditorChange}
            language={language}
            darkMode={darkMode}
            showLineNumbers={showLineNumbers}
            wordWrap={wordWrap}
            readOnly={readOnly}
            onSave={handleSave}
            onUndo={
              document instanceof FileDocumentClient
                ? () => {
                    void document.execute({ kind: 'undo' }).catch(() => {});
                  }
                : undefined
            }
            onRedo={
              document instanceof FileDocumentClient
                ? () => {
                    void document.execute({ kind: 'redo' }).catch(() => {});
                  }
                : undefined
            }
            onCursorLineChange={setCursorLine}
            ariaLabel={`Code editor for ${filename}`}
            revealPosition={textCursor}
            onReady={setEditorView}
          />
        </Suspense>
      </div>

      {}
      <div
        data-testid="text-editor-status"
        className="flex items-center justify-between px-3 py-1 border-t border-border bg-bg-subtle text-xs text-fg-muted"
      >
        <div className="flex items-center gap-3">
          <span>Ln {cursorLine}</span>
          <span>{lineCount} lines</span>
        </div>
        <div className="flex items-center gap-3">
          <span>UTF-8</span>
          {isDirty && <span className="text-warning">Unsaved</span>}
        </div>
      </div>
    </div>
  );
}

function preservedRawSourceAbsolutePath(
  artifactPath: string,
  relativeRawSourcePath: string
): string | null {
  const normalizedArtifactPath = artifactPath.replace(/\\/g, '/');
  const marker = '/Benchling Imports/';
  const markerIndex = normalizedArtifactPath.lastIndexOf(marker);
  if (markerIndex < 0) return null;
  const workspaceRoot = normalizedArtifactPath.slice(0, markerIndex);
  if (!workspaceRoot || !relativeRawSourcePath.startsWith('.dnaforge/migration/archive/')) {
    return null;
  }
  return `${workspaceRoot}/${relativeRawSourcePath}`;
}

function LargeTextPreviewView({
  filename,
  filePath,
  preview,
  copied,
  onCopyPath,
}: {
  filename: string;
  filePath: string;
  preview: LargeTextPreview;
  copied: boolean;
  onCopyPath: () => void;
}) {
  return (
    <div data-testid="large-text-preview" className="h-full flex flex-col bg-bg">
      <div className="flex items-center justify-between gap-3 px-3 py-2 border-b border-border bg-bg-subtle">
        <div className="min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="font-medium text-sm text-fg truncate" title={filePath}>
              {filename}
            </span>
            <span className="text-xs text-fg-muted">Large text preview</span>
            <span className="text-xs text-fg-muted">{formatBytes(preview.fileSizeBytes)}</span>
          </div>
          <div className="text-xs text-fg-muted mt-0.5">
            Full editing is disabled above {formatBytes(MAX_FULL_TEXT_FILE_SIZE)} to keep the
            renderer responsive.
          </div>
        </div>
        <button
          onClick={onCopyPath}
          className={`${INTERACTION_CLASS} px-2 py-1 text-xs text-fg-muted rounded transition-colors flex-shrink-0`}
          title={filePath}
        >
          {copied ? 'Copied!' : 'Copy Path'}
        </button>
      </div>

      <div className="flex-1 min-h-0 overflow-auto bg-bg-inset">
        {preview.previewText !== null ? (
          <>
            <div className="px-4 py-2 border-b border-border text-xs text-fg-muted bg-bg">
              Showing the first {formatBytes(preview.previewBytes)}
              {preview.fileSizeBytes > preview.previewBytes ? ' of this file.' : '.'}
            </div>
            <pre className="p-4 text-xs font-mono text-fg whitespace-pre-wrap">
              {preview.previewText}
            </pre>
          </>
        ) : (
          <div className="h-full flex items-center justify-center p-4">
            <div className="max-w-md text-center">
              <div className="text-lg font-medium text-fg mb-2">Preview unavailable</div>
              <div className="text-sm text-fg-muted">
                {preview.previewSkipped
                  ? `Preview is skipped for files above ${formatBytes(
                      MAX_LARGE_PREVIEW_SOURCE_BYTES
                    )}.`
                  : preview.previewError || 'The file could not be sampled.'}
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="flex items-center justify-between px-3 py-1 border-t border-border bg-bg-subtle text-xs text-fg-muted">
        <span>UTF-8 preview</span>
        <span>read-only</span>
      </div>
    </div>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kib = bytes / 1024;
  if (kib < 1024) return `${kib.toFixed(1)} KB`;
  return `${(kib / 1024).toFixed(1)} MB`;
}
