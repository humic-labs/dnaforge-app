import { TerminalPickerDialog, useTerminalOptionPicker } from './TerminalOptionPicker';
import { toUserMessage } from '@waypoint/user-messages';
import { useCallback, useEffect, useRef } from 'react';
import type { TerminalFileSearchResult } from '../../shared/terminal-ipc';

export interface TerminalFileSearchProps {
  query: string;
  loading: boolean;
  autoOpen: boolean;
  hasProjects: boolean;
  result: TerminalFileSearchResult;
  error?: string;
  onQueryChange(query: string): void;
  onClose(): void;
  onOpen(path: string): void;
}

export function TerminalFileSearch({
  query,
  loading,
  autoOpen,
  hasProjects,
  result,
  error,
  onQueryChange,
  onClose,
  onOpen,
}: TerminalFileSearchProps) {
  const openedRequest = useRef<string | null>(null);
  const picker = useTerminalOptionPicker(result.paths.length, query, onClose);
  const { dialog, index, setSelected } = picker;
  const open = useCallback(
    (path?: string) => {
      if (!path || loading || openedRequest.current === result.requestId) return;
      openedRequest.current = result.requestId;
      dialog.current?.close();

      onOpen(path);
    },
    [dialog, loading, result.requestId, onOpen]
  );
  useEffect(() => {
    setSelected(0);
  }, [query, setSelected]);
  useEffect(() => {
    if (autoOpen && !loading && !result.incomplete && result.paths.length === 1)
      open(result.paths[0]);
  }, [autoOpen, loading, result.incomplete, result.paths, open]);
  return (
    <TerminalPickerDialog picker={picker} title="Find terminal file" label="Find terminal file">
      <input
        {...picker.combobox(() => open(result.paths[index]))}
        aria-label="Search project filenames"
        maxLength={1024}
        onChange={(event) => onQueryChange(event.target.value)}
      />
      <div {...picker.listbox} aria-label="Matching project files" aria-busy={loading}>
        {result.paths.map((path, row) => (
          <button key={path} {...picker.option(row)} onClick={() => open(path)}>
            <span className="dnaforge-terminal-history-command">{path}</span>
          </button>
        ))}
        {error ? (
          <p role="alert">{toUserMessage(error, 'operation.failed')}</p>
        ) : (
          !result.paths.length && (
            <p role="status">
              {!hasProjects
                ? 'Open a project to search its files.'
                : loading
                  ? 'Finding files…'
                  : 'No matching files.'}
            </p>
          )
        )}
      </div>
      <div className="dnaforge-terminal-toolbar">
        <span>
          {result.incomplete
            ? 'More files may match. Narrow the search.'
            : 'Files in open projects'}
        </span>
        <button
          className="wp-interactive"
          disabled={loading || !result.paths.length}
          onClick={() => open(result.paths[index])}
        >
          Open file
        </button>
      </div>
    </TerminalPickerDialog>
  );
}
