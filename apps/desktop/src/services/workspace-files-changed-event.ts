import {
  DESKTOP_EVENTS,
  type WorkspaceFilesChangedDetail,
} from '../shared/desktop-event-bus';

export const WORKSPACE_FILES_CHANGED_EVENT = DESKTOP_EVENTS.workspaceFilesChanged;
export type { WorkspaceFilesChangedDetail };
