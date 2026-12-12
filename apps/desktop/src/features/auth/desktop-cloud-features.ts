function enabledInBuild(value: string | undefined): boolean {
  return import.meta.env.DEV || import.meta.env.MODE === 'test' || value !== 'false';
}

export function isDesktopSignInEnabled(): boolean {
  return enabledInBuild(import.meta.env.VITE_ENABLE_DESKTOP_SIGNIN);
}

export function isWorkspaceCloudSyncEnabled(): boolean {
  return enabledInBuild(import.meta.env.VITE_ENABLE_WORKSPACE_CLOUD_SYNC);
}
