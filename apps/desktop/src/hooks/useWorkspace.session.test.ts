// @vitest-environment jsdom
import { heldVoidPromise } from '../test/fixtures/held-promise';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { savedSetting } from '../main/__tests__/settings-panel-database';
import { WORKSPACE_PATH_KEY, useWorkspace } from './useWorkspace';
import { useWorkspaceStore } from '../stores/workspaceStore';

const ports = vi.hoisted(() => ({
  write: vi.fn(),
  ensure: vi.fn(),
}));
vi.mock('../platform', async () => {
  const { db } = await import('../main/__tests__/settings-panel-database');
  return {
    platform: () => ({
      db: {
        select: db.select,
        ensureWorkspaceOwner: ports.ensure,
        execute: async (sql: string, parameters: unknown[]) => {
          if (sql.startsWith('INSERT')) await ports.write();
          return db.execute(sql, parameters);
        },
      },
    }),
  };
});
vi.mock('../utils/environment', () => ({
  isBrowserOnly: () => false,
  isHostedBrowserRuntime: () => false,
}));

function deferred() {
  return heldVoidPromise();
}

describe('workspace session authority', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    ports.ensure.mockResolvedValue(1);
    ports.write.mockResolvedValue(undefined);
    useWorkspaceStore.getState().clearWorkspace();
  });

  it('shares one active selection across independently mounted consumers', async () => {
    const first = renderHook(() => useWorkspace());
    const second = renderHook(() => useWorkspace());
    await waitFor(() => expect(first.result.current.loading).toBe(false));
    await act(async () => {
      await first.result.current.setWorkspacePath('/project/a');
    });
    expect(second.result.current.path).toBe('/project/a');
    expect(useWorkspaceStore.getState().folders.map((folder) => folder.path)).toContain(
      '/project/a'
    );
    expect(savedSetting(WORKSPACE_PATH_KEY)).toEqual({ value: '/project/a' });
  });

  it('settles a delayed activation before the newer clear persistence', async () => {
    const first = renderHook(() => useWorkspace());
    await waitFor(() => expect(first.result.current.loading).toBe(false));
    const write = deferred();
    ports.write.mockReturnValueOnce(write.promise);
    let activation!: Promise<void>;
    act(() => {
      activation = first.result.current.setWorkspacePath('/project/a');
    });
    await waitFor(() => expect(ports.write).toHaveBeenCalled());
    let cleared!: Promise<void>;
    act(() => {
      cleared = first.result.current.clearWorkspace();
    });
    await act(async () => {
      write.resolve();
      await Promise.all([activation, cleared]);
    });
    expect(first.result.current.path).toBeNull();
    expect(savedSetting(WORKSPACE_PATH_KEY)).toBeUndefined();
  });

  it('removing a root retires its pending activation without resurrecting it', async () => {
    const first = renderHook(() => useWorkspace());
    await waitFor(() => expect(first.result.current.loading).toBe(false));
    act(() => useWorkspaceStore.getState().addFolder('/project/a'));
    const write = deferred();
    ports.write.mockReturnValueOnce(write.promise);
    let activation!: Promise<void>;
    act(() => {
      activation = first.result.current.setWorkspacePath('/project/a');
    });
    await waitFor(() => expect(ports.write).toHaveBeenCalled());
    act(() => useWorkspaceStore.getState().removeFolder('/project/a'));
    await act(async () => {
      write.resolve();
      await activation;
    });
    await waitFor(() => expect(savedSetting(WORKSPACE_PATH_KEY)).toBeUndefined());
    expect(first.result.current.path).toBeNull();
    expect(useWorkspaceStore.getState().folders).toEqual([]);
  });
});
