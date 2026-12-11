export function getLaunchParameters(): { workspace?: string; openFile?: string; e2e?: boolean } {
  if (typeof window === 'undefined') return {};
  const params = new URLSearchParams(window.location.search);
  return {
    workspace: params.get('workspace') || undefined,
    openFile: params.get('openFile') || undefined,
    e2e: params.get('e2e') === 'true',
  };
}
