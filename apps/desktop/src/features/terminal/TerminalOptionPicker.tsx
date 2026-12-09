import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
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
    listId,
    handleInputKey(onEnter: (event: KeyboardEvent<HTMLInputElement>) => void) {
      return (event: KeyboardEvent<HTMLInputElement>) => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          setSelected(count ? (index + (event.key === 'ArrowDown' ? 1 : -1) + count) % count : 0);
        } else if (event.key === 'Enter') {
          event.preventDefault();
          onEnter(event);
        }
      };
    },
  };
}

export function TerminalPickerDialog({
  picker,
  label,
  children,
}: {
  picker: ReturnType<typeof useTerminalOptionPicker>;
  label: string;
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
        {children}
      </dialog>
    </PresentationScopeContext.Provider>
  );
}
