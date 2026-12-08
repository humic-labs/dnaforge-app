// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { expectMenuAction, chooseMenuItem, expectMenuItems } from '../test/menu-interactions';
import { ExplorerAddPicker } from './ExplorerAddPicker';

afterEach(cleanup);
const base = {
  open: true,
  anchorPoint: { x: 20, y: 100 },
  hasWorkspace: true,
  onRequestClose: vi.fn(),
};
const projectActions = [
  ['Import a project', 'onImportProject'],
  ['Import with agent', 'onImportProjectWithAgent'],
  ['Migrate from Benchling', 'onMigrateFromBenchling'],
] as const;
const labels = projectActions.map(([name]) => name);

function chooseEntityAction(name: 'Create' | 'Import') {
  chooseMenuItem('DNA sequences', screen.getByTestId('explorer-add-picker'));
  chooseMenuItem(name, screen.getByRole('menu', { name: 'DNA sequences actions' }));
}

it('keeps global actions out of folder destinations while retaining typed create and import intents', () => {
  const create = vi.fn(),
    imported = vi.fn(),
    project = vi.fn();
  const view = render(
    <ExplorerAddPicker
      {...base}
      launchSource="context-menu"
      destinationPath="/project/selected"
      destinationLabel="selected"
      onCreateEntity={create}
      onImportEntity={imported}
      onImportProject={project}
      onImportProjectWithAgent={project}
      onMigrateFromBenchling={project}
    />
  );
  expectMenuItems({ hidden: labels }, screen.getByTestId('explorer-add-picker'));
  chooseEntityAction('Create');
  expect(create).toHaveBeenCalledWith({
    entityType: 'dna-sequences',
    destinationPath: '/project/selected',
  });
  view.unmount();
  render(
    <ExplorerAddPicker
      {...base}
      launchSource="context-menu"
      destinationPath="/project/selected"
      onImportEntity={imported}
    />
  );
  chooseEntityAction('Import');
  expect(imported).toHaveBeenCalledWith({
    entityType: 'dna-sequences',
    destination: { kind: 'explicit', path: '/project/selected' },
  });
  expect(project).not.toHaveBeenCalled();
});

it('omits the global section when no global action is available', () => {
  render(<ExplorerAddPicker {...base} launchSource="registry" />);
  expect(screen.queryByText('Project-scale actions')).toBeNull();
  expectMenuItems({ hidden: labels });
});

it.each(projectActions)(
  'preserves the available global %s callback and omits unavailable rows',
  (label, handler) => {
    const action = vi.fn(),
      close = vi.fn(),
      committed = vi.fn();
    render(
      <ExplorerAddPicker
        {...base}
        launchSource="registry"
        onRequestClose={close}
        onCommitAction={committed}
        {...{ [handler]: action }}
      />
    );
    expectMenuItems({ hidden: labels.filter((name) => name !== label) });
    expectMenuAction(label, 'row', action, close, committed);
  }
);
