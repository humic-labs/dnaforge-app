import { useSyncExternalStore } from 'react';
import { Button } from '../../components/ui/controls';
import { normalizePathForBoundary } from '@waypoint/scientific-artifacts/shared/path-boundary';
import { fileRelocationOwner } from './file-relocation';
import type { RelocationRefresh } from './file-relocation-recovery';

export function FileRelocationNotice({
  roots,
  refresh,
}: {
  roots: readonly string[];
  refresh?: RelocationRefresh;
}) {
  const entries = useSyncExternalStore(
    fileRelocationOwner.subscribe,
    fileRelocationOwner.getSnapshot
  );
  return (
    <>
      {entries
        .filter((entry) => {
          const root = entry.workspaceRoot;
          return (
            root !== null &&
            roots.some(
              (candidate) => normalizePathForBoundary(candidate) === normalizePathForBoundary(root)
            )
          );
        })
        .map((entry) => (
          <div
            key={entry.id}
            role="status"
            className="border-b border-border px-3 py-2 text-xs text-fg-muted"
          >
            <p>
              {entry.action === 'rename' ? 'File renamed.' : 'File moved.'}{' '}
              {entry.status === 'working'
                ? 'Updating the project…'
                : 'The project update needs retry.'}
            </p>
            {entry.status === 'pending' && (
              <Button
                variant="link"
                onClick={() => {
                  void fileRelocationOwner.retry(entry.id, refresh);
                }}
              >
                {entry.stage === 'refresh' ? 'Refresh moved file' : 'Retry move update'}
              </Button>
            )}
          </div>
        ))}
    </>
  );
}
