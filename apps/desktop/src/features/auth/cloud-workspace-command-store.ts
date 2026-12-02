import { create } from 'zustand';

export type CloudWorkspaceCommandAction =
  | 'enable'
  | 'force'
  | 'share'
  | 'delete'
  | 'resolve-keep-local'
  | 'resolve-use-remote'
  | 'people'
  | 'reconcile'
  | 'resolve-merge'
  | 'recover'
  | 'selection';

export interface ActiveCloudWorkspaceCommand {
  readonly id: symbol;
  readonly action: CloudWorkspaceCommandAction;
  readonly workspaceUuid: string;
}

export interface ActiveCloudOpenCommand {
  readonly id: symbol;
  readonly remoteWorkspaceId: string;
}

interface CloudWorkspaceCommandState {
  byWorkspace: Record<string, ActiveCloudWorkspaceCommand>;
  openingProject: ActiveCloudOpenCommand | null;
  tryBeginWorkspaceCommand(
    workspaceUuid: string,
    action: CloudWorkspaceCommandAction
  ): symbol | null;
  finishWorkspaceCommand(workspaceUuid: string, id: symbol): void;
  tryBeginOpenProject(remoteWorkspaceId: string, activeWorkspaceUuid: string | null): symbol | null;
  finishOpenProject(id: symbol): void;
  resetForTests(): void;
}

export const useCloudWorkspaceCommandStore = create<CloudWorkspaceCommandState>((set, get) => ({
  byWorkspace: {},
  openingProject: null,

  tryBeginWorkspaceCommand(workspaceUuid, action) {
    const state = get();
    if (state.openingProject !== null || state.byWorkspace[workspaceUuid]) return null;
    const id = Symbol(`cloud-command:${action}`);
    set({
      byWorkspace: {
        ...state.byWorkspace,
        [workspaceUuid]: { id, action, workspaceUuid },
      },
    });
    return id;
  },

  finishWorkspaceCommand(workspaceUuid, id) {
    const current = get().byWorkspace[workspaceUuid];
    if (!current || current.id !== id) return;
    set((state) => {
      if (state.byWorkspace[workspaceUuid]?.id !== id) return state;
      const next = { ...state.byWorkspace };
      delete next[workspaceUuid];
      return { byWorkspace: next };
    });
  },

  tryBeginOpenProject(remoteWorkspaceId, activeWorkspaceUuid) {
    const state = get();
    if (state.openingProject !== null) return null;
    if (activeWorkspaceUuid && state.byWorkspace[activeWorkspaceUuid]) return null;
    const id = Symbol('cloud-command:open-project');
    set({ openingProject: { id, remoteWorkspaceId } });
    return id;
  },

  finishOpenProject(id) {
    const current = get().openingProject;
    if (!current || current.id !== id) return;
    set((state) => (state.openingProject?.id === id ? { openingProject: null } : state));
  },

  resetForTests() {
    set({ byWorkspace: {}, openingProject: null });
  },
}));
