import { TerminalPickerDialog, useTerminalOptionPicker } from './TerminalOptionPicker';
import { useState } from 'react';
import type { ILink } from '@xterm/xterm';
import type { DetectedTerminalLinks } from './terminal-detected-links';

export interface TerminalLinksProps {
  result: DetectedTerminalLinks;
  loading: boolean;
  all: boolean;
  onExpand(): void;
  onClose(): void;
  onOpen(link: ILink): void;
}

export function TerminalLinks({
  result,
  loading,
  all,
  onExpand,
  onClose,
  onOpen,
}: TerminalLinksProps) {
  const [query, setQuery] = useState('');
  const matches = result.links.filter((link) =>
    link.text.toLocaleLowerCase().includes(query.toLocaleLowerCase())
  );
  const picker = useTerminalOptionPicker(matches.length, query, onClose, { scrollSelection: true });
  const { dialog, index, listId, setSelected } = picker;
  const open = (link?: ILink) => {
    if (link) {
      dialog.current?.close();

      onOpen(link);
    }
  };
  return (
    <TerminalPickerDialog picker={picker} label="Open detected terminal link">
      <div className="dnaforge-terminal-toolbar">
        <h2>Open detected link</h2>
        <button className="wp-interactive" onClick={picker.close}>
          Close
        </button>
      </div>
      <input
        ref={picker.input}
        autoFocus
        role="combobox"
        aria-autocomplete="list"
        aria-expanded="true"
        aria-controls={listId}
        aria-activedescendant={matches.length ? `${listId}-${index}` : undefined}
        value={query}
        onKeyDown={picker.handleInputKey(() => open(matches[index]))}
        aria-label="Search detected terminal links"
        placeholder="Search links"
        onChange={(event) => {
          setQuery(event.target.value);
          setSelected(0);
        }}
      />
      <div
        id={listId}
        role="listbox"
        className="dnaforge-terminal-history"
        aria-label="Detected terminal links"
      >
        {matches.map((link, row) => (
          <button
            key={`${link.range.start.y}:${link.range.start.x}:${link.text}`}
            id={`${listId}-${row}`}
            role="option"
            aria-selected={row === index}
            tabIndex={-1}
            onMouseDown={(event) => event.preventDefault()}
            onMouseMove={() => setSelected(row)}
            onClick={() => open(link)}
          >
            <span className="dnaforge-terminal-history-command">{link.text}</span>
            <span>
              {link.kind === 'search'
                ? 'Search files'
                : /^https?:/i.test(link.text)
                  ? 'Web'
                  : 'Local'}
            </span>
          </button>
        ))}
        {!matches.length && (
          <p role="status">{loading ? 'Finding links…' : 'No matching links.'}</p>
        )}
      </div>
      <div className="dnaforge-terminal-toolbar">
        <span>
          {result.atLimit
            ? 'Showing at most 1,000 links'
            : all
              ? 'Scrollback links'
              : 'Visible links'}
        </span>
        {!all && (
          <button className="wp-interactive" disabled={loading} onClick={onExpand}>
            Search scrollback
          </button>
        )}
        <button
          className="wp-interactive"
          disabled={!matches.length}
          onClick={() => open(matches[index])}
        >
          Open link
        </button>
      </div>
    </TerminalPickerDialog>
  );
}
