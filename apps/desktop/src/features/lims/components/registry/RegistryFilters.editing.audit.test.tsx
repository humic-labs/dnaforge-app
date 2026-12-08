import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { RegistryFilters } from './RegistryFilters';

afterEach(cleanup);

const defaults = {
  facets: [],
  showArchived: false,
  onShowArchivedChange: vi.fn(),
  onTextFilterChange: vi.fn(),
  onClearSearch: vi.fn(),
  onClearAll: vi.fn(),
  search: '',
  open: true,
  onOpenChange: vi.fn(),
};

it('opens an editable Sequence field when the existing sequence filter chip is clicked', () => {
  render(<RegistryFilters {...defaults} textFilters={{ sequence: 'ACGT' }} />);
  fireEvent.click(screen.getByRole('button', { name: 'Sequence contains “ACGT”' }));
  expect(screen.getByRole('textbox', { name: 'Sequence contains' })).toHaveValue('ACGT');
});

it('shows unresolved links when available and lets users clear an empty active filter', () => {
  const onUnresolvedChange = vi.fn();
  const toolbar = (unresolvedCount: number, unresolvedOnly: boolean) => (
    <RegistryFilters
      {...defaults}
      textFilters={{}}
      unresolvedCount={unresolvedCount}
      unresolvedOnly={unresolvedOnly}
      onUnresolvedChange={onUnresolvedChange}
    />
  );
  const view = render(toolbar(0, false));
  fireEvent.click(screen.getByRole('button', { name: 'More' }));
  const checkbox = { name: /only records with unresolved links/i };
  expect(screen.queryByRole('checkbox', checkbox)).toBeNull();
  view.rerender(toolbar(2, false));
  const available = screen.getByRole('checkbox', { name: 'Only records with unresolved links (2)' });
  expect(available).not.toBeChecked();
  fireEvent.click(available);
  expect(onUnresolvedChange).toHaveBeenLastCalledWith(true);
  view.rerender(toolbar(0, true));
  expect(screen.getByRole('checkbox', checkbox)).toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: 'Remove Unresolved links' }));
  expect(onUnresolvedChange).toHaveBeenLastCalledWith(false);
});
