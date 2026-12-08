import { formatShortcut } from '@waypoint/ui-components/keyboard';
import { ActivityButton, createNavigationIcon } from './ui/navigation';

interface ActivityBarDevButtonsProps {
  onToggleDevPanel: () => void;
  devPanelOpen?: boolean;
}

const CodeIcon = createNavigationIcon(
  1.5,
  <>
    <polyline points="7 8 3 12 7 16" />
    <line x1="13" y1="6" x2="11" y2="18" />
    <polyline points="17 8 21 12 17 16" />
  </>
);

export function ActivityBarDevButtons({
  onToggleDevPanel,
  devPanelOpen,
}: ActivityBarDevButtonsProps) {
  return (
    <ActivityButton
      captureNavigation={false}
      icon={<CodeIcon className="w-full h-full" />}
      label={`Dev Scenarios (${formatShortcut(['cmd', 'shift', '.'])})`}
      active={!!devPanelOpen}
      onClick={onToggleDevPanel}
      testId="dev-scenarios-button"
    />
  );
}
