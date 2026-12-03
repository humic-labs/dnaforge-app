import { afterEach, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { usePageStore } from '../store';
import { PageEditor } from './PageEditor';

const initialState = usePageStore.getState();

afterEach(() => {
  cleanup();
  usePageStore.setState(initialState, true);
});

it('reports a pending notebook list as loading', () => {
  usePageStore.setState({ initialized: false, listError: null });
  render(<PageEditor pageId="notebook" />);

  const status = screen.getByTestId('notebook-startup-status');
  expect(status).toHaveAttribute('role', 'status');
  expect(status).toHaveTextContent('Loading notebooks…');
  expect(screen.queryByRole('button', { name: 'Retry notebooks' })).toBeNull();
});

it('reports a failed notebook list as a failure the user can retry', () => {
  usePageStore.setState({
    initialized: false,
    listError: "Error invoking remote method 'db:select': Error: PRIVATE_NOTEBOOK_FAILURE",
  });
  render(<PageEditor pageId="notebook" />);

  const status = screen.getByRole('alert');
  expect(status).toHaveAttribute('data-testid', 'notebook-startup-status');
  expect(status).toHaveTextContent('Notebooks could not be loaded.');
  expect(status).not.toHaveTextContent('Loading notebooks');
  expect(status).not.toHaveTextContent('PRIVATE_NOTEBOOK_FAILURE');
  expect(screen.getByRole('button', { name: 'Retry notebooks' })).toBeVisible();
});
