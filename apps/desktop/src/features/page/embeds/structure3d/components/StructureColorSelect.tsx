import { MenuNativeSelect } from '@waypoint/ui-components';
import type { ReactNode } from 'react';
import { applyNativeProteinView } from '../hooks/proteinViewMachine';
import type { ProteinExtensionView } from '../hooks/useProteinExtensionView';

export type ColorExtension = Pick<
  ProteinExtensionView,
  'active' | 'pending' | 'selectedId' | 'select'
>;

export function StructureColorSelect<Mode extends string>({
  extensions,
  label,
  value,
  disabled,
  onChange,
  children,
}: {
  extensions?: ColorExtension;
  label: string;
  value: Mode | '';
  disabled?: boolean;
  onChange: (mode: Mode) => void;
  children: ReactNode;
}) {
  const extensionColors = Boolean(extensions?.active || extensions?.pending);
  return (
    <MenuNativeSelect
      aria-label={label}
      data-testid="color-mode-select"
      value={extensionColors ? 'extension' : value}
      disabled={disabled}
      onChange={(event) => {
        applyNativeProteinView(extensions, () => onChange(event.target.value as Mode));
      }}
    >
      {extensionColors && (
        <option value="extension" disabled>
          {extensions?.pending ? 'Applying extension…' : 'Extension colors'}
        </option>
      )}
      {children}
    </MenuNativeSelect>
  );
}
