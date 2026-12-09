// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorkspace } from './useWorkspace';
import { useWorkspaceStore } from '../stores/workspaceStore';
const ports = vi.hoisted(() => ({
  read: vi.fn(),
  projects: vi.fn(),
  write: vi.fn(),
  remove: vi.fn(),
  ensure: vi.fn(),
}));
vi.mock('../db/workspace-selection', () => ({
  readSelectedWorkspacePath: ports.read,
  findActiveWorkspacePath: ports.projects,
  persistSelectedWorkspacePath: (path: string | null) =>
    path === null ? ports.remove() : ports.write(path),
}));
vi.mock('../platform', () => ({
  platform: () => ({ db: { ensureWorkspaceOwner: ports.ensure } }),
}));
vi.mock('../utils/environment', () => ({
  isBrowserOnly: () => false,
  isHostedBrowserRuntime: () => false,
}));

describe('active workspace request ownership', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    useWorkspaceStore.setState({
      folders: [],
      workspaceSelection: { phase: 'uninitialized', path: null, error: null },
    });
    ports.projects.mockResolvedValue('/old-project');
    ports.write.mockResolvedValue(undefined);
    ports.remove.mockResolvedValue(undefined);
    ports.ensure.mockResolvedValue(undefined);
  });
  it.each(['activate', 'clear', 'failure'] as const)(
    'retires initialization after %s',
    async (action) => {
      const read = Promise.withResolvers<string | null>();
      ports.read.mockReturnValue(read.promise);
      const { result } = renderHook(() => useWorkspace());
      await act(async () => {
        if (action === 'clear') await result.current.clearWorkspace();
        else await result.current.setWorkspacePath('/new-project');
      });
      await act(async () => {
        if (action === 'failure') read.reject(new Error('old startup failure'));
        else read.resolve('/old-project');
      });
      expect(result.current.path).toBe(action === 'clear' ? null : '/new-project');
      expect(result.current.loading).toBe(false);
      expect(result.current.error).toBeNull();
    }
  );
  it('does not delete the current setting when retired project validation returns missing', async () => {
    const validation = Promise.withResolvers<string | null>();
    ports.read.mockResolvedValue('/old-project');
    ports.projects.mockReturnValue(validation.promise);
    const { result } = renderHook(() => useWorkspace());
    await act(async () => {
      await Promise.resolve();
    });
    expect(ports.projects).toHaveBeenCalledOnce();
    await act(async () => {
      await result.current.setWorkspacePath('/new-project');
    });
    await act(async () => {
      validation.resolve(null);
    });
    expect(ports.remove).not.toHaveBeenCalled();
    expect(result.current.path).toBe('/new-project');
  });
});
