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
  const { dialog, index, setSelected } = picker;
  const open = (link?: ILink) => {
    if (link) {
      dialog.current?.close();

      onOpen(link);
    }
  };
  return (
    <TerminalPickerDialog
      picker={picker}
      title="Open detected link"
      label="Open detected terminal link"
    >
      <input
        {...picker.combobox(() => open(matches[index]))}
        aria-label="Search detected terminal links"
        placeholder="Search links"
        onChange={(event) => {
          setQuery(event.target.value);
          setSelected(0);
        }}
      />
      <div {...picker.listbox} aria-label="Detected terminal links">
        {matches.map((link, row) => (
          <button
            key={`${link.range.start.y}:${link.range.start.x}:${link.text}`}
            {...picker.option(row)}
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
