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
  resetForTests(): void;
}

export const useCloudWorkspaceCommandStore = create<CloudWorkspaceCommandState>((set) => ({
  byWorkspace: {},
  openingProject: null,
  resetForTests: () => set({ byWorkspace: {}, openingProject: null }),
}));

export function beginWorkspaceCommand(workspaceUuid: string, action: CloudWorkspaceCommandAction) {
  const state = useCloudWorkspaceCommandStore.getState();
  if (state.openingProject !== null || state.byWorkspace[workspaceUuid]) return null;
  const command = { id: Symbol(`cloud-command:${action}`), action, workspaceUuid };
  useCloudWorkspaceCommandStore.setState({
    byWorkspace: { ...state.byWorkspace, [workspaceUuid]: command },
  });
  return () =>
    useCloudWorkspaceCommandStore.setState((current) => {
      if (current.byWorkspace[workspaceUuid]?.id !== command.id) return current;
      const next = { ...current.byWorkspace };
      delete next[workspaceUuid];
      return { byWorkspace: next };
    });
}

export function beginOpenProject(remoteWorkspaceId: string, activeWorkspaceUuid: string | null) {
  const state = useCloudWorkspaceCommandStore.getState();
  if (
    state.openingProject !== null ||
    (activeWorkspaceUuid && state.byWorkspace[activeWorkspaceUuid])
  )
    return null;
  const command = { id: Symbol('cloud-command:open-project'), remoteWorkspaceId };
  useCloudWorkspaceCommandStore.setState({ openingProject: command });
  return () =>
    useCloudWorkspaceCommandStore.setState((current) =>
      current.openingProject?.id === command.id ? { openingProject: null } : current
    );
}
