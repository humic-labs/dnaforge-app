import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import {
  alignmentFrame,
  bindTrackSource,
  bindTrackControlRows,
  applyTrackInstanceCommand,
  type TrackInstanceCommand,
  type TrackStack,
} from '@waypoint/genome-data';
import { useState } from 'react';
import { useConfirmDialogStore } from '../../../components/confirm-dialog-store';
import { SequenceReadTrackGutter } from './SequenceReadTrackGutter';

const frame = alignmentFrame('ref', 'axis');
const initial: TrackStack = [
  {
    id: 'sample',
    kind: 'group',
    groupType: 'sample',
    consensusTrackId: 'cons',
    label: 'Clone 10',
    visible: true,
  },
  {
    id: 'cons',
    kind: 'consensus',
    groupId: 'sample',
    sourceId: 'cons',
    binding: bindTrackSource('sample-consensus', frame),
    label: 'Consensus',
    visible: true,
  },
  ...['A', 'B', 'C'].map((id) => ({
    id,
    label: id,
    sourceId: id,
    groupId: 'sample',
    kind: 'sanger' as const,
    projection: 'alignment-columns' as const,
    binding: bindTrackSource('sanger-trace', frame),
    visible: id !== 'C',
  })),
];

vi.mock('./useLaneScreenBands', () => ({
  usePresentedLaneLayout: (_map: unknown, _epoch: number, ref: { current: TrackStack }) => ({
    bands: {
      dataBounds: Object.fromEntries(
        ref.current.map((t, index) => [t.id, { topPx: index * 80, heightPx: 80 }])
      ),
    },
    stack: ref.current,
  }),
}));

afterEach(cleanup);

function harness(onCompare?: (groupId: string, anchor: HTMLButtonElement) => void) {
  const onCommand = vi.fn();
  function Host() {
    const [stack, setStack] = useState<TrackStack>(onCompare
      ? [...initial, { kind: 'group', groupType: 'user', id: 'user', label: 'My group', visible: true }]
      : initial);
    const [comparison, setComparison] = useState<string>();
    const edit = (command: TrackInstanceCommand) => {
      onCommand(command);
      setStack((current) => applyTrackInstanceCommand(current, command));
    };
    return (
      <SequenceReadTrackGutter
        comparisonGroupId={comparison}
        onCompareGroup={onCompare && ((id, anchor) => {
          onCompare(id, anchor);
          setComparison(current => current === id ? undefined : id);
        })}
        originalStack={stack}
        installedStack={{ current: stack }}
        mapRef={{ current: null }}
        rendererEpoch={0}
        onPreview={() => {}}
        bindRows={(tracks) => bindTrackControlRows(tracks, edit)}
        onCommand={edit}
      />
    );
  }
  render(<Host />);
  return onCommand;
}

it('hides the entire sample and restores its mixed child visibility and usable height handles', () => {
  const commands = harness();
  const toggle = screen.getByRole('checkbox', { name: 'Show group Clone 10' });
  expect(screen.getByTestId('track-gutter-height-resize-A')).toBeInTheDocument();
  fireEvent.click(toggle);
  expect(commands).toHaveBeenLastCalledWith({ type: 'visibility', id: 'sample', visible: false });
  expect(toggle).not.toBeChecked();
  expect(screen.queryByTestId('track-gutter-name-A')).toBeNull();
  expect(screen.queryByTestId('track-gutter-height-resize-sample')).toBeNull();
  fireEvent.click(toggle);
  expect(screen.getByTestId('track-gutter-visible-A')).toBeChecked();
  expect(screen.getByTestId('track-gutter-visible-C')).not.toBeChecked();
  fireEvent.click(screen.getByTestId('track-gutter-settings-sample'));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Show consensus for Clone 10' }));
  expect(commands).toHaveBeenLastCalledWith({ type: 'visibility', id: 'cons', visible: false });
  expect(toggle).toBeChecked();
  expect(screen.getByTestId('track-gutter-visible-A')).toBeChecked();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Show consensus for Clone 10' }));
  expect(commands).toHaveBeenLastCalledWith({ type: 'visibility', id: 'cons', visible: true });
});

it('edits a grouped trace name and height, bounds keyboard reorders, and confirms removal from the view', async () => {
  const commands = harness();
  fireEvent.keyDown(screen.getByTestId('track-gutter-drag-A'), { key: 'ArrowUp' });
  fireEvent.keyDown(screen.getByTestId('track-gutter-drag-C'), { key: 'ArrowDown' });
  expect(commands).not.toHaveBeenCalled();
  fireEvent.keyDown(screen.getByTestId('track-gutter-drag-A'), { key: 'ArrowDown' });
  expect(commands).toHaveBeenLastCalledWith({
    type: 'move',
    id: 'A',
    groupId: 'sample',
    beforeId: 'C',
  });
  fireEvent.click(screen.getByTestId('track-gutter-settings-A'));
  fireEvent.blur(screen.getByLabelText('Track name for A'), { target: { value: 'Forward' } });
  expect(screen.getByTestId('track-gutter-name-A')).toHaveTextContent('Forward');
  fireEvent.blur(screen.getByLabelText('Track height for Forward'), { target: { value: '96' } });
  expect(commands).toHaveBeenLastCalledWith({ type: 'resize', id: 'A', heightPx: 96 });
  for (const confirmed of [false, true]) {
    fireEvent.click(screen.getByTestId('track-gutter-remove-A'));
    expect(useConfirmDialogStore.getState().request?.safeDefault).toBe(true);
    await act(async () => useConfirmDialogStore.getState().resolveCurrent(confirmed));
    expect(screen.queryByTestId('track-gutter-name-A') === null).toBe(confirmed);
    expect(screen.getByTestId('track-gutter-name-B')).toBeInTheDocument();
  }
});

it('opens and closes a comparison directly on the sample while retaining its track controls', () => {
  const onCompare = vi.fn();
  const commands = harness(onCompare);
  const compare = screen.getByRole('button', { name: 'Compare Clone 10 with reference', pressed: false });
  expect(compare).toHaveAttribute('title', 'Compare Clone 10 with reference');
  expect(screen.getByTestId('track-gutter-action-cluster-sample')).toContainElement(compare);
  expect(screen.queryByTestId('track-gutter-compare-user')).toBeNull();
  expect(screen.queryByTestId('track-gutter-compare-A')).toBeNull();
  fireEvent.click(compare);
  expect(onCompare).toHaveBeenCalledWith('sample', compare);
  const close = screen.getByRole('button', { name: 'Close comparison for Clone 10', pressed: true });
  expect(close).toHaveAttribute('title', 'Close comparison for Clone 10');
  expect(screen.getByTestId('track-gutter-height-resize-A')).toBeInTheDocument();
  expect(screen.getByTestId('track-gutter-drag-A')).toBeInTheDocument();
  expect(screen.getByTestId('track-gutter-remove-A')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Show B' }));
  expect(commands).toHaveBeenLastCalledWith({ type: 'visibility', id: 'B', visible: false });
  fireEvent.click(screen.getByTestId('track-gutter-settings-sample'));
  expect(screen.getByRole('checkbox', { name: 'Show consensus for Clone 10' })).toBeVisible();
  expect(screen.queryByRole('button', { name: /^Compare with reference$/ })).toBeNull();
  fireEvent.click(close);
  expect(compare).toHaveAttribute('aria-pressed', 'false');
});
