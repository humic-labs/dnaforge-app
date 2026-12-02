// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useIndexedSourcePreview } from './useIndexedSourcePreview';

const { mapPosition } = vi.hoisted(() => ({ mapPosition: vi.fn() }));
vi.mock('../../../platform', () => ({
  platform: () => ({ fs: { mapIndexedFastaSourcePosition: mapPosition } }),
}));

const source = { path: '/project/ref.fasta', workspaceRoot: '/project', expectedSize: 100_000 };
const anchor = { offset: 80_000, revision: 'open-source' };

describe('indexed source preview handover', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mapPosition.mockReset();
  });
  afterEach(() => vi.useRealTimers());

  it('keeps readable file text until its exact mapped viewport presents in the same session', async () => {
    mapPosition.mockResolvedValue(77_431);
    const jumpToBase = vi.fn(() => 3);
    const { result, rerender } = renderHook(
      ({ session }: { session: string | null }) =>
        useIndexedSourcePreview({ source, readySessionId: session, jumpToBase }),
      { initialProps: { session: null } }
    );

    act(() => result.current.setDisplayedAnchor(anchor));
    expect(result.current.show).toBe(true);
    expect(mapPosition).not.toHaveBeenCalled();

    rerender({ session: 'first' });
    await act(async () => vi.advanceTimersByTimeAsync(75));
    expect(mapPosition).toHaveBeenCalledWith({ ...source, ...anchor });
    expect(jumpToBase).toHaveBeenCalledWith(77_431);
    expect(result.current.presenting).toBe(true);

    act(() => result.current.viewportPresented('first', null));
    act(() => result.current.viewportPresented('other-session', 3));
    expect(result.current.show).toBe(true);
    act(() => result.current.viewportPresented('first', 3));
    expect(result.current.show).toBe(false);
  });

  it('keeps the exact raw position when a cached index has no source mapping', async () => {
    mapPosition.mockResolvedValue(null);
    const jumpToBase = vi.fn();
    const { result } = renderHook(() =>
      useIndexedSourcePreview({ source, readySessionId: 'first', jumpToBase })
    );
    act(() => result.current.setDisplayedAnchor(anchor));
    await act(async () => vi.advanceTimersByTimeAsync(75));
    expect(result.current.show).toBe(true);
    expect(result.current.unavailable).toBe(true);
    expect(jumpToBase).not.toHaveBeenCalled();
    act(() => result.current.enterIndexedView());
    expect(result.current.show).toBe(false);
  });

  it('ignores a completed mapping after the reader moved to a different position', async () => {
    let finish = (_position: number) => {};
    mapPosition
      .mockReturnValueOnce(
        new Promise<number>((resolve) => {
          finish = resolve;
        })
      )
      .mockResolvedValue(907);
    const jumpToBase = vi.fn(() => 5);
    const { result } = renderHook(() =>
      useIndexedSourcePreview({ source, readySessionId: 'first', jumpToBase })
    );
    act(() => result.current.setDisplayedAnchor(anchor));
    await act(async () => vi.advanceTimersByTimeAsync(75));
    act(() => result.current.setDisplayedAnchor({ ...anchor, offset: 1_000 }));
    await act(async () => finish(77_431));
    expect(jumpToBase).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(75));
    expect(jumpToBase).toHaveBeenCalledWith(907);
  });
});
