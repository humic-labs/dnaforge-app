import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { InlineSearch } from './InlineSearch';
import { validateRcsbId } from '../api/structure-service-client';

vi.mock('../api/structure-service-client', () => ({
  validateAlphaFoldId: vi.fn(),
  validateRcsbId: vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
});

it('keeps focus on the notebook after the user leaves structure search', () => {
  vi.useFakeTimers();
  render(
    <>
      <input aria-label="Notebook paragraph" />
      <InlineSearch attrs={{}} onUpdateAttrs={() => {}} />
    </>
  );
  const paragraph = screen.getByRole('textbox', { name: 'Notebook paragraph' });
  const search = screen.getByPlaceholderText('pdb, alphafold, url, file');
  act(() => vi.advanceTimersByTime(35));
  expect(search).toHaveFocus();

  paragraph.focus();
  act(() => vi.advanceTimersByTime(100));
  expect(paragraph).toHaveFocus();
});

it.each(['1k4c', 'pdb_00001k4c', ' PDB_00001K4C '])(
  'loads the KcsA structure from PDB input %s',
  async (input) => {
    vi.mocked(validateRcsbId).mockResolvedValue({
      valid: true,
      metadata: { title: 'Potassium Channel KcsA' },
    });
    const onUpdateAttrs = vi.fn();
    render(<InlineSearch attrs={{ source: 'pdb' }} onUpdateAttrs={onUpdateAttrs} />);

    const field = screen.getByRole('textbox');
    fireEvent.change(field, { target: { value: input } });
    fireEvent.keyDown(field, { key: 'Enter' });

    await waitFor(() =>
      expect(onUpdateAttrs).toHaveBeenCalledWith(
        expect.objectContaining({
          source: 'pdb',
          sourceId: '1K4C',
          pdbId: '1K4C',
          title: 'Potassium Channel KcsA',
        })
      )
    );
    expect(validateRcsbId).toHaveBeenCalledExactlyOnceWith('1K4C');
  }
);

it('rejects a malformed extended PDB ID before lookup', () => {
  render(<InlineSearch attrs={{ source: 'pdb' }} onUpdateAttrs={vi.fn()} />);

  const field = screen.getByRole('textbox');
  fireEvent.change(field, { target: { value: 'pdb_00001k4c_extra' } });
  fireEvent.keyDown(field, { key: 'Enter' });

  expect(screen.getByText('Invalid PDB format')).toBeTruthy();
  expect(validateRcsbId).not.toHaveBeenCalled();
});
