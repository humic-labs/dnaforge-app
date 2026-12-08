import type { CSSProperties, ReactNode } from 'react';
import { webglThemeColorToCss, webglThemeForMode } from '@waypoint/genome-renderer';
import type { BamTrackImportController } from './useBamTrackImport';

export function IndexedGenomeViewerSurface(
  props:
    | { mode: 'deferred' }
    | {
        mode: 'continuous-overview' | 'contact-matrix' | 'aligned-comparison';
        themeMode: 'light' | 'dark';
        children: ReactNode;
      }
) {
  if (props.mode === 'deferred') {
    return <div data-testid="indexed-genome-viewer-deferred" className="h-full bg-bg" />;
  }

  const trackBackground = webglThemeColorToCss(webglThemeForMode(props.themeMode).background);
  const trackSurfaceStyle: CSSProperties & { '--indexed-viewer-track-background': string } = {
    backgroundColor: trackBackground,
    '--indexed-viewer-track-background': trackBackground,
  };
  return (
    <div
      className="relative flex h-full w-full min-w-0 flex-col overflow-hidden bg-bg"
      style={trackSurfaceStyle}
      data-testid="indexed-genome-viewer"
      data-viewer-mode={props.mode}
    >
      {props.children}
    </div>
  );
}

export function AlignedReadRepairNotice({ bamImport }: { bamImport: BamTrackImportController }) {
  if (bamImport.lastOperation !== 'repair' || (!bamImport.busy && !bamImport.notice)) {
    return null;
  }
  const isError = bamImport.notice?.kind === 'error';
  return (
    <div
      role={isError ? 'alert' : 'status'}
      aria-live={isError ? 'assertive' : 'polite'}
      data-testid="aligned-read-repair-notice"
      data-notice-kind={bamImport.notice?.kind ?? 'progress'}
      className={`absolute left-1/2 top-2 z-30 flex max-w-[min(40rem,calc(100%-2rem))] -translate-x-1/2 items-center gap-3 rounded-md border bg-bg/95 px-3 py-2 text-xs shadow-sm backdrop-blur-sm ${
        isError ? 'border-danger/40 text-danger' : 'border-border text-fg'
      }`}
    >
      <span>{bamImport.busy ?? bamImport.notice?.text}</span>
      {bamImport.notice ? (
        <button
          type="button"
          onClick={bamImport.clearNotice}
          aria-label="Dismiss aligned-read Repair status"
          className="shrink-0 rounded px-1.5 py-0.5 font-semibold wp-interactive"
        >
          Dismiss
        </button>
      ) : null}
    </div>
  );
}

export function IndexedGenomeAnnotationOwnerPendingNotice({ pending }: { pending: boolean }) {
  if (!pending) return null;
  return (
    <div
      data-testid="indexed-genome-annotation-owner-pending"
      role="status"
      aria-live="polite"
      className="pointer-events-none absolute bottom-2 right-2 z-10 rounded-md border border-border bg-bg/90 px-3 py-2 text-xs text-fg-muted shadow-sm"
    >
      Preparing annotation detail for this zoom level…
    </div>
  );
}
