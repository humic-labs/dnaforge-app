import { useCallback, useSyncExternalStore } from 'react';
import { isGitRepo, gitStatus, type GitFileStatus } from '../features/workspace/git';

const emptyStatus = { statusMap: new Map<string, GitFileStatus>(), isTracked: false };
interface ProjectStatus {
  data: typeof emptyStatus;
  listeners: Set<() => void>;
  pending?: object;
}

const projects = new Map<string, ProjectStatus>();

async function refreshGitStatus(folder: string | null): Promise<void> {
  if (!folder) return;
  const project = projects.get(folder);
  if (!project) return;
  const request = {};
  project.pending = request;
  let data = emptyStatus;
  try {
    const tracked = await isGitRepo(folder);
    if (project.pending !== request) return;
    if (tracked) data = { isTracked: true, statusMap: await gitStatus(folder) };
  } catch {
    data = emptyStatus;
  }
  if (project.pending !== request) return;
  project.pending = undefined;
  project.data = data;
  project.listeners.forEach((notify) => notify());
}

export function notifyGitStatusChanged(folder: string): void {
  void refreshGitStatus(folder);
}

function subscribe(folder: string | null, notify: () => void) {
  if (!folder) return () => {};
  let project = projects.get(folder);
  if (!project) {
    project = { data: emptyStatus, listeners: new Set() };
    projects.set(folder, project);
  }
  project.listeners.add(notify);
  if (!project.pending) void refreshGitStatus(folder);
  return () => {
    project.listeners.delete(notify);
    if (!project.listeners.size) {
      project.pending = undefined;
      projects.delete(folder);
    }
  };
}

export function useGitStatus(folderPath: string | null) {
  const listen = useCallback((notify: () => void) => subscribe(folderPath, notify), [folderPath]);
  const snapshot = () => (folderPath ? projects.get(folderPath)?.data : undefined) ?? emptyStatus;
  const data = useSyncExternalStore(listen, snapshot, () => emptyStatus);
  const refresh = useCallback(() => refreshGitStatus(folderPath), [folderPath]);
  return { ...data, refresh };
}
