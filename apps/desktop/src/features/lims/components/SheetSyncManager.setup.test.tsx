import { mocks, workbook, open } from './SheetSyncManager.test-harness';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { SheetSyncManagerButton } from './SheetSyncManager';

afterEach(cleanup);
it('requires an explicit spreadsheet source choice and shows only that source form', async () => {
  render(<SheetSyncManagerButton />);
  await open();
  expect(screen.queryByLabelText('Google spreadsheet link or ID')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Choose Google Sheet' }));
  expect(await screen.findByLabelText('Google spreadsheet link or ID')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Choose Excel workbook' }));
  await screen.findByText('2 records ready');
  expect(screen.queryByLabelText('Google spreadsheet link or ID')).toBeNull();
});
it('previews actual source samples and mapped scientific values before connecting', async () => {
  render(<SheetSyncManagerButton />);
  await open();
  fireEvent.click(screen.getByRole('button', { name: 'Choose Excel workbook' }));
  await screen.findByText('2 records ready');
  expect(screen.getByRole('columnheader', { name: 'Source sample' })).toBeVisible();
  const table = screen.getByRole('columnheader', { name: 'Sequence', exact: true }).closest('table')!;
  expect(within(table).getAllByRole('cell', { name: 'GTAAAACGACGGCCAGT' })).toHaveLength(2);
  expect(mocks.create).not.toHaveBeenCalled();
});
it('discards a late Excel read after the user chooses Google Sheets', async () => {
  let finish!: (value: Uint8Array) => void;
  mocks.readFile.mockReturnValueOnce(new Promise<Uint8Array>((resolve) => { finish = resolve; }));
  render(<SheetSyncManagerButton />);
  await open();
  fireEvent.click(screen.getByRole('button', { name: 'Choose Excel workbook' }));
  await waitFor(() => expect(mocks.readFile).toHaveBeenCalled());
  fireEvent.click(screen.getByRole('button', { name: 'Choose Google Sheet' }));
  await act(async () => finish(workbook()));
  expect(screen.getByLabelText('Google spreadsheet link or ID')).toBeVisible();
  expect(screen.queryByText('2 records ready')).toBeNull();
  expect(mocks.create).not.toHaveBeenCalled();
});
