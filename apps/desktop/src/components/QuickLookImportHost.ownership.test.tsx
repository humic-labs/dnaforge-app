import {
  mocks,
  receipt,
  onDestinationCommit,
  registerQuickLookTestHooks,
} from './QuickLookImportHost.test-harness';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useQuickLookImportStore } from '../stores/quick-look-import-store';
import { QuickLookImportHost } from './QuickLookImportHost';

describe('QuickLookImportHost', () => {
  registerQuickLookTestHooks();

  it('late promotion completion cannot dismiss a replacement import request', async () => {
    let resolve!: (value: Awaited<ReturnType<typeof mocks.savePreview>>) => void;
    const result = await mocks.savePreview();
    mocks.savePreview.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        })
    );
    useQuickLookImportStore.getState().open(receipt);
    render(<QuickLookImportHost onDestinationCommit={onDestinationCommit} />);
    fireEvent.click(screen.getByText('Research'));
    fireEvent.click(screen.getByTestId('quick-look-import-confirm'));
    await waitFor(() => expect(resolve).toBeTypeOf('function'));
    const replacement = {
      ...receipt,
      sourcePath: '/different.gb',
      contentHash: 'other',
      sourceFileName: 'different.gb',
    };
    act(() => useQuickLookImportStore.getState().open(replacement));
    await act(async () => resolve(result));
    expect(useQuickLookImportStore.getState().request).toBe(replacement);
    expect(screen.getByTestId('quick-look-import-dialog')).toBeTruthy();
  });

  it('retired promotion cannot overwrite the replacement request recovery state', async () => {
    let resolve!: (value: Awaited<ReturnType<typeof mocks.savePreview>>) => void;
    const result = await mocks.savePreview();
    mocks.savePreview.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        })
    );
    useQuickLookImportStore.getState().open(receipt);
    render(<QuickLookImportHost onDestinationCommit={onDestinationCommit} />);
    fireEvent.click(screen.getByText('Research'));
    fireEvent.click(screen.getByTestId('quick-look-import-confirm'));
    await waitFor(() => expect(resolve).toBeTypeOf('function'));
    const replacement = {
      ...receipt,
      sourcePath: '/different.gb',
      contentHash: 'other',
      sourceFileName: 'different.gb',
    };
    act(() => useQuickLookImportStore.getState().open(replacement));
    const replacementResult = { ...result, destPath: '/workspace/different.gb' };
    act(() => useQuickLookImportStore.getState().rememberPromotion(replacement, replacementResult));
    await act(async () => resolve(result));
    expect(useQuickLookImportStore.getState().durablePromotion).toMatchObject({
      sourcePath: replacement.sourcePath,
      result: replacementResult,
    });
  });
  it('a saved import remains retryable when its dialog unmounts during native promotion', async () => {
    let resolve!: (value: Awaited<ReturnType<typeof mocks.savePreview>>) => void;
    const result = await mocks.savePreview();
    mocks.savePreview.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        })
    );
    useQuickLookImportStore.getState().open(receipt);
    const first = render(<QuickLookImportHost onDestinationCommit={onDestinationCommit} />);
    fireEvent.click(screen.getByText('Research'));
    fireEvent.click(screen.getByTestId('quick-look-import-confirm'));
    await waitFor(() => expect(resolve).toBeTypeOf('function'));
    first.unmount();
    await act(async () => resolve(result));
    render(<QuickLookImportHost onDestinationCommit={onDestinationCommit} />);
    expect(screen.getByTestId('quick-look-import-confirm')).toBeEnabled();
    expect(screen.getByTestId('quick-look-import-saved')).toBeTruthy();
  });
});
