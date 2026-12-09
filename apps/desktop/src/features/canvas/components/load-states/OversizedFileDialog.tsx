import {
  usePresentationOverlay,
  PresentationScopeContext,
  usePresentationListener,
} from '../../../../presentation/PresentationSurface';
import { Button } from '../../../../components/ui';

import { useEffect, useRef } from 'react';
import { formatFileSize } from '../../../../shared/oversized-guard';

interface OversizedFileDialogProps {
  fileName: string;
  sizeBytes: number;
  onConfirm: () => void;
  onCancel: () => void;
}

interface OversizedFileBlockProps {
  fileName: string;
  sizeBytes: number;
  onDismiss: () => void;
}

export function OversizedFileDialog(props: OversizedFileDialogProps) {
  return <FileSizeDialog kind="warn" {...props} />;
}

export function OversizedFileBlock(props: OversizedFileBlockProps) {
  return <FileSizeDialog kind="block" {...props} />;
}

function FileSizeDialog(
  props:
    | ({ kind: 'warn' } & OversizedFileDialogProps)
    | ({ kind: 'block' } & OversizedFileBlockProps)
) {
  const warn = props.kind === 'warn';
  const onCancel = warn ? props.onCancel : props.onDismiss;
  const onConfirm = warn ? props.onConfirm : props.onDismiss;
  const id = warn ? 'oversized-file-dialog' : 'oversized-file-block';
  const titleId = `${id}-title`;
  const presentationOverlay = usePresentationOverlay('modal');
  const presentationEvents = usePresentationListener(presentationOverlay.scope);

  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        onConfirm();
      }
    };

    const handleClickOutside = (e: MouseEvent) => {
      if (dialogRef.current && !dialogRef.current.contains(e.target as Node)) {
        onCancel();
      }
    };

    presentationEvents.add(window, 'keydown', handleKeyDown);
    const timer = setTimeout(() => {
      document.addEventListener('mousedown', handleClickOutside);
    }, 0);

    return () => {
      presentationEvents.remove(window, 'keydown', handleKeyDown);
      clearTimeout(timer);
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [onCancel, onConfirm, presentationEvents]);

  return (
    <div
      ref={presentationOverlay.bindRef(undefined, '0')}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
      data-testid={id}
    >
      <PresentationScopeContext.Provider value={presentationOverlay.scope}>
        <div
          ref={dialogRef}
          className="bg-bg border border-border rounded-lg shadow-xl max-w-md w-full mx-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
        >
          <div className="px-4 py-3 border-b border-border">
            <h2 id={titleId} className="text-sm font-medium text-fg">
              {warn ? 'Open this large file?' : 'File too large to open'}
            </h2>
          </div>
          <div className="px-4 py-3 space-y-2">
            <p className="text-sm text-fg-muted">
              <span className="font-medium text-fg">{props.fileName}</span> is{' '}
              <span className="font-medium text-fg">{formatFileSize(props.sizeBytes)}</span>
              {warn ? (
                <>. Loading it can be slow and may freeze the app while parsing.</>
              ) : (
                <>. Streaming load for files over 256&nbsp;MB isn{"'"}t supported yet.</>
              )}
            </p>
          </div>
          <div className="px-4 py-3 border-t border-border flex items-center justify-end gap-2">
            {warn && (
              <Button type="button" onClick={onCancel} data-testid="oversized-file-dialog-cancel">
                Cancel
              </Button>
            )}
            <Button
              type="button"
              onClick={onConfirm}
              variant="primary"
              data-testid={warn ? 'oversized-file-dialog-confirm' : 'oversized-file-block-dismiss'}
              autoFocus
            >
              {warn ? 'Open anyway' : 'Got it'}
            </Button>
          </div>
        </div>
      </PresentationScopeContext.Provider>
    </div>
  );
}
