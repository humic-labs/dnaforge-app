// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { DocumentAvailability } from '../../shared/document-availability';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { useDocumentAvailability } from './useDocumentAvailability';

const { check, listeners, watchFile, unwatchFile } = vi.hoisted(() => ({
  check: vi.fn<() => Promise<DocumentAvailability>>(),
  listeners: new Map<string, (value: string) => void>(),
  watchFile: vi.fn(async (_path: string) => {}),
  unwatchFile: vi.fn(async (_path: string) => {}),
}));
vi.mock('./check-document-open', () => ({ checkDocumentOpen: check }));
vi.mock('../../platform', () => ({
  platform: () => ({
    workspace: { checkDocument: check },
    fs: { watchFile, unwatchFile },
    on: (name: string, listener: (value: string) => void) => {
      listeners.set(name, listener);
      return () => listeners.delete(name);
    },
  }),
}));

const blocked = (code: 'runtime' | 'unsupported-format'): DocumentAvailability => ({
  state: 'blocked',
  code,
  recognized: false,
  reason: code,
});
const admitted = { state: 'needs-index', kind: 'sequence', revision: 'rev' } as const;
const mount = () => renderHook(() => useDocumentAvailability('/project', '/project/source.fa'));
const status = (value: string) => act(() => listeners.get('sidecar:status')?.(value));

afterEach(() => {
  cleanup();
  check.mockReset();
  watchFile.mockClear();
  unwatchFile.mockClear();
  listeners.clear();
});

it('keeps the settled verdict while a Files refresh rechecks the same row', async () => {
  const indexed = { ...admitted, paths: ['/project/source.fa.fai'] };
  let recheck!: (value: DocumentAvailability) => void;
  check.mockResolvedValueOnce(indexed).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        recheck = resolve;
      })
  );
  const { result, unmount } = mount();
  expect(result.current).toEqual({ state: 'checking' });
  await waitFor(() => expect(result.current).toEqual(indexed));
  act(() => useWorkspaceStore.getState().bumpFileTreeRefresh());
  await waitFor(() => expect(check).toHaveBeenCalledTimes(2));
  expect(result.current).toEqual(indexed);
  expect(unwatchFile).not.toHaveBeenCalled();
  await act(async () => recheck(blocked('unsupported-format')));
  expect(result.current).toEqual(blocked('unsupported-format'));
  expect(watchFile.mock.calls).toEqual([['/project/source.fa'], ['/project/source.fa.fai']]);
  expect(unwatchFile).toHaveBeenCalledExactlyOnceWith('/project/source.fa.fai');
  unmount();
  await waitFor(() => expect(unwatchFile).toHaveBeenLastCalledWith('/project/source.fa'));
  act(() => useWorkspaceStore.getState().bumpFileTreeRefresh());
  expect(check).toHaveBeenCalledTimes(2);
});

it('rechecks a runtime-blocked mounted row with the same project and file on readiness', async () => {
  check.mockResolvedValueOnce(blocked('runtime')).mockResolvedValueOnce(admitted);
  const { result } = mount();
  await waitFor(() => expect(result.current).toEqual(blocked('runtime')));
  status('starting');
  expect(check).toHaveBeenCalledTimes(1);
  status('ready');
  await waitFor(() => expect(result.current).toEqual(admitted));
  expect(check.mock.calls[1]).toEqual(check.mock.calls[0]);
  expect(check).toHaveBeenCalledWith({
    workspaceRoot: '/project',
    path: '/project/source.fa',
    package: false,
    previewLargeFastq: true,
  });
});

it('rechecks when readiness arrives before the stale runtime response settles', async () => {
  let finish!: (value: DocumentAvailability) => void;
  check
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    )
    .mockResolvedValueOnce(admitted);
  const { result } = mount();
  status('ready');
  await act(async () => finish(blocked('runtime')));
  await waitFor(() => expect(result.current).toEqual(admitted));
  expect(check).toHaveBeenCalledTimes(2);
});

it.each(['runtime', 'unsupported-format'] as const)(
  'keeps a genuinely blocked %s file blocked',
  async (code) => {
    check.mockResolvedValue(blocked(code));
    const { result, unmount } = mount();
    await waitFor(() => expect(result.current).toEqual(blocked(code)));
    status('ready');
    await waitFor(() => expect(result.current).toEqual(blocked(code)));
    status('ready');
    expect(check).toHaveBeenCalledTimes(code === 'runtime' ? 2 : 1);
    unmount();
    expect(listeners.size).toBe(0);
  }
);
