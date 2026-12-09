import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import {
  alignmentFrame,
  referenceFrame,
  bindTrackSource,
  bindTrackControlRows,
  applyTrackInstanceCommand,
  type TrackInstanceCommand,
  type TrackStack,
} from '@waypoint/genome-data';
import { useState } from 'react';
import { sequenceDisplayName } from '@waypoint/sequence-utils/sequence-file-types';
import type { GroupingVariant } from './TrackGroupingSwitcher';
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

function harness(onFocus?: (groupId: string) => void, groupingVariant?: GroupingVariant) {
  const onCommand = vi.fn();
  function Host() {
    const [stack, setStack] = useState<TrackStack>(onFocus
      ? [
          ...initial,
          { kind: 'group', groupType: 'sample', id: 'other', consensusTrackId: 'cons-2', label: 'Clone 11', visible: true },
          {
            kind: 'consensus', id: 'cons-2', groupId: 'other', sourceId: 'cons-2',
            binding: bindTrackSource('sample-consensus', frame), label: 'Consensus', visible: true,
          },
          { kind: 'group', groupType: 'user', id: 'user', label: 'My group', visible: true },
        ]
      : initial);
    const [comparison, setComparison] = useState<string>();
    const edit = (command: TrackInstanceCommand) => {
      onCommand(command);
      setStack((current) => applyTrackInstanceCommand(current, command));
    };
    return (
      <SequenceReadTrackGutter
        groupingVariant={groupingVariant}
        focusedGroupId={comparison}
        onFocusGroup={onFocus && ((id) => {
          onFocus(id);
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

it('focuses a clone, switches directly to another clone, and restores editing on exit', () => {
  const onFocus = vi.fn();
  const commands = harness(onFocus);
  const focus = (clone: string) => screen.getByRole('button', { name: 'Focus ' + clone, pressed: false });
  const exit = (clone: string) => screen.getByRole('button', { name: 'Exit focus for ' + clone, pressed: true });
  const first = focus('Clone 10');
  expect(first).toHaveAttribute('title', 'Focus Clone 10');
  expect(screen.getByTestId('track-gutter-action-cluster-sample')).toContainElement(first);
  expect(screen.queryByTestId('track-gutter-focus-user')).toBeNull();
  expect(screen.queryByTestId('track-gutter-focus-A')).toBeNull();
  fireEvent.click(screen.getByTestId('track-gutter-settings-sample'));
  expect(screen.getByRole('checkbox', { name: 'Show consensus for Clone 10' })).toBeVisible();
  fireEvent.click(first);
  expect(onFocus).toHaveBeenLastCalledWith('sample');
  expect(exit('Clone 10')).toHaveAttribute('title', 'Exit focus for Clone 10');
  expect(screen.queryByRole('checkbox')).toBeNull();
  for (const control of ['settings', 'drag', 'remove', 'height-resize'])
    expect(screen.queryByTestId('track-gutter-' + control + '-A')).toBeNull();
  const second = focus('Clone 11');
  fireEvent.click(second);
  expect(onFocus).toHaveBeenLastCalledWith('other');
  expect(focus('Clone 10')).toHaveAttribute('aria-pressed', 'false');
  fireEvent.click(exit('Clone 11'));
  expect(focus('Clone 11')).toBe(second);
  expect(screen.queryByTestId('track-gutter-settings-panel-sample')).toBeNull();
  expect(commands).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Show B' }));
  expect(commands).toHaveBeenLastCalledWith({ type: 'visibility', id: 'B', visible: false });
});

it('uses the same control columns for a sample, its wrapped trace, and its focused header', () => {
  harness(vi.fn());
  const grid = (id: string) =>
    screen.getByTestId('track-gutter-row-' + id).querySelector('.track-gutter-control-grid')!;
  const sample = grid('sample');
  const trace = grid('A');
  for (const [toolbar, id] of [[sample, 'sample'], [trace, 'A']] as const) {
    expect(toolbar.querySelector(':scope > .track-gutter-drag')).toBe(screen.getByTestId('track-gutter-drag-' + id));
    expect(toolbar.querySelector(':scope > .track-gutter-check')).toBe(screen.getByTestId('track-gutter-visible-' + id));
    expect(toolbar.querySelector('.track-gutter-action-columns > .track-gutter-settings')).toBe(screen.getByTestId('track-gutter-settings-' + id));
  }
  const focus = screen.getByRole('button', { name: 'Focus Clone 10' });
  const slot = '.track-gutter-action-columns > .track-gutter-group-action > button';
  expect(sample.querySelector(slot)).toBe(focus);
  expect(trace.querySelector(slot)).toBeNull();
  expect(screen.getByTestId('track-gutter-name-A')).toHaveAttribute('data-name-layout', 'wrapped');
  expect(trace).toContainElement(screen.getByTestId('track-gutter-name-A'));
  fireEvent.click(focus);
  expect(grid('sample').querySelector(slot)).toBe(focus);
  expect(grid('sample').querySelectorAll('button, input')).toHaveLength(1);
  expect(grid('A').querySelectorAll('button, input')).toHaveLength(0);
});

const families: TrackStack = [
  {
    kind: 'reference',
    id: 'reference',
    sourceId: 'ref',
    label: sequenceDisplayName('amer1'),
    visible: true,
    binding: bindTrackSource('reference-sequence', referenceFrame('ref')),
  },
  ...initial,
  {
    kind: 'group',
    groupType: 'sample',
    id: 'second',
    consensusTrackId: 'second-owner',
    label: 'Clone 11',
    visible: true,
  },
  {
    kind: 'consensus',
    groupId: 'second',
    id: 'second-owner',
    sourceId: 'second',
    label: 'Consensus',
    visible: true,
    binding: bindTrackSource('sample-consensus', frame),
  },
  {
    kind: 'alignment-row',
    groupId: 'second',
    id: 'fourth',
    sourceId: 'fourth',
    label: 'Fourth sequence',
    visible: true,
    binding: bindTrackSource('aligned-read', frame),
  },
  { kind: 'group', groupType: 'user', id: 'user', label: 'Follow-up', visible: true },
  {
    kind: 'alignment-row',
    groupId: 'user',
    id: 'follow-up-read',
    sourceId: 'follow-up-read',
    label: 'Follow-up sequence',
    visible: true,
    binding: bindTrackSource('aligned-read', frame),
  },
];

function groupingView(
  groupingVariant: GroupingVariant,
  displayed: TrackStack = families,
  focus?: string
) {
  return (
    <SequenceReadTrackGutter
      groupingVariant={groupingVariant}
      membershipStack={families}
      originalStack={displayed}
      installedStack={{ current: displayed }}
      focusedGroupId={focus}
      mapRef={{ current: null }}
      rendererEpoch={0}
      bindRows={(tracks) => bindTrackControlRows(tracks, () => {})}
      onCommand={() => {}}
      onPreview={() => {}}
    />
  );
}

const gutterRow = (id: string) => within(screen.getByTestId('track-gutter-row-' + id));

it('counts original members under their own group when focus hides individual rows', () => {
  const displayed = families.filter(
    (track) => !['A', 'B', 'C', 'follow-up-read'].includes(track.id)
  );
  render(groupingView('counts', displayed, 'second'));
  expect(gutterRow('sample').getByText('3 members')).toBeVisible();
  expect(gutterRow('second').getByText('1 member')).toBeVisible();
  expect(gutterRow('user').getByText('1 member')).toBeVisible();
  expect(gutterRow('fourth').queryByText(/member/)).toBeNull();
  expect(screen.queryByTestId('track-gutter-row-A')).toBeNull();
  expect(screen.queryByText('Consensus')).toBeNull();
});

it('pairs reference and consensus headings with their rows and owner labels with the correct members', () => {
  const view = render(groupingView('headings'));
  expect(gutterRow('reference').getByText('Reference')).toBeVisible();
  for (const id of ['sample', 'second']) expect(gutterRow(id).getByText('Consensus')).toBeVisible();
  expect(gutterRow('user').queryByText('Consensus')).toBeNull();
  expect(gutterRow('A').queryByText('Clone 10')).toBeNull();
  view.rerender(groupingView('owners'));
  expect(gutterRow('sample').getByText('Consensus')).toBeVisible();
  expect(gutterRow('A').getByText('Clone 10')).toBeVisible();
  expect(gutterRow('fourth').getByText('Clone 11')).toBeVisible();
  expect(gutterRow('follow-up-read').getByText('Follow-up')).toBeVisible();
  expect(gutterRow('user').queryByText('Consensus')).toBeNull();
  for (const variant of ['indent', 'rail', 'rules', 'space', 'column', 'hover', 'tabs'] as const) {
    view.rerender(groupingView(variant));
    expect(view.container.querySelector('[data-track-row-caption]')).toBeNull();
  }
});

it.each(['headings', 'owners'] as const)(
  'removes the %s consensus caption when its actual row is hidden',
  (variant) => {
    harness(undefined, variant);
    expect(gutterRow('sample').getByText('Consensus')).toBeVisible();
    fireEvent.click(screen.getByTestId('track-gutter-settings-sample'));
    const toggle = screen.getByRole('checkbox', { name: 'Show consensus for Clone 10' });
    fireEvent.click(toggle);
    expect(toggle).not.toBeChecked();
    expect(gutterRow('sample').queryByText('Consensus')).toBeNull();
    fireEvent.click(toggle);
    expect(gutterRow('sample').getByText('Consensus')).toBeVisible();
  }
);
