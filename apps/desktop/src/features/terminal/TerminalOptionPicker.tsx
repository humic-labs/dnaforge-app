import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import {
  PresentationScopeContext,
  usePresentationOverlay,
} from '../../presentation/PresentationSurface';
import { safeFocus } from '../../shared/utils/safeFocus';

export function useTerminalOptionPicker(
  count: number,
  query: string,
  onClose: () => void,
  { scrollSelection = false, focusInput = false } = {}
) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const [selected, setSelected] = useState(0);
  const index = Math.min(selected, Math.max(0, count - 1));
  useEffect(() => {
    dialog.current?.showModal();
    if (focusInput) safeFocus(input.current);
  }, [focusInput]);
  useEffect(() => {
    if (scrollSelection)
      document.getElementById(`${listId}-${index}`)?.scrollIntoView({ block: 'nearest' });
  }, [index, listId, query, scrollSelection]);

  return {
    dialog,
    input,
    index,
    setSelected,
    close() {
      dialog.current?.close();
      onClose();
    },
    combobox(onEnter: (event: KeyboardEvent<HTMLInputElement>) => void) {
      return {
        ref: input,
        autoFocus: true,
        role: 'combobox',
        value: query,
        'aria-autocomplete': 'list' as const,
        'aria-expanded': true,
        'aria-controls': listId,
        'aria-activedescendant': count ? `${listId}-${index}` : undefined,
        onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            setSelected(count ? (index + (event.key === 'ArrowDown' ? 1 : -1) + count) % count : 0);
          } else if (event.key === 'Enter') {
            event.preventDefault();
            onEnter(event);
          }
        },
      };
    },
    listbox: { id: listId, role: 'listbox', className: 'dnaforge-terminal-history' },
    option(row: number) {
      return {
        id: `${listId}-${row}`,
        role: 'option',
        'aria-selected': row === index,
        tabIndex: -1,
        onMouseDown: (event: MouseEvent<HTMLButtonElement>) => event.preventDefault(),
        onMouseMove: () => setSelected(row),
      };
    },
  };
}

export function TerminalPickerDialog({
  picker,
  title,
  label = title,
  closeLabel,
  actions,
  children,
}: {
  picker: ReturnType<typeof useTerminalOptionPicker>;
  title: string;
  label?: string;
  closeLabel?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const presentation = usePresentationOverlay('modal');
  return (
    <PresentationScopeContext.Provider value={presentation.scope}>
      <dialog
        ref={presentation.bindRef(picker.dialog, '0')}
        data-terminal-surface
        aria-label={label}
        className="dnaforge-terminal-command-picker bg-bg text-fg"
        onCancel={(event) => {
          event.preventDefault();
          picker.close();
        }}
      >
        <div className="dnaforge-terminal-toolbar">
          <h2>{title}</h2>
          {actions}
          <button className="wp-interactive" aria-label={closeLabel} onClick={picker.close}>
            Close
          </button>
        </div>
        {children}
      </dialog>
    </PresentationScopeContext.Provider>
  );
}
