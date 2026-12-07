import type { SequenceLayoutSummary, WorkspaceEditorConfig } from './types';
import { absoluteRowIndexForY, yForAbsoluteRowIndex } from './layout-utils';

const MIN_CIRCULAR_VIRTUAL_ROWS = 30;
const CIRCULAR_BUFFER_VIEWPORT_MULTIPLIER = 3;

export const MIN_CIRCULAR_BUFFER_ROW_PITCH_PX = 60;

export function estimateCircularBufferRowPitch(config: WorkspaceEditorConfig): number {
  const nucleotidePairHeight = Math.max(0, config.rowHeight) * 2;
  return Math.max(MIN_CIRCULAR_BUFFER_ROW_PITCH_PX, nucleotidePairHeight);
}

export function computeCircularVirtualRowCount(
  config: WorkspaceEditorConfig,
  viewportHeight: number
): number {
  if (config.overviewLod || config.lodLevel === 'density') return 0;

  const rowPitch = estimateCircularBufferRowPitch(config);
  const viewportRows = viewportHeight > 0 ? Math.ceil(viewportHeight / rowPitch) : 10;
  return Math.max(MIN_CIRCULAR_VIRTUAL_ROWS, viewportRows * CIRCULAR_BUFFER_VIEWPORT_MULTIPLIER);
}

export function circularBufferResizeScrollTop(
  previous: SequenceLayoutSummary | undefined,
  next: SequenceLayoutSummary | undefined,
  scrollTop: number
): number | null {
  if (!previous?.isCircular || !next?.isCircular) return null;
  if (
    previous.topBp !== next.topBp ||
    previous.cpr !== next.cpr ||
    previous.seqLength !== next.seqLength ||
    previous.realRowCount !== next.realRowCount
  ) {
    return null;
  }
  const shift = next.topBufferCount - previous.topBufferCount;
  if (shift === 0) return null;
  const row = absoluteRowIndexForY(scrollTop, previous);
  const nextRow = row + shift;
  if (nextRow < 0 || nextRow >= next.totalRows) return null;
  return (
    yForAbsoluteRowIndex(nextRow, next) + scrollTop - yForAbsoluteRowIndex(row, previous)
  );
}
