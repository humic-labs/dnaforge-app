import {
  mocks,
  receipt,
  durableProductPath,
  quickLookDocument,
  promotedDocument,
  onDestinationCommit,
  registerQuickLookTestHooks,
} from './QuickLookImportHost.test-harness';
import { userMessage } from '@waypoint/user-messages';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useCanvasStore } from '../features/canvas/store';
import { useToastStore } from '../stores/toast-store';
import { useQuickLookImportStore } from '../stores/quick-look-import-store';
import { QuickLookImportHost } from './QuickLookImportHost';

describe('QuickLookImportHost', () => {
  registerQuickLookTestHooks();

  it('imports the cached snapshot and makes the same tab editable in an existing workspace', async () => {
    useQuickLookImportStore.getState().open(receipt);
    render(<QuickLookImportHost onDestinationCommit={onDestinationCommit} />);

    expect(screen.queryByTestId('dest-registry')).toBeNull();
    fireEvent.click(screen.getByText('Research'));
    fireEvent.click(screen.getByTestId('quick-look-import-confirm'));

    await waitFor(() => expect(screen.queryByTestId('quick-look-import-dialog')).toBeNull());
    expect(mocks.savePreview).toHaveBeenCalledWith({
      receipt: expect.objectContaining({ packageId: 'preview', sequence: receipt }),
      destination: { kind: 'existing-workspace', rootPath: '/workspace' },
    });
    expect(useCanvasStore.getState().panels.main.tabs).toEqual([
      expect.objectContaining({
        id: 'quick-look-tab',
        entityId: promotedDocument.packageId,
        sequenceDocument: promotedDocument,
        label: 'pUC19',
        readOnly: false,
        quickLookSource: undefined,
        sourceFileName: undefined,
      }),
    ]);
    expect(onDestinationCommit).toHaveBeenCalledWith({
      workspaceRoot: '/workspace',
      createdNewWorkspace: false,
      createdWorkspaceName: null,
      revealPath: durableProductPath,
    });
    expect(useToastStore.getState().toasts.at(-1)).toMatchObject({
      type: 'success',
      message: 'Imported “pUC19.gb” to edit.',
    });
  });

  it('can create a destination workspace without depending on a current project', async () => {
    const managedProductPath = '/managed/pUC19/pUC19/pUC19.gb';
    mocks.savePreview.mockResolvedValueOnce({
      destPath: managedProductPath,
      relPath: 'pUC19/pUC19.gb',
      committed: true,
      workspaceRoot: '/managed/pUC19',
      createdNewWorkspace: true,
      createdWorkspaceName: 'pUC19',
      records: [
        {
          recordId: receipt.records[0].recordId,
          destPath: managedProductPath,
          relPath: 'pUC19/pUC19.gb',
        },
      ],
    });
    useQuickLookImportStore.getState().open(receipt);
    render(<QuickLookImportHost onDestinationCommit={onDestinationCommit} />);

    fireEvent.click(screen.getByTestId('dest-new-workspace'));
    fireEvent.click(screen.getByTestId('quick-look-import-confirm'));

    await waitFor(() => expect(screen.queryByTestId('quick-look-import-dialog')).toBeNull());
    expect(mocks.savePreview).toHaveBeenCalledWith({
      receipt: expect.objectContaining({ packageId: 'preview', sequence: receipt }),
      destination: { kind: 'new-workspace', name: 'pUC19' },
    });
    expect(useCanvasStore.getState().panels.main.tabs[0]).toMatchObject({
      id: 'quick-look-tab',
      entityId: promotedDocument.packageId,
      sequenceDocument: promotedDocument,
      readOnly: false,
    });
    expect(onDestinationCommit).toHaveBeenCalledWith({
      workspaceRoot: '/managed/pUC19',
      createdNewWorkspace: true,
      createdWorkspaceName: 'pUC19',
      revealPath: managedProductPath,
    });
  });

  it('keeps the Quick Look tab read-only when the managed import fails', async () => {
    let rejectImport: ((error: Error) => void) | null = null;
    mocks.savePreview.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectImport = reject;
        })
    );
    useQuickLookImportStore.getState().open(receipt);
    render(<QuickLookImportHost onDestinationCommit={onDestinationCommit} />);

    fireEvent.click(screen.getByText('Research'));
    fireEvent.click(screen.getByTestId('quick-look-import-confirm'));
    await waitFor(() => expect(rejectImport).not.toBeNull());
    await act(async () => {
      rejectImport?.(new Error('disk full'));
      await Promise.resolve();
    });

    await waitFor(() =>
      expect(useToastStore.getState().toasts.at(-1)).toMatchObject({
        type: 'error',
        message: userMessage('operation.failed'),
      })
    );
    await waitFor(() =>
      expect(screen.getByTestId('quick-look-import-confirm')).toHaveTextContent('Import')
    );
    expect(screen.getByTestId('quick-look-import-dialog')).toBeTruthy();
    expect(useCanvasStore.getState().panels.main.tabs[0]).toMatchObject({
      id: 'quick-look-tab',
      entityId: quickLookDocument.packageId,
      sequenceDocument: quickLookDocument,
      readOnly: true,
      quickLookSource: receipt,
    });
    expect(onDestinationCommit).not.toHaveBeenCalled();
  });

  it('reuses a durable promotion when destination reconciliation is retried', async () => {
    onDestinationCommit.mockRejectedValueOnce(new Error('workspace reconcile failed'));
    useQuickLookImportStore.getState().open(receipt);
    render(<QuickLookImportHost onDestinationCommit={onDestinationCommit} />);

    fireEvent.click(screen.getByText('Research'));
    fireEvent.click(screen.getByTestId('quick-look-import-confirm'));

    await waitFor(() =>
      expect(useToastStore.getState().toasts.at(-1)).toMatchObject({
        type: 'error',
        message: expect.stringContaining(
          'Imported “pUC19.gb” to /workspace/pUC19/pUC19.gb, but DNAForge could not open the destination'
        ),
      })
    );
    expect(screen.getByTestId('quick-look-import-dialog')).toBeTruthy();
    expect(screen.getByTestId('quick-look-import-saved')).toHaveTextContent(
      'DNAForge will not import or copy it again'
    );
    expect(useCanvasStore.getState().panels.main.tabs[0]).toMatchObject({
      id: 'quick-look-tab',
      entityId: quickLookDocument.packageId,
      sequenceDocument: quickLookDocument,
      readOnly: true,
      quickLookSource: receipt,
    });

    fireEvent.click(screen.getByTestId('quick-look-import-confirm'));

    await waitFor(() => expect(screen.queryByTestId('quick-look-import-dialog')).toBeNull());
    expect(mocks.savePreview).toHaveBeenCalledTimes(1);
    expect(onDestinationCommit).toHaveBeenCalledTimes(2);
    expect(useCanvasStore.getState().panels.main.tabs[0]).toMatchObject({
      entityId: promotedDocument.packageId,
      sequenceDocument: promotedDocument,
      readOnly: false,
    });
  });

  it('retries a new-workspace promotion through the main-owned compensating lifecycle', async () => {
    mocks.savePreview.mockRejectedValueOnce(new Error('disk full')).mockResolvedValueOnce({
      destPath: '/managed/pUC19/pUC19/pUC19.gb',
      relPath: 'pUC19/pUC19.gb',
      committed: true,
      workspaceRoot: '/managed/pUC19',
      createdNewWorkspace: true,
      createdWorkspaceName: 'pUC19',
      records: [
        {
          recordId: receipt.records[0].recordId,
          destPath: '/managed/pUC19/pUC19/pUC19.gb',
          relPath: 'pUC19/pUC19.gb',
        },
      ],
    });
    useQuickLookImportStore.getState().open(receipt);
    render(<QuickLookImportHost onDestinationCommit={onDestinationCommit} />);

    fireEvent.click(screen.getByTestId('dest-new-workspace'));
    fireEvent.click(screen.getByTestId('quick-look-import-confirm'));
    await waitFor(() =>
      expect(screen.getByTestId('quick-look-import-confirm')).toHaveTextContent('Import')
    );
    fireEvent.click(screen.getByTestId('quick-look-import-confirm'));

    await waitFor(() => expect(screen.queryByTestId('quick-look-import-dialog')).toBeNull());
    expect(mocks.savePreview).toHaveBeenCalledTimes(2);
    expect(mocks.savePreview).toHaveBeenLastCalledWith({
      receipt: expect.objectContaining({ packageId: 'preview', sequence: receipt }),
      destination: { kind: 'new-workspace', name: 'pUC19' },
    });
  });
});
