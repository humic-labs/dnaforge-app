import type { ComponentProps } from 'react';
import type { TrackControlRow, TrackInstanceCommand } from '@waypoint/genome-data';
import type { SequenceReadTrackGutter } from './SequenceReadTrackGutter';
import type { TrackGutterProps } from './TrackGutter';
import type { GutterRow } from './track-gutter-rows';

function checkVisibilityContract(props: TrackGutterProps, row: GutterRow) {
  if (!row.visibility) return;
  row.visibility.setChecked(true);
  // @ts-expect-error
  row.visibility.setChecked(row.id, true);
  // @ts-expect-error
  row.visibility.setChecked(row, true);
  // @ts-expect-error
  props.onToggleVisible;
}

void checkVisibilityContract;

function checkSampleVisibilityContract(
  props: ComponentProps<typeof SequenceReadTrackGutter>,
  row: TrackControlRow,
  command: Extract<TrackInstanceCommand, { type: 'visibility' }>
) {
  // @ts-expect-error
  props.onCommand(command);
  // @ts-expect-error
  props.onPreview(command);
  if (row.consensus) {
    // @ts-expect-error
    const groupCheckbox: TrackControlRow['visibility'] = row.consensus;
    void groupCheckbox;
  }
}

void checkSampleVisibilityContract;
