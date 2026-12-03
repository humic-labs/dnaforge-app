import { useMemo } from 'react';
import { ActionMenu } from '../../components/ActionMenu';
import {
  PresentationScopeContext,
  usePresentationScope,
} from '../../presentation/PresentationSurface';

export interface TerminalMenuAction {
  id: string;
  label: string;
  disabled?: boolean;
  run(): void;
}

export function TerminalContextMenu({
  x,
  y,
  surface,
  actions,
  onClose,
}: {
  x: number;
  y: number;
  surface: string;
  actions: TerminalMenuAction[];
  onClose(): void;
}) {
  const { owner } = usePresentationScope();
  const scope = useMemo(() => ({ id: surface, owner }), [surface, owner]);
  return (
    <PresentationScopeContext.Provider value={scope}>
      <ActionMenu
        open
        label="Terminal actions"
        anchorPoint={{ x, y }}
        onClose={onClose}
        entries={actions.map(({ id, label, disabled, run }) => ({
          id,
          label,
          disabled,
          onSelect: run,
        }))}
      />
    </PresentationScopeContext.Provider>
  );
}
