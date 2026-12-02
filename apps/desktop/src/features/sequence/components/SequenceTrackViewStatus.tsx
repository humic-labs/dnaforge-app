import { useState } from 'react';
import { Button, TextField } from '../../../components/ui';
import type { SavedTrackView } from '../../../shared/track-view';

export function SequenceTrackViewStatus({
  saved,
  error,
  onRename,
  onRetry,
}: {
  saved?: SavedTrackView;
  error?: string;
  onRename: (name: string) => void;
  onRetry: () => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  if (!saved && !error) return null;
  return (
    <div className="flex items-center gap-2 px-3 py-1 text-xs text-fg-muted">
      {saved &&
        (draft === null ? (
          <>
            <Button
              variant="link"
              aria-label="Rename Track view"
              onClick={() => setDraft(saved.document.name)}
            >
              {saved.document.name}
            </Button>
            <time dateTime={saved.document.updatedAt}>
              Saved {new Date(saved.document.updatedAt).toLocaleString()}
            </time>
          </>
        ) : (
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (!draft.trim()) return;
              if (draft.trim() !== saved.document.name) onRename(draft.trim());
              setDraft(null);
            }}
          >
            <TextField
              aria-label="Track view name"
              value={draft}
              autoFocus
              maxLength={200}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') setDraft(null);
              }}
            />
            <Button type="submit" disabled={!draft.trim()}>
              Rename
            </Button>
            <Button type="button" onClick={() => setDraft(null)}>
              Cancel
            </Button>
          </form>
        ))}
      {error && (
        <>
          <span role="alert">{error}</span>
          <Button onClick={onRetry}>Retry</Button>
        </>
      )}
    </div>
  );
}
