import { mocks, workbook, connection, open } from './SheetSyncManager.test-harness';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { SheetSyncManagerButton } from './SheetSyncManager';

describe('Excel sync connection controls', () => {
  it('previews an actual workbook and connects distinct durable rows through the product action', async () => {
    render(<SheetSyncManagerButton />);
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Choose Excel workbook' }));
    await screen.findByText('2 records ready');
    expect(screen.getByLabelText('Spreadsheet unique ID column')).toHaveValue('Stable ID');
    expect(screen.getByLabelText('Map Name')).toHaveValue('entity.name');
    const results = within(screen.getByRole('columnheader', { name: 'Record name' }).closest('table')!);
    expect(results.getByText('Forward A')).toBeInTheDocument();
    expect(results.getByText('Forward B')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('sheet-sync-connect'));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceRoot: '/project',
        source: expect.objectContaining({
          path: '/master.xlsx',
          sheetName: 'Primers',
          keyColumn: 'Stable ID',
        }),
      })
    );
    await waitFor(() => expect(mocks.pull).toHaveBeenCalledWith('/project', connection.id));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(mocks.release).toHaveBeenCalled();
    expect(screen.getByTestId('sheet-sync-open')).toHaveFocus();
  });
  it('blocks duplicate IDs before enabling a connection', async () => {
    mocks.readFile.mockResolvedValue(workbook(true));
    render(<SheetSyncManagerButton />);
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Choose Excel workbook' }));
    await screen.findByText(/Spreadsheet row key is duplicated/);
    expect(screen.getByTestId('sheet-sync-connect')).toBeDisabled();
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it('requires a local workbook choice before authorizing a portable connection', async () => {
    mocks.views = [
      {
        kind: 'authorization-required',
        workspaceRoot: '/project',
        connectionId: connection.id,
        provider: 'local-excel',
        sourcePath: '/master.xlsx',
        sheetName: 'Primers',
      },
    ];
    render(<SheetSyncManagerButton />);
    await open();
    expect(mocks.authorize).not.toHaveBeenCalled();
    expect(mocks.readFile).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Choose workbook' }));
    await waitFor(() =>
      expect(mocks.authorize).toHaveBeenCalledWith('/project', connection, '/master.xlsx')
    );
    expect(mocks.enabled).toHaveBeenCalledWith('/project', connection.id, true);
  });
});

describe('Google Sheets mapping connection controls', () => {
  it('uses native selected sheet data in the shared mapping preview and connects only stable provider identity', async () => {
    const cell = (display: string) => ({ kind: 'value', display, value: display });
    mocks.googleMetadata.mockResolvedValue({
      id: 'source-id',
      title: 'Master',
      sheets: [{ id: 17, title: 'Primers' }],
    });
    mocks.googleWorksheet.mockResolvedValue({
      spreadsheetId: 'source-id',
      sheetId: 17,
      sheetTitle: 'Primers',
      revision: `sha256:${'a'.repeat(64)}`,
      rows: [
        ['Stable ID', 'Name', 'Sequence'].map(cell),
        ['001', 'Native sheet primer', 'GTAAAACGACGGCCAGT'].map(cell),
      ],
    });
    render(<SheetSyncManagerButton />);
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Choose Google Sheet' }));
    await screen.findByRole('option', { name: 'lab@example.test' });
    fireEvent.change(screen.getByLabelText('Google spreadsheet link or ID'), {
      target: { value: 'https://docs.google.com/spreadsheets/d/source-id/edit#gid=17' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Load worksheets' }));
    await screen.findByRole('option', { name: 'Primers' });
    fireEvent.click(screen.getByRole('button', { name: 'Preview this worksheet' }));
    await screen.findByText('1 records ready');
    expect(screen.getByLabelText('Spreadsheet unique ID column')).toHaveValue('Stable ID');
    const results = within(screen.getByRole('columnheader', { name: 'Record name' }).closest('table')!);
    expect(results.getByText('Native sheet primer')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('sheet-sync-connect'));
    await waitFor(() => expect(mocks.createGoogle).toHaveBeenCalledOnce());
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.dialog).not.toHaveBeenCalled();
    const request = mocks.createGoogle.mock.calls[0][0];
    expect(request.source).toMatchObject({
      provider: 'google-sheets',
      spreadsheetId: 'source-id',
      sheetId: 17,
      keyColumn: 'Stable ID',
    });
    expect(request.grantId).toBe('dedfe665-c77c-465a-a561-fe0d65cbcd5b');
    expect(request.source).not.toHaveProperty('grantId');
  });
});
