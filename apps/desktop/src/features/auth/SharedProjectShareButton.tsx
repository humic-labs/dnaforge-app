import { isDesktopSignInEnabled, isWorkspaceCloudSyncEnabled } from './desktop-cloud-features';
import type { CSSProperties } from 'react';
import { useAuthStore } from '../../stores/auth-store';
import { openProjectSharing } from './cloud-surface-store';

export function SharedProjectShareButton() {
  const signInEnabled = isDesktopSignInEnabled();
  const cloudSyncEnabled = isWorkspaceCloudSyncEnabled();
  const signedIn = useAuthStore((s) => s.state.status === 'signed-in');
  if (!signInEnabled || !cloudSyncEnabled || !signedIn) return null;
  return (
    <button
      type="button"
      data-testid="shared-project-share"
      title="Invite people to this project"
      onClick={() => openProjectSharing()}
      className="ml-1 inline-flex items-center rounded border border-border px-1.5 py-0.5 text-[10px] font-medium text-fg-muted wp-interactive "
      style={{ WebkitAppRegion: 'no-drag' } as CSSProperties}
    >
      Share
    </button>
  );
}
