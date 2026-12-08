import { INTERACTION_CLASS } from '@waypoint/ui-components';
import { toUserMessage } from '@waypoint/user-messages';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { getFilename } from '../utils/fileTypes';
import { platform } from '../platform';
import { resolveFilePathWithFallback } from '../hooks/resolveFilePath';
import { commitReadableContent, failReadableContent } from '../lib/readable-content-telemetry';
import { FRAME_TAB_NAME_PREFIX } from '../shared/frame-tab-navigation';
import { useInitialLiteralOpenSnapshot } from '../features/document-opening/literal-open-snapshot';

type ViewMode = 'rendered' | 'source';
type HtmlReadState =
  | { filePath: string; phase: 'loading' }
  | { filePath: string; phase: 'ready'; html: string; documentUrl: string | null }
  | { filePath: string; phase: 'failed'; message: string };

interface HtmlViewerTabProps {
  filePath: string;
}

export function HtmlViewerTab({ filePath }: HtmlViewerTabProps) {
  const readInitialSnapshot = useInitialLiteralOpenSnapshot(filePath, 'html');
  const [read, setRead] = useState<HtmlReadState>({ filePath, phase: 'loading' });
  const current: HtmlReadState = read.filePath === filePath ? read : { filePath, phase: 'loading' };
  const html = current.phase === 'ready' ? current.html : null;
  const documentUrl = current.phase === 'ready' ? current.documentUrl : null;
  const loading = current.phase === 'loading';
  const error = current.phase === 'failed' ? current.message : null;
  const [mode, setMode] = useState<ViewMode>('rendered');
  const [allowScripts, setAllowScripts] = useState(false);
  const frameName = useMemo(
    () => `${FRAME_TAB_NAME_PREFIX}${crypto.randomUUID()}`,
    [filePath, allowScripts]
  );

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
        const content = await (readInitialSnapshot()?.text ?? platform().fs.readTextFile(resolved));
        if (cancelled) return;
        const url = documents ? await documents.open(content) : null;
        if (cancelled) {
          if (url) closeDocument(url);
          return;
        }
        openedUrl = url;
        setRead({ filePath, phase: 'ready', html: content, documentUrl: url });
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
  }, [filePath, readInitialSnapshot]);

  const handleCopyPath = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(filePath);
    } catch (err) {
      console.error('Failed to copy path:', err);
    }
  }, [filePath]);

  const sandbox = allowScripts ? 'allow-scripts' : '';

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
          {mode === 'rendered' && (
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

          <button
            onClick={handleCopyPath}
            className={`${INTERACTION_CLASS} px-2 py-1 text-xs text-fg-muted rounded transition-colors`}
            title={filePath}
          >
            Copy Path
          </button>
        </div>
      </div>

      {}
      {mode === 'rendered' ? (
        <iframe
          key={frameName}
          name={frameName}
          data-testid="html-viewer-iframe"
          title={filename}
          src={documentUrl || undefined}
          srcDoc={documentUrl ? undefined : (html ?? '')}
          sandbox={sandbox}
          referrerPolicy="no-referrer"
          className="flex-1 w-full border-0 bg-white"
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
      <div className="px-3 py-1.5 border-t border-border bg-bg-subtle text-xs text-fg-muted text-center">
        {mode === 'rendered'
          ? allowScripts
            ? 'Sandboxed (scripts enabled, opaque origin) — the page cannot access the app or your files.'
            : 'Sandboxed preview — scripts are disabled. Enable scripts for interactive pages.'
          : 'Raw HTML source.'}
      </div>
    </div>
  );
}
