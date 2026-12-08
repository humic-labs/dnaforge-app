// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useToastStore } from '../../../stores/toast-store';
import { useGitHistory } from './useGitHistory';
const ports = vi.hoisted(() => ({
  gitRepoRoot: vi.fn(),
  gitFileLog: vi.fn(),
  gitShowCommit: vi.fn(),
  commitSequenceFileHistory: vi.fn(),
  gitRevertFile: vi.fn(),
}));
vi.mock('../../workspace/public/git', () => ports);
vi.mock('../../../services/sequence-document-save-completion', () => ({
  commitSequenceFileHistory: ports.commitSequenceFileHistory,
}));
vi.mock('@waypoint/sequence-utils', () => ({ parseGenBankFull: () => ({ sequence: 'AAAA' }) }));
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}
const entry = { hash: 'old', message: 'initial', date: '', relativeDate: '' };
describe('Git history request ownership', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    act(() => useToastStore.getState().clearToasts());
    ports.gitRepoRoot.mockResolvedValue('/repo');
    ports.gitFileLog.mockResolvedValue([entry]);
  });
  it.each(['clear', 'toggle', 'file change', 'null'] as const)(
    'retires a pending comparison on %s',
    async (action) => {
      const read = deferred<string>();
      ports.gitShowCommit.mockReturnValue(read.promise);
      const { result, rerender } = renderHook(
        ({ filePath }) => useGitHistory({ filePath, readOnly: true }),
        { initialProps: { filePath: '/repo/a.gb' as string | null } }
      );
      await waitFor(() => expect(result.current.log).toHaveLength(1));
      let pending!: unknown;
      act(() => {
        pending = result.current.selectCommit('old');
      });
      if (action === 'clear') act(() => result.current.clearSelection());
      if (action === 'toggle')
        act(() => {
          void result.current.selectCommit('old');
        });
      if (action === 'file change') rerender({ filePath: '/repo/b.gb' });
      if (action === 'null') rerender({ filePath: null });
      await act(async () => {
        read.resolve('old content');
        await pending;
      });
      expect(result.current.selectedCommitHash).toBeNull();
      expect(result.current.selectedCommitSequence).toBeNull();
    }
  );
  it('announces the initial version when a log refresh starts while it is being created', async () => {
    const commit = deferred<void>();
    const created = { ...entry, hash: 'initial', message: 'Initial version' };
    let committed = false;
    ports.gitFileLog.mockImplementation(async () => (committed ? [created] : []));
    ports.commitSequenceFileHistory.mockImplementation(() =>
      commit.promise.then(() => {
        committed = true;
      })
    );
    const onCommit = vi.fn();
    const { result } = renderHook(() => useGitHistory({ filePath: '/repo/a.gb', onCommit }));
    await waitFor(() => expect(ports.commitSequenceFileHistory).toHaveBeenCalledTimes(1));
    act(() => {
      void result.current.refreshLog();
    });
    await act(async () => {
      commit.resolve();
    });
    await waitFor(() => expect(result.current.log[0]?.hash).toBe('initial'));
    expect(ports.commitSequenceFileHistory).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(useToastStore.getState().toasts.map((toast) => toast.definition)).toEqual([
      'use-git-history-created-initial-version-for-git-tracking',
    ]);
  });
  it('does not replace the new file log with an older file completion', async () => {
    const oldLog = deferred<(typeof entry)[]>();
    ports.gitFileLog
      .mockReturnValueOnce(oldLog.promise)
      .mockResolvedValueOnce([{ ...entry, hash: 'new' }]);
    const { result, rerender } = renderHook(
      ({ filePath }) => useGitHistory({ filePath, readOnly: true }),
      { initialProps: { filePath: '/repo/a.gb' } }
    );
    await waitFor(() => expect(ports.gitFileLog).toHaveBeenCalledTimes(1));
    rerender({ filePath: '/repo/b.gb' });
    await waitFor(() => expect(result.current.log[0]?.hash).toBe('new'));
    await act(async () => {
      oldLog.resolve([entry]);
    });
    expect(result.current.log[0]?.hash).toBe('new');
  });
});
