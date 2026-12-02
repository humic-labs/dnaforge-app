import {
  DESKTOP_EVENTS,
  emitDesktopEvent,
  type WorkspaceReconciledEventDetail,
} from '../shared/desktop-event-bus';

export const WORKSPACE_RECONCILED_EVENT = DESKTOP_EVENTS.workspaceReconciled;
export type { WorkspaceReconciledEventDetail };

export function notifyWorkspaceReconciled(workspaceRoot: string, path: string | null = null): void {
  emitDesktopEvent('waypoint:workspace-reconciled', { path, workspaceRoot });
}
