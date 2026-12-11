import { ActionMenu } from '../../../components/ActionMenu';
import { useMergePaneAction } from '../tab-menu-presentation';

interface TabBarContextMenuProps {
  position: { x: number; y: number };
  panelId: string;
  onClose: () => void;
}

export function TabBarContextMenu({ position, panelId, onClose }: TabBarContextMenuProps) {
  const merge = useMergePaneAction(panelId, 'Merge tabs with...');
  return (
    <ActionMenu
      open
      label="Tab bar actions"
      anchorPoint={position}
      onClose={onClose}
      testId="tabbar-context-menu"
      entries={[merge]}
    />
  );
}
